import { useUIStore } from "@/stores/uiStore";
import { useThreadStore } from "@/stores/threadStore";
import { getEmailProvider } from "@/services/email/providerFactory";
import { enqueuePendingOperation } from "@/services/db/pendingOperations";
import { classifyError } from "@/utils/networkErrors";
import { getDb } from "@/services/db/connection";
import { navigateToThread, getSelectedThreadId } from "@/router/navigate";

// ---------------------------------------------------------------------------
// Action types
// ---------------------------------------------------------------------------

export type EmailAction =
  | { type: "archive"; threadId: string; messageIds: string[] }
  | { type: "trash"; threadId: string; messageIds: string[] }
  | { type: "untrash"; threadId: string; messageIds: string[] }
  | { type: "permanentDelete"; threadId: string; messageIds: string[] }
  | {
      type: "markRead";
      threadId: string;
      messageIds: string[];
      read: boolean;
    }
  | {
      type: "star";
      threadId: string;
      messageIds: string[];
      starred: boolean;
    }
  | {
      type: "spam";
      threadId: string;
      messageIds: string[];
      isSpam: boolean;
    }
  | {
      type: "moveToFolder";
      threadId: string;
      messageIds: string[];
      folderPath: string;
    }
  | { type: "addLabel"; threadId: string; labelId: string }
  | { type: "removeLabel"; threadId: string; labelId: string }
  | {
      type: "sendMessage";
      rawBase64Url: string;
      threadId?: string;
    }
  | {
      type: "createDraft";
      rawBase64Url: string;
      threadId?: string;
    }
  | {
      type: "updateDraft";
      draftId: string;
      rawBase64Url: string;
      threadId?: string;
    }
  | { type: "deleteDraft"; draftId: string; threadId?: string };

// ---------------------------------------------------------------------------
// Result type
// ---------------------------------------------------------------------------

export interface ActionResult {
  success: boolean;
  queued?: boolean;
  error?: string;
  data?: unknown;
}

// ---------------------------------------------------------------------------
// Optimistic UI helpers
// ---------------------------------------------------------------------------

function getNextThreadId(currentId: string): string | null {
  // Only auto-advance if the removed thread is the one being viewed
  const selectedId = getSelectedThreadId();
  if (selectedId !== currentId) return null;
  const { threads } = useThreadStore.getState();
  const idx = threads.findIndex((t) => t.id === currentId);
  if (idx === -1) return null;
  // Prefer next thread, fall back to previous
  const next = threads[idx + 1];
  if (next) return next.id;
  const prev = threads[idx - 1];
  if (prev) return prev.id;
  return null;
}

function applyOptimisticUpdate(action: EmailAction): void {
  const store = useThreadStore.getState();
  switch (action.type) {
    case "archive":
    case "trash":
    case "untrash":
    case "permanentDelete":
    case "spam":
    case "moveToFolder": {
      const nextId = getNextThreadId(action.threadId);
      store.removeThread(action.threadId);
      if (nextId) {
        navigateToThread(nextId);
      }
      break;
    }
    case "markRead":
      store.updateThread(action.threadId, { isRead: action.read });
      break;
    case "star":
      store.updateThread(action.threadId, { isStarred: action.starred });
      break;
    case "addLabel":
    case "removeLabel":
    case "sendMessage":
    case "createDraft":
    case "updateDraft":
    case "deleteDraft":
      // No universal optimistic update for these
      break;
  }
}

