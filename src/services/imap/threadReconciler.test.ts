import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSelect = vi.fn();
const mockExecute = vi.fn();
const mockGetThreadLabelIds = vi.fn();
const mockSetThreadLabels = vi.fn();
const mockDeleteThreadIfEmpty = vi.fn();
const mockRecomputeThreadStats = vi.fn();
const mockGetPendingOpsForResource = vi.fn();

vi.mock("../db/connection", () => ({
  getDb: vi.fn(async () => ({
    select: mockSelect,
    execute: mockExecute,
  })),
}));

vi.mock("../db/threads", () => ({
  getThreadLabelIds: (...args: unknown[]) => mockGetThreadLabelIds(...args),
  setThreadLabels: (...args: unknown[]) => mockSetThreadLabels(...args),
  deleteThreadIfEmpty: (...args: unknown[]) => mockDeleteThreadIfEmpty(...args),
  recomputeThreadStats: (...args: unknown[]) => mockRecomputeThreadStats(...args),
}));

vi.mock("../db/pendingOperations", () => ({
  getPendingOpsForResource: (...args: unknown[]) => mockGetPendingOpsForResource(...args),
}));

import {
  reconcileScopedThreadGroupsWithDb,
  healExistingImapThreadsInDb,
} from "./threadReconciler";
import type { ThreadGroup, ThreadableMessage } from "../threading/threadBuilder";

describe("threadReconciler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetPendingOpsForResource.mockResolvedValue([]);
    mockGetThreadLabelIds.mockResolvedValue([]);
  });

  it("merges a newly synced Sent reply into Person A's existing DB thread via In-Reply-To", async () => {
    mockSelect.mockResolvedValue([
      {
        id: "imap-acc1-INBOX-10",
        thread_id: "imap-thread-root00",
        message_id_header: "msgA@sender.com",
        in_reply_to_header: null,
        references_header: null,
        subject: "Báo giá dịch vụ",
        date: 1700000000000,
        label_ids_csv: "INBOX",
      },
    ]);

    const replyMsg: ThreadableMessage = {
      id: "imap-acc1-Sent-5",
      messageId: "my-reply@outlook.com",
      inReplyTo: "<msgA@sender.com>",
      references: null,
      subject: "Re: Báo giá dịch vụ",
      date: 1700000100000,
    };
    const groups: ThreadGroup[] = [
      { threadId: "imap-thread-wrong", messageIds: [replyMsg.id] },
    ];

    const reconciled = await reconcileScopedThreadGroupsWithDb(
      "acc1",
      groups,
      (id) => (id === replyMsg.id ? replyMsg : undefined),
      () => ["SENT"],
    );

    expect(reconciled).toEqual([
      { threadId: "imap-thread-root00", messageIds: ["imap-acc1-Sent-5"] },
    ]);
  });

  it("merges a newly synced reply with missing In-Reply-To via normalized subject", async () => {
    mockSelect.mockResolvedValue([
      {
        id: "imap-acc1-INBOX-10",
        thread_id: "imap-thread-orig",
        message_id_header: "msgA@sender.com",
        in_reply_to_header: null,
        references_header: null,
        subject: "Hợp đồng tháng 12",
        date: 1700000000000,
        label_ids_csv: "INBOX",
      },
    ]);

    const replyMsg: ThreadableMessage = {
      id: "imap-acc1-Sent-6",
      messageId: "my-reply2@outlook.com",
      inReplyTo: "imap-acc1-INBOX-10", // broken legacy ID
      references: null,
      subject: "Trả lời: Hợp đồng tháng 12",
      date: 1700000200000,
    };

    const reconciled = await reconcileScopedThreadGroupsWithDb(
      "acc1",
      [{ threadId: "imap-thread-other", messageIds: [replyMsg.id] }],
      (id) => (id === replyMsg.id ? replyMsg : undefined),
      () => ["SENT"],
    );

    expect(reconciled).toEqual([
      { threadId: "imap-thread-orig", messageIds: ["imap-acc1-Sent-6"] },
    ]);
  });

  it("keeps TRASH scope isolated from active threads even with identical subject and headers", async () => {
    mockSelect.mockResolvedValue([
      {
        id: "imap-acc1-INBOX-10",
        thread_id: "imap-thread-active",
        message_id_header: "msgA@sender.com",
        in_reply_to_header: null,
        references_header: null,
        subject: "Project Alpha",
        date: 1700000000000,
        label_ids_csv: "INBOX",
      },
    ]);

    const trashedMsg: ThreadableMessage = {
      id: "imap-acc1-Trash-2",
      messageId: "reply@me.com",
      inReplyTo: "<msgA@sender.com>",
      references: null,
      subject: "Re: Project Alpha",
      date: 1700000300000,
    };

    const reconciled = await reconcileScopedThreadGroupsWithDb(
      "acc1",
      [{ threadId: "imap-thread-trash:trash", messageIds: [trashedMsg.id] }],
      (id) => (id === trashedMsg.id ? trashedMsg : undefined),
      () => ["TRASH"],
    );

    expect(reconciled).toEqual([
      { threadId: "imap-thread-trash:trash", messageIds: ["imap-acc1-Trash-2"] },
    ]);
  });

  it("healExistingImapThreadsInDb merges previously ungrouped INBOX + SENT threads in SQLite", async () => {
    mockSelect.mockResolvedValue([
      {
        id: "imap-acc1-INBOX-10",
        thread_id: "imap-thread-aaa",
        message_id_header: "msgA@sender.com",
        in_reply_to_header: null,
        references_header: null,
        subject: "Chốt đơn hàng",
        date: 1700000000000,
        label_ids_csv: "INBOX",
      },
      {
        id: "imap-acc1-Sent-11",
        thread_id: "imap-thread-bbb",
        message_id_header: "reply@me.com",
        in_reply_to_header: "imap-acc1-INBOX-10", // broken In-Reply-To from before fix
        references_header: null,
        subject: "Re: Chốt đơn hàng",
        date: 1700000500000,
        label_ids_csv: "SENT",
      },
    ]);
    mockGetThreadLabelIds.mockImplementation(async (_acc: string, tid: string) =>
      tid === "imap-thread-aaa" ? ["INBOX"] : ["SENT"],
    );

    const mergedCount = await healExistingImapThreadsInDb("acc1");

    expect(mergedCount).toBe(1);
    expect(mockExecute).toHaveBeenCalledWith(
      "UPDATE messages SET thread_id = $1 WHERE account_id = $2 AND thread_id = $3",
      ["imap-thread-aaa", "acc1", "imap-thread-bbb"],
    );
    expect(mockSetThreadLabels).toHaveBeenCalledWith(
      "acc1",
      "imap-thread-aaa",
      ["INBOX", "SENT"],
    );
    expect(mockDeleteThreadIfEmpty).toHaveBeenCalledWith("acc1", "imap-thread-bbb");
    expect(mockRecomputeThreadStats).toHaveBeenCalledWith("acc1", "imap-thread-aaa");
  });
});
