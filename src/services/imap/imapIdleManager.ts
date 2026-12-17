import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getAccount } from "../db/accounts";
import { ensureFreshToken } from "../oauth/oauthTokenManager";
import { buildImapConfig } from "./imapConfigBuilder";
import { imapStartIdle, imapStopIdle } from "./tauriCommands";
import { useUIStore } from "@/stores/uiStore";

export interface ImapIdleEventPayload {
  account_id: string;
  folder: string;
}

const IDLE_DEBOUNCE_MS = 1_000;
const OAUTH_IDLE_REFRESH_MS = 45 * 60 * 1000;

const activeIdleAccounts = new Set<string>();
const oauthIdleAccounts = new Set<string>();
const pendingDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
let oauthRefreshTimer: ReturnType<typeof setInterval> | null = null;
let unlistenIdleEvent: UnlistenFn | null = null;
let unlistenAuthErrorEvent: UnlistenFn | null = null;
let generationCounter = 0;
let idleCallback: ((accountId: string) => void | Promise<void>) | null = null;

function ensureOAuthRefreshTimer(): void {
  if (oauthRefreshTimer || oauthIdleAccounts.size === 0) return;
  oauthRefreshTimer = setInterval(() => {
    void refreshOAuthIdleWatchers([...oauthIdleAccounts]);
  }, OAUTH_IDLE_REFRESH_MS);
}

async function ensureEventListener(): Promise<boolean> {
  if (unlistenIdleEvent) return true;
  try {
    unlistenIdleEvent = await listen<ImapIdleEventPayload>(
      "imap-idle-new-mail",
      (event) => {
        const accountId = event.payload?.account_id;
        if (!accountId || !activeIdleAccounts.has(accountId)) return;

        const existing = pendingDebounceTimers.get(accountId);
        if (existing) clearTimeout(existing);

        const timer = setTimeout(() => {
          pendingDebounceTimers.delete(accountId);
          const cb = idleCallback;
          if (!cb) return;
          void Promise.resolve(cb(accountId)).catch((err) => {
            console.warn(`[imapIdleManager] Failed IDLE sync for ${accountId}:`, err);
          });
        }, IDLE_DEBOUNCE_MS);

        pendingDebounceTimers.set(accountId, timer);
      },
    );
    unlistenAuthErrorEvent = await listen<ImapIdleEventPayload>(
      "imap-idle-auth-error",
      (event) => {
        const accountId = event.payload?.account_id;
        if (!accountId || !activeIdleAccounts.has(accountId) || !useUIStore.getState().isOnline) {
          return;
        }
        void refreshOAuthIdleWatchers([accountId]);
      },
    );
    return true;
  } catch (err) {
    console.debug("[imapIdleManager] Tauri event listener unavailable:", err);
    return false;
  }
}

async function startSingleIdleWatcher(accountId: string, expectedGen: number): Promise<boolean> {
  if (!useUIStore.getState().isOnline) return false;
  try {
    const account = await getAccount(accountId);
    if (!account || account.provider !== "imap" || !account.imap_host) {
      return false;
    }

    // Do not open a concurrent IDLE connection while initial sync is still running
    if (!account.history_id) {
      return false;
    }

    const accessToken =
      account.auth_method === "oauth2"
        ? await ensureFreshToken(account)
        : undefined;
    const config = buildImapConfig(account, accessToken);

    if (expectedGen !== generationCounter) return false;
    await imapStartIdle(accountId, config);
    activeIdleAccounts.add(accountId);
    if (account.auth_method === "oauth2") {
      oauthIdleAccounts.add(accountId);
      ensureOAuthRefreshTimer();
      return true;
    }
    return false;
  } catch (err) {
    console.warn(`[imapIdleManager] Could not start IDLE for ${accountId}:`, err);
    return false;
  }
}

/**
 * Start persistent IMAP IDLE INBOX watchers for IMAP accounts in `accountIds`
 * that have completed initial sync.
 */
export async function startImapIdleListeners(
  accountIds: string[],
  onNewMail: (accountId: string) => void | Promise<void>,
): Promise<void> {
  await stopImapIdleListeners();
  if (!useUIStore.getState().isOnline) return;

  const currentGen = ++generationCounter;
  idleCallback = onNewMail;
  if (accountIds.length === 0) return;

  const ready = await ensureEventListener();
  if (!ready) return;

  if (currentGen !== generationCounter) {
    if (unlistenIdleEvent) {
      unlistenIdleEvent();
      unlistenIdleEvent = null;
    }
    if (unlistenAuthErrorEvent) {
      unlistenAuthErrorEvent();
      unlistenAuthErrorEvent = null;
    }
    return;
  }

  for (const accountId of accountIds) {
    if (currentGen !== generationCounter) return;
    await startSingleIdleWatcher(accountId, currentGen);
  }
}

/**
 * Activate IDLE for a single IMAP account once its initial sync completes.
 */
export async function startImapIdleForAccount(
  accountId: string,
  onNewMail?: (accountId: string) => void | Promise<void>,
): Promise<void> {
  if (onNewMail) idleCallback = onNewMail;
  if (!idleCallback) return;
  const ready = await ensureEventListener();
  if (!ready) return;
  await startSingleIdleWatcher(accountId, generationCounter);
}

async function refreshOAuthIdleWatchers(accountIds: string[]): Promise<void> {
  for (const accountId of accountIds) {
    if (!activeIdleAccounts.has(accountId)) continue;
    try {
      const account = await getAccount(accountId);
      if (!account || account.provider !== "imap" || account.auth_method !== "oauth2" || !account.imap_host) {
        continue;
      }
      const accessToken = await ensureFreshToken(account);
      const config = buildImapConfig(account, accessToken);
      await imapStartIdle(accountId, config);
    } catch (err) {
      console.warn(`[imapIdleManager] Failed OAuth2 IDLE refresh for ${accountId}:`, err);
    }
  }
}

/**
 * Stop all active IMAP IDLE watchers and clear listeners/timers.
 */
export async function stopImapIdleListeners(): Promise<void> {
  generationCounter++;
  idleCallback = null;

  if (oauthRefreshTimer) {
    clearInterval(oauthRefreshTimer);
    oauthRefreshTimer = null;
  }

  for (const timer of pendingDebounceTimers.values()) {
    clearTimeout(timer);
  }
  pendingDebounceTimers.clear();

  if (unlistenIdleEvent) {
    unlistenIdleEvent();
    unlistenIdleEvent = null;
  }
  if (unlistenAuthErrorEvent) {
    unlistenAuthErrorEvent();
    unlistenAuthErrorEvent = null;
  }

  const idsToStop = [...activeIdleAccounts];
  activeIdleAccounts.clear();
  oauthIdleAccounts.clear();

  await Promise.all(
    idsToStop.map((accountId) =>
      imapStopIdle(accountId).catch((err) => {
        console.debug(`[imapIdleManager] Stop IDLE failed for ${accountId}:`, err);
      }),
    ),
  );
}
