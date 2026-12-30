import { getDb } from "./connection";

export interface DbThread {
  id: string;
  account_id: string;
  subject: string | null;
  snippet: string | null;
  last_message_at: number | null;
  message_count: number;
  is_read: number;
  is_starred: number;
  is_important: number;
  has_attachments: number;
  is_snoozed: number;
  snooze_until: number | null;
  is_pinned: number;
  is_muted: number;
  from_name: string | null;
  from_address: string | null;
  to_addresses?: string | null;
  folder_snippet?: string | null;
  account_email?: string | null;
  picked_message_id?: string | null;
  label_ids_raw?: string | null;
}

type ThreadQueryScope = "inbox" | "sent" | "draft" | "folder" | "all";

function buildScopedThreadQuery(
  fromAndWhereSql: string,
  limitParam: string,
  offsetParam: string,
  scope: ThreadQueryScope,
): string {
  const ownerExpr = "(SELECT a.email FROM accounts a WHERE a.id = m2.account_id LIMIT 1)";
  let msgOrderPrefix = "";
  switch (scope) {
    case "inbox":
      msgOrderPrefix = `CASE
        WHEN m2.imap_folder = 'INBOX' AND lower(coalesce(m2.from_address, '')) != lower(coalesce(${ownerExpr}, '')) THEN 0
        WHEN lower(coalesce(m2.from_address, '')) != lower(coalesce(${ownerExpr}, '')) THEN 1
        WHEN m2.imap_folder = 'INBOX' THEN 2
        ELSE 3
      END ASC, `;
      break;
    case "sent":
      msgOrderPrefix = `CASE
        WHEN m2.imap_folder IN (SELECT l.imap_folder_path FROM labels l WHERE l.account_id = m2.account_id AND l.id = 'SENT' AND l.imap_folder_path IS NOT NULL) THEN 0
        WHEN lower(coalesce(m2.from_address, '')) = lower(coalesce(${ownerExpr}, '')) THEN 1
        ELSE 2
      END ASC, `;
      break;
    case "draft":
      msgOrderPrefix = `CASE
        WHEN m2.imap_folder IN (SELECT l.imap_folder_path FROM labels l WHERE l.account_id = m2.account_id AND l.id = 'DRAFT' AND l.imap_folder_path IS NOT NULL) THEN 0
        ELSE 1
      END ASC, `;
      break;
    case "folder":
      msgOrderPrefix = `CASE
        WHEN m2.imap_folder IN (SELECT l.imap_folder_path FROM labels l WHERE l.account_id = m2.account_id AND l.id = $2 AND l.imap_folder_path IS NOT NULL) THEN 0
        ELSE 1
      END ASC,
      CASE WHEN lower(coalesce(m2.from_address, '')) != lower(coalesce(${ownerExpr}, '')) THEN 0 ELSE 1 END ASC, `;
      break;
    default:
      msgOrderPrefix = "";
      break;
  }

  return `
    WITH paged_threads AS (
      SELECT
        t.id,
        t.account_id,
        t.subject,
        t.snippet,
        t.last_message_at,
        t.is_read,
        t.is_starred,
        t.is_important,
        t.has_attachments,
        t.is_snoozed,
        t.snooze_until,
        t.is_pinned,
        t.is_muted
      ${fromAndWhereSql}
      ORDER BY t.is_pinned DESC, t.last_message_at DESC
      LIMIT ${limitParam} OFFSET ${offsetParam}
    ),
    ranked_threads AS (
      SELECT
        p.*,
        (
          SELECT COUNT(DISTINCT COALESCE(NULLIF(LOWER(REPLACE(REPLACE(TRIM(m_cnt.message_id_header), '<', ''), '>', '')), ''), m_cnt.id))
          FROM messages m_cnt
          WHERE m_cnt.account_id = p.account_id AND m_cnt.thread_id = p.id
        ) AS message_count,
        (SELECT a.email FROM accounts a WHERE a.id = p.account_id LIMIT 1) AS account_email,
        (
          SELECT GROUP_CONCAT(tl_all.label_id, char(31))
          FROM thread_labels tl_all
          WHERE tl_all.account_id = p.account_id AND tl_all.thread_id = p.id
        ) AS label_ids_raw,
        (
          SELECT m2.id FROM messages m2
          WHERE m2.account_id = p.account_id AND m2.thread_id = p.id
          ORDER BY ${msgOrderPrefix}m2.date DESC
          LIMIT 1
        ) AS picked_message_id
      FROM paged_threads p
    )
    SELECT
      r.*,
      m.from_name,
      m.from_address,
      m.to_addresses,
      m.snippet AS folder_snippet
    FROM ranked_threads r
    LEFT JOIN messages m ON m.account_id = r.account_id AND m.id = r.picked_message_id
    ORDER BY r.is_pinned DESC, r.last_message_at DESC
  `;
}

