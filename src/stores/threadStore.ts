import { create } from "zustand";

export interface Thread {
  id: string;
  accountId: string;
  subject: string | null;
  snippet: string | null;
  lastMessageAt: number;
  messageCount: number;
  isRead: boolean;
  isStarred: boolean;
  isPinned: boolean;
  isMuted: boolean;
  hasAttachments: boolean;
  labelIds: string[];
  fromName: string | null;
  fromAddress: string | null;
  pickedMessageId?: string | null;
}

export interface MergeSessionThread {
  id: string;
  subject: string | null;
  fromName: string | null;
  fromAddress: string | null;
  messageCount: number;
}

export interface MergeSession {
  accountId: string;
  target: MergeSessionThread;
  sources: MergeSessionThread[];
}

function toMergeSummary(thread: Thread | MergeSessionThread): MergeSessionThread {
  return {
    id: thread.id,
    subject: thread.subject,
    fromName: thread.fromName,
    fromAddress: thread.fromAddress,
    messageCount: thread.messageCount,
  };
}

interface ThreadState {
  threads: Thread[];
  threadMap: Map<string, Thread>;
  selectedThreadId: string | null;
  selectedThreadIds: Set<string>;
  isLoading: boolean;
  searchQuery: string;
  searchThreadIds: Set<string> | null; // null = no active search
  searchMessageIds: Map<string, string> | null;
  targetMessage: { threadId: string; messageId: string } | null;
  mergeSession: MergeSession | null;
  setThreads: (threads: Thread[]) => void;
  selectThread: (id: string | null) => void;
  setTargetMessage: (threadId: string, messageId: string | null) => void;
  toggleThreadSelection: (id: string) => void;
  selectThreadRange: (id: string) => void;
  clearMultiSelect: () => void;
  selectAll: () => void;
  selectAllFromHere: () => void;
  setLoading: (loading: boolean) => void;
  updateThread: (id: string, updates: Partial<Thread>) => void;
  removeThread: (id: string) => void;
  removeThreads: (ids: string[]) => void;
  setSearch: (query: string, threadIds: Set<string> | null, messageIds?: Map<string, string> | null) => void;
  clearSearch: () => void;
  startMergeSession: (accountId: string, target: Thread | MergeSessionThread) => void;
  addMergeSources: (accountId: string, threads: (Thread | MergeSessionThread)[]) => void;
  removeMergeSource: (threadId: string) => void;
  toggleMergeSource: (accountId: string, thread: Thread | MergeSessionThread) => void;
  clearMergeSession: () => void;
}

