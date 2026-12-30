import { useUIStore } from "@/stores/uiStore";
import { useThreadStore } from "@/stores/threadStore";
import { useActionToastStore } from "@/stores/actionToastStore";
import { getEmailProvider } from "@/services/email/providerFactory";
import { enqueuePendingOperation } from "@/services/db/pendingOperations";
import { classifyError } from "@/utils/networkErrors";
import { getDb } from "@/services/db/connection";
import { recomputeThreadStats, deleteThreadIfEmpty } from "@/services/db/threads";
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

function notifyUndoableAction(accountId: string, action: EmailAction): void {
  if (typeof window === "undefined") return;
  const toastStore = useActionToastStore.getState();
  if (action.type === "archive") {
    toastStore.pushUndoable("archive", () =>
      addThreadLabel(accountId, action.threadId, "INBOX"),
    );
  } else if (action.type === "trash") {
    toastStore.pushUndoable("trash", () =>
      untrashThread(accountId, action.threadId, []),
    );
  } else if (action.type === "spam" && action.isSpam) {
    toastStore.pushUndoable("spam", () =>
      spamThread(accountId, action.threadId, [], false),
    );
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
    notifyUndoableAction(accountId, resolvedAction);
    return { success: true, queued: true };
  }

  // 4. Try online execution
  try {
    const data = await executeViaProvider(accountId, resolvedAction);
    notifyUndoableAction(accountId, resolvedAction);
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
      notifyUndoableAction(accountId, resolvedAction);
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

// ---------------------------------------------------------------------------
// Thread splitting & single-message deletion
// ---------------------------------------------------------------------------

interface ThreadMessageRow {
  id: string;
  account_id: string;
  thread_id: string;
  subject: string | null;
  snippet: string | null;
  date: number;
  is_read: number;
  is_starred: number;
  imap_folder: string | null;
}

function dispatchThreadListEvents(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("velo-sync-done"));
    window.dispatchEvent(new Event("velo-counts-changed"));
  }
}

async function loadThreadContext(
  db: Awaited<ReturnType<typeof getDb>>,
  accountId: string,
  threadId: string,
) {
  const messages = await db.select<ThreadMessageRow[]>(
    `SELECT id, account_id, thread_id, subject, snippet, date, is_read, is_starred, imap_folder
     FROM messages WHERE account_id = $1 AND thread_id = $2 ORDER BY date ASC`,
    [accountId, threadId],
  );
  const labelRows = await db.select<{ label_id: string }[]>(
    "SELECT label_id FROM thread_labels WHERE account_id = $1 AND thread_id = $2",
    [accountId, threadId],
  );
  const folderRows = await db.select<{ id: string; imap_folder_path: string }[]>(
    "SELECT id, imap_folder_path FROM labels WHERE account_id = $1 AND imap_folder_path IS NOT NULL",
    [accountId],
  );
  const catRows = await db.select<{ category: string }[]>(
    "SELECT category FROM thread_categories WHERE account_id = $1 AND thread_id = $2 LIMIT 1",
    [accountId, threadId],
  );

  const folderPathToLabelId = new Map<string, string>();
  const allFolderLabelIds = new Set<string>();
  for (const row of folderRows) {
    folderPathToLabelId.set(row.imap_folder_path, row.id);
    allFolderLabelIds.add(row.id);
  }

  return {
    messages,
    originalLabels: labelRows.map((r) => r.label_id),
    folderPathToLabelId,
    allFolderLabelIds,
    category: catRows[0]?.category ?? null,
  };
}

function buildStandaloneLabelsForMessage(
  msg: ThreadMessageRow,
  originalLabels: string[],
  folderPathToLabelId: Map<string, string>,
  allFolderLabelIds: Set<string>,
): string[] {
  const mappedFolderLabel = msg.imap_folder
    ? folderPathToLabelId.get(msg.imap_folder)
    : undefined;

  const labels = new Set<string>();
  for (const labelId of originalLabels) {
    if (labelId === "UNREAD" || labelId === "STARRED") continue;
    if (mappedFolderLabel && allFolderLabelIds.has(labelId)) continue;
    labels.add(labelId);
  }
  if (mappedFolderLabel) {
    labels.add(mappedFolderLabel);
  }
  if (!msg.is_read) labels.add("UNREAD");
  if (msg.is_starred) labels.add("STARRED");
  return Array.from(labels);
}

