import { getDb } from "./connection";
import { recordSuppressedImapUids, type SuppressedImapUidEntry } from "./messages";
import { deleteThreadIfEmpty, recomputeThreadStats } from "./threads";

export interface DuplicateCandidateRow {
  id: string;
  account_id: string;
  thread_id: string;
  from_address: string | null;
  to_addresses: string | null;
  subject: string | null;
  snippet: string | null;
  date: number;
  message_id_header: string | null;
  imap_uid: number | null;
  imap_folder: string | null;
  body_cached: number;
  has_body: number;
  thread_message_count: number;
  label_ids_csv: string;
}

export interface DuplicateGroupInfo {
  key: string;
  keeper: DuplicateCandidateRow;
  duplicates: DuplicateCandidateRow[];
}

export interface DuplicateEmailScanResult {
  totalMessages: number;
  duplicateGroups: number;
  duplicateCount: number;
  affectedThreads: number;
  groups: DuplicateGroupInfo[];
}

export interface RemoveDuplicatesResult {
  removedMessages: number;
  removedThreads: number;
  updatedThreads: number;
}

const ARCHIVE_ALL_MAIL_FOLDERS = new Set([
  "all mail",
  "[gmail]/all mail",
  "[google mail]/all mail",
  "archive",
  "archives",
]);

function normalizeRfcMessageId(raw: string | null | undefined): string {
  if (!raw) return "";
  const bare = raw.trim().replace(/^<|>$/g, "").trim().toLowerCase();
  if (!bare || /^synthetic-/i.test(bare)) return "";
  return bare;
}

function toTimestampMs(date: number): number {
  return date > 100_000_000_000 ? date : date * 1000;
}

function scoreCopyForKeeping(row: DuplicateCandidateRow): number {
  let score = 0;
  // Server-synced or Gmail API copy strongly preferred over local `imap-sent-*` placeholder
  if (row.imap_uid !== null && row.imap_uid !== undefined) {
    score += 1000;
  } else if (!row.id.startsWith("imap-sent-")) {
    score += 900;
  }

  // Prefer primary folders (INBOX, Sent, custom folders) over All Mail / Archive
  const folderLower = (row.imap_folder ?? "").trim().toLowerCase();
  if (folderLower && !ARCHIVE_ALL_MAIL_FOLDERS.has(folderLower)) {
    score += 200;
  } else if (!folderLower) {
    score += 150;
  }

  // Prefer canonical threads over split-* threads
  if (!row.thread_id.startsWith("split-")) {
    score += 100;
  }

  // Prefer copies with cached/fetched body
  if (row.body_cached === 1 || row.has_body === 1) {
    score += 50;
  }

  // Prefer keeping the copy that is part of a grouped conversation
  score += Math.min(50, Math.max(1, row.thread_message_count));
  return score;
}

function pickKeeperAndDuplicates(group: DuplicateCandidateRow[]): DuplicateGroupInfo {
  const sorted = [...group].sort((a, b) => {
    const scoreDiff = scoreCopyForKeeping(b) - scoreCopyForKeeping(a);
    if (scoreDiff !== 0) return scoreDiff;
    const dateDiff = toTimestampMs(a.date) - toTimestampMs(b.date);
    if (dateDiff !== 0) return dateDiff;
    return a.id.localeCompare(b.id);
  });

  return {
    key: normalizeRfcMessageId(sorted[0]!.message_id_header) || sorted[0]!.id,
    keeper: sorted[0]!,
    duplicates: sorted.slice(1),
  };
}

/**
 * Scan all non-Trash, non-Spam messages for an account and detect duplicate email copies
 * (either exact matching RFC `Message-ID` across folders/threads, or identical sender,
 * recipients, subject, snippet, and timestamp within ±2 minutes when `Message-ID` was rewritten).
 */
