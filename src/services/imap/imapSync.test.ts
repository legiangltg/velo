import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// vi.mock() calls are hoisted — must use inline factories, not external references
vi.mock("./tauriCommands", () => ({
  imapListFolders: vi.fn(),
  imapGetFolderStatus: vi.fn(),
  imapFetchMessages: vi.fn(),
  imapFetchNewUids: vi.fn(),
  imapSearchAllUids: vi.fn(),
  imapSearchFolder: vi.fn(),
  imapDeltaCheck: vi.fn(),
  imapCloseSession: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./imapConfigBuilder", () => ({
  buildImapConfig: vi.fn(() => ({
    host: "imap.example.com",
    port: 993,
    security: "ssl",
    username: "user@example.com",
    password: "secret",
    auth_method: "password",
  })),
}));
vi.mock("./folderMapper", () => ({
  mapFolderToLabel: vi.fn((folder: { path: string }) => ({
    labelId: folder.path,
    labelName: folder.path,
    type: "user",
  })),
  getLabelsForMessage: vi.fn(
    (mapping: { labelId: string }, isRead: boolean, isStarred: boolean) => {
      const labels = [mapping.labelId];
      if (!isRead) labels.push("UNREAD");
      if (isStarred) labels.push("STARRED");
      return labels;
    },
  ),
  syncFoldersToLabels: vi.fn(),
  getSyncableFolders: vi.fn((folders: unknown[]) => folders),
}));
vi.mock("../db/messages", () => ({
  upsertMessage: vi.fn(),
  updateMessageThreadIds: vi.fn(),
  deleteMovedPlaceholdersByMessageId: vi.fn(),
  pruneVanishedFolderMessages: vi.fn(() => 0),
  getSyncedImapUidsForFolder: vi.fn(() => []),
  findActiveServerMessagesByRfcIds: vi.fn(() => new Map()),
  mergeFolderLabelsOntoThread: vi.fn(),
  recordSuppressedImapUids: vi.fn(),
  getSuppressedImapUidsForFolder: vi.fn(() => []),
  clearSuppressedImapUidsForFolder: vi.fn(),
}));
vi.mock("../db/threads", () => ({
  upsertThread: vi.fn(),
  setThreadLabels: vi.fn(),
  getThreadLabelIds: vi.fn(() => []),
  recomputeThreadStats: vi.fn(() => null),
  deleteThread: vi.fn(),
  deleteThreadIfEmpty: vi.fn(),
  deleteEmptyThreadsForAccount: vi.fn(),
}));
vi.mock("../db/attachments", () => ({
  upsertAttachment: vi.fn(),
}));
vi.mock("../db/accounts", () => ({
  getAccount: vi.fn(),
  updateAccountSyncState: vi.fn(),
}));
vi.mock("../db/connection", () => ({
  withTransaction: vi.fn(async (fn: () => Promise<void>) => fn()),
}));
vi.mock("../db/folderSyncState", () => ({
  upsertFolderSyncState: vi.fn(),
  getAllFolderSyncStates: vi.fn(),
}));
vi.mock("../db/pendingOperations", () => ({
  getPendingOpsForResource: vi.fn(() => []),
}));
vi.mock("../oauth/oauthTokenManager", () => ({
  ensureFreshToken: vi.fn(),
}));
vi.mock("../filters/filterEngine", () => ({
  applyFiltersToMessages: vi.fn(),
}));

import { imapMessageToParsedMessage, imapInitialSync, imapDeltaSync, imapSyncPeriod, imapSyncFolderMissing, formatImapDate, computeSinceDate, isConnectionError } from "./imapSync";
import {
  createMockImapMessage,
  createMockImapAccount,
  createMockImapFolder,
  createMockImapFolderStatus,
  createMockImapFetchResult,
} from "../../test/mocks";
import {
  imapListFolders,
  imapGetFolderStatus,
  imapFetchNewUids,
  imapSearchFolder,
  imapFetchMessages,
  imapDeltaCheck,
} from "./tauriCommands";
import { buildImapConfig } from "./imapConfigBuilder";
import { ensureFreshToken } from "../oauth/oauthTokenManager";
import { getAllFolderSyncStates, upsertFolderSyncState } from "../db/folderSyncState";
import { getAccount } from "../db/accounts";
import { withTransaction } from "../db/connection";
import {
  upsertMessage,
  updateMessageThreadIds,
  deleteMovedPlaceholdersByMessageId,
  pruneVanishedFolderMessages,
  getSyncedImapUidsForFolder,
  findActiveServerMessagesByRfcIds,
  mergeFolderLabelsOntoThread,
  recordSuppressedImapUids,
  getSuppressedImapUidsForFolder,
} from "../db/messages";
import {
  upsertThread,
  setThreadLabels,
  getThreadLabelIds,
  recomputeThreadStats,
  deleteThreadIfEmpty,
  deleteEmptyThreadsForAccount,
} from "../db/threads";
import { upsertAttachment } from "../db/attachments";

describe("imapMessageToParsedMessage", () => {
  it("converts basic IMAP message to ParsedMessage format", () => {
    const msg = createMockImapMessage();
    const { parsed } = imapMessageToParsedMessage(msg, "acc-1", "INBOX");

    expect(parsed.id).toBe("imap-acc-1-INBOX-42");
    expect(parsed.fromAddress).toBe("sender@example.com");
    expect(parsed.fromName).toBe("Sender Name");
    expect(parsed.toAddresses).toBe("recipient@example.com");
    expect(parsed.subject).toBe("Test Subject");
    expect(parsed.date).toBe(1700000000000);
    expect(parsed.isRead).toBe(false);
    expect(parsed.isStarred).toBe(false);
    expect(parsed.bodyHtml).toBe("<p>Hello</p>");
    expect(parsed.bodyText).toBe("Hello");
    expect(parsed.snippet).toBe("Hello");
    expect(parsed.rawSize).toBe(1024);
    expect(parsed.hasAttachments).toBe(false);
    expect(parsed.attachments).toEqual([]);
  });

  it("generates stable message ID from account, folder, and uid", () => {
    const msg = createMockImapMessage({ uid: 99, folder: "Sent" });
    const { parsed } = imapMessageToParsedMessage(msg, "acc-2", "SENT");
    expect(parsed.id).toBe("imap-acc-2-Sent-99");
  });

  it("includes UNREAD label for unread messages", () => {
    const msg = createMockImapMessage({ is_read: false });
    const { parsed } = imapMessageToParsedMessage(msg, "acc-1", "INBOX");
    expect(parsed.labelIds).toContain("UNREAD");
    expect(parsed.labelIds).toContain("INBOX");
  });

  it("does not include UNREAD label for read messages", () => {
    const msg = createMockImapMessage({ is_read: true });
    const { parsed } = imapMessageToParsedMessage(msg, "acc-1", "INBOX");
    expect(parsed.labelIds).not.toContain("UNREAD");
    expect(parsed.labelIds).toContain("INBOX");
  });

  it("includes STARRED label for flagged messages", () => {
    const msg = createMockImapMessage({ is_starred: true, is_read: true });
    const { parsed } = imapMessageToParsedMessage(msg, "acc-1", "INBOX");
    expect(parsed.labelIds).toContain("STARRED");
  });

  it("creates threadable message with correct fields", () => {
    const msg = createMockImapMessage({
      message_id: "<msg-abc@host.com>",
      in_reply_to: "<msg-parent@host.com>",
      references: "<msg-root@host.com> <msg-parent@host.com>",
    });
    const { threadable } = imapMessageToParsedMessage(msg, "acc-1", "INBOX");

    expect(threadable.id).toBe("imap-acc-1-INBOX-42");
    expect(threadable.messageId).toBe("<msg-abc@host.com>");
    expect(threadable.inReplyTo).toBe("<msg-parent@host.com>");
    expect(threadable.references).toBe("<msg-root@host.com> <msg-parent@host.com>");
    expect(threadable.subject).toBe("Test Subject");
    expect(threadable.date).toBe(1700000000000);
  });

  it("generates synthetic message ID when none present", () => {
    const msg = createMockImapMessage({ message_id: null });
    const { threadable } = imapMessageToParsedMessage(msg, "acc-1", "INBOX");

    expect(threadable.messageId).toBe("synthetic-acc-1-INBOX-42@velo.local");
  });

  it("converts attachments correctly", () => {
    const msg = createMockImapMessage({
      attachments: [
        {
          part_id: "2",
          filename: "report.pdf",
          mime_type: "application/pdf",
          size: 50000,
          content_id: null,
          is_inline: false,
        },
        {
          part_id: "3",
          filename: "logo.png",
          mime_type: "image/png",
          size: 1024,
          content_id: "logo-cid",
          is_inline: true,
        },
      ],
    });
    const { parsed } = imapMessageToParsedMessage(msg, "acc-1", "INBOX");

    expect(parsed.hasAttachments).toBe(true);
    expect(parsed.attachments).toHaveLength(2);
    expect(parsed.attachments[0]).toEqual({
      filename: "report.pdf",
      mimeType: "application/pdf",
      size: 50000,
      gmailAttachmentId: "2",
      contentId: null,
      isInline: false,
    });
    expect(parsed.attachments[1]).toEqual({
      filename: "logo.png",
      mimeType: "image/png",
      size: 1024,
      gmailAttachmentId: "3",
      contentId: "logo-cid",
      isInline: true,
    });
  });

  it("generates snippet from body_text when snippet is null", () => {
    const msg = createMockImapMessage({
      snippet: null,
      body_text: "This is a long email body that should be truncated to create a snippet for display purposes.",
    });
    const { parsed } = imapMessageToParsedMessage(msg, "acc-1", "INBOX");
    expect(parsed.snippet).toBe("This is a long email body that should be truncated to create a snippet for display purposes.");
  });

  it("handles null body fields gracefully", () => {
    const msg = createMockImapMessage({
      body_html: null,
      body_text: null,
      snippet: null,
    });
    const { parsed } = imapMessageToParsedMessage(msg, "acc-1", "INBOX");
    expect(parsed.bodyHtml).toBeNull();
    expect(parsed.bodyText).toBeNull();
    expect(parsed.snippet).toBe("");
  });

  it("preserves list-unsubscribe headers", () => {
    const msg = createMockImapMessage({
      list_unsubscribe: "<mailto:unsub@list.com>",
      list_unsubscribe_post: "List-Unsubscribe=One-Click",
    });
    const { parsed } = imapMessageToParsedMessage(msg, "acc-1", "INBOX");
    expect(parsed.listUnsubscribe).toBe("<mailto:unsub@list.com>");
    expect(parsed.listUnsubscribePost).toBe("List-Unsubscribe=One-Click");
  });

  it("preserves auth results", () => {
    const msg = createMockImapMessage({
      auth_results: '{"spf":"pass","dkim":"pass"}',
    });
    const { parsed } = imapMessageToParsedMessage(msg, "acc-1", "INBOX");
    expect(parsed.authResults).toBe('{"spf":"pass","dkim":"pass"}');
  });

  it("handles date=0 (unparseable Date header) without crashing", () => {
    const msg = createMockImapMessage({ date: 0 });
    const { parsed, threadable } = imapMessageToParsedMessage(msg, "acc-1", "INBOX");

    // date=0 * 1000 = 0, passed through — the caller (imapInitialSync) applies the fallback
    expect(parsed.date).toBe(0);
    expect(threadable.date).toBe(0);
    // Message should still be valid
    expect(parsed.id).toBe("imap-acc-1-INBOX-42");
    expect(parsed.fromAddress).toBe("sender@example.com");
  });
});

