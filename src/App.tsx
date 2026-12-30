import { useEffect, useState, useCallback, useRef, lazy, Suspense } from "react";
import { Outlet } from "@tanstack/react-router";
import { Sidebar } from "./components/layout/Sidebar";
import { UndoSendToast } from "./components/composer/UndoSendToast";
import { ActionToastHost } from "./components/ui/ActionToastHost";
import { ShortcutSequenceHint } from "./components/ui/ShortcutSequenceHint";
import { SelectionTranslator } from "./components/ai/SelectionTranslator";
import { GroupedDeleteConfirmHost } from "./components/ui/GroupedDeleteConfirmHost";
import { useUIStore } from "./stores/uiStore";
import { useAccountStore, sortAccountsByOrder } from "./stores/accountStore";
import { useComposerStore } from "./stores/composerStore";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { runMigrations, runStartupMaintenance } from "./services/db/migrations";
import { getAllAccounts } from "./services/db/accounts";
import { getAllSettings, getSetting, setSetting } from "./services/db/settings";
import {
  startBackgroundSync,
  stopBackgroundSync,
  syncAccount,
  triggerSync,
  onSyncStatus,
} from "./services/gmail/syncManager";
import { initializeClients } from "./services/gmail/tokenManager";
import {
  startSnoozeChecker,
  stopSnoozeChecker,
} from "./services/snooze/snoozeManager";
import {
  startScheduledSendChecker,
  stopScheduledSendChecker,
} from "./services/snooze/scheduledSendManager";
import {
  startFollowUpChecker,
  stopFollowUpChecker,
} from "./services/followup/followupManager";
import {
  startBundleChecker,
  stopBundleChecker,
} from "./services/bundles/bundleManager";
import { initNotifications } from "./services/notifications/notificationManager";
import {
  initGlobalShortcut,
  unregisterComposeShortcut,
} from "./services/globalShortcut";
import { initDeepLinkHandler } from "./services/deepLinkHandler";
import { updateBadgeCount } from "./services/badgeManager";
import {
  startQueueProcessor,
  stopQueueProcessor,
  triggerQueueFlush,
} from "./services/queue/queueProcessor";
import {
  startPreCacheManager,
  stopPreCacheManager,
} from "./services/attachments/preCacheManager";
import {
  startUpdateChecker,
  stopUpdateChecker,
} from "./services/updateManager";
import { fetchSendAsAliases } from "./services/gmail/sendAs";
import { getGmailClient } from "./services/gmail/tokenManager";
import { invoke } from "@tauri-apps/api/core";
import { DndProvider } from "./components/dnd/DndProvider";
import { TitleBar } from "./components/layout/TitleBar";
import { useShortcutStore } from "./stores/shortcutStore";
import { getIncompleteTaskCount } from "./services/db/tasks";
import { useTaskStore } from "./stores/taskStore";
import { ContextMenuPortal } from "./components/ui/ContextMenuPortal";
import { MoveToFolderDialog } from "./components/email/MoveToFolderDialog";
import { OfflineBanner } from "./components/ui/OfflineBanner";
import { UpdateToast } from "./components/ui/UpdateToast";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";
import { AppLockScreen } from "./components/security/AppLockScreen";
import { DbLockScreen } from "./components/security/DbLockScreen";
import { getDbStatus } from "./services/security/dbLock";
import {
  getAppLockConfig,
  shouldLockAfterHidden,
  DEFAULT_APP_LOCK_TIMEOUT_MINUTES,
  SETTING_APP_LOCK_ENABLED,
  SETTING_APP_LOCK_PIN_HASH,
  SETTING_APP_LOCK_WINDOWS_HELLO,
  SETTING_APP_LOCK_TIMEOUT_MINUTES,
  type AppLockConfig,
} from "./services/security/appLock";

