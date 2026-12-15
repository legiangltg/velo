import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getAccount } from "../db/accounts";
import { ensureFreshToken } from "../oauth/oauthTokenManager";
import { buildImapConfig } from "./imapConfigBuilder";
import { imapStartIdle, imapStopIdle } from "./tauriCommands";

export interface ImapIdleEventPayload {
  account_id: string;
  folder: string;
}

const IDLE_DEBOUNCE_MS = 1_000;
const OAUTH_IDLE_REFRESH_MS = 45 * 60 * 1000;

const activeIdleAccounts = new Set<string>();
const pendingDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
let oauthRefreshTimer: ReturnType<typeof setInterval> | null = null;
let unlistenIdleEvent: UnlistenFn | null = null;
let generationCounter = 0;

/**
 * Start persistent IMAP IDLE INBOX watchers for IMAP accounts in `accountIds`.
 * When the server emits a new-mail event, `onNewMail(accountId)` is triggered
 * after a short per-account debounce.
 */
export async function startImapIdleListeners(
  accountIds: string[],
  onNewMail: (accountId: string) => void | Promise<void>,
): Promise<void> {
  await stopImapIdleListeners();

  const currentGen = ++generationCounter;
  if (accountIds.length === 0) return;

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
          void Promise.resolve(onNewMail(accountId)).catch((err) => {
            console.warn(`[imapIdleManager] Failed IDLE sync for ${accountId}:`, err);
          });
        }, IDLE_DEBOUNCE_MS);

        pendingDebounceTimers.set(accountId, timer);
      },
    );
  } catch (err) {
    // Non-Tauri environment (e.g. unit tests or browser preview)
    console.debug("[imapIdleManager] Tauri event listener unavailable:", err);
    return;
  }

  if (currentGen !== generationCounter) {
    if (unlistenIdleEvent) {
      unlistenIdleEvent();
      unlistenIdleEvent = null;
    }
    return;
  }

  const oauthIdleAccounts: string[] = [];

  for (const accountId of accountIds) {
    if (currentGen !== generationCounter) return;
    try {
      const account = await getAccount(accountId);
      if (!account || account.provider !== "imap" || !account.imap_host) {
        continue;
      }

      const accessToken =
        account.auth_method === "oauth2"
          ? await ensureFreshToken(account)
          : undefined;
      const config = buildImapConfig(account, accessToken);

      if (currentGen !== generationCounter) return;
      await imapStartIdle(accountId, config);
      activeIdleAccounts.add(accountId);

      if (account.auth_method === "oauth2") {
        oauthIdleAccounts.push(accountId);
      }
    } catch (err) {
      console.warn(`[imapIdleManager] Could not start IDLE for ${accountId}:`, err);
    }
  }

  if (oauthIdleAccounts.length > 0 && currentGen === generationCounter) {
    oauthRefreshTimer = setInterval(() => {
      void refreshOAuthIdleWatchers(oauthIdleAccounts);
    }, OAUTH_IDLE_REFRESH_MS);
  }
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

  const idsToStop = [...activeIdleAccounts];
  activeIdleAccounts.clear();

  await Promise.all(
    idsToStop.map((accountId) =>
      imapStopIdle(accountId).catch((err) => {
        console.debug(`[imapIdleManager] Stop IDLE failed for ${accountId}:`, err);
      }),
    ),
  );
}