export const useThreadStore = create<ThreadState>((set, get) => ({
  threads: [],
  threadMap: new Map(),
  selectedThreadId: null,
  selectedThreadIds: new Set(),
  isLoading: false,
  searchQuery: "",
  searchThreadIds: null,
  searchMessageIds: null,
  targetMessage: null,
  mergeSession: null,

  setThreads: (threads) => set({ threads, threadMap: new Map(threads.map((t) => [t.id, t])) }),
  selectThread: (selectedThreadId) => set({ selectedThreadId, selectedThreadIds: new Set() }),
  setTargetMessage: (threadId, messageId) =>
    set({ targetMessage: messageId ? { threadId, messageId } : null }),
  toggleThreadSelection: (id) =>
    set((state) => {
      const next = new Set(state.selectedThreadIds);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return { selectedThreadIds: next };
    }),
  selectThreadRange: (id) => {
    const state = get();
    const threads = state.threads;
    // Find the anchor: last selected thread or the currently viewed thread
    const anchor = state.selectedThreadId ?? [...state.selectedThreadIds].pop();
    if (!anchor) {
      set({ selectedThreadIds: new Set([id]) });
      return;
    }
    const anchorIdx = threads.findIndex((t) => t.id === anchor);
    const targetIdx = threads.findIndex((t) => t.id === id);
    if (anchorIdx === -1 || targetIdx === -1) return;
    const start = Math.min(anchorIdx, targetIdx);
    const end = Math.max(anchorIdx, targetIdx);
    const rangeIds = threads.slice(start, end + 1).map((t) => t.id);
    set((s) => ({
      selectedThreadIds: new Set([...s.selectedThreadIds, ...rangeIds]),
    }));
  },
  clearMultiSelect: () => set({ selectedThreadIds: new Set() }),
  selectAll: () => {
    const threads = get().threads;
    set({ selectedThreadIds: new Set(threads.map((t) => t.id)) });
  },
  selectAllFromHere: () => {
    const { threads, selectedThreadId } = get();
    const idx = threads.findIndex((t) => t.id === selectedThreadId);
    const startIdx = idx === -1 ? 0 : idx;
    const ids = threads.slice(startIdx).map((t) => t.id);
    set((s) => ({
      selectedThreadIds: new Set([...s.selectedThreadIds, ...ids]),
    }));
  },
  setLoading: (isLoading) => set({ isLoading }),
  updateThread: (id, updates) =>
    set((state) => {
      const threads = state.threads.map((t) =>
        t.id === id ? { ...t, ...updates } : t,
      );
      const threadMap = new Map(state.threadMap);
      const existing = threadMap.get(id);
      if (existing) threadMap.set(id, { ...existing, ...updates });
      return { threads, threadMap };
    }),
  removeThread: (id) =>
    set((state) => {
      const threadMap = new Map(state.threadMap);
      threadMap.delete(id);
      const next = new Set(state.selectedThreadIds);
      next.delete(id);
      return {
        threads: state.threads.filter((t) => t.id !== id),
        threadMap,
        selectedThreadId: state.selectedThreadId === id ? null : state.selectedThreadId,
        selectedThreadIds: next,
      };
    }),
  removeThreads: (ids) =>
    set((state) => {
      const idsSet = new Set(ids);
      const threadMap = new Map(state.threadMap);
      for (const id of ids) threadMap.delete(id);
      const next = new Set(state.selectedThreadIds);
      for (const id of ids) next.delete(id);
      return {
        threads: state.threads.filter((t) => !idsSet.has(t.id)),
        threadMap,
        selectedThreadId: state.selectedThreadId && idsSet.has(state.selectedThreadId) ? null : state.selectedThreadId,
        selectedThreadIds: next,
      };
    }),
  setSearch: (query, threadIds, messageIds = null) =>
    set({ searchQuery: query, searchThreadIds: threadIds, searchMessageIds: messageIds }),
  clearSearch: () => set({ searchQuery: "", searchThreadIds: null, searchMessageIds: null }),
  startMergeSession: (accountId, target) =>
    set((state) => {
      const targetSummary = toMergeSummary(target);
      const prevSources =
        state.mergeSession?.accountId === accountId
          ? state.mergeSession.sources.filter((s) => s.id !== targetSummary.id)
          : [];
      return {
        mergeSession: {
          accountId,
          target: targetSummary,
          sources: prevSources,
        },
        selectedThreadIds: new Set(),
      };
    }),
  addMergeSources: (accountId, items) =>
    set((state) => {
      if (!state.mergeSession || state.mergeSession.accountId !== accountId) {
        return state;
      }
      const existingIds = new Set(state.mergeSession.sources.map((s) => s.id));
      const nextSources = [...state.mergeSession.sources];
      for (const item of items) {
        if (item.id === state.mergeSession.target.id || existingIds.has(item.id)) continue;
        existingIds.add(item.id);
        nextSources.push(toMergeSummary(item));
      }
      return {
        mergeSession: {
          ...state.mergeSession,
          sources: nextSources,
        },
        selectedThreadIds: new Set(),
      };
    }),
  removeMergeSource: (threadId) =>
    set((state) => {
      if (!state.mergeSession) return state;
      return {
        mergeSession: {
          ...state.mergeSession,
          sources: state.mergeSession.sources.filter((s) => s.id !== threadId),
        },
      };
    }),
  toggleMergeSource: (accountId, item) =>
    set((state) => {
      if (!state.mergeSession || state.mergeSession.accountId !== accountId) return state;
      if (item.id === state.mergeSession.target.id) return state;
      const exists = state.mergeSession.sources.some((s) => s.id === item.id);
      const nextSources = exists
        ? state.mergeSession.sources.filter((s) => s.id !== item.id)
        : [...state.mergeSession.sources, toMergeSummary(item)];
      return {
        mergeSession: {
          ...state.mergeSession,
          sources: nextSources,
        },
      };
    }),
  clearMergeSession: () => set({ mergeSession: null }),
}));
