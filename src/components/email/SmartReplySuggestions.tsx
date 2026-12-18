import { useState, useCallback, useRef, useEffect } from "react";
import { Sparkles, RefreshCw } from "lucide-react";
import { isAiAvailable } from "@/services/ai/providerManager";
import { generateSmartReplies, getSmartRepliesCacheType } from "@/services/ai/aiService";
import { deleteAiCache } from "@/services/db/aiCache";
import { getSetting } from "@/services/db/settings";
import { getAliasesForAccount } from "@/services/db/sendAsAliases";
import { useAccountStore } from "@/stores/accountStore";
import { useComposerStore } from "@/stores/composerStore";
import type { DbMessage } from "@/services/db/messages";
import { useTranslation } from "@/i18n";

interface SmartReplySuggestionsProps {
  threadId: string;
  accountId: string;
  messages: DbMessage[];
  noReply?: boolean;
}

export async function isLatestMessageSentByAccount(
  accountId: string,
  messages: DbMessage[],
): Promise<boolean> {
  const lastMessage = messages[messages.length - 1];
  if (!lastMessage?.from_address) return false;

  const sender = lastMessage.from_address.trim().toLowerCase();
  const account = useAccountStore.getState().accounts.find((a) => a.id === accountId);
  if (account?.email && account.email.trim().toLowerCase() === sender) {
    return true;
  }

  try {
    const aliases = await getAliasesForAccount(accountId);
    return aliases.some((a) => a.email.trim().toLowerCase() === sender);
  } catch {
    return false;
  }
}

export function SmartReplySuggestions({ threadId, accountId, messages, noReply }: SmartReplySuggestionsProps) {
  const { t, language } = useTranslation();
  const [replies, setReplies] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [available, setAvailable] = useState(false);
  const [settingsVersion, setSettingsVersion] = useState(0);
  const loadingRef = useRef(false);
  const openComposer = useComposerStore((s) => s.openComposer);

  useEffect(() => {
    const handler = () => setSettingsVersion((v) => v + 1);
    window.addEventListener("velo-ai-settings-changed", handler);
    return () => window.removeEventListener("velo-ai-settings-changed", handler);
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (messages.length === 0 || noReply) {
      setAvailable(false);
      return;
    }

    const checkAvailability = async () => {
      const [aiOk, receivedSetting, sentSetting, isSent] = await Promise.all([
        isAiAvailable(),
        getSetting("ai_quick_replies_received"),
        getSetting("ai_quick_replies_sent"),
        isLatestMessageSentByAccount(accountId, messages),
      ]);
      if (cancelled) return;
      const allowReceived = receivedSetting !== "false";
      const allowSent = sentSetting === "true";
      setAvailable(aiOk && (isSent ? allowSent : allowReceived));
    };

    void checkAvailability();
    return () => {
      cancelled = true;
    };
  }, [accountId, threadId, messages, noReply, settingsVersion]);

  const loadReplies = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    try {
      const result = await generateSmartReplies(threadId, accountId, messages);
      setReplies(result);
    } catch (err) {
      console.error("Failed to generate smart replies:", err);
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, [threadId, accountId, messages]);

  useEffect(() => {
    setReplies(null);
  }, [threadId, language]);

  // Auto-load when available
  useEffect(() => {
    if (!available || noReply || messages.length === 0 || replies !== null || loadingRef.current) return;
    loadReplies();
  }, [available, noReply, messages.length, replies, loadReplies]);

  const handleRefresh = useCallback(async () => {
    await deleteAiCache(accountId, threadId, getSmartRepliesCacheType(language));
    setReplies(null);
    setLoading(true);
    try {
      const result = await generateSmartReplies(threadId, accountId, messages);
      setReplies(result);
    } catch (err) {
      console.error("Failed to refresh smart replies:", err);
    } finally {
      setLoading(false);
    }
  }, [threadId, accountId, messages, language]);

  const handleReplyClick = useCallback((replyText: string) => {
    const lastMessage = messages[messages.length - 1];
    if (!lastMessage) return;

    const replyTo = lastMessage.reply_to ?? lastMessage.from_address;
    openComposer({
      mode: "reply",
      to: replyTo ? [replyTo] : [],
      subject: `Re: ${lastMessage.subject ?? ""}`,
      bodyHtml: `<p>${replyText}</p>`,
      threadId: lastMessage.thread_id,
      inReplyToMessageId: lastMessage.id,
    });
  }, [messages, openComposer]);

  if (!available || messages.length === 0 || noReply) return null;

  return (
    <div className="mx-4 my-2 p-3 rounded-lg bg-accent/5 border border-accent/20">
      <div className="flex items-center gap-2 mb-2">
        <Sparkles size={14} className="text-accent shrink-0" />
        <span className="text-xs font-medium text-accent flex-1">{t("ai.quickReplies")}</span>
        <button
          onClick={handleRefresh}
          className="p-0.5 text-text-tertiary hover:text-accent transition-colors"
          title={t("ai.refreshSuggestions")}
        >
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
        </button>
      </div>
      {loading && !replies && (
        <div className="flex items-center gap-2 text-text-tertiary">
          <div className="w-3 h-3 border-2 border-accent/30 border-t-accent rounded-full animate-spin" />
          <span className="text-xs">{t("ai.generatingSuggestions")}</span>
        </div>
      )}
      {replies && (
        <div className="flex flex-wrap gap-2">
          {replies.map((reply, i) => (
            <button
              key={i}
              onClick={() => handleReplyClick(reply)}
              className="px-3 py-1.5 text-xs text-text-primary bg-bg-primary border border-border-primary rounded-full hover:bg-bg-hover hover:border-accent/40 transition-colors max-w-[280px] truncate"
              title={reply}
            >
              {reply}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
