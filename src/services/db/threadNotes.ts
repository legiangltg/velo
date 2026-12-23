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
  message_id?: string | null;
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

export async function getMessageNotesForThread(
  accountId: string,
  threadId: string,
): Promise<Map<string, string>> {
  const db = await getDb();
  const rows = await db.select<{ message_id: string; note: string }[]>(
    `SELECT mn.message_id, mn.note
     FROM message_notes mn
     LEFT JOIN messages m ON m.account_id = mn.account_id AND m.id = mn.message_id
     WHERE mn.account_id = $1 AND COALESCE(m.thread_id, mn.thread_id) = $2`,
    [accountId, threadId],
  );
  const result = new Map<string, string>();
  for (const row of rows) {
    result.set(row.message_id, row.note);
  }
  return result;
}

export async function upsertMessageNote(
  accountId: string,
  messageId: string,
  threadId: string,
  note: string,
): Promise<void> {
  const trimmed = note.trim();
  if (!trimmed) {
    await deleteMessageNote(accountId, messageId);
    return;
  }
  const db = await getDb();
  const now = getCurrentUnixTimestamp();
  await db.execute(
    `INSERT INTO message_notes (account_id, message_id, thread_id, note, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $5)
     ON CONFLICT(account_id, message_id) DO UPDATE SET
       thread_id = $3, note = $4, updated_at = $5`,
    [accountId, messageId, threadId, trimmed, now],
  );
}

export async function deleteMessageNote(
  accountId: string,
  messageId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "DELETE FROM message_notes WHERE account_id = $1 AND message_id = $2",
    [accountId, messageId],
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
    `SELECT thread_id, note FROM (
       SELECT COALESCE(m.thread_id, mn.thread_id) AS thread_id, mn.note, mn.updated_at, 0 AS priority
       FROM message_notes mn
       LEFT JOIN messages m ON m.account_id = mn.account_id AND m.id = mn.message_id
       WHERE mn.account_id = $1 AND COALESCE(m.thread_id, mn.thread_id) IN (${placeholders})
       UNION ALL
       SELECT thread_id, note, updated_at, 1 AS priority
       FROM thread_notes
       WHERE account_id = $1 AND thread_id IN (${placeholders})
     )
     ORDER BY priority ASC, updated_at ASC`,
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

  let threadSearchClause = "";
  let msgSearchClause = "";
  if (trimmed) {
    const pattern = `%${escapeLikePattern(trimmed.toLowerCase())}%`;
    params.push(pattern);
    threadSearchClause = `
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
    msgSearchClause = `
      AND (
        lower(mn.note) LIKE $2 ESCAPE '\\'
        OR lower(coalesce(m.subject, t.subject, '')) LIKE $2 ESCAPE '\\'
        OR lower(coalesce(m.from_name, '')) LIKE $2 ESCAPE '\\'
        OR lower(coalesce(m.from_address, '')) LIKE $2 ESCAPE '\\'
      )
    `;
  }

  return db.select<ThreadNoteWithContext[]>(
    `SELECT * FROM (
       SELECT
         n.account_id,
         n.thread_id,
         NULL AS message_id,
         n.note,
         n.created_at,
         n.updated_at,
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
       WHERE n.account_id = $1${threadSearchClause}
       UNION ALL
       SELECT
         mn.account_id,
         COALESCE(m.thread_id, mn.thread_id) AS thread_id,
         mn.message_id,
         mn.note,
         mn.created_at,
         mn.updated_at,
         COALESCE(m.subject, t.subject) AS subject,
         COALESCE(m.snippet, t.snippet) AS snippet,
         COALESCE(m.date, t.last_message_at) AS last_message_at,
         m.from_name,
         m.from_address
       FROM message_notes mn
       LEFT JOIN messages m ON m.account_id = mn.account_id AND m.id = mn.message_id
       LEFT JOIN threads t ON t.account_id = mn.account_id AND t.id = COALESCE(m.thread_id, mn.thread_id)
       WHERE mn.account_id = $1${msgSearchClause}
     )
     ORDER BY updated_at DESC`,
    params,
  );
}
