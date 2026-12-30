import { getDb } from "./connection";

export interface DbMessage {
  id: string;
  account_id: string;
  thread_id: string;
  from_address: string | null;
  from_name: string | null;
  to_addresses: string | null;
  cc_addresses: string | null;
  bcc_addresses: string | null;
  reply_to: string | null;
  subject: string | null;
  snippet: string | null;
  date: number;
  is_read: number;
  is_starred: number;
  body_html: string | null;
  body_text: string | null;
  body_cached: number;
  raw_size: number | null;
  internal_date: number | null;
  list_unsubscribe: string | null;
  list_unsubscribe_post: string | null;
  auth_results: string | null;
  message_id_header: string | null;
  references_header: string | null;
  in_reply_to_header: string | null;
  imap_uid: number | null;
  imap_folder: string | null;
  attachment_count?: number | null;
  attachment_names?: string | null;
}

export function normalizeMessageIdHeader(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.trim().replace(/^<|>$/g, "").trim().toLowerCase();
}

function normalizeSubjectForDedupe(subject: string | null | undefined): string {
  if (!subject) return "";
  return subject
    .trim()
    .replace(/^(?:(?:re|fwd|fw)(?:\[\d+\])?|aw|sv|trả\s*lời|chuyển\s*tiếp|v\/v)\s*:\s*/gi, "")
    .trim()
    .toLowerCase();
}

function messageCopyPriority(msg: DbMessage): number {
  let score = 0;
  if (msg.imap_uid !== null && msg.imap_uid !== undefined) score += 100;
  const folderLower = (msg.imap_folder ?? "").toLowerCase();
  if (folderLower && !folderLower.includes("all mail") && !folderLower.endsWith("/all")) {
    score += 20;
  }
  if (msg.body_cached === 1 || msg.body_html || msg.body_text) score += 10;
  return score;
}

/**
 * Deduplicate messages within a single thread view:
 * 1) Collapses multiple folder/placeholder copies sharing the same RFC Message-ID
 *    (keeping the synced server copy over local `imap-sent-*` placeholders and
 *    non-All-Mail folder copies over `[Gmail]/All Mail`).
 * 2) Hides leftover `imap-sent-*` placeholders (`imap_uid === null`) when a
 *    synced server copy from the same sender with the same normalized subject
 *    and timestamp within ±3 minutes already exists in the thread.
 */
export function deduplicateThreadMessages(rows: DbMessage[]): DbMessage[] {
  if (rows.length <= 1) return rows;

  const byRfcId = new Map<string, DbMessage>();
  const noRfcId: DbMessage[] = [];

  for (const msg of rows) {
    const key = normalizeMessageIdHeader(msg.message_id_header);
    if (!key) {
      noRfcId.push(msg);
      continue;
    }
    const existing = byRfcId.get(key);
    if (!existing || messageCopyPriority(msg) > messageCopyPriority(existing)) {
      byRfcId.set(key, msg);
    }
  }

  const dedupedById = [...byRfcId.values(), ...noRfcId];
  const syncedCopies = dedupedById.filter(
    (m) => m.imap_uid !== null && m.imap_uid !== undefined,
  );

  const filtered = dedupedById.filter((m) => {
    if (
      m.imap_uid === null &&
      m.id.startsWith("imap-sent-") &&
      syncedCopies.length > 0
    ) {
      const mFrom = (m.from_address ?? "").trim().toLowerCase();
      const mSubj = normalizeSubjectForDedupe(m.subject);
      const mDate = m.date > 100_000_000_000 ? m.date : m.date * 1000;
      const hasMatchingServerCopy = syncedCopies.some((srv) => {
        const srvFrom = (srv.from_address ?? "").trim().toLowerCase();
        const srvSubj = normalizeSubjectForDedupe(srv.subject);
        const srvDate = srv.date > 100_000_000_000 ? srv.date : srv.date * 1000;
        return (
          Boolean(mFrom) &&
          mFrom === srvFrom &&
          mSubj === srvSubj &&
          Math.abs(srvDate - mDate) <= 180_000
        );
      });
      if (hasMatchingServerCopy) return false;
    }
    return true;
  });

  return filtered.sort((a, b) => a.date - b.date);
}