describe("imapInitialSync", () => {
  const mockGetAccount = vi.mocked(getAccount);
  const mockImapListFolders = vi.mocked(imapListFolders);
  const mockImapSearchFolder = vi.mocked(imapSearchFolder);
  const mockImapFetchMessages = vi.mocked(imapFetchMessages);
  const mockWithTransaction = vi.mocked(withTransaction);
  const mockUpsertMessage = vi.mocked(upsertMessage);
  const mockUpdateMessageThreadIds = vi.mocked(updateMessageThreadIds);
  const mockUpsertThread = vi.mocked(upsertThread);
  const mockUpsertAttachment = vi.mocked(upsertAttachment);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockGetAccount.mockResolvedValue(createMockImapAccount({ id: "acc-1" }));
  });

  afterEach(() => {
    // Reset persistent mock implementations to prevent leaking between describe blocks
    mockImapSearchFolder.mockReset();
    mockImapFetchMessages.mockReset();
    mockImapListFolders.mockReset();
    vi.useRealTimers();
  });

  /** Configure mocks to return a single folder with the given messages. */
  function setupFolderWithMessages(folder: string, messages: ReturnType<typeof createMockImapMessage>[]) {
    const mockFolder = createMockImapFolder({
      path: folder,
      raw_path: folder,
      exists: messages.length,
    });
    mockImapListFolders.mockResolvedValue([mockFolder]);
    // imapSearchFolder returns UIDs + folder status (no message bodies)
    mockImapSearchFolder.mockResolvedValue({
      uids: messages.map((m) => m.uid),
      folder_status: createMockImapFolderStatus({ exists: messages.length }),
    });
    // imapFetchMessages returns full messages for the requested UIDs
    mockImapFetchMessages.mockResolvedValue(
      createMockImapFetchResult(messages),
    );
    return mockFolder;
  }

  it("stores messages to DB immediately per-chunk (streaming)", async () => {
    const msg1 = createMockImapMessage({ uid: 1, message_id: "<m1@test>", subject: "First", date: Math.floor(Date.now() / 1000) });
    const msg2 = createMockImapMessage({ uid: 2, message_id: "<m2@test>", subject: "Second", date: Math.floor(Date.now() / 1000) });
    setupFolderWithMessages("INBOX", [msg1, msg2]);

    await imapInitialSync("acc-1");

    // Messages should be stored individually via upsertMessage during fetch phase
    expect(mockUpsertMessage).toHaveBeenCalledTimes(2);

    // Each message should be stored with placeholder threadId = messageId
    const firstCallArgs = mockUpsertMessage.mock.calls[0]![0];
    expect(firstCallArgs.threadId).toBe(firstCallArgs.id);

    const secondCallArgs = mockUpsertMessage.mock.calls[1]![0];
    expect(secondCallArgs.threadId).toBe(secondCallArgs.id);
  });

  it("creates placeholder thread before each message to satisfy FK constraint", async () => {
    const msg1 = createMockImapMessage({ uid: 1, message_id: "<m1@test>", subject: "Hello", date: Math.floor(Date.now() / 1000) });
    const msg2 = createMockImapMessage({ uid: 2, message_id: "<m2@test>", subject: "World", date: Math.floor(Date.now() / 1000) });
    setupFolderWithMessages("INBOX", [msg1, msg2]);

    await imapInitialSync("acc-1");

    // For each message, upsertThread should be called BEFORE upsertMessage
    // to satisfy the FK constraint (messages.thread_id → threads.id).
    // Phase 2: 2 placeholder threads + Phase 4: 1 or 2 final threads
    expect(mockUpsertThread.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(mockUpsertMessage).toHaveBeenCalledTimes(2);

    // Each placeholder thread must be created before its corresponding message.
    // Verify by checking that the nth thread call preceded the nth message call.
    for (let i = 0; i < 2; i++) {
      const threadOrder = mockUpsertThread.mock.invocationCallOrder[i]!;
      const messageOrder = mockUpsertMessage.mock.invocationCallOrder[i]!;
      expect(threadOrder).toBeLessThan(messageOrder);
    }

    // Verify placeholder threads use the message ID as thread ID
    const firstThreadCall = mockUpsertThread.mock.calls[0]![0];
    const firstMsgCall = mockUpsertMessage.mock.calls[0]![0];
    expect(firstThreadCall.id).toBe(firstMsgCall.id);
    expect(firstThreadCall.id).toBe(firstMsgCall.threadId);
  });

  it("updates thread IDs after threading phase", async () => {
    const msg1 = createMockImapMessage({ uid: 1, message_id: "<m1@test>", subject: "Hello", date: Math.floor(Date.now() / 1000) });
    setupFolderWithMessages("INBOX", [msg1]);

    await imapInitialSync("acc-1");

    // Thread record should be created: once as placeholder in Phase 2, once final in Phase 4
    expect(mockUpsertThread).toHaveBeenCalledTimes(2);

    // Thread IDs should be batch-updated via updateMessageThreadIds
    expect(mockUpdateMessageThreadIds).toHaveBeenCalledTimes(1);
    const [accountId, messageIds, threadId] = mockUpdateMessageThreadIds.mock.calls[0]!;
    expect(accountId).toBe("acc-1");
    expect(messageIds).toHaveLength(1);
    expect(threadId).toBeTruthy();
  });

  it("returns empty messages array (bodies not accumulated)", async () => {
    const msg = createMockImapMessage({ uid: 1, message_id: "<m1@test>", date: Math.floor(Date.now() / 1000) });
    setupFolderWithMessages("INBOX", [msg]);

    const result = await imapInitialSync("acc-1");

    // The streaming approach returns empty array — bodies are already in DB
    expect(result.messages).toEqual([]);
  });

  it("stores attachments immediately with the message", async () => {
    const msg = createMockImapMessage({
      uid: 1,
      message_id: "<m1@test>",
      date: Math.floor(Date.now() / 1000),
      attachments: [
        {
          part_id: "2",
          filename: "doc.pdf",
          mime_type: "application/pdf",
          size: 5000,
          content_id: null,
          is_inline: false,
        },
      ],
    });
    setupFolderWithMessages("INBOX", [msg]);

    await imapInitialSync("acc-1");

    expect(mockUpsertAttachment).toHaveBeenCalledTimes(1);
    expect(mockUpsertAttachment).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: "doc.pdf",
        mimeType: "application/pdf",
        accountId: "acc-1",
      }),
    );
  });

  it("filters messages by date cutoff", async () => {
    const recentDate = Math.floor(Date.now() / 1000) - 10; // 10 seconds ago
    const oldDate = Math.floor(Date.now() / 1000) - 400 * 86400; // 400 days ago

    const recentMsg = createMockImapMessage({ uid: 1, message_id: "<recent@test>", date: recentDate });
    const oldMsg = createMockImapMessage({ uid: 2, message_id: "<old@test>", date: oldDate });

    setupFolderWithMessages("INBOX", [recentMsg, oldMsg]);

    await imapInitialSync("acc-1", 365);

    // Only recent message should be stored (old one is beyond 365 days)
    expect(mockUpsertMessage).toHaveBeenCalledTimes(1);
    expect(mockUpsertMessage.mock.calls[0]![0].id).toContain("1"); // uid=1
  });

  it("handles empty folders gracefully", async () => {
    const mockFolder = createMockImapFolder({ path: "INBOX", raw_path: "INBOX", exists: 0 });
    mockImapListFolders.mockResolvedValue([mockFolder]);

    const result = await imapInitialSync("acc-1");

    expect(mockImapSearchFolder).not.toHaveBeenCalled();
    expect(mockUpsertMessage).not.toHaveBeenCalled();
    expect(result.messages).toEqual([]);
  });

  it("reports progress through all phases", async () => {
    const msg = createMockImapMessage({ uid: 1, message_id: "<m1@test>", date: Math.floor(Date.now() / 1000) });
    setupFolderWithMessages("INBOX", [msg]);

    const progressCalls: Array<{ phase: string }> = [];
    await imapInitialSync("acc-1", 365, (progress) => {
      progressCalls.push({ phase: progress.phase });
    });

    const phases = progressCalls.map((p) => p.phase);
    expect(phases).toContain("folders");
    expect(phases).toContain("messages");
    expect(phases).toContain("threading");
    expect(phases).toContain("storing_threads");
    expect(phases).toContain("done");
  });

  it("uses imapSearchFolder + imapFetchMessages for chunked sync per folder", async () => {
    const msg = createMockImapMessage({ uid: 1, message_id: "<m1@test>", date: Math.floor(Date.now() / 1000) });
    setupFolderWithMessages("INBOX", [msg]);

    await imapInitialSync("acc-1");

    // Should use imapSearchFolder (lightweight search) with SINCE date filter
    expect(mockImapSearchFolder).toHaveBeenCalledTimes(1);
    expect(mockImapSearchFolder).toHaveBeenCalledWith(
      expect.objectContaining({ host: "imap.example.com" }),
      "INBOX",
      expect.stringMatching(/^\d{1,2}-[A-Z][a-z]{2}-\d{4}$/), // sinceDate in DD-Mon-YYYY format
    );

    // Then fetch the messages by UID
    expect(mockImapFetchMessages).toHaveBeenCalledTimes(1);
    expect(mockImapFetchMessages).toHaveBeenCalledWith(
      expect.objectContaining({ host: "imap.example.com" }),
      "INBOX",
      [1], // UIDs from search
    );
  });

  it("wraps chunk DB writes in a transaction", async () => {
    const msg = createMockImapMessage({ uid: 1, message_id: "<m1@test>", date: Math.floor(Date.now() / 1000) });
    setupFolderWithMessages("INBOX", [msg]);

    await imapInitialSync("acc-1");

    // withTransaction should be called: once for Phase 2 chunk + once for Phase 4 batch
    expect(mockWithTransaction).toHaveBeenCalledTimes(2);
  });

  it("continues to next chunk on fetch error", async () => {
    const msg2 = createMockImapMessage({ uid: 201, message_id: "<m2@test>", date: Math.floor(Date.now() / 1000) });

    const mockFolder = createMockImapFolder({ path: "INBOX", raw_path: "INBOX", exists: 2 });
    mockImapListFolders.mockResolvedValue([mockFolder]);

    // Return UIDs in two "chunks" (we'll set CHUNK_SIZE to 200 but have UIDs 1 and 201)
    mockImapSearchFolder.mockResolvedValue({
      uids: [1, 201],
      folder_status: createMockImapFolderStatus({ exists: 2 }),
    });

    // First chunk fetch succeeds, but because both UIDs are in the same chunk (< 200),
    // we test error handling by making imapFetchMessages fail on first call and succeed on retry
    mockImapFetchMessages
      .mockRejectedValueOnce(new Error("fetch timeout"))
      .mockResolvedValueOnce(createMockImapFetchResult([msg2]));

    // This won't exercise the multi-chunk path since 2 UIDs < 200 chunk size.
    // Instead test that a search failure at folder level is handled.
    // Reset and use a simpler approach: single chunk that fails
    vi.clearAllMocks();
    mockGetAccount.mockResolvedValue(createMockImapAccount({ id: "acc-1" }));

    const msgs = Array.from({ length: 2 }, (_, i) =>
      createMockImapMessage({ uid: i + 1, message_id: `<m${i}@test>`, date: Math.floor(Date.now() / 1000) }),
    );
    setupFolderWithMessages("INBOX", msgs);

    // Even if imapFetchMessages fails for one chunk, the folder-level error is caught
    mockImapFetchMessages.mockRejectedValueOnce(new Error("chunk fetch failed"));

    const syncPromise = imapInitialSync("acc-1");
    await vi.runAllTimersAsync();
    const result = await syncPromise;

    // Sync should complete without throwing
    expect(result.messages).toEqual([]);
  });

  it("circuit breaker skips remaining folders after 5 consecutive connection failures", async () => {
    const folders = Array.from({ length: 8 }, (_, i) =>
      createMockImapFolder({ path: `folder-${i}`, raw_path: `folder-${i}`, exists: 10 }),
    );
    mockImapListFolders.mockResolvedValue(folders);
    mockImapSearchFolder.mockRejectedValue(new Error("TCP connect timed out (os error 60)"));

    // Advance timers and catch the expected error in one go to avoid
    // Vitest's unhandled-rejection tracker from flagging it.
    let caughtError: Error | null = null;
    const syncPromise = imapInitialSync("acc-1").catch((err: Error) => {
      caughtError = err;
    });
    await vi.runAllTimersAsync();
    await syncPromise;

    // All folders fail → error is propagated
    expect(caughtError).not.toBeNull();
    expect(caughtError!.message).toContain("All folders failed to sync");

    // Circuit breaker should stop after 5 failures (CIRCUIT_BREAKER_MAX_FAILURES)
    expect(mockImapSearchFolder).toHaveBeenCalledTimes(5);
  });

  it("circuit breaker resets on successful folder sync", async () => {
    const folders = [
      createMockImapFolder({ path: "f1", raw_path: "f1", exists: 10 }),
      createMockImapFolder({ path: "f2", raw_path: "f2", exists: 10 }),
      createMockImapFolder({ path: "f3", raw_path: "f3", exists: 10 }),
      createMockImapFolder({ path: "f4", raw_path: "f4", exists: 10 }),
    ];
    mockImapListFolders.mockResolvedValue(folders);

    const msg = createMockImapMessage({ uid: 1, message_id: "<m1@test>", date: Math.floor(Date.now() / 1000) });

    // First 2 fail with connection error, 3rd succeeds, 4th fails
    mockImapSearchFolder
      .mockRejectedValueOnce(new Error("TCP connect timed out"))
      .mockRejectedValueOnce(new Error("TCP connect timed out"))
      .mockResolvedValueOnce({
        uids: [msg.uid],
        folder_status: createMockImapFolderStatus({ exists: 1 }),
      })
      .mockRejectedValueOnce(new Error("TCP connect timed out"));

    mockImapFetchMessages.mockResolvedValue(createMockImapFetchResult([msg]));

    const syncPromise = imapInitialSync("acc-1");
    await vi.runAllTimersAsync();
    await syncPromise;

    // All 4 folders should be attempted (circuit breaker resets after success on f3)
    expect(mockImapSearchFolder).toHaveBeenCalledTimes(4);
  });

  it("continues on non-connection errors without triggering circuit breaker", async () => {
    const folders = Array.from({ length: 6 }, (_, i) =>
      createMockImapFolder({ path: `folder-${i}`, raw_path: `folder-${i}`, exists: 10 }),
    );
    mockImapListFolders.mockResolvedValue(folders);

    // Non-connection errors should NOT trigger circuit breaker
    mockImapSearchFolder.mockRejectedValue(new Error("PARSE failed: invalid response"));

    let caughtError: Error | null = null;
    const syncPromise = imapInitialSync("acc-1").catch((err: Error) => {
      caughtError = err;
    });
    await vi.runAllTimersAsync();
    await syncPromise;

    // All folders fail → error is propagated, but all were attempted first
    expect(caughtError).not.toBeNull();
    expect(caughtError!.message).toContain("All folders failed to sync");

    // All folders should be attempted since these aren't connection errors
    expect(mockImapSearchFolder).toHaveBeenCalledTimes(6);
  });
});

