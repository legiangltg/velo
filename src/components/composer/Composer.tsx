import { useCallback, useEffect, useRef, useState } from "react";
import { CSSTransition } from "react-transition-group";
import { useEditor, EditorContent } from "@tiptap/react";
import { Clock, Maximize2, Minimize2, Minus, ExternalLink, Trash2, Sparkles, Loader2, X, ChevronDown, ChevronUp, AlertTriangle } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { AddressInput, type DraggedAddressPayload } from "./AddressInput";
import { EditorToolbar } from "./EditorToolbar";
import {
  PROSE_EDITOR_CLASS,
  createComposerExtensions,
  insertImageFilesIntoEditor,
  mergeReplyDraftHtml,
} from "./editorConfig";
import { AiAssistPanel } from "./AiAssistPanel";
import { AttachmentPicker } from "./AttachmentPicker";
import { ScheduleSendDialog } from "./ScheduleSendDialog";
import { SignatureSelector } from "./SignatureSelector";
import { TemplatePicker } from "./TemplatePicker";
import { FromSelector } from "./FromSelector";
import { useComposerStore } from "@/stores/composerStore";
import { useActionToastStore } from "@/stores/actionToastStore";
import { useAccountStore } from "@/stores/accountStore";
import { useUIStore } from "@/stores/uiStore";
import { sendEmail, archiveThread, deleteDraft as deleteDraftAction, permanentDeleteThread } from "@/services/emailActions";
import { buildRawEmail } from "@/utils/emailBuilder";
import { upsertContact } from "@/services/db/contacts";
import { getSetting } from "@/services/db/settings";
import { insertScheduledEmail } from "@/services/db/scheduledEmails";
import { getDefaultSignature } from "@/services/db/signatures";
import { getAliasesForAccount, mapDbAlias, type SendAsAlias } from "@/services/db/sendAsAliases";
import { resolveFromAddress } from "@/utils/resolveFromAddress";
import { excludeSelfFromAddressArray } from "@/utils/emailUtils";
import { startAutoSave, stopAutoSave } from "@/services/composer/draftAutoSave";
import { getTemplatesForAccount, type DbTemplate } from "@/services/db/templates";
import { getMessagesForThread, type DbMessage } from "@/services/db/messages";
import { getAttachmentsForMessage } from "@/services/db/attachments";
import { isAiAvailable } from "@/services/ai/providerManager";
import { generateAutoDraft, regenerateAutoDraft } from "@/services/ai/writingStyleService";
import { readFileAsBase64 } from "@/utils/fileUtils";
import { resolveCidImagesInHtml, loadForwardAttachments } from "@/utils/quoteHydration";
import { interpolateVariables } from "@/utils/templateVariables";
import { sanitizeHtml } from "@/utils/sanitize";
import { useTranslation } from "@/i18n";

