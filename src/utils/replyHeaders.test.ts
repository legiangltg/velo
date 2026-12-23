import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetMessageById = vi.fn();

vi.mock("@/services/db/messages", () => ({
  getMessageById: (...args: unknown[]) => mockGetMessageById(...args),
}));

import {
  formatAngleBracketId,
  buildReplyHeaderValues,
  resolveReplyHeaders,
} from "./replyHeaders";

describe("replyHeaders", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("formats valid RFC Message-IDs and rejects internal/synthetic IDs", () => {
    expect(formatAngleBracketId("abc@example.com")).toBe("<abc@example.com>");
    expect(formatAngleBracketId("<abc@example.com>")).toBe("<abc@example.com>");
    expect(formatAngleBracketId("imap-acc1-INBOX-42")).toBeNull();
    expect(formatAngleBracketId("imap-acc1-INBOX-42@local")).toBeNull();
    expect(formatAngleBracketId("synthetic-acc1-INBOX-42@velo.local")).toBeNull();
    expect(formatAngleBracketId("18f9c2a1b3d4")).toBeNull();
    expect(formatAngleBracketId("")).toBeNull();
  });

  it("builds In-Reply-To and deduplicated References chain", () => {
    const res = buildReplyHeaderValues({
      message_id_header: "msg2@example.com",
      references_header: "<msg1@example.com> <msg2@example.com>",
    });
    expect(res).toEqual({
      inReplyTo: "<msg2@example.com>",
      references: "<msg1@example.com> <msg2@example.com>",
    });

    const appended = buildReplyHeaderValues({
      message_id_header: "<msg2@example.com>",
      references_header: "<msg1@example.com>",
    });
    expect(appended).toEqual({
      inReplyTo: "<msg2@example.com>",
      references: "<msg1@example.com> <msg2@example.com>",
    });
  });

  it("resolves RFC headers from DB parent message ID instead of leaking internal ID", async () => {
    mockGetMessageById.mockResolvedValue({
      id: "imap-acc1-INBOX-42",
      message_id_header: "personA-msg@outlook.com",
      references_header: "<root@outlook.com>",
    });

    const res = await resolveReplyHeaders("acc1", "imap-acc1-INBOX-42");
    expect(mockGetMessageById).toHaveBeenCalledWith("acc1", "imap-acc1-INBOX-42");
    expect(res).toEqual({
      inReplyTo: "<personA-msg@outlook.com>",
      references: "<root@outlook.com> <personA-msg@outlook.com>",
    });
  });

  it("returns empty headers when parent message has no RFC Message-ID", async () => {
    mockGetMessageById.mockResolvedValue(null);
    const res = await resolveReplyHeaders("acc1", "imap-acc1-INBOX-42");
    expect(res).toEqual({});
  });
});