async function moveMessageToStandaloneThread(
  db: Awaited<ReturnType<typeof getDb>>,
  accountId: string,
  msg: ThreadMessageRow,
  newThreadId: string,
  labels: string[],
  category: string | null,
): Promise<void> {
  const attRows = await db.select<{ has_att: number }[]>(
    `SELECT CASE WHEN EXISTS (
       SELECT 1 FROM attachments WHERE account_id = $1 AND message_id = $2 AND is_inline = 0
     ) THEN 1 ELSE 0 END AS has_att`,
    [accountId, msg.id],
  );
  const hasAtt = attRows[0]?.has_att ? 1 : 0;

  await db.execute(
    `INSERT INTO threads (id, account_id, subject, snippet, last_message_at, message_count, is_read, is_starred, is_important, has_attachments)
     VALUES ($1, $2, $3, $4, $5, 1, $6, $7, 0, $8)
     ON CONFLICT(account_id, id) DO UPDATE SET
       subject = $3, snippet = $4, last_message_at = $5, message_count = 1,
       is_read = $6, is_starred = $7, has_attachments = $8`,
    [newThreadId, accountId, msg.subject, msg.snippet, msg.date, msg.is_read ? 1 : 0, msg.is_starred ? 1 : 0, hasAtt],
  );

  await db.execute(
    "UPDATE messages SET thread_id = $1 WHERE account_id = $2 AND id = $3",
    [newThreadId, accountId, msg.id],
  );

  await db.execute(
    "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2",
    [accountId, newThreadId],
  );
  for (const labelId of labels) {
    await db.execute(
      "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
      [accountId, newThreadId, labelId],
    );
  }

  if (category) {
    await db.execute(
      "INSERT OR IGNORE INTO thread_categories (account_id, thread_id, category) VALUES ($1, $2, $3)",
      [accountId, newThreadId, category],
    );
  }
}

async function syncSourceThreadAfterMessageRemoval(
  db: Awaited<ReturnType<typeof getDb>>,
  accountId: string,
  threadId: string,
  remainingMessages: ThreadMessageRow[],
  originalLabels: string[],
  folderPathToLabelId: Map<string, string>,
  allFolderLabelIds: Set<string>,
): Promise<void> {
  if (remainingMessages.length === 0) {
    await db.execute(
      "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2",
      [accountId, threadId],
    );
    await deleteThreadIfEmpty(accountId, threadId);
    useThreadStore.getState().removeThread(threadId);
    return;
  }

  // Reconcile folder labels (for IMAP) and aggregate UNREAD/STARRED labels
  const hasImapFolders = remainingMessages.some((m) => m.imap_folder !== null);
  const nextLabels = new Set<string>();
  const remainingFolderLabels = new Set<string>();
  for (const m of remainingMessages) {
    const fl = m.imap_folder ? folderPathToLabelId.get(m.imap_folder) : undefined;
    if (fl) remainingFolderLabels.add(fl);
  }

  for (const labelId of originalLabels) {
    if (labelId === "UNREAD" || labelId === "STARRED") continue;
    if (hasImapFolders && allFolderLabelIds.has(labelId) && !remainingFolderLabels.has(labelId)) {
      continue;
    }
    nextLabels.add(labelId);
  }
  for (const fl of remainingFolderLabels) {
    nextLabels.add(fl);
  }
  if (remainingMessages.some((m) => !m.is_read)) nextLabels.add("UNREAD");
  if (remainingMessages.some((m) => m.is_starred)) nextLabels.add("STARRED");

  await db.execute(
    "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2",
    [accountId, threadId],
  );
  for (const labelId of nextLabels) {
    await db.execute(
      "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
      [accountId, threadId, labelId],
    );
  }

  const stats = await recomputeThreadStats(accountId, threadId);
  if (stats) {
    useThreadStore.getState().updateThread(threadId, {
      messageCount: stats.messageCount,
      isRead: stats.isRead,
      isStarred: stats.isStarred,
    });
  }
}

