import { getGmailClient } from "./tokenManager";
import { initialSync, deltaSync, syncPeriod as gmailSyncPeriod, syncMissingForLabel, type SyncProgress } from "./sync";
import { getAccount, clearAccountHistoryId } from "../db/accounts";
import { getSetting } from "../db/settings";
import { getThreadCountForAccount, deleteAllThreadsForAccount } from "../db/threads";
import { deleteAllMessagesForAccount } from "../db/messages";
import { imapInitialSync, imapDeltaSync, imapSyncPeriod, imapSyncFolderMissing } from "../imap/imapSync";
import { clearAllFolderSyncStates } from "../db/folderSyncState";
import { ensureFreshToken } from "../oauth/oauthTokenManager";
import { hasCalendarSupport, getCalendarProvider } from "../calendar/providerFactory";
import { getVisibleCalendars, upsertCalendar, updateCalendarSyncToken } from "../db/calendars";
import { upsertCalendarEvent, deleteEventByRemoteId } from "../db/calendarEvents";

const SYNC_INTERVAL_MS = 60_000; // 60 seconds — delta syncs are lightweight (single API call when idle)

function parseSyncPeriodDays(raw: string | null): number {
  if (raw === null) return 365;
  const parsed = parseInt(raw, 10);
  // 0 represents "All time"; negative or invalid values fall back to 365 days
  return Number.isNaN(parsed) || parsed < 0 ? 365 : parsed;
}

/** Map IMAP sync phases to the SyncProgress phases the UI understands. */
function mapImapPhase(phase: string): "labels" | "threads" | "messages" | "done" {
  if (phase === "folders") return "labels";
  if (phase === "threading" || phase === "storing_threads") return "threads";
  if (phase === "messages") return "messages";
  if (phase === "done") return "done";
  return phase as "labels" | "threads" | "messages" | "done";
}

let syncTimer: ReturnType<typeof setInterval> | null = null;
const accountSyncChains = new Map<string, Promise<void>>();
const activeSyncAccounts = new Set<string>();

function enqueueAccountTask(
  accountId: string,
  fn: () => Promise<void>,
): Promise<void> {
  const prev = accountSyncChains.get(accountId) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      activeSyncAccounts.add(accountId);
      try {
        await fn();
      } finally {
        activeSyncAccounts.delete(accountId);
      }
    });

  accountSyncChains.set(accountId, next);
  return next.finally(() => {
    if (accountSyncChains.get(accountId) === next) {
      accountSyncChains.delete(accountId);
    }
  });
}

export type SyncStatusCallback = (
  accountId: string,
  status: "syncing" | "done" | "error",
  progress?: SyncProgress,
  error?: string,
) => void;

let statusCallback: SyncStatusCallback | null = null;

export function onSyncStatus(cb: SyncStatusCallback): () => void {
  statusCallback = cb;
  return () => {
    statusCallback = null;
  };
}

async function getAccountSyncDays(accountId: string): Promise<number> {
  const perAccount = await getSetting(`sync_period_days_${accountId}`);
  if (perAccount !== null && perAccount !== undefined) {
    return parseSyncPeriodDays(perAccount);
  }
  const globalPeriod = await getSetting("sync_period_days");
  return parseSyncPeriodDays(globalPeriod);
}

/**
 * Run a sync for a single Gmail API account (initial or delta).
 */
async function syncGmailAccount(accountId: string): Promise<void> {
  const client = await getGmailClient(accountId);
  const account = await getAccount(accountId);

  if (!account) {
    throw new Error("Account not found");
  }

  const syncDays = await getAccountSyncDays(accountId);

  if (account.history_id) {
    // Delta sync
    try {
      await deltaSync(client, accountId, account.history_id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err ?? "");
      if (message === "HISTORY_EXPIRED") {
        // Fallback to full sync
        await initialSync(client, accountId, syncDays, (progress) => {
          statusCallback?.(accountId, "syncing", progress);
        });
      } else {
        throw err;
      }
    }
  } else {
    // First time — full initial sync
    await initialSync(client, accountId, syncDays, (progress) => {
      statusCallback?.(accountId, "syncing", progress);
    });
  }
}