describe("formatImapDate", () => {
  it("formats a date as DD-Mon-YYYY for IMAP SINCE criterion", () => {
    // 2024-03-15 UTC
    const date = new Date(Date.UTC(2024, 2, 15));
    expect(formatImapDate(date)).toBe("15-Mar-2024");
  });

  it("handles single-digit days without zero-padding", () => {
    const date = new Date(Date.UTC(2024, 0, 5));
    expect(formatImapDate(date)).toBe("5-Jan-2024");
  });

  it("handles December correctly", () => {
    const date = new Date(Date.UTC(2024, 11, 31));
    expect(formatImapDate(date)).toBe("31-Dec-2024");
  });
});

describe("computeSinceDate", () => {
  it("returns a date daysBack+1 days ago in DD-Mon-YYYY format", () => {
    const result = computeSinceDate(365);
    // Should match DD-Mon-YYYY format
    expect(result).toMatch(/^\d{1,2}-[A-Z][a-z]{2}-\d{4}$/);
  });

  it("adds 1-day safety margin", () => {
    // For daysBack=0, should still go back 1 day
    const result = computeSinceDate(0);
    const yesterday = new Date();
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    expect(result).toBe(formatImapDate(yesterday));
  });
});

describe("isConnectionError", () => {
  it("detects 'timed out' errors", () => {
    expect(isConnectionError("TCP connect timed out (os error 60)")).toBe(true);
  });

  it("detects 'connection' errors", () => {
    expect(isConnectionError("connection reset by peer")).toBe(true);
  });

  it("detects TLS errors", () => {
    expect(isConnectionError("tls handshake failed")).toBe(true);
  });

  it("detects DNS errors", () => {
    expect(isConnectionError("dns resolution failed")).toBe(true);
  });

  it("detects ECONNREFUSED errors", () => {
    expect(isConnectionError("connect ECONNREFUSED 127.0.0.1:993")).toBe(true);
  });

  it("detects socket errors", () => {
    expect(isConnectionError("socket hang up")).toBe(true);
  });

  it("detects network errors", () => {
    expect(isConnectionError("network is unreachable")).toBe(true);
  });

  it("returns false for non-connection errors", () => {
    expect(isConnectionError("PARSE failed: invalid response")).toBe(false);
    expect(isConnectionError("authentication failed")).toBe(false);
  });
});