export async function scanDuplicateEmails(
  accountId: string,
): Promise<DuplicateEmailScanResult> {
  if (!accountId) {
    return {
      totalMessages: 0,
      duplicateGroups: 0,
      duplicateCount: 0,
      affectedThreads: 0,
      groups: [],
    };
  }

  const db = await getDb();
  const rows = await db.select<DuplicateCandidateRow[]>(
    `SELECT
       m.id,
       m.account_id,
       m.thread_id,
       m.from_address,
       m.to_addresses,
       m.subject,
       m.snippet,
       m.date,
       m.message_id_header,
       m.imap_uid,
       m.imap_folder,
       m.body_cached,
       (CASE WHEN m.body_html IS NOT NULL AND m.body_html != '' THEN 1 ELSE 0 END) AS has_body,
       COALESCE(t.message_count, 1) AS thread_message_count,
       COALESCE((
         SELECT GROUP_CONCAT(tl.label_id, ',')
         FROM thread_labels tl
         WHERE tl.account_id = m.account_id AND tl.thread_id = m.thread_id
       ), '') AS label_ids_csv
     FROM messages m
     LEFT JOIN threads t ON t.account_id = m.account_id AND t.id = m.thread_id
     WHERE m.account_id = $1
       AND NOT EXISTS (
         SELECT 1 FROM thread_labels tl_ex
         WHERE tl_ex.account_id = m.account_id
           AND tl_ex.thread_id = m.thread_id
           AND tl_ex.label_id IN ('TRASH', 'SPAM')
       )
     ORDER BY m.date ASC`,
    [accountId],
  );

  if (rows.length <= 1) {
    return {
      totalMessages: rows.length,
      duplicateGroups: 0,
      duplicateCount: 0,
      affectedThreads: 0,
      groups: [],
    };
  }

  const byRfcId = new Map<string, DuplicateCandidateRow[]>();
  const remainder: DuplicateCandidateRow[] = [];

  for (const row of rows) {
    const rfcId = normalizeRfcMessageId(row.message_id_header);
    if (rfcId) {
      let bucket = byRfcId.get(rfcId);
      if (!bucket) {
        bucket = [];
        byRfcId.set(rfcId, bucket);
      }
      bucket.push(row);
    } else {
      remainder.push(row);
    }
  }

  const groups: DuplicateGroupInfo[] = [];
  const keepersForHeuristic: DuplicateCandidateRow[] = [];

  for (const bucket of byRfcId.values()) {
    if (bucket.length >= 2) {
      const picked = pickKeeperAndDuplicates(bucket);
      groups.push(picked);
      keepersForHeuristic.push(picked.keeper);
    } else if (bucket[0]) {
      keepersForHeuristic.push(bucket[0]);
    }
  }

  // Secondary heuristic for messages lacking matching RFC Message-ID (e.g. Exchange/SMTP-rewritten IDs)
  const heuristicCandidates = [...keepersForHeuristic, ...remainder];
  const bySignature = new Map<string, DuplicateCandidateRow[]>();
  for (const row of heuristicCandidates) {
    const from = (row.from_address ?? "").trim().toLowerCase();
    const to = (row.to_addresses ?? "").trim().toLowerCase();
    const subject = (row.subject ?? "").trim();
    const snippet = (row.snippet ?? "").trim();
    if (!from || !snippet) continue;
    const sigKey = `${from}\u0000${to}\u0000${subject}\u0000${snippet}`;
    let bucket = bySignature.get(sigKey);
    if (!bucket) {
      bucket = [];
      bySignature.set(sigKey, bucket);
    }
    bucket.push(row);
  }

  for (const bucket of bySignature.values()) {
    if (bucket.length < 2) continue;
    const sortedByDate = [...bucket].sort((a, b) => toTimestampMs(a.date) - toTimestampMs(b.date));
    let cluster: DuplicateCandidateRow[] = [sortedByDate[0]!];

    const flushCluster = () => {
      if (cluster.length >= 2) {
        // Avoid merging two copies that already share distinct real RFC Message-IDs unless one is a local placeholder
        const realIds = new Set(
          cluster
            .filter((r) => !r.id.startsWith("imap-sent-"))
            .map((r) => normalizeRfcMessageId(r.message_id_header))
            .filter(Boolean),
        );
        if (realIds.size <= 1) {
          groups.push(pickKeeperAndDuplicates(cluster));
        }
      }
    };

    for (let i = 1; i < sortedByDate.length; i++) {
      const prev = cluster[cluster.length - 1]!;
      const curr = sortedByDate[i]!;
      if (Math.abs(toTimestampMs(curr.date) - toTimestampMs(prev.date)) <= 120_000) {
        cluster.push(curr);
      } else {
        flushCluster();
        cluster = [curr];
      }
    }
    flushCluster();
  }

  const dupMsgIds = new Set<string>();
  const affectedThreadSet = new Set<string>();
  for (const g of groups) {
    for (const d of g.duplicates) {
      if (!dupMsgIds.has(d.id)) {
        dupMsgIds.add(d.id);
        affectedThreadSet.add(d.thread_id);
      }
    }
  }

  return {
    totalMessages: rows.length,
    duplicateGroups: groups.length,
    duplicateCount: dupMsgIds.size,
    affectedThreads: affectedThreadSet.size,
    groups,
  };
}

