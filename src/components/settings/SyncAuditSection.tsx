import { useState, useCallback, useEffect, useRef, type ReactNode } from "react";
import { RefreshCw, CheckCircle2, AlertTriangle, Loader2, CopyMinus } from "lucide-react";
import {
  scanDuplicateEmails,
  removeDuplicateEmails,
  type DuplicateEmailScanResult,
} from "@/services/db/deduplicateEmails";
import { useAccountStore } from "@/stores/accountStore";
import {
  auditAccountSync,
  type AccountSyncAuditResult,
  type SyncAuditDateFilter,
} from "@/services/sync/syncAudit";
import {
  syncMissingForFolder,
  syncAccountPeriod,
} from "@/services/gmail/syncManager";
import { resolveSyncPeriodRange } from "@/services/sync/syncPeriod";
import { translate, useTranslation } from "@/i18n";

function formatSyncTimestamp(unixSec: number | null, dateLocale: string): string {
  if (!unixSec) return translate("syncAudit.never");
  return new Date(unixSec * 1000).toLocaleString(dateLocale);
}

export interface SyncAuditPanelProps {
  accountId: string;
  autoCheck?: boolean;
  dateFilter?: SyncAuditDateFilter;
  refreshKey?: number;
  headerLeft?: ReactNode;
  className?: string;
}