export async function getMessagesForThread(
  accountId: string,
  threadId: string,
): Promise<DbMessage[]> {
  const db = await getDb();
  const sql = `SELECT m.*,
       (
         SELECT COUNT(DISTINCT COALESCE(NULLIF(a.filename, ''), a.id) || ':' || COALESCE(a.size, -1))
         FROM attachments a
         WHERE a.account_id = m.account_id
           AND a.message_id = m.id
           AND NOT (a.is_inline = 1 AND (a.filename IS NULL OR a.filename = ''))
           AND (a.content_id IS NULL OR a.content_id = '' OR m.body_html IS NULL OR instr(lower(m.body_html), 'cid:' || lower(a.content_id)) = 0)
       ) AS attachment_count,
       (
         SELECT GROUP_CONCAT(a2.filename, char(31))
         FROM attachments a2
         WHERE a2.account_id = m.account_id
           AND a2.message_id = m.id
           AND a2.filename IS NOT NULL
           AND a2.filename != ''
           AND (a2.content_id IS NULL OR a2.content_id = '' OR m.body_html IS NULL OR instr(lower(m.body_html), 'cid:' || lower(a2.content_id)) = 0)
       ) AS attachment_names
     FROM messages m
     WHERE m.account_id = $1 AND m.thread_id = $2
     ORDER BY m.date ASC`;
  const rows = db.selectPriority
    ? await db.selectPriority<DbMessage[]>(sql, [accountId, threadId])
    : await db.select<DbMessage[]>(sql, [accountId, threadId]);
  return deduplicateThreadMessages(rows);
}

export async function getMessageById(
  accountId: string,
  messageId: string,
): Promise<DbMessage | null> {
  const db = await getDb();
  const rows = await db.select<DbMessage[]>(
    "SELECT * FROM messages WHERE account_id = $1 AND id = $2 LIMIT 1",
    [accountId, messageId],
  );
  return rows[0] ?? null;
}

export async function upsertMessage(msg: {
  id: string;
  accountId: string;
  threadId: string;
  fromAddress: string | null;
  fromName: string | null;
  toAddresses: string | null;
  ccAddresses: string | null;
  bccAddresses: string | null;
  replyTo: string | null;
  subject: string | null;
  snippet: string | null;
  date: number;
  isRead: boolean;
  isStarred: boolean;
  bodyHtml: string | null;
  bodyText: string | null;
  rawSize: number | null;
  internalDate: number | null;
  listUnsubscribe?: string | null;
  listUnsubscribePost?: string | null;
  authResults?: string | null;
  messageIdHeader?: string | null;
  referencesHeader?: string | null;
  inReplyToHeader?: string | null;
  imapUid?: number | null;
  imapFolder?: string | null;
}): Promise<void> {
  const db = await getDb();
  await db.execute(
    `INSERT INTO messages (id, account_id, thread_id, from_address, from_name, to_addresses, cc_addresses, bcc_addresses, reply_to, subject, snippet, date, is_read, is_starred, body_html, body_text, body_cached, raw_size, internal_date, list_unsubscribe, list_unsubscribe_post, auth_results, message_id_header, references_header, in_reply_to_header, imap_uid, imap_folder)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27)
     ON CONFLICT(account_id, id) DO UPDATE SET
       from_address = $4, from_name = $5, to_addresses = $6, cc_addresses = $7,
       bcc_addresses = $8, reply_to = $9, subject = $10, snippet = $11,
       date = $12, is_read = $13, is_starred = $14,
       body_html = COALESCE($15, body_html), body_text = COALESCE($16, body_text),
       body_cached = CASE WHEN $15 IS NOT NULL THEN 1 ELSE body_cached END,
       raw_size = $18, internal_date = $19, list_unsubscribe = $20, list_unsubscribe_post = $21,
       auth_results = $22, message_id_header = COALESCE($23, message_id_header),
       references_header = COALESCE($24, references_header),
       in_reply_to_header = COALESCE($25, in_reply_to_header),
       imap_uid = COALESCE($26, imap_uid), imap_folder = COALESCE($27, imap_folder)`,
    [
      msg.id,
      msg.accountId,
      msg.threadId,
      msg.fromAddress,
      msg.fromName,
      msg.toAddresses,
      msg.ccAddresses,
      msg.bccAddresses,
      msg.replyTo,
      msg.subject,
      msg.snippet,
      msg.date,
      msg.isRead ? 1 : 0,
      msg.isStarred ? 1 : 0,
      msg.bodyHtml,
      msg.bodyText,
      msg.bodyHtml ? 1 : 0,
      msg.rawSize,
      msg.internalDate,
      msg.listUnsubscribe ?? null,
      msg.listUnsubscribePost ?? null,
      msg.authResults ?? null,
      msg.messageIdHeader ?? null,
      msg.referencesHeader ?? null,
      msg.inReplyToHeader ?? null,
      msg.imapUid ?? null,
      msg.imapFolder ?? null,
    ],
  );
}

