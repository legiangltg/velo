import { useState, useEffect, useRef, useCallback } from "react";
import type { Thread } from "@/stores/threadStore";
import { useThreadStore } from "@/stores/threadStore";
import { useAccountStore } from "@/stores/accountStore";
import { useActiveLabel } from "@/hooks/useRouteNavigation";
import { archiveThread, trashThread, untrashThread, permanentDeleteThread, markThreadRead, starThread, spamThread, splitThread } from "@/services/emailActions";
import { deleteThread as deleteThreadFromDb, pinThread as pinThreadDb, unpinThread as unpinThreadDb, muteThread as muteThreadDb, unmuteThread as unmuteThreadDb } from "@/services/db/threads";
import { deleteDraftsForThread, deleteDraftsForImapThread } from "@/services/gmail/draftDeletion";
import { snoozeThread } from "@/services/snooze/snoozeManager";
import { getGmailClient } from "@/services/gmail/tokenManager";
import { SnoozeDialog } from "./SnoozeDialog";
import { FollowUpDialog } from "./FollowUpDialog";
import { Archive, Trash2, RotateCcw, MailOpen, Mail, Star, Clock, Ban, Pin, MailMinus, BellRing, StickyNote, VolumeX, Reply, ReplyAll, Forward, FolderInput, Printer, Download, ExternalLink, PanelRightClose, PanelRightOpen, ListTodo, Split, X, Merge, MoreVertical, ArrowLeft } from "lucide-react";
import { useClickOutside } from "@/hooks/useClickOutside";
import type { DbMessage } from "@/services/db/messages";
import { insertFollowUpReminder, getFollowUpForThread, cancelFollowUpForThread } from "@/services/db/followUpReminders";
import { Button } from "@/components/ui/Button";
import {
  confirmGroupedThreadDelete,
  confirmPermanentThreadDelete,
  hasGroupedThreads,
} from "@/stores/confirmDialogStore";
import { useTranslation } from "@/i18n";

interface ActionBarProps {
  thread: Thread;
  messages?: DbMessage[];
  noReply?: boolean;
  defaultReplyMode?: "reply" | "replyAll";
  contactSidebarVisible?: boolean;
  taskSidebarVisible?: boolean;
  hasNote?: boolean;
  noteOpen?: boolean;
  onReply?: () => void;
  onReplyAll?: () => void;
  onForward?: () => void;
  onPrint?: () => void;
  onExport?: () => void;
  onPopOut?: () => void;
  onToggleContactSidebar?: () => void;
  onToggleTaskSidebar?: () => void;
  onToggleNote?: () => void;
  onSplit?: () => void;
  onBack?: () => void;
}

function Separator() {
  return <div className="w-px h-5 bg-border-secondary mx-1 shrink-0" />;
}