export interface ThreadDateFilter {
  year?: number | null;
  month?: number | null; // 1..12
}

export type ThreadReadFilter = "all" | "read" | "unread";

function appendReadFilterClause(readFilter?: ThreadReadFilter): string {
  if (readFilter === "unread") return " AND t.is_read = 0";
  if (readFilter === "read") return " AND t.is_read = 1";
  return "";
}

const SYSTEM_FOLDER_LABELS = new Set(["TRASH", "SPAM", "STARRED", "SNOOZED"]);
const MSG_DATE_MS_EXPR = "(CASE WHEN m_df.date > 100000000000 THEN m_df.date ELSE m_df.date * 1000 END)";

function appendDateFilterClause(
  dateFilter: ThreadDateFilter | undefined,
  params: unknown[],
  matchAnyMessageInThread = false,
): string {
  const year = dateFilter?.year ?? null;
  const month = dateFilter?.month ?? null;
  if (year === null && month === null) return "";

  let threadCond = "";
  let msgCond = "";

  if (year !== null && month !== null) {
    const startMs = new Date(year, month - 1, 1).getTime();
    const endMs = new Date(year, month, 1).getTime();
    const startIdx = params.length + 1;
    const endIdx = params.length + 2;
    params.push(startMs, endMs);
    threadCond = `t.last_message_at >= $${startIdx} AND t.last_message_at < $${endIdx}`;
    msgCond = `${MSG_DATE_MS_EXPR} >= $${startIdx} AND ${MSG_DATE_MS_EXPR} < $${endIdx}`;
  } else if (year !== null) {
    const startMs = new Date(year, 0, 1).getTime();
    const endMs = new Date(year + 1, 0, 1).getTime();
    const startIdx = params.length + 1;
    const endIdx = params.length + 2;
    params.push(startMs, endMs);
    threadCond = `t.last_message_at >= $${startIdx} AND t.last_message_at < $${endIdx}`;
    msgCond = `${MSG_DATE_MS_EXPR} >= $${startIdx} AND ${MSG_DATE_MS_EXPR} < $${endIdx}`;
  } else {
    const monthIdx = params.length + 1;
    params.push(month);
    threadCond = `CAST(strftime('%m', t.last_message_at / 1000, 'unixepoch', 'localtime') AS INTEGER) = $${monthIdx}`;
    msgCond = `CAST(strftime('%m', ${MSG_DATE_MS_EXPR} / 1000, 'unixepoch', 'localtime') AS INTEGER) = $${monthIdx}`;
  }

  if (!matchAnyMessageInThread) {
    return ` AND ${threadCond}`;
  }

  return ` AND ((${threadCond}) OR EXISTS (SELECT 1 FROM messages m_df WHERE m_df.account_id = t.account_id AND m_df.thread_id = t.id AND ${msgCond}))`;
}

export async function getAvailableThreadYears(
  accountId: string,
): Promise<number[]> {
  const db = await getDb();
  const rows = await db.select<{ year: number | null }[]>(
    `SELECT DISTINCT CAST(strftime('%Y', last_message_at / 1000, 'unixepoch', 'localtime') AS INTEGER) AS year
     FROM threads
     WHERE account_id = $1 AND last_message_at IS NOT NULL AND last_message_at > 0
     ORDER BY year DESC`,
    [accountId],
  );
  return rows.map((r) => r.year).filter((y): y is number => y !== null && !Number.isNaN(y));
}

