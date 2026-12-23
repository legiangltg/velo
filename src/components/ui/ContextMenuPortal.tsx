import { useState, useEffect } from "react";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";
import { useContextMenuStore } from "@/stores/contextMenuStore";
import { useThreadStore, type Thread } from "@/stores/threadStore";
import {
  confirmGroupedThreadDelete,
  confirmPermanentThreadDelete,
  hasGroupedThreads,
  resolveThreadsWithLiveCounts,
} from "@/stores/confirmDialogStore";
import { useAccountStore } from "@/stores/accountStore";
import { getActiveLabel, navigateToThread } from "@/router/navigate";
import { useComposerStore } from "@/stores/composerStore";
import { useLabelStore } from "@/stores/labelStore";
import { archiveThread, trashThread, untrashThread, permanentDeleteThread, markThreadRead, starThread, spamThread, addThreadLabel, removeThreadLabel, mergeThreads } from "@/services/emailActions";
import { deleteThread as deleteThreadFromDb, pinThread as pinThreadDb, unpinThread as unpinThreadDb, muteThread as muteThreadDb, unmuteThread as unmuteThreadDb } from "@/services/db/threads";
import { deleteDraftsForThread, deleteDraftsForImapThread } from "@/services/gmail/draftDeletion";
import { getGmailClient } from "@/services/gmail/tokenManager";
import { getMessagesForThread } from "@/services/db/messages";
import { snoozeThread } from "@/services/snooze/snoozeManager";
import { getEnabledQuickStepsForAccount, type DbQuickStep } from "@/services/db/quickSteps";
import { executeQuickStep } from "@/services/quickSteps/executor";
import type { QuickStep, QuickStepAction } from "@/services/quickSteps/types";
import { SnoozeDialog } from "../email/SnoozeDialog";
import { buildReplyAllRecipients } from "@/utils/emailUtils";
import {
  Reply,
  ReplyAll,
  Forward,
  Archive,
  Trash2,
  RotateCcw,
  Mail,
  MailOpen,
  Star,
  Clock,
  Pin,
  Ban,
  Tag,
  FolderInput,
  StickyNote,
  ExternalLink,
  Pencil,
  Copy,
  Layers,
  VolumeX,
  Zap,
  Code,
  RefreshCw,
  Columns2,
  Merge,
} from "lucide-react";
import { openCompareWindow } from "@/utils/compareWindow";
import { triggerSync } from "@/services/gmail/syncManager";
import { useUIStore } from "@/stores/uiStore";
import { setThreadCategory, ALL_CATEGORIES } from "@/services/db/threadCategories";
import { buildForwardQuoteHtml, buildReplyQuoteHtml } from "@/components/composer/editorConfig";
import { useTranslation, type TranslationKey } from "@/i18n";

export function ContextMenuPortal() {
  const menuType = useContextMenuStore((s) => s.menuType);
  const position = useContextMenuStore((s) => s.position);
  const data = useContextMenuStore((s) => s.data);
  const closeMenu = useContextMenuStore((s) => s.closeMenu);
  const [snoozeTarget, setSnoozeTarget] = useState<{ threadIds: string[]; accountId: string } | null>(null);

  if (!menuType) {
    if (snoozeTarget) {
      return (
        <SnoozeDialog
          onSnooze={async (until) => {
            for (const id of snoozeTarget.threadIds) {
              await snoozeThread(snoozeTarget.accountId, id, until);
              useThreadStore.getState().removeThread(id);
            }
            setSnoozeTarget(null);
          }}
          onClose={() => setSnoozeTarget(null)}
        />
      );
    }
    return null;
  }

  return (
    <>
      {menuType === "sidebarLabel" && (
        <SidebarLabelMenu position={position} data={data} onClose={closeMenu} />
      )}
      {menuType === "sidebarNav" && (
        <SidebarNavMenu position={position} data={data} onClose={closeMenu} />
      )}
      {menuType === "thread" && (
        <ThreadMenu
          position={position}
          data={data}
          onClose={closeMenu}
          onSnooze={setSnoozeTarget}
        />
      )}
      {menuType === "message" && (
        <MessageMenu position={position} data={data} onClose={closeMenu} />
      )}
      {snoozeTarget && (
        <SnoozeDialog
          onSnooze={async (until) => {
            for (const id of snoozeTarget.threadIds) {
              await snoozeThread(snoozeTarget.accountId, id, until);
              useThreadStore.getState().removeThread(id);
            }
            setSnoozeTarget(null);
          }}
          onClose={() => setSnoozeTarget(null)}
        />
      )}
    </>
  );
}