function revertOptimisticUpdate(action: EmailAction): void {
  const store = useThreadStore.getState();
  switch (action.type) {
    case "markRead":
      store.updateThread(action.threadId, { isRead: !action.read });
      break;
    case "star":
      store.updateThread(action.threadId, { isStarred: !action.starred });
      break;
    // For removes (archive/trash/spam/move), we can't easily restore the thread
    // to the list from here. The next sync will fix it.
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Local DB updates (so offline reads reflect changes)
// ---------------------------------------------------------------------------

async function resolveThreadMessageIds(
  accountId: string,
  action: EmailAction,
): Promise<EmailAction> {
  if (!("messageIds" in action) || action.messageIds.length > 0) {
    return action;
  }

  try {
    const db = await getDb();
    const rows = await db.select<{ id: string }[]>(
      "SELECT id FROM messages WHERE account_id = $1 AND thread_id = $2",
      [accountId, action.threadId],
    );
    if (rows.length > 0) {
      return { ...action, messageIds: rows.map((r) => r.id) };
    }
  } catch (err) {
    console.warn("Failed to resolve thread messageIds:", err);
  }
  return action;
}

async function resolveLabelAndImapFolder(
  db: Awaited<ReturnType<typeof getDb>>,
  accountId: string,
  idOrPath: string,
  specialUse?: string,
): Promise<{ labelId: string | null; folderPath: string | null }> {
  const rows = await db.select<{ id: string; imap_folder_path: string | null }[]>(
    `SELECT id, imap_folder_path FROM labels
     WHERE account_id = $1
       AND (id = $2 OR imap_folder_path = $2${specialUse ? " OR imap_special_use = $3" : ""})
     LIMIT 1`,
    specialUse ? [accountId, idOrPath, specialUse] : [accountId, idOrPath],
  );
  return {
    labelId: rows[0]?.id ?? null,
    folderPath: rows[0]?.imap_folder_path ?? null,
  };
}

async function applyLocalDbUpdate(
  accountId: string,
  action: EmailAction,
): Promise<void> {
  const db = await getDb();
  switch (action.type) {
    case "markRead":
      await db.execute(
        "UPDATE threads SET is_read = $1 WHERE account_id = $2 AND id = $3",
        [action.read ? 1 : 0, accountId, action.threadId],
      );
      await db.execute(
        "UPDATE messages SET is_read = $1 WHERE account_id = $2 AND thread_id = $3",
        [action.read ? 1 : 0, accountId, action.threadId],
      );
      if (action.read) {
        await db.execute(
          "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'UNREAD'",
          [accountId, action.threadId],
        );
      } else {
        await db.execute(
          "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'UNREAD')",
          [accountId, action.threadId],
        );
      }
      break;
    case "star":
      await db.execute(
        "UPDATE threads SET is_starred = $1 WHERE account_id = $2 AND id = $3",
        [action.starred ? 1 : 0, accountId, action.threadId],
      );
      await db.execute(
        "UPDATE messages SET is_starred = $1 WHERE account_id = $2 AND thread_id = $3",
        [action.starred ? 1 : 0, accountId, action.threadId],
      );
      if (action.starred) {
        await db.execute(
          "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'STARRED')",
          [accountId, action.threadId],
        );
      } else {
        await db.execute(
          "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'STARRED'",
          [accountId, action.threadId],
        );
      }
      break;
    case "archive": {
      const arch = await resolveLabelAndImapFolder(db, accountId, "archive", "\\Archive");
      if (arch.folderPath) {
        // IMAP: move out of source folders into Archive folder
        await db.execute(
          "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id NOT IN ('UNREAD', 'STARRED')",
          [accountId, action.threadId],
        );
        if (arch.labelId) {
          await db.execute(
            "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
            [accountId, action.threadId, arch.labelId],
          );
        }
        await db.execute(
          "UPDATE messages SET imap_folder = $1, imap_uid = NULL WHERE account_id = $2 AND thread_id = $3",
          [arch.folderPath, accountId, action.threadId],
        );
      } else {
        await db.execute(
          "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'INBOX'",
          [accountId, action.threadId],
        );
      }
      break;
    }
    case "trash": {
      const trash = await resolveLabelAndImapFolder(db, accountId, "TRASH", "\\Trash");
      await db.execute(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id NOT IN ('UNREAD', 'STARRED')",
        [accountId, action.threadId],
      );
      await db.execute(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'TRASH')",
        [accountId, action.threadId],
      );
      if (trash.folderPath) {
        await db.execute(
          "UPDATE messages SET imap_folder = $1, imap_uid = NULL WHERE account_id = $2 AND thread_id = $3",
          [trash.folderPath, accountId, action.threadId],
        );
      }
      break;
    }
    case "untrash": {
      const trash = await resolveLabelAndImapFolder(db, accountId, "TRASH", "\\Trash");
      const removeIds =
        trash.labelId && trash.labelId !== "TRASH" ? ["TRASH", trash.labelId] : ["TRASH"];
      for (const lid of removeIds) {
        await db.execute(
          "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = $3",
          [accountId, action.threadId, lid],
        );
      }
      await db.execute(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'INBOX')",
        [accountId, action.threadId],
      );
      await db.execute(
        "UPDATE messages SET imap_folder = 'INBOX', imap_uid = NULL WHERE account_id = $1 AND thread_id = $2 AND imap_folder IS NOT NULL",
        [accountId, action.threadId],
      );
      break;
    }
    case "permanentDelete":
      await db.execute(
        "DELETE FROM threads WHERE account_id = $1 AND id = $2",
        [accountId, action.threadId],
      );
      break;
    case "spam":
      if (action.isSpam) {
        const junk = await resolveLabelAndImapFolder(db, accountId, "SPAM", "\\Junk");
        await db.execute(
          "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id NOT IN ('UNREAD', 'STARRED')",
          [accountId, action.threadId],
        );
        await db.execute(
          "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'SPAM')",
          [accountId, action.threadId],
        );
        if (junk.folderPath) {
          await db.execute(
            "UPDATE messages SET imap_folder = $1, imap_uid = NULL WHERE account_id = $2 AND thread_id = $3",
            [junk.folderPath, accountId, action.threadId],
          );
        }
      } else {
        await db.execute(
          "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'SPAM'",
          [accountId, action.threadId],
        );
        await db.execute(
          "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'INBOX')",
          [accountId, action.threadId],
        );
        await db.execute(
          "UPDATE messages SET imap_folder = 'INBOX', imap_uid = NULL WHERE account_id = $1 AND thread_id = $2 AND imap_folder IS NOT NULL",
          [accountId, action.threadId],
        );
      }
      break;
    case "moveToFolder": {
      const dest = await resolveLabelAndImapFolder(db, accountId, action.folderPath);
      const targetLabelId =
        dest.labelId ??
        (action.folderPath.toUpperCase() === "INBOX"
          ? "INBOX"
          : action.folderPath.startsWith("folder-")
            ? action.folderPath
            : `folder-${action.folderPath}`);
      const targetFolderPath = dest.folderPath ?? action.folderPath;

      await db.execute(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id NOT IN ('UNREAD', 'STARRED')",
        [accountId, action.threadId],
      );
      await db.execute(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
        [accountId, action.threadId, targetLabelId],
      );
      await db.execute(
        "UPDATE messages SET imap_folder = $1, imap_uid = NULL WHERE account_id = $2 AND thread_id = $3",
        [targetFolderPath, accountId, action.threadId],
      );
      break;
    }
    case "addLabel":
      await db.execute(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
        [accountId, action.threadId, action.labelId],
      );
      break;
    case "removeLabel":
      await db.execute(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = $3",
        [accountId, action.threadId, action.labelId],
      );
      break;
    case "deleteDraft": {
      const matchedMsgs = await db.select<{ id: string; thread_id: string }[]>(
        "SELECT id, thread_id FROM messages WHERE account_id = $1 AND id = $2",
        [accountId, action.draftId],
      );
      const targetThreadId = matchedMsgs[0]?.thread_id ?? action.threadId ?? null;
      if (matchedMsgs.length > 0) {
        await db.execute(
          "DELETE FROM messages WHERE account_id = $1 AND id = $2",
          [accountId, action.draftId],
        );
      } else if (targetThreadId) {
        // Provider draft IDs (e.g. Gmail draft resource ID) may differ from messages.id;
        // clean up the local message only if it is the sole message in a DRAFT thread.
        const threadMsgs = await db.select<{ id: string }[]>(
          "SELECT id FROM messages WHERE account_id = $1 AND thread_id = $2",
          [accountId, targetThreadId],
        );
        if (threadMsgs.length === 1 && threadMsgs[0]) {
          const draftLabels = await db.select<{ label_id: string }[]>(
            "SELECT label_id FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'DRAFT'",
            [accountId, targetThreadId],
          );
          if (draftLabels.length > 0) {
            await db.execute(
              "DELETE FROM messages WHERE account_id = $1 AND id = $2",
              [accountId, threadMsgs[0].id],
            );
          }
        }
      }

      if (targetThreadId) {
        const remaining = await db.select<{ id: string }[]>(
          "SELECT id FROM messages WHERE account_id = $1 AND thread_id = $2 LIMIT 1",
          [accountId, targetThreadId],
        );
        if (remaining.length === 0) {
          await db.execute(
            "DELETE FROM threads WHERE account_id = $1 AND id = $2",
            [accountId, targetThreadId],
          );
          useThreadStore.getState().removeThread(targetThreadId);
        }
      }
      break;
    }
    default:
      break;
  }

  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("velo-counts-changed"));
  }
}

