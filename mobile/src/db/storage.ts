import type { SQLiteDatabase } from "expo-sqlite";
import { MOBILE_SCHEMA_SQL } from "@/db/schema";

export type SqlBindValue = string | number | null;

export interface RunResult {
  changes: number;
  lastInsertRowId: number;
}

export interface DatabaseAdapter {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, params?: SqlBindValue[]): Promise<RunResult>;
  getFirstAsync<T>(sql: string, params?: SqlBindValue[]): Promise<T | null>;
  getAllAsync<T>(sql: string, params?: SqlBindValue[]): Promise<T[]>;
  withTransactionAsync<T>(fn: (tx: DatabaseAdapter) => Promise<T>): Promise<T>;
}

class UnqueuedExpoSqliteAdapter implements DatabaseAdapter {
  constructor(private readonly db: SQLiteDatabase) {}

  async execAsync(sql: string): Promise<void> {
    await this.db.execAsync(sql);
  }

  async runAsync(sql: string, params: SqlBindValue[] = []): Promise<RunResult> {
    return this.db.runAsync(sql, params);
  }

  async getFirstAsync<T>(sql: string, params: SqlBindValue[] = []): Promise<T | null> {
    return this.db.getFirstAsync<T>(sql, params);
  }

  async getAllAsync<T>(sql: string, params: SqlBindValue[] = []): Promise<T[]> {
    return this.db.getAllAsync<T>(sql, params);
  }

  async withTransactionAsync<T>(fn: (tx: DatabaseAdapter) => Promise<T>): Promise<T> {
    return fn(this);
  }
}

export class ExpoSqliteAdapter implements DatabaseAdapter {
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly inner: UnqueuedExpoSqliteAdapter;

  constructor(private readonly db: SQLiteDatabase) {
    this.inner = new UnqueuedExpoSqliteAdapter(db);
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
    await this.enqueueWrite(() => this.db.execAsync(sql));
  }

  async runAsync(sql: string, params: SqlBindValue[] = []): Promise<RunResult> {
    return this.enqueueWrite(() => this.db.runAsync(sql, params));
  }

  async getFirstAsync<T>(sql: string, params: SqlBindValue[] = []): Promise<T | null> {
    return this.db.getFirstAsync<T>(sql, params);
  }

  async getAllAsync<T>(sql: string, params: SqlBindValue[] = []): Promise<T[]> {
    return this.db.getAllAsync<T>(sql, params);
  }

  async withTransactionAsync<T>(fn: (tx: DatabaseAdapter) => Promise<T>): Promise<T> {
    return this.enqueueWrite(async () => {
      let result!: T;
      await this.db.withTransactionAsync(async () => {
        result = await fn(this.inner);
      });
      return result;
    });
  }
}

let cachedAdapterPromise: Promise<DatabaseAdapter> | null = null;

export async function getMobileDatabase(): Promise<DatabaseAdapter> {
  if (cachedAdapterPromise) {
    return cachedAdapterPromise;
  }
  cachedAdapterPromise = (async () => {
    const SQLite = await import("expo-sqlite");
    const rawDb = await SQLite.openDatabaseAsync("larper_mobile.db");
    const adapter = new ExpoSqliteAdapter(rawDb);
    await adapter.execAsync(MOBILE_SCHEMA_SQL);
    return adapter;
  })().catch((err) => {
    cachedAdapterPromise = null;
    throw err;
  });
  return cachedAdapterPromise;
}
