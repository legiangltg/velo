import { GmailClient } from "./client";
import { parseGmailMessage, type ParsedMessage } from "./messageParser";
import { upsertLabel } from "../db/labels";
import { upsertThread, setThreadLabels, getMutedThreadIds, getExistingThreadIds, recomputeThreadStats } from "../db/threads";
import { upsertMessage } from "../db/messages";
import { upsertAttachment } from "../db/attachments";
import { updateAccountSyncState } from "../db/accounts";
import { shouldNotifyForMessage, queueNewEmailNotification } from "../notifications/notificationManager";
import { applyFiltersToMessages } from "../filters/filterEngine";
import { getSetting } from "../db/settings";
import { getThreadCategory, getThreadCategoryWithManual, setThreadCategory } from "../db/threadCategories";
import { getVipSenders } from "../db/notificationVips";
import { getPendingOpsForResource } from "../db/pendingOperations";

async function loadAutoArchiveCategories(): Promise<Set<string>> {
  const raw = await getSetting("auto_archive_categories");
  if (!raw) return new Set();
  return new Set(raw.split(",").map((s) => s.trim()).filter(Boolean));
}

export interface SyncProgress {
  phase: "labels" | "threads" | "messages" | "done";
  current: number;
  total: number;
  syncedEmails?: number;
}

export type SyncProgressCallback = (progress: SyncProgress) => void;

/**
 * Store a fetched thread's data (messages, labels, attachments) into the local DB.
 * Optionally pass autoArchiveCategories and client to enable auto-archiving.
 */
async function processAndStoreThread(
  thread: { id: string },
  accountId: string,
  parsedMessages: ParsedMessage[],
  client?: GmailClient,
  autoArchiveCategories?: Set<string>,
): Promise<void> {
  const orderedMessages = [...parsedMessages].sort((a, b) => a.date - b.date);
  const lastMessage = orderedMessages[orderedMessages.length - 1]!;
  const firstMessage = orderedMessages[0]!;

  const allLabelIds = new Set<string>();
  for (const msg of parsedMessages) {
    for (const lid of msg.labelIds) {
      allLabelIds.add(lid);
    }
  }

  const isRead = parsedMessages.every((m) => m.isRead);
  const isStarred = parsedMessages.some((m) => m.isStarred);
  const isImportant = allLabelIds.has("IMPORTANT");
  const hasAttachments = parsedMessages.some((m) => m.hasAttachments);

  await upsertThread({
    id: thread.id,
    accountId,
    subject: firstMessage.subject,
    snippet: lastMessage.snippet,
    lastMessageAt: lastMessage.date,
    messageCount: parsedMessages.length,
    isRead,
    isStarred,
    isImportant,
    hasAttachments,
  });

  await setThreadLabels(accountId, thread.id, [...allLabelIds]);

  // Rule-based categorization for inbox threads
  if (allLabelIds.has("INBOX")) {
    const existing = await getThreadCategoryWithManual(accountId, thread.id);
    // Skip if manually categorized
    if (!existing || !existing.isManual) {
      const { categorizeByRules } = await import("@/services/categorization/ruleEngine");
      const category = categorizeByRules({
        labelIds: [...allLabelIds],
        fromAddress: lastMessage.fromAddress,
        listUnsubscribe: lastMessage.listUnsubscribe,
      });
      await setThreadCategory(accountId, thread.id, category, false);

      // Auto-archive if category matches
      if (client && autoArchiveCategories && autoArchiveCategories.has(category) && category !== "Primary") {
        try {
          await client.modifyThread(thread.id, undefined, ["INBOX"]);
          allLabelIds.delete("INBOX");
          await setThreadLabels(accountId, thread.id, [...allLabelIds]);
        } catch (err) {
          console.error(`Failed to auto-archive thread ${thread.id}:`, err);
        }
      }

      // Hold thread if delivery schedule is active for this category
      if (category !== "Primary") {
        try {
          const { getBundleRule, holdThread, getNextDeliveryTime } = await import("@/services/db/bundleRules");
          const rule = await getBundleRule(accountId, category);
          if (rule?.delivery_enabled && rule.delivery_schedule) {
            const schedule = JSON.parse(rule.delivery_schedule);
            const heldUntil = getNextDeliveryTime(schedule);
            await holdThread(accountId, thread.id, category, heldUntil);
          }
        } catch (err) {
          console.error(`Failed to check bundle rule for thread ${thread.id}:`, err);
        }
      }
    }
  }

  await Promise.all(parsedMessages.map(async (parsed) => {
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
      messageIdHeader: parsed.messageIdHeader ?? null,
      referencesHeader: parsed.referencesHeader ?? null,
      inReplyToHeader: parsed.inReplyToHeader ?? null,
    });

    await Promise.all(parsed.attachments.map((att) =>
      upsertAttachment({
        id: `${parsed.id}_${att.gmailAttachmentId}`,
        messageId: parsed.id,
        accountId,
        filename: att.filename,
        mimeType: att.mimeType,
        size: att.size,
        gmailAttachmentId: att.gmailAttachmentId,
        contentId: att.contentId,
        isInline: att.isInline,
      }),
    ));
  }));

  // Reconcile stored message_count & thread stats with actual SQLite rows
  // so manual split/ungroup/merge thread edits stay accurate across syncs.
  if (typeof recomputeThreadStats === "function") {
    await recomputeThreadStats(accountId, thread.id);
  }
}

