import { describe, it, expect, beforeEach, vi } from "vitest";
import { buildSafeFtsQuery, searchMessages } from "./search";

const mockSelect = vi.fn();

vi.mock("./connection", () => ({
  getDb: vi.fn().mockResolvedValue({
    select: (...args: unknown[]) => mockSelect(...args),
  }),
}));

describe("buildSafeFtsQuery", () => {
  it("keeps plain alphanumeric tokens and quotes tokens with punctuation", () => {
    expect(buildSafeFtsQuery("hello world")).toBe("hello world");
    expect(buildSafeFtsQuery("192.168.1.1")).toBe('"192.168.1.1"');
    expect(buildSafeFtsQuery("vpn-dc ups.com")).toBe('"vpn-dc" "ups.com"');
  });
});

describe("searchMessages", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("dispatches body: operator queries against body_text and body_html", async () => {
    mockSelect.mockResolvedValueOnce([{ message_id: "m1", thread_id: "t1" }]);
    const hits = await searchMessages("body:invoice", "acc-1", 20);
    expect(hits).toHaveLength(1);
    expect(mockSelect).toHaveBeenCalledTimes(1);
    const [sql, params] = mockSelect.mock.calls[0]!;
    expect(sql).toContain("m.body_text LIKE '%' || $2 || '%'");
    expect(sql).toContain("m.body_html LIKE '%' || $2 || '%'");
    expect(params).toEqual(["acc-1", "invoice", 20]);
  });

  it("supplements FTS5 free-text hits with LIKE hits across body_html and deduplicates", async () => {
    mockSelect
      .mockResolvedValueOnce([{ message_id: "m1", thread_id: "t1", rank: -1 }])
      .mockResolvedValueOnce([
        { message_id: "m1", thread_id: "t1", rank: 0 },
        { message_id: "m2", thread_id: "t2", rank: 0 },
      ]);

    const hits = await searchMessages("invoice", "acc-1", 10);
    expect(hits.map((h) => h.message_id)).toEqual(["m1", "m2"]);
    expect(mockSelect).toHaveBeenCalledTimes(2);
    expect(mockSelect.mock.calls[1]![0]).toContain("m.body_html LIKE");
  });

  it("uses LIKE directly for 2-character queries that trigram FTS5 cannot match", async () => {
    mockSelect.mockResolvedValueOnce([{ message_id: "m3", thread_id: "t3", rank: 0 }]);

    const hits = await searchMessages("DC", "acc-1", 10);
    expect(hits).toHaveLength(1);
    expect(mockSelect).toHaveBeenCalledTimes(1);
    expect(mockSelect.mock.calls[0]![0]).toContain("m.body_html LIKE");
  });

  it("dispatches filename: operator queries against attachments table", async () => {
    mockSelect.mockResolvedValueOnce([{ message_id: "m4", thread_id: "t4" }]);
    const hits = await searchMessages("filename:.pdf", "acc-1", 15);
    expect(hits).toHaveLength(1);
    const [sql, params] = mockSelect.mock.calls[0]!;
    expect(sql).toContain("a.filename LIKE '%' || $2 || '%'");
    expect(params).toEqual(["acc-1", ".pdf", 15]);
  });

  it("scopes SENT search to SENT label and user-sent messages, while All Mail excludes TRASH/SPAM", async () => {
    mockSelect.mockResolvedValueOnce([]);
    await searchMessages("to:hienhv", "acc-1", 500, undefined, undefined, "SENT");
    const [sentSql, sentParams] = mockSelect.mock.calls[0]!;
    expect(sentSql).toContain("tl_s.label_id = $3");
    expect(sentSql).toContain("send_as_aliases");
    expect(sentSql).toContain("m.imap_folder IN");
    expect(sentParams).toEqual(["acc-1", "hienhv", "SENT", 500]);

    mockSelect.mockResolvedValueOnce([]);
    await searchMessages("to:hienhv", "acc-1", 500, undefined, undefined, "");
    const [allSql, allParams] = mockSelect.mock.calls[1]!;
    expect(allSql).toContain("tl_s.label_id IN ('TRASH', 'SPAM')");
    expect(allSql).not.toContain("send_as_aliases");
    expect(allParams).toEqual(["acc-1", "hienhv", 500]);
  });
});
