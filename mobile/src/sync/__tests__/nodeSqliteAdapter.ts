import { DatabaseSync } from "node:sqlite";

import { MOBILE_SCHEMA_SQL } from "@/db/schema";
import type { DatabaseAdapter, RunResult, SqlBindValue } from "@/db/storage";

class UnqueuedNodeSqliteAdapter implements DatabaseAdapter {
  constructor(private readonly db: DatabaseSync) {}

  async execAsync(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async runAsync(sql: string, params: SqlBindValue[] = []): Promise<RunResult> {
    const stmt = this.db.prepare(sql);
    const info = stmt.run(...params);
    return {
      changes: Number(info.changes),
      lastInsertRowId: Number(info.lastInsertRowid),
    };
  }

  async getFirstAsync<T>(sql: string, params: SqlBindValue[] = []): Promise<T | null> {
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...params);
    return (row as T | undefined) ?? null;
  }

  async getAllAsync<T>(sql: string, params: SqlBindValue[] = []): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    return stmt.all(...params) as T[];
  }

  async withTransactionAsync<T>(fn: (tx: DatabaseAdapter) => Promise<T>): Promise<T> {
    return fn(this);
  }
}

export class NodeSqliteAdapter implements DatabaseAdapter {
  private readonly db: DatabaseSync;
  private readonly inner: UnqueuedNodeSqliteAdapter;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(filename = ":memory:") {
    this.db = new DatabaseSync(filename);
    this.db.exec(MOBILE_SCHEMA_SQL);
    this.inner = new UnqueuedNodeSqliteAdapter(this.db);
  }

  private enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(task, task);
    this.writeQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  async execAsync(sql: string): Promise<void> {
    await this.enqueueWrite(() => this.inner.execAsync(sql));
  }

  async runAsync(sql: string, params: SqlBindValue[] = []): Promise<RunResult> {
    return this.enqueueWrite(() => this.inner.runAsync(sql, params));
  }

  async getFirstAsync<T>(sql: string, params: SqlBindValue[] = []): Promise<T | null> {
    return this.inner.getFirstAsync<T>(sql, params);
  }

  async getAllAsync<T>(sql: string, params: SqlBindValue[] = []): Promise<T[]> {
    return this.inner.getAllAsync<T>(sql, params);
  }

  async withTransactionAsync<T>(fn: (tx: DatabaseAdapter) => Promise<T>): Promise<T> {
    return this.enqueueWrite(async () => {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(this.inner);
        this.db.exec("COMMIT");
        return result;
      } catch (err) {
        this.db.exec("ROLLBACK");
        throw err;
      }
    });
  }

  close(): void {
    this.db.close();
  }
}
