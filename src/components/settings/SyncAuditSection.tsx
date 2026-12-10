import { useState, useCallback, useEffect } from "react";
import { RefreshCw, CheckCircle2, AlertTriangle, Loader2 } from "lucide-react";
import { useAccountStore } from "@/stores/accountStore";
import { auditAccountSync, type AccountSyncAuditResult } from "@/services/sync/syncAudit";
import { syncMissingForFolder } from "@/services/gmail/syncManager";

function formatSyncTimestamp(unixSec: number | null): string {
  if (!unixSec) return "Never";
  return new Date(unixSec * 1000).toLocaleString();
}

export function SyncAuditSection() {
  const accounts = useAccountStore((s) => s.accounts);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const mailAccounts = accounts.filter((a) => a.provider !== "caldav");

  const [selectedAccountId, setSelectedAccountId] = useState<string>(
    () => activeAccountId ?? mailAccounts[0]?.id ?? "",
  );
  const [audit, setAudit] = useState<AccountSyncAuditResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [syncingKey, setSyncingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (
      (!selectedAccountId || !mailAccounts.some((a) => a.id === selectedAccountId)) &&
      mailAccounts[0]?.id
    ) {
      setSelectedAccountId(activeAccountId ?? mailAccounts[0].id);
    }
  }, [activeAccountId, mailAccounts, selectedAccountId]);

  const runAudit = useCallback(async (acctId: string) => {
    if (!acctId) return;
    setChecking(true);
    setError(null);
    try {
      const result = await auditAccountSync(acctId);
      setAudit(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err ?? "Failed to check sync status"));
    } finally {
      setChecking(false);
    }
  }, []);

  const handleSyncMissingFolder = useCallback(
    async (folderKey: string) => {
      if (!selectedAccountId || syncingKey) return;
      setSyncingKey(folderKey);
      setError(null);
      try {
        await syncMissingForFolder(selectedAccountId, folderKey);
        await runAudit(selectedAccountId);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err ?? "Failed to sync missing emails"));
      } finally {
        setSyncingKey(null);
      }
    },
    [selectedAccountId, syncingKey, runAudit],
  );

  const handleSyncAllMissing = useCallback(async () => {
    if (!audit || !selectedAccountId || syncingKey) return;
    const missingFolders = audit.folders.filter((f) => f.missingMessages > 0);
    if (missingFolders.length === 0) return;

    setSyncingKey("__all__");
    setError(null);
    try {
      if (audit.provider === "gmail_api") {
        await syncMissingForFolder(selectedAccountId, "ALL");
      } else {
        for (const f of missingFolders) {
          await syncMissingForFolder(selectedAccountId, f.key);
        }
      }
      await runAudit(selectedAccountId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err ?? "Failed to sync missing emails"));
    } finally {
      setSyncingKey(null);
    }
  }, [audit, selectedAccountId, syncingKey, runAudit]);

  if (mailAccounts.length === 0) return null;

  return (
    <div className="mb-6">
      <h3 className="text-xs font-semibold text-text-tertiary uppercase tracking-wider mb-3">
        Sync Verification (Server vs Local)
      </h3>

      <div className="bg-bg-secondary rounded-lg p-4 space-y-3 border border-border-secondary">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {mailAccounts.length > 1 ? (
              <select
                aria-label="Account to verify sync"
                value={selectedAccountId}
                onChange={(e) => {
                  setSelectedAccountId(e.target.value);
                  setAudit(null);
                  setError(null);
                }}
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
                {mailAccounts[0]?.email}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {audit && audit.totalMissingMessages > 0 && (
              <button
                type="button"
                onClick={handleSyncAllMissing}
                disabled={checking || syncingKey !== null}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-accent text-white rounded-md hover:bg-accent-hover transition-colors disabled:opacity-50"
              >
                {syncingKey === "__all__" && <Loader2 size={12} className="animate-spin" />}
                Sync Missing ({audit.totalMissingMessages})
              </button>
            )}
            <button
              type="button"
              onClick={() => runAudit(selectedAccountId)}
              disabled={checking || !selectedAccountId}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-bg-tertiary text-text-primary border border-border-primary rounded-md hover:bg-bg-hover transition-colors disabled:opacity-50"
            >
              <RefreshCw size={12} className={checking ? "animate-spin" : ""} />
              {checking ? "Checking..." : "Check Server vs Local"}
            </button>
          </div>
        </div>

        <p className="text-xs text-text-tertiary">
          Compares total messages on your mail server against messages saved in Velo&apos;s local database per folder.
        </p>

        {error && (
          <div className="text-xs text-danger bg-danger/10 border border-danger/20 rounded-md px-3 py-2">
            {error}
          </div>
        )}

        {audit && audit.accountId === selectedAccountId && (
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
                    All synced ({audit.totalLocalMessages} / {audit.totalServerMessages} messages)
                  </span>
                </>
              ) : (
                <>
                  <AlertTriangle size={14} className="shrink-0" />
                  <span>
                    Missing {audit.totalMissingMessages} messages ({audit.totalLocalMessages} local /{" "}
                    {audit.totalServerMessages} on server)
                  </span>
                </>
              )}
            </div>

            <div className="overflow-x-auto border border-border-primary rounded-md">
              <table className="w-full text-xs">
                <thead className="bg-bg-tertiary/70 text-text-tertiary border-b border-border-primary">
                  <tr>
                    <th className="text-left font-medium px-3 py-1.5">Folder / Label</th>
                    <th className="text-right font-medium px-3 py-1.5">Server</th>
                    <th className="text-right font-medium px-3 py-1.5">Local</th>
                    <th className="text-right font-medium px-3 py-1.5">Missing</th>
                    <th className="text-right font-medium px-3 py-1.5">Action</th>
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
                              Last sync: {formatSyncTimestamp(folder.lastSyncAt)}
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
                              {isSyncingThis ? "Syncing..." : "Sync missing"}
                            </button>
                          ) : (
                            <span className="text-[11px] text-text-tertiary">Up to date</span>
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
    </div>
  );
}
