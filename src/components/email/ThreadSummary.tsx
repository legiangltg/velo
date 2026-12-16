import { useState, useCallback, useRef, useEffect } from "react";
import { Sparkles, ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import { isAiAvailable } from "@/services/ai/providerManager";
import { getSetting } from "@/services/db/settings";
import { summarizeThread, getSummaryCacheType } from "@/services/ai/aiService";
import { deleteAiCache } from "@/services/db/aiCache";
import type { DbMessage } from "@/services/db/messages";
import { useTranslation } from "@/i18n";

interface ThreadSummaryProps {
  threadId: string;
  accountId: string;
  messages: DbMessage[];
}

export function ThreadSummary({ threadId, accountId, messages }: ThreadSummaryProps) {
  const { t, language } = useTranslation();
  const [summary, setSummary] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    if (messages.length < 2) {
      setAvailable(false);
      return;
    }
    let cancelled = false;
    Promise.all([isAiAvailable(), getSetting("ai_auto_summarize")]).then(
      ([aiAvail, autoSummarize]) => {
        if (!cancelled) {
          setAvailable(aiAvail && autoSummarize !== "false");
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [threadId, messages.length]);

  const loadingRef = useRef(false);
  const loadSummary = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    try {
      const result = await summarizeThread(threadId, accountId, messages);
      setSummary(result);
    } catch (err) {
      console.error("Failed to summarize thread:", err);
      setSummary(null);
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, [threadId, accountId, messages]);

  // Reset and reload summary when thread or UI language changes
  useEffect(() => {
    setSummary(null);
  }, [threadId, language]);

  // Auto-load summary when available
  useEffect(() => {
    if (!available || messages.length < 2 || summary !== null || loadingRef.current) return;
    loadSummary();
  }, [available, messages.length, summary, loadSummary]);

  const handleRefresh = useCallback(async () => {
    await deleteAiCache(accountId, threadId, getSummaryCacheType(language));
    setSummary(null);
    setLoading(true);
    try {
      const result = await summarizeThread(threadId, accountId, messages);
      setSummary(result);
    } catch (err) {
      console.error("Failed to refresh summary:", err);
    } finally {
      setLoading(false);
    }
  }, [threadId, accountId, messages, language]);

  if (!available || messages.length < 2) return null;

  return (
    <div className="mx-4 my-2 p-3 rounded-lg bg-accent/5 border border-accent/20">
      <button
        onClick={() => setCollapsed(!collapsed)}
        className="flex items-center gap-2 w-full text-left"
      >
        <Sparkles size={14} className="text-accent shrink-0" />
        <span className="text-xs font-medium text-accent flex-1">{t("ai.summary")}</span>
        {summary && (
          <span
            role="button"
            tabIndex={0}
            onClick={(e) => { e.stopPropagation(); handleRefresh(); }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); handleRefresh(); } }}
            className="p-0.5 text-text-tertiary hover:text-accent transition-colors cursor-pointer"
            title={t("ai.refreshSummary")}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          </span>
        )}
        {collapsed ? <ChevronDown size={14} className="text-text-tertiary" /> : <ChevronUp size={14} className="text-text-tertiary" />}
      </button>
      {!collapsed && (
        <div className="mt-2 text-sm text-text-secondary">
          {loading && !summary && (
            <div className="flex items-center gap-2 text-text-tertiary">
              <div className="w-3 h-3 border-2 border-accent/30 border-t-accent rounded-full animate-spin" />
              <span className="text-xs">{t("ai.generatingSummary")}</span>
            </div>
          )}
          {summary && <p className="text-xs leading-relaxed">{summary}</p>}
        </div>
      )}
    </div>
  );
}
