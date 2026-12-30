import { create } from "zustand";

export type UndoableToastKind = "archive" | "trash" | "spam";

export interface ActionToastItem {
  id: number;
  kind: UndoableToastKind | "notice";
  count: number;
  message?: string;
  undoActions: Array<() => Promise<unknown>>;
  createdAt: number;
}

interface ActionToastState {
  current: ActionToastItem | null;
  undoing: boolean;
  pushUndoable: (kind: UndoableToastKind, undoFn: () => Promise<unknown>) => void;
  showNotice: (message: string, durationMs?: number) => void;
  dismiss: () => void;
  triggerUndo: () => Promise<void>;
}

const DEFAULT_TOAST_DURATION_MS = 6000;
const BATCH_WINDOW_MS = 400;

let nextToastId = 1;
let dismissTimer: ReturnType<typeof setTimeout> | null = null;

function clearDismissTimer() {
  if (dismissTimer) {
    clearTimeout(dismissTimer);
    dismissTimer = null;
  }
}

export const useActionToastStore = create<ActionToastState>((set, get) => ({
  current: null,
  undoing: false,

  pushUndoable: (kind, undoFn) => {
    const now = Date.now();
    const prev = get().current;
    clearDismissTimer();

    if (prev && prev.kind === kind && now - prev.createdAt <= BATCH_WINDOW_MS) {
      set({
        current: {
          ...prev,
          count: prev.count + 1,
          undoActions: [...prev.undoActions, undoFn],
          createdAt: now,
        },
        undoing: false,
      });
    } else {
      set({
        current: {
          id: nextToastId++,
          kind,
          count: 1,
          undoActions: [undoFn],
          createdAt: now,
        },
        undoing: false,
      });
    }

    dismissTimer = setTimeout(() => {
      set({ current: null });
      dismissTimer = null;
    }, DEFAULT_TOAST_DURATION_MS);
  },

  showNotice: (message, durationMs = 4000) => {
    clearDismissTimer();
    set({
      current: {
        id: nextToastId++,
        kind: "notice",
        count: 1,
        message,
        undoActions: [],
        createdAt: Date.now(),
      },
      undoing: false,
    });
    dismissTimer = setTimeout(() => {
      set({ current: null });
      dismissTimer = null;
    }, durationMs);
  },

  dismiss: () => {
    clearDismissTimer();
    set({ current: null, undoing: false });
  },

  triggerUndo: async () => {
    const cur = get().current;
    if (!cur || cur.undoActions.length === 0 || get().undoing) return;
    clearDismissTimer();
    set({ undoing: true });
    try {
      await Promise.all(cur.undoActions.map((fn) => fn()));
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("velo-sync-done"));
        window.dispatchEvent(new Event("velo-counts-changed"));
      }
    } finally {
      set({ current: null, undoing: false });
    }
  },
}));