/**
 * Sync all labels for an account.
 */
export async function syncLabels(
  client: GmailClient,
  accountId: string,
): Promise<void> {
  const response = await client.listLabels();
  await Promise.all(response.labels.map((label) =>
    upsertLabel({
      id: label.id,
      accountId,
      name: label.name,
      type: label.type,
      colorBg: label.color?.backgroundColor ?? null,
      colorFg: label.color?.textColor ?? null,
    }),
  ));
}

async function cacheSyncedAttachments(
  accountId: string,
  messageIds: string[],
): Promise<void> {
  if (messageIds.length === 0) return;
  try {
    const { cacheAttachmentsForMessages } = await import("../attachments/preCacheManager");
    await cacheAttachmentsForMessages(accountId, messageIds);
  } catch {
    // Non-fatal in offline/test environments
  }
}

/**
 * Perform an initial full sync: fetch threads newest-first all the way to the end
 * (or within `daysBack` when > 0), streaming page-by-page into SQLite & UI.
 */
export async function initialSync(
  client: GmailClient,
  accountId: string,
  daysBack = 0,
  onProgress?: SyncProgressCallback,
  signal?: AbortSignal,
): Promise<void> {
  // Phase 1: Sync labels
  onProgress?.({ phase: "labels", current: 0, total: 1 });
  await syncLabels(client, accountId);
  onProgress?.({ phase: "labels", current: 1, total: 1 });
  if (signal?.aborted) return;

  // Phase 2 & 3: Stream thread pages newest → oldest so recent emails appear immediately
  let queryFilter: string | undefined;
  if (daysBack > 0) {
    const afterDate = new Date();
    afterDate.setDate(afterDate.getDate() - daysBack);
    const afterStr = `${afterDate.getFullYear()}/${afterDate.getMonth() + 1}/${afterDate.getDate()}`;
    queryFilter = `after:${afterStr}`;
  }

  let pageToken: string | undefined;
  let totalProcessed = 0;
  let estimatedTotal = 0;
  let maxHistoryId = "0";
  let lastUiRefreshAt = 0;
  const emailCounter = { count: 0 };

  onProgress?.({ phase: "threads", current: 0, total: 0 });

  do {
    if (signal?.aborted) return;
    const response = await client.listThreads({
      maxResults: 100,
      pageToken,
      q: queryFilter,
    });

    const pageStubs = response.threads?.map((t) => ({ id: t.id })) ?? [];
    pageToken = response.nextPageToken;

    const estimateHint = Number(response.resultSizeEstimate) || 0;
    estimatedTotal = Math.max(
      estimatedTotal,
      totalProcessed + pageStubs.length + (pageToken ? Math.max(100, estimateHint - totalProcessed - pageStubs.length) : 0),
    );

    if (pageStubs.length > 0) {
      maxHistoryId = await fetchAndStoreThreadStubs(
        client,
        accountId,
        pageStubs,
        maxHistoryId,
        estimatedTotal,
        totalProcessed,
        onProgress,
        emailCounter,
        signal,
      );
      totalProcessed += pageStubs.length;

      const now = Date.now();
      if (typeof window !== "undefined" && (now - lastUiRefreshAt >= 2000 || !pageToken || signal?.aborted)) {
        lastUiRefreshAt = now;
        window.dispatchEvent(new Event("velo-sync-done"));
        window.dispatchEvent(new Event("velo-counts-changed"));
      }
    }
  } while (pageToken && !signal?.aborted);

  if (signal?.aborted) return;

  // Store the latest history ID for delta sync
  await updateAccountSyncState(accountId, maxHistoryId);

  onProgress?.({
    phase: "done",
    current: totalProcessed,
    total: totalProcessed,
    syncedEmails: emailCounter.count,
  });
}

