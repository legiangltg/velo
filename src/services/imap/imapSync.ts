import type { ImapConfig, ImapMessage, DeltaCheckRequest, DeltaCheckResult } from "./tauriCommands";
import {
  imapListFolders,
  imapGetFolderStatus,
  imapFetchMessages,
  imapFetchNewUids,
  imapSearchFolder,
  imapDeltaCheck,
  imapCloseSession,
} from "./tauriCommands";
import { buildImapConfig } from "./imapConfigBuilder";
import { ensureFreshToken } from "../oauth/oauthTokenManager";
import {
  mapFolderToLabel,
  getLabelsForMessage,
  syncFoldersToLabels,
  getSyncableFolders,
} from "./folderMapper";
import type { ParsedMessage, ParsedAttachment } from "../gmail/messageParser";
import type { SyncResult } from "../email/types";
import {
  upsertMessage,
  updateMessageThreadIds,
  deleteMovedPlaceholdersByMessageId,
  pruneVanishedFolderMessages,
  getSyncedImapUidsForFolder,
  findActiveServerMessagesByRfcIds,
  mergeFolderLabelsOntoThread,
  recordSuppressedImapUids,
  getSuppressedImapUidsForFolder,
  clearSuppressedImapUidsForFolder,
  type SuppressedImapUidEntry,
} from "../db/messages";
import {
  upsertThread,
  setThreadLabels,
  getThreadLabelIds,
  recomputeThreadStats,
  deleteThreadIfEmpty,
  deleteEmptyThreadsForAccount,
} from "../db/threads";
import { upsertAttachment } from "../db/attachments";
import { getAccount, updateAccountSyncState } from "../db/accounts";
import { withTransaction } from "../db/connection";
import {
  upsertFolderSyncState,
  getAllFolderSyncStates,
} from "../db/folderSyncState";
import {
  buildThreads,
  type ThreadableMessage,
  type ThreadGroup,
} from "../threading/threadBuilder";
import {
  reconcileScopedThreadGroupsWithDb,
  healExistingImapThreadsInDb,
} from "./threadReconciler";
import { getPendingOpsForResource } from "../db/pendingOperations";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const BATCH_SIZE = 50;
/** Number of messages to fetch per IPC call during initial sync. */
const CHUNK_SIZE = 25;
/** Number of thread groups to process per transaction in Phase 4. */
const THREAD_BATCH_SIZE = 100;

// ---------------------------------------------------------------------------
// Circuit breaker for connection storms
// ---------------------------------------------------------------------------

/** After this many consecutive connection failures, add a cooldown delay. */
const CIRCUIT_BREAKER_THRESHOLD = 3;
/** Delay (ms) to wait after hitting the circuit breaker threshold. */
const CIRCUIT_BREAKER_DELAY_MS = 15_000;
/** After this many consecutive failures, skip remaining folders entirely. */
const CIRCUIT_BREAKER_MAX_FAILURES = 5;
/** Delay (ms) between folder syncs during initial sync. */
const INTER_FOLDER_DELAY_MS = 200;

async function closeImapPoolSession(config: ImapConfig): Promise<void> {
  try {
    if (typeof imapCloseSession === "function") {
      await imapCloseSession(config);
    }
  } catch {
    // Ignore session cleanup errors or partial Vitest mocks
  }
}

async function cacheSyncedImapAttachments(
  accountId: string,
  messageIds: string[],
): Promise<void> {
  if (messageIds.length === 0) return;
  try {
    const { cacheAttachmentsForMessages } = await import("../attachments/preCacheManager");
    await cacheAttachmentsForMessages(accountId, messageIds);
  } catch {
    // Ignore in unit tests or offline/unconfigured cache environments
  }
}

async function reconcileRecentFolderFlags(
  accountId: string,
  config: ImapConfig,
  folderRawPath: string,
): Promise<number> {
  try {
    const { getDb } = await import("../db/connection");
    if (typeof getDb !== "function") return 0;
    const { imapFetchFlags } = await import("./tauriCommands");
    if (typeof imapFetchFlags !== "function") return 0;
    const db = await getDb();
    const localRows = await db.select<{
      id: string;
      thread_id: string;
      imap_uid: number;
      is_read: number;
      is_starred: number;
    }[]>(
      `SELECT id, thread_id, imap_uid, is_read, is_starred
       FROM messages
       WHERE account_id = $1 AND imap_folder = $2 AND imap_uid IS NOT NULL
       ORDER BY date DESC
       LIMIT 200`,
      [accountId, folderRawPath],
    );
    if (!localRows || localRows.length === 0) return 0;

    const uids = localRows.map((r) => r.imap_uid);
    const serverFlags = await imapFetchFlags(config, folderRawPath, uids);
    if (!serverFlags || serverFlags.length === 0) return 0;

    const flagByUid = new Map(serverFlags.map((f) => [f.uid, f]));
    const touchedThreads = new Set<string>();
    let updatedCount = 0;

    for (const row of localRows) {
      const srv = flagByUid.get(row.imap_uid);
      if (!srv) continue;
      const srvRead = srv.is_read ? 1 : 0;
      const srvStarred = srv.is_starred ? 1 : 0;
      if (row.is_read === srvRead && row.is_starred === srvStarred) continue;

      const pendingOps = await getPendingOpsForResource(accountId, row.thread_id);
      if (pendingOps.length > 0) continue;

      await db.execute(
        "UPDATE messages SET is_read = $1, is_starred = $2 WHERE account_id = $3 AND id = $4",
        [srvRead, srvStarred, accountId, row.id],
      );
      touchedThreads.add(row.thread_id);
      updatedCount++;
    }

    for (const threadId of touchedThreads) {
      const recomputed = await recomputeThreadStats(accountId, threadId);
      if (recomputed) {
        const currentLabels = new Set((await getThreadLabelIds(accountId, threadId)) ?? []);
        if (recomputed.isRead) currentLabels.delete("UNREAD");
        else currentLabels.add("UNREAD");
        if (recomputed.isStarred) currentLabels.add("STARRED");
        else currentLabels.delete("STARRED");
        await setThreadLabels(accountId, threadId, [...currentLabels]);
      }
    }

    return updatedCount;
  } catch {
    return 0;
  }
}