const AddAccount = lazy(() => import("./components/accounts/AddAccount").then((m) => ({ default: m.AddAccount })));
const Composer = lazy(() => import("./components/composer/Composer").then((m) => ({ default: m.Composer })));
const CommandPalette = lazy(() => import("./components/search/CommandPalette").then((m) => ({ default: m.CommandPalette })));
const ShortcutsHelp = lazy(() => import("./components/search/ShortcutsHelp").then((m) => ({ default: m.ShortcutsHelp })));
const AskInbox = lazy(() => import("./components/search/AskInbox").then((m) => ({ default: m.AskInbox })));
import { formatSyncError } from "./utils/networkErrors";
import { getThemeById, COLOR_THEMES } from "./constants/themes";
import type { ColorThemeId } from "./constants/themes";
import { router } from "./router";
import { getSelectedThreadId } from "./router/navigate";
import { translate } from "@/i18n";

/**
 * Sync bridge: subscribes to router state changes and writes the selected
 * thread ID to the threadStore so that range-select and other multi-select
 * logic can use it as an anchor.
 */
function useRouterSyncBridge() {
  useEffect(() => {
    return router.subscribe("onResolved", () => {
      const threadId = getSelectedThreadId();
      if (useThreadStore.getState().selectedThreadId !== threadId) {
        useThreadStore.getState().selectThread(threadId);
      }
    });
  }, []);
}

import { useThreadStore } from "./stores/threadStore";

