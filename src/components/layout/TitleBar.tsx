import { useState, useEffect, useCallback, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Minus,
  Square,
  X,
  Copy,
  Loader2,
  Check,
  AlertCircle,
  Plus,
  UserPlus,
  Calendar,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { useAccountStore, type Account, type AccountSyncState } from "@/stores/accountStore";
import { getActiveLabel, getSelectedThreadId, navigateBack, navigateToLabel } from "@/router/navigate";
import { AccountSyncStatusModal } from "@/components/sync/AccountSyncStatusModal";
import { useTranslation } from "@/i18n";

const isMac = navigator.userAgent.includes("Macintosh");

const SYSTEM_MAIL_VIEWS = new Set([
  "inbox",
  "starred",
  "snoozed",
  "sent",
  "drafts",
  "trash",
  "spam",
  "all",
]);

interface TitleBarProps {
  onAddAccount?: () => void;
  onDismissAccountSync?: (accountId: string) => void;
}

function AccountTabAvatar({ account, isActive }: { account: Account; isActive?: boolean }) {
  const [imgError, setImgError] = useState(false);
  const initial = (account.displayName?.[0] ?? account.email[0] ?? "?").toUpperCase();
  const showImg = account.avatarUrl && !imgError;

  return (
    <div
      className={`w-4 h-4 rounded-full flex items-center justify-center shrink-0 text-[10px] font-semibold overflow-hidden transition-colors ${isActive
          ? "bg-accent text-white ring-1 ring-accent/40"
          : "bg-sidebar-text/15 text-sidebar-text/70"
        }`}
    >
      {showImg ? (
        <img
          key={account.avatarUrl}
          src={account.avatarUrl!}
          alt=""
          className="w-full h-full object-cover"
          onError={() => setImgError(true)}
        />
      ) : (
        initial
      )}
    </div>
  );
}

function AccountTabSyncBadge({
  sync,
  onInspect,
  onStop,
  onDismiss,
}: {
  sync: AccountSyncState;
  onInspect: () => void;
  onStop?: () => void;
  onDismiss?: () => void;
}) {
  const { t } = useTranslation();
  const isError = sync.status === "error";
  const isDone = sync.status === "done";
  const isSyncing = sync.status === "syncing";
  const pillColor = isError
    ? "bg-danger/15 text-danger"
    : isDone
      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
      : "bg-accent/15 text-accent";

  return (
    <span className={`inline-flex items-center rounded-full text-[10px] leading-none shrink-0 font-medium ${pillColor}`}>
      <button
        type="button"
        onClick={onInspect}
        title={t("titlebar.syncStatusTooltip", { detail: sync.detail ?? sync.text })}
        aria-label={t("titlebar.viewSyncStatus")}
        className="inline-flex items-center gap-1 px-1.5 py-0.5 cursor-pointer hover:brightness-95 transition"
      >
        {isError ? (
          <AlertCircle size={10} className="shrink-0" />
        ) : isDone ? (
          <Check size={10} className="shrink-0" />
        ) : (
          <Loader2 size={10} className="shrink-0 animate-spin" />
        )}
        {!isDone && (
          <span className="tabular-nums">
            {isSyncing && sync.text === "+0" ? t("titlebar.syncingShort") : sync.text}
          </span>
        )}
      </button>
      {isSyncing && onStop && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onStop();
          }}
          className="pr-1.5 py-0.5 hover:text-danger transition-colors cursor-pointer"
          title={t("syncModal.stopSync")}
          aria-label={t("syncModal.stopSync")}
        >
          <Square size={8} className="fill-current" />
        </button>
      )}
      {isError && onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          className="pr-1.5 py-0.5 hover:opacity-75 cursor-pointer"
          title={t("common.dismiss")}
          aria-label={t("titlebar.dismissSyncError")}
        >
          <X size={10} />
        </button>
      )}
    </span>
  );
}

