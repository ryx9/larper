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

type RawSqliteLike = Pick<
  SQLiteDatabase,
  "execAsync" | "runAsync" | "getFirstAsync" | "getAllAsync"
>;

type ExclusiveTransactionCapable = {
  withExclusiveTransactionAsync?: (
    task: (txn: RawSqliteLike) => Promise<void>
  ) => Promise<void>;
};

class UnqueuedExpoSqliteAdapter implements DatabaseAdapter {
  constructor(
    private readonly db: Pick<
      SQLiteDatabase,
      "execAsync" | "runAsync" | "getFirstAsync" | "getAllAsync"
    >
  ) {}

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
  private opQueue: Promise<void> = Promise.resolve();
  private readonly inner: UnqueuedExpoSqliteAdapter;

  constructor(private readonly db: SQLiteDatabase) {
    this.inner = new UnqueuedExpoSqliteAdapter(db);
  }

  private enqueueOp<T>(task: () => Promise<T>): Promise<T> {
    const run = this.opQueue.then(task, task);
    this.opQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  async execAsync(sql: string): Promise<void> {
    await this.enqueueOp(() => this.db.execAsync(sql));
  }

  async runAsync(sql: string, params: SqlBindValue[] = []): Promise<RunResult> {
    return this.enqueueOp(() => this.db.runAsync(sql, params));
  }

  async getFirstAsync<T>(sql: string, params: SqlBindValue[] = []): Promise<T | null> {
    return this.enqueueOp(() => this.db.getFirstAsync<T>(sql, params));
  }

  async getAllAsync<T>(sql: string, params: SqlBindValue[] = []): Promise<T[]> {
    return this.enqueueOp(() => this.db.getAllAsync<T>(sql, params));
  }

  async withTransactionAsync<T>(fn: (tx: DatabaseAdapter) => Promise<T>): Promise<T> {
    return this.enqueueOp(async () => {
      let result!: T;
      const exclusive = (this.db as unknown as ExclusiveTransactionCapable)
        .withExclusiveTransactionAsync;
      if (typeof exclusive === "function") {
        await exclusive.call(this.db, async (txn) => {
          result = await fn(new UnqueuedExpoSqliteAdapter(txn));
        });
      } else {
        await this.db.withTransactionAsync(async () => {
          result = await fn(this.inner);
        });
      }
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
