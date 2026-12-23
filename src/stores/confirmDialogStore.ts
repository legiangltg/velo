import { create } from "zustand";
import type { Thread } from "./threadStore";

export interface GroupedDeleteConfirmRequest {
  groupedThreadCount: number;
  totalMessageCount: number;
  permanent: boolean;
  isUngroupedPermanent?: boolean;
  draftsOnly?: boolean;
  selectedCount?: number;
  resolve: (confirmed: boolean) => void;
}

export interface LabelDeleteErrorRequest {
  accountId: string;
  labelId: string;
  labelName: string;
  errorMessage: string;
}

interface ConfirmDialogState {
  groupedDeleteRequest: GroupedDeleteConfirmRequest | null;
  labelDeleteErrorRequest: LabelDeleteErrorRequest | null;
  openGroupedDelete: (req: GroupedDeleteConfirmRequest) => void;
  resolveGroupedDelete: (confirmed: boolean) => void;
  openLabelDeleteError: (req: LabelDeleteErrorRequest) => void;
  closeLabelDeleteError: () => void;
}

export const useConfirmDialogStore = create<ConfirmDialogState>((set, get) => ({
  groupedDeleteRequest: null,
  labelDeleteErrorRequest: null,
  openGroupedDelete: (req) => {
    const existing = get().groupedDeleteRequest;
    if (existing) {
      existing.resolve(false);
    }
    set({ groupedDeleteRequest: req });
  },
  resolveGroupedDelete: (confirmed) => {
    const current = get().groupedDeleteRequest;
    if (!current) return;
    set({ groupedDeleteRequest: null });
    current.resolve(confirmed);
  },
  openLabelDeleteError: (req) => set({ labelDeleteErrorRequest: req }),
  closeLabelDeleteError: () => set({ labelDeleteErrorRequest: null }),
}));

export function notifyLabelDeleteFailed(req: LabelDeleteErrorRequest): void {
  useConfirmDialogStore.getState().openLabelDeleteError(req);
}

export async function resolveThreadsWithLiveCounts(
  accountId: string,
  threadIds: readonly string[],
  fallbackThreads: Pick<Thread, "id" | "messageCount">[],
): Promise<Pick<Thread, "messageCount">[]> {
  const uniqueIds = [...new Set(threadIds.filter(Boolean))];
  const fallbackMap = new Map(fallbackThreads.map((t) => [t.id, t.messageCount ?? 1]));
  if (!accountId || uniqueIds.length === 0) {
    return fallbackThreads;
  }

  try {
    const { getDb } = await import("@/services/db/connection");
    const db = await getDb();
    if (!db || typeof db.select !== "function") {
      return fallbackThreads;
    }
    const placeholders = uniqueIds.map((_, i) => `$${i + 2}`).join(", ");
    const rows = await db.select<{ thread_id: string; cnt: number }[]>(
      `SELECT
         thread_id,
         COUNT(DISTINCT COALESCE(NULLIF(LOWER(REPLACE(REPLACE(TRIM(message_id_header), '<', ''), '>', '')), ''), id)) AS cnt
       FROM messages
       WHERE account_id = $1 AND thread_id IN (${placeholders})
       GROUP BY thread_id`,
      [accountId, ...uniqueIds],
    );
    const liveMap = new Map<string, number>();
    for (const row of rows ?? []) {
      if (row.thread_id) {
        liveMap.set(row.thread_id, Number(row.cnt) || 1);
      }
    }
    return uniqueIds.map((id) => ({
      messageCount: liveMap.get(id) ?? fallbackMap.get(id) ?? 1,
    }));
  } catch {
    return uniqueIds.map((id) => ({ messageCount: fallbackMap.get(id) ?? 1 }));
  }
}

/**
 * Ask the user to confirm before permanently deleting 1 or more threads
 * (uses the grouped warning if any thread contains multiple messages).
 */
export function confirmPermanentThreadDelete(
  threads: Pick<Thread, "messageCount">[],
  fallbackCount = threads.length,
  options?: { draftsOnly?: boolean },
): Promise<boolean> {
  if (hasGroupedThreads(threads)) {
    return confirmGroupedThreadDelete(threads, true, options);
  }
  const count = Math.max(1, fallbackCount);
  return new Promise<boolean>((resolve) => {
    useConfirmDialogStore.getState().openGroupedDelete({
      groupedThreadCount: count,
      totalMessageCount: count,
      permanent: true,
      isUngroupedPermanent: true,
      draftsOnly: options?.draftsOnly,
      selectedCount: count,
      resolve,
    });
  });
}

/**
 * Returns true if any of the given threads contains more than 1 grouped message.
 */
export function hasGroupedThreads(
  threads: Pick<Thread, "messageCount">[],
): boolean {
  return threads.some((t) => (t.messageCount ?? 1) > 1);
}

/**
 * Ask the user to confirm before deleting (moving to Trash or permanently deleting)
 * any conversation that contains multiple grouped messages.
 * Single-message threads resolve `true` immediately without prompting.
 */
export function confirmGroupedThreadDelete(
  threads: Pick<Thread, "messageCount">[],
  permanent: boolean,
  options?: { draftsOnly?: boolean },
): Promise<boolean> {
  const grouped = threads.filter((t) => (t.messageCount ?? 1) > 1);
  if (grouped.length === 0) {
    return Promise.resolve(true);
  }

  const totalMessageCount = grouped.reduce(
    (sum, t) => sum + (t.messageCount ?? 1),
    0,
  );

  return new Promise<boolean>((resolve) => {
    useConfirmDialogStore.getState().openGroupedDelete({
      groupedThreadCount: grouped.length,
      totalMessageCount,
      permanent,
      draftsOnly: options?.draftsOnly,
      resolve,
    });
  });
}
