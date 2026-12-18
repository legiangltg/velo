import { getDb, selectFirstBy } from "./connection";
import { getCurrentUnixTimestamp } from "@/utils/timestamp";

export interface DbThreadNote {
  account_id: string;
  thread_id: string;
  note: string;
  created_at: number;
  updated_at: number;
}

export interface ThreadNoteWithContext extends DbThreadNote {
  subject: string | null;
  from_name: string | null;
  from_address: string | null;
  snippet: string | null;
  last_message_at: number | null;
}

export async function getThreadNote(
  accountId: string,
  threadId: string,
): Promise<DbThreadNote | null> {
  return selectFirstBy<DbThreadNote>(
    "SELECT * FROM thread_notes WHERE account_id = $1 AND thread_id = $2 LIMIT 1",
    [accountId, threadId],
  );
}

export async function upsertThreadNote(
  accountId: string,
  threadId: string,
  note: string,
): Promise<void> {
  const trimmed = note.trim();
  if (!trimmed) {
    await deleteThreadNote(accountId, threadId);
    return;
  }
  const db = await getDb();
  const now = getCurrentUnixTimestamp();
  await db.execute(
    `INSERT INTO thread_notes (account_id, thread_id, note, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $4)
     ON CONFLICT(account_id, thread_id) DO UPDATE SET
       note = $3, updated_at = $4`,
    [accountId, threadId, trimmed, now],
  );
}

export async function deleteThreadNote(
  accountId: string,
  threadId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "DELETE FROM thread_notes WHERE account_id = $1 AND thread_id = $2",
    [accountId, threadId],
  );
}

export async function getThreadNotesForThreads(
  accountId: string,
  threadIds: string[],
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (threadIds.length === 0) return result;
  const db = await getDb();
  const placeholders = threadIds.map((_, i) => `$${i + 2}`).join(",");
  const rows = await db.select<{ thread_id: string; note: string }[]>(
    `SELECT thread_id, note FROM thread_notes WHERE account_id = $1 AND thread_id IN (${placeholders})`,
    [accountId, ...threadIds],
  );
  for (const row of rows) {
    result.set(row.thread_id, row.note);
  }
  return result;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export async function getAllNotesForAccount(
  accountId: string,
  searchQuery?: string,
): Promise<ThreadNoteWithContext[]> {
  const db = await getDb();
  const trimmed = searchQuery?.trim();
  const params: unknown[] = [accountId];

  let searchClause = "";
  if (trimmed) {
    const pattern = `%${escapeLikePattern(trimmed.toLowerCase())}%`;
    params.push(pattern);
    searchClause = `
      AND (
        lower(n.note) LIKE $2 ESCAPE '\\'
        OR lower(coalesce(t.subject, '')) LIKE $2 ESCAPE '\\'
        OR EXISTS (
          SELECT 1 FROM messages m
          WHERE m.account_id = n.account_id
            AND m.thread_id = n.thread_id
            AND (
              lower(coalesce(m.from_name, '')) LIKE $2 ESCAPE '\\'
              OR lower(coalesce(m.from_address, '')) LIKE $2 ESCAPE '\\'
            )
        )
      )
    `;
  }

  return db.select<ThreadNoteWithContext[]>(
    `SELECT
       n.*,
       t.subject,
       t.snippet,
       t.last_message_at,
       (
         SELECT m.from_name FROM messages m
         WHERE m.account_id = n.account_id AND m.thread_id = n.thread_id
         ORDER BY m.date DESC LIMIT 1
       ) AS from_name,
       (
         SELECT m.from_address FROM messages m
         WHERE m.account_id = n.account_id AND m.thread_id = n.thread_id
         ORDER BY m.date DESC LIMIT 1
       ) AS from_address
     FROM thread_notes n
     LEFT JOIN threads t ON t.account_id = n.account_id AND t.id = n.thread_id
     WHERE n.account_id = $1${searchClause}
     ORDER BY n.updated_at DESC`,
    params,
  );
}
