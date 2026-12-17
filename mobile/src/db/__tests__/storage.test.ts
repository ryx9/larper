import type { SQLiteDatabase } from "expo-sqlite";
import { describe, expect, it } from "vitest";

import { ExpoSqliteAdapter, type SqlBindValue } from "@/db/storage";

describe("ExpoSqliteAdapter", () => {
  it("serializes reads behind active transactions so async queries never interleave", async () => {
    const events: string[] = [];
    let releaseTxn!: () => void;
    const txnGate = new Promise<void>((resolve) => {
      releaseTxn = resolve;
    });

    const mockDb = {
      async execAsync(sql: string) {
        events.push(`exec:${sql}`);
      },
      async runAsync(sql: string, _params: SqlBindValue[] = []) {
        events.push(`run:${sql}`);
        return { changes: 1, lastInsertRowId: 1 };
      },
      async getFirstAsync<T>(_sql: string, _params: SqlBindValue[] = []): Promise<T | null> {
        events.push("getFirst");
        return null;
      },
      async getAllAsync<T>(_sql: string, _params: SqlBindValue[] = []): Promise<T[]> {
        events.push("getAll");
        return [];
      },
      async withTransactionAsync(fn: () => Promise<void>) {
        events.push("txn:begin");
        await fn();
        events.push("txn:commit");
      },
    } as unknown as SQLiteDatabase;

    const adapter = new ExpoSqliteAdapter(mockDb);

    const txnPromise = adapter.withTransactionAsync(async (tx) => {
      await tx.runAsync("INSERT INTO notes_cache VALUES (1)");
      await txnGate;
      await tx.runAsync("INSERT INTO tasks_cache VALUES (2)");
    });

    const readPromise = adapter.getAllAsync("SELECT * FROM notes_cache");

    // Yield a microtask so the queued read would have run immediately if unqueued
    await Promise.resolve();
    expect(events).toEqual(["txn:begin", "run:INSERT INTO notes_cache VALUES (1)"]);

    releaseTxn();
    await Promise.all([txnPromise, readPromise]);

    expect(events).toEqual([
      "txn:begin",
      "run:INSERT INTO notes_cache VALUES (1)",
      "run:INSERT INTO tasks_cache VALUES (2)",
      "txn:commit",
      "getAll",
    ]);
  });

  it("prefers withExclusiveTransactionAsync when provided by native expo-sqlite", async () => {
    const events: string[] = [];

    const mockTxn = {
      async execAsync() {},
      async runAsync(sql: string) {
        events.push(`txn.run:${sql}`);
        return { changes: 1, lastInsertRowId: 1 };
      },
      async getFirstAsync() {
        events.push("txn.getFirst");
        return null;
      },
      async getAllAsync() {
        events.push("txn.getAll");
        return [];
      },
    };

    const mockDb = {
      async execAsync() {},
      async runAsync() {
        return { changes: 0, lastInsertRowId: 0 };
      },
      async getFirstAsync() {
        return null;
      },
      async getAllAsync() {
        return [];
      },
      async withTransactionAsync() {
        throw new Error("Should prefer withExclusiveTransactionAsync");
      },
      async withExclusiveTransactionAsync(fn: (txn: typeof mockTxn) => Promise<void>) {
        events.push("exclusive:begin");
        await fn(mockTxn);
        events.push("exclusive:commit");
      },
    } as unknown as SQLiteDatabase;

    const adapter = new ExpoSqliteAdapter(mockDb);
    await adapter.withTransactionAsync(async (tx) => {
      await tx.runAsync("UPDATE sync_meta SET value='1'");
      await tx.getFirstAsync("SELECT * FROM sync_meta");
    });

    expect(events).toEqual([
      "exclusive:begin",
      "txn.run:UPDATE sync_meta SET value='1'",
      "txn.getFirst",
      "exclusive:commit",
    ]);
  });
});
