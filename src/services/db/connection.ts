import { invoke } from "@tauri-apps/api/core";
import { getDbStatus, initUnencryptedDatabase } from "@/services/security/dbLock";

export interface DbExecuteResult {
  rowsAffected: number;
  lastInsertId: number;
}

export interface AppDatabase {
  select<T = unknown>(query: string, bindValues?: unknown[]): Promise<T>;
  selectPriority?: <T = unknown>(query: string, bindValues?: unknown[]) => Promise<T>;
  execute(query: string, bindValues?: unknown[]): Promise<DbExecuteResult>;
}

const tauriCipherDb: AppDatabase = {
  select<T = unknown>(query: string, bindValues: unknown[] = []): Promise<T> {
    return invoke<T>("db_select", { query, params: bindValues });
  },
  selectPriority<T = unknown>(query: string, bindValues: unknown[] = []): Promise<T> {
    return invoke<T>("db_select", { query, params: bindValues, priority: true });
  },
  execute(query: string, bindValues: unknown[] = []): Promise<DbExecuteResult> {
    return invoke<DbExecuteResult>("db_execute", { query, params: bindValues });
  },
};

let db: AppDatabase | null = null;
let dbPromise: Promise<AppDatabase> | null = null;

export async function getDb(): Promise<AppDatabase> {
  if (db) return db;
  if (!dbPromise) {
    dbPromise = (async () => {
      try {
        const status = await getDbStatus();
        if (!status.isUnlocked) {
          if (status.isEncrypted) {
            throw new Error("Database is locked; unlock with password first");
          }
          await initUnencryptedDatabase();
        }
        db = tauriCipherDb;
        return tauriCipherDb;
      } catch (err) {
        dbPromise = null;
        throw err;
      }
    })();
  }
  return dbPromise;
}

export function resetDbConnectionCache(): void {
  db = null;
  dbPromise = null;
}

/**
 * Build a dynamic SQL UPDATE statement from a set of field updates.
 * Returns null if no fields to update.
 */
export function buildDynamicUpdate(
  table: string,
  idColumn: string,
  id: unknown,
  fields: [string, unknown][],
): { sql: string; params: unknown[] } | null {
  if (fields.length === 0) return null;

  const sets: string[] = [];
  const params: unknown[] = [];
  let idx = 1;

  for (const [column, value] of fields) {
    sets.push(`${column} = $${idx++}`);
    params.push(value);
  }

  params.push(id);
  return {
    sql: `UPDATE ${table} SET ${sets.join(", ")} WHERE ${idColumn} = $${idx}`,
    params,
  };
}

/**
 * Simple async mutex to serialize multi-step SQLite write blocks.
 */
let txQueue: Promise<void> = Promise.resolve();

export async function withTransaction(fn: (db: AppDatabase) => Promise<void>): Promise<void> {
  const prev = txQueue;
  let resolve!: () => void;
  txQueue = new Promise<void>((r) => {
    resolve = r;
  });

  try {
    await prev;
  } catch {
    // previous block errored — proceed with next
  }

  const database = await getDb();
  try {
    await fn(database);
  } finally {
    resolve();
  }
}

/**
 * Execute a SELECT query and return the first result or null.
 */
export async function selectFirstBy<T>(
  query: string,
  params: unknown[] = [],
): Promise<T | null> {
  const database = await getDb();
  const rows = await database.select<T[]>(query, params);
  return rows[0] ?? null;
}

/**
 * Execute a COUNT(*) query and return whether any rows exist.
 */
export async function existsBy(
  query: string,
  params: unknown[] = [],
): Promise<boolean> {
  const database = await getDb();
  const rows = await database.select<{ count: number }[]>(query, params);
  return (rows[0]?.count ?? 0) > 0;
}

/**
 * Convert a boolean to SQLite integer (0 or 1).
 */
export function boolToInt(value: boolean | undefined | null): number {
  return value ? 1 : 0;
}