describe("imapInitialSync — all-folders-fail propagation", () => {
  const mockGetAccount = vi.mocked(getAccount);
  const mockImapListFolders = vi.mocked(imapListFolders);
  const mockImapSearchFolder = vi.mocked(imapSearchFolder);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockGetAccount.mockResolvedValue(createMockImapAccount({ id: "acc-1" }));
  });

  afterEach(() => {
    // Reset search mock implementation to prevent leaking into subsequent tests
    mockImapSearchFolder.mockReset();
    vi.useRealTimers();
  });

  it("throws when all folders fail and no messages were stored", async () => {
    const folders = [
      createMockImapFolder({ path: "INBOX", raw_path: "INBOX", exists: 10 }),
      createMockImapFolder({ path: "Sent", raw_path: "Sent", exists: 5 }),
    ];
    mockImapListFolders.mockResolvedValue(folders);
    mockImapSearchFolder.mockRejectedValue("authentication failed");

    let caughtError: Error | null = null;
    const syncPromise = imapInitialSync("acc-1").catch((err: Error) => {
      caughtError = err;
    });
    await vi.runAllTimersAsync();
    await syncPromise;

    expect(caughtError).not.toBeNull();
    expect(caughtError!.message).toContain("All folders failed to sync");
  });
});

describe("imapInitialSync — placeholder cleanup", () => {
  const mockGetAccount = vi.mocked(getAccount);
  const mockImapListFolders = vi.mocked(imapListFolders);
  const mockImapSearchFolder = vi.mocked(imapSearchFolder);
  const mockImapFetchMessages = vi.mocked(imapFetchMessages);
  const mockDeleteThreadIfEmpty = vi.mocked(deleteThreadIfEmpty);
  const mockDeleteEmptyThreadsForAccount = vi.mocked(deleteEmptyThreadsForAccount);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockGetAccount.mockResolvedValue(createMockImapAccount({ id: "acc-1" }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("deletes orphaned placeholder threads after threading", async () => {
    // Two messages that share the same thread via References
    const msg1 = createMockImapMessage({
      uid: 1,
      message_id: "<m1@test>",
      subject: "Thread Subject",
      date: Math.floor(Date.now() / 1000),
    });
    const msg2 = createMockImapMessage({
      uid: 2,
      message_id: "<m2@test>",
      in_reply_to: "<m1@test>",
      references: "<m1@test>",
      subject: "Re: Thread Subject",
      date: Math.floor(Date.now() / 1000) + 60,
    });

    const mockFolder = createMockImapFolder({ path: "INBOX", raw_path: "INBOX", exists: 2 });
    mockImapListFolders.mockResolvedValue([mockFolder]);
    mockImapSearchFolder.mockResolvedValue({
      uids: [1, 2],
      folder_status: createMockImapFolderStatus({ exists: 2 }),
    });
    mockImapFetchMessages.mockResolvedValue(createMockImapFetchResult([msg1, msg2]));

    await imapInitialSync("acc-1");

    // Threading should merge the two messages into one thread,
    // so placeholder cleanup should safely remove only empty placeholders
    // and ensure no orphan empty threads remain
    expect(mockDeleteThreadIfEmpty).toHaveBeenCalled();
    expect(mockDeleteEmptyThreadsForAccount).toHaveBeenCalledWith("acc-1");
  });
});

describe("imapSync — OAuth2 XOAUTH2 token passing", () => {
  it("passes fresh access token to buildImapConfig during imapInitialSync", async () => {
    const oauthAccount = createMockImapAccount({
      id: "acc-ms",
      auth_method: "oauth2",
      oauth_provider: "microsoft",
      imap_password: null,
      access_token: "stale",
      refresh_token: "ref",
    });
    vi.mocked(getAccount).mockResolvedValue(oauthAccount);
    vi.mocked(ensureFreshToken).mockResolvedValue("fresh-xoauth2-token");
    vi.mocked(imapListFolders).mockResolvedValue([]);

    await imapInitialSync("acc-ms");

    expect(ensureFreshToken).toHaveBeenCalledWith(oauthAccount);
    expect(buildImapConfig).toHaveBeenCalledWith(oauthAccount, "fresh-xoauth2-token");
  });

  it("passes fresh access token to buildImapConfig during imapDeltaSync", async () => {
    const oauthAccount = createMockImapAccount({
      id: "acc-ms",
      auth_method: "oauth2",
      oauth_provider: "microsoft",
      imap_password: null,
      access_token: "stale",
      refresh_token: "ref",
    });
    vi.mocked(getAccount).mockResolvedValue(oauthAccount);
    vi.mocked(ensureFreshToken).mockResolvedValue("fresh-delta-token");
    vi.mocked(getAllFolderSyncStates).mockResolvedValue([]);
    vi.mocked(imapListFolders).mockResolvedValue([]);

    await imapDeltaSync("acc-ms");

    expect(ensureFreshToken).toHaveBeenCalledWith(oauthAccount);
    expect(buildImapConfig).toHaveBeenCalledWith(oauthAccount, "fresh-delta-token");
  });
});

describe("imapInitialSync — folder priority, newest-first UIDs, and streaming labels", () => {
  const mockGetAccount = vi.mocked(getAccount);
  const mockImapListFolders = vi.mocked(imapListFolders);
  const mockImapSearchFolder = vi.mocked(imapSearchFolder);
  const mockImapFetchMessages = vi.mocked(imapFetchMessages);
  const mockSetThreadLabels = vi.mocked(setThreadLabels);

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAccount.mockResolvedValue(createMockImapAccount({ id: "acc-prio" }));
  });

  it("syncs INBOX before SENT and custom folders, fetches newest UIDs first, and streams setThreadLabels", async () => {
    const customFolder = createMockImapFolder({
      name: "AlphaCustom",
      path: "AlphaCustom",
      raw_path: "AlphaCustom",
      special_use: null,
      exists: 1,
    });
    const sentFolder = createMockImapFolder({
      name: "Sent Items",
      path: "SENT",
      raw_path: "SENT",
      special_use: "\\Sent",
      exists: 1,
    });
    const inboxFolder = createMockImapFolder({
      name: "Inbox",
      path: "INBOX",
      raw_path: "INBOX",
      special_use: "\\Inbox",
      exists: 60,
    });

    mockImapListFolders.mockResolvedValue([customFolder, sentFolder, inboxFolder]);

    const searchedFolders: string[] = [];
    const uids1To60 = Array.from({ length: 60 }, (_, idx) => idx + 1);
    mockImapSearchFolder.mockImplementation(async (_cfg, folderPath) => {
      searchedFolders.push(folderPath);
      if (folderPath === "INBOX") {
        return { uids: uids1To60, folder_status: createMockImapFolderStatus({ exists: 60 }) };
      }
      return { uids: [100], folder_status: createMockImapFolderStatus({ exists: 1 }) };
    });

    const fetchedBatches: Array<{ folder: string; uids: number[] }> = [];
    mockImapFetchMessages.mockImplementation(async (_cfg, folderPath, uids) => {
      fetchedBatches.push({ folder: folderPath, uids });
      return createMockImapFetchResult(
        uids.map((uid) =>
          createMockImapMessage({
            uid,
            folder: folderPath,
            message_id: `<${folderPath}-${uid}@test>`,
            subject: `Subj ${folderPath} ${uid}`,
            date: Math.floor(Date.now() / 1000) + uid,
          }),
        ),
      );
    });

    await imapInitialSync("acc-prio");

    expect(searchedFolders).toEqual(["INBOX", "SENT", "AlphaCustom"]);
    expect(fetchedBatches[0]?.folder).toBe("INBOX");
    expect(fetchedBatches[0]?.uids).toHaveLength(25);
    expect(fetchedBatches[0]?.uids[0]).toBe(60);
    expect(fetchedBatches[0]?.uids[24]).toBe(36);
    expect(fetchedBatches[1]?.folder).toBe("INBOX");
    expect(fetchedBatches[1]?.uids).toHaveLength(25);
    expect(fetchedBatches[1]?.uids[0]).toBe(35);
    expect(fetchedBatches[1]?.uids[24]).toBe(11);
    expect(fetchedBatches[2]?.folder).toBe("INBOX");
    expect(fetchedBatches[2]?.uids).toHaveLength(10);
    expect(fetchedBatches[2]?.uids[0]).toBe(10);
    expect(fetchedBatches[2]?.uids[9]).toBe(1);
    expect(mockSetThreadLabels).toHaveBeenCalledWith("acc-prio", "imap-acc-prio-INBOX-60", ["INBOX", "UNREAD"]);
    expect(mockSetThreadLabels).toHaveBeenCalledWith("acc-prio", "imap-acc-prio-SENT-100", ["SENT", "UNREAD"]);
  });
});