export async function getThreadsForAccount(
  accountId: string,
  labelId?: string,
  limit = 50,
  offset = 0,
  dateFilter?: ThreadDateFilter,
  readFilter?: ThreadReadFilter,
): Promise<DbThread[]> {
  const db = await getDb();
  const readClause = appendReadFilterClause(readFilter);
  if (labelId) {
    const scope: ThreadQueryScope =
      labelId === "INBOX"
        ? "inbox"
        : labelId === "SENT"
          ? "sent"
          : labelId === "DRAFT"
            ? "draft"
            : "folder";

    const params: unknown[] = [accountId, labelId, limit, offset];
    const isCustomLabelOrFolder = scope === "folder" && !SYSTEM_FOLDER_LABELS.has(labelId);
    const dateClause = appendDateFilterClause(dateFilter, params, isCustomLabelOrFolder);
    const sql = buildScopedThreadQuery(
      `FROM threads t
       WHERE t.account_id = $1
         AND EXISTS (
           SELECT 1 FROM thread_labels tl
           WHERE tl.account_id = t.account_id AND tl.thread_id = t.id AND tl.label_id = $2
         )${dateClause}${readClause}
         AND EXISTS (SELECT 1 FROM messages m_has WHERE m_has.account_id = t.account_id AND m_has.thread_id = t.id)`,
      "$3",
      "$4",
      scope,
    );
    return db.selectPriority
      ? db.selectPriority<DbThread[]>(sql, params)
      : db.select<DbThread[]>(sql, params);
  }

  // All Mail excludes Trash and Spam threads
  const params: unknown[] = [accountId, limit, offset];
  const dateClause = appendDateFilterClause(dateFilter, params);
  const sql = buildScopedThreadQuery(
    `FROM threads t
     WHERE t.account_id = $1
       AND NOT EXISTS (
         SELECT 1 FROM thread_labels tl
         WHERE tl.account_id = t.account_id AND tl.thread_id = t.id
           AND tl.label_id IN ('TRASH', 'SPAM')
       )
       AND EXISTS (SELECT 1 FROM messages m_has WHERE m_has.account_id = t.account_id AND m_has.thread_id = t.id)${dateClause}${readClause}`,
    "$2",
    "$3",
    "all",
  );
  return db.selectPriority
    ? db.selectPriority<DbThread[]>(sql, params)
    : db.select<DbThread[]>(sql, params);
}

export interface GetThreadsByIdsOptions {
  labelId?: string;
  readFilter?: ThreadReadFilter;
}

const THREAD_ID_CHUNK_SIZE = 200;

/**
 * Fetch full scoped thread records for a set of thread IDs (used when displaying
 * search results across the entire local mailbox rather than only the first 50-thread page).
 */
export async function getThreadsByIds(
  accountId: string,
  threadIds: string[],
  options?: GetThreadsByIdsOptions,
): Promise<DbThread[]> {
  const uniqueIds = Array.from(new Set(threadIds)).filter(Boolean);
  if (uniqueIds.length === 0) return [];

  const db = await getDb();
  const labelId = options?.labelId;
  const scope: ThreadQueryScope =
    labelId === "INBOX"
      ? "inbox"
      : labelId === "SENT"
        ? "sent"
        : labelId === "DRAFT"
          ? "draft"
          : "all";
  const readClause = appendReadFilterClause(options?.readFilter);
  const scopedLabelId = labelId && labelId.length > 0 ? labelId : null;

  const allRows: DbThread[] = [];
  for (let i = 0; i < uniqueIds.length; i += THREAD_ID_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + THREAD_ID_CHUNK_SIZE);
    const params: unknown[] = [accountId, ...chunk];
    const idPlaceholders = chunk.map((_, idx) => `$${idx + 2}`).join(", ");

    let folderClause: string;
    if (scopedLabelId) {
      const folderParamIdx = params.length + 1;
      params.push(scopedLabelId);
      folderClause = `AND EXISTS (
        SELECT 1 FROM thread_labels tl
        WHERE tl.account_id = t.account_id AND tl.thread_id = t.id AND tl.label_id = $${folderParamIdx}
      )`;
    } else {
      folderClause = `AND NOT EXISTS (
        SELECT 1 FROM thread_labels tl
        WHERE tl.account_id = t.account_id AND tl.thread_id = t.id AND tl.label_id IN ('TRASH', 'SPAM')
      )`;
    }

    const limitParamIdx = params.length + 1;
    const offsetParamIdx = params.length + 2;
    params.push(chunk.length, 0);

    const sql = buildScopedThreadQuery(
      `FROM threads t
       WHERE t.account_id = $1
         AND t.id IN (${idPlaceholders})
         ${folderClause}
         AND EXISTS (SELECT 1 FROM messages m_has WHERE m_has.account_id = t.account_id AND m_has.thread_id = t.id)${readClause}`,
      `$${limitParamIdx}`,
      `$${offsetParamIdx}`,
      scope,
    );

    const rows = await db.select<DbThread[]>(sql, params);
    allRows.push(...rows);
  }

  return allRows.sort((a, b) => {
    if (b.is_pinned !== a.is_pinned) return b.is_pinned - a.is_pinned;
    return (b.last_message_at ?? 0) - (a.last_message_at ?? 0);
  });
}