/**
 * Run a sync for a single IMAP account (initial or delta).
 */
async function syncImapAccount(accountId: string): Promise<void> {
  const account = await getAccount(accountId);

  if (!account) {
    throw new Error("Account not found");
  }

  // Refresh OAuth2 token before syncing (if applicable)
  if (account.auth_method === "oauth2") {
    await ensureFreshToken(account);
  }

  const syncDays = await getAccountSyncDays(accountId);

  const hadHistoryId = Boolean(account.history_id);

  if (account.history_id) {
    // Delta sync — IMAP uses folder-level UID tracking
    const result = await imapDeltaSync(accountId, syncDays);

    // Recovery: if delta sync found nothing new but the DB has no threads,
    // the previous initial sync likely failed or stored data incorrectly.
    // Force a full re-sync to recover.
    if (result.messages.length === 0) {
      const threadCount = await getThreadCountForAccount(accountId);
      if (threadCount === 0) {
        console.warn(`[syncManager] IMAP delta sync returned 0 new messages and DB has 0 threads for ${accountId} — forcing full re-sync`);
        await clearAccountHistoryId(accountId);
        await clearAllFolderSyncStates(accountId);
        await imapInitialSync(accountId, syncDays, (progress) => {
          statusCallback?.(accountId, "syncing", {
            phase: mapImapPhase(progress.phase),
            current: progress.current,
            total: progress.total,
          });
        });
      }
    }
  } else {
    // First time — full initial sync
    await imapInitialSync(accountId, syncDays, (progress) => {
      statusCallback?.(accountId, "syncing", {
        phase: mapImapPhase(progress.phase),
        current: progress.current,
        total: progress.total,
      });
    });
  }

  // Activate IDLE now that initial sync completed
  if (!hadHistoryId) {
    import("../imap/imapIdleManager")
      .then(({ startImapIdleForAccount }) =>
        startImapIdleForAccount(accountId, (idleAcctId) => {
          if (activeSyncAccounts.has(idleAcctId)) return;
          void syncAccount(idleAcctId).catch((err) => {
            console.warn(`[syncManager] IDLE-triggered sync failed for ${idleAcctId}:`, err);
          });
        }),
      )
      .catch(() => {});
  }
}

/**
 * Sync calendars for a single account via the CalendarProvider abstraction.
 * Discovers calendars, syncs events for each visible calendar, stores results in DB.
 */
async function syncCalendarForAccount(accountId: string): Promise<void> {
  try {
    const supported = await hasCalendarSupport(accountId);
    if (!supported) return;

    const provider = await getCalendarProvider(accountId);

    // Discover/update calendars
    const calendarInfos = await provider.listCalendars();
    for (const cal of calendarInfos) {
      await upsertCalendar({
        accountId,
        provider: provider.type,
        remoteId: cal.remoteId,
        displayName: cal.displayName,
        color: cal.color,
        isPrimary: cal.isPrimary,
      });
    }

    // Sync events for each visible calendar
    const visibleCals = await getVisibleCalendars(accountId);
    for (const cal of visibleCals) {
      try {
        const syncResult = await provider.syncEvents(cal.remote_id, cal.sync_token ?? undefined);

        // Upsert created/updated events
        for (const event of [...syncResult.created, ...syncResult.updated]) {
          await upsertCalendarEvent({
            accountId,
            googleEventId: event.remoteEventId,
            summary: event.summary,
            description: event.description,
            location: event.location,
            startTime: event.startTime,
            endTime: event.endTime,
            isAllDay: event.isAllDay,
            status: event.status,
            organizerEmail: event.organizerEmail,
            attendeesJson: event.attendeesJson,
            htmlLink: event.htmlLink,
            calendarId: cal.id,
            remoteEventId: event.remoteEventId,
            etag: event.etag,
            icalData: event.icalData,
            uid: event.uid,
          });
        }

        // Delete removed events
        for (const remoteId of syncResult.deletedRemoteIds) {
          await deleteEventByRemoteId(cal.id, remoteId);
        }

        // Update sync token
        if (syncResult.newSyncToken || syncResult.newCtag) {
          await updateCalendarSyncToken(cal.id, syncResult.newSyncToken, syncResult.newCtag);
        }
      } catch (err) {
        console.warn(`[syncManager] Calendar sync failed for ${cal.display_name ?? cal.remote_id}:`, err);
      }
    }

    // Emit event for UI update
    window.dispatchEvent(new CustomEvent("velo-calendar-sync-done"));
  } catch (err) {
    console.warn(`[syncManager] Calendar sync failed for account ${accountId}:`, err);
  }
}