export async function deleteMessage(
  accountId: string,
  messageId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "DELETE FROM messages WHERE account_id = $1 AND id = $2",
    [accountId, messageId],
  );
}

export async function updateMessageThreadIds(
  accountId: string,
  messageIds: string[],
  threadId: string,
): Promise<void> {
  const db = await getDb();
  // SQLite variable limit is 999; process in chunks
  for (let i = 0; i < messageIds.length; i += 500) {
    const chunk = messageIds.slice(i, i + 500);
    const placeholders = chunk.map((_, idx) => `$${idx + 3}`).join(", ");
    await db.execute(
      `UPDATE messages SET thread_id = $1 WHERE account_id = $2 AND id IN (${placeholders})`,
      [threadId, accountId, ...chunk],
    );
  }
}

export async function deleteAllMessagesForAccount(
  accountId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "DELETE FROM messages WHERE account_id = $1",
    [accountId],
  );
}

/**
 * Get recent sent messages for an account, matching from_address to account email.
 * Used for writing style analysis.
 */
export async function getRecentSentMessages(
  accountId: string,
  accountEmail: string,
  limit: number = 15,
): Promise<DbMessage[]> {
  const db = await getDb();
  return db.select<DbMessage[]>(
    `SELECT * FROM messages
     WHERE account_id = $1 AND LOWER(from_address) = LOWER($2)
       AND body_text IS NOT NULL AND LENGTH(body_text) > 50
     ORDER BY date DESC LIMIT $3`,
    [accountId, accountEmail, limit],
  );
}

/**
 * Delete local placeholder rows (imap_uid IS NULL, e.g. optimistically moved/sent
 * messages) once the real server copy with the same RFC Message-ID has synced.
 * Returns the earliest preserved positive `date` (ms) from deleted placeholders so
 * IMAP servers that reset INTERNALDATE on MOVE do not overwrite the original date.
 */
