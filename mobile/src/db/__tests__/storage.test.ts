import { DatabaseSync } from "node:sqlite";
import type { SQLiteDatabase } from "expo-sqlite";
import { describe, expect, it } from "vitest";

import { LarperRepository } from "@/db/repository";
import { MOBILE_SCHEMA_SQL } from "@/db/schema";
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

  it("uses primary connection withTransactionAsync to preserve PRAGMA busy_timeout and runs LarperRepository ops without deadlocks", async () => {
    const raw = new DatabaseSync(":memory:");
    const mockExpoDb = {
      async execAsync(sql: string) {
        raw.exec(sql);
      },
      async runAsync(sql: string, params: SqlBindValue[] = []) {
        const info = raw.prepare(sql).run(...params);
        return {
          changes: Number(info.changes),
          lastInsertRowId: Number(info.lastInsertRowid),
        };
      },
      async getFirstAsync<T>(sql: string, params: SqlBindValue[] = []): Promise<T | null> {
        const row = raw.prepare(sql).get(...params);
        return (row as T | undefined) ?? null;
      },
      async getAllAsync<T>(sql: string, params: SqlBindValue[] = []): Promise<T[]> {
        return raw.prepare(sql).all(...params) as T[];
      },
      async withTransactionAsync(fn: () => Promise<void>) {
        raw.exec("BEGIN IMMEDIATE");
        try {
          await fn();
          raw.exec("COMMIT");
        } catch (err) {
          raw.exec("ROLLBACK");
          throw err;
        }
      },
      async withExclusiveTransactionAsync() {
        throw new Error(
          "Should not open a second native connection via withExclusiveTransactionAsync"
        );
      },
    } as unknown as SQLiteDatabase;

    const adapter = new ExpoSqliteAdapter(mockExpoDb);
    await adapter.execAsync(MOBILE_SCHEMA_SQL);
    const repo = new LarperRepository(adapter);

    // Fire concurrent writes, sync upserts, and reads simultaneously
    const [noteResult, taskResult] = await Promise.all([
      repo.createNoteOffline({
        title: "Offline Field Note",
        content: "# Hello\n- [ ] Check sync #mobile",
        noteType: "page",
      }),
      repo.createTaskOffline({
        title: "Verify Android APK",
        priority: "high",
        dueDate: "2026-12-20",
        tags: ["mobile"],
      }),
      repo.upsertNotesFromServer(
        [
          {
            id: 101,
            file_path: "pages/laptop.md",
            title: "Laptop Note",
            excerpt: "From laptop",
            raw_content: "From laptop",
            note_type: "page",
            tags: ["laptop"],
            created_at: "2026-12-17T05:00:00Z",
            updated_at: "2026-12-17T05:00:00Z",
            revision: 1,
            backlinks: [],
          },
        ],
        true
      ),
      repo.upsertTasksFromServer(
        [
          {
            id: 201,
            note_id: 101,
            file_path: "pages/laptop.md",
            note_title: "Laptop Note",
            raw_text: "- [ ] Server Task #laptop",
            title: "Server Task",
            is_done: false,
            priority: "medium",
            due_date: null,
            due_label: null,
            start_date: null,
            tags: ["laptop"],
            recurrence: null,
            is_overdue: false,
            sync_status: "synced",
            updated_at: "2026-12-17T05:00:00Z",
            revision: 1,
          },
        ],
        true
      ),
    ]);

    // Toggle task and update note concurrently with list reads
    await Promise.all([
      repo.toggleTaskCompleteOffline(taskResult.task.local_id),
      repo.updateNoteOffline(noteResult.note.local_id, {
        content: "# Updated\n- [x] Checked",
      }),
      repo.listNotes(),
      repo.listTasks({ status: "all" }),
      repo.listOutboxOperations(),
    ]);

    const notes = await repo.listNotes();
    const tasks = await repo.listTasks({ status: "all" });
    const outbox = await repo.listOutboxOperations();
    const counts = await repo.countCachedEntities();

    expect(notes).toHaveLength(2);
    expect(tasks).toHaveLength(2);
    expect(counts).toEqual({ notes: 2, tasks: 2 });
    expect(tasks.find((t) => t.local_id === taskResult.task.local_id)?.is_done).toBe(true);
    expect(outbox.length).toBeGreaterThanOrEqual(2);

    raw.close();
  });
});
