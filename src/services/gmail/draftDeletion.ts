import type { GmailClient } from "./client";
import { deleteThread as deleteThreadFromDb, recomputeThreadStats } from "../db/threads";

interface DraftCandidateRow {
  id: string;
  imap_folder: string | null;
  imap_uid: number | null;
}

function isImapDraftMessage(row: DraftCandidateRow, draftsFolderPath: string | null): boolean {
  if (/^(?:imap-)?draft-/i.test(row.id)) return true;
  const folder = (row.imap_folder ?? "").trim().toLowerCase();
  if (!folder) return false;
  if (draftsFolderPath && folder === draftsFolderPath.trim().toLowerCase()) {
    return true;
  }
  return /(?:^|[\/\\])(?:drafts?|bản\s*nháp|nháp)(?:$|[\/\\])/i.test(folder);
}

/**
 * Delete all drafts for a given thread via the Gmail Drafts API, then update or
 * remove the thread in local SQLite. When the thread also contains non-draft
 * received/sent messages, only the draft message rows and DRAFT label are
 * removed so sibling emails in the grouped conversation are preserved.
 */
export async function deleteDraftsForThread(
  client: GmailClient,
  accountId: string,
  threadId: string,
): Promise<void> {
  const drafts = await client.listDrafts();
  const threadDrafts = drafts.filter((d) => d.message.threadId === threadId);
  for (const d of threadDrafts) {
    await client.deleteDraft(d.id);
  }

  const draftMessageIds = threadDrafts.map((d) => d.message.id).filter(Boolean);
  try {
    const { getDb } = await import("../db/connection");
    if (typeof getDb === "function") {
      const db = await getDb();
      if (db && typeof db.execute === "function" && typeof db.select === "function") {
        if (draftMessageIds.length > 0) {
          const placeholders = draftMessageIds.map((_, i) => `$${i + 2}`).join(", ");
          await db.execute(
            `DELETE FROM messages WHERE account_id = $1 AND id IN (${placeholders})`,
            [accountId, ...draftMessageIds],
          );
        }
        const remaining = await db.select<{ count: number }[]>(
          "SELECT COUNT(*) as count FROM messages WHERE account_id = $1 AND thread_id = $2",
          [accountId, threadId],
        );
        if ((remaining[0]?.count ?? 0) > 0) {
          await db.execute(
            "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'DRAFT'",
            [accountId, threadId],
          );
          if (typeof recomputeThreadStats === "function") {
            await recomputeThreadStats(accountId, threadId);
          }
          if (typeof window !== "undefined") {
            window.dispatchEvent(new Event("velo-sync-done"));
            window.dispatchEvent(new Event("velo-counts-changed"));
          }
          return;
        }
      }
    }
  } catch {
    // Fall through to deleting empty/full thread if DB partial cleanup isn't available
  }

  await deleteThreadFromDb(accountId, threadId);
}

/**
 * Delete only draft message(s) in an IMAP thread while preserving any non-draft
 * received/sent messages in the same grouped conversation. Falls back to deleting
 * the whole thread only when the thread contains no non-draft messages.
 */
export async function deleteDraftsForImapThread(
  accountId: string,
  threadId: string,
): Promise<void> {
  const { getDb } = await import("../db/connection");
  const { findSpecialFolder } = await import("../imap/messageHelper");
  const { permanentDeleteThread } = await import("../emailActions");

  const db = await getDb();
  const rows = await db.select<DraftCandidateRow[]>(
    "SELECT id, imap_folder, imap_uid FROM messages WHERE account_id = $1 AND thread_id = $2",
    [accountId, threadId],
  );
  const draftsFolderPath = await findSpecialFolder(accountId, "\\Drafts");

  const draftMsgs = rows.filter((r) => isImapDraftMessage(r, draftsFolderPath));
  const nonDraftMsgs = rows.filter((r) => !isImapDraftMessage(r, draftsFolderPath));

  if (nonDraftMsgs.length === 0) {
    await permanentDeleteThread(accountId, threadId, []);
    await deleteThreadFromDb(accountId, threadId);
    return;
  }

  if (draftMsgs.length > 0) {
    const { useUIStore } = await import("@/stores/uiStore");
    if (useUIStore.getState().isOnline) {
      const { getEmailProvider } = await import("../email/providerFactory");
      const provider = await getEmailProvider(accountId);
      for (const draft of draftMsgs) {
        await provider.deleteDraft(draft.id);
      }
    }

    const draftIds = draftMsgs.map((d) => d.id);
    for (let i = 0; i < draftIds.length; i += 200) {
      const chunk = draftIds.slice(i, i + 200);
      const placeholders = chunk.map((_, idx) => `$${idx + 2}`).join(", ");
      await db.execute(
        `DELETE FROM attachments WHERE account_id = $1 AND message_id IN (${placeholders})`,
        [accountId, ...chunk],
      );
      await db.execute(
        `DELETE FROM messages WHERE account_id = $1 AND id IN (${placeholders})`,
        [accountId, ...chunk],
      );
    }
  }

  await db.execute(
    `DELETE FROM thread_labels
     WHERE account_id = $1 AND thread_id = $2
       AND (label_id = 'DRAFT' OR label_id IN (
         SELECT id FROM labels WHERE account_id = $1 AND imap_special_use = '\\Drafts'
       ))`,
    [accountId, threadId],
  );

  if (typeof recomputeThreadStats === "function") {
    await recomputeThreadStats(accountId, threadId);
  }

  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("velo-sync-done"));
    window.dispatchEvent(new Event("velo-counts-changed"));
  }
}
