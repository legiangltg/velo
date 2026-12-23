import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("./connection", () => ({
  getDb: vi.fn(),
}));

vi.mock("./threads", () => ({
  deleteThreadIfEmpty: vi.fn(() => Promise.resolve()),
  recomputeThreadStats: vi.fn(() => Promise.resolve({ isRead: true, isStarred: false, messageCount: 1 })),
}));

import { getDb } from "./connection";
import { deleteThreadIfEmpty, recomputeThreadStats } from "./threads";
import {
  scanDuplicateEmails,
  removeDuplicateEmails,
  type DuplicateCandidateRow,
} from "./deduplicateEmails";
import { createMockDb } from "@/test/mocks";

const mockDb = createMockDb();

function makeRow(overrides: Partial<DuplicateCandidateRow> = {}): DuplicateCandidateRow {
  return {
    id: "m-1",
    account_id: "acc-1",
    thread_id: "t-1",
    from_address: "me@example.com",
    to_addresses: "client@example.com",
    subject: "Proposal",
    snippet: "Attached is the proposal",
    date: 1700000000000,
    message_id_header: "<msg-1@example.com>",
    imap_uid: 10,
    imap_folder: "Sent",
    body_cached: 1,
    has_body: 1,
    thread_message_count: 1,
    label_ids_csv: "SENT",
    ...overrides,
  };
}

describe("deduplicateEmails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getDb).mockResolvedValue(mockDb as unknown as Awaited<ReturnType<typeof getDb>>);
  });

  it("detects duplicates by RFC Message-ID and fallback signature, preferring primary server copies", async () => {
    mockDb.select.mockResolvedValueOnce([
      makeRow({
        id: "imap-sent-100",
        thread_id: "imap-sent-100",
        imap_uid: null,
        imap_folder: null,
        message_id_header: "<msg-1@example.com>",
        body_cached: 0,
        has_body: 0,
      }),
      makeRow({
        id: "imap-acc-1-Sent-10",
        thread_id: "t-sent",
        imap_uid: 10,
        imap_folder: "Sent",
        message_id_header: "MSG-1@example.com",
      }),
      makeRow({
        id: "imap-acc-1-[Gmail]/All Mail-50",
        thread_id: "t-all",
        imap_uid: 50,
        imap_folder: "[Gmail]/All Mail",
        message_id_header: "<msg-1@example.com>",
        label_ids_csv: "all-mail,INBOX",
      }),
      makeRow({
        id: "imap-sent-rewritten",
        thread_id: "imap-sent-rewritten",
        imap_uid: null,
        imap_folder: null,
        message_id_header: "<local-rewritten@velomail>",
        date: 1700000010000,
      }),
      makeRow({
        id: "imap-acc-1-INBOX-99",
        thread_id: "t-inbox-only",
        from_address: "alice@example.com",
        to_addresses: "me@example.com",
        subject: "Separate email",
        snippet: "Distinct message",
        message_id_header: "<unique@example.com>",
        imap_uid: 99,
        imap_folder: "INBOX",
        label_ids_csv: "INBOX",
      }),
    ]);

    const scan = await scanDuplicateEmails("acc-1");

    expect(scan.totalMessages).toBe(5);
    expect(scan.duplicateCount).toBe(3);
    expect(scan.groups.some((g) => g.keeper.id === "imap-acc-1-Sent-10")).toBe(true);
    const removedIds = scan.groups.flatMap((g) => g.duplicates.map((d) => d.id));
    expect(removedIds).toContain("imap-sent-100");
    expect(removedIds).toContain("imap-acc-1-[Gmail]/All Mail-50");
    expect(removedIds).toContain("imap-sent-rewritten");
    expect(removedIds).not.toContain("imap-acc-1-INBOX-99");
  });

  it("removes duplicate rows, preserves labels on keeper thread, deletes empty threads, and recomputes stats", async () => {
    mockDb.select
      // scanDuplicateEmails query
      .mockResolvedValueOnce([
        makeRow({
          id: "imap-acc-1-Sent-10",
          thread_id: "t-sent",
          imap_uid: 10,
          imap_folder: "Sent",
          label_ids_csv: "SENT",
        }),
        makeRow({
          id: "imap-acc-1-[Gmail]/All Mail-50",
          thread_id: "t-all",
          imap_uid: 50,
          imap_folder: "[Gmail]/All Mail",
          label_ids_csv: "all-mail,INBOX",
        }),
      ])
      // remaining count in t-sent
      .mockResolvedValueOnce([{ count: 1 }])
      // remaining count in t-all
      .mockResolvedValueOnce([{ count: 0 }]);

    const res = await removeDuplicateEmails("acc-1");

    expect(res).toEqual({
      removedMessages: 1,
      removedThreads: 1,
      updatedThreads: 1,
    });
    expect(mockDb.execute).toHaveBeenCalledWith(
      "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
      ["acc-1", "t-sent", "INBOX"],
    );
    expect(mockDb.execute).toHaveBeenCalledWith(
      "DELETE FROM messages WHERE account_id = $1 AND id IN ($2)",
      ["acc-1", "imap-acc-1-[Gmail]/All Mail-50"],
    );
    expect(mockDb.execute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT OR REPLACE INTO suppressed_imap_uids"),
      ["acc-1", "[Gmail]/All Mail", 50, "t-sent", "msg-1@example.com", 1700000000000],
    );
    expect(deleteThreadIfEmpty).toHaveBeenCalledWith("acc-1", "t-all");
    expect(recomputeThreadStats).toHaveBeenCalledWith("acc-1", "t-sent");
  });
});