// ---------------------------------------------------------------------------
// Core execution
// ---------------------------------------------------------------------------

function getResourceId(action: EmailAction): string {
  if ("threadId" in action && action.threadId) return action.threadId;
  if ("draftId" in action) return action.draftId;
  return crypto.randomUUID();
}

function actionToParams(action: EmailAction): Record<string, unknown> {
  // Strip the type field — it's stored separately as operation_type
  const { type: _, ...rest } = action;
  return rest;
}

async function executeViaProvider(
  accountId: string,
  action: EmailAction,
): Promise<unknown> {
  const provider = await getEmailProvider(accountId);
  switch (action.type) {
    case "archive":
      return provider.archive(action.threadId, action.messageIds);
    case "trash":
      return provider.trash(action.threadId, action.messageIds);
    case "untrash":
      return provider.untrash(action.threadId, action.messageIds);
    case "permanentDelete":
      return provider.permanentDelete(action.threadId, action.messageIds);
    case "markRead":
      return provider.markRead(
        action.threadId,
        action.messageIds,
        action.read,
      );
    case "star":
      return provider.star(
        action.threadId,
        action.messageIds,
        action.starred,
      );
    case "spam":
      return provider.spam(
        action.threadId,
        action.messageIds,
        action.isSpam,
      );
    case "moveToFolder":
      return provider.moveToFolder(
        action.threadId,
        action.messageIds,
        action.folderPath,
      );
    case "addLabel":
      return provider.addLabel(action.threadId, action.labelId);
    case "removeLabel":
      return provider.removeLabel(action.threadId, action.labelId);
    case "sendMessage":
      return provider.sendMessage(action.rawBase64Url, action.threadId);
    case "createDraft":
      return provider.createDraft(action.rawBase64Url, action.threadId);
    case "updateDraft":
      return provider.updateDraft(
        action.draftId,
        action.rawBase64Url,
        action.threadId,
      );
    case "deleteDraft":
      return provider.deleteDraft(action.draftId);
  }
}