export async function deleteMovedPlaceholdersByMessageId(
  accountId: string,
  messageIdHeader: string,
): Promise<number | null> {
  const bare = messageIdHeader.trim().replace(/^<|>$/g, "");
  if (!bare) return null;
  const bracketed = `<${bare}>`;

  const db = await getDb();
  const placeholderRows = await db.select<{ thread_id: string; date?: number | null }[]>(
    `SELECT DISTINCT thread_id, date FROM messages
     WHERE account_id = $1 AND imap_uid IS NULL
       AND (LOWER(message_id_header) = LOWER($2) OR LOWER(message_id_header) = LOWER($3))`,
    [accountId, bare, bracketed],
  );

  let preservedDate: number | null = null;
  for (const row of placeholderRows) {
    if (typeof row.date === "number" && Number.isFinite(row.date) && row.date > 0) {
      const dateMs = row.date > 100_000_000_000 ? row.date : row.date * 1000;
      if (preservedDate === null || dateMs < preservedDate) {
        preservedDate = dateMs;
      }
    }
  }

  await db.execute(
    `DELETE FROM messages
     WHERE account_id = $1 AND imap_uid IS NULL
       AND (LOWER(message_id_header) = LOWER($2) OR LOWER(message_id_header) = LOWER($3))`,
    [accountId, bare, bracketed],
  );

  const uniqueThreadIds = new Set(placeholderRows.map((r) => r.thread_id));
  for (const threadId of uniqueThreadIds) {
    await db.execute(
      `DELETE FROM thread_labels
       WHERE account_id = $1 AND thread_id = $2
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.account_id = $1 AND m.thread_id = $2)`,
      [accountId, threadId],
    );
    await db.execute(
      `DELETE FROM threads
       WHERE account_id = $1 AND id = $2
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.account_id = $1 AND m.thread_id = $2)`,
      [accountId, threadId],
    );
    await db.execute(
      `UPDATE threads
       SET message_count = (SELECT COUNT(*) FROM messages m WHERE m.account_id = $1 AND m.thread_id = $2)
       WHERE account_id = $1 AND id = $2
         AND EXISTS (SELECT 1 FROM messages m WHERE m.account_id = $1 AND m.thread_id = $2)`,
      [accountId, threadId],
    );
  }

  return preservedDate;
}

export interface SuppressedImapUidEntry {
  imapFolder: string;
  imapUid: number;
  keeperThreadId?: string | null;
  rfcMessageId?: string | null;
  messageDate?: number | null;
}

export interface ActiveServerMessageRef {
  id: string;
  threadId: string;
  rfcMessageId: string;
}

/**
 * Record IMAP (folder, uid) pairs whose duplicate copy was removed or skipped so
 * period syncs, missing-UID audits, and resumed syncs never re-download them.
 */
export async function recordSuppressedImapUids(
  accountId: string,
  entries: readonly SuppressedImapUidEntry[],
): Promise<void> {
  if (!accountId || entries.length === 0) return;

  const deduped = new Map<string, SuppressedImapUidEntry>();
  for (const entry of entries) {
    if (!entry.imapFolder || entry.imapUid == null || !Number.isFinite(entry.imapUid)) continue;
    deduped.set(`${entry.imapFolder}\u0000${entry.imapUid}`, entry);
  }
  const uniqueEntries = [...deduped.values()];
  if (uniqueEntries.length === 0) return;

  const db = await getDb();
  // 5 variables per row (+1 accountId) -> 100 rows = 501 params (under SQLite 999 limit)
  for (let i = 0; i < uniqueEntries.length; i += 100) {
    const chunk = uniqueEntries.slice(i, i + 100);
    const params: unknown[] = [accountId];
    const valueTuples = chunk.map((entry) => {
      const folderIdx = params.length + 1;
      const uidIdx = params.length + 2;
      const keeperIdx = params.length + 3;
      const rfcIdx = params.length + 4;
      const dateIdx = params.length + 5;
      params.push(
        entry.imapFolder,
        entry.imapUid,
        entry.keeperThreadId ?? null,
        entry.rfcMessageId ? normalizeMessageIdHeader(entry.rfcMessageId) || null : null,
        entry.messageDate ?? null,
      );
      return `($1, $${folderIdx}, $${uidIdx}, $${keeperIdx}, $${rfcIdx}, $${dateIdx})`;
    });
    await db.execute(
      `INSERT OR REPLACE INTO suppressed_imap_uids
         (account_id, imap_folder, imap_uid, keeper_thread_id, rfc_message_id, message_date)
       VALUES ${valueTuples.join(", ")}`,
      params,
    );
  }
}

