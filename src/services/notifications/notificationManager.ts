import { invoke } from "@tauri-apps/api/core";
import {
  sendNotification,
  registerActionTypes,
  onAction,
} from "@tauri-apps/plugin-notification";
import { getSetting } from "../db/settings";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { normalizeEmail } from "@/utils/emailUtils";
import { translate } from "@/i18n";

let initialized = false;
let notificationsEnabled = true;

interface NotificationContext {
  threadId?: string;
  accountId?: string;
  fromAddress?: string;
  subject?: string;
}

let lastNotificationContext: NotificationContext | null = null;
const recentContexts = new Map<string, NotificationContext>();

async function showAndFocusMainWindow(): Promise<void> {
  const mainWindow = await WebviewWindow.getByLabel("main");
  if (mainWindow) {
    await mainWindow.show();
    await mainWindow.setFocus();
  }
}

async function isNotificationsSettingEnabled(): Promise<boolean> {
  try {
    const setting = await getSetting("notifications_enabled");
    const enabled = setting !== "false";
    notificationsEnabled = enabled;
    return enabled;
  } catch {
    return notificationsEnabled;
  }
}

/**
 * Update cached notification enabled flag immediately when user toggles Settings.
 */
export function setNotificationsEnabled(enabled: boolean): void {
  notificationsEnabled = enabled;
}

/**
 * Send an OS desktop notification directly via Velo's native Rust command
 * (`show_desktop_notification`), which registers Velo's Windows AppUserModelID
 * for unpackaged/portable builds, shows Windows Toasts with proper error reporting,
 * and falls back to `tauri-plugin-notification` on macOS/Linux.
 */
async function dispatchOsNotification(payload: {
  title: string;
  body: string;
  actionTypeId?: string;
}): Promise<void> {
  try {
    await invoke("show_desktop_notification", {
      title: payload.title,
      body: payload.body,
      silent: false,
    });
  } catch (err) {
    // Fallback only for non-Tauri browser environments
    const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (
      !isTauri &&
      typeof window !== "undefined" &&
      "Notification" in window &&
      window.Notification.permission === "granted"
    ) {
      sendNotification(payload);
      return;
    }
    throw err;
  }
}

/**
 * Send an immediate test notification (for Settings > Notifications).
 */
export async function sendTestNotification(): Promise<void> {
  await dispatchOsNotification({
    title: translate("settings.notifications.testTitle"),
    body: translate("settings.notifications.testBody"),
    actionTypeId: "default",
  });
}

/**
 * Initialize notification permissions and action types.
 */
export async function initNotifications(): Promise<void> {
  if (initialized) return;
  initialized = true;

  notificationsEnabled = await isNotificationsSettingEnabled();

  // Check native plugin permission directly via Tauri IPC (on Windows this is Granted).
  // Register action types and handlers (only supported on mobile/macOS platforms).
  try {
    await invoke("plugin:notification|is_permission_granted");
  } catch {
    // Non-Tauri environment
  }

  // Register action types and handlers (not available on all platforms)
  try {
    await registerActionTypes([
      {
        id: "default",
        actions: [],
      },
      {
        id: "email",
        actions: [
          { id: "reply", title: "Reply" },
          { id: "archive", title: "Archive" },
        ],
      },
    ]);

    await onAction(async (event) => {
      const actionId = event.actionTypeId;
      const ctx = lastNotificationContext;

      if (actionId === "reply" && ctx?.threadId && ctx?.accountId) {
        await showAndFocusMainWindow();
        const { useComposerStore } = await import("../../stores/composerStore");
        useComposerStore.getState().openComposer({
          mode: "reply",
          to: ctx.fromAddress ? [ctx.fromAddress] : [],
          subject: ctx.subject ? `Re: ${ctx.subject}` : "",
          threadId: ctx.threadId,
        });
      } else if (actionId === "archive" && ctx?.threadId && ctx?.accountId) {
        try {
          const { archiveThread } = await import("../emailActions");
          await archiveThread(ctx.accountId, ctx.threadId, []);
        } catch (err) {
          console.error("Failed to archive from notification:", err);
        }
      } else {
        await showAndFocusMainWindow();
        if (ctx?.threadId) {
          const { navigateToLabel } = await import("../../router/navigate");
          navigateToLabel("inbox", { threadId: ctx.threadId });
        }
      }
    });
  } catch {
    // registerActionTypes/onAction not available on this platform (e.g. Windows)
  }
}

