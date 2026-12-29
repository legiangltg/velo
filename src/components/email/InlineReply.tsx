import { useState, useCallback, useEffect, useRef } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import { Reply, ReplyAll, Forward, Send, Maximize2, RotateCcw, X, Loader2, Baseline, Sparkles, Paperclip } from "lucide-react";
import {
  PROSE_EDITOR_CLASS,
  buildForwardQuoteHtml,
  buildReplyQuoteHtml,
  createComposerExtensions,
  insertImageFilesIntoEditor,
} from "@/components/composer/editorConfig";
import { EditorToolbar } from "@/components/composer/EditorToolbar";
import { sanitizeHtml } from "@/utils/sanitize";
import { buildReplyAllRecipients } from "@/utils/emailUtils";
import { resolveCidImagesInHtml, loadForwardAttachments } from "@/utils/quoteHydration";
import { useAccountStore } from "@/stores/accountStore";
import { useComposerStore, type ComposerAttachment } from "@/stores/composerStore";
import { readFileAsBase64 } from "@/utils/fileUtils";
import { formatFileSize } from "@/utils/fileTypeHelpers";
import { useUIStore } from "@/stores/uiStore";
import { sendEmail, archiveThread } from "@/services/emailActions";
import { buildRawEmail } from "@/utils/emailBuilder";
import { upsertContact } from "@/services/db/contacts";
import { getSetting } from "@/services/db/settings";
import { getDefaultSignature } from "@/services/db/signatures";
import {
  isAutoDraftEnabled,
  generateAutoDraft,
  regenerateAutoDraft,
  type AutoDraftMode,
} from "@/services/ai/writingStyleService";
import { isAiAvailable } from "@/services/ai/providerManager";
import { useTranslation } from "@/i18n";
import type { DbMessage } from "@/services/db/messages";
import type { Thread } from "@/stores/threadStore";

type ReplyMode = "reply" | "replyAll" | "forward";

const MAX_TOTAL_ATTACHMENT_SIZE = 24 * 1024 * 1024; // 24MB

interface InlineReplyProps {
  thread: Thread;
  messages: DbMessage[];
  accountId: string;
  noReply?: boolean;
  onSent: () => void;
}

