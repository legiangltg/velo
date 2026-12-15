import type { FilterCriteria, FilterActions } from "../db/filters";
import { getEnabledFiltersForAccount, getFiltersForAccount } from "../db/filters";
import { getAccount } from "../db/accounts";
import { getDb } from "../db/connection";
import { getLabelsForAccount } from "../db/labels";
import {
  addThreadLabel,
  removeThreadLabel,
  markThreadRead,
  starThread,
  archiveThread,
  trashThread,
  moveThread,
} from "../emailActions";

export interface FilterableMessage {
  threadId: string;
  fromName?: string | null;
  fromAddress?: string | null;
  toAddresses?: string | null;
  subject?: string | null;
  bodyText?: string | null;
  bodyHtml?: string | null;
  hasAttachments: boolean;
}

/**
 * Check if a message matches the given filter criteria.
 * All set criteria must match (AND logic). Matching is case-insensitive substring.
 */
export function messageMatchesFilter(
  message: FilterableMessage,
  criteria: FilterCriteria,
): boolean {
  if (criteria.from) {
    const fromStr = `${message.fromName ?? ""} ${message.fromAddress ?? ""}`.toLowerCase();
    if (!fromStr.includes(criteria.from.toLowerCase())) return false;
  }

  if (criteria.to) {
    const toStr = (message.toAddresses ?? "").toLowerCase();
    if (!toStr.includes(criteria.to.toLowerCase())) return false;
  }

  if (criteria.subject) {
    const subjectStr = (message.subject ?? "").toLowerCase();
    if (!subjectStr.includes(criteria.subject.toLowerCase())) return false;
  }

  if (criteria.body) {
    const bodyStr = `${message.bodyText ?? ""} ${message.bodyHtml ?? ""}`.toLowerCase();
    if (!bodyStr.includes(criteria.body.toLowerCase())) return false;
  }

  if (criteria.hasAttachment) {
    if (!message.hasAttachments) return false;
  }

  return true;
}

export interface FilterResult {
  addLabelIds: string[];
  removeLabelIds: string[];
  markRead: boolean;
  star: boolean;
}

/**
 * Compute the aggregate label/flag changes from a set of filter actions.
 */
export function computeFilterActions(actions: FilterActions): FilterResult {
  const addLabelIds: string[] = [];
  const removeLabelIds: string[] = [];

  if (actions.applyLabel) {
    addLabelIds.push(actions.applyLabel);
  }

  if (actions.archive) {
    removeLabelIds.push("INBOX");
  }

  if (actions.trash) {
    addLabelIds.push("TRASH");
    removeLabelIds.push("INBOX");
  }

  if (actions.star) {
    addLabelIds.push("STARRED");
  }

  return {
    addLabelIds,
    removeLabelIds,
    markRead: actions.markRead ?? false,
    star: actions.star ?? false,
  };
}

async function applyThreadFilterResults(
  accountId: string,
  threadActions: Map<string, FilterResult>,
): Promise<number> {
  if (threadActions.size === 0) return 0;

  const account = await getAccount(accountId).catch(() => null);
  const isImap = account?.provider === "imap";
  const folderPathByLabelId = new Map<string, string>();
  if (isImap) {
    const labels = await getLabelsForAccount(accountId).catch(() => []);
    for (const lb of labels) {
      if (lb.imap_folder_path) {
        folderPathByLabelId.set(lb.id, lb.imap_folder_path);
      }
    }
  }

  let appliedCount = 0;

  await Promise.allSettled(
    [...threadActions].map(async ([threadId, result]) => {
      const addLabels = [...new Set(result.addLabelIds)];
      const removeLabels = [...new Set(result.removeLabelIds)];

      try {
        const shouldTrash = addLabels.includes("TRASH");
        const shouldArchive = removeLabels.includes("INBOX") && !shouldTrash;
        const folderLabelId = addLabels.find(
          (id) => id !== "TRASH" && id !== "STARRED" && folderPathByLabelId.has(id),
        );

        if (shouldTrash) {
          await trashThread(accountId, threadId, []);
        } else if (shouldArchive && isImap && folderLabelId) {
          const targetPath = folderPathByLabelId.get(folderLabelId)!;
          await moveThread(accountId, threadId, [], targetPath);
        } else if (shouldArchive) {
          await archiveThread(accountId, threadId, []);
        }

        for (const labelId of addLabels) {
          if (labelId === "TRASH" || labelId === "STARRED") continue;
          if (shouldArchive && isImap && labelId === folderLabelId) continue;
          await addThreadLabel(accountId, threadId, labelId);
        }
        for (const labelId of removeLabels) {
          if (labelId === "INBOX" && (shouldTrash || shouldArchive)) continue;
          await removeThreadLabel(accountId, threadId, labelId);
        }

        if (result.markRead) {
          await markThreadRead(accountId, threadId, [], true);
        }

        if (result.star) {
          await starThread(accountId, threadId, [], true);
        }

        appliedCount += 1;
      } catch (err) {
        console.error(`Failed to apply filter actions to thread ${threadId}:`, err);
      }
    }),
  );

  return appliedCount;
}