/**
 * Run a sync for a single account (initial or delta).
 * Routes to Gmail or IMAP sync based on account provider.
 */
async function syncAccountInternal(accountId: string): Promise<void> {
  try {
    const account = await getAccount(accountId);

    if (!account) {
      throw new Error("Account not found");
    }

    statusCallback?.(accountId, "syncing");

    console.log(`[syncManager] Syncing account ${accountId} (provider=${account.provider}, history_id=${account.history_id ?? "null"})`);

    if (account.provider === "caldav") {
      // CalDAV-only accounts — skip email sync, only sync calendar
      await syncCalendarForAccount(accountId);
      statusCallback?.(accountId, "done");
      return;
    }

    if (account.provider === "imap") {
      await syncImapAccount(accountId);
    } else {
      await syncGmailAccount(accountId);
    }

    // Always emit "done" when an initial sync completes (clears the bar).
    // Also emit for delta syncs that fell back to initial (recovery re-sync)
    // since those emit progress via statusCallback inside syncImapAccount.
    statusCallback?.(accountId, "done");

    // Sync calendar alongside email (non-blocking — calendar errors don't affect email sync)
    syncCalendarForAccount(accountId).catch((err) => {
      console.warn(`[syncManager] Calendar sync error for ${accountId}:`, err);
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err ?? "Unknown error");
    console.error(`[syncManager] Sync failed for account ${accountId}:`, message);
    statusCallback?.(accountId, "error", undefined, message);
  }
}

async function runSync(accountIds: string[]): Promise<void> {
  for (const id of accountIds) {
    await enqueueAccountTask(id, () => syncAccountInternal(id));
  }
}

/**
 * Run sync for a single account, serialized per account so other accounts
 * syncing large mailboxes never block this account.
 */
export async function syncAccount(accountId: string, _prioritize = false): Promise<void> {
  return enqueueAccountTask(accountId, () => syncAccountInternal(accountId));
}

/**
 * Start the background sync timer for all accounts.
 * When `skipImmediateSync` is true the first periodic sync is deferred to the
 * next interval tick — useful when the caller already triggered a sync for a
 * newly-added account and doesn't want existing accounts to block it.
 */
export function startBackgroundSync(accountIds: string[], skipImmediateSync = false): void {
  stopBackgroundSync();

  if (!skipImmediateSync) {
    // Immediate sync
    runSync(accountIds);
  }

  // Periodic sync (skip accounts currently mid-sync so long initial syncs don't stack)
  syncTimer = setInterval(() => {
    const idleIds = accountIds.filter((id) => !activeSyncAccounts.has(id));
    if (idleIds.length > 0) {
      runSync(idleIds);
    }
  }, SYNC_INTERVAL_MS);

  // Instant push for IMAP INBOX via RFC 2177 IDLE
  import("../imap/imapIdleManager")
    .then(({ startImapIdleListeners }) =>
      startImapIdleListeners(accountIds, (accountId) => {
        if (activeSyncAccounts.has(accountId)) return;
        void syncAccount(accountId).catch((err) => {
          console.warn(`[syncManager] IDLE-triggered sync failed for ${accountId}:`, err);
        });
      }),
    )
    .catch((err) => {
      console.debug("[syncManager] IMAP IDLE listeners unavailable:", err);
    });
}

/**
 * Stop the background sync timer.
 */
export function stopBackgroundSync(): void {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }

  import("../imap/imapIdleManager")
    .then(({ stopImapIdleListeners }) => stopImapIdleListeners())
    .catch(() => {});
}

import { resolveSyncPeriodRange, type SyncPeriodRange } from "../sync/syncPeriod";
export { resolveSyncPeriodRange, type SyncPeriodRange };