export function isConnectionError(err: unknown): boolean {
  const msg = String(err).toLowerCase();
  return (
    msg.includes("timed out") ||
    msg.includes("connection") ||
    msg.includes("tcp") ||
    msg.includes("tls") ||
    msg.includes("dns") ||
    msg.includes("econnrefused") ||
    msg.includes("network") ||
    msg.includes("socket")
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function folderPriority(labelId: string): number {
  switch (labelId) {
    case "INBOX":
      return 0;
    case "SENT":
      return 1;
    case "DRAFT":
      return 2;
    case "STARRED":
    case "IMPORTANT":
      return 3;
    case "archive":
    case "all-mail":
      return 4;
    case "TRASH":
    case "SPAM":
      return 6;
    default:
      return 5;
  }
}

function sortSyncableFolders<T extends { path: string; raw_path: string; name: string; delimiter: string; special_use: string | null; exists: number; unseen: number }>(
  folders: readonly T[],
): T[] {
  return [...folders].sort(
    (a, b) => folderPriority(mapFolderToLabel(a).labelId) - folderPriority(mapFolderToLabel(b).labelId),
  );
}

/**
 * Fetch a chunk of UIDs with connection-error retry and 10-UID sub-chunk fallback
 * so one bad message does not drop an entire batch.
 */
async function fetchUidChunkWithFallback(
  config: ImapConfig,
  account: Awaited<ReturnType<typeof getAccount>>,
  folderRawPath: string,
  folderDisplayName: string,
  chunkUids: number[],
): Promise<{ messages: ImapMessage[]; failedChunks: number }> {
  const fetchedMessages: ImapMessage[] = [];
  let failedChunks = 0;

  try {
    const chunkResult = await imapFetchMessages(config, folderRawPath, chunkUids);
    fetchedMessages.push(...chunkResult.messages);
  } catch (chunkErr) {
    if (chunkUids.length <= 10) {
      if (isConnectionError(chunkErr)) {
        console.warn(`[imapSync] Small chunk fetch failed in ${folderDisplayName}, retrying in 1s:`, chunkErr);
        await delay(1_000);
        try {
          if (account && account.auth_method === "oauth2") {
            config.password = await ensureFreshToken(account);
          }
          const retryResult = await imapFetchMessages(config, folderRawPath, chunkUids);
          fetchedMessages.push(...retryResult.messages);
        } catch (retryErr) {
          failedChunks++;
          console.error(`[imapSync] Chunk retry failed in ${folderDisplayName}:`, retryErr);
        }
      } else {
        failedChunks++;
        console.error(`[imapSync] Failed to fetch chunk in ${folderDisplayName}:`, chunkErr);
      }
      return { messages: fetchedMessages, failedChunks };
    }

    // For larger chunks, split straight into 10-UID sub-chunks instead of repeating
    // the full chunk timeout, and abort early if consecutive sub-chunks fail.
    console.warn(`[imapSync] Chunk (${chunkUids.length} UIDs) failed in ${folderDisplayName}, falling back to 10-UID sub-chunks:`, chunkErr);
    if (isConnectionError(chunkErr)) {
      await delay(1_000);
      if (account && account.auth_method === "oauth2") {
        config.password = await ensureFreshToken(account);
      }
    }

    let consecutiveSubFailures = 0;
    for (let sub = 0; sub < chunkUids.length; sub += 10) {
      if (consecutiveSubFailures >= 2) {
        failedChunks += Math.ceil((chunkUids.length - sub) / 10);
        console.warn(`[imapSync] Stopping remaining sub-chunks in ${folderDisplayName} after 2 consecutive failures`);
        break;
      }
      const subUids = chunkUids.slice(sub, sub + 10);
      try {
        const subRes = await imapFetchMessages(config, folderRawPath, subUids);
        fetchedMessages.push(...subRes.messages);
        consecutiveSubFailures = 0;
      } catch (subErr) {
        failedChunks++;
        consecutiveSubFailures++;
        console.error(`[imapSync] Sub-chunk fetch failed in ${folderDisplayName}:`, subErr);
      }
    }
  }

  return { messages: fetchedMessages, failedChunks };
}

// ---------------------------------------------------------------------------
// IMAP SINCE date helpers
// ---------------------------------------------------------------------------

const IMAP_MONTH_NAMES = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

/**
 * Format a Date as `DD-Mon-YYYY` for the IMAP SINCE search criterion (RFC 3501 §6.4.4).
 */
export function formatImapDate(date: Date): string {
  const day = date.getUTCDate();
  const month = IMAP_MONTH_NAMES[date.getUTCMonth()];
  const year = date.getUTCFullYear();
  return `${day}-${month}-${year}`;
}

/**
 * Compute a `DD-Mon-YYYY` SINCE date string for the given `daysBack` value.
 * Subtracts an extra day as a safety margin for timezone differences
 * (IMAP SINCE has date-only granularity, no time component).
 */
export function computeSinceDate(daysBack: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - daysBack - 1);
  return formatImapDate(date);
}

// ---------------------------------------------------------------------------
// Progress reporting
// ---------------------------------------------------------------------------

export interface ImapSyncProgress {
  phase: "folders" | "messages" | "threading" | "storing_threads" | "done";
  current: number;
  total: number;
  folder?: string;
  syncedEmails?: number;
}

export type ImapSyncProgressCallback = (progress: ImapSyncProgress) => void;

// ---------------------------------------------------------------------------
// Message conversion
// ---------------------------------------------------------------------------

/**
 * Generate a synthetic Message-ID for messages that lack one.
 */
function syntheticMessageId(accountId: string, folder: string, uid: number): string {
  return `synthetic-${accountId}-${folder}-${uid}@velo.local`;
}

/**
 * Convert an ImapMessage (from Tauri backend) to the ParsedMessage format
 * used throughout the app.
 */
export function imapMessageToParsedMessage(
  msg: ImapMessage,
  accountId: string,
  folderLabelId: string,
): { parsed: ParsedMessage; threadable: ThreadableMessage } {
  const messageId = `imap-${accountId}-${msg.folder}-${msg.uid}`;
  const rfc2822MessageId =
    msg.message_id ?? syntheticMessageId(accountId, msg.folder, msg.uid);

  const folderMapping = { labelId: folderLabelId, labelName: "", type: "" };
  const labelIds = getLabelsForMessage(
    folderMapping,
    msg.is_read,
    msg.is_starred,
    msg.is_draft,
  );

  const snippet = msg.snippet ?? (msg.body_text ? msg.body_text.slice(0, 200) : "");

  const attachments: ParsedAttachment[] = msg.attachments.map((att) => ({
    filename: att.filename,
    mimeType: att.mime_type,
    size: att.size,
    gmailAttachmentId: att.part_id, // reuse field for IMAP part ID
    contentId: att.content_id,
    isInline: att.is_inline,
  }));

  const parsed: ParsedMessage = {
    id: messageId,
    threadId: "", // will be assigned after threading
    fromAddress: msg.from_address,
    fromName: msg.from_name,
    toAddresses: msg.to_addresses,
    ccAddresses: msg.cc_addresses,
    bccAddresses: msg.bcc_addresses,
    replyTo: msg.reply_to,
    subject: msg.subject,
    snippet,
    date: msg.date * 1000,
    isRead: msg.is_read,
    isStarred: msg.is_starred,
    bodyHtml: msg.body_html,
    bodyText: msg.body_text,
    rawSize: msg.raw_size,
    internalDate: msg.date * 1000,
    labelIds,
    hasAttachments: attachments.length > 0,
    attachments,
    listUnsubscribe: msg.list_unsubscribe,
    listUnsubscribePost: msg.list_unsubscribe_post,
    authResults: msg.auth_results,
  };

  const threadable: ThreadableMessage = {
    id: messageId,
    messageId: rfc2822MessageId,
    inReplyTo: msg.in_reply_to,
    references: msg.references,
    subject: msg.subject,
    date: msg.date * 1000,
  };

  return { parsed, threadable };
}

// ---------------------------------------------------------------------------
// Thread storage
// ---------------------------------------------------------------------------

/**
 * Store threads and their messages into the local DB.
 */
type ThreadScope = "active" | "trash" | "spam" | "draft";

function getMessageThreadScope(labelIds: readonly string[]): ThreadScope {
  if (labelIds.includes("TRASH")) return "trash";
  if (labelIds.includes("SPAM")) return "spam";
  if (labelIds.includes("DRAFT")) return "draft";
  return "active";
}

/**
 * Partition messages into active, trash, spam, and draft scopes before JWZ threading.
 * Prevents deleted (TRASH), spam (SPAM), or draft (DRAFT) items from merging into active
 * Inbox/Sent conversations or tagging active threads with TRASH/SPAM/DRAFT.
 */
function buildScopedThreads(
  threadables: ThreadableMessage[],
  getLabelIds: (localId: string) => readonly string[],
): ThreadGroup[] {
  const active: ThreadableMessage[] = [];
  const trash: ThreadableMessage[] = [];
  const spam: ThreadableMessage[] = [];
  const draft: ThreadableMessage[] = [];

  for (const msg of threadables) {
    const scope = getMessageThreadScope(getLabelIds(msg.id));
    if (scope === "trash") {
      trash.push(msg);
    } else if (scope === "spam") {
      spam.push(msg);
    } else if (scope === "draft") {
      draft.push(msg);
    } else {
      active.push(msg);
    }
  }

  const groups: ThreadGroup[] = [];
  if (active.length > 0) {
    groups.push(...buildThreads(active));
  }
  if (trash.length > 0) {
    for (const g of buildThreads(trash)) {
      groups.push({ threadId: `${g.threadId}:trash`, messageIds: g.messageIds });
    }
  }
  if (spam.length > 0) {
    for (const g of buildThreads(spam)) {
      groups.push({ threadId: `${g.threadId}:spam`, messageIds: g.messageIds });
    }
  }
  if (draft.length > 0) {
    for (const g of buildThreads(draft)) {
      groups.push({ threadId: `${g.threadId}:draft`, messageIds: g.messageIds });
    }
  }
  return groups;
}

/**
 * Collect all label IDs for a thread without bleeding TRASH/SPAM/DRAFT labels
 * across active vs isolated folder scopes when the same RFC Message-ID
 * exists in multiple folders.
 */
function collectThreadLabelIds<T>(
  messages: readonly T[],
  getLabelIds: (m: T) => readonly string[],
  getRfcMessageId: (m: T) => string | null | undefined,
  labelsByRfcId?: Map<string, Set<string>>,
): string[] {
  const scope = messages[0] ? getMessageThreadScope(getLabelIds(messages[0])) : "active";
  const allLabelIds = new Set<string>();

  for (const msg of messages) {
    for (const lid of getLabelIds(msg)) {
      allLabelIds.add(lid);
    }
    const rfcId = getRfcMessageId(msg);
    const extraLabels = rfcId && labelsByRfcId ? labelsByRfcId.get(rfcId) : undefined;
    if (!extraLabels) continue;

    for (const lid of extraLabels) {
      if (scope === "trash") {
        if (lid === "TRASH" || lid === "UNREAD" || lid === "STARRED") {
          allLabelIds.add(lid);
        }
      } else if (scope === "spam") {
        if (lid === "SPAM" || lid === "UNREAD" || lid === "STARRED") {
          allLabelIds.add(lid);
        }
      } else if (scope === "draft") {
        if (lid === "DRAFT" || lid === "UNREAD" || lid === "STARRED") {
          allLabelIds.add(lid);
        }
      } else {
        if (lid !== "TRASH" && lid !== "SPAM" && lid !== "DRAFT") {
          allLabelIds.add(lid);
        }
      }
    }
  }

  return [...allLabelIds];
}

async function storeThreadsAndMessages(
  accountId: string,
  threadGroups: ThreadGroup[],
  parsedByLocalId: Map<string, ParsedMessage>,
  imapMsgByLocalId: Map<string, ImapMessage>,
  labelsByRfcId?: Map<string, Set<string>>,
  onMessageStored?: () => void,
): Promise<ParsedMessage[]> {
  const storedMessages: ParsedMessage[] = [];

  // Pre-check pending ops OUTSIDE any transaction
  const skippedThreadIds = new Set<string>();
  for (const group of threadGroups) {
    const pendingOps = await getPendingOpsForResource(accountId, group.threadId);
    if (pendingOps.length > 0) {
      console.log(`[imapSync] Skipping thread ${group.threadId}: has ${pendingOps.length} pending local ops`);
      skippedThreadIds.add(group.threadId);
    }
  }

  // Process in batches within transactions to avoid long-held locks
  for (let i = 0; i < threadGroups.length; i += THREAD_BATCH_SIZE) {
    const batch = threadGroups.slice(i, i + THREAD_BATCH_SIZE);

    await withTransaction(async () => {
      for (const group of batch) {
        if (skippedThreadIds.has(group.threadId)) continue;

        const messages = group.messageIds
          .map((id) => parsedByLocalId.get(id))
          .filter((m): m is ParsedMessage => m !== undefined);

        if (messages.length === 0) continue;

        // Assign threadId to each message
        for (const msg of messages) {
          msg.threadId = group.threadId;
        }

        // Sort by date ascending
        messages.sort((a, b) => a.date - b.date);

        const firstMessage = messages[0]!;
        const lastMessage = messages[messages.length - 1]!;

        // Collect all label IDs across messages in this thread (scope-safe)
        const labelArray = collectThreadLabelIds(
          messages,
          (m) => m.labelIds,
          (m) => imapMsgByLocalId.get(m.id)?.message_id,
          labelsByRfcId,
        );

        const isRead = messages.every((m) => m.isRead);
        const isStarred = messages.some((m) => m.isStarred);
        const hasAttachments = messages.some((m) => m.hasAttachments);

        const existingLabels = (await getThreadLabelIds(accountId, group.threadId)) ?? [];

        await upsertThread({
          id: group.threadId,
          accountId,
          subject: firstMessage.subject,
          snippet: lastMessage.snippet,
          lastMessageAt: lastMessage.date,
          messageCount: messages.length,
          isRead,
          isStarred,
          isImportant: false,
          hasAttachments,
        });

        // store messages sequentially to avoid concurrent DB writes
        for (const parsed of messages) {
          const imapMsg = imapMsgByLocalId.get(parsed.id);

          let preservedDate: number | null = null;
          if (imapMsg?.message_id && typeof deleteMovedPlaceholdersByMessageId === "function") {
            preservedDate =
              (await deleteMovedPlaceholdersByMessageId(accountId, imapMsg.message_id)) ?? null;
          }
          if (
            preservedDate &&
            preservedDate > 0 &&
            (parsed.date <= 0 || parsed.date > preservedDate + 60_000)
          ) {
            parsed.date = preservedDate;
            parsed.internalDate = preservedDate;
          } else if (parsed.date <= 0) {
            const fallbackMs = Date.now();
            parsed.date = fallbackMs;
            parsed.internalDate = fallbackMs;
          }

          await upsertMessage({
            id: parsed.id,
            accountId,
            threadId: parsed.threadId,
            fromAddress: parsed.fromAddress,
            fromName: parsed.fromName,
            toAddresses: parsed.toAddresses,
            ccAddresses: parsed.ccAddresses,
            bccAddresses: parsed.bccAddresses,
            replyTo: parsed.replyTo,
            subject: parsed.subject,
            snippet: parsed.snippet,
            date: parsed.date,
            isRead: parsed.isRead,
            isStarred: parsed.isStarred,
            bodyHtml: parsed.bodyHtml,
            bodyText: parsed.bodyText,
            rawSize: parsed.rawSize,
            internalDate: parsed.internalDate,
            listUnsubscribe: parsed.listUnsubscribe,
            listUnsubscribePost: parsed.listUnsubscribePost,
            authResults: parsed.authResults,
            messageIdHeader: imapMsg?.message_id ?? null,
            referencesHeader: imapMsg?.references ?? null,
            inReplyToHeader: imapMsg?.in_reply_to ?? null,
            imapUid: imapMsg?.uid ?? null,
            imapFolder: imapMsg?.folder ?? null,
          });
          onMessageStored?.();

          for (const att of parsed.attachments) {
            await upsertAttachment({
              id: `${parsed.id}_${att.gmailAttachmentId}`,
              messageId: parsed.id,
              accountId,
              filename: att.filename,
              mimeType: att.mimeType,
              size: att.size,
              gmailAttachmentId: att.gmailAttachmentId,
              contentId: att.contentId,
              isInline: att.isInline,
            });
          }

          storedMessages.push(parsed);
        }

        // Reconcile thread stats & merge existing labels (preserves SENT / folder-*
        // labels from earlier messages in the thread during delta sync)
        const recomputed = await recomputeThreadStats(accountId, group.threadId);
        const scope = getMessageThreadScope(labelArray);
        const mergedLabelSet = new Set<string>();
        for (const lid of existingLabels) {
          if (scope === "active" && (lid === "TRASH" || lid === "SPAM" || lid === "DRAFT")) {
            continue;
          }
          mergedLabelSet.add(lid);
        }
        for (const lid of labelArray) {
          mergedLabelSet.add(lid);
        }
        if (recomputed) {
          if (recomputed.isRead) {
            mergedLabelSet.delete("UNREAD");
          } else {
            mergedLabelSet.add("UNREAD");
          }
          if (recomputed.isStarred) {
            mergedLabelSet.add("STARRED");
          }
        }
        await setThreadLabels(accountId, group.threadId, [...mergedLabelSet]);
      }
    });
  }

  return storedMessages;
}

// ---------------------------------------------------------------------------
// Fetch messages from a folder in batches
// ---------------------------------------------------------------------------

/**
 * Fetch messages from a folder in batches of BATCH_SIZE.
 */
async function fetchMessagesInBatches(
  config: ImapConfig,
  folder: string,
  uids: number[],
  onBatch?: (fetched: number, total: number) => void,
): Promise<{ messages: ImapMessage[]; lastUid: number; uidvalidity: number }> {
  const allMessages: ImapMessage[] = [];
  let lastUid = 0;
  let uidvalidity = 0;

  for (let i = 0; i < uids.length; i += BATCH_SIZE) {
    const batch = uids.slice(i, i + BATCH_SIZE);
    const result = await imapFetchMessages(config, folder, batch);

    allMessages.push(...result.messages);
    uidvalidity = result.folder_status.uidvalidity;

    for (const msg of result.messages) {
      if (msg.uid > lastUid) lastUid = msg.uid;
    }

    onBatch?.(Math.min(i + BATCH_SIZE, uids.length), uids.length);
  }

  return { messages: allMessages, lastUid, uidvalidity };
}

const ARCHIVE_OR_ALL_MAIL_LABELS = new Set(["all-mail", "archive"]);
const SKIPPED_SUPPRESSED_COPY_LABELS = new Set([
  "TRASH",
  "SPAM",
  "DRAFT",
  "all-mail",
  "UNREAD",
  "STARRED",
]);

function normalizeRfcMessageId(raw: string | null | undefined): string {
  if (!raw) return "";
  const bare = raw.trim().replace(/^<|>$/g, "").trim().toLowerCase();
  if (!bare || /^synthetic-/i.test(bare)) return "";
  return bare;
}

/**
 * Suppress cross-folder duplicate IMAP copies in a batch when an active server copy
 * with the same RFC Message-ID already exists in SQLite or in a higher-priority folder
 * of the same batch. Attaches folder labels to the kept copy and records suppressed
 * (folder, uid) pairs so period/missing syncs never re-download them.
 */
async function suppressCrossFolderDuplicatesForBatch(
  accountId: string,
  threadables: ThreadableMessage[],
  parsedMap: Map<string, ParsedMessage>,
  imapMsgMap: Map<string, ImapMessage>,
  labelsByRfcId: Map<string, Set<string>>,
): Promise<ThreadableMessage[]> {
  if (threadables.length === 0) return threadables;

  const activeRfcIds: string[] = [];
  for (const t of threadables) {
    const parsed = parsedMap.get(t.id);
    if (!parsed || getMessageThreadScope(parsed.labelIds) !== "active") continue;
    const norm = normalizeRfcMessageId(imapMsgMap.get(t.id)?.message_id ?? t.messageId);
    if (norm) activeRfcIds.push(norm);
  }

  const dbKeepers =
    activeRfcIds.length > 0 && typeof findActiveServerMessagesByRfcIds === "function"
      ? await findActiveServerMessagesByRfcIds(accountId, activeRfcIds)
      : new Map();

  // Order non-archive/all-mail copies first so primary folders (INBOX, Sent, custom)
  // win over All Mail / Archive when both arrive in the same sync pass.
  const primaryOrder: ThreadableMessage[] = [];
  const archiveOrder: ThreadableMessage[] = [];
  for (const t of threadables) {
    const parsed = parsedMap.get(t.id);
    if (parsed && parsed.labelIds.some((lid) => ARCHIVE_OR_ALL_MAIL_LABELS.has(lid))) {
      archiveOrder.push(t);
    } else {
      primaryOrder.push(t);
    }
  }
  const ordered = [...primaryOrder, ...archiveOrder];

  const batchKeeperByRfcId = new Map<
    string,
    { id: string; threadId: string | null; rawRfcKey: string }
  >();
  for (const [norm, ref] of dbKeepers.entries()) {
    batchKeeperByRfcId.set(norm, {
      id: ref.id,
      threadId: ref.threadId,
      rawRfcKey: ref.rfcMessageId,
    });
  }

  const suppressedIds = new Set<string>();
  const suppressedEntries: SuppressedImapUidEntry[] = [];
  const dbLabelsToMerge = new Map<string, Set<string>>();

  for (const t of ordered) {
    const parsed = parsedMap.get(t.id);
    const imapMsg = imapMsgMap.get(t.id);
    if (!parsed || getMessageThreadScope(parsed.labelIds) !== "active") continue;

    const norm = normalizeRfcMessageId(imapMsg?.message_id ?? t.messageId);
    if (!norm) continue;

    const keeper = batchKeeperByRfcId.get(norm);
    if (keeper && keeper.id !== parsed.id) {
      suppressedIds.add(t.id);
      if (keeper.threadId) {
        let labelSet = dbLabelsToMerge.get(keeper.threadId);
        if (!labelSet) {
          labelSet = new Set();
          dbLabelsToMerge.set(keeper.threadId, labelSet);
        }
        for (const lid of parsed.labelIds) {
          if (!SKIPPED_SUPPRESSED_COPY_LABELS.has(lid)) labelSet.add(lid);
        }
      } else {
        let batchLabelSet = labelsByRfcId.get(keeper.rawRfcKey);
        if (!batchLabelSet) {
          batchLabelSet = new Set();
          labelsByRfcId.set(keeper.rawRfcKey, batchLabelSet);
        }
        const keeperParsed = parsedMap.get(keeper.id);
        for (const lid of parsed.labelIds) {
          if (!SKIPPED_SUPPRESSED_COPY_LABELS.has(lid)) {
            batchLabelSet.add(lid);
            if (keeperParsed && !keeperParsed.labelIds.includes(lid)) {
              keeperParsed.labelIds.push(lid);
            }
          }
        }
      }

      if (imapMsg?.folder && imapMsg.uid != null) {
        suppressedEntries.push({
          imapFolder: imapMsg.folder,
          imapUid: imapMsg.uid,
          keeperThreadId: keeper.threadId,
          rfcMessageId: norm,
          messageDate: parsed.date,
        });
      }

      parsedMap.delete(t.id);
      imapMsgMap.delete(t.id);
    } else {
      batchKeeperByRfcId.set(norm, {
        id: parsed.id,
        threadId: keeper?.threadId ?? null,
        rawRfcKey: t.messageId,
      });
    }
  }

  if (typeof mergeFolderLabelsOntoThread === "function") {
    for (const [threadId, labelSet] of dbLabelsToMerge.entries()) {
      await mergeFolderLabelsOntoThread(accountId, threadId, [...labelSet]);
    }
  }

  if (suppressedEntries.length > 0 && typeof recordSuppressedImapUids === "function") {
    await recordSuppressedImapUids(accountId, suppressedEntries);
  }

  return suppressedIds.size > 0
    ? threadables.filter((t) => !suppressedIds.has(t.id))
    : threadables;
}

// ---------------------------------------------------------------------------
// Initial sync
// ---------------------------------------------------------------------------

/**
 * Perform initial sync for an IMAP account.
 * Fetches messages from all folders for the past N days.
 */
export async function imapInitialSync(
  accountId: string,
  daysBack = 365,
  onProgress?: ImapSyncProgressCallback,
  signal?: AbortSignal,
): Promise<SyncResult> {
  const account = await getAccount(accountId);
  if (!account) {
    throw new Error(`Account ${accountId} not found`);
  }

  const accessToken =
    account.auth_method === "oauth2" ? await ensureFreshToken(account) : undefined;
  const config = buildImapConfig(account, accessToken);

  // Phase 1: List and sync folders (prioritize INBOX, Sent, Drafts before custom folders)
  onProgress?.({ phase: "folders", current: 0, total: 1 });
  const allFolders = await imapListFolders(config);
  const rawSyncable = getSyncableFolders(allFolders);
  const syncableFolders = sortSyncableFolders(rawSyncable);
  await syncFoldersToLabels(accountId, syncableFolders);
  console.log(`[imapSync] Initial sync for account ${accountId}: ${syncableFolders.length} syncable folders`);
  onProgress?.({ phase: "folders", current: 1, total: 1 });

  // ---------------------------------------------------------------------------
  // Phase 2: Streaming fetch & store
  // ---------------------------------------------------------------------------
  // For each folder, for each batch: fetch → parse → store to DB immediately
  // (with placeholder threadId = messageId). Only lightweight metadata is kept
  // in memory for the subsequent threading pass.
  // This avoids accumulating all message bodies in memory (OOM on large mailboxes).

  interface MessageMeta {
    id: string;
    rfcMessageId: string;
    labelIds: string[];
    isRead: boolean;
    isStarred: boolean;
    hasAttachments: boolean;
    subject: string | null;
    snippet: string;
    date: number;
  }

  const allThreadable: ThreadableMessage[] = [];
  const allMeta = new Map<string, MessageMeta>();
  const initialActiveByRfcId = new Map<
    string,
    { id: string; threadId: string | null; rawRfcKey: string }
  >();

  // Track RFC Message-ID → all label IDs from every folder copy.
  // This ensures labels aren't lost when the threading algorithm deduplicates
  // messages that exist in multiple IMAP folders (e.g., INBOX + Sent).
  const labelsByRfcId = new Map<string, Set<string>>();

  // Estimate total messages for progress (adjusted per folder once synced UIDs are excluded)
  let totalEstimate = 0;
  for (const folder of syncableFolders) {
    totalEstimate += folder.exists;
  }

  const existingSyncStates = (await getAllFolderSyncStates(accountId)) ?? [];
  const syncStateMap = new Map(existingSyncStates.map((s) => [s.folder_path, s]));

  let fetchedTotal = 0;
  let totalMessagesFound = 0;
  let storedCount = 0;
  let syncedEmails = 0;
  let skippedExistingCount = 0;
  let consecutiveFailures = 0;
  let lastUiRefreshAt = 0;
  const attachmentMessageIds: string[] = [];
  const folderErrors: string[] = [];

  for (let folderIdx = 0; folderIdx < syncableFolders.length; folderIdx++) {
    if (signal?.aborted) break;
    const folder = syncableFolders[folderIdx]!;
    if (folder.exists === 0) continue;

    // Circuit breaker: skip remaining folders after too many consecutive failures
    if (consecutiveFailures >= CIRCUIT_BREAKER_MAX_FAILURES) {
      console.warn(
        `[imapSync] Circuit breaker: ${consecutiveFailures} consecutive connection failures, ` +
        `skipping remaining ${syncableFolders.length - folderIdx} folders`,
      );
      break;
    }

    // Circuit breaker: add cooldown delay after threshold failures
    if (consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
      console.warn(
        `[imapSync] Circuit breaker: ${consecutiveFailures} consecutive failures, ` +
        `waiting ${CIRCUIT_BREAKER_DELAY_MS / 1000}s before next folder`,
      );
      await delay(CIRCUIT_BREAKER_DELAY_MS);
    }

    // Inter-folder delay to avoid connection bursts (skip before first folder)
    if (folderIdx > 0) {
      await delay(INTER_FOLDER_DELAY_MS);
    }

    const folderMapping = mapFolderToLabel(folder);

    try {
      // Keep OAuth2 access token fresh during long multi-folder initial syncs
      if (account.auth_method === "oauth2") {
        config.password = await ensureFreshToken(account);
      }

      // Phase 2a: Lightweight search — get UIDs to fetch.
      // If this folder already completed an earlier pass (savedState with matching uidvalidity),
      // only fetch UIDs newer than last_uid. Otherwise search the sync window and skip any UIDs
      // already persisted in SQLite from an interrupted run.
      const isAllTime = daysBack <= 0;
      const sinceDate = isAllTime ? null : computeSinceDate(daysBack);
      const savedState = syncStateMap.get(folder.raw_path);

      let uidsToFetch: number[] = [];
      let uidvalidity = 0;
      let lastUid = 0;
      let handledByDeltaFastPath = false;

      if (
        savedState &&
        savedState.last_uid > 0 &&
        savedState.uidvalidity !== null &&
        typeof imapGetFolderStatus === "function" &&
        typeof imapFetchNewUids === "function"
      ) {
        try {
          const status = await imapGetFolderStatus(config, folder.raw_path);
          if (status.uidvalidity === savedState.uidvalidity) {
            const newUids = await imapFetchNewUids(config, folder.raw_path, savedState.last_uid);
            uidsToFetch = [...newUids].reverse();
            uidvalidity = status.uidvalidity;
            lastUid = savedState.last_uid;
            skippedExistingCount += Math.max(0, folder.exists - uidsToFetch.length);
            totalEstimate = Math.max(
              fetchedTotal + uidsToFetch.length,
              totalEstimate + uidsToFetch.length - folder.exists,
            );
            handledByDeltaFastPath = true;
          }
        } catch {
          // Fall back to full folder search below
        }
      }

      if (!handledByDeltaFastPath) {
        const searchResult = await imapSearchFolder(config, folder.raw_path, sinceDate);
        uidvalidity = searchResult.folder_status.uidvalidity;

        const uidvalidityUnchanged =
          !savedState ||
          savedState.uidvalidity === null ||
          savedState.uidvalidity === uidvalidity;
        if (!uidvalidityUnchanged && typeof clearSuppressedImapUidsForFolder === "function") {
          await clearSuppressedImapUidsForFolder(accountId, folder.raw_path);
        }
        const existingUids =
          uidvalidityUnchanged && typeof getSyncedImapUidsForFolder === "function"
            ? await getSyncedImapUidsForFolder(accountId, folder.raw_path)
            : [];
        const existingUidSet = new Set(existingUids);

        const allSearchUids = [...searchResult.uids].reverse();
        uidsToFetch =
          existingUidSet.size > 0
            ? allSearchUids.filter((uid) => !existingUidSet.has(uid))
            : allSearchUids;

        const skippedInFolder = allSearchUids.length - uidsToFetch.length;
        if (skippedInFolder > 0) {
          skippedExistingCount += skippedInFolder;
        }
        totalEstimate = Math.max(
          fetchedTotal + uidsToFetch.length,
          totalEstimate + uidsToFetch.length - folder.exists,
        );
        lastUid = existingUids.reduce((max, uid) => (uid > max ? uid : max), 0);
      }

      // Reset circuit breaker on success
      consecutiveFailures = 0;

      if (uidsToFetch.length === 0) {
        if (lastUid > 0) {
          await upsertFolderSyncState({
            account_id: accountId,
            folder_path: folder.raw_path,
            uidvalidity,
            last_uid: lastUid,
            modseq: null,
            last_sync_at: Math.floor(Date.now() / 1000),
          });
        }
        continue;
      }

      // Date filter config (null = All time, no cutoff)
      const cutoffDate = isAllTime ? null : Math.floor(Date.now() / 1000) - daysBack * 86400;
      const nowSeconds = Math.floor(Date.now() / 1000);
      let dateFallbackCount = 0;
      let folderFetchedCount = 0;
      let folderStoredCount = 0;
      let folderFailedChunks = 0;

      // Phase 2b: Fetch messages in small IPC-friendly chunks (with sub-chunk fallback)
      for (let chunkStart = 0; chunkStart < uidsToFetch.length; chunkStart += CHUNK_SIZE) {
        if (signal?.aborted) break;
        const chunkUids = uidsToFetch.slice(chunkStart, chunkStart + CHUNK_SIZE);
        const chunkOutcome = await fetchUidChunkWithFallback(
          config,
          account,
          folder.raw_path,
          folder.path,
          chunkUids,
        );
        const fetchedMessages = chunkOutcome.messages;
        folderFailedChunks += chunkOutcome.failedChunks;

        if (fetchedMessages.length === 0) continue;

        // Collect parsed data for this chunk to write in a single transaction
        const chunkParsed: { parsed: ParsedMessage; msg: ImapMessage; threadable: ThreadableMessage }[] = [];

        for (const msg of fetchedMessages) {
          if (msg.uid > lastUid) lastUid = msg.uid;
          folderFetchedCount++;

          // Date filter
          if (msg.date === 0) {
            dateFallbackCount++;
            msg.date = nowSeconds;
          }
          if (cutoffDate !== null && msg.date < cutoffDate) continue;

          const { parsed, threadable } = imapMessageToParsedMessage(
            msg,
            accountId,
            folderMapping.labelId,
          );

          parsed.threadId = parsed.id; // placeholder — updated after threading
          chunkParsed.push({ parsed, msg, threadable });
        }

        // Suppress cross-folder duplicates against existing SQLite copies or earlier folders
        // in this initial sync pass before writing chunk messages to SQLite.
        const neededDbRfcIds: string[] = [];
        for (const { parsed, msg, threadable } of chunkParsed) {
          if (getMessageThreadScope(parsed.labelIds) !== "active") continue;
          const norm = normalizeRfcMessageId(msg.message_id ?? threadable.messageId);
          if (norm && !initialActiveByRfcId.has(norm)) {
            neededDbRfcIds.push(norm);
          }
        }
        if (neededDbRfcIds.length > 0 && typeof findActiveServerMessagesByRfcIds === "function") {
          const dbKeepers = await findActiveServerMessagesByRfcIds(accountId, neededDbRfcIds);
          for (const [norm, ref] of dbKeepers.entries()) {
            if (!initialActiveByRfcId.has(norm)) {
              initialActiveByRfcId.set(norm, {
                id: ref.id,
                threadId: ref.threadId,
                rawRfcKey: ref.rfcMessageId,
              });
            }
          }
        }

        const chunkToStore: typeof chunkParsed = [];
        const chunkSuppressed: SuppressedImapUidEntry[] = [];
        const chunkDbLabelsToMerge = new Map<string, Set<string>>();

        for (const item of chunkParsed) {
          const { parsed, msg, threadable } = item;
          if (getMessageThreadScope(parsed.labelIds) === "active") {
            const norm = normalizeRfcMessageId(msg.message_id ?? threadable.messageId);
            if (norm) {
              const keeper = initialActiveByRfcId.get(norm);
              if (keeper && keeper.id !== parsed.id) {
                if (keeper.threadId) {
                  let labelSet = chunkDbLabelsToMerge.get(keeper.threadId);
                  if (!labelSet) {
                    labelSet = new Set();
                    chunkDbLabelsToMerge.set(keeper.threadId, labelSet);
                  }
                  for (const lid of parsed.labelIds) {
                    if (!SKIPPED_SUPPRESSED_COPY_LABELS.has(lid)) labelSet.add(lid);
                  }
                } else {
                  let rfcLabels = labelsByRfcId.get(keeper.rawRfcKey);
                  if (!rfcLabels) {
                    rfcLabels = new Set();
                    labelsByRfcId.set(keeper.rawRfcKey, rfcLabels);
                  }
                  const keeperMeta = allMeta.get(keeper.id);
                  for (const lid of parsed.labelIds) {
                    if (!SKIPPED_SUPPRESSED_COPY_LABELS.has(lid)) {
                      rfcLabels.add(lid);
                      if (keeperMeta && !keeperMeta.labelIds.includes(lid)) {
                        keeperMeta.labelIds.push(lid);
                      }
                    }
                  }
                }

                chunkSuppressed.push({
                  imapFolder: msg.folder,
                  imapUid: msg.uid,
                  keeperThreadId: keeper.threadId,
                  rfcMessageId: norm,
                  messageDate: parsed.date,
                });
                syncedEmails++;
                continue;
              } else {
                initialActiveByRfcId.set(norm, {
                  id: parsed.id,
                  threadId: keeper?.threadId ?? null,
                  rawRfcKey: threadable.messageId,
                });
              }
            }
          }
          chunkToStore.push(item);
        }

        // Write non-duplicate chunk messages to DB in a single transaction
        if (chunkToStore.length > 0 || chunkSuppressed.length > 0) {
          let chunkIdx = 0;
          await withTransaction(async () => {
            for (const { parsed, msg } of chunkToStore) {
              let preservedDate: number | null = null;
              if (msg.message_id && typeof deleteMovedPlaceholdersByMessageId === "function") {
                preservedDate =
                  (await deleteMovedPlaceholdersByMessageId(accountId, msg.message_id)) ?? null;
              }
              if (
                preservedDate &&
                preservedDate > 0 &&
                (parsed.date <= 0 || parsed.date > preservedDate + 60_000)
              ) {
                parsed.date = preservedDate;
                parsed.internalDate = preservedDate;
              }

              // Create placeholder thread first to satisfy FK constraint
              await upsertThread({
                id: parsed.id,
                accountId,
                subject: parsed.subject,
                snippet: parsed.snippet,
                lastMessageAt: parsed.date,
                messageCount: 1,
                isRead: parsed.isRead,
                isStarred: parsed.isStarred,
                isImportant: false,
                hasAttachments: parsed.hasAttachments,
              });
              await setThreadLabels(accountId, parsed.id, parsed.labelIds);
              await upsertMessage({
                id: parsed.id,
                accountId,
                threadId: parsed.id,
                fromAddress: parsed.fromAddress,
                fromName: parsed.fromName,
                toAddresses: parsed.toAddresses,
                ccAddresses: parsed.ccAddresses,
                bccAddresses: parsed.bccAddresses,
                replyTo: parsed.replyTo,
                subject: parsed.subject,
                snippet: parsed.snippet,
                date: parsed.date,
                isRead: parsed.isRead,
                isStarred: parsed.isStarred,
                bodyHtml: parsed.bodyHtml,
                bodyText: parsed.bodyText,
                rawSize: parsed.rawSize,
                internalDate: parsed.internalDate,
                listUnsubscribe: parsed.listUnsubscribe,
                listUnsubscribePost: parsed.listUnsubscribePost,
                authResults: parsed.authResults,
                messageIdHeader: msg.message_id ?? null,
                referencesHeader: msg.references ?? null,
                inReplyToHeader: msg.in_reply_to ?? null,
                imapUid: msg.uid ?? null,
                imapFolder: msg.folder ?? null,
              });
              syncedEmails++;
              chunkIdx++;
              onProgress?.({
                phase: "messages",
                current: Math.min(fetchedTotal + chunkStart + chunkIdx, totalEstimate),
                total: totalEstimate,
                folder: folder.path,
                syncedEmails,
              });

              // Store attachments
              for (const att of parsed.attachments) {
                await upsertAttachment({
                  id: `${parsed.id}_${att.gmailAttachmentId}`,
                  messageId: parsed.id,
                  accountId,
                  filename: att.filename,
                  mimeType: att.mimeType,
                  size: att.size,
                  gmailAttachmentId: att.gmailAttachmentId,
                  contentId: att.contentId,
                  isInline: att.isInline,
                });
              }
            }

            if (typeof mergeFolderLabelsOntoThread === "function") {
              for (const [threadId, labelSet] of chunkDbLabelsToMerge.entries()) {
                await mergeFolderLabelsOntoThread(accountId, threadId, [...labelSet]);
              }
            }
            if (chunkSuppressed.length > 0 && typeof recordSuppressedImapUids === "function") {
              await recordSuppressedImapUids(accountId, chunkSuppressed);
            }
          });
        }

        // Keep only lightweight data in memory for threading
        for (const { parsed, threadable } of chunkToStore) {
          const meta: MessageMeta = {
            id: parsed.id,
            rfcMessageId: threadable.messageId,
            labelIds: parsed.labelIds,
            isRead: parsed.isRead,
            isStarred: parsed.isStarred,
            hasAttachments: parsed.hasAttachments,
            subject: parsed.subject,
            snippet: parsed.snippet,
            date: parsed.date,
          };
          allMeta.set(parsed.id, meta);
          allThreadable.push(threadable);

          // Build cross-folder label map
          let labels = labelsByRfcId.get(threadable.messageId);
          if (!labels) {
            labels = new Set();
            labelsByRfcId.set(threadable.messageId, labels);
          }
          for (const lid of parsed.labelIds) {
            labels.add(lid);
          }
          if (parsed.attachments.length > 0) {
            attachmentMessageIds.push(parsed.id);
          }
        }

        folderStoredCount += chunkToStore.length;
        storedCount += chunkToStore.length;

        // Stream newest emails into the UI immediately while older chunks keep downloading
        if ((chunkToStore.length > 0 || chunkSuppressed.length > 0) && typeof window !== "undefined") {
          const now = Date.now();
          if (lastUiRefreshAt === 0 || now - lastUiRefreshAt >= 2500) {
            lastUiRefreshAt = now;
            window.dispatchEvent(new Event("velo-sync-done"));
            window.dispatchEvent(new Event("velo-counts-changed"));
          }
        }

        // Report progress after each chunk (not just each folder)
        onProgress?.({
          phase: "messages",
          current: fetchedTotal + Math.min(chunkStart + CHUNK_SIZE, uidsToFetch.length),
          total: totalEstimate,
          folder: folder.path,
          syncedEmails,
        });
      }

      if (signal?.aborted) break;

      totalMessagesFound += folderFetchedCount;
      fetchedTotal += uidsToFetch.length;

      if (dateFallbackCount > 0) {
        console.warn(
          `[imapSync] Folder ${folder.path}: ${dateFallbackCount}/${folderFetchedCount} messages had unparseable dates, using current time as fallback`,
        );
      }

      console.log(
        `[imapSync] Folder ${folder.path}: ${uidsToFetch.length} UIDs, ${folderFetchedCount} fetched, ${folderStoredCount} after date filter`,
      );

      // Update folder sync state only when no chunks were dropped in this folder and not cancelled
      if (folderFailedChunks === 0 && !signal?.aborted) {
        await upsertFolderSyncState({
          account_id: accountId,
          folder_path: folder.raw_path,
          uidvalidity,
          last_uid: lastUid,
          modseq: null,
          last_sync_at: Math.floor(Date.now() / 1000),
        });
      } else {
        console.warn(
          `[imapSync] Folder ${folder.path} had ${folderFailedChunks} failed sub-chunk(s) — NOT advancing folder_sync_state so missing messages can recover`,
        );
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err ?? "Unknown error");
      console.error(`[imapSync] Failed to sync folder ${folder.path}:`, err);
      folderErrors.push(`${folder.path}: ${errMsg}`);
      if (isConnectionError(err)) {
        consecutiveFailures++;
      }
      // Continue with next folder
    }
  }

  // If no messages were stored and every folder failed, propagate the error
  if (storedCount === 0 && folderErrors.length > 0) {
    await closeImapPoolSession(config);
    throw new Error(`All folders failed to sync: ${folderErrors[0]}`);
  }

  // ---------------------------------------------------------------------------
  // Phase 3: Thread messages (lightweight — only IDs + headers in memory)
  // ---------------------------------------------------------------------------
  onProgress?.({ phase: "threading", current: 0, total: allThreadable.length });
  const threadGroups = buildScopedThreads(
    allThreadable,
    (id) => allMeta.get(id)?.labelIds ?? [],
  );
  console.log(
    `[imapSync] Threading: ${allThreadable.length} messages → ${threadGroups.length} thread groups`,
  );

  // ---------------------------------------------------------------------------
  // Phase 4: Create thread records + batch-update message thread IDs
  // ---------------------------------------------------------------------------
  onProgress?.({ phase: "storing_threads", current: 0, total: threadGroups.length });

  for (let batchStart = 0; batchStart < threadGroups.length; batchStart += THREAD_BATCH_SIZE) {
    const batch = threadGroups.slice(batchStart, batchStart + THREAD_BATCH_SIZE);

    // Pre-check pending ops OUTSIDE the transaction to avoid nested DB issues
    const skippedThreadIds = new Set<string>();
    for (const group of batch) {
      const pendingOps = await getPendingOpsForResource(accountId, group.threadId);
      if (pendingOps.length > 0) {
        console.log(`[imapSync] Skipping thread ${group.threadId}: has ${pendingOps.length} pending local ops`);
        skippedThreadIds.add(group.threadId);
      }
    }

    await withTransaction(async () => {
      for (const group of batch) {
        if (skippedThreadIds.has(group.threadId)) continue;

        const messages = group.messageIds
          .map((id) => allMeta.get(id))
          .filter((m): m is MessageMeta => m !== undefined);

        if (messages.length === 0) continue;

        // Sort by date ascending
        messages.sort((a, b) => a.date - b.date);

        const firstMessage = messages[0]!;
        const lastMessage = messages[messages.length - 1]!;

        // Collect all label IDs including cross-folder copies (scope-safe)
        const labelArray = collectThreadLabelIds(
          messages,
          (m) => m.labelIds,
          (m) => m.rfcMessageId,
          labelsByRfcId,
        );

        const isRead = messages.every((m) => m.isRead);
        const isStarred = messages.some((m) => m.isStarred);
        const hasAttachments = messages.some((m) => m.hasAttachments);

        await upsertThread({
          id: group.threadId,
          accountId,
          subject: firstMessage.subject,
          snippet: lastMessage.snippet,
          lastMessageAt: lastMessage.date,
          messageCount: messages.length,
          isRead,
          isStarred,
          isImportant: false,
          hasAttachments,
        });

        await setThreadLabels(accountId, group.threadId, labelArray);

        // Batch-update thread IDs for all messages in this thread
        const messageIds = messages.map((m) => m.id);
        await updateMessageThreadIds(accountId, messageIds, group.threadId);
        if (typeof recomputeThreadStats === "function") {
          await recomputeThreadStats(accountId, group.threadId);
        }
      }
    });

    onProgress?.({
      phase: "storing_threads",
      current: Math.min(batchStart + THREAD_BATCH_SIZE, threadGroups.length),
      total: threadGroups.length,
    });
  }

  // ---------------------------------------------------------------------------
  // Phase 5: Clean up orphaned placeholder threads
  // ---------------------------------------------------------------------------
  // Phase 2 created a placeholder thread per message (threadId = messageId).
  // Phase 4 merged messages into real threads and updated message thread IDs.
  // Placeholder threads that are no longer referenced by any final thread group
  // should be deleted to avoid ghost threads in the UI.
  const finalThreadIds = new Set(threadGroups.map((g) => g.threadId));
  const allMessageIds = new Set(allMeta.keys());
  let orphanCount = 0;
  for (const msgId of allMessageIds) {
    // Only delete placeholder threads that no longer have any messages referencing them
    if (!finalThreadIds.has(msgId)) {
      await deleteThreadIfEmpty(accountId, msgId);
      orphanCount++;
    }
  }
  await deleteEmptyThreadsForAccount(accountId);
  if (orphanCount > 0) {
    console.log(`[imapSync] Cleaned up ${orphanCount} orphaned placeholder threads`);
  }

  console.log(
    `[imapSync] Stored ${storedCount} messages in ${threadGroups.length} threads (found ${totalMessagesFound} on server)`,
  );

  // Only mark sync as complete if not aborted and messages were stored (or empty/resumed).
  if (
    !signal?.aborted &&
    (storedCount > 0 ||
      totalMessagesFound === 0 ||
      (skippedExistingCount > 0 && folderErrors.length === 0))
  ) {
    await updateAccountSyncState(accountId, `imap-synced-${Date.now()}`);
  } else if (!signal?.aborted) {
    console.warn(
      `[imapSync] Found ${totalMessagesFound} messages on server but stored 0 — NOT marking sync as complete so it will be retried`,
    );
  }

  onProgress?.({
    phase: "done",
    current: storedCount,
    total: storedCount,
    syncedEmails,
  });

  if (attachmentMessageIds.length > 0) {
    void cacheSyncedImapAttachments(accountId, attachmentMessageIds);
  }

  await closeImapPoolSession(config);
  return { messages: [] };
}

// ---------------------------------------------------------------------------
// Delta sync
// ---------------------------------------------------------------------------

/**
 * Perform delta sync for an IMAP account.
 * Fetches only new messages since the last sync using stored UID state.
 */
export async function imapDeltaSync(
  accountId: string,
  daysBack = 365,
  onProgress?: ImapSyncProgressCallback,
  signal?: AbortSignal,
): Promise<SyncResult> {
  const account = await getAccount(accountId);
  if (!account) {
    throw new Error(`Account ${accountId} not found`);
  }

  const accessToken =
    account.auth_method === "oauth2" ? await ensureFreshToken(account) : undefined;
  const config = buildImapConfig(account, accessToken);

  // Get all folders we've synced before
  const syncStates = await getAllFolderSyncStates(accountId);

  // Also check for any new folders
  const allFolders = await imapListFolders(config);
  const syncableFolders = getSyncableFolders(allFolders);
  await syncFoldersToLabels(accountId, syncableFolders);

  const syncStateMap = new Map(syncStates.map((s) => [s.folder_path, s]));

  const allParsed = new Map<string, ParsedMessage>();
  const allThreadable: ThreadableMessage[] = [];
  const allImapMsgs = new Map<string, ImapMessage>();

  // Separate folders into new (no saved state) vs existing (have saved state)
  const newFolders = syncableFolders.filter((f) => !syncStateMap.has(f.raw_path));
  const existingFolders = syncableFolders.filter((f) => syncStateMap.has(f.raw_path));

  // Handle new folders: search for UIDs then fetch in chunks
  let consecutiveFailures = 0;
  const deltaFolderErrors: string[] = [];
  for (const folder of newFolders) {
    if (signal?.aborted) break;
    // Circuit breaker: skip remaining new folders after too many failures
    if (consecutiveFailures >= CIRCUIT_BREAKER_MAX_FAILURES) {
      console.warn(
        `[imapSync] Delta sync circuit breaker: ${consecutiveFailures} consecutive failures, skipping remaining new folders`,
      );
      break;
    }
    if (consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
      await delay(CIRCUIT_BREAKER_DELAY_MS);
    }

    const folderMapping = mapFolderToLabel(folder);
    try {
      const sinceDate = daysBack <= 0 ? null : computeSinceDate(daysBack);
      const searchResult = await imapSearchFolder(config, folder.raw_path, sinceDate);
      consecutiveFailures = 0;

      if (searchResult.uids.length === 0) {
        await upsertFolderSyncState({
          account_id: accountId,
          folder_path: folder.raw_path,
          uidvalidity: searchResult.folder_status.uidvalidity,
          last_uid: Math.max(0, (searchResult.folder_status.uidnext ?? 1) - 1),
          modseq: null,
          last_sync_at: Math.floor(Date.now() / 1000),
        });
        continue;
      }

      const { messages, lastUid } = await fetchMessagesInBatches(
        config,
        folder.raw_path,
        searchResult.uids,
      );

      for (const msg of messages) {
        const { parsed, threadable } = imapMessageToParsedMessage(
          msg,
          accountId,
          folderMapping.labelId,
        );
        allParsed.set(parsed.id, parsed);
        allThreadable.push(threadable);
        allImapMsgs.set(parsed.id, msg);
      }

      await upsertFolderSyncState({
        account_id: accountId,
        folder_path: folder.raw_path,
        uidvalidity: searchResult.folder_status.uidvalidity,
        last_uid: lastUid,
        modseq: null,
        last_sync_at: Math.floor(Date.now() / 1000),
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err ?? "Unknown error");
      console.error(`Delta sync failed for new folder ${folder.path}:`, err);
      deltaFolderErrors.push(`${folder.path}: ${errMsg}`);
      if (isConnectionError(err)) {
        consecutiveFailures++;
      }
    }
  }

  // Batch-check existing folders in a single IMAP connection.
  // Falls back to per-folder checks if the batch command fails.
  if (existingFolders.length > 0) {
    const deltaRequests: DeltaCheckRequest[] = existingFolders.map((folder) => {
      const savedState = syncStateMap.get(folder.raw_path)!;
      return {
        folder: folder.raw_path,
        last_uid: savedState.last_uid,
        uidvalidity: savedState.uidvalidity ?? 0,
      };
    });

    let deltaResultMap: Map<string, DeltaCheckResult>;
    try {
      const deltaResults = await imapDeltaCheck(config, deltaRequests);
      deltaResultMap = new Map(deltaResults.map((r) => [r.folder, r]));
      console.log(`[imapSync] Batch delta check: ${deltaResults.length}/${existingFolders.length} folders checked`);
    } catch (err) {
      // Batch check failed — fall back to per-folder checks
      console.warn(`[imapSync] Batch delta check failed, falling back to per-folder:`, err);
      deltaResultMap = new Map();
      for (const folder of existingFolders) {
        const savedState = syncStateMap.get(folder.raw_path)!;
        try {
          const currentStatus = await imapGetFolderStatus(config, folder.raw_path);
          const uidvalidityChanged =
            savedState.uidvalidity !== null &&
            currentStatus.uidvalidity !== savedState.uidvalidity;

          if (uidvalidityChanged) {
            deltaResultMap.set(folder.raw_path, {
              folder: folder.raw_path,
              uidvalidity: currentStatus.uidvalidity,
              new_uids: [],
              uidvalidity_changed: true,
            });
          } else {
            const newUids = await imapFetchNewUids(config, folder.raw_path, savedState.last_uid);
            deltaResultMap.set(folder.raw_path, {
              folder: folder.raw_path,
              uidvalidity: currentStatus.uidvalidity,
              new_uids: newUids,
              uidvalidity_changed: false,
            });
          }
        } catch (folderErr) {
          console.error(`[imapSync] Per-folder check failed for ${folder.path}:`, folderErr);
        }
      }
    }

    let totalPruned = 0;
    let totalFlagUpdates = 0;
    const isAllTime = daysBack <= 0;
    const sinceDate = isAllTime ? null : computeSinceDate(daysBack);
    const pruneMinDateMs = isAllTime ? 0 : Date.now() - Math.max(1, daysBack - 1) * 86_400_000;

    for (const folder of existingFolders) {
      if (signal?.aborted) break;
      const folderMapping = mapFolderToLabel(folder);
      const savedState = syncStateMap.get(folder.raw_path)!;
      const deltaResult = deltaResultMap.get(folder.raw_path);

      if (!deltaResult) continue;

      try {
        if (deltaResult.uidvalidity_changed) {
          // UIDVALIDITY changed — full resync of this folder
          console.warn(
            `UIDVALIDITY changed for folder ${folder.path} ` +
            `(was ${savedState.uidvalidity}, now ${deltaResult.uidvalidity}). ` +
            `Doing full resync of this folder.`,
          );
          if (typeof clearSuppressedImapUidsForFolder === "function") {
            await clearSuppressedImapUidsForFolder(accountId, folder.raw_path);
          }
          const searchResult = await imapSearchFolder(config, folder.raw_path, sinceDate);
          if (searchResult.uids.length === 0) {
            await upsertFolderSyncState({
              account_id: accountId,
              folder_path: folder.raw_path,
              uidvalidity: searchResult.folder_status.uidvalidity,
              last_uid: Math.max(0, (searchResult.folder_status.uidnext ?? 1) - 1),
              modseq: null,
              last_sync_at: Math.floor(Date.now() / 1000),
            });
            continue;
          }

          const { messages, lastUid } = await fetchMessagesInBatches(
            config,
            folder.raw_path,
            searchResult.uids,
          );

          for (const msg of messages) {
            const { parsed, threadable } = imapMessageToParsedMessage(
              msg,
              accountId,
              folderMapping.labelId,
            );
            allParsed.set(parsed.id, parsed);
            allThreadable.push(threadable);
            allImapMsgs.set(parsed.id, msg);
          }

          await upsertFolderSyncState({
            account_id: accountId,
            folder_path: folder.raw_path,
            uidvalidity: searchResult.folder_status.uidvalidity,
            last_uid: lastUid,
            modseq: null,
            last_sync_at: Math.floor(Date.now() / 1000),
          });
          continue;
        }

        // Normal delta: fetch the new UIDs returned by delta check
        if (deltaResult.new_uids.length > 0) {
          const { messages, lastUid, uidvalidity } = await fetchMessagesInBatches(
            config,
            folder.raw_path,
            deltaResult.new_uids,
          );

          for (const msg of messages) {
            const { parsed, threadable } = imapMessageToParsedMessage(
              msg,
              accountId,
              folderMapping.labelId,
            );
            allParsed.set(parsed.id, parsed);
            allThreadable.push(threadable);
            allImapMsgs.set(parsed.id, msg);
          }

          await upsertFolderSyncState({
            account_id: accountId,
            folder_path: folder.raw_path,
            uidvalidity,
            last_uid: Math.max(savedState.last_uid, lastUid),
            modseq: null,
            last_sync_at: Math.floor(Date.now() / 1000),
          });
        }

        // Reconcile expunged/moved messages for key special folders (or when server count dropped)
        const isCoreSpecialFolder =
          folderMapping.labelId === "INBOX" ||
          folderMapping.labelId === "SENT" ||
          folderMapping.labelId === "DRAFT" ||
          folderMapping.labelId === "TRASH" ||
          folderMapping.labelId === "SPAM";

        if (
          isCoreSpecialFolder &&
          savedState.last_uid > 0 &&
          typeof pruneVanishedFolderMessages === "function"
        ) {
          try {
            const searchRes = await imapSearchFolder(config, folder.raw_path, sinceDate);
            if (
              searchRes &&
              (searchRes.uids.length > 0 || searchRes.folder_status.exists === 0)
            ) {
              const pruned = await pruneVanishedFolderMessages(
                accountId,
                folder.raw_path,
                folderMapping.labelId,
                searchRes.uids,
                savedState.last_uid,
                pruneMinDateMs,
              );
              totalPruned += pruned;
            }
          } catch (pruneErr) {
            console.warn(`[imapSync] Failed to reconcile vanished UIDs for ${folder.path}:`, pruneErr);
          }

          // Reconcile read/starred flags for recent already-synced messages in core folders
          totalFlagUpdates += await reconcileRecentFolderFlags(
            accountId,
            config,
            folder.raw_path,
          );
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err ?? "Unknown error");
        console.error(`Delta sync failed for folder ${folder.path}:`, err);
        deltaFolderErrors.push(`${folder.path}: ${errMsg}`);
      }
    }

    if (allThreadable.length === 0 && (totalPruned > 0 || totalFlagUpdates > 0)) {
      await deleteEmptyThreadsForAccount(accountId);
      await updateAccountSyncState(accountId, `imap-synced-${Date.now()}`);
    }
  }

  // If no new messages found and every folder errored, propagate the error
  if (allThreadable.length === 0 && deltaFolderErrors.length > 0) {
    await closeImapPoolSession(config);
    throw new Error(`All folders failed to sync: ${deltaFolderErrors[0]}`);
  }

  if (allThreadable.length === 0) {
    const healed = await healExistingImapThreadsInDb(accountId);
    if (healed > 0) {
      await updateAccountSyncState(accountId, `imap-synced-${Date.now()}`);
    }
    await closeImapPoolSession(config);
    return { messages: [] };
  }

  // Build RFC Message-ID → labels map for cross-folder label merging
  const labelsByRfcId = new Map<string, Set<string>>();
  for (const threadable of allThreadable) {
    const parsed = allParsed.get(threadable.id);
    if (!parsed) continue;
    let labels = labelsByRfcId.get(threadable.messageId);
    if (!labels) {
      labels = new Set();
      labelsByRfcId.set(threadable.messageId, labels);
    }
    for (const lid of parsed.labelIds) {
      labels.add(lid);
    }
  }

  const dedupedThreadable = await suppressCrossFolderDuplicatesForBatch(
    accountId,
    allThreadable,
    allParsed,
    allImapMsgs,
    labelsByRfcId,
  );

  // Thread the new messages (isolating TRASH and SPAM from active threads)
  // and reconcile against existing DB messages/threads so replies merge cleanly.
  const rawThreadGroups = buildScopedThreads(
    dedupedThreadable,
    (id) => allParsed.get(id)?.labelIds ?? [],
  );
  const deltaThreadableById = new Map(dedupedThreadable.map((t) => [t.id, t]));
  const threadGroups = await reconcileScopedThreadGroupsWithDb(
    accountId,
    rawThreadGroups,
    (id) => deltaThreadableById.get(id),
    (id) => allParsed.get(id)?.labelIds ?? [],
  );

  // Store in DB with live +1 per-message progress
  let deltaSyncedEmails = 0;
  const storedMessages = await storeThreadsAndMessages(
    accountId,
    threadGroups,
    allParsed,
    allImapMsgs,
    labelsByRfcId,
    () => {
      deltaSyncedEmails++;
      onProgress?.({
        phase: "messages",
        current: deltaSyncedEmails,
        total: allThreadable.length,
        syncedEmails: deltaSyncedEmails,
      });
    },
  );
  await deleteEmptyThreadsForAccount(accountId);
  await healExistingImapThreadsInDb(accountId);

  const deltaAttMsgIds = storedMessages.filter((m) => m.attachments.length > 0).map((m) => m.id);
  if (deltaAttMsgIds.length > 0) {
    await cacheSyncedImapAttachments(accountId, deltaAttMsgIds);
  }

  if (storedMessages.length > 0) {
    try {
      const { applyFiltersToMessages } = await import("../filters/filterEngine");
      await applyFiltersToMessages(accountId, storedMessages);
    } catch (err) {
      console.error("[imapSync] Failed to apply filters to new IMAP messages:", err);
    }

    // Notify for newly synced unread INBOX messages (respecting mute, VIP, and smart category rules)
    try {
      const inboxUnread = storedMessages.filter(
        (m) => m.labelIds.includes("INBOX") && !m.isRead,
      );
      if (inboxUnread.length > 0) {
        const [{ getMutedThreadIds }, { getSetting }, { getVipSenders }, { getThreadCategory }, { shouldNotifyForMessage, queueNewEmailNotification }] =
          await Promise.all([
            import("../db/threads"),
            import("../db/settings"),
            import("../db/notificationVips"),
            import("../db/threadCategories"),
            import("../notifications/notificationManager"),
          ]);
        const mutedThreadIds = await getMutedThreadIds(accountId);
        const smartNotifications = (await getSetting("smart_notifications")) !== "false";
        const notifyCategories = new Set(
          ((await getSetting("notify_categories")) ?? "Primary")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        );
        const vipSenders = smartNotifications
          ? await getVipSenders(accountId)
          : new Set<string>();

        for (const msg of inboxUnread) {
          if (mutedThreadIds.has(msg.threadId)) continue;
          const fromAddr = msg.fromAddress ?? undefined;
          const category = await getThreadCategory(accountId, msg.threadId);
          if (shouldNotifyForMessage(smartNotifications, notifyCategories, vipSenders, category, fromAddr)) {
            const sender = msg.fromName ?? msg.fromAddress ?? "Unknown";
            queueNewEmailNotification(
              sender,
              msg.subject ?? "",
              msg.threadId,
              accountId,
              fromAddr,
            );
          }
        }
      }
    } catch (notifyErr) {
      console.warn("[imapSync] Failed to dispatch IMAP notifications:", notifyErr);
    }
  }

  // Update sync state timestamp
  await updateAccountSyncState(accountId, `imap-synced-${Date.now()}`);
  await closeImapPoolSession(config);

  return { messages: storedMessages };
}

// ---------------------------------------------------------------------------
// Targeted period sync (Year / Month filter)
// ---------------------------------------------------------------------------

/**
 * Sync an IMAP account specifically for `[startDate, endExclusiveDate)`.
 * Prioritizes missing UIDs (not yet in local SQLite) across all folders FIRST,
 * then re-syncs already-present UIDs for that period after missing emails finish.
 */
export async function imapSyncPeriod(
  accountId: string,
  startDate: Date,
  endExclusiveDate: Date,
  onProgress?: ImapSyncProgressCallback,
  signal?: AbortSignal,
): Promise<SyncResult> {
  const account = await getAccount(accountId);
  if (!account) {
    throw new Error(`Account ${accountId} not found`);
  }

  const accessToken =
    account.auth_method === "oauth2" ? await ensureFreshToken(account) : undefined;
  const config = buildImapConfig(account, accessToken);

  onProgress?.({ phase: "folders", current: 0, total: 1 });
  const allFolders = await imapListFolders(config);
  const syncableFolders = sortSyncableFolders(getSyncableFolders(allFolders));
  await syncFoldersToLabels(accountId, syncableFolders);
  onProgress?.({ phase: "folders", current: 1, total: 1 });

  // Add a +/- 1 day safety margin for IMAP date-only SEARCH granularity,
  // then filter precisely using UNIX seconds bounds [startSec, endExclusiveSec).
  const sinceDateStr = formatImapDate(new Date(startDate.getTime() - 86_400_000));
  const beforeDateStr = formatImapDate(new Date(endExclusiveDate.getTime() + 86_400_000));
  const startSec = Math.floor(startDate.getTime() / 1000);
  const endExclusiveSec = Math.floor(endExclusiveDate.getTime() / 1000);

  const existingSyncStates = (await getAllFolderSyncStates(accountId)) ?? [];
  const syncStateMap = new Map(existingSyncStates.map((s) => [s.folder_path, s]));

  interface PeriodFolderTask {
    folder: (typeof syncableFolders)[number];
    labelId: string;
    uids: number[];
  }

  const missingTasks: PeriodFolderTask[] = [];
  const existingTasks: PeriodFolderTask[] = [];
  let consecutiveFailures = 0;
  const folderErrors: string[] = [];

  for (let i = 0; i < syncableFolders.length; i++) {
    const folder = syncableFolders[i]!;
    if (folder.exists === 0) continue;
    if (consecutiveFailures >= CIRCUIT_BREAKER_MAX_FAILURES) break;
    if (i > 0) await delay(INTER_FOLDER_DELAY_MS);

    try {
      if (account.auth_method === "oauth2") {
        config.password = await ensureFreshToken(account);
      }
      const searchResult = await imapSearchFolder(
        config,
        folder.raw_path,
        sinceDateStr,
        beforeDateStr,
      );
      consecutiveFailures = 0;

      if (searchResult.uids.length === 0) continue;

      const folderMapping = mapFolderToLabel(folder);
      const savedState = syncStateMap.get(folder.raw_path);
      const uidvalidityUnchanged =
        !savedState ||
        savedState.uidvalidity === null ||
        savedState.uidvalidity === searchResult.folder_status.uidvalidity;
      if (!uidvalidityUnchanged && typeof clearSuppressedImapUidsForFolder === "function") {
        await clearSuppressedImapUidsForFolder(accountId, folder.raw_path);
      }

      const syncedUids =
        uidvalidityUnchanged && typeof getSyncedImapUidsForFolder === "function"
          ? await getSyncedImapUidsForFolder(accountId, folder.raw_path)
          : [];
      const syncedSet = new Set(syncedUids);

      const suppressedUids =
        uidvalidityUnchanged && typeof getSuppressedImapUidsForFolder === "function"
          ? await getSuppressedImapUidsForFolder(accountId, folder.raw_path)
          : [];
      const suppressedSet = new Set(suppressedUids);

      const descUids = [...searchResult.uids].reverse();
      const missingUids = descUids.filter((uid) => !syncedSet.has(uid));
      const existingUids = descUids.filter((uid) => syncedSet.has(uid) && !suppressedSet.has(uid));

      if (missingUids.length > 0) {
        missingTasks.push({ folder, labelId: folderMapping.labelId, uids: missingUids });
      }
      if (existingUids.length > 0) {
        existingTasks.push({ folder, labelId: folderMapping.labelId, uids: existingUids });
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err ?? "Unknown error");
      console.error(`[imapSync] Period search failed for ${folder.path}:`, err);
      folderErrors.push(`${folder.path}: ${errMsg}`);
      if (isConnectionError(err)) consecutiveFailures++;
    }
  }

  const totalWork =
    missingTasks.reduce((sum, t) => sum + t.uids.length, 0) +
    existingTasks.reduce((sum, t) => sum + t.uids.length, 0);

  if (totalWork === 0 && folderErrors.length > 0) {
    throw new Error(`All folders failed to sync: ${folderErrors[0]}`);
  }

  let processedWork = 0;
  let totalStored = 0;
  let periodSyncedEmails = 0;

  const runTasksPass = async (tasks: PeriodFolderTask[]) => {
    for (const task of tasks) {
      if (signal?.aborted) break;
      const passParsed = new Map<string, ParsedMessage>();
      const passThreadable: ThreadableMessage[] = [];
      const passImapMsgs = new Map<string, ImapMessage>();
      const passLabelsByRfcId = new Map<string, Set<string>>();

      for (let chunkStart = 0; chunkStart < task.uids.length; chunkStart += CHUNK_SIZE) {
        if (signal?.aborted) break;
        const chunkUids = task.uids.slice(chunkStart, chunkStart + CHUNK_SIZE);
        const { messages } = await fetchUidChunkWithFallback(
          config,
          account,
          task.folder.raw_path,
          task.folder.path,
          chunkUids,
        );

        for (const msg of messages) {
          if (msg.date === 0 || msg.date < startSec || msg.date >= endExclusiveSec) continue;
          const { parsed, threadable } = imapMessageToParsedMessage(
            msg,
            accountId,
            task.labelId,
          );
          passParsed.set(parsed.id, parsed);
          passThreadable.push(threadable);
          passImapMsgs.set(parsed.id, msg);

          let labelSet = passLabelsByRfcId.get(threadable.messageId);
          if (!labelSet) {
            labelSet = new Set();
            passLabelsByRfcId.set(threadable.messageId, labelSet);
          }
          for (const lid of parsed.labelIds) labelSet.add(lid);
        }

        processedWork += chunkUids.length;
        onProgress?.({
          phase: "messages",
          current: processedWork,
          total: totalWork,
          folder: task.folder.path,
          syncedEmails: periodSyncedEmails,
        });
      }

      if (passThreadable.length > 0 && !signal?.aborted) {
        const dedupedPassThreadable = await suppressCrossFolderDuplicatesForBatch(
          accountId,
          passThreadable,
          passParsed,
          passImapMsgs,
          passLabelsByRfcId,
        );
        const rawThreadGroups = buildScopedThreads(
          dedupedPassThreadable,
          (id) => passParsed.get(id)?.labelIds ?? [],
        );
        const passThreadableById = new Map(dedupedPassThreadable.map((t) => [t.id, t]));
        const threadGroups = await reconcileScopedThreadGroupsWithDb(
          accountId,
          rawThreadGroups,
          (id) => passThreadableById.get(id),
          (id) => passParsed.get(id)?.labelIds ?? [],
        );
        const stored = await storeThreadsAndMessages(
          accountId,
          threadGroups,
          passParsed,
          passImapMsgs,
          passLabelsByRfcId,
          () => {
            periodSyncedEmails++;
            onProgress?.({
              phase: "messages",
              current: Math.min(processedWork, totalWork),
              total: totalWork,
              folder: task.folder.path,
              syncedEmails: periodSyncedEmails,
            });
          },
        );
        const periodAttMsgIds = stored.filter((m) => m.attachments.length > 0).map((m) => m.id);
        if (periodAttMsgIds.length > 0) {
          await cacheSyncedImapAttachments(accountId, periodAttMsgIds);
        }
        totalStored += stored.length;
      }
    }
  };

  try {
    // Pass 1: Prioritize missing emails across all folders
    await runTasksPass(missingTasks);
    if (missingTasks.length > 0) {
      await deleteEmptyThreadsForAccount(accountId);
      await healExistingImapThreadsInDb(accountId);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("velo-sync-done"));
        window.dispatchEvent(new Event("velo-counts-changed"));
      }
    }

    // Pass 2: Re-sync already-existing emails for this period after missing ones finish
    if (!signal?.aborted) {
      await runTasksPass(existingTasks);
      if (existingTasks.length > 0) {
        await deleteEmptyThreadsForAccount(accountId);
        await healExistingImapThreadsInDb(accountId);
      }
    }
  } finally {
    await closeImapPoolSession(config);
  }

  onProgress?.({
    phase: "done",
    current: totalStored,
    total: totalStored,
    syncedEmails: periodSyncedEmails,
  });

  return { messages: [] };
}

