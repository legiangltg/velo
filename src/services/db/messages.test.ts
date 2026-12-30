import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/services/db/connection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/db/connection")>();
  return {
    ...actual,
    getDb: vi.fn(),
  };
});

import { getDb } from "@/services/db/connection";
import {
  deleteAllMessagesForAccount,
  updateMessageThreadIds,
  pruneVanishedFolderMessages,
} from "./messages";
import { createMockDb } from "@/test/mocks";

const mockDb = createMockDb();

describe("messages service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getDb).mockResolvedValue(mockDb as unknown as Awaited<ReturnType<typeof getDb>>);
  });

  describe("deleteAllMessagesForAccount", () => {
    it("deletes all messages for the given account", async () => {
      await deleteAllMessagesForAccount("acc-1");

      expect(mockDb.execute).toHaveBeenCalledWith(
        "DELETE FROM messages WHERE account_id = $1",
        ["acc-1"],
      );
    });
  });

  describe("updateMessageThreadIds", () => {
    it("updates thread_id for a small batch of messages", async () => {
      await updateMessageThreadIds("acc-1", ["msg-1", "msg-2", "msg-3"], "thread-abc");

      expect(mockDb.execute).toHaveBeenCalledTimes(1);
      expect(mockDb.execute).toHaveBeenCalledWith(
        "UPDATE messages SET thread_id = $1 WHERE account_id = $2 AND id IN ($3, $4, $5)",
        ["thread-abc", "acc-1", "msg-1", "msg-2", "msg-3"],
      );
    });

    it("chunks large batches to stay within SQLite variable limit", async () => {
      // Create 1200 message IDs to force 3 chunks (500 + 500 + 200)
      const messageIds = Array.from({ length: 1200 }, (_, i) => `msg-${i}`);
      await updateMessageThreadIds("acc-1", messageIds, "thread-xyz");

      expect(mockDb.execute).toHaveBeenCalledTimes(3);

      // First chunk: 500 messages
      const firstCall = mockDb.execute.mock.calls[0]!;
      const firstPlaceholders = (firstCall[0] as string).match(/\$\d+/g)!;
      // $1 (threadId) + $2 (accountId) + 500 message placeholders = 502
      expect(firstPlaceholders).toHaveLength(502);
      expect(firstCall[1]).toHaveLength(502); // threadId + accountId + 500 IDs

      // Second chunk: 500 messages
      const secondCall = mockDb.execute.mock.calls[1]!;
      expect(secondCall[1]).toHaveLength(502);

      // Third chunk: 200 messages
      const thirdCall = mockDb.execute.mock.calls[2]!;
      expect(thirdCall[1]).toHaveLength(202); // threadId + accountId + 200 IDs
    });

    it("handles empty message list without calling db", async () => {
      await updateMessageThreadIds("acc-1", [], "thread-abc");

      expect(mockDb.execute).not.toHaveBeenCalled();
    });

    it("handles exactly 500 messages in a single chunk", async () => {
      const messageIds = Array.from({ length: 500 }, (_, i) => `msg-${i}`);
      await updateMessageThreadIds("acc-1", messageIds, "thread-abc");

      expect(mockDb.execute).toHaveBeenCalledTimes(1);
    });

    it("handles 501 messages in two chunks", async () => {
      const messageIds = Array.from({ length: 501 }, (_, i) => `msg-${i}`);
      await updateMessageThreadIds("acc-1", messageIds, "thread-abc");

      expect(mockDb.execute).toHaveBeenCalledTimes(2);

      // Second chunk should have just 1 message
      const secondCall = mockDb.execute.mock.calls[1]!;
      expect(secondCall[1]).toHaveLength(3); // threadId + accountId + 1 ID
    });
  });

  describe("pruneVanishedFolderMessages", () => {
    it("deletes vanished UIDs and removes stale folder label from thread", async () => {
      mockDb.select
        .mockResolvedValueOnce([
          { id: "imap-acc-1-INBOX-10", thread_id: "t-1", imap_uid: 10 },
          { id: "imap-acc-1-INBOX-11", thread_id: "t-1", imap_uid: 11 },
        ])
        // remaining msgs count in t-1
        .mockResolvedValueOnce([{ count: 1 }])
        // remaining msgs in INBOX label for t-1
        .mockResolvedValueOnce([{ count: 0 }])
        // recomputeThreadStats query inside threads.ts
        .mockResolvedValueOnce([
          { subject: "S", snippet: "B", date: 200, is_read: 1, is_starred: 0 },
        ]);

      const pruned = await pruneVanishedFolderMessages(
        "acc-1",
        "INBOX",
        "INBOX",
        [10], // UID 11 vanished from server
        20,
        50,
      );

      expect(pruned).toBe(1);
      expect(mockDb.execute).toHaveBeenCalledWith(
        "DELETE FROM messages WHERE account_id = $1 AND id IN ($2)",
        ["acc-1", "imap-acc-1-INBOX-11"],
      );
      expect(mockDb.execute).toHaveBeenCalledWith(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = $3",
        ["acc-1", "t-1", "INBOX"],
      );
    });
  });

  describe("getSyncedImapUidsForFolder", () => {
    it("returns distinct synced imap_uid numbers for the folder", async () => {
      mockDb.select.mockResolvedValueOnce([{ imap_uid: 10 }, { imap_uid: 25 }]);
      const { getSyncedImapUidsForFolder } = await import("./messages");
      const uids = await getSyncedImapUidsForFolder("acc-1", "INBOX");

      expect(uids).toEqual([10, 25]);
      expect(mockDb.select).toHaveBeenCalledWith(
        expect.stringContaining("UNION"),
        ["acc-1", "INBOX"],
      );
      expect(mockDb.select).toHaveBeenCalledWith(
        expect.stringContaining("suppressed_imap_uids"),
        ["acc-1", "INBOX"],
      );
    });

    it("records suppressed duplicate UIDs and looks up active server copies by RFC Message-ID", async () => {
      const {
        recordSuppressedImapUids,
        findActiveServerMessagesByRfcIds,
        mergeFolderLabelsOntoThread,
      } = await import("./messages");

      await recordSuppressedImapUids("acc-1", [
        {
          imapFolder: "[Gmail]/All Mail",
          imapUid: 50,
          keeperThreadId: "t-inbox",
          rfcMessageId: "<ABC@Example.com>",
          messageDate: 1700000000000,
        },
      ]);

      expect(mockDb.execute).toHaveBeenCalledWith(
        expect.stringContaining("INSERT OR REPLACE INTO suppressed_imap_uids"),
        ["acc-1", "[Gmail]/All Mail", 50, "t-inbox", "abc@example.com", 1700000000000],
      );

      mockDb.select.mockResolvedValueOnce([
        { id: "imap-acc-1-INBOX-10", thread_id: "t-inbox", message_id_header: "<ABC@Example.com>" },
      ]);
      const refs = await findActiveServerMessagesByRfcIds("acc-1", ["<abc@example.com>"]);
      expect(refs.get("abc@example.com")).toEqual({
        id: "imap-acc-1-INBOX-10",
        threadId: "t-inbox",
        rfcMessageId: "abc@example.com",
      });

      await mergeFolderLabelsOntoThread("acc-1", "t-inbox", [
        "INBOX",
        "folder-Work",
        "all-mail",
        "UNREAD",
        "TRASH",
      ]);
      expect(mockDb.execute).toHaveBeenCalledWith(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
        ["acc-1", "t-inbox", "INBOX"],
      );
      expect(mockDb.execute).toHaveBeenCalledWith(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
        ["acc-1", "t-inbox", "folder-Work"],
      );
      expect(mockDb.execute).not.toHaveBeenCalledWith(
        expect.anything(),
        ["acc-1", "t-inbox", "all-mail"],
      );
    });
  });

  describe("deleteMovedPlaceholdersByMessageId", () => {
    it("matches both bare and angle-bracketed Message-IDs and cleans up empty placeholder threads", async () => {
      mockDb.select.mockResolvedValueOnce([{ thread_id: "imap-sent-123", date: 1700000500000 }]);
      const { deleteMovedPlaceholdersByMessageId } = await import("./messages");

      const preserved = await deleteMovedPlaceholdersByMessageId("acc-1", "abc123@example.com");

      expect(preserved).toBe(1700000500000);
      expect(mockDb.execute).toHaveBeenCalledWith(
        expect.stringContaining("DELETE FROM messages"),
        ["acc-1", "abc123@example.com", "<abc123@example.com>"],
      );
      expect(mockDb.execute).toHaveBeenCalledWith(
        expect.stringContaining("DELETE FROM threads"),
        ["acc-1", "imap-sent-123"],
      );
    });
  });

  describe("getMessagesForThread deduplication", () => {
    it("deduplicates copies sharing the same RFC Message-ID and hides matching imap-sent placeholders", async () => {
      mockDb.select.mockResolvedValueOnce([
        {
          id: "imap-sent-100",
          account_id: "acc-1",
          thread_id: "t-1",
          from_address: "me@example.com",
          subject: "Re: Proposal",
          date: 1700000000000,
          message_id_header: "<reply1@example.com>",
          imap_uid: null,
          imap_folder: null,
          body_cached: 1,
          body_html: "<p>local</p>",
          body_text: "local",
        },
        {
          id: "imap-acc-1-Sent-42",
          account_id: "acc-1",
          thread_id: "t-1",
          from_address: "me@example.com",
          subject: "Re: Proposal",
          date: 1700000005000,
          message_id_header: "REPLY1@example.com",
          imap_uid: 42,
          imap_folder: "Sent",
          body_cached: 1,
          body_html: "<p>sent</p>",
          body_text: "sent",
        },
        {
          id: "imap-acc-1-[Gmail]/All Mail-99",
          account_id: "acc-1",
          thread_id: "t-1",
          from_address: "me@example.com",
          subject: "Re: Proposal",
          date: 1700000005000,
          message_id_header: "<reply1@example.com>",
          imap_uid: 99,
          imap_folder: "[Gmail]/All Mail",
          body_cached: 1,
          body_html: "<p>all</p>",
          body_text: "all",
        },
        {
          id: "imap-sent-rewritten",
          account_id: "acc-1",
          thread_id: "t-1",
          from_address: "me@example.com",
          subject: "Re: Proposal",
          date: 1700000002000,
          message_id_header: "<local-only@velomail>",
          imap_uid: null,
          imap_folder: null,
          body_cached: 1,
          body_html: "<p>local2</p>",
          body_text: "local2",
        },
      ]);

      const { getMessagesForThread } = await import("./messages");
      const msgs = await getMessagesForThread("acc-1", "t-1");

      expect(msgs).toHaveLength(1);
      expect(msgs[0]!.id).toBe("imap-acc-1-Sent-42");
      expect(mockDb.select).toHaveBeenCalledWith(
        expect.stringContaining("AS attachment_count"),
        ["acc-1", "t-1"],
      );
      expect(mockDb.select).toHaveBeenCalledWith(
        expect.stringContaining("AS attachment_names"),
        ["acc-1", "t-1"],
      );
    });
  });
});