async function fetchAndStoreThreadStubs(
  client: GmailClient,
  accountId: string,
  stubs: readonly { id: string }[],
  initialHistoryId: string,
  overallTotal: number,
  progressOffset: number,
  onProgress?: SyncProgressCallback,
  emailCounter?: { count: number },
  signal?: AbortSignal,
): Promise<string> {
  if (stubs.length === 0) return initialHistoryId;

  let historyId = initialHistoryId;
  const autoArchiveCategories = await loadAutoArchiveCategories();
  let progress = progressOffset;
  const counter = emailCounter ?? { count: 0 };

  await parallelLimit(
    stubs.map((stub) => async () => {
      if (signal?.aborted) return;
      const currentProgress = ++progress;

      try {
        const thread = await client.getThread(stub.id, "full");
        if (signal?.aborted) return;

        if (BigInt(thread.historyId) > BigInt(historyId)) {
          historyId = thread.historyId;
        }

        if (!thread.messages || thread.messages.length === 0) {
          onProgress?.({
            phase: "messages",
            current: currentProgress,
            total: overallTotal,
            syncedEmails: counter.count,
          });
          return;
        }

        const parsedMessages = thread.messages.map(parseGmailMessage);
        await processAndStoreThread(thread, accountId, parsedMessages, client, autoArchiveCategories);
        counter.count += parsedMessages.length;
        onProgress?.({
          phase: "messages",
          current: currentProgress,
          total: overallTotal,
          syncedEmails: counter.count,
        });
        const attMsgIds = parsedMessages.filter((m) => m.attachments.length > 0).map((m) => m.id);
        if (attMsgIds.length > 0) {
          await cacheSyncedAttachments(accountId, attMsgIds);
        }
      } catch (err) {
        console.error(`Failed to sync thread ${stub.id}:`, err);
      }
    }),
    10,
  );

  return historyId;
}

/**
 * Targeted sync for `[startDate, endExclusiveDate)` on a Gmail API account.
 * Prioritizes threads missing locally FIRST, then refreshes existing threads.
 */