export function ActionBar({ thread, messages, noReply, defaultReplyMode = "reply", contactSidebarVisible, taskSidebarVisible, hasNote, noteOpen, onReply, onReplyAll, onForward, onPrint, onExport, onPopOut, onToggleContactSidebar, onToggleTaskSidebar, onToggleNote, onSplit, onBack }: ActionBarProps) {
  const { t } = useTranslation();
  const updateThread = useThreadStore((s) => s.updateThread);
  const removeThread = useThreadStore((s) => s.removeThread);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const activeLabel = useActiveLabel();
  const mergeSession = useThreadStore((s) => s.mergeSession);
  const startMergeSession = useThreadStore((s) => s.startMergeSession);
  const toggleMergeSource = useThreadStore((s) => s.toggleMergeSource);
  const [showSnooze, setShowSnooze] = useState(false);
  const [showFollowUp, setShowFollowUp] = useState(false);
  const [hasFollowUp, setHasFollowUp] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const closeMoreMenu = useCallback(() => setMoreOpen(false), []);
  useClickOutside(moreMenuRef, closeMoreMenu);

  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoreOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [moreOpen]);
  const isSpamView = activeLabel === "spam";
  const isTrashView = activeLabel === "trash";
  const isTrashed = isTrashView || thread.labelIds.includes("TRASH");
  const hasLastMessage = !!messages?.length;

  // Check if thread has an active follow-up reminder
  useEffect(() => {
    if (!activeAccountId) return;
    getFollowUpForThread(activeAccountId, thread.id)
      .then((r) => setHasFollowUp(r !== null))
      .catch(() => setHasFollowUp(false));
  }, [activeAccountId, thread.id]);

  const handleToggleRead = async () => {
    if (!activeAccountId) return;
    await markThreadRead(activeAccountId, thread.id, [], !thread.isRead);
  };

  const handleToggleStar = async () => {
    if (!activeAccountId) return;
    await starThread(activeAccountId, thread.id, [], !thread.isStarred);
  };

  const handleArchive = async () => {
    if (!activeAccountId) return;
    await archiveThread(activeAccountId, thread.id, []);
  };

  const handleRestore = async () => {
    if (!activeAccountId) return;
    await untrashThread(activeAccountId, thread.id, []);
  };

  const handleSplit = async () => {
    if (!activeAccountId) return;
    const res = await splitThread(activeAccountId, thread.id);
    if (res.success) {
      onSplit?.();
    }
  };

  const handleDelete = async () => {
    if (!activeAccountId) return;
    const isTrashView = activeLabel === "trash";
    const isDraftsView = activeLabel === "drafts";
    const effectiveMessageCount =
      messages && messages.length > 0 ? messages.length : thread.messageCount;
    const targetForConfirm = [{ messageCount: effectiveMessageCount }];
    if (isTrashView || isDraftsView) {
      if (
        !(await confirmPermanentThreadDelete(targetForConfirm, 1, {
          draftsOnly: isDraftsView,
        }))
      ) {
        return;
      }
    } else if (
      hasGroupedThreads(targetForConfirm) &&
      !(await confirmGroupedThreadDelete(targetForConfirm, false))
    ) {
      return;
    }
    if (isTrashView) {
      await permanentDeleteThread(activeAccountId, thread.id, []);
      await deleteThreadFromDb(activeAccountId, thread.id);
    } else if (isDraftsView) {
      const account = useAccountStore.getState().accounts.find((a) => a.id === activeAccountId);
      if (account?.provider === "imap") {
        removeThread(thread.id);
        await deleteDraftsForImapThread(activeAccountId, thread.id);
      } else {
        removeThread(thread.id);
        try {
          const client = await getGmailClient(activeAccountId);
          await deleteDraftsForThread(client, activeAccountId, thread.id);
        } catch (err) {
          console.error("Failed to delete drafts:", err);
        }
      }
    } else {
      await trashThread(activeAccountId, thread.id, []);
    }
  };

  const handlePermanentDelete = async () => {
    if (!activeAccountId) return;
    const effectiveMessageCount =
      messages && messages.length > 0 ? messages.length : thread.messageCount;
    if (!(await confirmPermanentThreadDelete([{ messageCount: effectiveMessageCount }], 1))) {
      return;
    }
    await permanentDeleteThread(activeAccountId, thread.id, []);
    await deleteThreadFromDb(activeAccountId, thread.id);
  };

  const handleSnooze = async (until: number) => {
    if (!activeAccountId) return;
    setShowSnooze(false);
    try {
      await snoozeThread(activeAccountId, thread.id, until);
      removeThread(thread.id);
    } catch (err) {
      console.error("Failed to snooze:", err);
    }
  };

  const handleSpam = async () => {
    if (!activeAccountId) return;
    await spamThread(activeAccountId, thread.id, [], !isSpamView);
  };

  // Find the first message with an unsubscribe header
  const unsubscribeMessage = messages?.find((m) => m.list_unsubscribe);
  const hasUnsubscribe = !!unsubscribeMessage?.list_unsubscribe;
  const [unsubscribeStatus, setUnsubscribeStatus] = useState<"idle" | "loading" | "done">("idle");

  const handleUnsubscribe = async () => {
    if (!unsubscribeMessage?.list_unsubscribe || !activeAccountId) return;
    setUnsubscribeStatus("loading");
    try {
      const { executeUnsubscribe } = await import("@/services/unsubscribe/unsubscribeManager");
      const result = await executeUnsubscribe(
        activeAccountId,
        thread.id,
        unsubscribeMessage.from_address ?? "unknown",
        unsubscribeMessage.from_name,
        unsubscribeMessage.list_unsubscribe,
        unsubscribeMessage.list_unsubscribe_post,
      );
      if (result.success) {
        setUnsubscribeStatus("done");
        // Auto-archive after successful unsubscribe
        await archiveThread(activeAccountId, thread.id, []);
      } else {
        setUnsubscribeStatus("idle");
      }
    } catch (err) {
      console.error("Failed to unsubscribe:", err);
      setUnsubscribeStatus("idle");
    }
  };

  const handleTogglePin = async () => {
    if (!activeAccountId) return;
    const newPinned = !thread.isPinned;
    updateThread(thread.id, { isPinned: newPinned });
    try {
      if (newPinned) {
        await pinThreadDb(activeAccountId, thread.id);
      } else {
        await unpinThreadDb(activeAccountId, thread.id);
      }
    } catch (err) {
      console.error("Failed to toggle pin:", err);
      updateThread(thread.id, { isPinned: !newPinned });
    }
  };

  const handleToggleMute = async () => {
    if (!activeAccountId) return;
    const newMuted = !thread.isMuted;
    if (newMuted) {
      // Mute: mark as muted and archive
      updateThread(thread.id, { isMuted: true });
      try {
        await muteThreadDb(activeAccountId, thread.id);
        await archiveThread(activeAccountId, thread.id, []);
      } catch (err) {
        console.error("Failed to mute:", err);
        await unmuteThreadDb(activeAccountId, thread.id);
        updateThread(thread.id, { isMuted: false });
      }
    } else {
      // Unmute
      updateThread(thread.id, { isMuted: false });
      try {
        await unmuteThreadDb(activeAccountId, thread.id);
      } catch (err) {
        console.error("Failed to unmute:", err);
        updateThread(thread.id, { isMuted: true });
      }
    }
  };

  const handleFollowUp = async (remindAt: number) => {
    if (!activeAccountId || !messages || messages.length === 0) return;
    setShowFollowUp(false);
    const lastMsg = messages[messages.length - 1]!;
    try {
      await insertFollowUpReminder(activeAccountId, thread.id, lastMsg.id, remindAt);
      setHasFollowUp(true);
    } catch (err) {
      console.error("Failed to set follow-up reminder:", err);
    }
  };

  const handleCancelFollowUp = async () => {
    if (!activeAccountId) return;
    try {
      await cancelFollowUpForThread(activeAccountId, thread.id);
      setHasFollowUp(false);
    } catch (err) {
      console.error("Failed to cancel follow-up:", err);
    }
  };

  return (
    <>
      <div className="flex items-center flex-wrap gap-1 px-3 py-2.5 border-b border-border-secondary bg-bg-secondary">
        {onBack && (
          <>
            <Button
              variant="secondary"
              size="xs"
              icon={<ArrowLeft size={14} />}
              onClick={onBack}
              title={t("thread.backTooltip")}
            >
              {t("common.back")}
            </Button>
            <Separator />
          </>
        )}
        {/* Reply / Forward group */}
        {hasLastMessage && (
          <>
            <Button
              variant="secondary"
              iconOnly
              icon={defaultReplyMode === "replyAll" ? <ReplyAll size={15} /> : <Reply size={15} />}
              onClick={defaultReplyMode === "replyAll" ? onReplyAll : onReply}
              disabled={noReply}
              title={noReply ? t("action.noReply") : defaultReplyMode === "replyAll" ? `${t("action.replyAll")} (r)` : `${t("action.reply")} (r)`}
              className="disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-text-secondary"
            />
            <Button
              variant="secondary"
              iconOnly
              icon={defaultReplyMode === "replyAll" ? <Reply size={15} /> : <ReplyAll size={15} />}
              onClick={defaultReplyMode === "replyAll" ? onReply : onReplyAll}
              disabled={noReply}
              title={noReply ? t("action.noReply") : defaultReplyMode === "replyAll" ? `${t("action.reply")} (a)` : `${t("action.replyAll")} (a)`}
              className="disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-text-secondary"
            />
            <Button
              variant="secondary"
              iconOnly
              icon={<Forward size={15} />}
              onClick={onForward}
              title={`${t("action.forward")} (f)`}
            />
            <Separator />
          </>
        )}

        {/* Core actions group */}
        {isTrashed && (
          <Button
            variant="secondary"
            size="xs"
            icon={<RotateCcw size={14} />}
            onClick={handleRestore}
            title={t("action.restore")}
            className="text-accent hover:text-accent"
          >
            {t("emailList.restore")}
          </Button>
        )}
        <Button variant="secondary" iconOnly icon={<Archive size={15} />} onClick={handleArchive} title={`${t("action.archive")} (e)`} />
        <Button
          variant="secondary"
          iconOnly
          icon={<Trash2 size={15} />}
          onClick={handleDelete}
          title={isTrashView ? `${t("action.deletePermanent")} (#)` : `${t("action.delete")} (#)`}
          className={isTrashView ? "text-error hover:text-error" : ""}
        />
        <Button
          variant="secondary"
          iconOnly
          icon={thread.isRead ? <Mail size={15} /> : <MailOpen size={15} />}
          onClick={handleToggleRead}
          title={thread.isRead ? t("action.markUnread") : t("action.markRead")}
        />
        <Button
          variant="secondary"
          iconOnly
          icon={<Star size={15} className={thread.isStarred ? "fill-current" : ""} />}
          onClick={handleToggleStar}
          title={thread.isStarred ? `${t("action.unstar")} (s)` : `${t("action.star")} (s)`}
          className={thread.isStarred ? "text-warning" : ""}
        />
        <Button variant="secondary" iconOnly icon={<Clock size={15} />} onClick={() => setShowSnooze(true)} title={`${t("action.snooze")} (h)`} />
        <Button
          variant="secondary"
          iconOnly
          icon={<FolderInput size={15} />}
          onClick={() => {
            if (!activeAccountId) return;
            window.dispatchEvent(new CustomEvent("velo-move-to-folder", { detail: { threadIds: [thread.id] } }));
          }}
          title={`${t("action.moveTo")} (v)`}
        />

        {/* Quick indicators for active flags */}
        {thread.isPinned && (
          <Button
            variant="secondary"
            iconOnly
            icon={<Pin size={15} className="fill-current" />}
            onClick={handleTogglePin}
            title={`${t("action.unpin")} (p)`}
            className="text-accent"
          />
        )}
        {hasFollowUp && (
          <Button
            variant="secondary"
            iconOnly
            icon={<BellRing size={15} className="fill-current" />}
            onClick={handleCancelFollowUp}
            title={t("action.cancelFollowUp")}
            className="text-accent"
          />
        )}
        {hasNote && onToggleNote && (
          <Button
            variant="secondary"
            iconOnly
            icon={<StickyNote size={15} className="fill-current" />}
            onClick={onToggleNote}
            title={t("action.editNote")}
            className={noteOpen ? "text-amber-500 bg-amber-500/10" : "text-amber-500"}
          />
        )}

        {/* Spacer */}
        <div className="ml-auto" />

        {/* Overflow menu for secondary & destructive actions */}
        <div ref={moreMenuRef} className="relative">
          <Button
            variant="secondary"
            iconOnly
            icon={<MoreVertical size={15} />}
            onClick={() => setMoreOpen((v) => !v)}
            title={t("action.moreActions")}
            aria-label={t("action.moreActions")}
            aria-expanded={moreOpen}
          />
          {moreOpen && (
            <div
              role="menu"
              className="absolute right-0 top-full mt-1 w-56 py-1 rounded-lg bg-bg-primary border border-border-primary shadow-xl z-40 glass-modal"
            >
              <ActionMenuItem
                icon={<Ban size={14} />}
                label={isSpamView ? t("action.notSpam") : t("action.spam")}
                shortcut="!"
                onClick={() => {
                  setMoreOpen(false);
                  void handleSpam();
                }}
              />
              <ActionMenuItem
                icon={<Pin size={14} className={thread.isPinned ? "fill-current text-accent" : ""} />}
                label={thread.isPinned ? t("action.unpin") : t("action.pin")}
                shortcut="p"
                onClick={() => {
                  setMoreOpen(false);
                  void handleTogglePin();
                }}
              />
              <ActionMenuItem
                icon={<VolumeX size={14} className={thread.isMuted ? "fill-current text-warning" : ""} />}
                label={thread.isMuted ? t("action.unmute") : t("action.mute")}
                shortcut="m"
                onClick={() => {
                  setMoreOpen(false);
                  void handleToggleMute();
                }}
              />
              <ActionMenuItem
                icon={<BellRing size={14} className={hasFollowUp ? "fill-current text-accent" : ""} />}
                label={hasFollowUp ? t("action.cancelFollowUp") : t("action.remindFollowUp")}
                onClick={() => {
                  setMoreOpen(false);
                  if (hasFollowUp) {
                    void handleCancelFollowUp();
                  } else {
                    setShowFollowUp(true);
                  }
                }}
              />
              {onToggleNote && (
                <ActionMenuItem
                  icon={<StickyNote size={14} className={hasNote ? "fill-current text-amber-500" : ""} />}
                  label={hasNote ? t("action.editNote") : t("action.addNote")}
                  onClick={() => {
                    setMoreOpen(false);
                    onToggleNote();
                  }}
                />
              )}
              {hasUnsubscribe && (
                <ActionMenuItem
                  icon={<MailMinus size={14} />}
                  label={
                    unsubscribeStatus === "loading"
                      ? t("action.unsubscribing")
                      : unsubscribeStatus === "done"
                        ? t("action.unsubscribed")
                        : t("action.unsubscribe")
                  }
                  shortcut="u"
                  onClick={() => {
                    setMoreOpen(false);
                    void handleUnsubscribe();
                  }}
                />
              )}

              <div className="my-1 border-t border-border-secondary" />

              {activeAccountId && !isTrashView && (
                mergeSession && mergeSession.accountId === activeAccountId && mergeSession.target.id !== thread.id ? (
                  <ActionMenuItem
                    icon={<Merge size={14} className="text-accent" />}
                    label={
                      mergeSession.sources.some((s) => s.id === thread.id)
                        ? t("emailList.mergePickedToggle")
                        : t("emailList.addToMergeSession")
                    }
                    onClick={() => {
                      setMoreOpen(false);
                      toggleMergeSource(activeAccountId, thread);
                    }}
                  />
                ) : (
                  <ActionMenuItem
                    icon={<Merge size={14} />}
                    label={t("emailList.setAsMergeTarget")}
                    onClick={() => {
                      setMoreOpen(false);
                      startMergeSession(activeAccountId, thread);
                    }}
                  />
                )
              )}
              {(messages?.length ?? thread.messageCount) > 1 && !isTrashView && (
                <ActionMenuItem
                  icon={<Split size={14} />}
                  label={t("action.splitThread")}
                  onClick={() => {
                    setMoreOpen(false);
                    void handleSplit();
                  }}
                />
              )}
              <ActionMenuItem
                icon={<Printer size={14} />}
                label={t("action.print")}
                onClick={() => {
                  setMoreOpen(false);
                  onPrint?.();
                }}
              />
              <ActionMenuItem
                icon={<Download size={14} />}
                label={t("action.exportEml")}
                onClick={() => {
                  setMoreOpen(false);
                  onExport?.();
                }}
              />
              <ActionMenuItem
                icon={<ExternalLink size={14} />}
                label={t("action.popOut")}
                onClick={() => {
                  setMoreOpen(false);
                  onPopOut?.();
                }}
              />

              {!isTrashView && activeLabel !== "drafts" && (
                <>
                  <div className="my-1 border-t border-border-secondary" />
                  <ActionMenuItem
                    icon={<X size={14} />}
                    label={t("action.deletePermanent")}
                    danger
                    onClick={() => {
                      setMoreOpen(false);
                      void handlePermanentDelete();
                    }}
                  />
                </>
              )}
            </div>
          )}
        </div>

        <Button
          variant="secondary"
          iconOnly
          icon={<ListTodo size={15} className={taskSidebarVisible ? "text-accent" : ""} />}
          onClick={onToggleTaskSidebar}
          title={taskSidebarVisible ? t("action.hideTaskPanel") : t("action.showTaskPanel")}
        />
        <Button
          variant="secondary"
          iconOnly
          icon={contactSidebarVisible ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
          onClick={onToggleContactSidebar}
          title={contactSidebarVisible ? t("action.hideContactSidebar") : t("action.showContactSidebar")}
        />
      </div>

      <SnoozeDialog
        isOpen={showSnooze}
        onSnooze={handleSnooze}
        onClose={() => setShowSnooze(false)}
      />
      <FollowUpDialog
        isOpen={showFollowUp}
        onSetReminder={handleFollowUp}
        onClose={() => setShowFollowUp(false)}
      />
    </>
  );
}

function ActionMenuItem({
  icon,
  label,
  shortcut,
  danger,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  shortcut?: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={`w-full flex items-center justify-between gap-2 px-3 py-1.5 text-xs text-left transition-colors ${danger
        ? "text-error hover:bg-error/10"
        : "text-text-primary hover:bg-bg-hover"
        }`}
    >
      <span className="flex items-center gap-2 min-w-0">
        <span className="shrink-0 opacity-80">{icon}</span>
        <span className="truncate">{label}</span>
      </span>
      {shortcut && (
        <kbd className="text-[10px] font-mono text-text-tertiary bg-bg-tertiary px-1.5 py-0.5 rounded border border-border-secondary shrink-0">
          {shortcut}
        </kbd>
      )}
    </button>
  );
}
