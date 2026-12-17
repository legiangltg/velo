import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSelect = vi.fn();
const mockLoadCachedAttachment = vi.fn();
const mockCacheAttachment = vi.fn();
const mockFetchAttachment = vi.fn();

vi.mock("@/services/db/connection", () => ({
  getDb: vi.fn(() => Promise.resolve({ select: mockSelect })),
}));

vi.mock("@/services/attachments/cacheManager", () => ({
  loadCachedAttachment: (...args: unknown[]) => mockLoadCachedAttachment(...args),
  cacheAttachment: (...args: unknown[]) => mockCacheAttachment(...args),
}));

vi.mock("@/services/email/providerFactory", () => ({
  getEmailProvider: vi.fn(() =>
    Promise.resolve({ fetchAttachment: mockFetchAttachment }),
  ),
}));

const mockStoreState = { isOnline: true };
vi.mock("@/stores/uiStore", () => ({
  useUIStore: {
    getState: () => mockStoreState,
  },
}));

import { fetchAttachmentBytes } from "./attachmentDownload";

describe("fetchAttachmentBytes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStoreState.isOnline = true;
    mockCacheAttachment.mockResolvedValue("attachment_cache/abc");
  });

  it("returns cached attachment bytes offline without hitting the provider", async () => {
    mockStoreState.isOnline = false;
    const cachedBytes = new Uint8Array([1, 2, 3, 4]);
    mockSelect.mockResolvedValueOnce([{ id: "att-1", local_path: "attachment_cache/abc" }]);
    mockLoadCachedAttachment.mockResolvedValueOnce(cachedBytes);

    const res = await fetchAttachmentBytes("acc-1", "msg-1", "part-1");
    expect(res).toEqual(cachedBytes);
    expect(mockFetchAttachment).not.toHaveBeenCalled();
  });

  it("throws when offline and attachment is not cached locally", async () => {
    mockStoreState.isOnline = false;
    mockSelect.mockResolvedValueOnce([{ id: "att-1", local_path: null }]);

    await expect(fetchAttachmentBytes("acc-1", "msg-1", "part-1")).rejects.toThrow(/Offline mode/i);
    expect(mockFetchAttachment).not.toHaveBeenCalled();
  });

  it("fetches online using URL-safe base64 and caches the result locally", async () => {
    mockSelect.mockResolvedValueOnce([{ id: "att-1", local_path: null }]);
    mockFetchAttachment.mockResolvedValueOnce({ data: btoa("hello-world"), size: 11 });

    const res = await fetchAttachmentBytes("acc-1", "msg-1", "part-1");
    expect(new TextDecoder().decode(res)).toBe("hello-world");
    expect(mockFetchAttachment).toHaveBeenCalledWith("msg-1", "part-1");
    expect(mockCacheAttachment).toHaveBeenCalledWith("att-1", expect.any(Uint8Array));
  });
});