/**
 * Sync only missing UIDs in a single IMAP folder (comparing server UIDs against SQLite).
 * Searches `ALL` so gaps from partial syncs or narrower date windows are filled.
 */
export async function imapSyncFolderMissing(
  accountId: string,
  folderRawPath: string,
  onProgress?: ImapSyncProgressCallback,
  signal?: AbortSignal,
): Promise<{ fetched: number }> {
  const account = await getAccount(accountId);
  if (!account) {
    throw new Error(`Account ${accountId} not found`);
  }

  const accessToken =
    account.auth_method === "oauth2" ? await ensureFreshToken(account) : undefined;
  const config = buildImapConfig(account, accessToken);

  try {
    const allFolders = await imapListFolders(config);
    const folder = allFolders.find((f) => f.raw_path === folderRawPath || f.path === folderRawPath);
    const displayPath = folder?.path ?? folderRawPath;
    const mapping = folder
      ? mapFolderToLabel(folder)
      : { labelId: `folder-${folderRawPath}`, labelName: folderRawPath, type: "user" };

    const searchResult = await imapSearchFolder(config, folderRawPath, null);
    const existingSyncStates = (await getAllFolderSyncStates(accountId)) ?? [];
    const savedState = existingSyncStates.find((s) => s.folder_path === folderRawPath);
    const uidvalidityUnchanged =
      !savedState ||
      savedState.uidvalidity === null ||
      savedState.uidvalidity === searchResult.folder_status.uidvalidity;
    if (!uidvalidityUnchanged && typeof clearSuppressedImapUidsForFolder === "function") {
      await clearSuppressedImapUidsForFolder(accountId, folderRawPath);
    }

    const syncedUids =
      uidvalidityUnchanged && typeof getSyncedImapUidsForFolder === "function"
        ? await getSyncedImapUidsForFolder(accountId, folderRawPath)
        : [];
    const syncedSet = new Set(syncedUids);
    const missingUids = [...searchResult.uids].reverse().filter((uid) => !syncedSet.has(uid));

    if (missingUids.length === 0) {
      onProgress?.({ phase: "done", current: 0, total: 0 });
      return { fetched: 0 };
    }

    const passParsed = new Map<string, ParsedMessage>();
    const passThreadable: ThreadableMessage[] = [];
    const passImapMsgs = new Map<string, ImapMessage>();
    const passLabelsByRfcId = new Map<string, Set<string>>();

    let processed = 0;
    let missingSyncedEmails = 0;
    let failedChunks = 0;
    let maxUid = savedState?.last_uid ?? 0;

    for (let chunkStart = 0; chunkStart < missingUids.length; chunkStart += CHUNK_SIZE) {
      if (signal?.aborted) break;
      const chunkUids = missingUids.slice(chunkStart, chunkStart + CHUNK_SIZE);
      const { messages, failedChunks: chunkFailures } = await fetchUidChunkWithFallback(
        config,
        account,
        folderRawPath,
        displayPath,
        chunkUids,
      );
      failedChunks += chunkFailures;

      for (const msg of messages) {
        if (msg.uid > maxUid) maxUid = msg.uid;
        const { parsed, threadable } = imapMessageToParsedMessage(
          msg,
          accountId,
          mapping.labelId,
        );
        passParsed.set(parsed.id, parsed);
        passThreadable.push(threadable);
        passImapMsgs.set(parsed.id, msg);

        let labelSet = passLabelsByRfcId.get(threadable.messageId);
        if (!labelSet) {
          labelSet = new Set();
          passLabelsByRfcId.set(threadable.messageId, labelSet);
        }
        for (const lid of parsed.labelIds) labelSet.add(lid);
      }

      processed += chunkUids.length;
      onProgress?.({
        phase: "messages",
        current: processed,
        total: missingUids.length,
        folder: displayPath,
        syncedEmails: missingSyncedEmails,
      });
    }

    if (passThreadable.length > 0 && !signal?.aborted) {
      const dedupedMissingThreadable = await suppressCrossFolderDuplicatesForBatch(
        accountId,
        passThreadable,
        passParsed,
        passImapMsgs,
        passLabelsByRfcId,
      );
      const rawThreadGroups = buildScopedThreads(
        dedupedMissingThreadable,
        (id) => passParsed.get(id)?.labelIds ?? [],
      );
      const passThreadableById = new Map(dedupedMissingThreadable.map((t) => [t.id, t]));
      const threadGroups = await reconcileScopedThreadGroupsWithDb(
        accountId,
        rawThreadGroups,
        (id) => passThreadableById.get(id),
        (id) => passParsed.get(id)?.labelIds ?? [],
      );
      const storedMissing = await storeThreadsAndMessages(
        accountId,
        threadGroups,
        passParsed,
        passImapMsgs,
        passLabelsByRfcId,
        () => {
          missingSyncedEmails++;
          onProgress?.({
            phase: "messages",
            current: Math.min(processed, missingUids.length),
            total: missingUids.length,
            folder: displayPath,
            syncedEmails: missingSyncedEmails,
          });
        },
      );
      const missingAttMsgIds = storedMissing.filter((m) => m.attachments.length > 0).map((m) => m.id);
      if (missingAttMsgIds.length > 0) {
        await cacheSyncedImapAttachments(accountId, missingAttMsgIds);
      }
      await deleteEmptyThreadsForAccount(accountId);
      await healExistingImapThreadsInDb(accountId);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("velo-sync-done"));
        window.dispatchEvent(new Event("velo-counts-changed"));
      }
    }

    if (failedChunks === 0 && maxUid > 0 && !signal?.aborted) {
      await upsertFolderSyncState({
        account_id: accountId,
        folder_path: folderRawPath,
        uidvalidity: searchResult.folder_status.uidvalidity,
        last_uid: maxUid,
        modseq: null,
        last_sync_at: Math.floor(Date.now() / 1000),
      });
    }

    onProgress?.({
      phase: "done",
      current: passThreadable.length,
      total: missingUids.length,
      syncedEmails: missingSyncedEmails,
    });
    return { fetched: passThreadable.length };
  } finally {
    await closeImapPoolSession(config);
  }
}