/**
 * Remove duplicate email copies from SQLite while keeping 1 canonical copy per duplicate group,
 * preserving useful labels on the kept thread, cleaning up empty duplicate threads, and
 * recomputing thread counts.
 */
export async function removeDuplicateEmails(
  accountId: string,
): Promise<RemoveDuplicatesResult> {
  const scan = await scanDuplicateEmails(accountId);
  if (scan.duplicateCount === 0) {
    return { removedMessages: 0, removedThreads: 0, updatedThreads: 0 };
  }

  const db = await getDb();
  const duplicateIdsToDelete: string[] = [];
  const suppressedEntries: SuppressedImapUidEntry[] = [];
  const seenDeleteIds = new Set<string>();
  const touchedThreads = new Set<string>();

  for (const group of scan.groups) {
    touchedThreads.add(group.keeper.thread_id);
    const keeperLabels = new Set(
      group.keeper.label_ids_csv ? group.keeper.label_ids_csv.split(",").filter(Boolean) : [],
    );

    for (const dup of group.duplicates) {
      if (seenDeleteIds.has(dup.id)) continue;
      seenDeleteIds.add(dup.id);
      duplicateIdsToDelete.push(dup.id);
      touchedThreads.add(dup.thread_id);

      if (dup.imap_folder && dup.imap_uid !== null && dup.imap_uid !== undefined) {
        suppressedEntries.push({
          imapFolder: dup.imap_folder,
          imapUid: dup.imap_uid,
          keeperThreadId: group.keeper.thread_id,
          rfcMessageId: dup.message_id_header ?? group.keeper.message_id_header,
          messageDate: toTimestampMs(dup.date),
        });
      }

      if (dup.thread_id !== group.keeper.thread_id && dup.label_ids_csv) {
        const dupLabels = dup.label_ids_csv.split(",").filter(Boolean);
        for (const lid of dupLabels) {
          if (
            lid === "TRASH" ||
            lid === "SPAM" ||
            lid === "DRAFT" ||
            lid === "all-mail" ||
            keeperLabels.has(lid)
          ) {
            continue;
          }
          keeperLabels.add(lid);
          await db.execute(
            "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
            [accountId, group.keeper.thread_id, lid],
          );
        }
      }
    }
  }

  for (let i = 0; i < duplicateIdsToDelete.length; i += 200) {
    const chunk = duplicateIdsToDelete.slice(i, i + 200);
    const placeholders = chunk.map((_, idx) => `$${idx + 2}`).join(", ");
    await db.execute(
      `DELETE FROM messages WHERE account_id = $1 AND id IN (${placeholders})`,
      [accountId, ...chunk],
    );
  }

  if (suppressedEntries.length > 0) {
    await recordSuppressedImapUids(accountId, suppressedEntries);
  }

  let removedThreads = 0;
  let updatedThreads = 0;

  for (const threadId of touchedThreads) {
    const remaining = await db.select<{ count: number }[]>(
      "SELECT COUNT(*) as count FROM messages WHERE account_id = $1 AND thread_id = $2",
      [accountId, threadId],
    );
    const leftCount = remaining[0]?.count ?? 0;
    if (leftCount === 0) {
      await db.execute(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2",
        [accountId, threadId],
      );
      await deleteThreadIfEmpty(accountId, threadId);
      removedThreads++;
    } else {
      await recomputeThreadStats(accountId, threadId);
      updatedThreads++;
    }
  }

  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("velo-sync-done"));
    window.dispatchEvent(new Event("velo-counts-changed"));
  }

  return {
    removedMessages: duplicateIdsToDelete.length,
    removedThreads,
    updatedThreads,
  };
}
