import { useEffect, useState, useRef, useCallback } from "react";
import { MessageItem } from "./MessageItem";
import { ActionBar } from "./ActionBar";
import { getMessagesForThread, type DbMessage } from "@/services/db/messages";
import { useAccountStore } from "@/stores/accountStore";
import { useUIStore } from "@/stores/uiStore";
import { useThreadStore, type Thread } from "@/stores/threadStore";
import { useComposerStore } from "@/stores/composerStore";
import { useContextMenuStore } from "@/stores/contextMenuStore";
import { markThreadRead, ungroupMessageFromThread, deleteSingleMessage } from "@/services/emailActions";
import { getSetting } from "@/services/db/settings";
import { getAllowlistedSenders } from "@/services/db/imageAllowlist";
import { getThreadNote, getMessageNotesForThread } from "@/services/db/threadNotes";
import { VolumeX, ChevronsUpDown, ChevronsDownUp, ArrowUp, ArrowDown } from "lucide-react";
import { escapeHtml, sanitizeHtml } from "@/utils/sanitize";
import { resolveCidImagesInHtml } from "@/utils/quoteHydration";
import { getAttachmentsForMessage } from "@/services/db/attachments";
import { isNoReplyAddress } from "@/utils/noReply";
import { buildReplyAllRecipients, resolveRelatedContactForMessage } from "@/utils/emailUtils";
import { ThreadNoteBanner, THREAD_NOTE_CHANGED_EVENT } from "./ThreadNoteBanner";
import { ThreadSummary } from "./ThreadSummary";
import { SmartReplySuggestions } from "./SmartReplySuggestions";
import { InlineReply } from "./InlineReply";
import { ContactSidebar } from "./ContactSidebar";
import { TaskSidebar } from "@/components/tasks/TaskSidebar";
import { AiTaskExtractDialog } from "@/components/tasks/AiTaskExtractDialog";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { MessageSkeleton } from "@/components/ui/Skeleton";
import { RawMessageModal } from "./RawMessageModal";
import { buildForwardQuoteHtml, buildReplyQuoteHtml } from "@/components/composer/editorConfig";
import { useTranslation } from "@/i18n";

interface ThreadViewProps {
  thread: Thread;
  onBack?: () => void;
}