export async function syncPeriod(
  client: GmailClient,
  accountId: string,
  startDate: Date,
  endExclusiveDate: Date,
  existingHistoryId?: string | null,
  onProgress?: SyncProgressCallback,
  signal?: AbortSignal,
): Promise<void> {
  onProgress?.({ phase: "labels", current: 0, total: 1 });
  await syncLabels(client, accountId);
  onProgress?.({ phase: "labels", current: 1, total: 1 });
  if (signal?.aborted) return;

  const startSec = Math.floor(startDate.getTime() / 1000);
  const endExclusiveSec = Math.floor(endExclusiveDate.getTime() / 1000);
  const queryFilter = `after:${startSec} before:${endExclusiveSec}`;

  const threadStubs: { id: string }[] = [];
  let pageToken: string | undefined;

  onProgress?.({ phase: "threads", current: 0, total: 0 });

  do {
    const response = await client.listThreads({
      maxResults: 100,
      pageToken,
      q: queryFilter,
    });

    if (response.threads) {
      threadStubs.push(...response.threads.map((t) => ({ id: t.id })));
    }

    pageToken = response.nextPageToken;
    onProgress?.({
      phase: "threads",
      current: threadStubs.length,
      total: threadStubs.length + (pageToken ? 100 : 0),
    });
  } while (pageToken);

  const existingIds =
    typeof getExistingThreadIds === "function"
      ? await getExistingThreadIds(
        accountId,
        threadStubs.map((t) => t.id),
      )
      : new Set<string>();

  const missingStubs = threadStubs.filter((s) => !existingIds.has(s.id));
  const existingStubs = threadStubs.filter((s) => existingIds.has(s.id));
  const overallTotal = threadStubs.length;

  let maxHistoryId = existingHistoryId ?? "0";
  const emailCounter = { count: 0 };

  // Pass 1: Prioritize missing threads first
  maxHistoryId = await fetchAndStoreThreadStubs(
    client,
    accountId,
    missingStubs,
    maxHistoryId,
    overallTotal,
    0,
    onProgress,
    emailCounter,
    signal,
  );

  if (missingStubs.length > 0 && typeof window !== "undefined") {
    window.dispatchEvent(new Event("velo-sync-done"));
    window.dispatchEvent(new Event("velo-counts-changed"));
  }

  // Pass 2: Sync already-existing threads for this period after missing ones finish
  if (!signal?.aborted) {
    maxHistoryId = await fetchAndStoreThreadStubs(
      client,
      accountId,
      existingStubs,
      maxHistoryId,
      overallTotal,
      missingStubs.length,
      onProgress,
      emailCounter,
      signal,
    );
  }

  if (signal?.aborted) return;

  if (BigInt(maxHistoryId) > BigInt(existingHistoryId ?? "0")) {
    await updateAccountSyncState(accountId, maxHistoryId);
  }

  onProgress?.({
    phase: "done",
    current: overallTotal,
    total: overallTotal,
    syncedEmails: emailCounter.count,
  });
}

/**
 * Sync only missing threads for a Gmail label (or all mail when labelId is omitted).
 */
export async function syncMissingForLabel(
  client: GmailClient,
  accountId: string,
  labelId?: string,
  existingHistoryId?: string | null,
  onProgress?: SyncProgressCallback,
  signal?: AbortSignal,
): Promise<{ fetched: number }> {
  onProgress?.({ phase: "labels", current: 0, total: 1 });
  await syncLabels(client, accountId);
  onProgress?.({ phase: "labels", current: 1, total: 1 });
  if (signal?.aborted) return { fetched: 0 };

  const threadStubs: { id: string }[] = [];
  let pageToken: string | undefined;

  onProgress?.({ phase: "threads", current: 0, total: 0 });
  do {
    const response = await client.listThreads({
      labelIds: labelId && labelId !== "ALL" ? [labelId] : undefined,
      maxResults: 100,
      pageToken,
    });
    if (response.threads) {
      threadStubs.push(...response.threads.map((t) => ({ id: t.id })));
    }
    pageToken = response.nextPageToken;
    onProgress?.({
      phase: "threads",
      current: threadStubs.length,
      total: threadStubs.length + (pageToken ? 100 : 0),
    });
  } while (pageToken);

  const existingIds =
    typeof getExistingThreadIds === "function"
      ? await getExistingThreadIds(
        accountId,
        threadStubs.map((t) => t.id),
      )
      : new Set<string>();

  const missingStubs = threadStubs.filter((s) => !existingIds.has(s.id));
  if (missingStubs.length === 0) {
    onProgress?.({ phase: "done", current: 0, total: 0 });
    return { fetched: 0 };
  }

  const missingCounter = { count: 0 };
  const maxHistoryId = await fetchAndStoreThreadStubs(
    client,
    accountId,
    missingStubs,
    existingHistoryId ?? "0",
    missingStubs.length,
    0,
    onProgress,
    missingCounter,
    signal,
  );

  if (signal?.aborted) return { fetched: missingCounter.count };

  if (BigInt(maxHistoryId) > BigInt(existingHistoryId ?? "0")) {
    await updateAccountSyncState(accountId, maxHistoryId);
  }

  onProgress?.({
    phase: "done",
    current: missingStubs.length,
    total: missingStubs.length,
    syncedEmails: missingCounter.count,
  });
  return { fetched: missingStubs.length };
}