export default function App() {
  const theme = useUIStore((s) => s.theme);
  const fontScale = useUIStore((s) => s.fontScale);
  const colorTheme = useUIStore((s) => s.colorTheme);
  const reduceMotion = useUIStore((s) => s.reduceMotion);
  const sidebarCollapsed = useUIStore((s) => s.sidebarCollapsed);
  const isComposerOpen = useComposerStore((s) => s.isOpen);
  const [composerMounted, setComposerMounted] = useState(false);
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [showShortcutsHelp, setShowShortcutsHelp] = useState(false);
  const [showAskInbox, setShowAskInbox] = useState(false);
  const [moveToFolderState, setMoveToFolderState] = useState<{ open: boolean; threadIds: string[] }>({ open: false, threadIds: [] });
  const [isAppLocked, setIsAppLocked] = useState(false);
  const [appLockConfig, setAppLockConfig] = useState<AppLockConfig | null>(null);
  const [dbUnlockRequired, setDbUnlockRequired] = useState(false);
  const [dbUnlockNonce, setDbUnlockNonce] = useState(0);
  const appLockConfigRef = useRef<AppLockConfig | null>(null);
  const hiddenAtRef = useRef<number | null>(null);
  const deepLinkCleanupRef = useRef<(() => void) | undefined>(undefined);

  // Sync bridge: router state → Zustand stores (temporary)
  useRouterSyncBridge();

  // Register global keyboard shortcuts
  useKeyboardShortcuts();

  useEffect(() => {
    if (isComposerOpen) setComposerMounted(true);
  }, [isComposerOpen]);

  // Network status detection & manual offline toggle orchestration
  useEffect(() => {
    const { setOnline } = useUIStore.getState();
    setOnline(navigator.onLine);

    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    let prevOnline = useUIStore.getState().isOnline;
    const unsubOnline = useUIStore.subscribe((state) => {
      if (state.isOnline === prevOnline) return;
      prevOnline = state.isOnline;
      const activeIds = useAccountStore.getState().accounts.filter((a) => a.isActive).map((a) => a.id);
      if (state.isOnline) {
        triggerQueueFlush();
        if (activeIds.length > 0) {
          startBackgroundSync(activeIds);
        }
      } else {
        stopBackgroundSync();
      }
    });

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      unsubOnline();
    };
  }, []);

  // Suppress default browser context menu globally (Tauri app should feel native)
  // Elements with data-native-context-menu or editable inputs/editors opt out so Cut/Copy/Paste works
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.isContentEditable ||
        target?.closest?.(
          '[data-native-context-menu], input, textarea, [contenteditable="true"], [contenteditable=""]',
        )
      ) {
        return;
      }
      e.preventDefault();
    };
    document.addEventListener("contextmenu", handler);
    return () => document.removeEventListener("contextmenu", handler);
  }, []);

  // Listen for command palette / shortcuts help toggle events
  useEffect(() => {
    const togglePalette = () => setShowCommandPalette((p) => !p);
    const toggleHelp = () => setShowShortcutsHelp((p) => !p);
    const toggleAskInbox = () => setShowAskInbox((p) => !p);
    const handleMoveToFolder = (e: Event) => {
      const detail = (e as CustomEvent<{ threadIds: string[] }>).detail;
      setMoveToFolderState({ open: true, threadIds: detail.threadIds });
    };
    window.addEventListener("velo-toggle-command-palette", togglePalette);
    window.addEventListener("velo-toggle-shortcuts-help", toggleHelp);
    window.addEventListener("velo-toggle-ask-inbox", toggleAskInbox);
    window.addEventListener("velo-move-to-folder", handleMoveToFolder);
    return () => {
      window.removeEventListener("velo-toggle-command-palette", togglePalette);
      window.removeEventListener("velo-toggle-shortcuts-help", toggleHelp);
      window.removeEventListener("velo-toggle-ask-inbox", toggleAskInbox);
      window.removeEventListener("velo-move-to-folder", handleMoveToFolder);
    };
  }, []);

  // Listen for tray "Check for Mail" button
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    import("@tauri-apps/api/event").then(({ listen }) => {
      listen("tray-check-mail", () => {
        const accounts = useAccountStore.getState().accounts;
        const activeIds = accounts.filter((a) => a.isActive).map((a) => a.id);
        if (activeIds.length > 0) {
          triggerSync(activeIds);
        }
      }).then((fn) => { unlisten = fn; });
    });
    return () => { unlisten?.(); };
  }, []);

  // Initialize database, load accounts, show window immediately, then start background services
  useEffect(() => {
    let cancelled = false;

    async function init() {
      let activeIds: string[] = [];
      let gmailAccountIds: string[] = [];

      try {
        const dbStatus = await getDbStatus().catch(() => null);
        if (dbStatus?.isEncrypted && !dbStatus.isUnlocked) {
          if (cancelled) return;
          setDbUnlockRequired(true);
          invoke("close_splashscreen").catch(() => { });
          return;
        }

        await runMigrations();

        const [settings, dbAccounts] = await Promise.all([
          getAllSettings(),
          getAllAccounts(),
        ]);

        const ui = useUIStore.getState();

        if (settings["offline_mode"] === "true") {
          ui.setManualOffline(true);
        }

        const savedTheme = settings["theme"];
        if (savedTheme === "light" || savedTheme === "dark" || savedTheme === "system") {
          ui.setTheme(savedTheme);
        }

        if (settings["sidebar_collapsed"] === "true") {
          ui.setSidebarCollapsed(true);
        }

        if (settings["contact_sidebar_visible"] === "false") {
          ui.setContactSidebarVisible(false);
        }

        const savedPanePos = settings["reading_pane_position"];
        if (savedPanePos === "right" || savedPanePos === "bottom" || savedPanePos === "hidden") {
          ui.setReadingPanePosition(savedPanePos);
        }

        const savedReadFilter = settings["read_filter"];
        if (savedReadFilter === "all" || savedReadFilter === "read" || savedReadFilter === "unread") {
          ui.setReadFilter(savedReadFilter);
        }

        const savedListWidth = settings["email_list_width"];
        if (savedListWidth) {
          const w = parseInt(savedListWidth, 10);
          if (w >= 240 && w <= 800) ui.setEmailListWidth(w);
        }

        const savedListHeight = settings["email_list_height"];
        if (savedListHeight) {
          const h = parseInt(savedListHeight, 10);
          if (h >= 20 && h <= 75) ui.setEmailListHeight(h);
        }

        if (settings["auto_collapse_quotes"] === "false") {
          ui.setAutoCollapseQuotes(false);
        }
        if (settings["auto_collapse_signatures"] === "false") {
          ui.setAutoCollapseSignatures(false);
        }

        const savedDensity = settings["email_density"];
        if (savedDensity === "compact" || savedDensity === "default" || savedDensity === "spacious") {
          ui.setEmailDensity(savedDensity);
        }

        const savedReplyMode = settings["default_reply_mode"];
        if (savedReplyMode === "reply" || savedReplyMode === "replyAll") {
          ui.setDefaultReplyMode(savedReplyMode);
        }

        const savedMarkRead = settings["mark_as_read_behavior"];
        if (savedMarkRead === "instant" || savedMarkRead === "2s" || savedMarkRead === "manual") {
          ui.setMarkAsReadBehavior(savedMarkRead);
        }

        if (settings["send_and_archive"] === "true") {
          ui.setSendAndArchive(true);
        }

        const savedFontScale = settings["font_size"];
        if (savedFontScale === "small" || savedFontScale === "default" || savedFontScale === "large" || savedFontScale === "xlarge") {
          ui.setFontScale(savedFontScale);
        }

        const savedColorTheme = settings["color_theme"];
        if (savedColorTheme && COLOR_THEMES.some((t) => t.id === savedColorTheme)) {
          ui.setColorTheme(savedColorTheme as ColorThemeId);
        }

        const savedLanguage = settings["language"];
        if (savedLanguage === "en" || savedLanguage === "vi") {
          ui.setLanguage(savedLanguage);
        }

        const savedViewMode = settings["inbox_view_mode"];
        if (savedViewMode === "unified" || savedViewMode === "split") {
          ui.setInboxViewMode(savedViewMode);
        }

        if (settings["reduce_motion"] === "true") {
          ui.setReduceMotion(true);
        }

        if (settings["task_sidebar_visible"] === "true") {
          ui.setTaskSidebarVisible(true);
        }

        const savedNavConfig = settings["sidebar_nav_config"];
        if (savedNavConfig) {
          try {
            const parsed = JSON.parse(savedNavConfig);
            if (Array.isArray(parsed)) ui.restoreSidebarNavConfig(parsed);
          } catch { /* ignore malformed JSON */ }
        }

        const pinHashRaw = settings[SETTING_APP_LOCK_PIN_HASH] ?? null;
        const hasPin = Boolean(pinHashRaw && pinHashRaw.includes(":"));
        const timeoutRaw = settings[SETTING_APP_LOCK_TIMEOUT_MINUTES];
        const parsedTimeout = timeoutRaw !== undefined ? Number(timeoutRaw) : DEFAULT_APP_LOCK_TIMEOUT_MINUTES;
        const lockCfg: AppLockConfig = {
          enabled: settings[SETTING_APP_LOCK_ENABLED] === "true" && hasPin,
          hasPin,
          windowsHelloEnabled: settings[SETTING_APP_LOCK_WINDOWS_HELLO] === "true",
          timeoutMinutes: Number.isFinite(parsedTimeout) ? parsedTimeout : DEFAULT_APP_LOCK_TIMEOUT_MINUTES,
        };
        appLockConfigRef.current = lockCfg;
        setAppLockConfig(lockCfg);
        if (lockCfg.enabled && lockCfg.hasPin) {
          setIsAppLocked(true);
        }

        const mapped = dbAccounts.map((a) => ({
          id: a.id,
          email: a.email,
          displayName: a.display_name,
          avatarUrl: a.avatar_url,
          isActive: a.is_active === 1,
          provider: a.provider,
        }));
        useAccountStore
          .getState()
          .setAccounts(
            sortAccountsByOrder(mapped, settings["account_tab_order"] ?? null),
            settings["active_account_id"] ?? null,
          );

        activeIds = mapped.filter((a) => a.isActive).map((a) => a.id);
        gmailAccountIds = mapped
          .filter((a) => a.isActive && a.provider !== "caldav" && a.provider !== "imap")
          .map((a) => a.id);
      } catch (err) {
        console.error("Failed to initialize:", err);
      }

      if (cancelled) return;

      // Render main UI and close splashscreen immediately without waiting on network or background workers
      setInitialized(true);
      invoke("close_splashscreen").catch(() => { });

      // Run DB maintenance, network-dependent services, and background workers asynchronously after UI is visible
      void (async () => {
        try {
          void runStartupMaintenance().catch((err) => {
            console.warn("Background startup maintenance failed:", err);
          });

          startSnoozeChecker();
          startScheduledSendChecker();
          startFollowUpChecker();
          startBundleChecker();
          startQueueProcessor();
          startPreCacheManager();
          startUpdateChecker();

          await initializeClients();
          if (cancelled) return;

          if (activeIds.length > 0 && useUIStore.getState().isOnline) {
            startBackgroundSync(activeIds);
          }

          const activeAcct = useAccountStore.getState().activeAccountId;
          await Promise.allSettled([
            useShortcutStore.getState().loadKeyMap(),
            initNotifications(),
            initGlobalShortcut(),
            initDeepLinkHandler().then((fn) => {
              if (!cancelled) deepLinkCleanupRef.current = fn;
              else fn?.();
            }),
            updateBadgeCount(),
            activeAcct
              ? getIncompleteTaskCount(activeAcct).then((count) => {
                if (!cancelled) useTaskStore.getState().setIncompleteCount(count);
              })
              : Promise.resolve(),
            ...gmailAccountIds.map(async (accountId) => {
              try {
                const client = await getGmailClient(accountId);
                await fetchSendAsAliases(client, accountId);
              } catch (err) {
                console.warn(`Failed to fetch send-as aliases for ${accountId}:`, err);
              }
            }),
          ]);
        } catch (err) {
          console.error("Background startup initialization failed:", err);
        }
      })();
    }

    init();

    return () => {
      cancelled = true;
      stopBackgroundSync();
      stopSnoozeChecker();
      stopScheduledSendChecker();
      stopFollowUpChecker();
      stopBundleChecker();
      stopQueueProcessor();
      stopPreCacheManager();
      stopUpdateChecker();
      unregisterComposeShortcut();
      deepLinkCleanupRef.current?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- store setters are stable references
  }, [dbUnlockNonce]);

  // App Lock: listen for config changes, manual lock requests, and minimize/tray inactivity
  useEffect(() => {
    const refreshLockConfig = async () => {
      try {
        const cfg = await getAppLockConfig();
        appLockConfigRef.current = cfg;
        setAppLockConfig(cfg);
        return cfg;
      } catch {
        return null;
      }
    };

    const handleManualLock = async () => {
      const cfg = await refreshLockConfig();
      if (cfg?.enabled && cfg.hasPin) {
        hiddenAtRef.current = null;
        setIsAppLocked(true);
      }
    };

    const evaluateRestoreLock = () => {
      const cfg = appLockConfigRef.current;
      if (!cfg) return;
      if (shouldLockAfterHidden(hiddenAtRef.current, Date.now(), cfg)) {
        setIsAppLocked(true);
      }
      hiddenAtRef.current = null;
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        hiddenAtRef.current ??= Date.now();
      } else {
        evaluateRestoreLock();
      }
    };

    window.addEventListener("velo-app-lock-updated", refreshLockConfig);
    window.addEventListener("velo-lock-app", handleManualLock);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    let unlistenResize: (() => void) | undefined;
    let unlistenFocus: (() => void) | undefined;

    (async () => {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const win = getCurrentWindow();
        unlistenResize = await win.onResized(async () => {
          try {
            const [minimized, visible] = await Promise.all([
              win.isMinimized(),
              win.isVisible(),
            ]);
            if (minimized || !visible) {
              hiddenAtRef.current ??= Date.now();
            } else if (hiddenAtRef.current !== null) {
              evaluateRestoreLock();
            }
          } catch {
            // ignore window inspection failures
          }
        });
        unlistenFocus = await win.onFocusChanged(async ({ payload: focused }) => {
          if (!focused) return;
          try {
            const minimized = await win.isMinimized();
            if (!minimized && hiddenAtRef.current !== null) {
              evaluateRestoreLock();
            }
          } catch {
            // ignore window inspection failures
          }
        });
      } catch {
        // Non-Tauri environment
      }
    })();

    return () => {
      window.removeEventListener("velo-app-lock-updated", refreshLockConfig);
      window.removeEventListener("velo-lock-app", handleManualLock);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      unlistenResize?.();
      unlistenFocus?.();
    };
  }, []);

  // Listen for sync status updates (tracked per account for account tabs)
  const backfillDoneRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const lastLiveRefreshByAccount = new Map<string, number>();
    const clearTimersByAccount = new Map<string, ReturnType<typeof setTimeout>>();

    const clearTimerFor = (accountId: string) => {
      const existing = clearTimersByAccount.get(accountId);
      if (existing) {
        clearTimeout(existing);
        clearTimersByAccount.delete(accountId);
      }
    };

    const scheduleClearFor = (accountId: string, delayMs: number) => {
      clearTimerFor(accountId);
      const timer = setTimeout(() => {
        clearTimersByAccount.delete(accountId);
        useAccountStore.getState().setAccountSyncStatus(accountId, null);
      }, delayMs);
      clearTimersByAccount.set(accountId, timer);
    };

    const unsub = onSyncStatus((accountId, status, progress, error) => {
      const { setAccountSyncStatus } = useAccountStore.getState();

      if (status === "syncing") {
        clearTimerFor(accountId);
        if (progress) {
          const syncedCount = progress.syncedEmails ?? progress.current;
          if (progress.phase === "messages") {
            const text =
              progress.total > 0
                ? `+${syncedCount}/${progress.total}`
                : `+${syncedCount}`;
            const detail =
              progress.total > 0
                ? translate("syncModal.syncedProgressWithTotal", {
                  count: syncedCount,
                  current: progress.current,
                  total: progress.total,
                })
                : translate("syncModal.syncedProgress", { count: syncedCount });
            setAccountSyncStatus(accountId, {
              status: "syncing",
              text,
              detail,
              syncedCount,
              totalCount: progress.total,
            });
            // Stream newly stored messages into the UI periodically during long syncs
            const now = Date.now();
            const prev = lastLiveRefreshByAccount.get(accountId) ?? 0;
            if (now - prev >= 2500) {
              lastLiveRefreshByAccount.set(accountId, now);
              window.dispatchEvent(new Event("velo-sync-done"));
            }
          } else if (progress.phase === "labels") {
            setAccountSyncStatus(accountId, {
              status: "syncing",
              text: "Labels...",
              detail: "Syncing labels...",
            });
          } else if (progress.phase === "threads") {
            const text =
              progress.total > 0
                ? `+${syncedCount}/${progress.total}`
                : `${progress.current}/${progress.total}`;
            setAccountSyncStatus(accountId, {
              status: "syncing",
              text,
              detail: `Threading ${progress.current}/${progress.total}`,
              syncedCount,
              totalCount: progress.total,
            });
          }
        } else {
          setAccountSyncStatus(accountId, {
            status: "syncing",
            text: "+0",
            detail: translate("syncModal.syncing"),
            syncedCount: 0,
          });
        }
      } else if (status === "done") {
        const stopped = error === "STOPPED";
        setAccountSyncStatus(accountId, {
          status: "done",
          text: stopped ? translate("syncModal.stopped") : "Synced",
          detail: stopped ? translate("syncModal.stoppedDetail") : "Sync complete",
        });
        scheduleClearFor(accountId, 2_000);
        window.dispatchEvent(new Event("velo-sync-done"));
        updateBadgeCount();

        // Backfill uncategorized threads after first successful sync
        if (!backfillDoneRef.current.has(accountId)) {
          backfillDoneRef.current.add(accountId);
          import("./services/categorization/backfillService")
            .then(({ backfillUncategorizedThreads }) => backfillUncategorizedThreads(accountId))
            .catch((err) => console.error("Backfill error:", err));
        }
      } else if (status === "error") {
        const detail = error ? `Sync failed: ${formatSyncError(error)}` : "Sync failed";
        setAccountSyncStatus(accountId, {
          status: "error",
          text: "Error",
          detail,
        });
        // Still dispatch sync-done so the UI refreshes with any partially stored data
        window.dispatchEvent(new Event("velo-sync-done"));
        // Auto-clear the error after 30 seconds
        scheduleClearFor(accountId, 30_000);
      }
    });

    return () => {
      unsub();
      for (const timer of clearTimersByAccount.values()) {
        clearTimeout(timer);
      }
      clearTimersByAccount.clear();
    };
  }, []);

  // Sync theme class to <html> element
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") {
      root.classList.add("dark");
    } else if (theme === "light") {
      root.classList.remove("dark");
    } else {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      const apply = () => {
        if (mq.matches) {
          root.classList.add("dark");
        } else {
          root.classList.remove("dark");
        }
      };
      apply();
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
  }, [theme]);

  // Sync font-scale class to <html> element
  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove("font-scale-small", "font-scale-default", "font-scale-large", "font-scale-xlarge");
    root.classList.add(`font-scale-${fontScale}`);
  }, [fontScale]);

  // Sync reduce-motion class to <html> element
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("reduce-motion", reduceMotion);
  }, [reduceMotion]);

  // Apply color theme CSS custom properties to <html>
  useEffect(() => {
    const root = document.documentElement;
    const props = ["--color-accent", "--color-accent-hover", "--color-accent-light", "--color-bg-selected", "--color-sidebar-active"];

    const apply = () => {
      if (colorTheme === "indigo") {
        // Default theme — remove inline overrides, let CSS handle it
        for (const p of props) root.style.removeProperty(p);
        return;
      }
      const themeData = getThemeById(colorTheme);
      const isDark =
        theme === "dark" ||
        (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
      const colors = isDark ? themeData.dark : themeData.light;
      root.style.setProperty("--color-accent", colors.accent);
      root.style.setProperty("--color-accent-hover", colors.accentHover);
      root.style.setProperty("--color-accent-light", colors.accentLight);
      root.style.setProperty("--color-bg-selected", colors.bgSelected);
      root.style.setProperty("--color-sidebar-active", colors.sidebarActive);
    };

    apply();

    if (theme === "system") {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
  }, [colorTheme, theme]);

  const handleAddAccountSuccess = useCallback(async () => {
    setShowAddAccount(false);
    const selectedAccountId = useAccountStore.getState().activeAccountId;
    const dbAccounts = await getAllAccounts();
    const mapped = dbAccounts.map((a) => ({
      id: a.id,
      email: a.email,
      displayName: a.display_name,
      avatarUrl: a.avatar_url,
      isActive: a.is_active === 1,
      provider: a.provider,
    }));
    const savedTabOrder = await getSetting("account_tab_order");
    const sorted = sortAccountsByOrder(mapped, savedTabOrder);
    useAccountStore.getState().setAccounts(sorted, selectedAccountId);

    // Re-initialize clients for the new account
    await initializeClients();

    const newest = mapped.find((a) => a.id === selectedAccountId) ?? mapped[mapped.length - 1];
    if (newest) {
      // Newly added accounts default to full all-time sync (newest → oldest)
      await setSetting(`sync_period_days_${newest.id}`, "0");

      // Sync the new account immediately with priority so it runs ahead of
      // any queued background delta syncs.
      if (useUIStore.getState().isOnline) {
        syncAccount(newest.id, true);
      }

      // Fetch send-as aliases for Gmail API accounts (skip IMAP and CalDAV)
      if (newest.provider !== "caldav" && newest.provider !== "imap") {
        getGmailClient(newest.id)
          .then((client) => fetchSendAsAliases(client, newest.id))
          .catch((err) => console.warn(`Failed to fetch send-as aliases for new account:`, err));
      }
    }

    // Restart background sync for all accounts, but skip the immediate run
    // since we already triggered the new account's sync above.
    const activeIds = mapped.filter((a) => a.isActive).map((a) => a.id);
    if (useUIStore.getState().isOnline) {
      startBackgroundSync(activeIds, true);
    }
  }, []);

  if (!initialized) {
    if (dbUnlockRequired) {
      return (
        <DbLockScreen
          onUnlocked={() => {
            setDbUnlockRequired(false);
            setDbUnlockNonce((n) => n + 1);
          }}
        />
      );
    }

    return (
      <div className="flex h-screen items-center justify-center bg-bg-primary">
        <div className="flex flex-col items-center gap-4">
          <div className="relative w-10 h-10">
            <div className="absolute inset-0 rounded-full border-2 border-accent/20" />
            <div className="absolute inset-0 rounded-full border-2 border-transparent border-t-accent animate-spin" />
          </div>
          <span className="text-xs text-text-tertiary animate-pulse">{translate("app.loadingInbox")}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen overflow-hidden text-text-primary">
      <OfflineBanner />
      {/* Animated gradient blobs for glassmorphism effect */}
      <div className="animated-bg" aria-hidden="true">
        <div className="blob" />
        <div className="blob" />
        <div className="blob" />
        <div className="blob" />
        <div className="blob" />
      </div>
      <TitleBar
        onAddAccount={() => setShowAddAccount(true)}
        onDismissAccountSync={(accountId) =>
          useAccountStore.getState().setAccountSyncStatus(accountId, null)
        }
      />
      <div className="flex flex-1 min-w-0 overflow-hidden">
        <DndProvider>
          <ErrorBoundary name="Sidebar">
            <Sidebar collapsed={sidebarCollapsed} />
          </ErrorBoundary>
          <Outlet />
        </DndProvider>
      </div>

      {showAddAccount && (
        <Suspense fallback={<LazyModalFallback />}>
          <AddAccount
            onClose={() => setShowAddAccount(false)}
            onSuccess={handleAddAccountSuccess}
          />
        </Suspense>
      )}

      {composerMounted && (
        <ErrorBoundary name="Composer">
          <Suspense fallback={<LazyModalFallback />}>
            <Composer />
          </Suspense>
        </ErrorBoundary>
      )}
      <UndoSendToast />
      <ActionToastHost />
      <ShortcutSequenceHint />
      <UpdateToast />
      {showCommandPalette && (
        <ErrorBoundary name="CommandPalette">
          <Suspense fallback={<LazyModalFallback />}>
            <CommandPalette
              isOpen={showCommandPalette}
              onClose={() => setShowCommandPalette(false)}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      {showShortcutsHelp && (
        <Suspense fallback={<LazyModalFallback />}>
          <ShortcutsHelp
            isOpen={showShortcutsHelp}
            onClose={() => setShowShortcutsHelp(false)}
          />
        </Suspense>
      )}
      {showAskInbox && (
        <ErrorBoundary name="AskInbox">
          <Suspense fallback={<LazyModalFallback />}>
            <AskInbox
              isOpen={showAskInbox}
              onClose={() => setShowAskInbox(false)}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      <ContextMenuPortal />
      <GroupedDeleteConfirmHost />
      <ErrorBoundary name="SelectionTranslator">
        <SelectionTranslator />
      </ErrorBoundary>
      <MoveToFolderDialog
        isOpen={moveToFolderState.open}
        threadIds={moveToFolderState.threadIds}
        onClose={() => setMoveToFolderState({ open: false, threadIds: [] })}
      />
      {isAppLocked && appLockConfig && (
        <AppLockScreen
          windowsHelloEnabled={appLockConfig.windowsHelloEnabled}
          onUnlock={() => {
            hiddenAtRef.current = null;
            setIsAppLocked(false);
          }}
        />
      )}
    </div>
  );
}

function LazyModalFallback() {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 backdrop-blur-[1px] pointer-events-none"
      aria-busy="true"
    >
      <div className="w-7 h-7 rounded-full border-2 border-accent/25 border-t-accent animate-spin" />
    </div>
  );
}