/**
 * Show a notification for new emails.
 * Batches notifications to avoid spam during sync.
 */
let pendingCount = 0;
let pendingFrom = "";
let pendingSubject = "";
let notifyTimer: ReturnType<typeof setTimeout> | null = null;

export function queueNewEmailNotification(
  from: string,
  subject: string,
  threadId?: string,
  accountId?: string,
  fromAddress?: string,
): void {
  if (!notificationsEnabled) return;

  pendingCount++;
  pendingFrom = from;
  pendingSubject = subject;

  // Store context for action handling
  const ctx = { threadId, accountId, fromAddress, subject };
  lastNotificationContext = ctx;
  if (threadId) recentContexts.set(threadId, ctx);

  // Debounce: wait 2s before showing, to batch during sync
  if (notifyTimer) clearTimeout(notifyTimer);
  notifyTimer = setTimeout(() => {
    const count = pendingCount;
    const latestFrom = pendingFrom;
    const latestSubject = pendingSubject;
    pendingCount = 0;
    notifyTimer = null;

    void (async () => {
      if (!(await isNotificationsSettingEnabled())) return;
      try {
        if (count === 1) {
          await dispatchOsNotification({
            title: latestFrom,
            body: latestSubject || translate("notification.noSubject"),
            actionTypeId: "email",
          });
        } else if (count > 1) {
          await dispatchOsNotification({
            title: "Velo",
            body: translate("notification.newEmailsCount", { count }),
            actionTypeId: "email",
          });
        }
      } catch (err) {
        console.warn("[notificationManager] Failed to send email notification:", err);
      }
    })();
  }, 2000);
}

/**
 * Determine if a new email should trigger a notification based on smart notification settings.
 * Pure function — no I/O, all config is passed in from the sync cycle.
 */
export function shouldNotifyForMessage(
  smartEnabled: boolean,
  allowedCategories: Set<string>,
  vipSenders: Set<string>,
  threadCategory: string | null,
  fromAddress?: string,
): boolean {
  if (!smartEnabled) return true; // Smart notifications off → notify everything
  if (fromAddress && vipSenders.has(normalizeEmail(fromAddress))) return true; // VIP always notifies
  const category = threadCategory ?? "Primary"; // uncategorized defaults to Primary
  return allowedCategories.has(category);
}

/**
 * Show a notification for a follow-up reminder that fired.
 */
export function notifyFollowUpDue(
  subject: string,
  threadId?: string,
  accountId?: string,
): void {
  if (!notificationsEnabled) return;
  const ctx = { threadId, accountId, subject };
  lastNotificationContext = ctx;
  if (threadId) recentContexts.set(threadId, ctx);
  void (async () => {
    if (!(await isNotificationsSettingEnabled())) return;
    try {
      await dispatchOsNotification({
        title: translate("notification.followUpTitle"),
        body: subject || translate("notification.noSubject"),
        actionTypeId: "email",
      });
    } catch (err) {
      console.warn("[notificationManager] Failed to send follow-up notification:", err);
    }
  })();
}

/**
 * Show a notification for a snoozed email returning.
 */
export function notifySnoozeReturn(subject: string): void {
  if (!notificationsEnabled) return;
  void (async () => {
    if (!(await isNotificationsSettingEnabled())) return;
    try {
      await dispatchOsNotification({
        title: translate("notification.snoozeReturnTitle"),
        body: subject || translate("notification.noSubject"),
        actionTypeId: "default",
      });
    } catch (err) {
      console.warn("[notificationManager] Failed to send snooze notification:", err);
    }
  })();
}
