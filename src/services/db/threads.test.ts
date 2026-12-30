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
  muteThread,
  unmuteThread,
  getMutedThreadIds,
  deleteAllThreadsForAccount,
  deleteThreadIfEmpty,
  deleteEmptyThreadsForAccount,
  getThreadsForAccount,
  getThreadsByIds,
  getAvailableThreadYears,
  recomputeThreadStats,
} from "./threads";
import { createMockDb } from "@/test/mocks";

const mockDb = createMockDb();

describe("threads service - deleteAllThreadsForAccount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getDb).mockResolvedValue(mockDb as unknown as Awaited<ReturnType<typeof getDb>>);
  });

  it("deletes all threads for the given account", async () => {
    await deleteAllThreadsForAccount("acc-1");

    expect(mockDb.execute).toHaveBeenCalledWith(
      "DELETE FROM threads WHERE account_id = $1",
      ["acc-1"],
    );
  });

  it("deletes a thread only when it has zero messages", async () => {
    await deleteThreadIfEmpty("acc-1", "thread-placeholder");

    expect(mockDb.execute).toHaveBeenCalledWith(
      expect.stringContaining("NOT EXISTS"),
      ["acc-1", "thread-placeholder"],
    );
  });

  it("cleans up all empty orphan threads for an account", async () => {
    await deleteEmptyThreadsForAccount("acc-1");

    expect(mockDb.execute).toHaveBeenCalledWith(
      expect.stringContaining("NOT EXISTS"),
      ["acc-1"],
    );
  });
});

describe("threads service - mute", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getDb).mockResolvedValue(mockDb as unknown as Awaited<ReturnType<typeof getDb>>);
  });

  describe("muteThread", () => {
    it("calls db.execute with correct SQL to set is_muted = 1", async () => {
      await muteThread("acc-1", "thread-1");

      expect(mockDb.execute).toHaveBeenCalledWith(
        "UPDATE threads SET is_muted = 1 WHERE account_id = $1 AND id = $2",
        ["acc-1", "thread-1"],
      );
    });
  });

  describe("unmuteThread", () => {
    it("calls db.execute with correct SQL to set is_muted = 0", async () => {
      await unmuteThread("acc-1", "thread-1");

      expect(mockDb.execute).toHaveBeenCalledWith(
        "UPDATE threads SET is_muted = 0 WHERE account_id = $1 AND id = $2",
        ["acc-1", "thread-1"],
      );
    });
  });

  describe("getMutedThreadIds", () => {
    it("returns a Set of muted thread IDs", async () => {
      mockDb.select.mockResolvedValueOnce([
        { id: "thread-1" },
        { id: "thread-3" },
      ]);

      const result = await getMutedThreadIds("acc-1");

      expect(mockDb.select).toHaveBeenCalledWith(
        "SELECT id FROM threads WHERE account_id = $1 AND is_muted = 1",
        ["acc-1"],
      );
      expect(result).toBeInstanceOf(Set);
      expect(result.size).toBe(2);
      expect(result.has("thread-1")).toBe(true);
      expect(result.has("thread-3")).toBe(true);
    });

    it("returns an empty Set when no threads are muted", async () => {
      mockDb.select.mockResolvedValueOnce([]);

      const result = await getMutedThreadIds("acc-1");

      expect(result.size).toBe(0);
    });
  });
});