export function InlineReply({ thread, messages, accountId, noReply, onSent }: InlineReplyProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<ReplyMode | null>(null);
  const [sending, setSending] = useState(false);
  const [signatureHtml, setSignatureHtml] = useState("");
  const [autoDraftLoading, setAutoDraftLoading] = useState(false);
  const [hasAutoDraft, setHasAutoDraft] = useState(false);
  const [autoDraftError, setAutoDraftError] = useState<string | null>(null);
  const [aiAvailable, setAiAvailable] = useState(false);
  const [showToolbar, setShowToolbar] = useState(true);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const accounts = useAccountStore((s) => s.accounts);
  const activeAccount = accounts.find((a) => a.id === accountId);
  const openComposer = useComposerStore((s) => s.openComposer);
  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragCounterRef = useRef(0);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoDraftAbortRef = useRef(false);
  const editorRef = useRef<ReturnType<typeof useEditor>>(null);

  const lastMessage = messages[messages.length - 1];

  const editor = useEditor({
    extensions: createComposerExtensions({
      placeholder: "Write your reply...",
      allowImages: true,
    }),
    content: "",
    editorProps: {
      attributes: {
        class: `${PROSE_EDITOR_CLASS} px-3.5 py-2.5 min-h-[110px] max-h-[280px] overflow-y-auto`,
      },
      handlePaste: (_view, event) => {
        const items = event.clipboardData?.items;
        if (!items) return false;
        const imageFiles: File[] = [];
        for (const item of Array.from(items)) {
          if (item.type.startsWith("image/")) {
            const file = item.getAsFile();
            if (file) imageFiles.push(file);
          }
        }
        if (imageFiles.length > 0 && insertImageFilesIntoEditor(editorRef.current, imageFiles)) {
          event.preventDefault();
          return true;
        }
        return false;
      },
    },
  });
  editorRef.current = editor;

  const loadAutoDraft = useCallback(async (draftMode: AutoDraftMode) => {
    if (!editor) return;
    autoDraftAbortRef.current = false;
    setAutoDraftLoading(true);
    try {
      const enabled = await isAutoDraftEnabled();
      if (!enabled || autoDraftAbortRef.current) return;

      const draft = await generateAutoDraft(thread.id, accountId, messages, draftMode);
      if (autoDraftAbortRef.current || !draft) return;

      // Only set content if the editor is still empty (user hasn't typed)
      if (editor.isEmpty) {
        editor.commands.setContent(draft);
        setHasAutoDraft(true);
      }
    } catch (err) {
      console.warn("Auto-draft generation failed:", err);
    } finally {
      setAutoDraftLoading(false);
    }
  }, [editor, thread.id, accountId, messages]);

  const activateMode = useCallback((newMode: ReplyMode) => {
    setMode(newMode);
    setHasAutoDraft(false);
    setAutoDraftError(null);
    autoDraftAbortRef.current = true; // Cancel any in-flight draft
    if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
    focusTimerRef.current = setTimeout(() => editor?.commands.focus(), 50);

    // Trigger auto-draft for reply/replyAll (not forward)
    if (newMode === "reply" || newMode === "replyAll") {
      loadAutoDraft(newMode);
    }
  }, [editor, loadAutoDraft]);

  // Track AI availability (reacting to Settings changes)
  useEffect(() => {
    let cancelled = false;
    const refreshAvailability = () => {
      isAiAvailable()
        .then((avail) => {
          if (!cancelled) setAiAvailable(avail);
        })
        .catch(() => {
          if (!cancelled) setAiAvailable(false);
        });
    };
    refreshAvailability();
    window.addEventListener("velo-ai-settings-changed", refreshAvailability);
    return () => {
      cancelled = true;
      window.removeEventListener("velo-ai-settings-changed", refreshAvailability);
    };
  }, []);

  // Load default signature
  useEffect(() => {
    getDefaultSignature(accountId).then((sig) => {
      if (sig) setSignatureHtml(sig.body_html);
    });
  }, [accountId]);

  // Listen for inline reply events from keyboard shortcuts
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as { mode: ReplyMode } | undefined;
      if (detail?.mode) {
        activateMode(detail.mode);
      }
    };
    window.addEventListener("velo-inline-reply", handler);
    return () => window.removeEventListener("velo-inline-reply", handler);
  }, [activateMode]);

  // Scroll into view when activated
  useEffect(() => {
    if (mode && containerRef.current) {
      containerRef.current.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [mode]);

  const getRecipients = useCallback((): { to: string[]; cc: string[] } => {
    if (!lastMessage) return { to: [], cc: [] };

    if (mode === "forward") return { to: [], cc: [] };

    const replyTo = lastMessage.reply_to ?? lastMessage.from_address;

    if (mode === "reply") {
      return { to: replyTo ? [replyTo] : [], cc: [] };
    }

    // replyAll
    return buildReplyAllRecipients({
      replyTo,
      toAddresses: lastMessage.to_addresses,
      ccAddresses: lastMessage.cc_addresses,
      selfEmails: activeAccount?.email ? [activeAccount.email] : [],
    });
  }, [lastMessage, mode, activeAccount?.email]);

  const getSubject = useCallback((): string => {
    const sub = lastMessage?.subject ?? "";
    if (mode === "forward") return sub.startsWith("Fwd:") ? sub : `Fwd: ${sub}`;
    return sub.startsWith("Re:") ? sub : `Re: ${sub}`;
  }, [lastMessage, mode]);

  const handleAddFiles = useCallback(async (files: FileList | File[]) => {
    let runningTotal = attachments.reduce((sum, a) => sum + a.size, 0);
    const added: ComposerAttachment[] = [];
    for (const file of Array.from(files)) {
      if (runningTotal + file.size > MAX_TOTAL_ATTACHMENT_SIZE) {
        console.warn("Attachment size limit exceeded (24MB)");
        break;
      }
      const content = await readFileAsBase64(file);
      runningTotal += file.size;
      added.push({
        id: crypto.randomUUID(),
        file,
        filename: file.name,
        mimeType: file.type || "application/octet-stream",
        size: file.size,
        content,
      });
    }
    if (added.length > 0) {
      setAttachments((prev) => [...prev, ...added]);
    }
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [attachments]);

  const handleRemoveAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current++;
    if (e.dataTransfer.types.includes("Files")) {
      setIsDraggingFiles(true);
    }
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDraggingFiles(false);
    }
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);

  const handleDropFiles = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = 0;
    setIsDraggingFiles(false);
    if (e.dataTransfer.files?.length) {
      await handleAddFiles(e.dataTransfer.files);
    }
  }, [handleAddFiles]);

  const handleSend = useCallback(async () => {
    if (!activeAccount || !editor || sending) return;
    const { to, cc } = getRecipients();
    if (to.length === 0 && mode !== "forward") return;

    setSending(true);
    try {
      let html = editor.getHTML();
      if (mode === "forward" && lastMessage) {
        html += buildForwardQuoteHtml(lastMessage);
      }
      if (signatureHtml) {
        html += `<div class="velo-signature" style="margin-top:16px;border-top:1px solid #e5e5e5;padding-top:12px">${sanitizeHtml(signatureHtml)}</div>`;
      }
      if (lastMessage && /\bcid:/i.test(html)) {
        html = await resolveCidImagesInHtml(accountId, lastMessage.id, html);
      }
      const forwardAttachments =
        mode === "forward" && lastMessage
          ? await loadForwardAttachments(accountId, lastMessage.id, lastMessage.body_html)
          : [];
      const combinedAttachments = [
        ...forwardAttachments.map((a) => ({
          filename: a.filename,
          mimeType: a.mimeType,
          content: a.content,
        })),
        ...attachments.map((a) => ({
          filename: a.filename,
          mimeType: a.mimeType,
          content: a.content,
        })),
      ];

      const { buildReplyHeaderValues, resolveReplyHeaders } = await import("@/utils/replyHeaders");
      const replyHeaders = lastMessage?.message_id_header
        ? buildReplyHeaderValues(lastMessage)
        : await resolveReplyHeaders(accountId, lastMessage?.id);

      const raw = buildRawEmail({
        from: activeAccount.email,
        to,
        cc: cc.length > 0 ? cc : undefined,
        subject: getSubject(),
        htmlBody: html,
        inReplyTo: replyHeaders.inReplyTo,
        references: replyHeaders.references,
        threadId: thread.id,
        attachments:
          combinedAttachments.length > 0
            ? combinedAttachments
            : undefined,
      });

      // Get undo send delay
      const delaySetting = await getSetting("undo_send_delay_seconds");
      const delay = parseInt(delaySetting ?? "5", 10) * 1000;

      const { setUndoSendVisible, setUndoSendTimer } = useComposerStore.getState();
      setUndoSendVisible(true);

      const timer = setTimeout(async () => {
        try {
          await sendEmail(accountId, raw, thread.id);

          // Send & archive: remove from inbox if enabled
          if (useUIStore.getState().sendAndArchive) {
            try { await archiveThread(accountId, thread.id, []); } catch { /* ignore */ }
          }

          // Update contacts frequency
          for (const addr of [...to, ...cc]) {
            await upsertContact(addr, null);
          }
        } catch (err) {
          console.error("Failed to send inline reply:", err);
        } finally {
          setUndoSendVisible(false);
        }
      }, delay);

      setUndoSendTimer(timer);

      // Reset state
      editor.commands.setContent("");
      setAttachments([]);
      setMode(null);
      onSent();
    } catch (err) {
      console.error("Failed to send:", err);
    } finally {
      setSending(false);
    }
  }, [activeAccount, editor, sending, getRecipients, getSubject, signatureHtml, lastMessage, thread.id, accountId, mode, attachments, onSent]);

  const handleExpandToComposer = useCallback(() => {
    if (!editor || !lastMessage) return;
    const { to, cc } = getRecipients();
    const typedHtml = editor.isEmpty ? "<p></p>" : editor.getHTML();
    const quoteHtml =
      mode === "forward"
        ? buildForwardQuoteHtml(lastMessage)
        : buildReplyQuoteHtml(lastMessage);

    openComposer({
      mode: mode === "forward" ? "forward" : mode === "replyAll" ? "replyAll" : "reply",
      to,
      cc,
      subject: getSubject(),
      bodyHtml: `${typedHtml}${quoteHtml}`,
      threadId: thread.id,
      inReplyToMessageId: lastMessage.id,
      attachments: attachments.length > 0 ? attachments : undefined,
    });

    // Reset inline state
    editor.commands.setContent("");
    setAttachments([]);
    setMode(null);
  }, [editor, lastMessage, getRecipients, getSubject, mode, thread.id, attachments, openComposer]);

  const handleGenerateManualDraft = useCallback(
    async (regenerate: boolean) => {
      if (!editor || !mode || mode === "forward") return;
      autoDraftAbortRef.current = false;
      setAutoDraftLoading(true);
      setAutoDraftError(null);
      try {
        const draft = regenerate
          ? await regenerateAutoDraft(thread.id, accountId, messages, mode)
          : await generateAutoDraft(thread.id, accountId, messages, mode);
        if (autoDraftAbortRef.current || !draft) return;
        editor.commands.setContent(draft);
        setHasAutoDraft(true);
      } catch (err) {
        console.warn("AI draft generation failed:", err);
        setAutoDraftError(t("composer.aiDraftError"));
      } finally {
        setAutoDraftLoading(false);
      }
    },
    [editor, mode, thread.id, accountId, messages, t],
  );

  const handleClearDraft = useCallback(() => {
    if (!editor) return;
    editor.commands.setContent("");
    setHasAutoDraft(false);
    setAutoDraftError(null);
    editor.commands.focus();
  }, [editor]);

  // Abort auto-draft on user typing
  useEffect(() => {
    if (!editor) return;
    const onUpdate = () => {
      if (autoDraftLoading) {
        autoDraftAbortRef.current = true;
      }
    };
    editor.on("update", onUpdate);
    return () => { editor.off("update", onUpdate); };
  }, [editor, autoDraftLoading]);

  // Cleanup focus timer on unmount
  useEffect(() => {
    return () => {
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
      autoDraftAbortRef.current = true;
    };
  }, []);

  // Handle Ctrl+Enter to send, Escape to close
  useEffect(() => {
    if (!mode) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        handleSend();
      }
      if (e.key === "Escape") {
        e.preventDefault();
        editor?.commands.setContent("");
        setAttachments([]);
        setMode(null);
        setHasAutoDraft(false);
        autoDraftAbortRef.current = true;
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [mode, handleSend, editor]);

  if (!lastMessage) return null;

  // Collapsed state — show reply buttons
  if (!mode) {
    return (
      <div ref={containerRef} className="mx-4 my-3 flex items-center gap-2">
        <button
          onClick={() => activateMode("reply")}
          disabled={noReply}
          title={noReply ? "This sender does not accept replies" : undefined}
          className="flex items-center gap-1.5 px-4 py-2 text-xs text-text-secondary border border-border-primary rounded-lg hover:bg-bg-hover hover:text-text-primary transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-text-secondary"
        >
          <Reply size={14} />
          Reply
        </button>
        <button
          onClick={() => activateMode("replyAll")}
          disabled={noReply}
          title={noReply ? "This sender does not accept replies" : undefined}
          className="flex items-center gap-1.5 px-4 py-2 text-xs text-text-secondary border border-border-primary rounded-lg hover:bg-bg-hover hover:text-text-primary transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-text-secondary"
        >
          <ReplyAll size={14} />
          Reply All
        </button>
        <button
          onClick={() => activateMode("forward")}
          className="flex items-center gap-1.5 px-4 py-2 text-xs text-text-secondary border border-border-primary rounded-lg hover:bg-bg-hover hover:text-text-primary transition-colors"
        >
          <Forward size={14} />
          Forward
        </button>
      </div>
    );
  }

  // Expanded state — editor visible
  const { to } = getRecipients();
  const modeLabel = mode === "reply" ? "Reply" : mode === "replyAll" ? "Reply All" : "Forward";

  return (
    <div
      ref={containerRef}
      data-native-context-menu
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDropFiles}
      className={`relative mx-4 my-3 border rounded-lg overflow-hidden bg-bg-primary ${
        isDraggingFiles ? "border-accent border-2" : "border-border-primary"
      }`}
    >
      {isDraggingFiles && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-accent/10 pointer-events-none">
          <span className="text-xs font-medium text-accent">{t("composer.dropToAttach")}</span>
        </div>
      )}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        aria-label={t("composer.attachFiles")}
        onChange={(e) => {
          if (e.target.files) void handleAddFiles(e.target.files);
        }}
      />
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 bg-bg-secondary border-b border-border-secondary">
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1">
            {(["reply", "replyAll", "forward"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                className={`px-2 py-1 text-[0.6875rem] rounded transition-colors ${
                  mode === m
                    ? "bg-accent/10 text-accent font-medium"
                    : "text-text-tertiary hover:text-text-primary"
                }`}
              >
                {m === "reply" ? "Reply" : m === "replyAll" ? "Reply All" : "Forward"}
              </button>
            ))}
          </div>
          {to.length > 0 && (
            <span className="text-[0.6875rem] text-text-tertiary truncate max-w-[200px]">
              to {to.join(", ")}
            </span>
          )}
        </div>
        <button
          onClick={() => {
            setAttachments([]);
            setMode(null);
          }}
          className="text-xs text-text-tertiary hover:text-text-primary transition-colors"
        >
          Cancel
        </button>
      </div>

      {/* Formatting toolbar */}
      {showToolbar && <EditorToolbar editor={editor} compact />}

      {/* Editor */}
      <div className="relative">
        <EditorContent editor={editor} />
        {signatureHtml && (
          <div
            className="prose prose-sm max-w-none px-3.5 py-2 border-t border-border-secondary text-xs text-text-primary overflow-x-auto"
            dangerouslySetInnerHTML={{ __html: sanitizeHtml(signatureHtml) }}
          />
        )}
        {autoDraftLoading && (
          <div className="absolute inset-0 flex items-center justify-center bg-bg-primary/60 backdrop-blur-[1px]">
            <div className="flex items-center gap-2 text-xs text-text-secondary">
              <Loader2 size={14} className="animate-spin" />
              {t("composer.aiDrafting")}
            </div>
          </div>
        )}
      </div>

      {/* Attachments */}
      {attachments.length > 0 && (
        <div className="px-3 py-2 border-t border-border-secondary bg-bg-secondary/40 flex items-center gap-2 flex-wrap">
          {attachments.map((att) => (
            <div
              key={att.id}
              className="flex items-center gap-1.5 bg-bg-secondary border border-border-secondary rounded-md px-2 py-1 text-xs"
            >
              <span className="text-text-primary truncate max-w-[160px]">{att.filename}</span>
              <span className="text-text-tertiary">{formatFileSize(att.size)}</span>
              <button
                type="button"
                onClick={() => handleRemoveAttachment(att.id)}
                className="text-text-tertiary hover:text-text-primary"
                aria-label={`${t("common.remove")} ${att.filename}`}
              >
                <X size={12} />
              </button>
            </div>
          ))}
          <span className="text-xs text-text-tertiary">
            {t("composer.totalSize", {
              size: formatFileSize(attachments.reduce((sum, a) => sum + a.size, 0)),
            })}
          </span>
        </div>
      )}

      {/* Footer */}
      <div className="flex items-center justify-between px-3 py-2 border-t border-border-secondary bg-bg-secondary">
        <div className="flex items-center gap-1 flex-wrap">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title={t("composer.attachFiles")}
            className="flex items-center gap-1 px-2 py-1 text-xs text-text-tertiary hover:text-text-primary transition-colors"
          >
            <Paperclip size={12} />
            <span>{t("composer.attach")}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowToolbar((v) => !v)}
            title={showToolbar ? "Hide formatting" : "Show formatting"}
            className={`flex items-center gap-1 px-2 py-1 text-xs rounded transition-colors ${
              showToolbar
                ? "bg-accent/10 text-accent"
                : "text-text-tertiary hover:text-text-primary"
            }`}
          >
            <Baseline size={12} />
            Format
          </button>
          <button
            onClick={handleExpandToComposer}
            title="Expand to full composer"
            className="flex items-center gap-1.5 px-2 py-1 text-xs text-text-tertiary hover:text-text-primary transition-colors"
          >
            <Maximize2 size={12} />
            Expand
          </button>
          {aiAvailable && mode !== "forward" && !hasAutoDraft && (
            <button
              type="button"
              onClick={() => handleGenerateManualDraft(false)}
              disabled={autoDraftLoading}
              title={t("composer.aiDraftReply")}
              className="flex items-center gap-1 px-2 py-1 text-xs text-accent hover:bg-accent/10 rounded transition-colors disabled:opacity-50"
            >
              {autoDraftLoading ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />}
              {t("composer.aiDraftReply")}
            </button>
          )}
          {hasAutoDraft && mode !== "forward" && (
            <>
              <button
                type="button"
                onClick={() => handleGenerateManualDraft(true)}
                disabled={autoDraftLoading}
                title={t("composer.aiRegenerateDraft")}
                className="flex items-center gap-1 px-2 py-1 text-xs text-text-tertiary hover:text-accent transition-colors disabled:opacity-50"
              >
                <RotateCcw size={11} />
                {t("composer.aiRegenerateDraft")}
              </button>
              <button
                type="button"
                onClick={handleClearDraft}
                title="Clear AI draft"
                className="flex items-center gap-1 px-2 py-1 text-xs text-text-tertiary hover:text-danger transition-colors"
              >
                <X size={11} />
                Clear
              </button>
            </>
          )}
          {autoDraftError && (
            <span className="text-xs text-danger ml-1">{autoDraftError}</span>
          )}
        </div>
        <button
          onClick={handleSend}
          disabled={sending || (to.length === 0 && mode !== "forward")}
          className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Send size={12} />
          {modeLabel}
        </button>
      </div>
    </div>
  );
}