export async function getThreadsForCategory(
  accountId: string,
  category: string,
  limit = 50,
  offset = 0,
  dateFilter?: ThreadDateFilter,
  readFilter?: ThreadReadFilter,
): Promise<DbThread[]> {
  const db = await getDb();
  const readClause = appendReadFilterClause(readFilter);
  if (category === "Primary") {
    // Primary includes threads with NULL category (uncategorized)
    const params: unknown[] = [accountId, limit, offset];
    const dateClause = appendDateFilterClause(dateFilter, params);
    const sql = buildScopedThreadQuery(
      `FROM threads t
       WHERE t.account_id = $1
         AND EXISTS (
           SELECT 1 FROM thread_labels tl
           WHERE tl.account_id = t.account_id AND tl.thread_id = t.id AND tl.label_id = 'INBOX'
         )
         AND (
           NOT EXISTS (
             SELECT 1 FROM thread_categories tc
             WHERE tc.account_id = t.account_id AND tc.thread_id = t.id AND tc.category IS NOT NULL
           )
           OR EXISTS (
             SELECT 1 FROM thread_categories tc
             WHERE tc.account_id = t.account_id AND tc.thread_id = t.id AND tc.category = 'Primary'
           )
         )
         AND EXISTS (SELECT 1 FROM messages m_has WHERE m_has.account_id = t.account_id AND m_has.thread_id = t.id)${dateClause}${readClause}`,
      "$2",
      "$3",
      "inbox",
    );
    return db.selectPriority
      ? db.selectPriority<DbThread[]>(sql, params)
      : db.select<DbThread[]>(sql, params);
  }
  const params: unknown[] = [accountId, category, limit, offset];
  const dateClause = appendDateFilterClause(dateFilter, params);
  const sql = buildScopedThreadQuery(
    `FROM threads t
     WHERE t.account_id = $1
       AND EXISTS (
         SELECT 1 FROM thread_labels tl
         WHERE tl.account_id = t.account_id AND tl.thread_id = t.id AND tl.label_id = 'INBOX'
       )
       AND EXISTS (
         SELECT 1 FROM thread_categories tc
         WHERE tc.account_id = t.account_id AND tc.thread_id = t.id AND tc.category = $2
       )
       AND EXISTS (SELECT 1 FROM messages m_has WHERE m_has.account_id = t.account_id AND m_has.thread_id = t.id)${dateClause}${readClause}`,
    "$3",
    "$4",
    "inbox",
  );
  return db.selectPriority
    ? db.selectPriority<DbThread[]>(sql, params)
    : db.select<DbThread[]>(sql, params);
}