describe("imapSync — TRASH and SPAM thread isolation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAccount).mockResolvedValue(createMockImapAccount({ id: "acc-iso" }));
  });

  it("isolates TRASH and SPAM items from active INBOX/SENT threads during imapInitialSync", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const inboxFolder = createMockImapFolder({ name: "Inbox", path: "INBOX", raw_path: "INBOX", special_use: "\\Inbox", exists: 1 });
    const sentFolder = createMockImapFolder({ name: "Sent", path: "SENT", raw_path: "SENT", special_use: "\\Sent", exists: 1 });
    const trashFolder = createMockImapFolder({ name: "Trash", path: "TRASH", raw_path: "TRASH", special_use: "\\Trash", exists: 2 });
    const spamFolder = createMockImapFolder({ name: "Spam", path: "SPAM", raw_path: "SPAM", special_use: "\\Junk", exists: 1 });

    vi.mocked(imapListFolders).mockResolvedValue([inboxFolder, sentFolder, trashFolder, spamFolder]);
    vi.mocked(imapSearchFolder).mockImplementation(async (_cfg, folderPath) => ({
      uids: folderPath === "TRASH" ? [1, 2] : [1],
      folder_status: createMockImapFolderStatus({ exists: folderPath === "TRASH" ? 2 : 1 }),
    }));

    vi.mocked(imapFetchMessages).mockImplementation(async (_cfg, folderPath) => {
      if (folderPath === "INBOX") {
        return createMockImapFetchResult([
          createMockImapMessage({
            uid: 1,
            folder: "INBOX",
            message_id: "root@example.com",
            subject: "Active Topic",
            date: nowSec - 300,
          }),
        ]);
      }
      if (folderPath === "SENT") {
        return createMockImapFetchResult([
          createMockImapMessage({
            uid: 1,
            folder: "SENT",
            message_id: "reply@example.com",
            in_reply_to: "<root@example.com>",
            subject: "Re: Active Topic",
            date: nowSec - 200,
          }),
        ]);
      }
      if (folderPath === "TRASH") {
        return createMockImapFetchResult([
          // Deleted item sharing conversation with INBOX/SENT
          createMockImapMessage({
            uid: 1,
            folder: "TRASH",
            message_id: "old-invite@example.com",
            in_reply_to: "<root@example.com>",
            subject: "Updated invitation: Active Topic",
            date: nowSec - 250,
          }),
          // Duplicate copy of same RFC Message-ID also sitting in TRASH
          createMockImapMessage({
            uid: 2,
            folder: "TRASH",
            message_id: "root@example.com",
            subject: "Active Topic",
            date: nowSec - 300,
          }),
        ]);
      }
      return createMockImapFetchResult([
        createMockImapMessage({
          uid: 1,
          folder: "SPAM",
          message_id: "bounce@example.com",
          in_reply_to: "<reply@example.com>",
          subject: "Undeliverable: Active Topic",
          date: nowSec - 100,
        }),
      ]);
    });

    await imapInitialSync("acc-iso");

    const threadCalls = vi
      .mocked(upsertThread)
      .mock.calls.map((c) => c[0])
      .filter((t) => t.id.startsWith("imap-thread-"));
    const labelCalls = vi.mocked(setThreadLabels).mock.calls;

    // Active thread contains only INBOX + SENT (2 msgs), NOT TRASH or SPAM
    const activeThread = threadCalls.find((t) => !t.id.endsWith(":trash") && !t.id.endsWith(":spam"));
    expect(activeThread).toBeDefined();
    expect(activeThread!.messageCount).toBe(2);

    const activeLabels = labelCalls.find(([, tid]) => tid === activeThread!.id)?.[2] ?? [];
    expect(activeLabels).toContain("INBOX");
    expect(activeLabels).toContain("SENT");
    expect(activeLabels).not.toContain("TRASH");
    expect(activeLabels).not.toContain("SPAM");

    // Separate :trash and :spam threads receive only their own folder labels
    const trashThread = threadCalls.find((t) => t.id.endsWith(":trash"));
    expect(trashThread).toBeDefined();
    expect(trashThread!.messageCount).toBe(2);
    const trashLabels = labelCalls.find(([, tid]) => tid === trashThread!.id)?.[2] ?? [];
    expect(trashLabels).toContain("TRASH");
    expect(trashLabels).not.toContain("INBOX");

    const spamThread = threadCalls.find((t) => t.id.endsWith(":spam"));
    expect(spamThread).toBeDefined();
    expect(spamThread!.messageCount).toBe(1);
    const spamLabels = labelCalls.find(([, tid]) => tid === spamThread!.id)?.[2] ?? [];
    expect(spamLabels).toContain("SPAM");
    expect(spamLabels).not.toContain("SENT");
  });

  it("assigns :trash/:spam thread IDs in imapDeltaSync without overwriting active thread", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const trashFolder = createMockImapFolder({ name: "Trash", path: "TRASH", raw_path: "TRASH", special_use: "\\Trash", exists: 1 });
    vi.mocked(imapListFolders).mockResolvedValue([trashFolder]);
    vi.mocked(getAllFolderSyncStates).mockResolvedValue([
      {
        account_id: "acc-iso",
        folder_path: "TRASH",
        uidvalidity: 10,
        last_uid: 50,
        modseq: null,
        last_sync_at: nowSec - 1000,
      },
    ]);
    vi.mocked(imapDeltaCheck).mockResolvedValue([
      { folder: "TRASH", uidvalidity: 10, new_uids: [51], uidvalidity_changed: false },
    ]);
    vi.mocked(imapFetchMessages).mockResolvedValue(
      createMockImapFetchResult([
        createMockImapMessage({
          uid: 51,
          folder: "TRASH",
          message_id: "<deleted-reply@example.com>",
          in_reply_to: "<existing-active-root@example.com>",
          subject: "Re: Active Thread",
          date: nowSec - 50,
        }),
      ]),
    );

    await imapDeltaSync("acc-iso");

    const upsertedThread = vi.mocked(upsertThread).mock.calls[0]?.[0];
    expect(upsertedThread?.id.endsWith(":trash")).toBe(true);
    expect(vi.mocked(setThreadLabels)).toHaveBeenCalledWith(
      "acc-iso",
      upsertedThread!.id,
      expect.arrayContaining(["TRASH"]),
    );
  });

  it("isolates DRAFT items into :draft threads and preserves existing SENT/folder labels during imapDeltaSync", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const inboxFolder = createMockImapFolder({ name: "Inbox", path: "INBOX", raw_path: "INBOX", special_use: "\\Inbox", exists: 1 });
    const draftFolder = createMockImapFolder({ name: "Drafts", path: "DRAFT", raw_path: "DRAFT", special_use: "\\Drafts", exists: 1 });
    vi.mocked(imapListFolders).mockResolvedValue([inboxFolder, draftFolder]);
    vi.mocked(getAllFolderSyncStates).mockResolvedValue([
      {
        account_id: "acc-iso",
        folder_path: "INBOX",
        uidvalidity: 10,
        last_uid: 10,
        modseq: null,
        last_sync_at: nowSec - 1000,
      },
      {
        account_id: "acc-iso",
        folder_path: "DRAFT",
        uidvalidity: 20,
        last_uid: 5,
        modseq: null,
        last_sync_at: nowSec - 1000,
      },
    ]);
    vi.mocked(imapDeltaCheck).mockResolvedValue([
      { folder: "INBOX", uidvalidity: 10, new_uids: [11], uidvalidity_changed: false },
      { folder: "DRAFT", uidvalidity: 20, new_uids: [6], uidvalidity_changed: false },
    ]);
    vi.mocked(imapFetchMessages).mockImplementation(async (_cfg, folderPath) => {
      if (folderPath === "INBOX") {
        return createMockImapFetchResult([
          createMockImapMessage({
            uid: 11,
            folder: "INBOX",
            message_id: "partner-reply@example.com",
            in_reply_to: "<my-sent-root@example.com>",
            subject: "Re: Proposal",
            date: nowSec - 60,
            is_read: false,
          }),
        ]);
      }
      return createMockImapFetchResult([
        createMockImapMessage({
          uid: 6,
          folder: "DRAFT",
          message_id: "my-draft@example.com",
          in_reply_to: "<my-sent-root@example.com>",
          subject: "Re: Proposal",
          date: nowSec - 30,
          is_read: true,
          is_draft: true,
        }),
      ]);
    });

    vi.mocked(getThreadLabelIds).mockImplementation(async (_acc, tid) =>
      tid.endsWith(":draft") ? [] : ["SENT", "folder-UPS"],
    );
    vi.mocked(recomputeThreadStats).mockImplementation(async (_acc, tid) =>
      tid.endsWith(":draft")
        ? { isRead: true, isStarred: false, messageCount: 1 }
        : { isRead: false, isStarred: false, messageCount: 3 },
    );

    await imapDeltaSync("acc-iso");

    const threadCalls = vi.mocked(upsertThread).mock.calls.map((c) => c[0]);
    const activeThread = threadCalls.find((t) => !t.id.endsWith(":draft"));
    const draftThread = threadCalls.find((t) => t.id.endsWith(":draft"));

    expect(activeThread).toBeDefined();
    expect(draftThread).toBeDefined();

    // Active thread keeps existing SENT & folder-UPS labels alongside new INBOX & UNREAD
    const activeLabels = vi.mocked(setThreadLabels).mock.calls.find(([, tid]) => tid === activeThread!.id)?.[2] ?? [];
    expect(activeLabels).toContain("SENT");
    expect(activeLabels).toContain("folder-UPS");
    expect(activeLabels).toContain("INBOX");
    expect(activeLabels).toContain("UNREAD");
    expect(activeLabels).not.toContain("DRAFT");

    // Draft thread stays isolated with only DRAFT
    const draftLabels = vi.mocked(setThreadLabels).mock.calls.find(([, tid]) => tid === draftThread!.id)?.[2] ?? [];
    expect(draftLabels).toContain("DRAFT");
    expect(draftLabels).not.toContain("SENT");
    expect(draftLabels).not.toContain("INBOX");
  });

  it("reconciles vanished UIDs on core special folders during imapDeltaSync", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const inboxFolder = createMockImapFolder({ name: "Inbox", path: "INBOX", raw_path: "INBOX", special_use: "\\Inbox", exists: 1 });
    vi.mocked(imapListFolders).mockResolvedValue([inboxFolder]);
    vi.mocked(getAllFolderSyncStates).mockResolvedValue([
      {
        account_id: "acc-iso",
        folder_path: "INBOX",
        uidvalidity: 10,
        last_uid: 100,
        modseq: null,
        last_sync_at: nowSec - 1000,
      },
    ]);
    vi.mocked(imapDeltaCheck).mockResolvedValue([
      { folder: "INBOX", uidvalidity: 10, new_uids: [], uidvalidity_changed: false, exists: 1 },
    ]);
    vi.mocked(imapSearchFolder).mockResolvedValue({
      uids: [99],
      folder_status: createMockImapFolderStatus({ exists: 1 }),
    });
    vi.mocked(pruneVanishedFolderMessages).mockResolvedValueOnce(1);

    await imapDeltaSync("acc-iso");

    expect(pruneVanishedFolderMessages).toHaveBeenCalledWith(
      "acc-iso",
      "INBOX",
      "INBOX",
      [99],
      100,
      expect.any(Number),
    );
    expect(deleteEmptyThreadsForAccount).toHaveBeenCalledWith("acc-iso");
  });

  it("syncs all messages without date cutoff when daysBack is 0 (All time)", async () => {
    const inboxFolder = createMockImapFolder({ name: "Inbox", path: "INBOX", raw_path: "INBOX", special_use: "\\Inbox", exists: 1 });
    vi.mocked(imapListFolders).mockResolvedValue([inboxFolder]);
    vi.mocked(imapSearchFolder).mockResolvedValue({
      uids: [1],
      folder_status: createMockImapFolderStatus({ exists: 1 }),
    });
    vi.mocked(imapFetchMessages).mockResolvedValue(
      createMockImapFetchResult([
        createMockImapMessage({
          uid: 1,
          folder: "INBOX",
          message_id: "old-2015@example.com",
          subject: "Old Archive Email",
          // 2015-01-01 in unix seconds (much older than 365 days)
          date: 1420070400,
        }),
      ]),
    );

    await imapInitialSync("acc-iso", 0);

    expect(imapSearchFolder).toHaveBeenCalledWith(expect.anything(), "INBOX", null);
    expect(upsertMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "imap-acc-iso-INBOX-1",
        subject: "Old Archive Email",
      }),
    );
  });

  it("skips UIDs already stored in SQLite when resuming an interrupted initial sync", async () => {
    vi.mocked(getAllFolderSyncStates).mockResolvedValue([]);
    vi.mocked(getSyncedImapUidsForFolder).mockResolvedValue([2, 3]);
    const inboxFolder = createMockImapFolder({ name: "Inbox", path: "INBOX", raw_path: "INBOX", special_use: "\\Inbox", exists: 4 });
    vi.mocked(imapListFolders).mockResolvedValue([inboxFolder]);
    vi.mocked(imapSearchFolder).mockResolvedValue({
      uids: [1, 2, 3, 4],
      folder_status: createMockImapFolderStatus({ uidvalidity: 99, exists: 4 }),
    });
    vi.mocked(imapFetchMessages).mockResolvedValue(
      createMockImapFetchResult([
        createMockImapMessage({ uid: 4, folder: "INBOX", message_id: "m4@test", date: 1700000400 }),
        createMockImapMessage({ uid: 1, folder: "INBOX", message_id: "m1@test", date: 1700000100 }),
      ]),
    );

    const progressTotals: number[] = [];
    await imapInitialSync("acc-iso", 0, (p) => {
      if (p.phase === "messages") progressTotals.push(p.total);
    });

    // Only missing/new UIDs [4, 1] are fetched; [2, 3] are skipped
    expect(imapFetchMessages).toHaveBeenCalledWith(expect.anything(), "INBOX", [4, 1]);
    expect(progressTotals[0]).toBe(2);
    expect(upsertFolderSyncState).toHaveBeenCalledWith(
      expect.objectContaining({
        account_id: "acc-iso",
        folder_path: "INBOX",
        uidvalidity: 99,
        last_uid: 4,
      }),
    );
  });

  it("uses imapFetchNewUids for folders that already completed folder_sync_state during resumed initial sync", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const inboxFolder = createMockImapFolder({ name: "Inbox", path: "INBOX", raw_path: "INBOX", special_use: "\\Inbox", exists: 5000 });
    vi.mocked(imapListFolders).mockResolvedValue([inboxFolder]);
    vi.mocked(getAllFolderSyncStates).mockResolvedValue([
      {
        account_id: "acc-iso",
        folder_path: "INBOX",
        uidvalidity: 55,
        last_uid: 5000,
        modseq: null,
        last_sync_at: nowSec - 120,
      },
    ]);
    vi.mocked(imapGetFolderStatus).mockResolvedValue(
      createMockImapFolderStatus({ uidvalidity: 55, exists: 5001, uidnext: 5002 }),
    );
    vi.mocked(imapFetchNewUids).mockResolvedValue([5001]);
    vi.mocked(imapFetchMessages).mockResolvedValue(
      createMockImapFetchResult([
        createMockImapMessage({ uid: 5001, folder: "INBOX", message_id: "m5001@test", date: nowSec }),
      ]),
    );

    await imapInitialSync("acc-iso", 0);

    expect(imapSearchFolder).not.toHaveBeenCalled();
    expect(imapFetchNewUids).toHaveBeenCalledWith(expect.anything(), "INBOX", 5000);
    expect(imapFetchMessages).toHaveBeenCalledWith(expect.anything(), "INBOX", [5001]);
    expect(upsertFolderSyncState).toHaveBeenCalledWith(
      expect.objectContaining({
        folder_path: "INBOX",
        last_uid: 5001,
      }),
    );
  });
});

