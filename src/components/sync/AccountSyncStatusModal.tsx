import { AlertCircle, Check, Loader2, Square } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { SyncAuditPanel } from "@/components/settings/SyncAuditSection";
import { useAccountStore, type Account } from "@/stores/accountStore";
import type { SyncAuditDateFilter } from "@/services/sync/syncAudit";
import { resolveSyncPeriodRange } from "@/services/sync/syncPeriod";
import { useTranslation } from "@/i18n";

interface AccountSyncStatusModalProps {
  account: Account | null;
  onClose: () => void;
  dateFilter?: SyncAuditDateFilter;
  refreshKey?: number;
}

export function AccountSyncStatusModal({
  account,
  onClose,
  dateFilter,
  refreshKey = 0,
}: AccountSyncStatusModalProps) {
  const { t } = useTranslation();
  const syncStatus = useAccountStore((s) =>
    account ? s.syncStatusByAccount[account.id] : undefined,
  );
  const periodRange = resolveSyncPeriodRange(
    dateFilter?.year ?? null,
    dateFilter?.month ?? null,
  );

  const title = account
    ? periodRange
      ? t("syncModal.titleForPeriod", { period: periodRange.label, email: account.email })
      : t("syncModal.titleForAccount", { email: account.email })
    : t("syncModal.titleOnly");

  return (
    <Modal
      isOpen={Boolean(account)}
      onClose={onClose}
      title={title}
      width="w-[640px] max-w-[92vw]"
    >
      {account && (
        <div className="p-4 space-y-3">
          {syncStatus && (
            <div
              className={`flex items-center justify-between gap-2 text-xs px-3 py-2 rounded-md border ${
                syncStatus.status === "error"
                  ? "bg-danger/10 border-danger/20 text-danger"
                  : syncStatus.status === "done"
                    ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-600 dark:text-emerald-400"
                    : "bg-accent/10 border-accent/20 text-accent"
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {syncStatus.status === "error" ? (
                  <AlertCircle size={14} className="shrink-0" />
                ) : syncStatus.status === "done" ? (
                  <Check size={14} className="shrink-0" />
                ) : (
                  <Loader2 size={14} className="shrink-0 animate-spin" />
                )}
                <span className="truncate tabular-nums">
                  {syncStatus.detail ?? syncStatus.text}
                </span>
              </div>
              {syncStatus.status === "syncing" && (
                <button
                  type="button"
                  onClick={() => {
                    void import("@/services/gmail/syncManager").then(({ cancelAccountSync }) =>
                      cancelAccountSync?.(account.id),
                    );
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-danger/15 text-danger hover:bg-danger/25 text-[11px] font-medium shrink-0 cursor-pointer transition-colors"
                >
                  <Square size={10} className="fill-current" />
                  {t("syncModal.stopSync")}
                </button>
              )}
            </div>
          )}
          <SyncAuditPanel
            accountId={account.id}
            autoCheck
            dateFilter={dateFilter}
            refreshKey={refreshKey}
            headerLeft={
              <span className="text-xs font-medium text-text-primary">
                {account.displayName
                  ? `${account.displayName} (${account.email})`
                  : account.email}
              </span>
            }
          />
        </div>
      )}
    </Modal>
  );
}