export async function upsertThread(thread: {
  id: string;
  accountId: string;
  subject: string | null;
  snippet: string | null;
  lastMessageAt: number | null;
  messageCount: number;
  isRead: boolean;
  isStarred: boolean;
  isImportant: boolean;
  hasAttachments: boolean;
}): Promise<void> {
  const db = await getDb();
  await db.execute(
    `INSERT INTO threads (id, account_id, subject, snippet, last_message_at, message_count, is_read, is_starred, is_important, has_attachments)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT(account_id, id) DO UPDATE SET
       subject = $3, snippet = $4, last_message_at = $5, message_count = $6,
       is_read = $7, is_starred = $8, is_important = $9, has_attachments = $10`,
    [
      thread.id,
      thread.accountId,
      thread.subject,
      thread.snippet,
      thread.lastMessageAt,
      thread.messageCount,
      thread.isRead ? 1 : 0,
      thread.isStarred ? 1 : 0,
      thread.isImportant ? 1 : 0,
      thread.hasAttachments ? 1 : 0,
    ],
  );
}

export async function setThreadLabels(
  accountId: string,
  threadId: string,
  labelIds: string[],
): Promise<void> {
  const db = await getDb();
  // Remove existing labels
  await db.execute(
    "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2",
    [accountId, threadId],
  );
  // Insert new labels
  for (const labelId of labelIds) {
    await db.execute(
      "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
      [accountId, threadId, labelId],
    );
  }
}

export async function getThreadLabelIds(
  accountId: string,
  threadId: string,
): Promise<string[]> {
  const db = await getDb();
  const rows = await db.select<{ label_id: string }[]>(
    "SELECT label_id FROM thread_labels WHERE account_id = $1 AND thread_id = $2",
    [accountId, threadId],
  );
  return rows.map((r) => r.label_id);
}

/**
 * Recompute aggregate thread statistics (message_count, snippet, last_message_at,
 * is_read, is_starred, has_attachments) from all persisted DB messages for a thread.
 * Prevents delta sync from overwriting existing counts when adding new replies.
 */
export async function recomputeThreadStats(
  accountId: string,
  threadId: string,
): Promise<{ isRead: boolean; isStarred: boolean; messageCount: number } | null> {
  const db = await getDb();
  const rawMsgs = await db.select<
    {
      id?: string;
      subject: string | null;
      snippet: string | null;
      date: number;
      is_read: number;
      is_starred: number;
      message_id_header?: string | null;
    }[]
  >(
    `SELECT id, subject, snippet, date, is_read, is_starred, message_id_header
     FROM messages
     WHERE account_id = $1 AND thread_id = $2
     ORDER BY date ASC`,
    [accountId, threadId],
  );

  if (rawMsgs.length === 0) return null;

  // Deduplicate rows sharing the same normalized RFC Message-ID so Sent + All Mail
  // copies count once, matching getMessagesForThread().
  const seenRfcIds = new Set<string>();
  const msgs = rawMsgs.filter((m) => {
    const bare = (m.message_id_header ?? "").trim().replace(/^<|>$/g, "").trim().toLowerCase();
    if (!bare) return true;
    if (seenRfcIds.has(bare)) return false;
    seenRfcIds.add(bare);
    return true;
  });

  const firstMsg = msgs[0]!;
  const lastMsg = msgs[msgs.length - 1]!;
  const isRead = msgs.every((m) => m.is_read === 1);
  const isStarred = msgs.some((m) => m.is_starred === 1);

  await db.execute(
    `UPDATE threads
     SET subject = COALESCE(subject, $1),
         snippet = $2,
         last_message_at = $3,
         message_count = $4,
         is_read = $5,
         is_starred = $6,
         has_attachments = CASE WHEN EXISTS (
           SELECT 1 FROM attachments a
           INNER JOIN messages m ON m.account_id = a.account_id AND m.id = a.message_id
           WHERE m.account_id = $7 AND m.thread_id = $8 AND a.is_inline = 0
         ) THEN 1 ELSE 0 END
     WHERE account_id = $7 AND id = $8`,
    [
      firstMsg.subject,
      lastMsg.snippet,
      lastMsg.date,
      msgs.length,
      isRead ? 1 : 0,
      isStarred ? 1 : 0,
      accountId,
      threadId,
    ],
  );

  return { isRead, isStarred, messageCount: msgs.length };
}