function makeSplitThreadId(messageId: string, existingThreadId: string): string {
  const candidate = messageId.startsWith("split-") ? messageId : `split-${messageId}`;
  return candidate === existingThreadId ? `split-${messageId}-solo` : candidate;
}

/**
 * Split a grouped multi-message thread so every message becomes its own standalone
 * conversation in the email list. Keeps the newest message in `threadId` so any
 * active view remains valid and moves earlier messages into `split-<messageId>`.
 */
export async function splitThread(
  accountId: string,
  threadId: string,
): Promise<{ success: boolean; splitThreadIds: string[]; error?: string }> {
  try {
    const db = await getDb();
    const {
      messages,
      originalLabels,
      folderPathToLabelId,
      allFolderLabelIds,
      category,
    } = await loadThreadContext(db, accountId, threadId);

    if (messages.length <= 1) {
      return { success: true, splitThreadIds: [threadId] };
    }

    const keeper = messages[messages.length - 1]!;
    const toSplit = messages.slice(0, -1);
    const createdIds: string[] = [];

    for (const msg of toSplit) {
      const newThreadId = makeSplitThreadId(msg.id, threadId);
      const msgLabels = buildStandaloneLabelsForMessage(
        msg,
        originalLabels,
        folderPathToLabelId,
        allFolderLabelIds,
      );
      await moveMessageToStandaloneThread(db, accountId, msg, newThreadId, msgLabels, category);
      createdIds.push(newThreadId);
    }

    await syncSourceThreadAfterMessageRemoval(
      db,
      accountId,
      threadId,
      [keeper],
      originalLabels,
      folderPathToLabelId,
      allFolderLabelIds,
    );

    dispatchThreadListEvents();
    return { success: true, splitThreadIds: [threadId, ...createdIds] };
  } catch (err) {
    const classified = classifyError(err);
    return { success: false, splitThreadIds: [], error: classified.message };
  }
}

/**
 * Ungroup a single message out of a multi-message thread into its own standalone thread.
 */
export async function ungroupMessageFromThread(
  accountId: string,
  threadId: string,
  messageId: string,
): Promise<{ success: boolean; newThreadId?: string; error?: string }> {
  try {
    const db = await getDb();
    const {
      messages,
      originalLabels,
      folderPathToLabelId,
      allFolderLabelIds,
      category,
    } = await loadThreadContext(db, accountId, threadId);

    if (messages.length <= 1) {
      return { success: true, newThreadId: threadId };
    }

    const targetMsg = messages.find((m) => m.id === messageId);
    if (!targetMsg) {
      return { success: false, error: "Message not found in thread" };
    }

    const newThreadId = makeSplitThreadId(targetMsg.id, threadId);
    const msgLabels = buildStandaloneLabelsForMessage(
      targetMsg,
      originalLabels,
      folderPathToLabelId,
      allFolderLabelIds,
    );
    await moveMessageToStandaloneThread(db, accountId, targetMsg, newThreadId, msgLabels, category);

    const remaining = messages.filter((m) => m.id !== messageId);
    await syncSourceThreadAfterMessageRemoval(
      db,
      accountId,
      threadId,
      remaining,
      originalLabels,
      folderPathToLabelId,
      allFolderLabelIds,
    );

    dispatchThreadListEvents();
    return { success: true, newThreadId };
  } catch (err) {
    const classified = classifyError(err);
    return { success: false, error: classified.message };
  }
}

/**
 * Delete or trash a single message inside a thread without affecting sibling messages.
 */
