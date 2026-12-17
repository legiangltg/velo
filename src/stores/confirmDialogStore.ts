import { create } from "zustand";
import type { Thread } from "./threadStore";

export interface GroupedDeleteConfirmRequest {
  groupedThreadCount: number;
  totalMessageCount: number;
  permanent: boolean;
  resolve: (confirmed: boolean) => void;
}

interface ConfirmDialogState {
  groupedDeleteRequest: GroupedDeleteConfirmRequest | null;
  openGroupedDelete: (req: GroupedDeleteConfirmRequest) => void;
  resolveGroupedDelete: (confirmed: boolean) => void;
}

export const useConfirmDialogStore = create<ConfirmDialogState>((set, get) => ({
  groupedDeleteRequest: null,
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
}));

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
      resolve,
    });
  });
}