function SidebarLabelMenu({
  position,
  data,
  onClose,
}: {
  position: { x: number; y: number };
  data: Record<string, unknown>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const onEdit = data["onEdit"] as (() => void) | undefined;
  const onDelete = data["onDelete"] as (() => void) | undefined;
  const activeAccountId = useAccountStore((s) => s.activeAccountId);

  const handleSync = () => {
    if (!activeAccountId) return;
    const labelId = data["labelId"] as string | undefined;
    useUIStore.getState().setSyncingFolder(labelId ?? "label");
    triggerSync([activeAccountId]);
  };

  const items: ContextMenuItem[] = [
    {
      id: "sync-folder",
      label: t("contextMenu.syncFolder"),
      icon: RefreshCw,
      action: handleSync,
    },
    { id: "sep-sync", label: "", separator: true },
    {
      id: "edit-label",
      label: t("contextMenu.editLabel"),
      icon: Pencil,
      action: () => onEdit?.(),
    },
    {
      id: "delete-label",
      label: t("contextMenu.deleteLabel"),
      icon: Trash2,
      danger: true,
      action: () => onDelete?.(),
    },
  ];

  return <ContextMenu items={items} position={position} onClose={onClose} />;
}

function SidebarNavMenu({
  position,
  data,
  onClose,
}: {
  position: { x: number; y: number };
  data: Record<string, unknown>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const navId = data["navId"] as string;

  const handleSync = () => {
    if (!activeAccountId) return;
    useUIStore.getState().setSyncingFolder(navId);
    triggerSync([activeAccountId]);
  };

  const items: ContextMenuItem[] = [
    {
      id: "sync-folder",
      label: t("contextMenu.syncFolder"),
      icon: RefreshCw,
      action: handleSync,
    },
  ];

  return <ContextMenu items={items} position={position} onClose={onClose} />;
}

function ThreadMenu({
  position,
  data,
  onClose,
  onSnooze,
}: {
  position: { x: number; y: number };
  data: Record<string, unknown>;
  onClose: () => void;
  onSnooze: (target: { threadIds: string[]; accountId: string }) => void;
}) {
  const { t } = useTranslation();
  const threadId = data["threadId"] as string;
  const threads = useThreadStore((s) => s.threads);
  const selectedThreadIds = useThreadStore((s) => s.selectedThreadIds);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const activeLabel = getActiveLabel();
  const labels = useLabelStore((s) => s.labels);
  const openComposer = useComposerStore((s) => s.openComposer);
  const mergeSession = useThreadStore((s) => s.mergeSession);
  const startMergeSession = useThreadStore((s) => s.startMergeSession);
  const addMergeSources = useThreadStore((s) => s.addMergeSources);
  const [quickSteps, setQuickSteps] = useState<DbQuickStep[]>([]);

  useEffect(() => {
    if (!activeAccountId) return;
    getEnabledQuickStepsForAccount(activeAccountId).then(setQuickSteps).catch(() => {
      // quick_steps table may not exist yet before migration
    });
  }, [activeAccountId]);

  // Determine target threads: if right-clicked thread is in multi-select, use all selected; otherwise just this one
  const isInMultiSelect = selectedThreadIds.has(threadId);
  const targetIds = isInMultiSelect && selectedThreadIds.size > 1
    ? [...selectedThreadIds]
    : [threadId];
  const isMulti = targetIds.length > 1;

  const thread = threads.find((t) => t.id === threadId);
  if (!thread || !activeAccountId) {
    return <ContextMenu items={[]} position={position} onClose={onClose} />;
  }

  const isTrashView = activeLabel === "trash";
  const isDraftsView = activeLabel === "drafts";
  const isSpamView = activeLabel === "spam";
  const isTrashed =
    isTrashView ||
    targetIds.some((id) => threads.find((t) => t.id === id)?.labelIds.includes("TRASH"));

  // For single thread: show current state. For multi: be generic
  const isRead = isMulti ? true : thread.isRead;
  const isStarred = isMulti ? false : thread.isStarred;
  const isPinned = isMulti ? false : thread.isPinned;
  const isMuted = isMulti ? false : thread.isMuted;

  const handleReply = async () => {
    const messages = await getMessagesForThread(activeAccountId, thread.id);
    const lastMessage = messages[messages.length - 1];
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
  };

  const handleReplyAll = async () => {
    const messages = await getMessagesForThread(activeAccountId, thread.id);
    const lastMessage = messages[messages.length - 1];
    if (!lastMessage) return;
    const replyTo = lastMessage.reply_to ?? lastMessage.from_address;
    const accountEmail = useAccountStore
      .getState()
      .accounts?.find((a) => a.id === activeAccountId)?.email;
    const { to, cc } = buildReplyAllRecipients({
      replyTo,
      toAddresses: lastMessage.to_addresses,
      ccAddresses: lastMessage.cc_addresses,
      selfEmails: accountEmail ? [accountEmail] : [],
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
  };

  const handleForward = async () => {
    const messages = await getMessagesForThread(activeAccountId, thread.id);
    const lastMessage = messages[messages.length - 1];
    if (!lastMessage) return;
    openComposer({
      mode: "forward",
      to: [],
      subject: `Fwd: ${lastMessage.subject ?? ""}`,
      bodyHtml: buildForwardQuoteHtml(lastMessage),
      threadId: lastMessage.thread_id,
      inReplyToMessageId: lastMessage.id,
    });
  };

  const handleArchive = async () => {
    for (const id of targetIds) {
      await archiveThread(activeAccountId, id, []);
    }
  };

  const handleRestore = async () => {
    for (const id of targetIds) {
      await untrashThread(activeAccountId, id, []);
    }
  };

  const handleDelete = async () => {
    const targetThreads = targetIds
      .map((id) => threads.find((t) => t.id === id))
      .filter((t): t is Thread => Boolean(t));
    const resolvedThreads = await resolveThreadsWithLiveCounts(
      activeAccountId,
      targetIds,
      targetThreads,
    );
    if (isTrashView || isDraftsView) {
      if (
        !(await confirmPermanentThreadDelete(resolvedThreads, targetIds.length, {
          draftsOnly: isDraftsView,
        }))
      ) {
        return;
      }
    } else if (
      hasGroupedThreads(resolvedThreads) &&
      !(await confirmGroupedThreadDelete(resolvedThreads, false))
    ) {
      return;
    }
    for (const id of targetIds) {
      if (isTrashView) {
        await permanentDeleteThread(activeAccountId, id, []);
        await deleteThreadFromDb(activeAccountId, id);
      } else if (isDraftsView) {
        const account = useAccountStore.getState().accounts.find((a) => a.id === activeAccountId);
        if (account?.provider === "imap") {
          useThreadStore.getState().removeThread(id);
          await deleteDraftsForImapThread(activeAccountId, id);
        } else {
          useThreadStore.getState().removeThread(id);
          try {
            const client = await getGmailClient(activeAccountId);
            await deleteDraftsForThread(client, activeAccountId, id);
          } catch (err) {
            console.error("Failed to delete drafts:", err);
          }
        }
      } else {
        await trashThread(activeAccountId, id, []);
      }
    }
  };

  const handlePermanentDelete = async () => {
    const targetThreads = targetIds
      .map((id) => threads.find((t) => t.id === id))
      .filter((t): t is Thread => Boolean(t));
    const resolvedThreads = await resolveThreadsWithLiveCounts(
      activeAccountId,
      targetIds,
      targetThreads,
    );
    if (
      !(await confirmPermanentThreadDelete(resolvedThreads, targetIds.length, {
        draftsOnly: isDraftsView,
      }))
    ) {
      return;
    }
    for (const id of targetIds) {
      if (isDraftsView) {
        const account = useAccountStore.getState().accounts.find((a) => a.id === activeAccountId);
        if (account?.provider === "imap") {
          useThreadStore.getState().removeThread(id);
          await deleteDraftsForImapThread(activeAccountId, id);
        } else {
          useThreadStore.getState().removeThread(id);
          try {
            const client = await getGmailClient(activeAccountId);
            await deleteDraftsForThread(client, activeAccountId, id);
          } catch (err) {
            console.error("Failed to delete drafts:", err);
          }
        }
      } else {
        await permanentDeleteThread(activeAccountId, id, []);
        await deleteThreadFromDb(activeAccountId, id);
      }
    }
  };

  const handleToggleRead = async () => {
    for (const id of targetIds) {
      const t = threads.find((th) => th.id === id);
      if (!t) continue;
      await markThreadRead(activeAccountId, id, [], !t.isRead);
    }
  };

  const handleToggleStar = async () => {
    for (const id of targetIds) {
      const t = threads.find((th) => th.id === id);
      if (!t) continue;
      await starThread(activeAccountId, id, [], !t.isStarred);
    }
  };

  const handleTogglePin = async () => {
    for (const id of targetIds) {
      const t = threads.find((th) => th.id === id);
      if (!t) continue;
      const newPinned = !t.isPinned;
      useThreadStore.getState().updateThread(id, { isPinned: newPinned });
      if (newPinned) {
        await pinThreadDb(activeAccountId, id);
      } else {
        await unpinThreadDb(activeAccountId, id);
      }
    }
  };

  const handleSpam = async () => {
    for (const id of targetIds) {
      await spamThread(activeAccountId, id, [], !isSpamView);
    }
  };

  const handleSnooze = () => {
    onSnooze({ threadIds: [...targetIds], accountId: activeAccountId });
  };

  const handleToggleMute = async () => {
    for (const id of targetIds) {
      const t = threads.find((th) => th.id === id);
      if (!t) continue;
      const newMuted = !t.isMuted;
      if (newMuted) {
        await muteThreadDb(activeAccountId, id);
        await archiveThread(activeAccountId, id, []);
      } else {
        await unmuteThreadDb(activeAccountId, id);
        useThreadStore.getState().updateThread(id, { isMuted: false });
      }
    }
  };

  const handlePopOut = async () => {
    try {
      const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      const windowLabel = `thread-${thread.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
      const url = `index.html?thread=${encodeURIComponent(thread.id)}&account=${encodeURIComponent(thread.accountId)}`;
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
  };

  const handleToggleLabel = async (labelId: string) => {
    for (const id of targetIds) {
      const t = useThreadStore.getState().threads.find((th) => th.id === id);
      if (!t) continue;
      const hasLabel = t.labelIds.includes(labelId);
      if (hasLabel) {
        await removeThreadLabel(activeAccountId, id, labelId);
        useThreadStore.getState().updateThread(id, {
          labelIds: t.labelIds.filter((l) => l !== labelId),
        });
      } else {
        await addThreadLabel(activeAccountId, id, labelId);
        useThreadStore.getState().updateThread(id, {
          labelIds: [...t.labelIds, labelId],
        });
      }
    }
  };

  // Build label submenu items
  const labelItems: ContextMenuItem[] = labels.map((label) => {
    // For single thread, show checkmark if label is applied
    const isApplied = !isMulti && thread.labelIds.includes(label.id);
    return {
      id: `label-${label.id}`,
      label: label.name,
      checked: isApplied,
      action: () => handleToggleLabel(label.id),
    };
  });

  const items: ContextMenuItem[] = [
    {
      id: "reply",
      label: t("contextMenu.reply"),
      icon: Reply,
      shortcut: "r",
      disabled: isMulti,
      action: handleReply,
    },
    {
      id: "reply-all",
      label: t("contextMenu.replyAll"),
      icon: ReplyAll,
      shortcut: "a",
      disabled: isMulti,
      action: handleReplyAll,
    },
    {
      id: "forward",
      label: t("contextMenu.forward"),
      icon: Forward,
      shortcut: "f",
      disabled: isMulti,
      action: handleForward,
    },
    { id: "sep-1", label: "", separator: true },
    ...(isTrashed
      ? [{
        id: "restore",
        label: t("contextMenu.restore"),
        icon: RotateCcw,
        action: handleRestore,
      }]
      : []),
    {
      id: "archive",
      label: t("contextMenu.archive"),
      icon: Archive,
      shortcut: "e",
      action: handleArchive,
    },
    {
      id: "delete",
      label: isTrashView ? t("action.deletePermanent") : t("action.delete"),
      icon: Trash2,
      shortcut: "#",
      danger: isTrashView,
      action: handleDelete,
    },
    ...(!isTrashView
      ? [{
        id: "permanent-delete",
        label: isDraftsView ? t("contextMenu.deleteDraft") : t("contextMenu.deletePermanently"),
        icon: Trash2,
        danger: true,
        action: handlePermanentDelete,
      }]
      : []),
    {
      id: "toggle-read",
      label: isRead ? t("contextMenu.markUnread") : t("contextMenu.markRead"),
      icon: isRead ? Mail : MailOpen,
      action: handleToggleRead,
    },
    {
      id: "toggle-star",
      label: isStarred ? t("contextMenu.unstar") : t("contextMenu.star"),
      icon: Star,
      shortcut: "s",
      action: handleToggleStar,
    },
    { id: "sep-2", label: "", separator: true },
    {
      id: "snooze",
      label: t("contextMenu.snooze"),
      icon: Clock,
      shortcut: "h",
      action: handleSnooze,
    },
    {
      id: "toggle-pin",
      label: isPinned ? t("contextMenu.unpin") : t("action.pin"),
      icon: Pin,
      shortcut: "p",
      action: handleTogglePin,
    },
    {
      id: "toggle-mute",
      label: isMuted ? t("action.unmute") : t("action.mute"),
      icon: VolumeX,
      shortcut: "m",
      action: handleToggleMute,
    },
    {
      id: "spam",
      label: isSpamView ? t("contextMenu.notSpam") : t("contextMenu.reportSpam"),
      icon: Ban,
      shortcut: "!",
      action: handleSpam,
    },
    { id: "sep-3", label: "", separator: true },
    ...(labelItems.length > 0
      ? [{
        id: "apply-label",
        label: t("contextMenu.labels"),
        icon: Tag,
        children: labelItems,
      }]
      : []),
    {
      id: "move-to-folder",
      label: t("action.moveTo"),
      icon: FolderInput,
      shortcut: "v",
      action: () => {
        window.dispatchEvent(new CustomEvent("velo-move-to-folder", { detail: { threadIds: [...targetIds] } }));
      },
    },
    {
      id: "thread-note",
      label: t("action.addNote"),
      icon: StickyNote,
      disabled: isMulti,
      action: () => {
        useThreadStore.getState().selectThread?.(thread.id);
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent("velo-open-thread-note", { detail: { threadId: thread.id } }));
        }, 0);
      },
    },
    {
      id: "move-to-category",
      label: t("contextMenu.category"),
      icon: Layers,
      children: ALL_CATEGORIES.map((cat) => ({
        id: `cat-${cat}`,
        label: t(`category.${cat}` as TranslationKey),
        action: async () => {
          for (const id of targetIds) {
            await setThreadCategory(activeAccountId, id, cat, true);
          }
          window.dispatchEvent(new Event("velo-sync-done"));
        },
      })),
    },
    ...(quickSteps.length > 0
      ? [
        { id: "sep-4", label: "", separator: true },
        {
          id: "quick-steps",
          label: t("contextMenu.quickSteps"),
          icon: Zap,
          children: quickSteps.map((qs) => {
            let parsedActions: QuickStepAction[] = [];
            try {
              parsedActions = JSON.parse(qs.actions_json) as QuickStepAction[];
            } catch { /* ignore */ }
            return {
              id: `qs-${qs.id}`,
              label: qs.name,
              action: async () => {
                const step: QuickStep = {
                  id: qs.id,
                  accountId: qs.account_id,
                  name: qs.name,
                  description: qs.description,
                  shortcut: qs.shortcut,
                  actions: parsedActions,
                  icon: qs.icon,
                  isEnabled: qs.is_enabled === 1,
                  continueOnError: qs.continue_on_error === 1,
                  sortOrder: qs.sort_order,
                  createdAt: qs.created_at,
                };
                await executeQuickStep(step, [...targetIds], activeAccountId);
              },
            };
          }),
        } as ContextMenuItem,
      ]
      : []),
    {
      id: "pop-out",
      label: t("contextMenu.openInNewWindow"),
      icon: ExternalLink,
      disabled: isMulti,
      action: handlePopOut,
    },
    ...(!isMulti
      ? [
        {
          id: "set-merge-target",
          label: t("contextMenu.setMergeTarget"),
          icon: Merge,
          action: () => {
            startMergeSession(activeAccountId, thread);
          },
        },
      ]
      : []),
    ...(mergeSession && mergeSession.accountId === activeAccountId
      ? (() => {
        const pickedThreads = targetIds
          .map((id) => threads.find((th) => th.id === id))
          .filter((th): th is Thread => th !== undefined && th.id !== mergeSession.target.id);
        if (pickedThreads.length === 0) return [];
        return [
          {
            id: "add-to-merge-session",
            label: t("contextMenu.addToMergeSession", { count: pickedThreads.length }),
            icon: Merge,
            action: () => {
              addMergeSources(activeAccountId, pickedThreads);
            },
          },
        ];
      })()
      : []),
    ...(isMulti
      ? [
        {
          id: "merge-threads",
          label: t("contextMenu.mergeThreads", { count: targetIds.length }),
          icon: Merge,
          action: async () => {
            const res = await mergeThreads(activeAccountId, targetIds);
            if (res.success && res.mergedThreadId) {
              useThreadStore.getState().selectThread(res.mergedThreadId);
              navigateToThread(res.mergedThreadId);
            } else if (res.error) {
              console.error("Failed to merge threads:", res.error);
            }
          },
        },
        {
          id: "compare",
          label: t("contextMenu.compareEmails", { count: targetIds.length }),
          icon: Columns2,
          disabled: targetIds.length > 4,
          action: () => {
            openCompareWindow(
              activeAccountId,
              targetIds,
              t("compare.windowTitle", { count: targetIds.length }),
            );
          },
        },
      ]
      : []),
  ];

  return <ContextMenu items={items} position={position} onClose={onClose} />;
}

function MessageMenu({
  position,
  data,
  onClose,
}: {
  position: { x: number; y: number };
  data: Record<string, unknown>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const openComposer = useComposerStore((s) => s.openComposer);

  const messageId = data["messageId"] as string;
  const threadId = data["threadId"] as string;
  const accountId = data["accountId"] as string | null;
  const fromAddress = data["fromAddress"] as string | null;
  const fromName = data["fromName"] as string | null;
  const replyTo = data["replyTo"] as string | null;
  const toAddresses = data["toAddresses"] as string | null;
  const ccAddresses = data["ccAddresses"] as string | null;
  const subject = data["subject"] as string | null;
  const date = data["date"] as string | number;
  const bodyHtml = data["bodyHtml"] as string | null;
  const bodyText = data["bodyText"] as string | null;

  const msg = { from_name: fromName, from_address: fromAddress, date, body_html: bodyHtml, body_text: bodyText, subject, to_addresses: toAddresses };

  const handleReply = () => {
    const replyAddr = replyTo ?? fromAddress;
    openComposer({
      mode: "reply",
      to: replyAddr ? [replyAddr] : [],
      subject: `Re: ${subject ?? ""}`,
      bodyHtml: buildReplyQuoteHtml(msg),
      threadId,
      inReplyToMessageId: messageId,
    });
  };

  const handleReplyAll = () => {
    const replyAddr = replyTo ?? fromAddress;
    const accountEmail = accountId
      ? useAccountStore.getState().accounts?.find((a) => a.id === accountId)?.email
      : undefined;
    const { to, cc } = buildReplyAllRecipients({
      replyTo: replyAddr,
      toAddresses,
      ccAddresses,
      selfEmails: accountEmail ? [accountEmail] : [],
    });
    openComposer({
      mode: "replyAll",
      to,
      cc,
      subject: `Re: ${subject ?? ""}`,
      bodyHtml: buildReplyQuoteHtml(msg),
      threadId,
      inReplyToMessageId: messageId,
    });
  };

  const handleForward = () => {
    openComposer({
      mode: "forward",
      to: [],
      subject: `Fwd: ${subject ?? ""}`,
      bodyHtml: buildForwardQuoteHtml(msg),
      threadId,
      inReplyToMessageId: messageId,
    });
  };

  const handleCopy = async () => {
    const text = bodyText ?? "";
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Fallback: no-op in non-secure contexts
    }
  };

  const items: ContextMenuItem[] = [
    {
      id: "reply",
      label: t("contextMenu.reply"),
      icon: Reply,
      shortcut: "r",
      action: handleReply,
    },
    {
      id: "reply-all",
      label: t("contextMenu.replyAll"),
      icon: ReplyAll,
      shortcut: "a",
      action: handleReplyAll,
    },
    {
      id: "forward",
      label: t("contextMenu.forward"),
      icon: Forward,
      shortcut: "f",
      action: handleForward,
    },
    { id: "sep-1", label: "", separator: true },
    {
      id: "copy-text",
      label: t("contextMenu.copyText"),
      icon: Copy,
      action: handleCopy,
    },
    ...(accountId
      ? [
        { id: "sep-2", label: "", separator: true },
        {
          id: "view-source",
          label: t("contextMenu.viewSourceAlt"),
          icon: Code,
          action: () => {
            window.dispatchEvent(
              new CustomEvent("velo-view-raw-message", {
                detail: { messageId, accountId },
              }),
            );
          },
        },
      ]
      : []),
  ];

  return <ContextMenu items={items} position={position} onClose={onClose} />;
}