async function handlePopOut(thread: Thread) {
  try {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const windowLabel = `thread-${thread.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
    const url = `index.html?thread=${encodeURIComponent(thread.id)}&account=${encodeURIComponent(thread.accountId)}`;

    // Check if window already exists
    const existing = await WebviewWindow.getByLabel(windowLabel);
    if (existing) {
      await existing.setFocus();
      return;
    }

    const win = new WebviewWindow(windowLabel, {
      url,
      title: thread.subject ?? "Thread",
      width: 800,
      height: 700,
      center: true,
      dragDropEnabled: false,
    });

    win.once("tauri://error", (e) => {
      console.error("Failed to create pop-out window:", e);
    });
  } catch (err) {
    console.error("Failed to open pop-out window:", err);
  }
}

export function ThreadView({ thread, onBack }: ThreadViewProps) {
  const { t } = useTranslation();
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const accounts = useAccountStore((s) => s.accounts);
  const activeAccountEmail =
    accounts?.find((a) => a.id === activeAccountId)?.email ?? null;
  const contactSidebarVisible = useUIStore((s) => s.contactSidebarVisible);
  const toggleContactSidebar = useUIStore((s) => s.toggleContactSidebar);
  const taskSidebarVisible = useUIStore((s) => s.taskSidebarVisible);
  const [showTaskExtract, setShowTaskExtract] = useState(false);
  const [threadNote, setThreadNote] = useState<string | null>(null);
  const [isEditingNote, setIsEditingNote] = useState(false);
  const [messageNotes, setMessageNotes] = useState<Map<string, string>>(new Map());
  const [editingNoteMessageId, setEditingNoteMessageId] = useState<string | null>(null);
  const updateThread = useThreadStore((s) => s.updateThread);
  const searchMessageIds = useThreadStore((s) => s.searchMessageIds);
  const targetMessage = useThreadStore((s) => s.targetMessage);
  const [messages, setMessages] = useState<DbMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const markedReadRef = useRef<string | null>(null);
  const threadCacheRef = useRef<Map<string, DbMessage[]>>(new Map());
  const loadReqIdRef = useRef(0);
  // null = not yet loaded; defer iframe rendering until setting is known
  const [blockImages, setBlockImages] = useState<boolean | null>(null);
  const [allowlistedSenders, setAllowlistedSenders] = useState<Set<string>>(new Set());
  const [expandCommand, setExpandCommand] = useState<{ expanded: boolean; version: number } | null>(null);
  const [showAllJumpPills, setShowAllJumpPills] = useState(false);

  // Preload settings eagerly on mount (parallel with message loading)
  useEffect(() => {
    getSetting("block_remote_images").then((val) => setBlockImages(val !== "false"));
  }, []);

  const reloadMessages = useCallback(() => {
    if (!activeAccountId) return;
    const key = `${activeAccountId}|${thread.id}`;
    const reqId = ++loadReqIdRef.current;
    getMessagesForThread(activeAccountId, thread.id)
      .then((rows) => {
        if (loadReqIdRef.current !== reqId) return;
        if (threadCacheRef.current.size >= 40) {
          const oldestKey = threadCacheRef.current.keys().next().value;
          if (oldestKey) threadCacheRef.current.delete(oldestKey);
        }
        threadCacheRef.current.set(key, rows);
        setMessages(rows);
      })
      .catch(console.error);
  }, [activeAccountId, thread.id]);

  // Load messages
  useEffect(() => {
    if (!activeAccountId) return;
    const key = `${activeAccountId}|${thread.id}`;
    const reqId = ++loadReqIdRef.current;
    let cancelled = false;

    const cached = threadCacheRef.current.get(key);
    if (cached) {
      setMessages(cached);
      setLoading(false);
    } else {
      setMessages([]);
      setLoading(true);
    }

    getMessagesForThread(activeAccountId, thread.id)
      .then((rows) => {
        if (cancelled || loadReqIdRef.current !== reqId) return;
        if (threadCacheRef.current.size >= 40) {
          const oldestKey = threadCacheRef.current.keys().next().value;
          if (oldestKey) threadCacheRef.current.delete(oldestKey);
        }
        threadCacheRef.current.set(key, rows);
        setMessages(rows);
      })
      .catch(console.error)
      .finally(() => {
        if (!cancelled && loadReqIdRef.current === reqId) {
          setLoading(false);
        }
      });

    const onMerged = (e: Event) => {
      const detail = (e as CustomEvent).detail as
        | { accountId?: string; threadId?: string }
        | undefined;
      if (detail?.accountId === activeAccountId && detail?.threadId === thread.id) {
        threadCacheRef.current.delete(key);
        reloadMessages();
      }
    };
    const onSyncDone = () => {
      const prefix = `${activeAccountId}|`;
      for (const k of threadCacheRef.current.keys()) {
        if (k.startsWith(prefix)) threadCacheRef.current.delete(k);
      }
      reloadMessages();
    };
    window.addEventListener("velo-thread-merged", onMerged);
    window.addEventListener("velo-sync-done", onSyncDone);
    return () => {
      cancelled = true;
      window.removeEventListener("velo-thread-merged", onMerged);
      window.removeEventListener("velo-sync-done", onSyncDone);
    };
  }, [activeAccountId, thread.id, reloadMessages]);

  // Check per-sender allowlist (single batch query instead of N queries)
  useEffect(() => {
    if (!activeAccountId || messages.length === 0) return;
    let cancelled = false;

    const senders: string[] = [];
    for (const msg of messages) {
      if (msg.from_address) senders.push(msg.from_address);
    }
    const uniqueSenders = [...new Set(senders)];

    getAllowlistedSenders(activeAccountId, uniqueSenders).then((allowed) => {
      if (!cancelled) setAllowlistedSenders(allowed);
    });

    return () => { cancelled = true; };
  }, [activeAccountId, messages]);

  // Auto-mark unread threads as read when opened (respects mark-as-read setting)
  const markAsReadBehavior = useUIStore((s) => s.markAsReadBehavior);
  useEffect(() => {
    if (!activeAccountId || thread.isRead || markedReadRef.current === thread.id) return;
    if (markAsReadBehavior === "manual") return;

    const markRead = () => {
      markedReadRef.current = thread.id;
      markThreadRead(activeAccountId, thread.id, [], true).catch((err) => {
        console.error("Failed to mark thread as read:", err);
      });
    };

    if (markAsReadBehavior === "2s") {
      const timer = setTimeout(markRead, 2000);
      return () => clearTimeout(timer);
    }

    // instant
    markRead();
  }, [activeAccountId, thread.id, thread.isRead, updateThread, markAsReadBehavior]);

  const openComposer = useComposerStore((s) => s.openComposer);
  const openMenu = useContextMenuStore((s) => s.openMenu);
  const defaultReplyMode = useUIStore((s) => s.defaultReplyMode);
  const targetMessageId =
    searchMessageIds?.get(thread.id) ??
    (targetMessage?.threadId === thread.id ? targetMessage.messageId : null) ??
    thread.pickedMessageId ??
    null;
  const matchedMsgIdx = targetMessageId
    ? messages.findIndex((m) => m.id === targetMessageId)
    : -1;
  const defaultExpandedIdx = matchedMsgIdx >= 0 ? matchedMsgIdx : messages.length - 1;
  const lastMessage = messages[messages.length - 1];

  const handleReply = useCallback(() => {
    if (!lastMessage) return;
    const replyTo = lastMessage.reply_to ?? lastMessage.from_address;
    openComposer({
      mode: "reply",
      to: replyTo ? [replyTo] : [],
      subject: `Re: ${lastMessage.subject ?? ""}`,
      bodyHtml: buildReplyQuoteHtml(lastMessage),
      threadId: lastMessage.thread_id,
      inReplyToMessageId: lastMessage.id,
    });
  }, [lastMessage, openComposer]);

  const handleReplyAll = useCallback(() => {
    if (!lastMessage) return;
    const replyTo = lastMessage.reply_to ?? lastMessage.from_address;
    const { to, cc } = buildReplyAllRecipients({
      replyTo,
      toAddresses: lastMessage.to_addresses,
      ccAddresses: lastMessage.cc_addresses,
      selfEmails: activeAccountEmail ? [activeAccountEmail] : [],
    });
    openComposer({
      mode: "replyAll",
      to,
      cc,
      subject: `Re: ${lastMessage.subject ?? ""}`,
      bodyHtml: buildReplyQuoteHtml(lastMessage),
      threadId: lastMessage.thread_id,
      inReplyToMessageId: lastMessage.id,
    });
  }, [lastMessage, openComposer, activeAccountEmail]);

  const handleForward = useCallback(() => {
    if (!lastMessage) return;
    openComposer({
      mode: "forward",
      to: [],
      subject: `Fwd: ${lastMessage.subject ?? ""}`,
      bodyHtml: buildForwardQuoteHtml(lastMessage),
      threadId: lastMessage.thread_id,
      inReplyToMessageId: lastMessage.id,
    });
  }, [lastMessage, openComposer]);

  const handlePrint = useCallback(async () => {
    if (messages.length === 0) return;

    const resolvedBodies = await Promise.all(
      messages.map(async (msg) => {
        if (!msg.body_html) return escapeHtml(msg.body_text ?? "");
        let sanitized = sanitizeHtml(msg.body_html);
        if (activeAccountId && /\bcid:/i.test(sanitized)) {
          try {
            const atts = await getAttachmentsForMessage(activeAccountId, msg.id);
            if (atts.length > 0) {
              sanitized = await resolveCidImagesInHtml(activeAccountId, msg.id, sanitized, atts);
            }
          } catch {
            // Non-critical — print with unresolved cid if fetch fails
          }
        }
        return sanitized;
      }),
    );

    const iframe = document.createElement("iframe");
    iframe.style.position = "fixed";
    iframe.style.left = "-9999px";
    iframe.style.top = "-9999px";
    iframe.style.width = "0";
    iframe.style.height = "0";
    document.body.appendChild(iframe);

    const doc = iframe.contentDocument ?? iframe.contentWindow?.document;
    if (!doc) { document.body.removeChild(iframe); return; }

    const messagesHtml = messages.map((msg, idx) => {
      const date = new Date(msg.date).toLocaleString();
      const from = msg.from_name
        ? `${escapeHtml(msg.from_name)} &lt;${escapeHtml(msg.from_address ?? "")}&gt;`
        : escapeHtml(msg.from_address ?? "Unknown");
      const to = escapeHtml(msg.to_addresses ?? "");
      const body = resolvedBodies[idx] ?? "";
      return `
        <div style="margin-bottom:24px;padding-bottom:16px;border-bottom:1px solid #e5e5e5">
          <div style="margin-bottom:8px;color:#666;font-size:12px">
            <strong>From:</strong> ${from}<br/>
            <strong>To:</strong> ${to}<br/>
            <strong>Date:</strong> ${date}
          </div>
          <div>${body}</div>
        </div>`;
    }).join("");

    const safeSubject = escapeHtml(thread.subject ?? "");
    doc.open();
    doc.write(`<!DOCTYPE html><html><head><title>${safeSubject || "Email"}</title>
      <style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;max-width:800px;margin:20px auto;color:#333;font-size:14px}
      h1{font-size:18px;margin-bottom:8px}img{max-width:100%}</style></head>
      <body><h1>${safeSubject || "(No subject)"}</h1>${messagesHtml}</body></html>`);
    doc.close();

    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    setTimeout(() => document.body.removeChild(iframe), 1000);
  }, [activeAccountId, messages, thread.subject]);

  // Message-level keyboard navigation (ArrowUp / ArrowDown) & quick-jump index
  const [focusedMsgIdx, setFocusedMsgIdx] = useState(-1);
  const messageRefs = useRef<(HTMLDivElement | null)[]>([]);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollNav, setScrollNav] = useState<{ top: boolean; bottom: boolean }>({
    top: false,
    bottom: false,
  });
  const scrollBlockRef = useRef<"nearest" | "start">("nearest");
  const skipNextScrollRef = useRef(false);

  const updateScrollNav = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    setScrollNav({
      top: el.scrollTop > 180,
      bottom: el.scrollHeight - el.scrollTop - el.clientHeight > 180,
    });
  }, []);

  useEffect(() => {
    updateScrollNav();
  }, [messages.length, loading, updateScrollNav]);

  // Reset focused index and expand state when thread changes
  useEffect(() => {
    setFocusedMsgIdx(-1);
    setExpandCommand(null);
    setShowAllJumpPills(false);
    scrollBlockRef.current = "nearest";
    skipNextScrollRef.current = false;
  }, [thread.id]);

  // Scroll focused message into view (skip when selecting via direct pointer click inside a card)
  useEffect(() => {
    if (skipNextScrollRef.current) {
      skipNextScrollRef.current = false;
      return;
    }
    if (focusedMsgIdx >= 0 && messageRefs.current[focusedMsgIdx]) {
      messageRefs.current[focusedMsgIdx]!.scrollIntoView({
        behavior: "smooth",
        block: scrollBlockRef.current,
      });
    }
  }, [focusedMsgIdx]);

  const handleJumpToMessage = useCallback(
    (idx: number) => {
      if (idx < 0 || idx >= messages.length) return;
      scrollBlockRef.current = "start";
      if (focusedMsgIdx === idx) {
        messageRefs.current[idx]?.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      setFocusedMsgIdx(idx);
      messageRefs.current[idx]?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
    [focusedMsgIdx, messages.length],
  );

  // Scroll the clicked/target message into view when opening a grouped thread
  useEffect(() => {
    if (!loading && matchedMsgIdx >= 0 && messages.length > 1 && messageRefs.current[matchedMsgIdx]) {
      messageRefs.current[matchedMsgIdx]!.scrollIntoView({ behavior: "auto", block: "nearest" });
    }
  }, [loading, thread.id, matchedMsgIdx, messages.length]);

  // Arrow key handler for message navigation (only in full-screen thread view)
  // In split-pane mode, arrows navigate the thread list instead (handled by useKeyboardShortcuts)
  const readingPanePosition = useUIStore((s) => s.readingPanePosition);
  useEffect(() => {
    if (readingPanePosition !== "hidden") return;

    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isInputFocused =
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable;
      if (isInputFocused) return;

      if (e.key === "ArrowDown") {
        e.preventDefault();
        scrollBlockRef.current = "nearest";
        setFocusedMsgIdx((prev) => {
          const next = prev + 1;
          return next < messages.length ? next : prev;
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        scrollBlockRef.current = "nearest";
        setFocusedMsgIdx((prev) => {
          const next = prev - 1;
          return next >= 0 ? next : prev;
        });
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [messages.length, readingPanePosition]);

  const [rawMessageTarget, setRawMessageTarget] = useState<{
    messageId: string;
    accountId: string;
  } | null>(null);

  // Listen for "View Source" event from context menu
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        messageId: string;
        accountId: string;
      };
      setRawMessageTarget(detail);
    };
    window.addEventListener("velo-view-raw-message", handler);
    return () => window.removeEventListener("velo-view-raw-message", handler);
  }, []);

  // Load private note for thread & per-message notes, and react to external note changes
  useEffect(() => {
    setIsEditingNote(false);
    setEditingNoteMessageId(null);
    if (!activeAccountId) {
      setThreadNote(null);
      setMessageNotes(new Map());
      return;
    }
    let cancelled = false;
    getThreadNote(activeAccountId, thread.id)
      .then((row) => {
        if (!cancelled) setThreadNote(row?.note ?? null);
      })
      .catch(() => {
        if (!cancelled) setThreadNote(null);
      });

    if (typeof getMessageNotesForThread === "function") {
      getMessageNotesForThread(activeAccountId, thread.id)
        .then((map) => {
          if (!cancelled) setMessageNotes(map);
        })
        .catch(() => {
          if (!cancelled) setMessageNotes(new Map());
        });
    } else {
      setMessageNotes(new Map());
    }

    const onNoteChanged = (e: Event) => {
      const detail = (e as CustomEvent).detail as
        | { accountId: string; threadId: string; note: string | null; messageId?: string | null }
        | undefined;
      if (!detail || detail.accountId !== activeAccountId || detail.threadId !== thread.id) return;
      if (detail.messageId) {
        const targetMsgId = detail.messageId;
        setMessageNotes((prev) => {
          const next = new Map(prev);
          if (detail.note) next.set(targetMsgId, detail.note);
          else next.delete(targetMsgId);
          return next;
        });
      } else {
        setThreadNote(detail.note);
      }
    };
    const onOpenNote = (e: Event) => {
      const detail = (e as CustomEvent).detail as { threadId?: string } | undefined;
      if (detail?.threadId === thread.id) {
        setIsEditingNote(true);
      }
    };
    window.addEventListener(THREAD_NOTE_CHANGED_EVENT, onNoteChanged);
    window.addEventListener("velo-open-thread-note", onOpenNote);
    return () => {
      cancelled = true;
      window.removeEventListener(THREAD_NOTE_CHANGED_EVENT, onNoteChanged);
      window.removeEventListener("velo-open-thread-note", onOpenNote);
    };
  }, [activeAccountId, thread.id]);

  // Listen for extract-task event from keyboard shortcut
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as { threadId: string } | undefined;
      if (detail?.threadId === thread.id) {
        setShowTaskExtract(true);
      }
    };
    window.addEventListener("velo-extract-task", handler);
    return () => window.removeEventListener("velo-extract-task", handler);
  }, [thread.id]);

  const handleMessageContextMenu = useCallback((e: React.MouseEvent, msg: DbMessage) => {
    e.preventDefault();
    openMenu("message", { x: e.clientX, y: e.clientY }, {
      messageId: msg.id,
      threadId: msg.thread_id,
      accountId: msg.account_id,
      fromAddress: msg.from_address,
      fromName: msg.from_name,
      replyTo: msg.reply_to,
      toAddresses: msg.to_addresses,
      ccAddresses: msg.cc_addresses,
      subject: msg.subject,
      date: msg.date,
      bodyHtml: msg.body_html,
      bodyText: msg.body_text,
    });
  }, [openMenu]);

  const handleExport = useCallback(async () => {
    if (messages.length === 0) return;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const { writeTextFile } = await import("@tauri-apps/plugin-fs");

      const emlParts = messages.map((msg) => {
        const date = new Date(msg.date).toUTCString();
        const from = msg.from_name
          ? `${msg.from_name} <${msg.from_address}>`
          : (msg.from_address ?? "");
        const lines = [
          `From: ${from}`,
          `To: ${msg.to_addresses ?? ""}`,
          msg.cc_addresses ? `Cc: ${msg.cc_addresses}` : null,
          `Subject: ${msg.subject ?? ""}`,
          `Date: ${date}`,
          `Message-ID: <${msg.id}>`,
          `MIME-Version: 1.0`,
          `Content-Type: text/html; charset=UTF-8`,
          ``,
          msg.body_html ?? msg.body_text ?? "",
        ].filter((l): l is string => l !== null);
        return lines.join("\r\n");
      });

      const content = emlParts.join("\r\n\r\n");
      const defaultName = `${(thread.subject ?? "email").replace(/[^a-zA-Z0-9_-]/g, "_")}.eml`;

      const filePath = await save({
        defaultPath: defaultName,
        filters: [{ name: "Email", extensions: ["eml"] }],
      });
      if (filePath) {
        await writeTextFile(filePath, content);
      }
    } catch (err) {
      console.error("Failed to export thread:", err);
    }
  }, [messages, thread.subject]);

  const handleUngroupMessage = useCallback(async (messageId: string) => {
    if (!activeAccountId) return;
    const res = await ungroupMessageFromThread(activeAccountId, thread.id, messageId);
    if (res.success) {
      if (activeAccountId) {
        threadCacheRef.current.delete(`${activeAccountId}|${thread.id}`);
      }
      setMessages((prev) => prev.filter((m) => m.id !== messageId));
    }
  }, [activeAccountId, thread.id]);

  const handleDeleteSingleMessage = useCallback(async (messageId: string) => {
    if (!activeAccountId) return;
    const isTrash = thread.labelIds.includes("TRASH");
    const res = await deleteSingleMessage(activeAccountId, thread.id, messageId, isTrash);
    if (res.success) {
      threadCacheRef.current.delete(`${activeAccountId}|${thread.id}`);
      setMessages((prev) => prev.filter((m) => m.id !== messageId));
    }
  }, [activeAccountId, thread.id, thread.labelIds]);

  if (loading) {
    return (
      <div className="flex flex-col h-full">
        <MessageSkeleton />
        <MessageSkeleton />
        <MessageSkeleton />
      </div>
    );
  }

  const rawCurrentIdx = focusedMsgIdx >= 0 ? focusedMsgIdx : defaultExpandedIdx;
  const currentMsgIdx =
    rawCurrentIdx >= 0 && rawCurrentIdx < messages.length ? rawCurrentIdx : -1;
  const activeMessage =
    (currentMsgIdx >= 0 ? messages[currentMsgIdx] : undefined) ?? lastMessage;

  // Detect no-reply senders — disable reply buttons but still allow forward
  const noReply = isNoReplyAddress(activeMessage?.reply_to ?? activeMessage?.from_address);

  // Get the related contact for the currently selected message in the conversation
  const { email: primarySender, name: primarySenderName } = resolveRelatedContactForMessage(
    activeMessage,
    activeAccountEmail,
  );
  const visibleIndexCount = showAllJumpPills ? messages.length : Math.min(messages.length, 15);
  const allExpanded = expandCommand?.expanded === true;

  return (
    <div className="flex h-full @container relative">
      <div className="flex flex-col flex-1 min-w-0">
        {/* Unified action bar */}
        <ActionBar
          thread={thread}
          messages={messages}
          noReply={noReply}
          defaultReplyMode={defaultReplyMode}
          contactSidebarVisible={contactSidebarVisible}
          taskSidebarVisible={taskSidebarVisible}
          hasNote={Boolean(threadNote)}
          noteOpen={isEditingNote}
          onReply={handleReply}
          onReplyAll={handleReplyAll}
          onForward={handleForward}
          onPrint={handlePrint}
          onExport={handleExport}
          onPopOut={() => handlePopOut(thread)}
          onToggleContactSidebar={toggleContactSidebar}
          onToggleTaskSidebar={() => useUIStore.getState().toggleTaskSidebar()}
          onToggleNote={() => setIsEditingNote((v) => !v)}
          onSplit={reloadMessages}
          onBack={onBack}
        />

        {/* Thread subject */}
        <div className="px-6 py-3 border-b border-border-primary">
          <h1 className="text-lg font-semibold text-text-primary flex items-center gap-2">
            {thread.subject ?? t("thread.noSubject")}
            {thread.isMuted && (
              <span className="text-warning shrink-0" title={t("action.mutedBadge")}>
                <VolumeX size={16} />
              </span>
            )}
          </h1>
          <div className="mt-1.5 flex items-center flex-wrap gap-1.5">
            {messages.length > 1 ? (
              <>
                <span className="inline-flex items-center px-2.5 py-0.5 text-xs font-semibold text-accent bg-accent/15 border border-accent/30 rounded-full">
                  {t("thread.messagesMany", { count: messages.length })}
                </span>
                <div
                  className="inline-flex items-center flex-wrap gap-1"
                  role="navigation"
                  aria-label={t("thread.messageIndexNav")}
                >
                  {Array.from({ length: visibleIndexCount }, (_, idx) => {
                    const isCurrent = idx === currentMsgIdx;
                    return (
                      <button
                        key={messages[idx]?.id ?? idx}
                        type="button"
                        onClick={() => handleJumpToMessage(idx)}
                        aria-current={isCurrent ? "true" : undefined}
                        aria-label={t("thread.jumpToMessage", { index: idx + 1 })}
                        title={t("thread.jumpToMessage", { index: idx + 1 })}
                        className={`min-w-[1.5rem] h-6 px-1.5 text-xs rounded-md tabular-nums transition-colors ${
                          isCurrent
                            ? "bg-accent text-white font-bold border border-accent shadow-sm ring-2 ring-accent/30"
                            : "bg-bg-secondary text-text-secondary hover:bg-bg-hover hover:text-text-primary border border-border-primary font-medium"
                        }`}
                      >
                        {idx + 1}
                      </button>
                    );
                  })}
                </div>
                {messages.length > 15 && !showAllJumpPills && (
                  <button
                    type="button"
                    onClick={() => setShowAllJumpPills(true)}
                    className="h-6 px-2 text-xs rounded-md bg-bg-secondary text-accent hover:bg-bg-hover border border-border-primary font-medium transition-colors"
                  >
                    {t("thread.showAllMessages", { count: messages.length - 15 })}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setExpandCommand((prev) => ({
                      expanded: !(prev?.expanded ?? false),
                      version: (prev?.version ?? 0) + 1,
                    }))
                  }
                  className="ml-auto inline-flex items-center gap-1 h-6 px-2 text-xs rounded-md bg-bg-secondary text-text-secondary hover:bg-bg-hover hover:text-text-primary border border-border-primary font-medium transition-colors"
                  title={allExpanded ? t("thread.collapseAll") : t("thread.expandAll")}
                >
                  {allExpanded ? <ChevronsDownUp size={13} /> : <ChevronsUpDown size={13} />}
                  <span>{allExpanded ? t("thread.collapseAll") : t("thread.expandAll")}</span>
                </button>
              </>
            ) : (
              <span className="text-xs text-text-tertiary">
                {t("thread.messagesOne", { count: messages.length })}
              </span>
            )}
          </div>
        </div>

        {/* Email Private Note */}
        {activeAccountId && (
          <ThreadNoteBanner
            accountId={activeAccountId}
            threadId={thread.id}
            noteText={threadNote}
            isEditing={isEditingNote}
            onEditingChange={setIsEditingNote}
            onNoteChange={setThreadNote}
          />
        )}

        {/* AI Summary */}
        {activeAccountId && (
          <ThreadSummary
            threadId={thread.id}
            accountId={activeAccountId}
            messages={messages}
          />
        )}

        {/* Messages */}
        <div
          ref={messagesContainerRef}
          onScroll={updateScrollNav}
          className="flex-1 overflow-y-auto relative"
        >
          <ErrorBoundary name="MessageList">
            {messages.map((msg, i) => (
              <MessageItem
                key={msg.id}
                ref={(el) => { messageRefs.current[i] = el; }}
                message={msg}
                isLast={i === messages.length - 1}
                defaultExpanded={i === defaultExpandedIdx}
                expandCommand={expandCommand}
                focused={i === focusedMsgIdx}
                blockImages={blockImages}
                senderAllowlisted={msg.from_address ? allowlistedSenders.has(msg.from_address) : false}
                isSpam={thread.labelIds.includes("SPAM")}
                isTrashView={thread.labelIds.includes("TRASH")}
                totalMessages={messages.length}
                noteText={messageNotes.get(msg.id) ?? null}
                isEditingNote={editingNoteMessageId === msg.id}
                onToggleNote={(msgId) =>
                  setEditingNoteMessageId((prev) => (prev === msgId ? null : msgId))
                }
                onEditingNoteChange={(msgId, editing) =>
                  setEditingNoteMessageId((prev) =>
                    editing ? msgId : prev === msgId ? null : prev,
                  )
                }
                onNoteChange={(msgId, note) =>
                  setMessageNotes((prev) => {
                    const next = new Map(prev);
                    if (note) next.set(msgId, note);
                    else next.delete(msgId);
                    return next;
                  })
                }
                onContextMenu={(e) => handleMessageContextMenu(e, msg)}
                onUngroup={handleUngroupMessage}
                onDeleteMessage={handleDeleteSingleMessage}
                onSelect={() => {
                  skipNextScrollRef.current = true;
                  setFocusedMsgIdx(i);
                }}
              />
            ))}
          </ErrorBoundary>

          {/* Smart Reply Suggestions */}
          {activeAccountId && messages.length > 0 && (
            <SmartReplySuggestions
              threadId={thread.id}
              accountId={activeAccountId}
              messages={messages}
              noReply={noReply}
            />
          )}

          {/* Inline Reply */}
          {activeAccountId && (
            <InlineReply
              thread={thread}
              messages={messages}
              accountId={activeAccountId}
              noReply={noReply}
              onSent={() => {
                // Reload messages after sending
                getMessagesForThread(activeAccountId, thread.id)
                  .then(setMessages)
                  .catch(console.error);
              }}
            />
          )}

          {(scrollNav.top || scrollNav.bottom) && (
            <div className="sticky bottom-3 float-right mr-4 mb-2 z-10 inline-flex items-center gap-1 rounded-full bg-bg-secondary/95 border border-border-primary shadow-md backdrop-blur px-1.5 py-1">
              {scrollNav.top && (
                <button
                  type="button"
                  onClick={() =>
                    messagesContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" })
                  }
                  title={t("thread.scrollToTop")}
                  aria-label={t("thread.scrollToTop")}
                  className="p-1.5 rounded-full text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors cursor-pointer"
                >
                  <ArrowUp size={13} />
                </button>
              )}
              {scrollNav.bottom && (
                <button
                  type="button"
                  onClick={() => {
                    const el = messagesContainerRef.current;
                    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                  }}
                  title={t("thread.scrollToBottom")}
                  aria-label={t("thread.scrollToBottom")}
                  className="p-1.5 rounded-full text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors cursor-pointer"
                >
                  <ArrowDown size={13} />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Contact sidebar — overlay at narrow widths, inline at wide */}
      {contactSidebarVisible && primarySender && activeAccountId && (
        <>
          {/* Backdrop for overlay mode (narrow widths) */}
          <div
            className="absolute inset-0 z-10 bg-black/20 @[640px]:hidden"
            onClick={toggleContactSidebar}
          />
          <div className="absolute right-0 top-0 bottom-0 z-20 shadow-xl @[640px]:relative @[640px]:z-auto @[640px]:shadow-none">
            <ContactSidebar
              email={primarySender}
              name={primarySenderName}
              accountId={activeAccountId}
              onClose={toggleContactSidebar}
            />
          </div>
        </>
      )}

      {/* Task sidebar */}
      {taskSidebarVisible && activeAccountId && (
        <TaskSidebar accountId={activeAccountId} threadId={thread.id} />
      )}

      {/* Raw message source modal */}
      {rawMessageTarget && (
        <RawMessageModal
          isOpen={true}
          onClose={() => setRawMessageTarget(null)}
          messageId={rawMessageTarget.messageId}
          accountId={rawMessageTarget.accountId}
        />
      )}

      {/* AI Task Extraction Dialog */}
      {showTaskExtract && activeAccountId && (
        <AiTaskExtractDialog
          threadId={thread.id}
          accountId={activeAccountId}
          messages={messages}
          onClose={() => setShowTaskExtract(false)}
        />
      )}
    </div>
  );
}