/**
 * Return UIDs in `folderPath` that were intentionally suppressed as duplicates.
 */
export async function getSuppressedImapUidsForFolder(
  accountId: string,
  folderPath: string,
): Promise<number[]> {
  const db = await getDb();
  const rows = await db.select<{ imap_uid: number }[]>(
    `SELECT imap_uid FROM suppressed_imap_uids
     WHERE account_id = $1 AND imap_folder = $2`,
    [accountId, folderPath],
  );
  return rows.map((r) => r.imap_uid);
}

/**
 * Clear suppressed UIDs for a folder (e.g. when server UIDVALIDITY changes).
 */
export async function clearSuppressedImapUidsForFolder(
  accountId: string,
  folderPath: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "DELETE FROM suppressed_imap_uids WHERE account_id = $1 AND imap_folder = $2",
    [accountId, folderPath],
  );
}

/**
 * Look up existing active, non-placeholder messages in SQLite by normalized RFC Message-ID.
 * Excludes Trash, Spam, Draft threads and local `imap-sent-*` placeholders.
 */
export async function findActiveServerMessagesByRfcIds(
  accountId: string,
  rfcMessageIds: readonly string[],
): Promise<Map<string, ActiveServerMessageRef>> {
  const result = new Map<string, ActiveServerMessageRef>();
  if (!accountId || rfcMessageIds.length === 0) return result;

  const variants = new Set<string>();
  for (const raw of rfcMessageIds) {
    const trimmed = raw.trim();
    const bare = normalizeMessageIdHeader(trimmed);
    if (!bare || /^synthetic-/i.test(bare)) continue;
    const rawBare = trimmed.replace(/^<|>$/g, "").trim();
    if (rawBare) {
      variants.add(rawBare);
      variants.add(`<${rawBare}>`);
    }
    variants.add(bare);
    variants.add(`<${bare}>`);
  }
  const candidateList = [...variants];
  if (candidateList.length === 0) return result;

  const db = await getDb();
  for (let i = 0; i < candidateList.length; i += 200) {
    const chunk = candidateList.slice(i, i + 200);
    const placeholders = chunk.map((_, idx) => `$${idx + 2}`).join(", ");
    const rows = await db.select<
      { id: string; thread_id: string; message_id_header: string | null }[]
    >(
      `SELECT m.id, m.thread_id, m.message_id_header
       FROM messages m
       WHERE m.account_id = $1
         AND m.id NOT LIKE 'imap-sent-%'
         AND m.message_id_header IN (${placeholders})
         AND NOT EXISTS (
           SELECT 1 FROM thread_labels tl
           WHERE tl.account_id = m.account_id
             AND tl.thread_id = m.thread_id
             AND tl.label_id IN ('TRASH', 'SPAM', 'DRAFT')
         )`,
      [accountId, ...chunk],
    );
    for (const row of rows) {
      const key = normalizeMessageIdHeader(row.message_id_header);
      if (!key || result.has(key)) continue;
      result.set(key, {
        id: row.id,
        threadId: row.thread_id,
        rfcMessageId: key,
      });
    }
  }

  return result;
}

const SKIPPED_CROSS_FOLDER_LABELS = new Set([
  "TRASH",
  "SPAM",
  "DRAFT",
  "all-mail",
  "UNREAD",
  "STARRED",
]);

/**
 * Attach non-special folder/user labels from a suppressed duplicate copy onto
 * the kept thread so the thread remains visible across every matching folder in Velo.
 */
export async function mergeFolderLabelsOntoThread(
  accountId: string,
  threadId: string,
  labelIds: readonly string[],
): Promise<void> {
  if (!accountId || !threadId || labelIds.length === 0) return;
  const toAdd = Array.from(new Set(labelIds)).filter(
    (lid) => Boolean(lid) && !SKIPPED_CROSS_FOLDER_LABELS.has(lid),
  );
  if (toAdd.length === 0) return;

  const db = await getDb();
  for (const labelId of toAdd) {
    await db.execute(
      "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
      [accountId, threadId, labelId],
    );
  }
}