/**
 * Delta sync: fetch only changes since last sync using history API.
 */
/**
 * Process a batch of promises with limited concurrency.
 */
async function parallelLimit<T>(
  tasks: (() => Promise<T>)[],
  limit: number,
): Promise<T[]> {
  const results: T[] = [];
  let index = 0;

  async function next(): Promise<void> {
    while (index < tasks.length) {
      const i = index++;
      results[i] = await tasks[i]!();
    }
  }

  const workers = Array.from({ length: Math.min(limit, tasks.length) }, () => next());
  await Promise.all(workers);
  return results;
}

/**
 * Delta sync: fetch only changes since last sync using history API.
 */
export async function deltaSync(
  client: GmailClient,
  accountId: string,
  lastHistoryId: string,
  onProgress?: SyncProgressCallback,
  signal?: AbortSignal,
): Promise<void> {
  try {
    // Paginate through all history pages
    const affectedThreadIds = new Set<string>();
    const newInboxMessageIds = new Set<string>();
    let latestHistoryId = lastHistoryId;
    let pageToken: string | undefined;

    do {
      const response = await client.getHistory(lastHistoryId, undefined, pageToken);
      latestHistoryId = response.historyId;

      if (response.history) {
        for (const item of response.history) {
          if (item.messagesAdded) {
            for (const added of item.messagesAdded) {
              affectedThreadIds.add(added.message.threadId);
              // Track new unread inbox messages for notifications
              const labels = added.message.labelIds ?? [];
              if (labels.includes("INBOX") && labels.includes("UNREAD")) {
                newInboxMessageIds.add(added.message.id);
              }
            }
          }
          if (item.messagesDeleted) {
            for (const deleted of item.messagesDeleted) {
              affectedThreadIds.add(deleted.message.threadId);
            }
          }
          if (item.labelsAdded) {
            for (const labeled of item.labelsAdded) {
              affectedThreadIds.add(labeled.message.threadId);
            }
          }
          if (item.labelsRemoved) {
            for (const unlabeled of item.labelsRemoved) {
              affectedThreadIds.add(unlabeled.message.threadId);
            }
          }
        }
      }

      pageToken = response.nextPageToken;
    } while (pageToken);

    if (affectedThreadIds.size === 0) {
      if (signal?.aborted) return;
    await updateAccountSyncState(accountId, latestHistoryId);
      return;
    }

    // Load settings once for the whole sync cycle
    const autoArchiveCategories = await loadAutoArchiveCategories();
    const mutedThreadIds = await getMutedThreadIds(accountId);
    const smartNotifications = (await getSetting("smart_notifications")) !== "false";
    const notifyCategories = new Set(
      ((await getSetting("notify_categories")) ?? "Primary").split(",").map((s) => s.trim()).filter(Boolean),
    );
    const vipSenders = smartNotifications ? await getVipSenders(accountId) : new Set<string>();

    // Re-fetch affected threads in parallel (max 10 concurrent)
    const threadIds = [...affectedThreadIds];
    let processedThreads = 0;
    let syncedEmails = 0;
    await parallelLimit(
      threadIds.map((threadId) => async () => {
        if (signal?.aborted) return;
        try {
          // Skip metadata overwrite for threads with pending local changes
          const pendingOps = await getPendingOpsForResource(accountId, threadId);
          if (pendingOps.length > 0) {
            console.log(`[deltaSync] Skipping thread ${threadId}: has ${pendingOps.length} pending local ops`);
            return;
          }

          const thread = await client.getThread(threadId, "full");
          if (signal?.aborted) return;

          if (!thread.messages || thread.messages.length === 0) return;

          const parsedMessages = thread.messages.map(parseGmailMessage);
          await processAndStoreThread(thread, accountId, parsedMessages, client, autoArchiveCategories);
          processedThreads++;
          syncedEmails += parsedMessages.length;
          onProgress?.({
            phase: "messages",
            current: processedThreads,
            total: threadIds.length,
            syncedEmails,
          });
          const attMsgIds = parsedMessages.filter((m) => m.attachments.length > 0).map((m) => m.id);
          if (attMsgIds.length > 0) {
            await cacheSyncedAttachments(accountId, attMsgIds);
          }

          // Auto-archive muted threads that reappear in INBOX
          if (mutedThreadIds.has(threadId)) {
            const hasInbox = parsedMessages.some((m) => m.labelIds.includes("INBOX"));
            if (hasInbox) {
              try {
                await client.modifyThread(threadId, undefined, ["INBOX"]);
                await setThreadLabels(accountId, threadId,
                  [...new Set(parsedMessages.flatMap((m) => m.labelIds))].filter((l) => l !== "INBOX"),
                );
              } catch (err) {
                console.error(`Failed to auto-archive muted thread ${threadId}:`, err);
              }
            }
          }

          // Send desktop notifications for new unread inbox messages (smart-filtered)
          // Skip notifications for muted threads
          for (const parsed of parsedMessages) {
            if (newInboxMessageIds.has(parsed.id) && !mutedThreadIds.has(threadId)) {
              const fromAddr = parsed.fromAddress ?? undefined;
              if (shouldNotifyForMessage(smartNotifications, notifyCategories, vipSenders, await getThreadCategory(accountId, threadId), fromAddr)) {
                const sender = parsed.fromName ?? parsed.fromAddress ?? "Unknown";
                queueNewEmailNotification(
                  sender,
                  parsed.subject ?? "",
                  parsed.threadId,
                  accountId,
                  fromAddr,
                );
              }
            }
          }

          // Apply filters to new inbox messages in this thread
          const newMessages = parsedMessages.filter((m) => newInboxMessageIds.has(m.id));
          if (newMessages.length > 0) {
            try {
              await applyFiltersToMessages(accountId, newMessages);
            } catch (err) {
              console.error(`Failed to apply filters to thread ${threadId}:`, err);
            }

            // Apply smart labels (fire-and-forget, non-blocking)
            import("@/services/smartLabels/smartLabelManager")
              .then(({ applySmartLabelsToMessages }) => applySmartLabelsToMessages(accountId, newMessages))
              .catch((err) => console.error("Smart label error:", err));
          }
        } catch (err) {
          console.error(`Failed to re-sync thread ${threadId}:`, err);
        }
      }),
      10,
    );

    if (signal?.aborted) return;
    await updateAccountSyncState(accountId, latestHistoryId);

    // Fire-and-forget AI categorization for new threads
    import("@/services/ai/categorizationManager")
      .then(({ categorizeNewThreads }) => categorizeNewThreads(accountId))
      .catch((err) => console.error("Categorization error:", err));
  } catch (err) {
    // historyId might be too old — need full re-sync
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("404") || message.includes("historyId")) {
      console.warn("History ID expired, triggering full re-sync");
      throw new Error("HISTORY_EXPIRED");
    }
    throw err;
  }
}