export async function executeEmailAction(
  accountId: string,
  action: EmailAction,
): Promise<ActionResult> {
  // 1. Optimistic UI update
  applyOptimisticUpdate(action);

  // Resolve real messageIds from DB BEFORE local DB mutations (needed for IMAP actions)
  const resolvedAction = await resolveThreadMessageIds(accountId, action);

  // 2. Local DB update
  try {
    await applyLocalDbUpdate(accountId, resolvedAction);
  } catch (err) {
    console.warn("Local DB update failed:", err);
  }

  // 3. If offline, queue
  if (!useUIStore.getState().isOnline) {
    await enqueuePendingOperation(
      accountId,
      resolvedAction.type,
      getResourceId(resolvedAction),
      actionToParams(resolvedAction),
    );
    return { success: true, queued: true };
  }

  // 4. Try online execution
  try {
    const data = await executeViaProvider(accountId, resolvedAction);
    return { success: true, data };
  } catch (err) {
    const classified = classifyError(err);

    if (classified.isRetryable) {
      // Queue for retry
      await enqueuePendingOperation(
        accountId,
        resolvedAction.type,
        getResourceId(resolvedAction),
        actionToParams(resolvedAction),
      );
      return { success: true, queued: true };
    }

    // Permanent error — revert optimistic update
    revertOptimisticUpdate(resolvedAction);
    console.error(`Email action ${resolvedAction.type} failed permanently:`, err);
    return { success: false, error: classified.message };
  }
}

// ---------------------------------------------------------------------------
// Execute a queued operation (used by queue processor)
// ---------------------------------------------------------------------------

export async function executeQueuedAction(
  accountId: string,
  operationType: string,
  params: Record<string, unknown>,
): Promise<void> {
  const action = { type: operationType, ...params } as EmailAction;
  await executeViaProvider(accountId, action);
}

// ---------------------------------------------------------------------------
// Convenience wrappers
// ---------------------------------------------------------------------------

export function archiveThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "archive",
    threadId,
    messageIds,
  });
}

export function trashThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "trash",
    threadId,
    messageIds,
  });
}

export function untrashThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "untrash",
    threadId,
    messageIds,
  });
}

export function permanentDeleteThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "permanentDelete",
    threadId,
    messageIds,
  });
}

export function markThreadRead(
  accountId: string,
  threadId: string,
  messageIds: string[],
  read: boolean,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "markRead",
    threadId,
    messageIds,
    read,
  });
}

export function starThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
  starred: boolean,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "star",
    threadId,
    messageIds,
    starred,
  });
}

export function spamThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
  isSpam: boolean,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "spam",
    threadId,
    messageIds,
    isSpam,
  });
}

export function moveThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
  folderPath: string,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "moveToFolder",
    threadId,
    messageIds,
    folderPath,
  });
}

export function addThreadLabel(
  accountId: string,
  threadId: string,
  labelId: string,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "addLabel",
    threadId,
    labelId,
  });
}

export function removeThreadLabel(
  accountId: string,
  threadId: string,
  labelId: string,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "removeLabel",
    threadId,
    labelId,
  });
}

export async function sendEmail(
  accountId: string,
  rawBase64Url: string,
  threadId?: string,
): Promise<ActionResult> {
  const result = await executeEmailAction(accountId, {
    type: "sendMessage",
    rawBase64Url,
    threadId,
  });

  // Notify the UI to refresh (so sent message appears in Sent folder)
  if (result.success) {
    window.dispatchEvent(new Event("velo-sync-done"));
  }

  return result;
}

export function createDraft(
  accountId: string,
  rawBase64Url: string,
  threadId?: string,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "createDraft",
    rawBase64Url,
    threadId,
  });
}

export function updateDraft(
  accountId: string,
  draftId: string,
  rawBase64Url: string,
  threadId?: string,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "updateDraft",
    draftId,
    rawBase64Url,
    threadId,
  });
}

export function deleteDraft(
  accountId: string,
  draftId: string,
  threadId?: string,
): Promise<ActionResult> {
  return executeEmailAction(accountId, { type: "deleteDraft", draftId, threadId });
}