/**
 * Return distinct IMAP UIDs already stored locally (or intentionally suppressed as
 * cross-folder duplicates) for a folder so resumed/missing syncs never re-download them.
 */
export async function getSyncedImapUidsForFolder(
  accountId: string,
  folderPath: string,
): Promise<number[]> {
  const db = await getDb();
  const rows = await db.select<{ imap_uid: number }[]>(
    `SELECT imap_uid FROM messages
     WHERE account_id = $1 AND imap_folder = $2 AND imap_uid IS NOT NULL
     UNION
     SELECT imap_uid FROM suppressed_imap_uids
     WHERE account_id = $1 AND imap_folder = $2`,
    [accountId, folderPath],
  );
  return rows.map((r) => r.imap_uid);
}

/**
 * Remove locally cached messages in `folderPath` whose IMAP UIDs no longer exist
 * on the server (expunged or moved elsewhere), updating thread labels & counts.
 */
export async function pruneVanishedFolderMessages(
  accountId: string,
  folderPath: string,
  folderLabelId: string,
  serverUids: number[],
  maxUidToCheck: number,
  minDateMs: number,
): Promise<number> {
  if (maxUidToCheck <= 0) return 0;

  const db = await getDb();
  const localRows = await db.select<
    { id: string; thread_id: string; imap_uid: number }[]
  >(
    `SELECT id, thread_id, imap_uid FROM messages
     WHERE account_id = $1 AND imap_folder = $2
       AND imap_uid IS NOT NULL AND imap_uid <= $3 AND date >= $4`,
    [accountId, folderPath, maxUidToCheck, minDateMs],
  );

  if (localRows.length === 0) return 0;

  const serverUidSet = new Set(serverUids);
  const vanished = localRows.filter((r) => !serverUidSet.has(r.imap_uid));
  if (vanished.length === 0) return 0;

  const affectedThreadIds = new Set<string>();
  for (let i = 0; i < vanished.length; i += 500) {
    const chunk = vanished.slice(i, i + 500);
    const placeholders = chunk.map((_, idx) => `$${idx + 2}`).join(", ");
    for (const row of chunk) {
      affectedThreadIds.add(row.thread_id);
    }
    await db.execute(
      `DELETE FROM messages WHERE account_id = $1 AND id IN (${placeholders})`,
      [accountId, ...chunk.map((r) => r.id)],
    );
  }

  // Import lazily to avoid circular module init if any
  const { recomputeThreadStats, deleteThreadIfEmpty } = await import("./threads");

  for (const tid of affectedThreadIds) {
    const remaining = await db.select<{ count: number }[]>(
      "SELECT COUNT(*) as count FROM messages WHERE account_id = $1 AND thread_id = $2",
      [accountId, tid],
    );
    const totalLeft = remaining[0]?.count ?? 0;
    if (totalLeft === 0) {
      await deleteThreadIfEmpty(accountId, tid);
      continue;
    }

    // Remove the folder label if no remaining message in the thread is in a folder mapped to it
    const sameLabelMsgs = await db.select<{ count: number }[]>(
      `SELECT COUNT(*) as count FROM messages m
       INNER JOIN labels l ON l.account_id = m.account_id AND l.imap_folder_path = m.imap_folder
       WHERE m.account_id = $1 AND m.thread_id = $2 AND l.id = $3`,
      [accountId, tid, folderLabelId],
    );
    if ((sameLabelMsgs[0]?.count ?? 0) === 0) {
      await db.execute(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = $3",
        [accountId, tid, folderLabelId],
      );
    }
    await recomputeThreadStats(accountId, tid);
  }

  return vanished.length;
}