describe("threads service - folder-aware queries and recompute", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getDb).mockResolvedValue(mockDb as unknown as Awaited<ReturnType<typeof getDb>>);
  });

  it("prefers non-self incoming INBOX messages when querying INBOX", async () => {
    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsForAccount("acc-1", "INBOX", 25, 0);

    const [sql, params] = mockDb.select.mock.calls[0]!;
    expect(sql).toContain("m2.imap_folder = 'INBOX'");
    expect(sql).toContain("lower(coalesce(m2.from_address, '')) != lower(coalesce((SELECT a.email FROM accounts a WHERE a.id = m2.account_id LIMIT 1), ''))");
    expect(params).toEqual(["acc-1", "INBOX", 25, 0]);
  });

  it("prefers SENT-folder or owner-sent messages when querying SENT", async () => {
    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsForAccount("acc-1", "SENT", 25, 0);

    const [sql, params] = mockDb.select.mock.calls[0]!;
    expect(sql).toContain("l.id = 'SENT'");
    expect(sql).toContain("lower(coalesce(m2.from_address, '')) = lower(coalesce((SELECT a.email FROM accounts a WHERE a.id = m2.account_id LIMIT 1), ''))");
    expect(params).toEqual(["acc-1", "SENT", 25, 0]);
  });

  it("excludes TRASH and SPAM threads in All Mail query", async () => {
    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsForAccount("acc-1", undefined, 50, 0);

    const [sql, params] = mockDb.select.mock.calls[0]!;
    expect(sql).toContain("tl.label_id IN ('TRASH', 'SPAM')");
    expect(params).toEqual(["acc-1", 50, 0]);
  });

  it("recomputeThreadStats aggregates counts and read/starred status across thread messages", async () => {
    mockDb.select.mockResolvedValueOnce([
      { subject: "Orig", snippet: "s1", date: 100, is_read: 1, is_starred: 0 },
      { subject: "Re: Orig", snippet: "s2", date: 200, is_read: 0, is_starred: 1 },
    ]);

    const res = await recomputeThreadStats("acc-1", "t-1");

    expect(res).toEqual({ isRead: false, isStarred: true, messageCount: 2 });
    expect(mockDb.execute).toHaveBeenCalledWith(
      expect.stringContaining("message_count = $4"),
      ["Orig", "s2", 200, 2, 0, 1, "acc-1", "t-1"],
    );
  });

  it("filters by year and month range in SQL when dateFilter is provided", async () => {
    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsForAccount("acc-1", "INBOX", 50, 0, { year: 2026, month: 6 });

    const [sql, params] = mockDb.select.mock.calls[0]!;
    expect(sql).toContain("t.last_message_at >= $5 AND t.last_message_at < $6");
    expect(params).toEqual([
      "acc-1",
      "INBOX",
      50,
      0,
      new Date(2026, 5, 1).getTime(),
      new Date(2026, 6, 1).getTime(),
    ]);
  });

  it("filters by month only across years when year is null", async () => {
    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsForAccount("acc-1", "INBOX", 50, 0, { year: null, month: 12 });

    const [sql, params] = mockDb.select.mock.calls[0]!;
    expect(sql).toContain("strftime('%m'");
    expect(params).toEqual(["acc-1", "INBOX", 50, 0, 12]);
  });

  it("returns distinct descending years from getAvailableThreadYears", async () => {
    mockDb.select.mockResolvedValueOnce([{ year: 2026 }, { year: 2025 }]);
    const years = await getAvailableThreadYears("acc-1");
    expect(years).toEqual([2026, 2025]);
  });

  it("aggregates navCounts, labelCounts, and categoryCounts in getSidebarFolderCounts", async () => {
    mockDb.select
      .mockResolvedValueOnce([
        { label_id: "INBOX", count: 42 },
        { label_id: "SENT", count: 15 },
        { label_id: "DRAFT", count: 3 },
        { label_id: "TRASH", count: 7 },
        { label_id: "folder-UPS", count: 9 },
      ])
      .mockResolvedValueOnce([{ count: 60 }])
      .mockResolvedValueOnce([
        { category: "Primary", count: 30 },
        { category: "Updates", count: 12 },
      ]);

    const { getSidebarFolderCounts } = await import("./threads");
    const counts = await getSidebarFolderCounts("acc-1");

    expect(counts).toEqual({
      navCounts: {
        all: 60,
        inbox: 42,
        sent: 15,
        drafts: 3,
        trash: 7,
      },
      labelCounts: {
        "folder-UPS": 9,
      },
      categoryCounts: {
        Primary: 30,
        Updates: 12,
      },
    });
    for (const call of mockDb.select.mock.calls) {
      expect(call[0]).toContain("EXISTS (SELECT 1 FROM messages m_has");
    }
  });

  it("filters out empty threads with zero messages in getThreadsForAccount", async () => {
    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsForAccount("acc-1", "INBOX", 25, 0);
    expect(mockDb.select.mock.calls[0]![0]).toContain("EXISTS (SELECT 1 FROM messages m_has");

    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsForAccount("acc-1", undefined, 25, 0);
    expect(mockDb.select.mock.calls[1]![0]).toContain("EXISTS (SELECT 1 FROM messages m_has");
  });

  it("matches message dates as well as last_message_at for custom labels/folders", async () => {
    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsForAccount("acc-1", "Label_Work", 50, 0, { year: 2025, month: 3 });

    const [sql, params] = mockDb.select.mock.calls[0]!;
    expect(sql).toContain("t.last_message_at >= $5 AND t.last_message_at < $6");
    expect(sql).toContain("EXISTS (SELECT 1 FROM messages m_df");
    expect(params).toEqual([
      "acc-1",
      "Label_Work",
      50,
      0,
      new Date(2025, 2, 1).getTime(),
      new Date(2025, 3, 1).getTime(),
    ]);
  });

  it("filters unread and read threads in SQL inside getThreadsForAccount and getThreadsForCategory", async () => {
    const { getThreadsForCategory } = await import("./threads");

    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsForAccount("acc-1", "INBOX", 50, 0, undefined, "unread");
    expect(mockDb.select.mock.calls[0]![0]).toContain("AND t.is_read = 0");

    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsForAccount("acc-1", undefined, 50, 0, undefined, "read");
    expect(mockDb.select.mock.calls[1]![0]).toContain("AND t.is_read = 1");

    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsForCategory("acc-1", "Primary", 50, 0, undefined, "unread");
    expect(mockDb.select.mock.calls[2]![0]).toContain("AND t.is_read = 0");

    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsForCategory("acc-1", "Updates", 50, 0, undefined, "read");
    expect(mockDb.select.mock.calls[3]![0]).toContain("AND t.is_read = 1");
  });

  it("fetches matching threads by IDs across chunks, excludes TRASH/SPAM by default, and sorts descending", async () => {
    const olderThread = {
      id: "t-old",
      account_id: "acc-1",
      subject: "Old mail",
      snippet: "to hienhv",
      last_message_at: 1000,
      message_count: 1,
      is_read: 1,
      is_starred: 0,
      is_important: 0,
      has_attachments: 0,
      is_snoozed: 0,
      snooze_until: null,
      is_pinned: 0,
      is_muted: 0,
      from_name: "Giang",
      from_address: "giang@example.com",
      to_addresses: "hienhv@example.com",
    };
    const newerThread = {
      ...olderThread,
      id: "t-new",
      subject: "New mail",
      last_message_at: 5000,
    };

    mockDb.select.mockResolvedValueOnce([olderThread, newerThread]);
    const rows = await getThreadsByIds("acc-1", ["t-old", "t-new", "t-old"], { labelId: "SENT" });

    expect(rows.map((r) => r.id)).toEqual(["t-new", "t-old"]);
    const [sql, params] = mockDb.select.mock.calls[0]!;
    expect(sql).toContain("AND t.id IN ($2, $3)");
    expect(sql).toContain("AND tl.label_id = $4");
    expect(sql).toContain("l.id = 'SENT'");
    expect(params).toEqual(["acc-1", "t-old", "t-new", "SENT", 2, 0]);
  });

  it("excludes TRASH/SPAM across all mail when labelId is omitted in getThreadsByIds", async () => {
    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsByIds("acc-1", ["t-all"], { labelId: undefined });

    const [sql, params] = mockDb.select.mock.calls[0]!;
    expect(sql).toContain("tl.label_id IN ('TRASH', 'SPAM')");
    expect(params).toEqual(["acc-1", "t-all", 1, 0]);
  });

  it("scopes getThreadsByIds to TRASH when viewing trash and returns empty array for empty input", async () => {
    expect(await getThreadsByIds("acc-1", [])).toEqual([]);
    expect(mockDb.select).not.toHaveBeenCalled();

    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsByIds("acc-1", ["t-trash"], { labelId: "TRASH", readFilter: "unread" });

    const [sql, params] = mockDb.select.mock.calls[0]!;
    expect(sql).toContain("tl.label_id = $3");
    expect(sql).toContain("AND t.is_read = 0");
    expect(params).toEqual(["acc-1", "t-trash", "TRASH", 1, 0]);
  });

  it("computes message_count live from messages table in scoped list queries and getThreadById", async () => {
    const { getThreadById } = await import("./threads");

    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsForAccount("acc-1", "INBOX", 25, 0);
    const listSql = mockDb.select.mock.calls[0]![0] as string;
    expect(listSql).toContain("SELECT COUNT(DISTINCT COALESCE(");
    expect(listSql).toContain("AS message_count");

    mockDb.select.mockResolvedValueOnce([]);
    await getThreadById("acc-1", "t-1");
    const byIdSql = mockDb.select.mock.calls[1]![0] as string;
    expect(byIdSql).toContain("SELECT COUNT(DISTINCT COALESCE(");
    expect(byIdSql).toContain("AS message_count");
  });

  it("recomputeThreadStats deduplicates rows sharing the same normalized RFC Message-ID", async () => {
    mockDb.select.mockResolvedValueOnce([
      { id: "m1", subject: "Orig", snippet: "s1", date: 100, is_read: 1, is_starred: 0, message_id_header: "<abc@example.com>" },
      { id: "m2", subject: "Orig", snippet: "s1", date: 100, is_read: 1, is_starred: 0, message_id_header: "ABC@example.com" },
    ]);

    const res = await recomputeThreadStats("acc-1", "t-1");
    expect(res).toEqual({ isRead: true, isStarred: false, messageCount: 1 });
  });

  it("defers expensive label_ids_raw, account_email, and message_count subqueries until after LIMIT via EXISTS predicates", async () => {
    const { getThreadsForCategory } = await import("./threads");

    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsForAccount("acc-1", "INBOX", 50, 0);
    const accSql = mockDb.select.mock.calls[0]![0] as string;
    expect(accSql).toContain("EXISTS (");
    expect(accSql).not.toContain("INNER JOIN thread_labels");
    expect(accSql).not.toContain("GROUP BY t.account_id, t.id");
    expect(accSql).toContain("GROUP_CONCAT(tl_all.label_id, char(31))");
    const limitIdx = accSql.indexOf("LIMIT $3 OFFSET $4");
    const rankedIdx = accSql.indexOf("ranked_threads AS");
    const groupConcatIdx = accSql.indexOf("AS label_ids_raw");
    const msgCountIdx = accSql.indexOf("AS message_count");
    expect(limitIdx).toBeGreaterThan(-1);
    expect(rankedIdx).toBeGreaterThan(limitIdx);
    expect(groupConcatIdx).toBeGreaterThan(rankedIdx);
    expect(msgCountIdx).toBeGreaterThan(rankedIdx);

    mockDb.select.mockResolvedValueOnce([]);
    await getThreadsForCategory("acc-1", "Updates", 50, 0);
    const catSql = mockDb.select.mock.calls[1]![0] as string;
    expect(catSql).toContain("EXISTS (");
    expect(catSql).not.toContain("INNER JOIN thread_labels");
    expect(catSql).not.toContain("GROUP BY t.account_id, t.id");
  });
});