describe("imapSyncPeriod", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAccount).mockResolvedValue(createMockImapAccount({ id: "acc-period" }) as never);
    vi.mocked(getAllFolderSyncStates).mockResolvedValue([]);
    vi.mocked(getSyncedImapUidsForFolder).mockResolvedValue([]);
  });

  it("prioritizes missing UIDs across folders before re-syncing existing UIDs and respects date bounds", async () => {
    const startDate = new Date(2025, 2, 1, 0, 0, 0, 0); // 2025-03-01 local
    const endExclusiveDate = new Date(2025, 3, 1, 0, 0, 0, 0); // 2025-04-01 local
    const inPeriodSec = Math.floor(new Date(2025, 2, 15, 12, 0, 0).getTime() / 1000);
    const outsidePeriodSec = Math.floor(new Date(2025, 1, 27, 12, 0, 0).getTime() / 1000);

    const inboxFolder = createMockImapFolder({ name: "Inbox", path: "INBOX", raw_path: "INBOX", special_use: "\\Inbox", exists: 3 });
    const sentFolder = createMockImapFolder({ name: "Sent", path: "Sent", raw_path: "Sent", special_use: "\\Sent", exists: 1 });
    vi.mocked(imapListFolders).mockResolvedValue([inboxFolder, sentFolder]);

    vi.mocked(imapSearchFolder)
      .mockResolvedValueOnce({
        uids: [10, 11, 12],
        folder_status: createMockImapFolderStatus({ uidvalidity: 1, exists: 3 }),
      })
      .mockResolvedValueOnce({
        uids: [20],
        folder_status: createMockImapFolderStatus({ uidvalidity: 1, exists: 1 }),
      });

    // INBOX UID 10 already exists locally; UIDs 11, 12 and Sent UID 20 are missing
    vi.mocked(getSyncedImapUidsForFolder)
      .mockResolvedValueOnce([10])
      .mockResolvedValueOnce([]);

    vi.mocked(imapFetchMessages)
      // Pass 1: INBOX missing [12, 11] (11 is outside date range -> excluded)
      .mockResolvedValueOnce(
        createMockImapFetchResult([
          createMockImapMessage({ uid: 12, folder: "INBOX", message_id: "m12@test", date: inPeriodSec }),
          createMockImapMessage({ uid: 11, folder: "INBOX", message_id: "m11@test", date: outsidePeriodSec }),
        ]),
      )
      // Pass 1: Sent missing [20]
      .mockResolvedValueOnce(
        createMockImapFetchResult([
          createMockImapMessage({ uid: 20, folder: "Sent", message_id: "m20@test", date: inPeriodSec }),
        ]),
      )
      // Pass 2: INBOX existing [10]
      .mockResolvedValueOnce(
        createMockImapFetchResult([
          createMockImapMessage({ uid: 10, folder: "INBOX", message_id: "m10@test", date: inPeriodSec, is_read: true }),
        ]),
      );

    await imapSyncPeriod("acc-period", startDate, endExclusiveDate);

    // Search uses both SINCE and BEFORE with 1-day margin
    expect(imapSearchFolder).toHaveBeenCalledWith(
      expect.anything(),
      "INBOX",
      expect.any(String),
      expect.any(String),
    );
    expect(imapSearchFolder).toHaveBeenCalledWith(
      expect.anything(),
      "Sent",
      expect.any(String),
      expect.any(String),
    );

    // Order of imapFetchMessages calls: missing INBOX -> missing Sent -> existing INBOX
    const fetchCalls = vi.mocked(imapFetchMessages).mock.calls.map((c) => [c[1], c[2]]);
    expect(fetchCalls).toEqual([
      ["INBOX", [12, 11]],
      ["Sent", [20]],
      ["INBOX", [10]],
    ]);

    // Missing & existing within range stored, out-of-range UID 11 excluded
    expect(upsertMessage).toHaveBeenCalledWith(expect.objectContaining({ id: "imap-acc-period-INBOX-12" }));
    expect(upsertMessage).toHaveBeenCalledWith(expect.objectContaining({ id: "imap-acc-period-Sent-20" }));
    expect(upsertMessage).toHaveBeenCalledWith(expect.objectContaining({ id: "imap-acc-period-INBOX-10" }));
    expect(upsertMessage).not.toHaveBeenCalledWith(expect.objectContaining({ id: "imap-acc-period-INBOX-11" }));

    // Does not overwrite folder_sync_state backwards
    expect(upsertFolderSyncState).not.toHaveBeenCalled();
  });

  it("imapSyncFolderMissing fetches only missing UIDs in the target folder", async () => {
    const inboxFolder = createMockImapFolder({ name: "Inbox", path: "INBOX", raw_path: "INBOX", special_use: "\\Inbox", exists: 3 });
    vi.mocked(imapListFolders).mockResolvedValue([inboxFolder]);
    vi.mocked(imapSearchFolder).mockResolvedValue({
      uids: [1, 2, 3],
      folder_status: createMockImapFolderStatus({ uidvalidity: 77, exists: 3 }),
    });
    vi.mocked(getSyncedImapUidsForFolder).mockResolvedValue([2, 3]);
    vi.mocked(imapFetchMessages).mockResolvedValue(
      createMockImapFetchResult([
        createMockImapMessage({ uid: 1, folder: "INBOX", message_id: "m1@test", date: 1700000000 }),
      ]),
    );

    const res = await imapSyncFolderMissing("acc-period", "INBOX");

    expect(imapSearchFolder).toHaveBeenCalledWith(expect.anything(), "INBOX", null);
    expect(imapFetchMessages).toHaveBeenCalledWith(expect.anything(), "INBOX", [1]);
    expect(res.fetched).toBe(1);
    expect(upsertMessage).toHaveBeenCalledWith(expect.objectContaining({ id: "imap-acc-period-INBOX-1" }));
  });

  it("emits +1 per-email syncedEmails increments and halts cleanly on AbortSignal", async () => {
    const inboxFolder = createMockImapFolder({ name: "Inbox", path: "INBOX", raw_path: "INBOX", special_use: "\\Inbox", exists: 2 });
    const sentFolder = createMockImapFolder({ name: "Sent", path: "Sent", raw_path: "Sent", special_use: "\\Sent", exists: 1 });
    vi.mocked(imapListFolders).mockResolvedValue([inboxFolder, sentFolder]);
    vi.mocked(imapSearchFolder).mockImplementation(async (_cfg, folderPath) => ({
      uids: folderPath === "INBOX" ? [1, 2] : [10],
      folder_status: createMockImapFolderStatus({ uidvalidity: 88, exists: folderPath === "INBOX" ? 2 : 1 }),
    }));
    vi.mocked(getSyncedImapUidsForFolder).mockResolvedValue([]);

    const controller = new AbortController();
    const syncedSteps: number[] = [];

    vi.mocked(imapFetchMessages).mockImplementation(async (_cfg, folderPath) => {
      if (folderPath === "INBOX") {
        return createMockImapFetchResult([
          createMockImapMessage({ uid: 2, folder: "INBOX", message_id: "m2@test", date: 1700000200 }),
          createMockImapMessage({ uid: 1, folder: "INBOX", message_id: "m1@test", date: 1700000100 }),
        ]);
      }
      return createMockImapFetchResult([
        createMockImapMessage({ uid: 10, folder: "Sent", message_id: "s10@test", date: 1700000300 }),
      ]);
    });

    await imapInitialSync(
      "acc-period",
      0,
      (progress) => {
        if (progress.phase === "messages" && typeof progress.syncedEmails === "number") {
          syncedSteps.push(progress.syncedEmails);
          if (progress.syncedEmails === 2) {
            controller.abort();
          }
        }
      },
      controller.signal,
    );

    expect(syncedSteps).toContain(1);
    expect(syncedSteps).toContain(2);
    // Sent folder should not be fetched after aborting
    expect(imapFetchMessages).toHaveBeenCalledTimes(1);
  });

  it("preserves original placeholder date when IMAP MOVE resets INTERNALDATE on untrash", async () => {
    const originalDateMs = 1700000000000;
    const nowSec = Math.floor(Date.now() / 1000);
    const inboxFolder = createMockImapFolder({
      name: "Inbox",
      path: "INBOX",
      raw_path: "INBOX",
      special_use: "\\Inbox",
      exists: 1,
    });
    vi.mocked(imapListFolders).mockResolvedValue([inboxFolder]);
    vi.mocked(getAllFolderSyncStates).mockResolvedValue([
      {
        account_id: "acc-iso",
        folder_path: "INBOX",
        uidvalidity: 10,
        last_uid: 99,
        modseq: null,
        last_sync_at: nowSec - 100,
      },
    ]);
    vi.mocked(imapDeltaCheck).mockResolvedValue([
      { folder: "INBOX", uidvalidity: 10, new_uids: [100], uidvalidity_changed: false },
    ]);
    vi.mocked(imapFetchMessages).mockResolvedValue(
      createMockImapFetchResult([
        createMockImapMessage({
          uid: 100,
          folder: "INBOX",
          message_id: "<restored-msg@example.com>",
          subject: "Restored mail",
          date: nowSec, // Server reset date/INTERNALDATE to move time
        }),
      ]),
    );
    vi.mocked(deleteMovedPlaceholdersByMessageId).mockResolvedValueOnce(originalDateMs);

    await imapDeltaSync("acc-iso");

    expect(upsertMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "imap-acc-iso-INBOX-100",
        date: originalDateMs,
        internalDate: originalDateMs,
      }),
    );
  });

  it("suppresses cross-folder duplicate copies during delta sync and merges folder labels onto the keeper thread", async () => {
    const workFolder = createMockImapFolder({
      name: "Work",
      path: "Work",
      raw_path: "Work",
      special_use: null,
      exists: 1,
    });
    vi.mocked(getAccount).mockResolvedValue(
      createMockImapAccount({ id: "acc-dup", email: "user@example.com" }) as never,
    );
    vi.mocked(imapListFolders).mockResolvedValue([workFolder]);
    vi.mocked(getAllFolderSyncStates).mockResolvedValue([
      {
        account_id: "acc-dup",
        folder_path: "Work",
        uidvalidity: 10,
        last_uid: 19,
        modseq: null,
        last_sync_at: 1700000000,
      },
    ]);
    vi.mocked(imapDeltaCheck).mockResolvedValue([
      { folder: "Work", uidvalidity: 10, new_uids: [20], uidvalidity_changed: false },
    ]);
    vi.mocked(imapFetchMessages).mockResolvedValue(
      createMockImapFetchResult([
        createMockImapMessage({
          uid: 20,
          folder: "Work",
          message_id: "<shared-rfc@example.com>",
          subject: "Shared email",
          date: 1700000500,
        }),
      ]),
    );
    vi.mocked(findActiveServerMessagesByRfcIds).mockResolvedValueOnce(
      new Map([
        [
          "shared-rfc@example.com",
          {
            id: "imap-acc-dup-INBOX-10",
            threadId: "thread-keeper-10",
            rfcMessageId: "shared-rfc@example.com",
          },
        ],
      ]),
    );

    const result = await imapDeltaSync("acc-dup");

    expect(result.messages).toHaveLength(0);
    expect(upsertMessage).not.toHaveBeenCalled();
    expect(mergeFolderLabelsOntoThread).toHaveBeenCalledWith(
      "acc-dup",
      "thread-keeper-10",
      ["Work"],
    );
    expect(recordSuppressedImapUids).toHaveBeenCalledWith("acc-dup", [
      {
        imapFolder: "Work",
        imapUid: 20,
        keeperThreadId: "thread-keeper-10",
        rfcMessageId: "shared-rfc@example.com",
        messageDate: 1700000500000,
      },
    ]);
  });

  it("imapSyncPeriod skips suppressed duplicate UIDs in both missing and existing passes", async () => {
    const inboxFolder = createMockImapFolder({
      name: "Inbox",
      path: "INBOX",
      raw_path: "INBOX",
      special_use: "\\Inbox",
      exists: 3,
    });
    vi.mocked(getAccount).mockResolvedValue(
      createMockImapAccount({ id: "acc-sup-period", email: "user@example.com" }) as never,
    );
    vi.mocked(imapListFolders).mockResolvedValue([inboxFolder]);
    vi.mocked(getAllFolderSyncStates).mockResolvedValue([
      {
        account_id: "acc-sup-period",
        folder_path: "INBOX",
        uidvalidity: 1,
        last_uid: 3,
        modseq: null,
        last_sync_at: 1700000000,
      },
    ]);
    vi.mocked(imapSearchFolder).mockResolvedValue({
      uids: [1, 2, 3],
      folder_status: createMockImapFolderStatus({ uidvalidity: 1, uidnext: 4, exists: 3 }),
    });
    // UIDs 1, 2, 3 are all synced/suppressed; UID 2 is suppressed duplicate -> only 1 and 3 re-fetched in Pass 2
    vi.mocked(getSyncedImapUidsForFolder).mockResolvedValue([1, 2, 3]);
    vi.mocked(getSuppressedImapUidsForFolder).mockResolvedValue([2]);
    vi.mocked(imapFetchMessages).mockResolvedValue(
      createMockImapFetchResult([
        createMockImapMessage({ uid: 3, folder: "INBOX", message_id: "<m3@test>", date: 1700000300 }),
        createMockImapMessage({ uid: 1, folder: "INBOX", message_id: "<m1@test>", date: 1700000100 }),
      ]),
    );

    await imapSyncPeriod("acc-sup-period", new Date("2025-01-01"), new Date("2025-02-01"));

    expect(imapFetchMessages).toHaveBeenCalledWith(expect.anything(), "INBOX", [3, 1]);
  });
});
