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
  withTransactionAsync<T>(fn: () => Promise<T>): Promise<T>;
}

export class ExpoSqliteAdapter implements DatabaseAdapter {
  constructor(private readonly db: {
    execAsync(source: string): Promise<void>;
    runAsync(source: string, params?: SqlBindValue[]): Promise<{ changes: number; lastInsertRowId: number }>;
    getFirstAsync<T>(source: string, params?: SqlBindValue[]): Promise<T | null>;
    getAllAsync<T>(source: string, params?: SqlBindValue[]): Promise<T[]>;
    withTransactionAsync(task: () => Promise<void>): Promise<void>;
  }) {}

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

  async withTransactionAsync<T>(fn: () => Promise<T>): Promise<T> {
    let result!: T;
    await this.db.withTransactionAsync(async () => {
      result = await fn();
    });
    return result;
  }
}

let cachedAdapter: DatabaseAdapter | null = null;

export async function getMobileDatabase(): Promise<DatabaseAdapter> {
  if (cachedAdapter) {
    return cachedAdapter;
  }
  const SQLite = await import("expo-sqlite");
  const rawDb = await SQLite.openDatabaseAsync("larper_mobile.db");
  const adapter = new ExpoSqliteAdapter(rawDb);
  await adapter.execAsync(MOBILE_SCHEMA_SQL);
  cachedAdapter = adapter;
  return adapter;
}
