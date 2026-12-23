import { describe, it, expect, beforeEach, vi } from "vitest";

// Mock dependencies
vi.mock("@/stores/uiStore", () => ({
  useUIStore: {
    getState: vi.fn(() => ({ isOnline: true })),
  },
}));

vi.mock("@/stores/threadStore", () => ({
  useThreadStore: {
    getState: vi.fn(() => ({
      updateThread: vi.fn(),
      removeThread: vi.fn(),
    })),
  },
}));

vi.mock("@/services/email/providerFactory", () => ({
  getEmailProvider: vi.fn(),
}));

vi.mock("@/services/db/pendingOperations", () => ({
  enqueuePendingOperation: vi.fn(() => Promise.resolve("op-1")),
}));

vi.mock("@/services/db/connection", () => ({
  getDb: vi.fn(() =>
    Promise.resolve({
      execute: vi.fn(() => Promise.resolve()),
      select: vi.fn(() => Promise.resolve([])),
    }),
  ),
}));

vi.mock("@/router/navigate", () => ({
  navigateToThread: vi.fn(),
  getSelectedThreadId: vi.fn(() => null),
}));

import { useUIStore } from "@/stores/uiStore";
import { useThreadStore } from "@/stores/threadStore";
import { getEmailProvider } from "@/services/email/providerFactory";
import { enqueuePendingOperation } from "@/services/db/pendingOperations";
import { getDb } from "@/services/db/connection";
import {
  archiveThread,
  trashThread,
  untrashThread,
  permanentDeleteThread,
  starThread,
  markThreadRead,
  spamThread,
  moveThread,
  deleteDraft,
  splitThread,
  ungroupMessageFromThread,
  deleteSingleMessage,
  mergeThreads,
  executeEmailAction,
} from "./emailActions";
import { navigateToThread, getSelectedThreadId } from "@/router/navigate";
import { createMockEmailProvider, createMockUIStoreState, createMockThreadStoreState } from "@/test/mocks";

const mockProvider = createMockEmailProvider();

const mockUpdateThread = vi.fn();
const mockRemoveThread = vi.fn();

