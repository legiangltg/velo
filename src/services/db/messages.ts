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
}

export async function getMessagesForThread(
  accountId: string,
  threadId: string,
): Promise<DbMessage[]> {
  const db = await getDb();
  return db.select<DbMessage[]>(
    "SELECT * FROM messages WHERE account_id = $1 AND thread_id = $2 ORDER BY date ASC",
    [accountId, threadId],
  );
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
       AND (message_id_header = $2 OR message_id_header = $3)`,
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
       AND (message_id_header = $2 OR message_id_header = $3)`,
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
  }

  return preservedDate;
}

/**
 * Return distinct IMAP UIDs already stored locally for a folder so resumed
 * syncs never re-download messages that are already in SQLite.
 */
export async function getSyncedImapUidsForFolder(
  accountId: string,
  folderPath: string,
): Promise<number[]> {
  const db = await getDb();
  const rows = await db.select<{ imap_uid: number }[]>(
    `SELECT DISTINCT imap_uid FROM messages
     WHERE account_id = $1 AND imap_folder = $2 AND imap_uid IS NOT NULL`,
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