export async function getThreadById(
  accountId: string,
  threadId: string,
): Promise<DbThread | undefined> {
  const db = await getDb();
  const rows = await db.select<DbThread[]>(
    `SELECT
       t.id,
       t.account_id,
       t.subject,
       t.snippet,
       t.last_message_at,
       (
         SELECT COUNT(DISTINCT COALESCE(NULLIF(LOWER(REPLACE(REPLACE(TRIM(m_cnt.message_id_header), '<', ''), '>', '')), ''), m_cnt.id))
         FROM messages m_cnt
         WHERE m_cnt.account_id = t.account_id AND m_cnt.thread_id = t.id
       ) AS message_count,
       t.is_read,
       t.is_starred,
       t.is_important,
       t.has_attachments,
       t.is_snoozed,
       t.snooze_until,
       t.is_pinned,
       t.is_muted,
       m.from_name,
       m.from_address
     FROM threads t
     LEFT JOIN messages m ON m.account_id = t.account_id AND m.thread_id = t.id
       AND m.date = (SELECT MAX(m2.date) FROM messages m2 WHERE m2.account_id = t.account_id AND m2.thread_id = t.id)
     WHERE t.account_id = $1 AND t.id = $2
     LIMIT 1`,
    [accountId, threadId],
  );
  return rows[0];
}

export async function getThreadCountForAccount(accountId: string): Promise<number> {
  const db = await getDb();
  const rows = await db.select<{ count: number }[]>(
    "SELECT COUNT(*) as count FROM threads WHERE account_id = $1",
    [accountId],
  );
  return rows[0]?.count ?? 0;
}

export async function getUnreadInboxCount(): Promise<number> {
  const db = await getDb();
  const rows = await db.select<{ count: number }[]>(
    `SELECT COUNT(*) as count FROM threads t
     INNER JOIN thread_labels tl ON tl.account_id = t.account_id AND tl.thread_id = t.id
     WHERE tl.label_id = 'INBOX' AND t.is_read = 0`,
  );
  return rows[0]?.count ?? 0;
}

export interface AccountSidebarCounts {
  navCounts: Record<string, number>;
  labelCounts: Record<string, number>;
  categoryCounts: Record<string, number>;
}

const NAV_LABEL_ID_MAP: Record<string, string> = {
  INBOX: "inbox",
  STARRED: "starred",
  SNOOZED: "snoozed",
  SENT: "sent",
  DRAFT: "drafts",
  TRASH: "trash",
  SPAM: "spam",
};

/**
 * Fetch thread counts for all sidebar system folders, split-inbox categories,
 * and custom labels/IMAP folders for an account.
 */
export async function getSidebarFolderCounts(
  accountId: string,
): Promise<AccountSidebarCounts> {
  const db = await getDb();
  const [labelRows, allRows, categoryRows] = await Promise.all([
    db.select<{ label_id: string; count: number }[]>(
      `SELECT tl.label_id, COUNT(*) as count
       FROM thread_labels tl
       INNER JOIN threads t ON t.account_id = tl.account_id AND t.id = tl.thread_id
       WHERE tl.account_id = $1
         AND EXISTS (SELECT 1 FROM messages m_has WHERE m_has.account_id = t.account_id AND m_has.thread_id = t.id)
       GROUP BY tl.label_id`,
      [accountId],
    ),
    db.select<{ count: number }[]>(
      `SELECT COUNT(*) as count
       FROM threads t
       WHERE t.account_id = $1
         AND NOT EXISTS (
           SELECT 1 FROM thread_labels tl
           WHERE tl.account_id = t.account_id AND tl.thread_id = t.id
             AND tl.label_id IN ('TRASH', 'SPAM')
         )
         AND EXISTS (SELECT 1 FROM messages m_has WHERE m_has.account_id = t.account_id AND m_has.thread_id = t.id)`,
      [accountId],
    ),
    db.select<{ category: string; count: number }[]>(
      `SELECT COALESCE(tc.category, 'Primary') as category, COUNT(*) as count
       FROM threads t
       INNER JOIN thread_labels tl ON tl.account_id = t.account_id AND tl.thread_id = t.id
       LEFT JOIN thread_categories tc ON tc.account_id = t.account_id AND tc.thread_id = t.id
       WHERE t.account_id = $1 AND tl.label_id = 'INBOX'
         AND EXISTS (SELECT 1 FROM messages m_has WHERE m_has.account_id = t.account_id AND m_has.thread_id = t.id)
       GROUP BY COALESCE(tc.category, 'Primary')`,
      [accountId],
    ),
  ]);

  const navCounts: Record<string, number> = {
    all: allRows[0]?.count ?? 0,
  };
  const labelCounts: Record<string, number> = {};

  for (const row of labelRows) {
    const navId = NAV_LABEL_ID_MAP[row.label_id];
    if (navId) {
      navCounts[navId] = row.count;
    } else {
      labelCounts[row.label_id] = row.count;
    }
  }

  const categoryCounts: Record<string, number> = {};
  for (const row of categoryRows) {
    categoryCounts[row.category] = row.count;
  }

  return { navCounts, labelCounts, categoryCounts };
}

