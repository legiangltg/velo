import { describe, it, expect } from "vitest";
import { buildSearchQuery } from "./searchQueryBuilder";
import type { ParsedSearchQuery } from "./searchParser";

describe("buildSearchQuery", () => {
  it("builds FTS query for free text only", () => {
    const parsed: ParsedSearchQuery = { freeText: "hello world" };
    const { sql, params } = buildSearchQuery(parsed);
    expect(sql).toContain("messages_fts MATCH");
    expect(sql).toContain("ORDER BY rank");
    expect(params[0]).toBe("hello world");
  });

  it("builds from: filter", () => {
    const parsed: ParsedSearchQuery = { freeText: "", from: "john" };
    const { sql, params } = buildSearchQuery(parsed);
    expect(sql).toContain("m.from_address LIKE");
    expect(sql).toContain("m.from_name LIKE");
    expect(params).toContain("john");
  });

  it("builds to: filter", () => {
    const parsed: ParsedSearchQuery = { freeText: "", to: "jane" };
    const { sql, params } = buildSearchQuery(parsed);
    expect(sql).toContain("m.to_addresses LIKE");
    expect(params).toContain("jane");
  });

  it("builds subject: filter", () => {
    const parsed: ParsedSearchQuery = { freeText: "", subject: "meeting" };
    const { sql, params } = buildSearchQuery(parsed);
    expect(sql).toContain("m.subject LIKE");
    expect(params).toContain("meeting");
  });

  it("builds has:attachment filter", () => {
    const parsed: ParsedSearchQuery = { freeText: "", hasAttachment: true };
    const { sql } = buildSearchQuery(parsed);
    expect(sql).toContain("EXISTS (SELECT 1 FROM attachments");
  });

  it("builds is:unread filter", () => {
    const parsed: ParsedSearchQuery = { freeText: "", isUnread: true };
    const { sql } = buildSearchQuery(parsed);
    expect(sql).toContain("m.is_read = 0");
  });

  it("builds is:read filter", () => {
    const parsed: ParsedSearchQuery = { freeText: "", isRead: true };
    const { sql } = buildSearchQuery(parsed);
    expect(sql).toContain("m.is_read = 1");
  });

  it("builds is:starred filter", () => {
    const parsed: ParsedSearchQuery = { freeText: "", isStarred: true };
    const { sql } = buildSearchQuery(parsed);
    expect(sql).toContain("m.is_starred = 1");
  });

  it("builds before: date filter", () => {
    const ts = Math.floor(new Date(2024, 0, 15).getTime() / 1000);
    const parsed: ParsedSearchQuery = { freeText: "", before: ts };
    const { sql, params } = buildSearchQuery(parsed);
    expect(sql).toContain("m.date <");
    expect(params).toContain(ts);
  });

  it("builds after: date filter", () => {
    const ts = Math.floor(new Date(2024, 5, 1).getTime() / 1000);
    const parsed: ParsedSearchQuery = { freeText: "", after: ts };
    const { sql, params } = buildSearchQuery(parsed);
    expect(sql).toContain("m.date >");
    expect(params).toContain(ts);
  });

  it("builds label: filter", () => {
    const parsed: ParsedSearchQuery = { freeText: "", label: "work" };
    const { sql, params } = buildSearchQuery(parsed);
    expect(sql).toContain("LOWER(l.name) = LOWER");
    expect(params).toContain("work");
  });

  it("adds account filter when provided", () => {
    const parsed: ParsedSearchQuery = { freeText: "test" };
    const { sql, params } = buildSearchQuery(parsed, "account-123");
    expect(sql).toContain("m.account_id =");
    expect(params).toContain("account-123");
  });

  it("respects limit parameter", () => {
    const parsed: ParsedSearchQuery = { freeText: "test" };
    const { sql, params } = buildSearchQuery(parsed, undefined, 25);
    expect(sql).toContain("LIMIT");
    expect(params[params.length - 1]).toBe(25);
  });

  it("combines free text with operators", () => {
    const parsed: ParsedSearchQuery = {
      freeText: "budget",
      from: "john",
      isUnread: true,
    };
    const { sql, params } = buildSearchQuery(parsed);
    expect(sql).toContain("messages_fts MATCH");
    expect(sql).toContain("m.from_address LIKE");
    expect(sql).toContain("m.is_read = 0");
    expect(params).toContain("budget");
    expect(params).toContain("john");
  });

  it("uses date DESC ordering when no free text", () => {
    const parsed: ParsedSearchQuery = { freeText: "", isUnread: true };
    const { sql } = buildSearchQuery(parsed);
    expect(sql).toContain("ORDER BY m.date DESC");
    expect(sql).not.toContain("ORDER BY rank");
  });

  it("uses rank ordering when free text present", () => {
    const parsed: ParsedSearchQuery = { freeText: "test", isUnread: true };
    const { sql } = buildSearchQuery(parsed);
    expect(sql).toContain("ORDER BY rank");
  });

  it("uses parameterized queries (no SQL injection)", () => {
    const parsed: ParsedSearchQuery = {
      freeText: "",
      from: "'; DROP TABLE messages; --",
    };
    const { sql, params } = buildSearchQuery(parsed);
    // The value should be in params, not interpolated into SQL
    expect(sql).not.toContain("DROP TABLE");
    expect(params).toContain("'; DROP TABLE messages; --");
  });

  it("filters by cc: and bcc: operators using parameterized LIKE clauses", () => {
    const parsed: ParsedSearchQuery = {
      freeText: "",
      cc: "carol@example.com",
      bcc: "dave@example.com",
    };
    const { sql, params } = buildSearchQuery(parsed, "acc-1");
    expect(sql).toContain("m.cc_addresses LIKE '%' || $2 || '%'");
    expect(sql).toContain("m.bcc_addresses LIKE '%' || $3 || '%'");
    expect(params).toEqual(["acc-1", "carol@example.com", "dave@example.com", 50]);
  });

  it("normalizes m.date in SQL for before:/after: so ms timestamps compare against seconds", () => {
    const ts = 1700000000;
    const { sql, params } = buildSearchQuery({ freeText: "", after: ts }, "acc-1");
    expect(sql).toContain("m.date > $2 * 1000");
    expect(sql).toContain("m.date > $2");
    expect(params).toContain(ts);
  });

  it("applies year+month, month-only, and offset when provided", () => {
    const ym = buildSearchQuery({ freeText: "", isStarred: true }, "acc-1", 50, { year: 2025, month: 4 }, 100);
    expect(ym.sql).toContain("LIMIT $4");
    expect(ym.sql).toContain("OFFSET $5");
    expect(ym.params).toEqual([
      "acc-1",
      new Date(2025, 3, 1).getTime(),
      new Date(2025, 4, 1).getTime(),
      50,
      100,
    ]);

    const mo = buildSearchQuery({ freeText: "", isStarred: true }, "acc-1", 50, { year: null, month: 11 });
    expect(mo.sql).toContain("strftime('%m'");
    expect(mo.params).toEqual(["acc-1", 11, 50]);
  });

  it("builds body: filter matching both body_text and body_html", () => {
    const { sql, params } = buildSearchQuery({ freeText: "", body: "vpn password" }, "acc-1");
    expect(sql).toContain("m.body_text LIKE '%' || $2 || '%'");
    expect(sql).toContain("m.body_html LIKE '%' || $2 || '%'");
    expect(params).toEqual(["acc-1", "vpn password", 50]);
  });

  it("builds filename: filter joining attachments table", () => {
    const { sql, params } = buildSearchQuery({ freeText: "", filename: "hopdong.pdf" }, "acc-1");
    expect(sql).toContain("EXISTS (SELECT 1 FROM attachments a WHERE a.account_id = m.account_id AND a.message_id = m.id AND a.filename LIKE '%' || $2 || '%')");
    expect(params).toEqual(["acc-1", "hopdong.pdf", 50]);
  });
});