export function TitleBar({ onAddAccount, onDismissAccountSync }: TitleBarProps) {
  const { t } = useTranslation();
  const [maximized, setMaximized] = useState(false);
  const [inspectSyncAccountId, setInspectSyncAccountId] = useState<string | null>(null);
  const [draggedAccountId, setDraggedAccountId] = useState<string | null>(null);
  const [dragOverAccountId, setDragOverAccountId] = useState<string | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const accounts = useAccountStore((s) => s.accounts);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const setActiveAccount = useAccountStore((s) => s.setActiveAccount);
  const reorderAccounts = useAccountStore((s) => s.reorderAccounts);
  const syncStatusByAccount = useAccountStore((s) => s.syncStatusByAccount);
  const inspectAccount = inspectSyncAccountId
    ? accounts.find((a) => a.id === inspectSyncAccountId) ?? null
    : null;

  useEffect(() => {
    let mounted = true;
    try {
      const appWindow = getCurrentWindow();
      appWindow.isMaximized().then((v) => {
        if (mounted) setMaximized(v);
      }).catch(() => { });

      let unlisten: (() => void) | undefined;
      appWindow.onResized(() => {
        appWindow.isMaximized().then((v) => {
          if (mounted) setMaximized(v);
        }).catch(() => { });
      }).then((fn) => {
        if (mounted) unlisten = fn;
        else fn();
      }).catch(() => { });

      return () => {
        mounted = false;
        unlisten?.();
      };
    } catch {
      return undefined;
    }
  }, []);

  const handleSelectAccount = useCallback(
    (accountId: string) => {
      if (accountId === activeAccountId) return;
      setActiveAccount(accountId);

      // Leave thread view or account-specific custom folder/smart folder when switching accounts
      const currentLabel = getActiveLabel();
      if (!SYSTEM_MAIL_VIEWS.has(currentLabel)) {
        navigateToLabel("inbox");
      } else if (getSelectedThreadId()) {
        navigateBack();
      }
    },
    [activeAccountId, setActiveAccount],
  );

  const handleTabDragStart = useCallback(
    (e: React.DragEvent, accountId: string) => {
      setDraggedAccountId(accountId);
      setDragOverAccountId(null);
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", accountId);
      }
    },
    [],
  );

  const handleTabDragOver = useCallback(
    (e: React.DragEvent, targetAccountId: string) => {
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = "move";
      }
      if (draggedAccountId && draggedAccountId !== targetAccountId) {
        setDragOverAccountId(targetAccountId);
      }
    },
    [draggedAccountId],
  );

  const handleTabDrop = useCallback(
    (e: React.DragEvent, targetAccountId: string) => {
      e.preventDefault();
      const sourceId = draggedAccountId ?? e.dataTransfer?.getData("text/plain") ?? "";
      setDraggedAccountId(null);
      setDragOverAccountId(null);
      if (!sourceId || sourceId === targetAccountId) return;

      const currentOrder = accounts.map((a) => a.id);
      const fromIdx = currentOrder.indexOf(sourceId);
      const toIdx = currentOrder.indexOf(targetAccountId);
      if (fromIdx === -1 || toIdx === -1) return;

      const nextOrder = [...currentOrder];
      const [moved] = nextOrder.splice(fromIdx, 1);
      nextOrder.splice(toIdx, 0, moved!);
      reorderAccounts(nextOrder);
    },
    [accounts, draggedAccountId, reorderAccounts],
  );

  const handleTabDragEnd = useCallback(() => {
    setDraggedAccountId(null);
    setDragOverAccountId(null);
  }, []);

  const handleMinimize = () => getCurrentWindow().minimize();
  const handleMaximize = () => getCurrentWindow().toggleMaximize();
  const handleClose = () => getCurrentWindow().close();

  const updateScrollState = useCallback(() => {
    const el = tabListRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 2);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
  }, []);

  useEffect(() => {
    updateScrollState();
    window.addEventListener("resize", updateScrollState);
    return () => window.removeEventListener("resize", updateScrollState);
  }, [accounts.length, updateScrollState]);

  const scrollTabs = (dir: -1 | 1) => {
    const el = tabListRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * 160, behavior: "smooth" });
  };

  return (
    <div
      className="flex items-center justify-between h-10 bg-sidebar-bg border-b border-border-primary select-none shrink-0"
    >
      {/* Left: App title + Account Tabs */}
      <div className={`flex items-center h-full min-w-0 flex-1 ${isMac ? "pl-20" : "pl-3"}`}>
        <span
          data-tauri-drag-region
          className="text-xs font-semibold text-sidebar-text tracking-wide shrink-0 mr-3"
        >
          Velo
        </span>

        {canScrollLeft && (
          <button
            type="button"
            onClick={() => scrollTabs(-1)}
            title={t("titlebar.scrollLeft")}
            aria-label={t("titlebar.scrollLeft")}
            className="p-1 mr-0.5 rounded text-sidebar-text/70 hover:text-sidebar-text hover:bg-sidebar-hover shrink-0"
          >
            <ChevronLeft size={13} />
          </button>
        )}

        {/* Account tabs container (no drag-region so clicks switch tabs reliably) */}
        <div
          ref={tabListRef}
          role="tablist"
          aria-label={t("titlebar.accountsAria")}
          onScroll={updateScrollState}
          onWheel={(e) => {
            if (tabListRef.current && Math.abs(e.deltaY) > 0) {
              tabListRef.current.scrollLeft += e.deltaY;
            }
          }}
          className="flex items-end gap-1 h-full min-w-0 overflow-x-auto hide-scrollbar pt-1.5"
        >
          {accounts.length === 0 ? (
            onAddAccount && (
              <button
                type="button"
                onClick={onAddAccount}
                className="self-center flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium text-accent bg-accent/10 hover:bg-accent/15 transition-colors shrink-0"
              >
                <UserPlus size={13} />
                <span>{t("titlebar.addAccount")}</span>
              </button>
            )
          ) : (
            <>
              {accounts.map((account) => {
                const isActive = account.id === activeAccountId;
                const isDragging = draggedAccountId === account.id;
                const isDragOver = dragOverAccountId === account.id && draggedAccountId !== account.id;
                const sync = syncStatusByAccount[account.id];
                const label = account.displayName || account.email;
                const tooltipParts = [account.displayName, account.email, sync?.detail].filter(Boolean);

                return (
                  <div
                    key={account.id}
                    draggable={accounts.length > 1}
                    onDragStart={(e) => handleTabDragStart(e, account.id)}
                    onDragOver={(e) => handleTabDragOver(e, account.id)}
                    onDragLeave={() => {
                      if (dragOverAccountId === account.id) setDragOverAccountId(null);
                    }}
                    onDrop={(e) => handleTabDrop(e, account.id)}
                    onDragEnd={handleTabDragEnd}
                    data-active-tab={isActive ? "true" : "false"}
                    className={`group relative flex items-center gap-1 h-[31px] pl-2.5 pr-1.5 rounded-t-md text-xs transition-all shrink-0 max-w-[280px] ${isActive
                        ? "bg-accent/15 text-accent font-semibold border-t-2 border-t-accent border-x border-x-accent/35 border-b border-b-transparent -mb-px z-10 shadow-xs"
                        : "border border-transparent text-sidebar-text/60 opacity-75 hover:opacity-100 hover:text-sidebar-text hover:bg-sidebar-hover/60"
                      } ${isDragging ? "opacity-40" : ""} ${isDragOver ? "ring-1 ring-accent bg-accent/10" : ""
                      }`}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => handleSelectAccount(account.id)}
                      title={tooltipParts.join(" — ")}
                      className="flex items-center gap-1.5 min-w-0 h-full text-left cursor-pointer"
                    >
                      <AccountTabAvatar account={account} isActive={isActive} />
                      {account.provider === "caldav" && (
                        <Calendar size={11} className="shrink-0 text-text-tertiary" />
                      )}
                      <span className="truncate max-w-[140px]">{label}</span>
                    </button>
                    {sync ? (
                      <AccountTabSyncBadge
                        sync={sync}
                        onInspect={() => setInspectSyncAccountId(account.id)}
                        onStop={() => {
                          void import("@/services/gmail/syncManager").then(({ cancelAccountSync }) =>
                            cancelAccountSync?.(account.id),
                          );
                        }}
                        onDismiss={
                          onDismissAccountSync
                            ? () => onDismissAccountSync(account.id)
                            : undefined
                        }
                      />
                    ) : (
                      isActive &&
                      account.provider !== "caldav" && (
                        <button
                          type="button"
                          onClick={() => setInspectSyncAccountId(account.id)}
                          title={t("titlebar.checkSyncTooltip")}
                          aria-label={t("titlebar.viewSyncStatus")}
                          className="p-0.5 rounded text-text-tertiary hover:text-text-primary hover:bg-bg-hover transition-colors shrink-0 cursor-pointer"
                        >
                          <RefreshCw size={11} />
                        </button>
                      )
                    )}
                  </div>
                );
              })}

              {onAddAccount && (
                <button
                  type="button"
                  onClick={onAddAccount}
                  title={t("titlebar.addAccountLower")}
                  aria-label={t("titlebar.addAccountLower")}
                  className="self-center flex items-center justify-center w-6 h-6 rounded-md text-sidebar-text/60 hover:text-sidebar-text hover:bg-sidebar-hover transition-colors shrink-0 ml-0.5"
                >
                  <Plus size={14} />
                </button>
              )}
            </>
          )}
        </div>

        {canScrollRight && (
          <button
            type="button"
            onClick={() => scrollTabs(1)}
            title={t("titlebar.scrollRight")}
            aria-label={t("titlebar.scrollRight")}
            className="p-1 ml-0.5 rounded text-sidebar-text/70 hover:text-sidebar-text hover:bg-sidebar-hover shrink-0"
          >
            <ChevronRight size={13} />
          </button>
        )}

        {/* Flexible drag region to move window */}
        <div data-tauri-drag-region className="flex-1 h-full min-w-[24px]" />
      </div>

      {/* Window controls — right side (hidden on macOS, uses native traffic lights) */}
      {!isMac && (
        <div className="flex items-center h-full shrink-0">
          <button
            onClick={handleMinimize}
            className="h-full px-3.5 flex items-center justify-center text-sidebar-text/70 hover:bg-sidebar-hover transition-colors"
            title={t("titlebar.minimize")}
          >
            <Minus size={14} />
          </button>
          <button
            onClick={handleMaximize}
            className="h-full px-3.5 flex items-center justify-center text-sidebar-text/70 hover:bg-sidebar-hover transition-colors"
            title={maximized ? t("titlebar.restore") : t("titlebar.maximize")}
          >
            {maximized ? <Copy size={12} /> : <Square size={12} />}
          </button>
          <button
            onClick={handleClose}
            className="h-full px-3.5 flex items-center justify-center text-sidebar-text/70 hover:bg-danger hover:text-white transition-colors"
            title={t("titlebar.close")}
          >
            <X size={14} />
          </button>
        </div>
      )}

      <AccountSyncStatusModal
        account={inspectAccount}
        onClose={() => setInspectSyncAccountId(null)}
      />
    </div>
  );
}