function collectThreadActions(
  messages: FilterableMessage[],
  parsedFilters: { criteria: FilterCriteria; actions: FilterActions }[],
): Map<string, FilterResult> {
  const threadActions = new Map<string, FilterResult>();

  for (const msg of messages) {
    for (const { criteria, actions } of parsedFilters) {
      if (messageMatchesFilter(msg, criteria)) {
        const result = computeFilterActions(actions);
        const existing = threadActions.get(msg.threadId);
        if (existing) {
          existing.addLabelIds.push(...result.addLabelIds);
          existing.removeLabelIds.push(...result.removeLabelIds);
          existing.markRead = existing.markRead || result.markRead;
          existing.star = existing.star || result.star;
        } else {
          threadActions.set(msg.threadId, result);
        }
      }
    }
  }

  return threadActions;
}

/**
 * Apply all enabled filters to a set of new messages for the given account.
 * Works across both Gmail API and IMAP providers.
 */
export async function applyFiltersToMessages(
  accountId: string,
  messages: FilterableMessage[],
): Promise<{ matchedThreads: number }> {
  const filters = await getEnabledFiltersForAccount(accountId);
  if (filters.length === 0) return { matchedThreads: 0 };

  const parsedFilters = filters.flatMap((filter) => {
    try {
      return [{
        criteria: JSON.parse(filter.criteria_json) as FilterCriteria,
        actions: JSON.parse(filter.actions_json) as FilterActions,
      }];
    } catch {
      return [];
    }
  });
  if (parsedFilters.length === 0) return { matchedThreads: 0 };

  const threadActions = collectThreadActions(messages, parsedFilters);
  const matchedThreads = await applyThreadFilterResults(accountId, threadActions);
  return { matchedThreads };
}

/**
 * Run a single filter (or all enabled filters) immediately across existing synced messages for an account.
 */
export async function applyFiltersToExistingMessages(
  accountId: string,
  filterId?: string,
): Promise<{ matchedThreads: number }> {
  const filters = filterId
    ? (await getFiltersForAccount(accountId)).filter((f) => f.id === filterId)
    : await getEnabledFiltersForAccount(accountId);

  if (filters.length === 0) return { matchedThreads: 0 };

  const parsedFilters = filters.flatMap((filter) => {
    try {
      return [{
        criteria: JSON.parse(filter.criteria_json) as FilterCriteria,
        actions: JSON.parse(filter.actions_json) as FilterActions,
      }];
    } catch {
      return [];
    }
  });
  if (parsedFilters.length === 0) return { matchedThreads: 0 };

  const db = await getDb();
  const rows = await db.select<{
    thread_id: string;
    from_name: string | null;
    from_address: string | null;
    to_addresses: string | null;
    subject: string | null;
    body_text: string | null;
    body_html: string | null;
    has_attachments: number;
  }[]>(
    `SELECT m.thread_id, m.from_name, m.from_address, m.to_addresses, m.subject, m.body_text, m.body_html,
            CASE WHEN EXISTS (SELECT 1 FROM attachments a WHERE a.account_id = m.account_id AND a.message_id = m.id) THEN 1 ELSE 0 END AS has_attachments
     FROM messages m
     WHERE m.account_id = $1 AND m.is_draft = 0`,
    [accountId],
  );

  const filterable: FilterableMessage[] = rows.map((r) => ({
    threadId: r.thread_id,
    fromName: r.from_name,
    fromAddress: r.from_address,
    toAddresses: r.to_addresses,
    subject: r.subject,
    bodyText: r.body_text,
    bodyHtml: r.body_html,
    hasAttachments: r.has_attachments === 1,
  }));

  const threadActions = collectThreadActions(filterable, parsedFilters);
  const matchedThreads = await applyThreadFilterResults(accountId, threadActions);
  if (matchedThreads > 0 && typeof window !== "undefined") {
    window.dispatchEvent(new Event("velo-sync-done"));
    window.dispatchEvent(new Event("velo-counts-changed"));
  }
  return { matchedThreads };
}