export function Composer() {
  const { t } = useTranslation();
  // Individual selectors — only re-render when each specific value changes
  const isOpen = useComposerStore((s) => s.isOpen);
  const mode = useComposerStore((s) => s.mode);
  const to = useComposerStore((s) => s.to);
  const cc = useComposerStore((s) => s.cc);
  const bcc = useComposerStore((s) => s.bcc);
  const subject = useComposerStore((s) => s.subject);
  const showCcBcc = useComposerStore((s) => s.showCcBcc);
  const fromEmail = useComposerStore((s) => s.fromEmail);
  const viewMode = useComposerStore((s) => s.viewMode);
  const isMinimized = useComposerStore((s) => s.isMinimized ?? false);
  const signatureHtml = useComposerStore((s) => s.signatureHtml);
  const isSaving = useComposerStore((s) => s.isSaving);
  const lastSavedAt = useComposerStore((s) => s.lastSavedAt);
  // Note: bodyHtml intentionally NOT subscribed — TipTap manages its own editor state.
  // Subscribing would cause full re-renders on every keystroke.
  const closeComposer = useComposerStore((s) => s.closeComposer);
  const setTo = useComposerStore((s) => s.setTo);
  const setCc = useComposerStore((s) => s.setCc);
  const setBcc = useComposerStore((s) => s.setBcc);
  const setSubject = useComposerStore((s) => s.setSubject);
  const setShowCcBcc = useComposerStore((s) => s.setShowCcBcc);
  const setFromEmail = useComposerStore((s) => s.setFromEmail);
  const setViewMode = useComposerStore((s) => s.setViewMode);
  const setIsMinimized = useComposerStore((s) => s.setIsMinimized);
  const addAttachment = useComposerStore((s) => s.addAttachment);

  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const accounts = useAccountStore((s) => s.accounts);
  const activeAccount = accounts.find((a) => a.id === activeAccountId);
  const sendingRef = useRef(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const [showAiAssist, setShowAiAssist] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isDeletingDraft, setIsDeletingDraft] = useState(false);
  const [aliases, setAliases] = useState<SendAsAlias[]>([]);
  const [aiAvailable, setAiAvailable] = useState(false);
  const [threadMessages, setThreadMessages] = useState<DbMessage[]>([]);
  const [aiDraftLoading, setAiDraftLoading] = useState(false);
  const [hasAiDraft, setHasAiDraft] = useState(false);
  const [aiDraftError, setAiDraftError] = useState<string | null>(null);
  const [draggedAddress, setDraggedAddress] = useState<DraggedAddressPayload | null>(null);
  const [signatureCollapsed, setSignatureCollapsed] = useState(false);
  const [sendWarning, setSendWarning] = useState<{ missingAttachment: boolean; missingSubject: boolean } | null>(null);
  const autoExpandedCcBccForDragRef = useRef(false);
  const templateShortcutsRef = useRef<DbTemplate[]>([]);
  const dragCounterRef = useRef(0);
  const overlayRef = useRef<HTMLDivElement | null>(null);

  const draftId = useComposerStore((s) => s.draftId);
  const sessionNonce = useComposerStore((s) => s.sessionNonce);
  const threadId = useComposerStore((s) => s.threadId);
  const inReplyToMessageId = useComposerStore((s) => s.inReplyToMessageId);
  const prevSessionKeyRef = useRef<string | null>(null);
  const hydratedMediaKeyRef = useRef<string | null>(null);
  const editorRef = useRef<ReturnType<typeof useEditor>>(null);

  const editor = useEditor({
    extensions: createComposerExtensions({
      placeholder: "Write your message...",
      allowImages: true,
    }),
    content: useComposerStore.getState().bodyHtml,
    onUpdate: ({ editor: ed }) => {
      useComposerStore.getState().setBodyHtml(ed.getHTML());

      // Check for template shortcut triggers
      const templates = templateShortcutsRef.current;
      if (templates.length === 0) return;

      const text = ed.state.doc.textContent;
      for (const tmpl of templates) {
        if (!tmpl.shortcut) continue;
        if (text.endsWith(tmpl.shortcut)) {
          // Delete the shortcut text and insert template body with variables resolved
          const { from } = ed.state.selection;
          const deleteFrom = from - tmpl.shortcut.length;
          if (deleteFrom >= 0) {
            const state = useComposerStore.getState();
            const account = useAccountStore.getState().accounts.find(
              (a) => a.id === useAccountStore.getState().activeAccountId,
            );
            interpolateVariables(tmpl.body_html, {
              recipientEmail: state.to[0],
              senderEmail: account?.email,
              senderName: account?.displayName ?? undefined,
              subject: state.subject || undefined,
            }).then((resolved) => {
              ed.chain()
                .deleteRange({ from: deleteFrom, to: from })
                .insertContent(resolved)
                .run();
            });
            if (tmpl.subject && !state.subject) {
              setSubject(tmpl.subject);
            }
          }
          break;
        }
      }
    },
    editorProps: {
      attributes: {
        class: `${PROSE_EDITOR_CLASS} px-5 py-3.5 min-h-[240px]`,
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
      handleDrop: (_view, event) => {
        // Prevent TipTap from handling file drops as inline content.
        // Returning true stops TipTap's Image extension from intercepting the drop,
        // allowing the event to bubble up to the composer's onDrop for attachment handling.
        if (event.dataTransfer?.files?.length) {
          return true;
        }
        return false;
      },
    },
  });
  editorRef.current = editor;

  // Sync store bodyHtml into the persistent TipTap instance whenever Composer opens or switches session
  useEffect(() => {
    if (!editor) return;
    if (!isOpen) {
      if (prevSessionKeyRef.current !== null) {
        prevSessionKeyRef.current = null;
        hydratedMediaKeyRef.current = null;
        editor.commands.setContent("", { emitUpdate: false });
        setShowSchedule(false);
        setShowAiAssist(false);
        setHasAiDraft(false);
        setAiDraftLoading(false);
        setAiDraftError(null);
        setThreadMessages([]);
      }
      return;
    }

    // Key on sessionNonce (incremented only in openComposer) rather than draftId so
    // background auto-save calling setDraftId does not steal focus from To/Cc/Subject inputs.
    const sessionKey = `${mode}:${sessionNonce ?? 0}:${inReplyToMessageId ?? ""}:${threadId ?? ""}`;
    if (prevSessionKeyRef.current !== sessionKey) {
      prevSessionKeyRef.current = sessionKey;
      setHasAiDraft(false);
      setAiDraftError(null);
      const initialBody = useComposerStore.getState().bodyHtml ?? "";
      editor.commands.setContent(initialBody, { emitUpdate: false });
      const timer = setTimeout(() => {
        editor.commands.focus("start");
      }, 40);
      return () => clearTimeout(timer);
    }
  }, [editor, isOpen, mode, sessionNonce, inReplyToMessageId, threadId]);

  // Track AI availability when composer opens or AI settings change
  useEffect(() => {
    if (!isOpen) return;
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
  }, [isOpen]);

  // Load thread messages in reply modes for AI Draft Reply & AI Assist
  useEffect(() => {
    if (!isOpen || !activeAccountId || !threadId || (mode !== "reply" && mode !== "replyAll")) {
      setThreadMessages([]);
      return;
    }
    let cancelled = false;
    getMessagesForThread(activeAccountId, threadId)
      .then((msgs) => {
        if (!cancelled) setThreadMessages(msgs);
      })
      .catch(() => {
        if (!cancelled) setThreadMessages([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, activeAccountId, threadId, mode]);

  // Hydrate inline cid: images in quoted/forwarded HTML and attach original files when forwarding
  useEffect(() => {
    if (
      !isOpen ||
      !activeAccountId ||
      !inReplyToMessageId ||
      (mode !== "reply" && mode !== "replyAll" && mode !== "forward")
    ) {
      return;
    }
    const sessionKey = `${mode}:${sessionNonce ?? 0}:${inReplyToMessageId}:${threadId ?? ""}`;
    if (hydratedMediaKeyRef.current === sessionKey) return;
    hydratedMediaKeyRef.current = sessionKey;

    let cancelled = false;

    (async () => {
      try {
        const msgAttachments = await getAttachmentsForMessage(activeAccountId, inReplyToMessageId);
        if (cancelled || msgAttachments.length === 0) return;

        const currentHtml = editorRef.current?.getHTML() || useComposerStore.getState().bodyHtml || "";
        if (/\bcid:/i.test(currentHtml)) {
          const resolvedHtml = await resolveCidImagesInHtml(
            activeAccountId,
            inReplyToMessageId,
            currentHtml,
            msgAttachments,
          );
          if (!cancelled && resolvedHtml !== currentHtml) {
            useComposerStore.getState().setBodyHtml(resolvedHtml);
            editorRef.current?.commands.setContent(resolvedHtml, { emitUpdate: false });
          }
        }

        if (mode === "forward" && useComposerStore.getState().attachments.length === 0) {
          const fwdAtts = await loadForwardAttachments(
            activeAccountId,
            inReplyToMessageId,
            currentHtml,
            msgAttachments,
          );
          if (cancelled) return;
          for (const att of fwdAtts) {
            const file = new File(
              [att.bytes as unknown as BlobPart],
              att.filename,
              { type: att.mimeType },
            );
            addAttachment({
              id: crypto.randomUUID(),
              file,
              filename: att.filename,
              mimeType: att.mimeType,
              size: att.size,
              content: att.content,
            });
          }
        }
      } catch {
        // Non-critical: allow user to continue composing even if hydration fails
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isOpen, activeAccountId, inReplyToMessageId, mode, sessionNonce, threadId, addAttachment]);

  // Load signature, aliases, and templates in parallel when composer opens
  useEffect(() => {
    if (!isOpen || !activeAccountId) return;
    let cancelled = false;

    Promise.all([
      getDefaultSignature(activeAccountId),
      getAliasesForAccount(activeAccountId),
      getTemplatesForAccount(activeAccountId),
    ]).then(([sig, dbAliases, templates]) => {
      if (cancelled) return;
      const store = useComposerStore.getState();

      // Signature
      if (sig) {
        store.setSignatureHtml(sig.body_html);
        store.setSignatureId(sig.id);
      }

      // Aliases + fromEmail resolution
      const mapped = dbAliases.map(mapDbAlias);
      setAliases(mapped);
      if (!store.fromEmail && mapped.length > 0) {
        if (store.mode === "reply" || store.mode === "replyAll" || store.mode === "forward") {
          const resolved = resolveFromAddress(mapped, store.to.join(", "), store.cc.join(", "));
          if (resolved) store.setFromEmail(resolved.email);
        } else {
          const defaultAlias = mapped.find((a) => a.isDefault) ?? mapped.find((a) => a.isPrimary) ?? mapped[0];
          if (defaultAlias) store.setFromEmail(defaultAlias.email);
        }
      }
      if (store.mode === "replyAll" && mapped.length > 0) {
        const selfAliasEmails = mapped.map((a) => a.email);
        const filteredTo = excludeSelfFromAddressArray(store.to, selfAliasEmails);
        const filteredCc = excludeSelfFromAddressArray(store.cc, selfAliasEmails);
        if (filteredTo.length > 0 || filteredCc.length > 0) {
          if (filteredTo.length !== store.to.length) store.setTo(filteredTo);
          if (filteredCc.length !== store.cc.length) store.setCc(filteredCc);
        }
      }

      // Templates
      templateShortcutsRef.current = templates.filter((t) => t.shortcut);
    });

    return () => { cancelled = true; };
  }, [isOpen, activeAccountId]);

  // Start/stop draft auto-save
  useEffect(() => {
    if (!isOpen || !activeAccountId) return;
    startAutoSave(activeAccountId);
    return () => { stopAutoSave(); };
  }, [isOpen, activeAccountId]);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current++;
    if (e.dataTransfer.types.includes("Files")) {
      setIsDragging(true);
    }
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current--;
    if (dragCounterRef.current === 0) {
      setIsDragging(false);
    }
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = 0;
    setIsDragging(false);

    const files = e.dataTransfer.files;
    if (!files || files.length === 0) return;

    for (const file of Array.from(files)) {
      const content = await readFileAsBase64(file);
      addAttachment({
        id: crypto.randomUUID(),
        file,
        filename: file.name,
        mimeType: file.type || "application/octet-stream",
        size: file.size,
        content,
      });
    }
  }, [addAttachment]);

  const getFullHtml = useCallback(() => {
    const editorHtml = editor?.getHTML() ?? "";
    if (!signatureHtml) return editorHtml;
    return `${editorHtml}<div class="velo-signature" style="margin-top:16px;border-top:1px solid #e5e5e5;padding-top:12px">${sanitizeHtml(signatureHtml)}</div>`;
  }, [editor, signatureHtml]);

  const detectComposerSendWarnings = useCallback(
    (editorHtml: string, currentSubject: string, attachmentCount: number) => {
      // Parse DOM so nested <blockquote> and wrapper divs are stripped completely
      let withoutQuotes = "";
      if (typeof DOMParser !== "undefined") {
        const doc = new DOMParser().parseFromString(editorHtml, "text/html");
        doc.querySelectorAll(
          "blockquote, .velo-quote, .velo-signature, .gmail_quote, .gmail_quote_container, .yahoo_quoted",
        ).forEach((el) => el.remove());
        withoutQuotes = doc.body.textContent ?? "";
      } else {
        withoutQuotes = editorHtml.replace(/<[^>]+>/g, " ");
      }

      // Also exclude forwarded message bodies appended after the forward divider
      const forwardMarkerIdx = withoutQuotes.search(/-{5,}\s*Forwarded message\s*-{5,}/i);
      if (forwardMarkerIdx >= 0) {
        withoutQuotes = withoutQuotes.slice(0, forwardMarkerIdx);
      }

      withoutQuotes = withoutQuotes.replace(/\s+/g, " ").trim();

      const mentionsAttachment =
        /(?:^|[\s,.;:!?()[\]"'])(?:attach(?:ed|ment|ing|ments)?|đính\s*kèm|gửi\s*kèm|tệp\s*đính\s*kèm|file\s*đính\s*kèm)(?=$|[\s,.;:!?()[\]"'])/i.test(
          withoutQuotes,
        );

      return {
        missingAttachment: attachmentCount === 0 && mentionsAttachment,
        missingSubject: currentSubject.trim().length === 0,
      };
    },
    [],
  );

  const performSend = useCallback(async () => {
    if (!activeAccountId || !activeAccount || sendingRef.current) return;
    const state = useComposerStore.getState();
    if (state.to.length === 0) {
      useActionToastStore.getState().showNotice(t("composer.recipientRequired"));
      return;
    }

    sendingRef.current = true;
    stopAutoSave();

    let html = getFullHtml();
    if (state.inReplyToMessageId && /\bcid:/i.test(html)) {
      html = await resolveCidImagesInHtml(activeAccountId, state.inReplyToMessageId, html);
    }
    const senderEmail = state.fromEmail ?? activeAccount.email;
    const { resolveReplyHeaders } = await import("@/utils/replyHeaders");
    const { inReplyTo, references } = await resolveReplyHeaders(
      activeAccountId,
      state.inReplyToMessageId,
    );
    const raw = buildRawEmail({
      from: senderEmail,
      to: state.to,
      cc: state.cc.length > 0 ? state.cc : undefined,
      bcc: state.bcc.length > 0 ? state.bcc : undefined,
      subject: state.subject,
      htmlBody: html,
      inReplyTo,
      references,
      threadId: state.threadId ?? undefined,
      attachments: state.attachments.length > 0
        ? state.attachments.map((a) => ({
            filename: a.filename,
            mimeType: a.mimeType,
            content: a.content,
          }))
        : undefined,
    });

    // Get undo send delay
    const delaySetting = await getSetting("undo_send_delay_seconds");
    const delay = parseInt(delaySetting ?? "5", 10) * 1000;
    const currentDraftId = state.draftId;

    // Show undo send UI
    state.setUndoSendVisible(true);

    const timer = setTimeout(async () => {
      try {
        await sendEmail(activeAccountId, raw, state.threadId ?? undefined);

        // Delete draft if it was saved
        if (currentDraftId) {
          try { await deleteDraftAction(activeAccountId, currentDraftId, state.threadId ?? undefined); } catch { /* ignore */ }
        }

        // Send & archive: remove from inbox if replying to a thread
        if (useUIStore.getState().sendAndArchive && state.threadId) {
          try { await archiveThread(activeAccountId, state.threadId, []); } catch { /* ignore */ }
        }

        // Update contacts frequency
        for (const addr of [...state.to, ...state.cc, ...state.bcc]) {
          await upsertContact(addr, null);
        }
      } catch (err) {
        console.error("Failed to send email:", err);
      } finally {
        useComposerStore.getState().setUndoSendVisible(false);
        sendingRef.current = false;
      }
    }, delay);

    state.setUndoSendTimer(timer);
    closeComposer();
  }, [activeAccountId, activeAccount, closeComposer, getFullHtml]);

  const handleSend = useCallback(async () => {
    if (!activeAccountId || !activeAccount || sendingRef.current) return;
    const state = useComposerStore.getState();
    if (state.to.length === 0) {
      useActionToastStore.getState().showNotice(t("composer.recipientRequired"));
      return;
    }

    const warnings = detectComposerSendWarnings(
      editor?.getHTML() ?? "",
      state.subject,
      state.attachments.length,
    );
    if (warnings.missingAttachment || warnings.missingSubject) {
      setSendWarning(warnings);
      return;
    }

    await performSend();
  }, [activeAccountId, activeAccount, editor, detectComposerSendWarnings, performSend, t]);

  // Ctrl+Enter / Cmd+Enter to send when composer is open
  useEffect(() => {
    if (!isOpen || showSchedule) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        handleSend();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, showSchedule, handleSend]);

  const handleSchedule = useCallback(async (scheduledAt: number) => {
    if (!activeAccountId || !activeAccount) return;
    const state = useComposerStore.getState();
    if (state.to.length === 0) return;

    const html = getFullHtml();

    const attachmentData = state.attachments.length > 0
      ? JSON.stringify(state.attachments.map((a) => ({
          filename: a.filename,
          mimeType: a.mimeType,
          content: a.content,
        })))
      : null;

    await insertScheduledEmail({
      accountId: activeAccountId,
      toAddresses: state.to.join(", "),
      ccAddresses: state.cc.length > 0 ? state.cc.join(", ") : null,
      bccAddresses: state.bcc.length > 0 ? state.bcc.join(", ") : null,
      subject: state.subject,
      bodyHtml: html,
      replyToMessageId: state.inReplyToMessageId,
      threadId: state.threadId,
      scheduledAt,
      signatureId: null,
    });

    // Store attachment data if present
    if (attachmentData) {
      // The insertScheduledEmail doesn't have an attachmentPaths param,
      // so we update it separately via the existing column
      const { getDb } = await import("@/services/db/connection");
      const db = await getDb();
      // Get the most recently inserted scheduled email for this account
      const rows = await db.select<{ id: string }[]>(
        "SELECT id FROM scheduled_emails WHERE account_id = $1 ORDER BY created_at DESC LIMIT 1",
        [activeAccountId],
      );
      if (rows[0]) {
        await db.execute(
          "UPDATE scheduled_emails SET attachment_paths = $1 WHERE id = $2",
          [attachmentData, rows[0].id],
        );
      }
    }

    stopAutoSave();
    // Delete the draft if exists
    if (state.draftId) {
      try {
        await deleteDraftAction(activeAccountId, state.draftId, state.threadId ?? undefined);
      } catch { /* ignore */ }
    }

    setShowSchedule(false);
    closeComposer();
  }, [activeAccountId, activeAccount, closeComposer, getFullHtml]);

  const handleDiscard = useCallback(async () => {
    stopAutoSave();
    // Delete the draft if it was saved
    const state = useComposerStore.getState();
    if (state.draftId && activeAccountId) {
      try {
        await deleteDraftAction(activeAccountId, state.draftId, state.threadId ?? undefined);
      } catch { /* ignore */ }
    }
    closeComposer();
  }, [activeAccountId, closeComposer]);

  const handleDeleteDraft = useCallback(async () => {
    if (isDeletingDraft) return;
    setIsDeletingDraft(true);
    stopAutoSave();
    const state = useComposerStore.getState();
    try {
      if (state.draftId && activeAccountId && !state.draftId.startsWith("imap-draft-")) {
        await deleteDraftAction(activeAccountId, state.draftId, state.threadId ?? undefined);
      } else if (state.mode === "new" && state.threadId && activeAccountId) {
        await permanentDeleteThread(activeAccountId, state.threadId, []);
      } else if (state.draftId && activeAccountId) {
        await deleteDraftAction(activeAccountId, state.draftId, state.threadId ?? undefined);
      }
    } catch {
      /* ignore */
    } finally {
      setIsDeletingDraft(false);
    }
    closeComposer();
  }, [activeAccountId, closeComposer, isDeletingDraft]);

  const handleAiDraftReply = useCallback(async () => {
    if (
      !editor ||
      !activeAccountId ||
      !threadId ||
      (mode !== "reply" && mode !== "replyAll") ||
      aiDraftLoading
    ) {
      return;
    }
    setAiDraftLoading(true);
    setAiDraftError(null);
    try {
      const msgs =
        threadMessages.length > 0
          ? threadMessages
          : await getMessagesForThread(activeAccountId, threadId);
      if (msgs.length === 0) {
        setAiDraftError(t("composer.aiDraftError"));
        return;
      }
      const draft = hasAiDraft
        ? await regenerateAutoDraft(threadId, activeAccountId, msgs, mode)
        : await generateAutoDraft(threadId, activeAccountId, msgs, mode);
      if (!draft) return;

      const merged = mergeReplyDraftHtml(editor.getHTML(), draft);
      editor.commands.setContent(merged);
      useComposerStore.getState().setBodyHtml(editor.getHTML());
      editor.commands.focus("start");
      setHasAiDraft(true);
    } catch (err) {
      console.warn("Composer AI draft reply failed:", err);
      setAiDraftError(t("composer.aiDraftError"));
    } finally {
      setAiDraftLoading(false);
    }
  }, [editor, activeAccountId, threadId, mode, aiDraftLoading, threadMessages, hasAiDraft, t]);

  const handleAddressDragStart = useCallback(
    (payload: DraggedAddressPayload) => {
      setDraggedAddress(payload);
      if (!showCcBcc) {
        autoExpandedCcBccForDragRef.current = true;
        setShowCcBcc(true);
      } else {
        autoExpandedCcBccForDragRef.current = false;
      }
    },
    [showCcBcc, setShowCcBcc],
  );

  const handleAddressDragEnd = useCallback(() => {
    setDraggedAddress(null);
    if (autoExpandedCcBccForDragRef.current) {
      autoExpandedCcBccForDragRef.current = false;
      const latest = useComposerStore.getState();
      if (latest.cc.length === 0 && latest.bcc.length === 0) {
        setShowCcBcc(false);
      }
    }
  }, [setShowCcBcc]);

  const handleDropAddress = useCallback(
    (payload: DraggedAddressPayload, targetField: string, targetIndex?: number) => {
      type AddressField = "to" | "cc" | "bcc";
      const isValidField = (f: string): f is AddressField =>
        f === "to" || f === "cc" || f === "bcc";
      if (!isValidField(payload.field) || !isValidField(targetField)) return;

      const latest = useComposerStore.getState();
      const lists: Record<AddressField, string[]> = {
        to: [...latest.to],
        cc: [...latest.cc],
        bcc: [...latest.bcc],
      };

      const sourceList = lists[payload.field];
      const removeIdx =
        sourceList[payload.index] === payload.address
          ? payload.index
          : sourceList.indexOf(payload.address);
      if (removeIdx === -1) return;

      const [moved] = sourceList.splice(removeIdx, 1);
      if (!moved) return;

      const targetList = lists[targetField];
      const existingIdx = targetList.indexOf(moved);

      if (payload.field === targetField) {
        const insertAt =
          targetIndex !== undefined
            ? targetIndex > removeIdx
              ? targetIndex - 1
              : targetIndex
            : targetList.length;
        targetList.splice(Math.max(0, Math.min(insertAt, targetList.length)), 0, moved);
      } else if (existingIdx === -1) {
        const insertAt = targetIndex !== undefined ? targetIndex : targetList.length;
        targetList.splice(Math.max(0, Math.min(insertAt, targetList.length)), 0, moved);
      }

      if (payload.field === "to" || targetField === "to") setTo(lists.to);
      if (payload.field === "cc" || targetField === "cc") setCc(lists.cc);
      if (payload.field === "bcc" || targetField === "bcc") setBcc(lists.bcc);

      setDraggedAddress(null);
      if (targetField === "cc" || targetField === "bcc") {
        autoExpandedCcBccForDragRef.current = false;
      }
    },
    [setTo, setCc, setBcc],
  );

  const handlePopOutComposer = useCallback(async () => {
    try {
      const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      const state = useComposerStore.getState();
      const params = new URLSearchParams();
      params.set("compose", "true");
      params.set("mode", state.mode);
      if (state.to.length > 0) params.set("to", state.to.join(","));
      if (state.cc.length > 0) params.set("cc", state.cc.join(","));
      if (state.bcc.length > 0) params.set("bcc", state.bcc.join(","));
      if (state.subject) params.set("subject", state.subject);
      if (state.threadId) params.set("threadId", state.threadId);
      if (state.inReplyToMessageId) params.set("inReplyToMessageId", state.inReplyToMessageId);
      if (state.draftId) params.set("draftId", state.draftId);
      if (state.fromEmail) params.set("fromEmail", state.fromEmail);
      // Encode body as base64 to safely pass HTML
      const bodyHtml = editor?.getHTML() ?? "";
      if (bodyHtml) params.set("body", btoa(unescape(encodeURIComponent(bodyHtml))));

      const windowLabel = `compose-${Date.now()}`;
      const existing = await WebviewWindow.getByLabel(windowLabel);
      if (existing) {
        await existing.setFocus();
        return;
      }

      new WebviewWindow(windowLabel, {
        url: `index.html?${params.toString()}`,
        title: state.subject || "New Message",
        width: 700,
        height: 650,
        center: true,
      });

      stopAutoSave();
      closeComposer();
    } catch (err) {
      console.error("Failed to pop out composer:", err);
    }
  }, [editor, closeComposer]);

  const isFullpage = viewMode === "fullpage";

  const modeLabel =
    mode === "reply"
      ? t("composer.replyTitle")
      : mode === "replyAll"
        ? t("composer.replyAllTitle")
        : mode === "forward"
          ? t("composer.forwardTitle")
          : t("composer.newMessage");

  const savedLabel = isSaving
    ? t("composer.savingDraft")
    : lastSavedAt
      ? t("composer.draftSaved")
      : null;

  const showFullpageBackdrop = isFullpage && !isMinimized;

  return (
    <CSSTransition nodeRef={overlayRef} in={isOpen} timeout={200} classNames="slide-up" unmountOnExit>
    <div
      ref={overlayRef}
      data-testid="composer-overlay"
      className={`fixed inset-0 z-50 flex pointer-events-none ${
        isMinimized
          ? "items-end justify-end pr-6 pb-0"
          : isFullpage
            ? "items-stretch justify-center p-4"
            : "items-end justify-center pb-4"
      }`}
    >
      {/* Backdrop only for fullpage mode; never closes composer or blocks interaction in modal/minimized mode */}
      {showFullpageBackdrop && (
        <div
          data-testid="composer-backdrop"
          className="absolute inset-0 pointer-events-auto backdrop-animate"
        />
      )}

      {/* Composer window */}
      <div
        data-testid="composer-panel"
        data-native-context-menu
        className={`relative bg-bg-primary border rounded-lg glass-modal pointer-events-auto flex flex-col slide-up-panel shadow-2xl ${
          isMinimized
            ? "w-80 rounded-b-none border-b-0"
            : isFullpage
              ? "w-full h-full max-w-5xl"
              : "w-full max-w-3xl h-[min(78vh,680px)]"
        } ${isDragging ? "border-accent border-2" : "border-border-primary"}`}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        {isDragging && !isMinimized && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-accent/10 rounded-lg pointer-events-none">
            <span className="text-sm font-medium text-accent">{t("composer.dropToAttach")}</span>
          </div>
        )}

        {/* Header */}
        <div
          className={`flex items-center justify-between px-4 py-2.5 bg-bg-secondary rounded-t-lg ${
            isMinimized ? "cursor-pointer" : "border-b border-border-primary"
          }`}
          onClick={() => {
            if (isMinimized) setIsMinimized(false);
          }}
        >
          <span className="text-sm font-medium text-text-primary truncate pr-2">
            {isMinimized ? (subject.trim() || modeLabel) : modeLabel}
          </span>
          <div
            className="flex items-center gap-1 shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setIsMinimized(!isMinimized)}
              className="text-text-tertiary hover:text-text-primary p-1 rounded transition-colors"
              title={isMinimized ? t("composer.restore") : t("composer.minimize")}
              aria-label={isMinimized ? t("composer.restore") : t("composer.minimize")}
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              onClick={() => {
                if (isMinimized) {
                  setIsMinimized(false);
                  setViewMode("fullpage");
                } else {
                  setViewMode(isFullpage ? "modal" : "fullpage");
                }
              }}
              className="text-text-tertiary hover:text-text-primary p-1 rounded transition-colors"
              title={isFullpage && !isMinimized ? t("composer.collapse") : t("composer.expand")}
            >
              {isFullpage && !isMinimized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
            <button
              type="button"
              onClick={handlePopOutComposer}
              className="text-text-tertiary hover:text-text-primary p-1 rounded transition-colors"
              title={t("action.popOut")}
            >
              <ExternalLink size={14} />
            </button>
            <button
              type="button"
              onClick={closeComposer}
              className="text-text-tertiary hover:text-text-primary p-1 rounded transition-colors"
              title={t("common.close")}
              aria-label={t("common.close")}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div
          data-testid="composer-body"
          className={isMinimized ? "hidden" : "flex-1 min-h-0 flex flex-col"}
        >
        {/* Address fields */}
        <div className="px-4 py-2 space-y-1.5 border-b border-border-secondary">
          <FromSelector
            aliases={aliases}
            selectedEmail={fromEmail ?? activeAccount?.email ?? ""}
            onChange={(alias) => setFromEmail(alias.email)}
          />
          <div className="flex items-start gap-2">
            <div className="flex-1 min-w-0">
              <AddressInput
                label={t("composer.to")}
                fieldId="to"
                addresses={to}
                onChange={setTo}
                activeDrag={draggedAddress}
                onDragAddressStart={handleAddressDragStart}
                onDragAddressEnd={handleAddressDragEnd}
                onDropAddress={handleDropAddress}
              />
            </div>
            {!showCcBcc && (
              <button
                type="button"
                onClick={() => setShowCcBcc(true)}
                className="text-xs text-text-tertiary hover:text-accent pt-1.5 shrink-0 transition-colors"
              >
                Cc / Bcc
              </button>
            )}
          </div>
          {showCcBcc && (
            <>
              <AddressInput
                label={t("composer.cc")}
                fieldId="cc"
                addresses={cc}
                onChange={setCc}
                activeDrag={draggedAddress}
                onDragAddressStart={handleAddressDragStart}
                onDragAddressEnd={handleAddressDragEnd}
                onDropAddress={handleDropAddress}
              />
              <AddressInput
                label={t("composer.bcc")}
                fieldId="bcc"
                addresses={bcc}
                onChange={setBcc}
                activeDrag={draggedAddress}
                onDragAddressStart={handleAddressDragStart}
                onDragAddressEnd={handleAddressDragEnd}
                onDropAddress={handleDropAddress}
              />
            </>
          )}
        </div>

        {/* Subject */}
        <div className="px-4 py-2 border-b border-border-secondary">
          <div className="flex items-center gap-2">
            <span className="text-xs text-text-tertiary w-8 shrink-0">
              {t("composer.subShort")}
            </span>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder={t("composer.subject")}
              className="flex-1 bg-transparent text-sm font-medium text-text-primary outline-none placeholder:text-text-tertiary"
            />
          </div>
        </div>

        {/* Editor toolbar */}
        <EditorToolbar
          editor={editor}
          onToggleAiAssist={() => setShowAiAssist(!showAiAssist)}
          aiAssistOpen={showAiAssist}
        />

        {/* AI Assist Panel */}
        {showAiAssist && (
          <AiAssistPanel
            editor={editor}
            isReplyMode={mode === "reply" || mode === "replyAll"}
            threadMessages={threadMessages.map((m) => {
              const from = m.from_name
                ? `${m.from_name} <${m.from_address ?? ""}>`
                : (m.from_address ?? "Unknown");
              const body = (m.body_text ?? m.snippet ?? "").trim();
              return `From: ${from}\n\n${body}`;
            })}
          />
        )}

        {/* Editor */}
        <div
          className="flex-1 min-h-0 overflow-y-auto cursor-text bg-white dark:bg-transparent"
          onClick={() => {
            if (editor && !editor.isFocused) editor.commands.focus();
          }}
        >
          <EditorContent editor={editor} />
          {signatureHtml && (
            <div className="border-t border-border-secondary bg-bg-secondary/40">
              <div className="flex items-center justify-between px-5 py-1.5">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSignatureCollapsed((prev) => !prev);
                  }}
                  aria-label={signatureCollapsed ? t("composer.showSignaturePreview") : t("composer.hideSignaturePreview")}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-text-tertiary hover:text-text-primary transition-colors cursor-pointer"
                >
                  {signatureCollapsed ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
                  <span>{t("composer.signatureLabel")}</span>
                </button>
              </div>
              {!signatureCollapsed && (
                <div
                  data-testid="composer-signature-preview"
                  className="prose prose-sm max-w-none px-5 pb-2.5 text-xs text-text-primary max-h-36 overflow-y-auto overflow-x-auto"
                  dangerouslySetInnerHTML={{ __html: sanitizeHtml(signatureHtml) }}
                />
              )}
            </div>
          )}
        </div>

        {/* Attachments */}
        <div className="border-t border-border-secondary">
          <AttachmentPicker />
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-t border-border-primary bg-bg-secondary rounded-b-lg">
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <div className="text-xs text-text-tertiary">
              {fromEmail ?? activeAccount?.email ?? t("composer.noAccount")}
            </div>
            {savedLabel && (
              <span className={`text-xs text-text-tertiary italic transition-opacity duration-200 ${isSaving ? "animate-pulse" : ""}`}>
                {savedLabel}
              </span>
            )}
            <SignatureSelector />
            <TemplatePicker editor={editor} />
            {aiAvailable && Boolean(threadId) && (mode === "reply" || mode === "replyAll") && (
              <button
                type="button"
                onClick={handleAiDraftReply}
                disabled={aiDraftLoading}
                title={hasAiDraft ? t("composer.aiRegenerateDraft") : t("composer.aiDraftReply")}
                className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-accent bg-accent/10 hover:bg-accent/15 rounded-md border border-accent/25 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {aiDraftLoading ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Sparkles size={13} />
                )}
                <span>
                  {aiDraftLoading
                    ? t("composer.aiDrafting")
                    : hasAiDraft
                      ? t("composer.aiRegenerateDraft")
                      : t("composer.aiDraftReply")}
                </span>
              </button>
            )}
            {aiDraftError && (
              <span className="text-xs text-danger">{aiDraftError}</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {(Boolean(draftId) || (mode === "new" && Boolean(threadId))) && (
              <Button
                variant="secondary"
                icon={<Trash2 size={13} />}
                onClick={handleDeleteDraft}
                disabled={isDeletingDraft}
                className="text-danger hover:text-danger hover:bg-danger/10"
                title={t("composer.deleteDraftPermanentTitle")}
              >
                {t("composer.deleteDraftPermanent")}
              </Button>
            )}
            <Button
              variant="secondary"
              onClick={handleDiscard}
            >
              {t("composer.discard")}
            </Button>
            <div className="flex items-center">
              <button
                onClick={handleSend}
                disabled={to.length === 0}
                title={to.length === 0 ? t("composer.recipientRequired") : `${t("composer.send")} (Ctrl+Enter)`}
                className="px-4 py-1.5 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded-l-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {t("composer.send")}
              </button>
              <button
                onClick={() => setShowSchedule(true)}
                disabled={to.length === 0}
                className="px-2 py-1.5 text-white bg-accent hover:bg-accent-hover border-l border-white/20 rounded-r-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                title={t("composer.scheduleSend")}
              >
                <Clock size={12} />
              </button>
            </div>
          </div>
        </div>
        </div>
      </div>

      {showSchedule && (
        <ScheduleSendDialog
          onSchedule={handleSchedule}
          onClose={() => setShowSchedule(false)}
        />
      )}

      {sendWarning && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="composer-send-confirm"
          onClick={() => setSendWarning(null)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4 pointer-events-auto"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-xl border border-border-primary bg-white dark:bg-bg-secondary p-4 shadow-2xl space-y-3"
          >
            <div className="flex items-center gap-2 text-warning">
              <AlertTriangle size={18} className="shrink-0" />
              <h2 className="text-sm font-semibold text-text-primary">
                {t("composer.sendWarningTitle")}
              </h2>
            </div>
            <div className="space-y-1 text-xs text-text-secondary">
              {sendWarning.missingAttachment && (
                <p>{t("composer.missingAttachmentDesc")}</p>
              )}
              {sendWarning.missingSubject && (
                <p>{t("composer.missingSubjectDesc")}</p>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                variant="secondary"
                className="border border-border-primary"
                onClick={() => setSendWarning(null)}
              >
                {t("composer.sendConfirmBack")}
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  setSendWarning(null);
                  void performSend();
                }}
              >
                {t("composer.sendConfirmAnyway")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
    </CSSTransition>
  );
}