export async function deleteSingleMessage(
  accountId: string,
  threadId: string,
  messageId: string,
  permanent: boolean = false,
): Promise<ActionResult> {
  try {
    const db = await getDb();
    const {
      messages,
      originalLabels,
      folderPathToLabelId,
      allFolderLabelIds,
    } = await loadThreadContext(db, accountId, threadId);

    if (messages.length <= 1) {
      return permanent
        ? permanentDeleteThread(accountId, threadId, [messageId])
        : trashThread(accountId, threadId, [messageId]);
    }

    const targetMsg = messages.find((m) => m.id === messageId);
    if (!targetMsg) {
      return { success: false, error: "Message not found in thread" };
    }

    if (!useUIStore.getState().isOnline) {
      return { success: false, error: "Offline: cannot delete individual message" };
    }

    const provider = await getEmailProvider(accountId);
    if (permanent) {
      if (provider.permanentDeleteMessage) {
        await provider.permanentDeleteMessage(messageId);
      } else {
        await provider.permanentDelete(threadId, [messageId]);
      }

      await db.execute(
        "DELETE FROM attachments WHERE account_id = $1 AND message_id = $2",
        [accountId, messageId],
      );
      await db.execute(
        "DELETE FROM messages WHERE account_id = $1 AND id = $2",
        [accountId, messageId],
      );
    } else {
      if (provider.trashMessage) {
        await provider.trashMessage(messageId);
      } else {
        await provider.trash(threadId, [messageId]);
      }

      // Move single trashed message into its own TRASH thread so Trash view shows only this message
      const trashFolderRows = await db.select<{ imap_folder_path: string }[]>(
        "SELECT imap_folder_path FROM labels WHERE account_id = $1 AND id = 'TRASH' AND imap_folder_path IS NOT NULL LIMIT 1",
        [accountId],
      );
      const trashFolderPath = trashFolderRows[0]?.imap_folder_path ?? null;
      if (trashFolderPath) {
        await db.execute(
          "UPDATE messages SET imap_folder = $1, imap_uid = NULL WHERE account_id = $2 AND id = $3",
          [trashFolderPath, accountId, messageId],
        );
      }
      const trashLabels = targetMsg.is_read ? ["TRASH"] : ["TRASH", "UNREAD"];
      await moveMessageToStandaloneThread(
        db,
        accountId,
        targetMsg,
        `trash-${messageId}`,
        trashLabels,
        null,
      );
    }

    const remaining = messages.filter((m) => m.id !== messageId);
    await syncSourceThreadAfterMessageRemoval(
      db,
      accountId,
      threadId,
      remaining,
      originalLabels,
      folderPathToLabelId,
      allFolderLabelIds,
    );

    dispatchThreadListEvents();
    return { success: true };
  } catch (err) {
    const classified = classifyError(err);
    return { success: false, error: classified.message };
  }
}

/**
 * Manually merge 2 or more threads into a single grouped conversation thread.
 * Moves all messages, per-message notes, thread notes, tasks, follow-ups,
 * scheduled emails, and merged labels into the canonical target thread.
 */