export function SyncAuditPanel({
  accountId,
  autoCheck = false,
  dateFilter,
  refreshKey = 0,
  headerLeft,
  className = "bg-bg-secondary rounded-lg p-4 space-y-3 border border-border-secondary",
}: SyncAuditPanelProps) {
  const { t, dateLocale } = useTranslation();
  const [audit, setAudit] = useState<AccountSyncAuditResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [syncingKey, setSyncingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dedupeScanning, setDedupeScanning] = useState(false);
  const [dedupeRemoving, setDedupeRemoving] = useState(false);
  const [dedupeScan, setDedupeScan] = useState<DuplicateEmailScanResult | null>(null);
  const [dedupeMessage, setDedupeMessage] = useState<string | null>(null);

  const filterYear = dateFilter?.year ?? null;
  const filterMonth = dateFilter?.month ?? null;
  const periodRange = resolveSyncPeriodRange(filterYear, filterMonth);

  const runAudit = useCallback(async (acctId: string, df?: SyncAuditDateFilter) => {
    if (!acctId) return;
    setChecking(true);
    setError(null);
    try {
      const result = df ? await auditAccountSync(acctId, df) : await auditAccountSync(acctId);
      setAudit(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err ?? translate("syncAudit.checkErrorFallback")));
    } finally {
      setChecking(false);
    }
  }, []);

  const prevContextRef = useRef<string>("");
  useEffect(() => {
    const ctxKey = `${accountId}:${filterYear ?? ""}:${filterMonth ?? ""}`;
    if (prevContextRef.current !== ctxKey) {
      prevContextRef.current = ctxKey;
      setAudit(null);
      setError(null);
      setDedupeScan(null);
      setDedupeMessage(null);
    }
    if ((autoCheck || refreshKey > 0) && accountId) {
      runAudit(
        accountId,
        filterYear !== null || filterMonth !== null
          ? { year: filterYear, month: filterMonth }
          : undefined,
      );
    }
  }, [accountId, autoCheck, filterYear, filterMonth, refreshKey, runAudit]);

  const activeDateFilter =
    filterYear !== null || filterMonth !== null
      ? { year: filterYear, month: filterMonth }
      : undefined;

  const handleScanDuplicates = useCallback(async () => {
    if (!accountId || dedupeScanning || dedupeRemoving) return;
    setDedupeScanning(true);
    setDedupeMessage(null);
    setError(null);
    try {
      const scan = await scanDuplicateEmails(accountId);
      setDedupeScan(scan);
      if (scan.duplicateCount === 0) {
        setDedupeMessage(t("emailList.dedupeNone"));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDedupeScanning(false);
    }
  }, [accountId, dedupeScanning, dedupeRemoving, t]);

  const handleRemoveDuplicates = useCallback(async () => {
    if (!accountId || dedupeRemoving) return;
    setDedupeRemoving(true);
    setError(null);
    try {
      const res = await removeDuplicateEmails(accountId);
      setDedupeScan(null);
      setDedupeMessage(t("emailList.dedupeSuccess", { count: res.removedMessages }));
      if (audit && audit.accountId === accountId) {
        await runAudit(accountId, activeDateFilter);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDedupeRemoving(false);
    }
  }, [accountId, dedupeRemoving, audit, activeDateFilter, runAudit, t]);

  const handleSyncMissingFolder = useCallback(
    async (folderKey: string) => {
      if (!accountId || syncingKey) return;
      setSyncingKey(folderKey);
      setError(null);
      try {
        if (periodRange) {
          await syncAccountPeriod(accountId, periodRange);
        } else {
          await syncMissingForFolder(accountId, folderKey);
        }
        await runAudit(accountId, activeDateFilter);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err ?? translate("syncAudit.syncMissingErrorFallback")));
      } finally {
        setSyncingKey(null);
      }
    },
    [accountId, syncingKey, periodRange, activeDateFilter, runAudit],
  );

  const handleSyncAllMissing = useCallback(async () => {
    if (!audit || !accountId || syncingKey) return;
    const missingFolders = audit.folders.filter((f) => f.missingMessages > 0);
    if (missingFolders.length === 0) return;

    setSyncingKey("__all__");
    setError(null);
    try {
      if (periodRange) {
        await syncAccountPeriod(accountId, periodRange);
      } else if (audit.provider === "gmail_api") {
        await syncMissingForFolder(accountId, "ALL");
      } else {
        for (const f of missingFolders) {
          await syncMissingForFolder(accountId, f.key);
        }
      }
      await runAudit(accountId, activeDateFilter);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err ?? translate("syncAudit.syncMissingErrorFallback")));
    } finally {
      setSyncingKey(null);
    }
  }, [audit, accountId, syncingKey, periodRange, activeDateFilter, runAudit]);

  return (
    <div className={className}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {headerLeft}
          {periodRange && (
            <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-accent/10 text-accent shrink-0">
              {t("syncModal.filterBadge", { period: periodRange.label })}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {audit && audit.accountId === accountId && audit.totalMissingMessages > 0 && (
            <button
              type="button"
              onClick={handleSyncAllMissing}
              disabled={checking || syncingKey !== null}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-accent text-white rounded-md hover:bg-accent-hover transition-colors disabled:opacity-50"
            >
              {syncingKey === "__all__" && <Loader2 size={12} className="animate-spin" />}
              {t("syncAudit.syncMissingCount", { count: audit.totalMissingMessages })}
            </button>
          )}
          <button
            type="button"
            onClick={handleScanDuplicates}
            disabled={dedupeScanning || dedupeRemoving || !accountId}
            title={t("emailList.dedupeTooltip")}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-bg-tertiary text-text-primary border border-border-primary rounded-md hover:bg-bg-hover transition-colors disabled:opacity-50"
          >
            {dedupeScanning ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <CopyMinus size={12} />
            )}
            {t("emailList.dedupeButton")}
          </button>
          <button
            type="button"
            onClick={() => runAudit(accountId, activeDateFilter)}
            disabled={checking || !accountId}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-bg-tertiary text-text-primary border border-border-primary rounded-md hover:bg-bg-hover transition-colors disabled:opacity-50"
          >
            <RefreshCw size={12} className={checking ? "animate-spin" : ""} />
            {checking ? t("syncModal.checking") : t("syncModal.checkNow")}
          </button>
        </div>
      </div>

      <p className="text-xs text-text-tertiary">
        {periodRange
          ? t("syncAudit.periodDesc", { period: periodRange.label })
          : t("syncAudit.allDesc")}
      </p>

      {error && (
        <div className="text-xs text-danger bg-danger/10 border border-danger/20 rounded-md px-3 py-2">
          {error}
        </div>
      )}

      {dedupeScan && dedupeScan.duplicateCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-300 rounded-md px-3 py-2">
          <span>
            {t("emailList.dedupeConfirmMessage", {
              count: dedupeScan.duplicateCount,
              groups: dedupeScan.duplicateGroups,
            })}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setDedupeScan(null)}
              disabled={dedupeRemoving}
              className="px-2 py-1 text-xs rounded border border-border-primary bg-bg-primary text-text-secondary hover:text-text-primary"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              onClick={handleRemoveDuplicates}
              disabled={dedupeRemoving}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded bg-danger text-white hover:bg-danger/90 disabled:opacity-50"
            >
              {dedupeRemoving && <Loader2 size={11} className="animate-spin" />}
              {t("emailList.dedupeConfirmAction", { count: dedupeScan.duplicateCount })}
            </button>
          </div>
        </div>
      )}

      {dedupeMessage && (
        <div className="flex items-center gap-2 text-xs bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 rounded-md px-3 py-2">
          <CheckCircle2 size={13} className="shrink-0" />
          <span>{dedupeMessage}</span>
        </div>
      )}

      {checking && (!audit || audit.accountId !== accountId) && (
        <div className="flex items-center gap-2 text-xs text-text-secondary bg-bg-tertiary/60 border border-border-secondary rounded-md px-3 py-2.5">
          <Loader2 size={13} className="animate-spin text-accent shrink-0" />
          <span>{t("syncAudit.checkingProgress")}</span>
        </div>
      )}

      {audit && audit.accountId === accountId && (
        <div className="space-y-3">
          <div
            className={`flex items-center gap-2 text-xs px-3 py-2 rounded-md border ${
              audit.totalMissingMessages === 0
                ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-600 dark:text-emerald-400"
                : "bg-amber-500/10 border-amber-500/20 text-amber-600 dark:text-amber-400"
            }`}
          >
            {audit.totalMissingMessages === 0 ? (
              <>
                <CheckCircle2 size={14} className="shrink-0" />
                <span>
                  {t("syncAudit.allSynced", { local: audit.totalLocalMessages, server: audit.totalServerMessages })}
                </span>
              </>
            ) : (
              <>
                <AlertTriangle size={14} className="shrink-0" />
                <span>
                  {t("syncAudit.missingSummary", {
                    missing: audit.totalMissingMessages,
                    local: audit.totalLocalMessages,
                    server: audit.totalServerMessages,
                  })}
                </span>
              </>
            )}
          </div>

          <div className="overflow-x-auto max-h-[50vh] overflow-y-auto border border-border-primary rounded-md">
            <table className="w-full text-xs">
              <thead className="bg-bg-tertiary/70 text-text-tertiary border-b border-border-primary sticky top-0">
                <tr>
                  <th className="text-left font-medium px-3 py-1.5">{t("syncAudit.colFolder")}</th>
                  <th className="text-right font-medium px-3 py-1.5">{t("syncAudit.colServer")}</th>
                  <th className="text-right font-medium px-3 py-1.5">{t("syncAudit.colLocal")}</th>
                  <th className="text-right font-medium px-3 py-1.5">{t("syncAudit.colMissing")}</th>
                  <th className="text-right font-medium px-3 py-1.5">{t("syncAudit.colAction")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-secondary">
                {audit.folders.map((folder) => {
                  const isSyncingThis = syncingKey === folder.key || syncingKey === "__all__";
                  return (
                    <tr key={folder.key} className="hover:bg-bg-hover/40">
                      <td className="px-3 py-2 text-text-primary">
                        <div className="font-medium truncate max-w-[200px]" title={folder.name}>
                          {folder.name}
                        </div>
                        {folder.lastSyncAt && (
                          <div className="text-[10px] text-text-tertiary">
                            {t("syncAudit.lastSync", { time: formatSyncTimestamp(folder.lastSyncAt, dateLocale) })}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-text-secondary">
                        {folder.serverMessages}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-text-secondary">
                        {folder.localMessages}
                      </td>
                      <td
                        className={`px-3 py-2 text-right tabular-nums font-medium ${
                          folder.missingMessages > 0 ? "text-amber-500" : "text-text-tertiary"
                        }`}
                      >
                        {folder.missingMessages}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {folder.missingMessages > 0 ? (
                          <button
                            type="button"
                            onClick={() => handleSyncMissingFolder(folder.key)}
                            disabled={checking || syncingKey !== null}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-accent hover:bg-accent/10 rounded transition-colors disabled:opacity-50"
                          >
                            {isSyncingThis && <Loader2 size={11} className="animate-spin" />}
                            {isSyncingThis ? t("syncModal.syncing") : t("syncModal.syncMissing")}
                          </button>
                        ) : (
                          <span className="text-[11px] text-text-tertiary">{t("syncAudit.upToDate")}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export function SyncAuditSection({ accountId }: { accountId?: string | null } = {}) {
  const { t } = useTranslation();
  const accounts = useAccountStore((s) => s.accounts);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const mailAccounts = accounts.filter((a) => a.provider !== "caldav");

  const [uncontrolledId, setUncontrolledId] = useState<string>(
    () => activeAccountId ?? mailAccounts[0]?.id ?? "",
  );

  useEffect(() => {
    if (accountId !== undefined) return;
    if (
      (!uncontrolledId || !mailAccounts.some((a) => a.id === uncontrolledId)) &&
      mailAccounts[0]?.id
    ) {
      setUncontrolledId(activeAccountId ?? mailAccounts[0].id);
    }
  }, [accountId, activeAccountId, mailAccounts, uncontrolledId]);

  if (mailAccounts.length === 0) return null;

  const isControlled = accountId !== undefined;
  const resolvedId = isControlled
    ? (mailAccounts.find((a) => a.id === accountId)?.id ?? mailAccounts[0]?.id ?? "")
    : (mailAccounts.find((a) => a.id === uncontrolledId)?.id ?? mailAccounts[0]?.id ?? "");
  const resolvedAccount = mailAccounts.find((a) => a.id === resolvedId) ?? mailAccounts[0];

  if (!resolvedAccount) return null;

  const accountSelector =
    !isControlled && mailAccounts.length > 1 ? (
      <select
        aria-label={t("syncAudit.accountSelectAria")}
        value={resolvedAccount.id}
        onChange={(e) => setUncontrolledId(e.target.value)}
        className="bg-bg-tertiary text-text-primary text-xs px-2.5 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
      >
        {mailAccounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.email}
          </option>
        ))}
      </select>
    ) : (
      <span className="text-xs font-medium text-text-primary">
        {resolvedAccount.email}
      </span>
    );

  return (
    <div className="mb-6">
      <h3 className="text-xs font-semibold text-text-tertiary uppercase tracking-wider mb-3">
        {isControlled
          ? `${t("syncAudit.sectionTitle")} — ${resolvedAccount.email}`
          : t("syncAudit.sectionTitle")}
      </h3>
      <SyncAuditPanel accountId={resolvedAccount.id} headerLeft={accountSelector} />
    </div>
  );
}
