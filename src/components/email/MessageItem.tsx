import { memo, useState, useRef, useEffect, useMemo, forwardRef } from "react";
import { formatFullDate } from "@/utils/date";
import { EmailRenderer } from "./EmailRenderer";
import { InlineAttachmentPreview } from "./InlineAttachmentPreview";
import { AttachmentList, getAttachmentsForMessage } from "./AttachmentList";
import type { DbMessage } from "@/services/db/messages";
import type { DbAttachment } from "@/services/db/attachments";
import { MailMinus, Split, Trash2, StickyNote, Paperclip } from "lucide-react";
import { splitAddressList } from "@/utils/emailUtils";
import { AuthBadge } from "./AuthBadge";
import { AuthWarningBanner } from "./AuthWarningBanner";
import { ThreadNoteBanner } from "./ThreadNoteBanner";
import { useTranslation } from "@/i18n";

interface MessageItemProps {
  message: DbMessage;
  isLast: boolean;
  defaultExpanded?: boolean;
  expandCommand?: { expanded: boolean; version: number } | null;
  blockImages?: boolean | null;
  senderAllowlisted?: boolean;
  accountId?: string;
  threadId?: string;
  isSpam?: boolean;
  isTrashView?: boolean;
  totalMessages?: number;
  focused?: boolean;
  noteText?: string | null;
  isEditingNote?: boolean;
  onToggleNote?: (messageId: string) => void;
  onEditingNoteChange?: (messageId: string, editing: boolean) => void;
  onNoteChange?: (messageId: string, note: string | null) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onUngroup?: (messageId: string) => void;
  onDeleteMessage?: (messageId: string) => void;
  onSelect?: () => void;
}

