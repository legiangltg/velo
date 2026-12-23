import { useState, useEffect } from "react";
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
import { Archive, Trash2, RotateCcw, MailOpen, Mail, Star, Clock, Ban, Pin, MailMinus, BellRing, StickyNote, VolumeX, Reply, ReplyAll, Forward, FolderInput, Printer, Download, ExternalLink, PanelRightClose, PanelRightOpen, ListTodo, Split, X, Merge } from "lucide-react";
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
}

function Separator() {
  return <div className="w-px h-5 bg-border-secondary mx-1 shrink-0" />;
}

export function ActionBar({ thread, messages, noReply, defaultReplyMode = "reply", contactSidebarVisible, taskSidebarVisible, hasNote, noteOpen, onReply, onReplyAll, onForward, onPrint, onExport, onPopOut, onToggleContactSidebar, onToggleTaskSidebar, onToggleNote, onSplit }: ActionBarProps) {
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
      <div className="flex items-center gap-1 px-3 py-3 border-b border-border-secondary bg-bg-secondary">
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
        {!isTrashView && activeLabel !== "drafts" && (
          <Button
            variant="secondary"
            iconOnly
            icon={
              <span className="relative inline-flex items-center justify-center">
                <Trash2 size={15} />
                <X
                  size={8}
                  strokeWidth={3}
                  className="absolute -top-1 -right-1 bg-bg-primary text-error rounded-full"
                />
              </span>
            }
            onClick={handlePermanentDelete}
            title={t("action.deletePermanent")}
            className="text-error hover:text-error"
          />
        )}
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
          icon={<Ban size={15} />}
          onClick={handleSpam}
          title={isSpamView ? `${t("action.notSpam")} (!)` : `${t("action.spam")} (!)`}
        />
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
        <Button
          variant="secondary"
          iconOnly
          icon={<Pin size={15} className={thread.isPinned ? "fill-current" : ""} />}
          onClick={handleTogglePin}
          title={thread.isPinned ? `${t("action.unpin")} (p)` : `${t("action.pin")} (p)`}
          className={thread.isPinned ? "text-accent" : ""}
        />
        <Button
          variant="secondary"
          iconOnly
          icon={<VolumeX size={15} className={thread.isMuted ? "fill-current" : ""} />}
          onClick={handleToggleMute}
          title={thread.isMuted ? `${t("action.unmute")} (m)` : `${t("action.mute")} (m)`}
          className={thread.isMuted ? "text-warning" : ""}
        />
        {hasFollowUp ? (
          <Button
            variant="secondary"
            iconOnly
            icon={<BellRing size={15} className="fill-current" />}
            onClick={handleCancelFollowUp}
            title={t("action.cancelFollowUp")}
            className="text-accent"
          />
        ) : (
          <Button
            variant="secondary"
            iconOnly
            icon={<BellRing size={15} />}
            onClick={() => setShowFollowUp(true)}
            title={t("action.remindFollowUp")}
          />
        )}
        {onToggleNote && (
          <Button
            variant="secondary"
            iconOnly
            icon={<StickyNote size={15} className={hasNote ? "fill-current" : ""} />}
            onClick={onToggleNote}
            title={hasNote ? t("action.editNote") : t("action.addNote")}
            className={hasNote || noteOpen ? "text-amber-500" : ""}
          />
        )}
        {hasUnsubscribe && (
          <Button
            variant="secondary"
            iconOnly
            icon={<MailMinus size={15} />}
            onClick={handleUnsubscribe}
            title={unsubscribeStatus === "loading" ? t("action.unsubscribing") : unsubscribeStatus === "done" ? t("action.unsubscribed") : `${t("action.unsubscribe")} (u)`}
            className={unsubscribeStatus === "done" ? "text-success" : ""}
          />
        )}

        {/* Spacer */}
        <div className="ml-auto" />

        {/* Utility group */}
        {activeAccountId && !isTrashView && (
          mergeSession && mergeSession.accountId === activeAccountId && mergeSession.target.id !== thread.id ? (
            <Button
              variant="secondary"
              iconOnly
              icon={<Merge size={15} />}
              onClick={() => toggleMergeSource(activeAccountId, thread)}
              title={
                mergeSession.sources.some((s) => s.id === thread.id)
                  ? t("emailList.mergePickedToggle")
                  : t("emailList.addToMergeSession")
              }
              className={
                mergeSession.sources.some((s) => s.id === thread.id)
                  ? "text-accent bg-accent/10"
                  : ""
              }
            />
          ) : (
            <Button
              variant="secondary"
              iconOnly
              icon={<Merge size={15} />}
              onClick={() => startMergeSession(activeAccountId, thread)}
              title={t("emailList.setAsMergeTarget")}
              className={mergeSession?.target.id === thread.id ? "text-accent bg-accent/10" : ""}
            />
          )
        )}
        {(messages?.length ?? thread.messageCount) > 1 && !isTrashView && (
          <Button variant="secondary" iconOnly icon={<Split size={15} />} onClick={handleSplit} title={t("action.splitThread")} />
        )}
        <Button variant="secondary" iconOnly icon={<Printer size={15} />} onClick={onPrint} title={t("action.print")} />
        <Button variant="secondary" iconOnly icon={<Download size={15} />} onClick={onExport} title={t("action.exportEml")} />
        <Button variant="secondary" iconOnly icon={<ExternalLink size={15} />} onClick={onPopOut} title={t("action.popOut")} />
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
