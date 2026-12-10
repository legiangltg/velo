import Database from "@tauri-apps/plugin-sql";
import { getPortableConfig } from "@/utils/portable";

let db: Database | null = null;
let dbPromise: Promise<Database> | null = null;

export async function getDb(): Promise<Database> {
  if (db) return db;
  if (!dbPromise) {
    dbPromise = (async () => {
      const config = await getPortableConfig();
      const loaded = await Database.load(config.db_url);
      // Enable WAL journal mode so concurrent UI reads never block background sync writes.
      await loaded.execute("PRAGMA journal_mode = WAL", []).catch(() => {});
      await loaded.execute("PRAGMA synchronous = NORMAL", []).catch(() => {});
      db = loaded;
      return loaded;
    })();
  }
  return dbPromise;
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
 *
 * NOTE: tauri-plugin-sql executes each query on a multi-connection `sqlx::Pool<Sqlite>`
 * without pinning a connection across JS IPC calls. Issuing `BEGIN TRANSACTION` / `COMMIT`
 * across separate `execute()` calls can hit different pool connections and self-deadlock
 * with `SQLITE_BUSY` ("database is locked"), so we serialize logical write blocks via
 * `txQueue` and rely on SQLite WAL mode + auto-commit statements instead.
 */
let txQueue: Promise<void> = Promise.resolve();

export async function withTransaction(fn: (db: Database) => Promise<void>): Promise<void> {
  // Queue this write block behind any currently-running one.
  const prev = txQueue;
  let resolve!: () => void;
  txQueue = new Promise<void>((r) => {
    resolve = r;
  });

  try {
    await prev; // wait for previous block to finish
  } catch {
    // previous block errored — that's fine, we can still proceed
  }

  const database = await getDb();
  try {
    await fn(database);
  } finally {
    resolve(); // always unblock the next queued block
  }
}

/**
 * Execute a SELECT query and return the first result or null.
 */
export async function selectFirstBy<T>(
  query: string,
  params: unknown[] = [],
): Promise<T | null> {
  const db = await getDb();
  const rows = await db.select<T[]>(query, params);
  return rows[0] ?? null;
}

/**
 * Execute a COUNT(*) query and return whether any rows exist.
 */
export async function existsBy(
  query: string,
  params: unknown[] = [],
): Promise<boolean> {
  const db = await getDb();
  const rows = await db.select<{ count: number }[]>(query, params);
  return (rows[0]?.count ?? 0) > 0;
}

/**
 * Convert a boolean to SQLite integer (0 or 1).
 */
export function boolToInt(value: boolean | undefined | null): number {
  return value ? 1 : 0;
}