async function runDirectAccountTask(
  accountId: string,
  label: string,
  task: (account: NonNullable<Awaited<ReturnType<typeof getAccount>>>) => Promise<void>,
): Promise<void> {
  try {
    const account = await getAccount(accountId);
    if (!account) {
      throw new Error("Account not found");
    }

    statusCallback?.(accountId, "syncing");

    if (account.provider === "caldav") {
      await syncCalendarForAccount(accountId);
      statusCallback?.(accountId, "done");
      return;
    }

    await task(account);
    statusCallback?.(accountId, "done");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err ?? "Unknown error");
    console.error(`[syncManager] ${label} failed for ${accountId}:`, message);
    statusCallback?.(accountId, "error", undefined, message);
  }
}

async function runSerializedAccountTask(
  accountId: string,
  label: string,
  task: (account: NonNullable<Awaited<ReturnType<typeof getAccount>>>) => Promise<void>,
): Promise<void> {
  return enqueueAccountTask(accountId, () => runDirectAccountTask(accountId, label, task));
}

/**
 * Run a targeted period sync for a single account, serialized cleanly behind
 * any in-flight background or manual sync.
 */
export async function syncAccountPeriod(
  accountId: string,
  range: SyncPeriodRange,
): Promise<void> {
  return runSerializedAccountTask(accountId, `Period sync (${range.label})`, async (account) => {
    if (account.provider === "imap") {
      if (account.auth_method === "oauth2") {
        await ensureFreshToken(account);
      }
      await imapSyncPeriod(accountId, range.startDate, range.endExclusiveDate, (progress) => {
        statusCallback?.(accountId, "syncing", {
          phase: mapImapPhase(progress.phase),
          current: progress.current,
          total: progress.total,
        });
      });
    } else {
      const client = await getGmailClient(accountId);
      await gmailSyncPeriod(
        client,
        accountId,
        range.startDate,
        range.endExclusiveDate,
        account.history_id,
        (progress) => {
          statusCallback?.(accountId, "syncing", progress);
        },
      );
    }
  });
}

/**
 * Sync only missing emails/threads for a specific folder (IMAP) or label (Gmail).
 */
export async function syncMissingForFolder(
  accountId: string,
  folderKey: string,
): Promise<void> {
  return runDirectAccountTask(accountId, `Sync missing (${folderKey})`, async (account) => {
    if (account.provider === "imap") {
      if (account.auth_method === "oauth2") {
        await ensureFreshToken(account);
      }
      await imapSyncFolderMissing(accountId, folderKey, (progress) => {
        statusCallback?.(accountId, "syncing", {
          phase: mapImapPhase(progress.phase),
          current: progress.current,
          total: progress.total,
        });
      });
    } else {
      const client = await getGmailClient(accountId);
      await syncMissingForLabel(
        client,
        accountId,
        folderKey === "ALL" ? undefined : folderKey,
        account.history_id,
        (progress) => {
          statusCallback?.(accountId, "syncing", progress);
        },
      );
    }
  });
}

/**
 * Trigger an immediate sync for all provided accounts.
 * Waits for completion even if a background sync is in progress.
 */
export async function triggerSync(accountIds: string[]): Promise<void> {
  await runSync(accountIds);
}

/**
 * Clear history IDs and perform a full re-sync for all provided accounts.
 * This re-downloads all threads from scratch.
 */
export async function forceFullSync(accountIds: string[]): Promise<void> {
  for (const id of accountIds) {
    await clearAccountHistoryId(id);
    await clearAllFolderSyncStates(id);
  }
  await runSync(accountIds);
}

/**
 * Delete all local data for a single account and re-sync from scratch.
 * Removes all threads, messages, history ID, and IMAP folder sync states,
 * then runs a fresh initial sync.
 */
export async function resyncAccount(accountId: string): Promise<void> {
  await deleteAllThreadsForAccount(accountId);
  await deleteAllMessagesForAccount(accountId);
  await clearAccountHistoryId(accountId);
  await clearAllFolderSyncStates(accountId);
  await runSync([accountId]);
}