export const MessageItem = memo(forwardRef<HTMLDivElement, MessageItemProps>(function MessageItem({ message, isLast, defaultExpanded, expandCommand, blockImages, senderAllowlisted, accountId, threadId, isSpam, isTrashView = false, totalMessages = 1, focused, noteText, isEditingNote, onToggleNote, onEditingNoteChange, onNoteChange, onContextMenu, onUngroup, onDeleteMessage, onSelect }, ref) {
  const { t } = useTranslation();
  const initialExpanded = defaultExpanded ?? isLast;
  const [expanded, setExpanded] = useState(initialExpanded);
  const [showAllRecipients, setShowAllRecipients] = useState(false);
  const [attachments, setAttachments] = useState<DbAttachment[]>([]);
  const [attachmentsLoaded, setAttachmentsLoaded] = useState(false);
  const [previewAttachment, setPreviewAttachment] = useState<DbAttachment | null>(null);
  const [authBannerDismissed, setAuthBannerDismissed] = useState(false);
  const attachmentsLoadedRef = useRef(false);

  const loadAttachments = async () => {
    if (attachmentsLoadedRef.current) return;
    attachmentsLoadedRef.current = true;
    try {
      const atts = await getAttachmentsForMessage(message.account_id, message.id);
      setAttachments(atts);
    } catch {
      // Non-critical — just show no attachments
    } finally {
      setAttachmentsLoaded(true);
    }
  };

  // Load attachments for initially-expanded message on mount
  useEffect(() => {
    if (initialExpanded) {
      loadAttachments();
    }
  }, [initialExpanded]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync expansion when target message changes within the thread
  useEffect(() => {
    if (defaultExpanded === undefined) return;
    setExpanded(defaultExpanded);
    if (defaultExpanded) {
      loadAttachments();
    }
  }, [defaultExpanded]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-expand when focused via keyboard navigation
  useEffect(() => {
    if (focused && !expanded) {
      setExpanded(true);
      loadAttachments();
    }
  }, [focused]); // eslint-disable-line react-hooks/exhaustive-deps

  // Apply explicit Expand All / Collapse All command from ThreadView
  useEffect(() => {
    if (!expandCommand) return;
    setExpanded(expandCommand.expanded);
    if (expandCommand.expanded) {
      loadAttachments();
    }
  }, [expandCommand?.version]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleToggle = () => {
    const willExpand = !expanded;
    setExpanded(willExpand);
    if (willExpand) {
      loadAttachments();
      onSelect?.();
    }
  };

  // Scan HTML body for cid: references — these images are already rendered inline
  const referencedCids = useMemo(() => {
    const cids = new Set<string>();
    if (!message.body_html) return cids;
    const regex = /\bcid:([^"'\s)]+)/gi;
    let m;
    while ((m = regex.exec(message.body_html)) !== null) {
      cids.add(m[1]!);
    }
    return cids;
  }, [message.body_html]);

  const visibleAttachments = useMemo(() => {
    const seen = new Set<string>();
    return attachments.filter((a) => {
      if (a.content_id && referencedCids.has(a.content_id)) return false;
      if (a.is_inline && !a.filename) return false;
      const key = `${a.filename}:${a.size}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [attachments, referencedCids]);

  const parsedAttachmentNames = useMemo(() => {
    if (attachmentsLoaded) {
      return visibleAttachments.map((a) => a.filename).filter((n): n is string => Boolean(n));
    }
    if (!message.attachment_names) return [];
    return Array.from(new Set(message.attachment_names.split("\x1f").filter(Boolean)));
  }, [attachmentsLoaded, visibleAttachments, message.attachment_names]);

  const collapsedAttachmentCount = attachmentsLoaded
    ? visibleAttachments.length
    : (message.attachment_count ?? parsedAttachmentNames.length);

  const fromDisplay = message.from_name ?? message.from_address ?? t("common.unknown");

  return (
    <div
      ref={ref}
      className={`overflow-hidden transition-colors dark:mx-0 dark:my-0 dark:rounded-none dark:border-0 dark:border-b dark:border-border-secondary dark:last:border-b-0 dark:shadow-none ${
        expanded
          ? "mx-3 my-2.5 rounded-xl border border-border-primary shadow-[0_1px_3px_rgba(15,23,42,0.05)]"
          : "mx-3 my-1.5 rounded-lg border border-border-secondary"
      } ${
        isSpam
          ? "bg-red-500/8 dark:bg-red-500/10"
          : expanded
            ? "bg-white dark:bg-transparent"
            : "bg-bg-secondary dark:bg-transparent"
      } ${focused ? "ring-2 ring-inset ring-accent/50" : ""}`}
      onContextMenu={onContextMenu}
      onClick={() => {
        if (expanded) onSelect?.();
      }}
    >
      {/* Header — always visible, click to expand/collapse */}
      <div
        role="button"
        tabIndex={0}
        onClick={(e) => {
          e.stopPropagation();
          handleToggle();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleToggle();
          }
        }}
        className="w-full text-left px-4 py-3 hover:bg-bg-hover transition-colors cursor-pointer"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-full bg-accent/20 text-accent flex items-center justify-center shrink-0 text-xs font-medium">
              {fromDisplay[0]?.toUpperCase()}
            </div>
            <div className="min-w-0">
              <span className="text-sm font-medium text-text-primary truncate flex items-center gap-1">
                {fromDisplay}
                <AuthBadge authResults={message.auth_results} />
              </span>
              {!expanded && (
                <div className="flex items-center gap-1.5 min-w-0">
                  {noteText && (
                    <span
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[0.65rem] font-medium shrink-0 max-w-[180px] truncate"
                      title={noteText}
                    >
                      <StickyNote size={10} className="shrink-0" />
                      <span className="truncate">{noteText}</span>
                    </span>
                  )}
                  <span className="text-xs text-text-tertiary truncate block">
                    {message.snippet}
                  </span>
                </div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0 ml-2">
            {!expanded && collapsedAttachmentCount > 0 && (
              <span
                data-testid="collapsed-attachment-badge"
                title={
                  parsedAttachmentNames.length > 0
                    ? parsedAttachmentNames.join(", ")
                    : String(collapsedAttachmentCount)
                }
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-bg-tertiary border border-border-secondary text-text-secondary text-[11px] font-medium shrink-0 max-w-[190px]"
              >
                <Paperclip size={11} className="shrink-0 text-text-tertiary" />
                <span className="truncate">
                  {parsedAttachmentNames.length > 0
                    ? collapsedAttachmentCount > 1
                      ? `${parsedAttachmentNames[0]} (+${collapsedAttachmentCount - 1})`
                      : parsedAttachmentNames[0]
                    : collapsedAttachmentCount}
                </span>
              </span>
            )}
            {onToggleNote && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (!expanded) {
                    setExpanded(true);
                    loadAttachments();
                    onSelect?.();
                  }
                  onToggleNote(message.id);
                }}
                className={`p-1 rounded transition-colors ${
                  noteText || isEditingNote
                    ? "text-amber-600 dark:text-amber-400 bg-amber-500/15 hover:bg-amber-500/25"
                    : "hover:bg-bg-tertiary text-text-tertiary hover:text-text-primary"
                }`}
                title={noteText ? t("message.editNote") : t("message.addNote")}
                aria-label={noteText ? t("message.editNote") : t("message.addNote")}
              >
                <StickyNote size={13} />
              </button>
            )}
            {totalMessages > 1 && onUngroup && !isTrashView && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onUngroup(message.id);
                }}
                className="p-1 rounded hover:bg-bg-tertiary text-text-tertiary hover:text-text-primary transition-colors"
                title={t("message.ungroup")}
                aria-label={t("message.ungroup")}
              >
                <Split size={13} />
              </button>
            )}
            {totalMessages > 1 && onDeleteMessage && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteMessage(message.id);
                }}
                className="p-1 rounded hover:bg-red-500/15 text-text-tertiary hover:text-red-500 transition-colors"
                title={isTrashView ? t("message.deleteOnePermanent") : t("message.deleteOne")}
                aria-label={isTrashView ? t("message.deleteOnePermanent") : t("message.deleteOne")}
              >
                <Trash2 size={13} />
              </button>
            )}
            <span className="text-xs text-text-tertiary whitespace-nowrap">
              {formatFullDate(message.date)}
            </span>
          </div>
        </div>
        {expanded && (message.to_addresses || message.cc_addresses || message.bcc_addresses) && (
          <RecipientHeaders
            to={message.to_addresses}
            cc={message.cc_addresses}
            bcc={message.bcc_addresses}
            showAll={showAllRecipients}
            onToggleShowAll={() => setShowAllRecipients((v) => !v)}
          />
        )}
      </div>

      {/* Body — shown when expanded and image setting resolved */}
      {expanded && (
        <div className="px-4 pb-4">
          <ThreadNoteBanner
            accountId={accountId ?? message.account_id}
            threadId={threadId ?? message.thread_id}
            messageId={message.id}
            compact
            noteText={noteText ?? null}
            isEditing={Boolean(isEditingNote)}
            onEditingChange={(editing) => onEditingNoteChange?.(message.id, editing)}
            onNoteChange={(note) => onNoteChange?.(message.id, note)}
          />

          {!authBannerDismissed && (
            <AuthWarningBanner
              authResults={message.auth_results}
              senderAddress={message.from_address}
              onDismiss={() => setAuthBannerDismissed(true)}
            />
          )}

          {message.list_unsubscribe && (
            <UnsubscribeLink
              header={message.list_unsubscribe}
              postHeader={message.list_unsubscribe_post}
              accountId={accountId ?? message.account_id}
              threadId={threadId ?? message.thread_id}
              fromAddress={message.from_address}
              fromName={message.from_name}
            />
          )}

          {blockImages != null ? (
            <EmailRenderer
              html={message.body_html}
              text={message.body_text}
              blockImages={blockImages}
              senderAddress={message.from_address}
              accountId={message.account_id}
              senderAllowlisted={senderAllowlisted}
              messageId={message.id}
              inlineAttachments={attachments.filter((a) => a.content_id)}
              onInteract={onSelect}
            />
          ) : (
            <div className="py-8 text-center text-text-tertiary text-sm">{t("common.loading")}</div>
          )}

          <InlineAttachmentPreview
            accountId={message.account_id}
            messageId={message.id}
            attachments={attachments}
            referencedCids={referencedCids}
            onAttachmentClick={setPreviewAttachment}
          />

          <AttachmentList
            accountId={message.account_id}
            messageId={message.id}
            attachments={attachments}
            referencedCids={referencedCids}
            previewAttachment={previewAttachment}
            onPreviewChange={setPreviewAttachment}
          />
        </div>
      )}
    </div>
  );
}));

function RecipientHeaders({
  to,
  cc,
  bcc,
  showAll,
  onToggleShowAll,
}: {
  to: string | null;
  cc: string | null;
  bcc: string | null;
  showAll: boolean;
  onToggleShowAll: () => void;
}) {
  const { t } = useTranslation();
  const MAX_VISIBLE_PER_FIELD = 3;

  const renderField = (label: string, raw: string | null) => {
    if (!raw) return null;
    const list = splitAddressList(raw);
    const hasOverflow = !showAll && list.length > MAX_VISIBLE_PER_FIELD;
    const displayed = hasOverflow
      ? list.slice(0, MAX_VISIBLE_PER_FIELD).join(", ")
      : raw;
    const hiddenCount = list.length - MAX_VISIBLE_PER_FIELD;

    return (
      <div className="break-words">
        <span className="font-medium text-text-secondary">{label}</span> {displayed}
        {hasOverflow && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleShowAll();
            }}
            className="ml-1.5 text-accent hover:text-accent-hover font-medium"
          >
            {t("message.moreRecipients", { count: hiddenCount })}
          </button>
        )}
      </div>
    );
  };

  const totalItems =
    splitAddressList(to).length + splitAddressList(cc).length + splitAddressList(bcc).length;
  const anyFieldExceeds =
    splitAddressList(to).length > MAX_VISIBLE_PER_FIELD ||
    splitAddressList(cc).length > MAX_VISIBLE_PER_FIELD ||
    splitAddressList(bcc).length > MAX_VISIBLE_PER_FIELD;

  return (
    <div className="mt-1.5 space-y-0.5 text-xs text-text-tertiary">
      {renderField(t("message.to"), to)}
      {renderField(t("message.cc"), cc)}
      {renderField(t("message.bcc"), bcc)}
      {showAll && anyFieldExceeds && totalItems > MAX_VISIBLE_PER_FIELD && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleShowAll();
          }}
          className="text-accent hover:text-accent-hover font-medium"
        >
          {t("message.hideRecipients")}
        </button>
      )}
    </div>
  );
}

export function parseUnsubscribeUrl(header: string): string | null {
  // Prefer https URL over mailto
  const httpMatch = header.match(/<(https?:\/\/[^>]+)>/);
  if (httpMatch?.[1]) return httpMatch[1];
  const mailtoMatch = header.match(/<(mailto:[^>]+)>/);
  if (mailtoMatch?.[1]) return mailtoMatch[1];
  return null;
}

function UnsubscribeLink({
  header,
  postHeader,
  accountId,
  threadId,
  fromAddress,
  fromName,
}: {
  header: string;
  postHeader?: string | null;
  accountId: string;
  threadId: string;
  fromAddress: string | null;
  fromName: string | null;
}) {
  const { t } = useTranslation();
  const url = parseUnsubscribeUrl(header);
  const [status, setStatus] = useState<"idle" | "loading" | "done" | "failed">("idle");
  if (!url) return null;

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setStatus("loading");
    try {
      const { executeUnsubscribe } = await import("@/services/unsubscribe/unsubscribeManager");
      const result = await executeUnsubscribe(
        accountId,
        threadId,
        fromAddress ?? "unknown",
        fromName,
        header,
        postHeader ?? null,
      );
      setStatus(result.success ? "done" : "failed");
    } catch (err) {
      console.error("Failed to unsubscribe:", err);
      setStatus("failed");
    }
  };

  return (
    <button
      onClick={handleClick}
      disabled={status === "loading" || status === "done"}
      className={`flex items-center gap-1 text-xs mb-2 transition-colors ${status === "done"
        ? "text-success"
        : status === "failed"
          ? "text-danger"
          : "text-text-tertiary hover:text-text-secondary"
        }`}
    >
      <MailMinus size={12} />
      {status === "loading" && t("action.unsubscribing")}
      {status === "done" && t("action.unsubscribed")}
      {status === "failed" && t("action.unsubscribe")}
      {status === "idle" && t("action.unsubscribe")}
    </button>
  );
}

