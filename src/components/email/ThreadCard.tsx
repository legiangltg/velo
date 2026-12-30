import { memo, useMemo } from "react";
import { useDraggable } from "@dnd-kit/core";
import type { Thread } from "@/stores/threadStore";
import { useThreadStore } from "@/stores/threadStore";
import { useUIStore } from "@/stores/uiStore";
import { useActiveLabel } from "@/hooks/useRouteNavigation";
import { formatRelativeDate } from "@/utils/date";
import { Paperclip, Star, Check, Pin, BellRing, StickyNote, VolumeX, Archive, Trash2, Mail, MailOpen } from "lucide-react";
import {
  confirmGroupedThreadDelete,
  confirmPermanentThreadDelete,
  hasGroupedThreads,
  resolveThreadsWithLiveCounts,
} from "@/stores/confirmDialogStore";
import type { DragData } from "@/components/dnd/DndProvider";
import { useTranslation } from "@/i18n";

const CATEGORY_COLORS: Record<string, string> = {
  Updates: "bg-yellow-500/15 text-yellow-600 dark:text-yellow-400",
  Promotions: "bg-green-500/15 text-green-600 dark:text-green-400",
  Social: "bg-purple-500/15 text-purple-600 dark:text-purple-400",
  Newsletters: "bg-orange-500/15 text-orange-600 dark:text-orange-400",
};

interface ThreadCardProps {
  thread: Thread;
  isSelected: boolean;
  onClick: (thread: Thread) => void;
  onContextMenu?: (e: React.MouseEvent, threadId: string) => void;
  category?: string;
  showCategoryBadge?: boolean;
  hasFollowUp?: boolean;
  notePreview?: string;
}