export async function mergeThreads(
  accountId: string,
  threadIds: string[],
  preferredTargetThreadId?: string,
): Promise<{ success: boolean; mergedThreadId?: string; error?: string }> {
  const uniqueIds = [...new Set(threadIds.filter(Boolean))];
  if (uniqueIds.length === 0) {
    return { success: false, error: "No threads selected" };
  }
  if (uniqueIds.length === 1) {
    return { success: true, mergedThreadId: uniqueIds[0] };
  }

  try {
    const db = await getDb();
    const placeholders = uniqueIds.map((_, i) => `$${i + 2}`).join(", ");
    const threadRows = await db.select<
      {
        id: string;
        subject: string | null;
        last_message_at: number | null;
        is_pinned: number;
        is_muted: number;
      }[]
    >(
      `SELECT id, subject, last_message_at, is_pinned, is_muted
       FROM threads
       WHERE account_id = $1 AND id IN (${placeholders})`,
      [accountId, ...uniqueIds],
    );

    if (threadRows.length < 2) {
      return { success: true, mergedThreadId: threadRows[0]?.id ?? uniqueIds[0] };
    }

    // If an explicit preferred target thread was chosen by the user, keep it as target.
    // Otherwise prefer non-split thread ordered earliest first so original subject is kept.
    const sortedRows = [...threadRows].sort((a, b) => {
      if (preferredTargetThreadId) {
        if (a.id === preferredTargetThreadId) return -1;
        if (b.id === preferredTargetThreadId) return 1;
      }
      const aSplit = a.id.startsWith("split-") ? 1 : 0;
      const bSplit = b.id.startsWith("split-") ? 1 : 0;
      if (aSplit !== bSplit) return aSplit - bSplit;
      const aTime = a.last_message_at ?? Number.MAX_SAFE_INTEGER;
      const bTime = b.last_message_at ?? Number.MAX_SAFE_INTEGER;
      if (aTime !== bTime) return aTime - bTime;
      return a.id.localeCompare(b.id);
    });

    const targetThread = sortedRows[0]!;
    const targetThreadId = targetThread.id;
    const sourceIds = sortedRows.slice(1).map((r) => r.id);
    const sourcePlaceholders = sourceIds.map((_, i) => `$${i + 3}`).join(", ");
    const sourcePlaceholdersForAccount = sourceIds.map((_, i) => `$${i + 2}`).join(", ");

    // Merge labels across all selected threads (UNREAD/STARRED recomputed below)
    const labelRows = await db.select<{ label_id: string }[]>(
      `SELECT DISTINCT label_id FROM thread_labels
       WHERE account_id = $1 AND thread_id IN (${placeholders})`,
      [accountId, ...uniqueIds],
    );
    const mergedLabels = new Set<string>();
    for (const row of labelRows) {
      if (row.label_id !== "UNREAD" && row.label_id !== "STARRED") {
        mergedLabels.add(row.label_id);
      }
    }

    // Merge thread_notes (preserve all notes if multiple threads had notes)
    const noteRows = await db.select<{ thread_id: string; note: string }[]>(
      `SELECT thread_id, note FROM thread_notes
       WHERE account_id = $1 AND thread_id IN (${placeholders})`,
      [accountId, ...uniqueIds],
    );
    const combinedNote = noteRows
      .sort((a, b) => (a.thread_id === targetThreadId ? -1 : b.thread_id === targetThreadId ? 1 : 0))
      .map((r) => r.note.trim())
      .filter(Boolean)
      .join("\n\n");

    // Preserve pinned / muted flags if any merged thread had them
    const anyPinned = threadRows.some((r) => r.is_pinned === 1) ? 1 : 0;
    const anyMuted = threadRows.some((r) => r.is_muted === 1) ? 1 : 0;

    // Move messages & message_notes & linked tasks / scheduled_emails to targetThreadId
    await db.execute(
      `UPDATE messages SET thread_id = $1
       WHERE account_id = $2 AND thread_id IN (${sourcePlaceholders})`,
      [targetThreadId, accountId, ...sourceIds],
    );
    await db.execute(
      `UPDATE message_notes SET thread_id = $1
       WHERE account_id = $2 AND thread_id IN (${sourcePlaceholders})`,
      [targetThreadId, accountId, ...sourceIds],
    );
    await db.execute(
      `UPDATE tasks SET thread_id = $1
       WHERE thread_account_id = $2 AND thread_id IN (${sourcePlaceholders})`,
      [targetThreadId, accountId, ...sourceIds],
    );
    await db.execute(
      `UPDATE scheduled_emails SET thread_id = $1
       WHERE account_id = $2 AND thread_id IN (${sourcePlaceholders})`,
      [targetThreadId, accountId, ...sourceIds],
    );

    // Reassign follow-up reminder if target has none and a source has one
    const targetFollowUps = await db.select<{ id: string }[]>(
      "SELECT id FROM follow_up_reminders WHERE account_id = $1 AND thread_id = $2 LIMIT 1",
      [accountId, targetThreadId],
    );
    if (targetFollowUps.length === 0) {
      const sourceFollowUps = await db.select<{ id: string }[]>(
        `SELECT id FROM follow_up_reminders
         WHERE account_id = $1 AND thread_id IN (${sourcePlaceholdersForAccount})
         ORDER BY remind_at ASC LIMIT 1`,
        [accountId, ...sourceIds],
      );
      if (sourceFollowUps[0]) {
        await db.execute(
          "UPDATE follow_up_reminders SET thread_id = $1 WHERE id = $2",
          [targetThreadId, sourceFollowUps[0].id],
        );
      }
    }
    await db.execute(
      `DELETE FROM follow_up_reminders
       WHERE account_id = $1 AND thread_id IN (${sourcePlaceholdersForAccount})`,
      [accountId, ...sourceIds],
    );

    // Save combined thread note if any existed
    await db.execute(
      `DELETE FROM thread_notes
       WHERE account_id = $1 AND thread_id IN (${sourcePlaceholdersForAccount})`,
      [accountId, ...sourceIds],
    );
    if (combinedNote) {
      await db.execute(
        `INSERT INTO thread_notes (account_id, thread_id, note, created_at, updated_at)
         VALUES ($1, $2, $3, unixepoch(), unixepoch())
         ON CONFLICT(account_id, thread_id) DO UPDATE SET
           note = $3, updated_at = unixepoch()`,
        [accountId, targetThreadId, combinedNote],
      );
    }

    // Clear stale AI cache & clean up source thread metadata
    await db.execute(
      `DELETE FROM ai_cache
       WHERE account_id = $1 AND thread_id IN (${placeholders})`,
      [accountId, ...uniqueIds],
    );
    await db.execute(
      `DELETE FROM thread_categories
       WHERE account_id = $1 AND thread_id IN (${sourcePlaceholdersForAccount})`,
      [accountId, ...sourceIds],
    );
    await db.execute(
      `DELETE FROM thread_labels
       WHERE account_id = $1 AND thread_id IN (${sourcePlaceholdersForAccount})`,
      [accountId, ...sourceIds],
    );

    for (const srcId of sourceIds) {
      await deleteThreadIfEmpty(accountId, srcId);
    }

    // Recompute thread stats (count, last_message_at, snippet, is_read, is_starred, has_attachments)
    const stats = await recomputeThreadStats(accountId, targetThreadId);
    if (stats) {
      if (!stats.isRead) mergedLabels.add("UNREAD");
      if (stats.isStarred) mergedLabels.add("STARRED");
    }

    await db.execute(
      "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2",
      [accountId, targetThreadId],
    );
    for (const labelId of mergedLabels) {
      await db.execute(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
        [accountId, targetThreadId, labelId],
      );
    }

    await db.execute(
      "UPDATE threads SET is_pinned = $1, is_muted = $2 WHERE account_id = $3 AND id = $4",
      [anyPinned, anyMuted, accountId, targetThreadId],
    );

    // Update Zustand thread store & active selection
    const store = useThreadStore.getState();
    const currentlyViewedId = getSelectedThreadId();
    for (const srcId of sourceIds) {
      store.removeThread(srcId);
    }
    if (stats) {
      store.updateThread(targetThreadId, {
        messageCount: stats.messageCount,
        isRead: stats.isRead,
        isStarred: stats.isStarred,
        isPinned: anyPinned === 1,
        isMuted: anyMuted === 1,
        labelIds: [...mergedLabels],
      });
    }
    store.clearMultiSelect();
    if (currentlyViewedId && sourceIds.includes(currentlyViewedId)) {
      store.selectThread(targetThreadId);
      navigateToThread(targetThreadId);
    }

    dispatchThreadListEvents();
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("velo-thread-merged", { detail: { accountId, threadId: targetThreadId } }),
      );
    }

    return { success: true, mergedThreadId: targetThreadId };
  } catch (err) {
    const classified = classifyError(err);
    return { success: false, error: classified.message };
  }
}