export async function deleteThread(
  accountId: string,
  threadId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "DELETE FROM threads WHERE account_id = $1 AND id = $2",
    [accountId, threadId],
  );
}

/**
 * Delete a thread only if it has no remaining messages in the `messages` table.
 * Prevents ON DELETE CASCADE from inadvertently wiping real messages during
 * placeholder thread cleanup.
 */
export async function deleteThreadIfEmpty(
  accountId: string,
  threadId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `DELETE FROM threads
     WHERE account_id = $1 AND id = $2
       AND NOT EXISTS (
         SELECT 1 FROM messages WHERE account_id = $1 AND thread_id = $2
       )`,
    [accountId, threadId],
  );
}

/**
 * Remove any orphan threads for an account that have zero associated messages.
 */
export async function deleteEmptyThreadsForAccount(
  accountId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `DELETE FROM threads
     WHERE account_id = $1
       AND NOT EXISTS (
         SELECT 1 FROM messages WHERE account_id = $1 AND thread_id = threads.id
       )`,
    [accountId],
  );
}

export async function deleteAllThreadsForAccount(
  accountId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "DELETE FROM threads WHERE account_id = $1",
    [accountId],
  );
}

export async function pinThread(
  accountId: string,
  threadId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "UPDATE threads SET is_pinned = 1 WHERE account_id = $1 AND id = $2",
    [accountId, threadId],
  );
}

export async function unpinThread(
  accountId: string,
  threadId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "UPDATE threads SET is_pinned = 0 WHERE account_id = $1 AND id = $2",
    [accountId, threadId],
  );
}

export async function muteThread(
  accountId: string,
  threadId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "UPDATE threads SET is_muted = 1 WHERE account_id = $1 AND id = $2",
    [accountId, threadId],
  );
}

export async function unmuteThread(
  accountId: string,
  threadId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "UPDATE threads SET is_muted = 0 WHERE account_id = $1 AND id = $2",
    [accountId, threadId],
  );
}

export async function getMutedThreadIds(
  accountId: string,
): Promise<Set<string>> {
  const db = await getDb();
  const rows = await db.select<{ id: string }[]>(
    "SELECT id FROM threads WHERE account_id = $1 AND is_muted = 1",
    [accountId],
  );
  return new Set(rows.map((r) => r.id));
}

/**
 * Given a list of candidate thread IDs, return the subset that already exist
 * in the local database with at least one message.
 */
export async function getExistingThreadIds(
  accountId: string,
  threadIds: readonly string[],
): Promise<Set<string>> {
  const existing = new Set<string>();
  if (threadIds.length === 0) return existing;

  const db = await getDb();
  const CHUNK = 400;
  for (let i = 0; i < threadIds.length; i += CHUNK) {
    const chunk = threadIds.slice(i, i + CHUNK);
    const placeholders = chunk.map((_, idx) => `$${idx + 2}`).join(", ");
    const rows = await db.select<{ id: string }[]>(
      `SELECT t.id FROM threads t
       WHERE t.account_id = $1
         AND t.id IN (${placeholders})
         AND EXISTS (SELECT 1 FROM messages m WHERE m.account_id = $1 AND m.thread_id = t.id)`,
      [accountId, ...chunk],
    );
    for (const r of rows) {
      existing.add(r.id);
    }
  }
  return existing;
}