export const ThreadCard = memo(function ThreadCard({ thread, isSelected, onClick, onContextMenu, category, showCategoryBadge, hasFollowUp, notePreview }: ThreadCardProps) {
  const { t } = useTranslation();
  const isMultiSelected = useThreadStore((s) => s.selectedThreadIds.has(thread.id));
  const hasMultiSelect = useThreadStore((s) => s.selectedThreadIds.size > 0);
  const toggleThreadSelection = useThreadStore((s) => s.toggleThreadSelection);
  const selectThreadRange = useThreadStore((s) => s.selectThreadRange);
  const mergeSession = useThreadStore((s) => s.mergeSession);
  const toggleMergeSource = useThreadStore((s) => s.toggleMergeSource);
  const isMergeActiveForAccount = Boolean(mergeSession && mergeSession.accountId === thread.accountId);
  const isMergeTarget = isMergeActiveForAccount && mergeSession?.target.id === thread.id;
  const isMergeSource =
    isMergeActiveForAccount && Boolean(mergeSession?.sources.some((s) => s.id === thread.id));
  const activeLabel = useActiveLabel();
  const emailDensity = useUIStore((s) => s.emailDensity);
  const isSpam = thread.labelIds.includes("SPAM");

  // Read selectedThreadIds lazily for drag — avoids subscribing all cards to the Set reference
  const dragData: DragData = useMemo(() => ({
    threadIds: hasMultiSelect && isMultiSelected
      ? [...useThreadStore.getState().selectedThreadIds]
      : [thread.id],
    sourceLabel: activeLabel,
  }), [hasMultiSelect, isMultiSelected, thread.id, activeLabel]);

  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `thread-${thread.id}`,
    data: dragData,
  });

  const handleClick = (e: React.MouseEvent) => {
    if (e.shiftKey) {
      e.preventDefault();
      selectThreadRange(thread.id);
    } else if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      toggleThreadSelection(thread.id);
    } else if (hasMultiSelect) {
      toggleThreadSelection(thread.id);
    } else {
      onClick(thread);
    }
  };

  const handleContextMenu = onContextMenu
    ? (e: React.MouseEvent) => onContextMenu(e, thread.id)
    : undefined;
  const initial = (
    thread.fromName?.[0] ??
    thread.fromAddress?.[0] ??
    "?"
  ).toUpperCase();
  const senderLabel = thread.fromName ?? thread.fromAddress ?? t("common.unknown");
  const subjectLabel = thread.subject ?? t("thread.noSubject");

  const handleQuickArchive = async (e: React.SyntheticEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const { archiveThread } = await import("@/services/emailActions");
    await archiveThread(thread.accountId, thread.id, []);
  };

  const handleQuickToggleRead = async (e: React.SyntheticEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const { markThreadRead } = await import("@/services/emailActions");
    await markThreadRead(thread.accountId, thread.id, [], !thread.isRead);
  };

  const handleQuickToggleStar = async (e: React.SyntheticEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const { starThread } = await import("@/services/emailActions");
    await starThread(thread.accountId, thread.id, [], !thread.isStarred);
  };

  const handleQuickDelete = async (e: React.SyntheticEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const isTrashView = activeLabel === "trash";
    const isDraftsView = activeLabel === "drafts";
    const resolved = await resolveThreadsWithLiveCounts(thread.accountId, [thread.id], [thread]);
    if (isTrashView || isDraftsView) {
      if (!(await confirmPermanentThreadDelete(resolved, 1, { draftsOnly: isDraftsView }))) {
        return;
      }
      if (isTrashView) {
        const [{ permanentDeleteThread }, { deleteThread }] = await Promise.all([
          import("@/services/emailActions"),
          import("@/services/db/threads"),
        ]);
        await permanentDeleteThread(thread.accountId, thread.id, []);
        await deleteThread(thread.accountId, thread.id);
      } else {
        const [{ useAccountStore }, { deleteDraftsForThread, deleteDraftsForImapThread }, { getGmailClient }] =
          await Promise.all([
            import("@/stores/accountStore"),
            import("@/services/gmail/draftDeletion"),
            import("@/services/gmail/tokenManager"),
          ]);
        const account = useAccountStore.getState().accounts.find((a) => a.id === thread.accountId);
        useThreadStore.getState().removeThread(thread.id);
        if (account?.provider === "imap") {
          await deleteDraftsForImapThread(thread.accountId, thread.id);
        } else {
          const client = await getGmailClient(thread.accountId);
          await deleteDraftsForThread(client, thread.accountId, thread.id);
        }
      }
      return;
    }
    if (hasGroupedThreads(resolved) && !(await confirmGroupedThreadDelete(resolved, false))) {
      return;
    }
    const { trashThread } = await import("@/services/emailActions");
    await trashThread(thread.accountId, thread.id, []);
  };

  return (
    <button
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      aria-label={`${thread.isRead ? "" : `${t("emailList.unreadLabel")} `}${senderLabel}: ${subjectLabel}`}
      aria-selected={isSelected}
      className={`w-full text-left border-b border-border-secondary group hover-lift press-scale ${emailDensity === "compact" ? "px-3 py-1.5" : emailDensity === "spacious" ? "px-4 py-4" : "px-4 py-3"
        } ${isDragging
          ? "opacity-50"
          : isMultiSelected
            ? "bg-accent/10"
            : isSelected
              ? "bg-bg-selected"
              : "hover:bg-bg-hover"
        } ${isSpam ? "bg-red-500/8 dark:bg-red-500/10" : ""}`}
    >
      <div className="flex items-start gap-3">
        {/* Avatar / hover multi-select checkbox */}
        <div
          className={`relative rounded-full flex items-center justify-center shrink-0 font-medium text-white ${emailDensity === "compact" ? "w-7 h-7 text-xs" : emailDensity === "spacious" ? "w-10 h-10 text-sm" : "w-9 h-9 text-sm"
            } ${isMultiSelected ? "bg-accent" : thread.isRead ? "bg-text-tertiary" : "bg-accent"
            }`}
        >
          <span
            className={
              isMultiSelected || hasMultiSelect
                ? "hidden"
                : "group-hover:hidden"
            }
          >
            {initial}
          </span>
          <span
            role="checkbox"
            tabIndex={0}
            aria-checked={isMultiSelected}
            aria-label={t("emailList.selectConversation")}
            title={t("emailList.selectConversation")}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              toggleThreadSelection(thread.id);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.stopPropagation();
                e.preventDefault();
                toggleThreadSelection(thread.id);
              }
            }}
            className={`items-center justify-center w-full h-full rounded-full cursor-pointer ${
              isMultiSelected || hasMultiSelect
                ? "flex"
                : "hidden group-hover:flex bg-bg-tertiary text-text-primary border border-border-primary"
            }`}
          >
            {isMultiSelected ? (
              <Check size={emailDensity === "compact" ? 14 : 16} />
            ) : (
              <span className="w-3.5 h-3.5 rounded border border-text-tertiary" />
            )}
          </span>
        </div>

        {/* Content */}
        <div className="flex-1 min-w-0">
          {/* First row: sender + date / hover quick actions */}
          <div className="flex items-center justify-between gap-2">
            <span
              className={`text-sm truncate ${thread.isRead
                ? "text-text-secondary"
                : "font-semibold text-text-primary"
                }`}
            >
              {senderLabel}
            </span>
            <span className="text-xs text-text-tertiary whitespace-nowrap shrink-0 group-hover:hidden">
              {formatRelativeDate(thread.lastMessageAt)}
            </span>
            <span
              className="hidden group-hover:flex items-center gap-0.5 shrink-0"
              onPointerDown={(e) => e.stopPropagation()}
            >
              {activeLabel !== "drafts" && (
                <span
                  role="button"
                  tabIndex={0}
                  onClick={handleQuickArchive}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") void handleQuickArchive(e);
                  }}
                  title={t("action.archive")}
                  aria-label={t("action.archive")}
                  className="p-1 rounded hover:bg-bg-tertiary text-text-tertiary hover:text-text-primary transition-colors cursor-pointer"
                >
                  <Archive size={13} />
                </span>
              )}
              <span
                role="button"
                tabIndex={0}
                onClick={handleQuickDelete}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") void handleQuickDelete(e);
                }}
                title={activeLabel === "trash" ? t("action.deletePermanent") : t("action.delete")}
                aria-label={activeLabel === "trash" ? t("action.deletePermanent") : t("action.delete")}
                className="p-1 rounded hover:bg-error/15 text-text-tertiary hover:text-error transition-colors cursor-pointer"
              >
                <Trash2 size={13} />
              </span>
              <span
                role="button"
                tabIndex={0}
                onClick={handleQuickToggleRead}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") void handleQuickToggleRead(e);
                }}
                title={thread.isRead ? t("action.markUnread") : t("action.markRead")}
                aria-label={thread.isRead ? t("action.markUnread") : t("action.markRead")}
                className="p-1 rounded hover:bg-bg-tertiary text-text-tertiary hover:text-text-primary transition-colors cursor-pointer"
              >
                {thread.isRead ? <Mail size={13} /> : <MailOpen size={13} />}
              </span>
              <span
                role="button"
                tabIndex={0}
                onClick={handleQuickToggleStar}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") void handleQuickToggleStar(e);
                }}
                title={thread.isStarred ? t("action.unstar") : t("action.star")}
                aria-label={thread.isStarred ? t("action.unstar") : t("action.star")}
                className={`p-1 rounded hover:bg-bg-tertiary transition-colors cursor-pointer ${
                  thread.isStarred ? "text-warning" : "text-text-tertiary hover:text-warning"
                }`}
              >
                <Star size={13} className={thread.isStarred ? "fill-current" : ""} />
              </span>
            </span>
          </div>

          {/* Subject */}
          <div
            className={`text-sm truncate mt-0.5 ${thread.isRead ? "text-text-secondary" : "text-text-primary"
              }`}
          >
            {subjectLabel}
          </div>

          {/* Snippet + indicators */}
          <div className={`flex items-center gap-1.5 mt-0.5 ${emailDensity === "compact" ? "hidden" : ""}`}>
            <span className="text-xs text-text-tertiary truncate flex-1">
              {thread.snippet}
            </span>
            {showCategoryBadge && category && category !== "Primary" && CATEGORY_COLORS[category] && (
              <span className={`shrink-0 text-[0.625rem] px-1.5 rounded-full leading-normal ${CATEGORY_COLORS[category]}`}>
                {category}
              </span>
            )}
            {notePreview && (
              <span className="shrink-0 text-amber-500 dark:text-amber-400" title={notePreview}>
                <StickyNote size={12} />
              </span>
            )}
            {hasFollowUp && (
              <span className="shrink-0 text-accent" title={t("emailList.followUpSet")}>
                <BellRing size={12} />
              </span>
            )}
            {thread.isMuted && (
              <span className="shrink-0 text-warning" title={t("emailList.muted")}>
                <VolumeX size={12} />
              </span>
            )}
            {thread.isPinned && (
              <span className="shrink-0 text-accent" title={t("emailList.pinned")}>
                <Pin size={12} className="fill-current" />
              </span>
            )}
            {thread.hasAttachments && (
              <span className="shrink-0 text-text-tertiary" title={t("emailList.hasAttachments")}>
                <Paperclip size={12} />
              </span>
            )}
            {thread.isStarred && (
              <span className="shrink-0 text-warning star-animate" title={t("emailList.starred")}>
                <Star size={12} className="fill-current" />
              </span>
            )}
            {thread.messageCount > 1 && (
              <span
                className="inline-flex items-center justify-center min-w-[1.35rem] px-1.5 py-0.5 text-xs font-semibold leading-none tabular-nums text-accent bg-accent/15 border border-accent/30 rounded-full shrink-0"
                title={t("emailList.messagesCount", { count: thread.messageCount })}
              >
                {thread.messageCount}
              </span>
            )}
            {isMergeTarget && (
              <span className="inline-flex items-center px-1.5 py-0.5 text-[10px] font-semibold rounded-full bg-accent text-white shrink-0">
                {t("emailList.mergeTargetBadge")}
              </span>
            )}
            {isMergeActiveForAccount && !isMergeTarget && (
              <span
                role="button"
                tabIndex={0}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  toggleMergeSource(thread.accountId, thread);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.stopPropagation();
                    e.preventDefault();
                    toggleMergeSource(thread.accountId, thread);
                  }
                }}
                className={`inline-flex items-center gap-0.5 px-2 py-0.5 text-[11px] font-medium rounded-full border shrink-0 transition-colors cursor-pointer ${
                  isMergeSource
                    ? "bg-accent text-white border-accent"
                    : "bg-bg-tertiary text-accent border-accent/40 hover:bg-accent/15"
                }`}
              >
                {isMergeSource ? (
                  <>
                    <Check size={10} />
                    {t("emailList.mergePickedToggle")}
                  </>
                ) : (
                  t("emailList.mergePickToggle")
                )}
              </span>
            )}
          </div>
        </div>
      </div>

    </button>
  );
});