describe("emailActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getEmailProvider).mockResolvedValue(mockProvider as never);
    vi.mocked(useUIStore.getState).mockReturnValue(createMockUIStoreState() as never);
    vi.mocked(useThreadStore.getState).mockReturnValue(createMockThreadStoreState({
      updateThread: mockUpdateThread,
      removeThread: mockRemoveThread,
    }) as never);
  });

  describe("online execution", () => {
    it("archives a thread via provider", async () => {
      const result = await archiveThread("acct-1", "t1", ["m1"]);
      expect(result.success).toBe(true);
      expect(result.queued).toBeUndefined();
      expect(mockRemoveThread).toHaveBeenCalledWith("t1");
      expect(mockProvider.archive).toHaveBeenCalledWith("t1", ["m1"]);
    });

    it("trashes a thread via provider", async () => {
      const result = await trashThread("acct-1", "t1", ["m1"]);
      expect(result.success).toBe(true);
      expect(mockProvider.trash).toHaveBeenCalledWith("t1", ["m1"]);
    });

    it("stars a thread via provider", async () => {
      const result = await starThread("acct-1", "t1", ["m1"], true);
      expect(result.success).toBe(true);
      expect(mockUpdateThread).toHaveBeenCalledWith("t1", { isStarred: true });
      expect(mockProvider.star).toHaveBeenCalledWith("t1", ["m1"], true);
    });

    it("marks thread read via provider", async () => {
      const result = await markThreadRead("acct-1", "t1", ["m1"], true);
      expect(result.success).toBe(true);
      expect(mockUpdateThread).toHaveBeenCalledWith("t1", { isRead: true });
      expect(mockProvider.markRead).toHaveBeenCalledWith("t1", ["m1"], true);
    });

    it("reports spam via provider", async () => {
      const result = await spamThread("acct-1", "t1", ["m1"], true);
      expect(result.success).toBe(true);
      expect(mockRemoveThread).toHaveBeenCalledWith("t1");
      expect(mockProvider.spam).toHaveBeenCalledWith("t1", ["m1"], true);
    });
  });

  describe("offline queueing", () => {
    beforeEach(() => {
      vi.mocked(useUIStore.getState).mockReturnValue({ isOnline: false } as never);
    });

    it("queues archive when offline", async () => {
      const result = await archiveThread("acct-1", "t1", ["m1"]);
      expect(result.success).toBe(true);
      expect(result.queued).toBe(true);
      expect(mockProvider.archive).not.toHaveBeenCalled();
      expect(enqueuePendingOperation).toHaveBeenCalledWith(
        "acct-1",
        "archive",
        "t1",
        expect.objectContaining({ threadId: "t1", messageIds: ["m1"] }),
      );
    });

    it("still applies optimistic UI update when offline", async () => {
      await starThread("acct-1", "t1", ["m1"], true);
      expect(mockUpdateThread).toHaveBeenCalledWith("t1", { isStarred: true });
    });
  });

  describe("network error → queue fallback", () => {
    it("queues on retryable network error", async () => {
      vi.mocked(useUIStore.getState).mockReturnValue({ isOnline: true } as never);
      mockProvider.archive.mockRejectedValueOnce(new Error("Failed to fetch"));

      const result = await archiveThread("acct-1", "t1", ["m1"]);
      expect(result.success).toBe(true);
      expect(result.queued).toBe(true);
      expect(enqueuePendingOperation).toHaveBeenCalled();
    });
  });

  describe("permanent error → revert", () => {
    it("reverts star on permanent error", async () => {
      vi.mocked(useUIStore.getState).mockReturnValue({ isOnline: true } as never);
      mockProvider.star.mockRejectedValueOnce(new Error("Invalid request"));

      const result = await starThread("acct-1", "t1", ["m1"], true);
      expect(result.success).toBe(false);
      expect(result.error).toBeTruthy();
      // Revert: set starred to false
      expect(mockUpdateThread).toHaveBeenCalledWith("t1", { isStarred: false });
    });

    it("reverts markRead on permanent error", async () => {
      vi.mocked(useUIStore.getState).mockReturnValue({ isOnline: true } as never);
      mockProvider.markRead.mockRejectedValueOnce(new Error("Bad request"));

      const result = await markThreadRead("acct-1", "t1", ["m1"], true);
      expect(result.success).toBe(false);
      // Revert: set read to false
      expect(mockUpdateThread).toHaveBeenCalledWith("t1", { isRead: false });
    });
  });

  describe("auto-advance after removal", () => {
    const threads = [
      { id: "t1" },
      { id: "t2" },
      { id: "t3" },
    ];

    it("navigates to next thread when archiving the viewed thread", async () => {
      vi.mocked(getSelectedThreadId).mockReturnValue("t2");
      vi.mocked(useThreadStore.getState).mockReturnValue(createMockThreadStoreState({
        threads,
        updateThread: mockUpdateThread,
        removeThread: mockRemoveThread,
      }) as never);

      await archiveThread("acct-1", "t2", ["m1"]);
      expect(navigateToThread).toHaveBeenCalledWith("t3");
    });

    it("navigates to previous thread when archiving the last thread", async () => {
      vi.mocked(getSelectedThreadId).mockReturnValue("t3");
      vi.mocked(useThreadStore.getState).mockReturnValue(createMockThreadStoreState({
        threads,
        updateThread: mockUpdateThread,
        removeThread: mockRemoveThread,
      }) as never);

      await archiveThread("acct-1", "t3", ["m1"]);
      expect(navigateToThread).toHaveBeenCalledWith("t2");
    });

    it("does not navigate when archiving a non-viewed thread", async () => {
      vi.mocked(getSelectedThreadId).mockReturnValue("t1");
      vi.mocked(useThreadStore.getState).mockReturnValue(createMockThreadStoreState({
        threads,
        updateThread: mockUpdateThread,
        removeThread: mockRemoveThread,
      }) as never);

      await archiveThread("acct-1", "t2", ["m1"]);
      expect(navigateToThread).not.toHaveBeenCalled();
    });

    it("does not navigate when archiving the only thread", async () => {
      vi.mocked(getSelectedThreadId).mockReturnValue("t1");
      vi.mocked(useThreadStore.getState).mockReturnValue(createMockThreadStoreState({
        threads: [{ id: "t1" }],
        updateThread: mockUpdateThread,
        removeThread: mockRemoveThread,
      }) as never);

      await archiveThread("acct-1", "t1", ["m1"]);
      expect(navigateToThread).not.toHaveBeenCalled();
    });

    it("navigates on trash action", async () => {
      vi.mocked(getSelectedThreadId).mockReturnValue("t1");
      vi.mocked(useThreadStore.getState).mockReturnValue(createMockThreadStoreState({
        threads,
        updateThread: mockUpdateThread,
        removeThread: mockRemoveThread,
      }) as never);

      await trashThread("acct-1", "t1", ["m1"]);
      expect(navigateToThread).toHaveBeenCalledWith("t2");
    });

    it("navigates on spam action", async () => {
      vi.mocked(getSelectedThreadId).mockReturnValue("t1");
      vi.mocked(useThreadStore.getState).mockReturnValue(createMockThreadStoreState({
        threads,
        updateThread: mockUpdateThread,
        removeThread: mockRemoveThread,
      }) as never);

      await spamThread("acct-1", "t1", ["m1"], true);
      expect(navigateToThread).toHaveBeenCalledWith("t2");
    });

    it("navigates on permanentDelete action", async () => {
      vi.mocked(getSelectedThreadId).mockReturnValue("t2");
      vi.mocked(useThreadStore.getState).mockReturnValue(createMockThreadStoreState({
        threads,
        updateThread: mockUpdateThread,
        removeThread: mockRemoveThread,
      }) as never);

      await permanentDeleteThread("acct-1", "t2", ["m1"]);
      expect(navigateToThread).toHaveBeenCalledWith("t3");
    });

    it("navigates on moveToFolder action", async () => {
      vi.mocked(getSelectedThreadId).mockReturnValue("t2");
      vi.mocked(useThreadStore.getState).mockReturnValue(createMockThreadStoreState({
        threads,
        updateThread: mockUpdateThread,
        removeThread: mockRemoveThread,
      }) as never);

      await moveThread("acct-1", "t2", ["m1"], "Archive");
      expect(navigateToThread).toHaveBeenCalledWith("t3");
    });
  });

  describe("executeEmailAction with draft actions", () => {
    it("sends a message via provider", async () => {
      const result = await executeEmailAction("acct-1", {
        type: "sendMessage",
        rawBase64Url: "base64data",
        threadId: "t1",
      });
      expect(result.success).toBe(true);
      expect(mockProvider.sendMessage).toHaveBeenCalledWith("base64data", "t1");
    });

    it("creates a draft via provider", async () => {
      const result = await executeEmailAction("acct-1", {
        type: "createDraft",
        rawBase64Url: "base64data",
      });
      expect(result.success).toBe(true);
      expect(mockProvider.createDraft).toHaveBeenCalledWith("base64data", undefined);
    });
  });

  describe("messageIds resolution and local DB sync", () => {
    it("resolves empty messageIds from DB before deleting or moving thread", async () => {
      const mockExecute = vi.fn(() => Promise.resolve());
      const mockSelect = vi.fn(async (sql: string) => {
        if (sql.includes("SELECT id FROM messages")) {
          return [{ id: "imap-acct-1-INBOX-100" }, { id: "imap-acct-1-INBOX-101" }];
        }
        if (sql.includes("FROM labels")) {
          return [{ id: "TRASH", imap_folder_path: "Deleted Items" }];
        }
        return [];
      });
      vi.mocked(getDb).mockResolvedValue({ execute: mockExecute, select: mockSelect } as never);

      const res = await trashThread("acct-1", "t-1", []);
      expect(res.success).toBe(true);
      expect(mockProvider.trash).toHaveBeenCalledWith("t-1", [
        "imap-acct-1-INBOX-100",
        "imap-acct-1-INBOX-101",
      ]);
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining("DELETE FROM thread_labels"),
        ["acct-1", "t-1"],
      );
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE messages SET imap_folder"),
        ["Deleted Items", "acct-1", "t-1"],
      );
    });

    it("updates thread_labels and messages.imap_folder on moveToFolder", async () => {
      const mockExecute = vi.fn(() => Promise.resolve());
      const mockSelect = vi.fn(async (sql: string) => {
        if (sql.includes("SELECT id FROM messages")) {
          return [{ id: "imap-acct-1-INBOX-200" }];
        }
        if (sql.includes("FROM labels")) {
          return [{ id: "folder-UPS", imap_folder_path: "UPS" }];
        }
        return [];
      });
      vi.mocked(getDb).mockResolvedValue({ execute: mockExecute, select: mockSelect } as never);

      const res = await moveThread("acct-1", "t-2", [], "folder-UPS");
      expect(res.success).toBe(true);
      expect(mockProvider.moveToFolder).toHaveBeenCalledWith(
        "t-2",
        ["imap-acct-1-INBOX-200"],
        "folder-UPS",
      );
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining("INSERT OR IGNORE INTO thread_labels"),
        ["acct-1", "t-2", "folder-UPS"],
      );
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE messages SET imap_folder"),
        ["UPS", "acct-1", "t-2"],
      );
    });

    it("deletes local draft message, empty thread, and removes from store on deleteDraft", async () => {
      vi.mocked(useThreadStore.getState).mockReturnValue(createMockThreadStoreState({
        updateThread: mockUpdateThread,
        removeThread: mockRemoveThread,
        clearMultiSelect: vi.fn(),
        selectThread: vi.fn(),
      }) as never);

      const mockExecute = vi.fn(() => Promise.resolve());
      const mockSelect = vi.fn(async (sql: string) => {
        if (sql.includes("SELECT id, thread_id FROM messages")) {
          return [{ id: "imap-acct-1-Drafts-42", thread_id: "t-draft-42" }];
        }
        if (sql.includes("SELECT id FROM messages WHERE account_id = $1 AND thread_id = $2 LIMIT 1")) {
          return [];
        }
        return [];
      });
      vi.mocked(getDb).mockResolvedValue({ execute: mockExecute, select: mockSelect } as never);

      const res = await deleteDraft("acct-1", "imap-acct-1-Drafts-42", "t-draft-42");
      expect(res.success).toBe(true);
      expect(mockProvider.deleteDraft).toHaveBeenCalledWith("imap-acct-1-Drafts-42");
      expect(mockExecute).toHaveBeenCalledWith(
        "DELETE FROM messages WHERE account_id = $1 AND id = $2",
        ["acct-1", "imap-acct-1-Drafts-42"],
      );
      expect(mockExecute).toHaveBeenCalledWith(
        "DELETE FROM threads WHERE account_id = $1 AND id = $2",
        ["acct-1", "t-draft-42"],
      );
      expect(mockRemoveThread).toHaveBeenCalledWith("t-draft-42");
    });

    it("preserves non-empty conversation thread when deleting a reply draft", async () => {
      vi.mocked(useThreadStore.getState).mockReturnValue(createMockThreadStoreState({
        updateThread: mockUpdateThread,
        removeThread: mockRemoveThread,
        clearMultiSelect: vi.fn(),
        selectThread: vi.fn(),
      }) as never);

      const mockExecute = vi.fn(() => Promise.resolve());
      const mockSelect = vi.fn(async (sql: string) => {
        if (sql.includes("SELECT id, thread_id FROM messages")) {
          return [{ id: "imap-acct-1-Drafts-99", thread_id: "t-inbox-1" }];
        }
        if (sql.includes("SELECT id FROM messages WHERE account_id = $1 AND thread_id = $2 LIMIT 1")) {
          return [{ id: "imap-acct-1-INBOX-10" }];
        }
        return [];
      });
      vi.mocked(getDb).mockResolvedValue({ execute: mockExecute, select: mockSelect } as never);

      const res = await deleteDraft("acct-1", "imap-acct-1-Drafts-99", "t-inbox-1");
      expect(res.success).toBe(true);
      expect(mockExecute).not.toHaveBeenCalledWith(
        "DELETE FROM threads WHERE account_id = $1 AND id = $2",
        expect.anything(),
      );
      expect(mockRemoveThread).not.toHaveBeenCalled();
    });

    it("restores trashed thread to INBOX via untrashThread", async () => {
      const mockExecute = vi.fn(() => Promise.resolve());
      const mockSelect = vi.fn(async (sql: string) => {
        if (sql.includes("SELECT id FROM messages")) {
          return [{ id: "imap-acct-1-Trash-55" }];
        }
        if (sql.includes("FROM labels")) {
          return [{ id: "TRASH", imap_folder_path: "Trash" }];
        }
        return [];
      });
      vi.mocked(getDb).mockResolvedValue({ execute: mockExecute, select: mockSelect } as never);

      const res = await untrashThread("acct-1", "t-trash-1", []);
      expect(res.success).toBe(true);
      expect(mockRemoveThread).toHaveBeenCalledWith("t-trash-1");
      expect(mockProvider.untrash).toHaveBeenCalledWith("t-trash-1", [
        "imap-acct-1-Trash-55",
      ]);
      expect(mockExecute).toHaveBeenCalledWith(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = $3",
        ["acct-1", "t-trash-1", "TRASH"],
      );
      expect(mockExecute).toHaveBeenCalledWith(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'INBOX')",
        ["acct-1", "t-trash-1"],
      );
      expect(mockExecute).toHaveBeenCalledWith(
        "UPDATE messages SET imap_folder = 'INBOX', imap_uid = NULL WHERE account_id = $1 AND thread_id = $2 AND imap_folder IS NOT NULL",
        ["acct-1", "t-trash-1"],
      );
    });
  });

  describe("thread splitting & single-message deletion", () => {
    it("splits a multi-message thread into standalone threads", async () => {
      const mockExecute = vi.fn(() => Promise.resolve());
      const mockSelect = vi.fn(async (sql: string) => {
        if (sql.includes("FROM messages") && sql.includes("thread_id = $2")) {
          // First call (loadThreadContext) returns 3 messages; second call (recomputeThreadStats) returns 1 remaining
          const selectMsgCalls = mockSelect.mock.calls.filter(([s]) => {
            const text = String(s);
            return text.includes("FROM messages") && text.includes("thread_id = $2");
          }).length;
          if (selectMsgCalls === 1) {
            return [
              { id: "m1", account_id: "acct-1", thread_id: "t1", subject: "Grab", snippet: "1", date: 100, is_read: 1, is_starred: 0, imap_folder: "INBOX" },
              { id: "m2", account_id: "acct-1", thread_id: "t1", subject: "Grab", snippet: "2", date: 200, is_read: 0, is_starred: 1, imap_folder: "INBOX" },
              { id: "m3", account_id: "acct-1", thread_id: "t1", subject: "Grab", snippet: "3", date: 300, is_read: 1, is_starred: 0, imap_folder: "INBOX" },
            ];
          }
          return [
            { id: "m3", account_id: "acct-1", thread_id: "t1", subject: "Grab", snippet: "3", date: 300, is_read: 1, is_starred: 0, imap_folder: "INBOX" },
          ];
        }
        if (sql.includes("FROM thread_labels")) {
          return [{ label_id: "INBOX" }, { label_id: "UNREAD" }, { label_id: "STARRED" }];
        }
        if (sql.includes("FROM labels")) {
          return [{ id: "INBOX", imap_folder_path: "INBOX" }];
        }
        if (sql.includes("FROM thread_categories")) {
          return [{ category: "Promotions" }];
        }
        return [];
      });
      vi.mocked(getDb).mockResolvedValue({ execute: mockExecute, select: mockSelect } as never);

      const res = await splitThread("acct-1", "t1");
      expect(res.success).toBe(true);
      expect(res.splitThreadIds).toEqual(["t1", "split-m1", "split-m2"]);
      expect(mockExecute).toHaveBeenCalledWith(
        "UPDATE messages SET thread_id = $1 WHERE account_id = $2 AND id = $3",
        ["split-m1", "acct-1", "m1"],
      );
      expect(mockExecute).toHaveBeenCalledWith(
        "UPDATE messages SET thread_id = $1 WHERE account_id = $2 AND id = $3",
        ["split-m2", "acct-1", "m2"],
      );
      expect(mockUpdateThread).toHaveBeenCalledWith("t1", {
        messageCount: 1,
        isRead: true,
        isStarred: false,
      });
    });

    it("ungroups a single message out of a thread", async () => {
      const mockExecute = vi.fn(() => Promise.resolve());
      let calls = 0;
      const mockSelect = vi.fn(async (sql: string) => {
        if (sql.includes("FROM messages WHERE account_id = $1 AND thread_id = $2")) {
          calls++;
          if (calls === 1) {
            return [
              { id: "m1", account_id: "acct-1", thread_id: "t1", subject: "Grab", snippet: "1", date: 100, is_read: 1, is_starred: 0, imap_folder: null },
              { id: "m2", account_id: "acct-1", thread_id: "t1", subject: "Grab", snippet: "2", date: 200, is_read: 1, is_starred: 0, imap_folder: null },
            ];
          }
          return [
            { id: "m2", account_id: "acct-1", thread_id: "t1", subject: "Grab", snippet: "2", date: 200, is_read: 1, is_starred: 0, imap_folder: null },
          ];
        }
        if (sql.includes("FROM thread_labels")) {
          return [{ label_id: "INBOX" }];
        }
        return [];
      });
      vi.mocked(getDb).mockResolvedValue({ execute: mockExecute, select: mockSelect } as never);

      const res = await ungroupMessageFromThread("acct-1", "t1", "m1");
      expect(res.success).toBe(true);
      expect(res.newThreadId).toBe("split-m1");
      expect(mockExecute).toHaveBeenCalledWith(
        "UPDATE messages SET thread_id = $1 WHERE account_id = $2 AND id = $3",
        ["split-m1", "acct-1", "m1"],
      );
    });

    it("permanently deletes only a single message in a grouped thread", async () => {
      const mockExecute = vi.fn(() => Promise.resolve());
      let calls = 0;
      const mockSelect = vi.fn(async (sql: string) => {
        if (sql.includes("FROM messages WHERE account_id = $1 AND thread_id = $2")) {
          calls++;
          if (calls === 1) {
            return [
              { id: "m1", account_id: "acct-1", thread_id: "t1", subject: "Grab", snippet: "1", date: 100, is_read: 1, is_starred: 0, imap_folder: "INBOX" },
              { id: "m2", account_id: "acct-1", thread_id: "t1", subject: "Grab", snippet: "2", date: 200, is_read: 1, is_starred: 0, imap_folder: "INBOX" },
            ];
          }
          return [
            { id: "m2", account_id: "acct-1", thread_id: "t1", subject: "Grab", snippet: "2", date: 200, is_read: 1, is_starred: 0, imap_folder: "INBOX" },
          ];
        }
        return [];
      });
      vi.mocked(getDb).mockResolvedValue({ execute: mockExecute, select: mockSelect } as never);

      const res = await deleteSingleMessage("acct-1", "t1", "m1", true);
      expect(res.success).toBe(true);
      expect(mockProvider.permanentDelete).toHaveBeenCalledWith("t1", ["m1"]);
      expect(mockExecute).toHaveBeenCalledWith(
        "DELETE FROM messages WHERE account_id = $1 AND id = $2",
        ["acct-1", "m1"],
      );
      expect(mockRemoveThread).not.toHaveBeenCalled();
    });

    it("uses provider.trashMessage when trashing a single message in Gmail", async () => {
      const trashMessage = vi.fn(() => Promise.resolve());
      vi.mocked(getEmailProvider).mockResolvedValue({
        ...mockProvider,
        trashMessage,
      } as never);
      const mockExecute = vi.fn(() => Promise.resolve());
      let calls = 0;
      const mockSelect = vi.fn(async (sql: string) => {
        if (sql.includes("FROM messages WHERE account_id = $1 AND thread_id = $2")) {
          calls++;
          if (calls === 1) {
            return [
              { id: "m1", account_id: "acct-1", thread_id: "t1", subject: "Grab", snippet: "1", date: 100, is_read: 1, is_starred: 0, imap_folder: null },
              { id: "m2", account_id: "acct-1", thread_id: "t1", subject: "Grab", snippet: "2", date: 200, is_read: 1, is_starred: 0, imap_folder: null },
            ];
          }
          return [
            { id: "m2", account_id: "acct-1", thread_id: "t1", subject: "Grab", snippet: "2", date: 200, is_read: 1, is_starred: 0, imap_folder: null },
          ];
        }
        return [];
      });
      vi.mocked(getDb).mockResolvedValue({ execute: mockExecute, select: mockSelect } as never);

      const res = await deleteSingleMessage("acct-1", "t1", "m1", false);
      expect(res.success).toBe(true);
      expect(trashMessage).toHaveBeenCalledWith("m1");
      expect(mockProvider.trash).not.toHaveBeenCalled();
      expect(mockExecute).toHaveBeenCalledWith(
        "UPDATE messages SET thread_id = $1 WHERE account_id = $2 AND id = $3",
        ["trash-m1", "acct-1", "m1"],
      );
    });
  });

  describe("mergeThreads", () => {
    function assertBindParamsMatch(sql: string, params: unknown[]) {
      const matches = [...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
      if (matches.length === 0) return;
      const uniqueIndices = new Set(matches);
      const maxIndex = Math.max(...uniqueIndices);
      expect(uniqueIndices.size).toBe(maxIndex);
      expect(params).toHaveLength(maxIndex);
    }

    it("merges multiple selected threads into one canonical thread with valid SQL bind params, preserving notes, labels, and selection", async () => {
      const mockExecute = vi.fn(async (sql: string, params: unknown[] = []) => {
        assertBindParamsMatch(sql, params);
      });
      const mockSelect = vi.fn(async (sql: string, params: unknown[] = []) => {
        assertBindParamsMatch(sql, params);
        if (sql.includes("FROM threads")) {
          return [
            { id: "split-m1", subject: "Follow up", last_message_at: 2000, is_pinned: 0, is_muted: 0 },
            { id: "t-orig", subject: "Original email", last_message_at: 1000, is_pinned: 1, is_muted: 0 },
          ];
        }
        if (sql.includes("SELECT DISTINCT label_id FROM thread_labels")) {
          return [{ label_id: "INBOX" }, { label_id: "SENT" }];
        }
        if (sql.includes("FROM thread_notes")) {
          return [
            { thread_id: "t-orig", note: "First note" },
            { thread_id: "split-m1", note: "Split note" },
          ];
        }
        if (sql.includes("FROM follow_up_reminders") && sql.includes("ORDER BY remind_at")) {
          return [{ id: "fu-1" }];
        }
        if (sql.includes("FROM messages")) {
          return [
            { subject: "Original email", snippet: "Hello", date: 1000, is_read: 1, is_starred: 0 },
            { subject: "Re: Original email", snippet: "Reply", date: 2000, is_read: 0, is_starred: 1 },
          ];
        }
        return [];
      });
      vi.mocked(getDb).mockResolvedValue({ execute: mockExecute, select: mockSelect } as never);
      vi.mocked(getSelectedThreadId).mockReturnValue("split-m1");

      const clearMultiSelect = vi.fn();
      const selectThread = vi.fn();
      vi.mocked(useThreadStore.getState).mockReturnValue(createMockThreadStoreState({
        updateThread: mockUpdateThread,
        removeThread: mockRemoveThread,
        clearMultiSelect,
        selectThread,
      }) as never);

      const res = await mergeThreads("acct-1", ["split-m1", "t-orig"]);

      expect(res).toEqual({ success: true, mergedThreadId: "t-orig" });
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE messages SET thread_id = $1"),
        ["t-orig", "acct-1", "split-m1"],
      );
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE message_notes SET thread_id = $1"),
        ["t-orig", "acct-1", "split-m1"],
      );
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining("DELETE FROM follow_up_reminders\n       WHERE account_id = $1 AND thread_id IN ($2)"),
        ["acct-1", "split-m1"],
      );
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining("DELETE FROM thread_categories\n       WHERE account_id = $1 AND thread_id IN ($2)"),
        ["acct-1", "split-m1"],
      );
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO thread_notes"),
        ["acct-1", "t-orig", "First note\n\nSplit note"],
      );
      expect(mockRemoveThread).toHaveBeenCalledWith("split-m1");
      expect(mockUpdateThread).toHaveBeenCalledWith(
        "t-orig",
        expect.objectContaining({
          messageCount: 2,
          isRead: false,
          isStarred: true,
          isPinned: true,
          labelIds: ["INBOX", "SENT", "UNREAD", "STARRED"],
        }),
      );
      expect(clearMultiSelect).toHaveBeenCalled();
      expect(selectThread).toHaveBeenCalledWith("t-orig");
      expect(navigateToThread).toHaveBeenCalledWith("t-orig");
    });

    it("honors preferredTargetThreadId when merging across folders even if another selected thread is older", async () => {
      const mockExecute = vi.fn(async () => {});
      const mockSelect = vi.fn(async (sql: string) => {
        if (sql.includes("FROM threads")) {
          return [
            { id: "t-older-sent", subject: "Sent mail", last_message_at: 500, is_pinned: 0, is_muted: 0 },
            { id: "t-chosen-target", subject: "Received mail", last_message_at: 2000, is_pinned: 0, is_muted: 0 },
          ];
        }
        if (sql.includes("SELECT DISTINCT label_id FROM thread_labels")) {
          return [{ label_id: "INBOX" }, { label_id: "SENT" }];
        }
        if (sql.includes("FROM messages")) {
          return [
            { subject: "Sent mail", snippet: "s1", date: 500, is_read: 1, is_starred: 0 },
            { subject: "Received mail", snippet: "r1", date: 2000, is_read: 1, is_starred: 0 },
          ];
        }
        return [];
      });
      vi.mocked(getDb).mockResolvedValue({ execute: mockExecute, select: mockSelect } as never);
      vi.mocked(useThreadStore.getState).mockReturnValue(createMockThreadStoreState({
        updateThread: mockUpdateThread,
        removeThread: mockRemoveThread,
        clearMultiSelect: vi.fn(),
        selectThread: vi.fn(),
      }) as never);

      const res = await mergeThreads(
        "acct-1",
        ["t-chosen-target", "t-older-sent"],
        "t-chosen-target",
      );

      expect(res).toEqual({ success: true, mergedThreadId: "t-chosen-target" });
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE messages SET thread_id = $1"),
        ["t-chosen-target", "acct-1", "t-older-sent"],
      );
      expect(mockRemoveThread).toHaveBeenCalledWith("t-older-sent");
    });
  });
});
