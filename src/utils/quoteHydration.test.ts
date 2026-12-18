import { describe, it, expect, vi, beforeEach } from "vitest";
import type { DbAttachment } from "@/services/db/attachments";

const mockGetAttachmentsForMessage = vi.fn();
const mockFetchAttachmentBytes = vi.fn();

vi.mock("@/services/db/attachments", () => ({
  getAttachmentsForMessage: (...args: unknown[]) => mockGetAttachmentsForMessage(...args),
}));

vi.mock("@/utils/attachmentDownload", () => ({
  fetchAttachmentBytes: (...args: unknown[]) => mockFetchAttachmentBytes(...args),
}));

import { resolveCidImagesInHtml, loadForwardAttachments } from "./quoteHydration";

function makeAtt(overrides: Partial<DbAttachment> = {}): DbAttachment {
  return {
    id: "att-1",
    message_id: "msg-1",
    account_id: "acct-1",
    filename: "image.png",
    mime_type: "image/png",
    size: 4,
    gmail_attachment_id: "part-1",
    content_id: null,
    is_inline: 0,
    local_path: null,
    ...overrides,
  };
}

describe("quoteHydration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("skips attachment queries when HTML has no cid: references", async () => {
    const html = '<p><img src="https://example.com/a.png"></p>';
    expect(await resolveCidImagesInHtml("acct-1", "msg-1", html)).toBe(html);
    expect(mockGetAttachmentsForMessage).not.toHaveBeenCalled();
  });

  it("resolves cid: inline images (matching with or without angle brackets and case-insensitively) to data URIs", async () => {
    mockGetAttachmentsForMessage.mockResolvedValue([
      makeAtt({
        id: "att-cid",
        gmail_attachment_id: "part-cid",
        content_id: "<Logo@Example.COM>",
        mime_type: "image/png",
        is_inline: 1,
      }),
    ]);
    mockFetchAttachmentBytes.mockResolvedValue(new Uint8Array([1, 2, 3, 4]));

    const html = '<p>Hi</p><blockquote><img src="cid:logo@example.com" alt="logo"></blockquote>';
    const resolved = await resolveCidImagesInHtml("acct-1", "msg-1", html);

    expect(mockFetchAttachmentBytes).toHaveBeenCalledWith("acct-1", "msg-1", "part-cid");
    expect(resolved).toBe(
      '<p>Hi</p><blockquote><img src="data:image/png;base64,AQIDBA==" alt="logo"></blockquote>',
    );
  });

  it("loads non-inline image/file attachments when forwarding while excluding CID-embedded images", async () => {
    mockGetAttachmentsForMessage.mockResolvedValue([
      makeAtt({
        id: "att-cid",
        gmail_attachment_id: "part-cid",
        filename: "inline.png",
        content_id: "inline-1@mail",
        is_inline: 1,
      }),
      makeAtt({
        id: "att-img",
        gmail_attachment_id: "part-img",
        filename: "photo.jpg",
        mime_type: "image/jpeg",
        size: 3,
        is_inline: 0,
      }),
      // Duplicate of photo.jpg (should be deduped)
      makeAtt({
        id: "att-img-dup",
        gmail_attachment_id: "part-img-dup",
        filename: "photo.jpg",
        mime_type: "image/jpeg",
        size: 3,
        is_inline: 0,
      }),
      // Nameless inline part without filename (should be skipped)
      makeAtt({
        id: "att-inline-noname",
        gmail_attachment_id: "part-inline-noname",
        filename: null,
        is_inline: 1,
      }),
    ]);
    mockFetchAttachmentBytes.mockResolvedValue(new Uint8Array([7, 8, 9]));

    const result = await loadForwardAttachments(
      "acct-1",
      "msg-1",
      '<p>See <img src="cid:inline-1@mail"></p>',
    );

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      filename: "photo.jpg",
      mimeType: "image/jpeg",
      size: 3,
      content: "BwgJ",
    });
    expect(mockFetchAttachmentBytes).toHaveBeenCalledTimes(1);
    expect(mockFetchAttachmentBytes).toHaveBeenCalledWith("acct-1", "msg-1", "part-img");
  });
});
