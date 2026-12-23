import { describe, it, expect, vi, beforeEach } from "vitest";
import { deleteDraftsForThread, deleteDraftsForImapThread } from "./draftDeletion";

const mockDeleteThread = vi.fn().mockResolvedValue(undefined);
const mockRecomputeThreadStats = vi.fn().mockResolvedValue(null);
const mockDbExecute = vi.fn().mockResolvedValue(undefined);
const mockDbSelect = vi.fn().mockResolvedValue([]);
const mockPermanentDeleteThread = vi.fn().mockResolvedValue({ success: true });
const mockFindSpecialFolder = vi.fn().mockResolvedValue("Drafts");
const mockProviderDeleteDraft = vi.fn().mockResolvedValue(undefined);
let mockDbEnabled = false;

vi.mock("../db/threads", () => ({
  deleteThread: (...args: unknown[]) => mockDeleteThread(...args),
  recomputeThreadStats: (...args: unknown[]) => mockRecomputeThreadStats(...args),
}));

vi.mock("../db/connection", () => ({
  getDb: vi.fn(async () =>
    mockDbEnabled ? { execute: mockDbExecute, select: mockDbSelect } : null,
  ),
}));

vi.mock("../imap/messageHelper", () => ({
  findSpecialFolder: (...args: unknown[]) => mockFindSpecialFolder(...args),
}));

vi.mock("../emailActions", () => ({
  permanentDeleteThread: (...args: unknown[]) => mockPermanentDeleteThread(...args),
}));

vi.mock("../email/providerFactory", () => ({
  getEmailProvider: vi.fn(async () => ({
    deleteDraft: (...args: unknown[]) => mockProviderDeleteDraft(...args),
  })),
}));

vi.mock("@/stores/uiStore", () => ({
  useUIStore: {
    getState: () => ({ isOnline: true }),
  },
}));

function createMockClient(drafts: { id: string; message: { id: string; threadId: string } }[]) {
  return {
    listDrafts: vi.fn().mockResolvedValue(drafts),
    deleteDraft: vi.fn().mockResolvedValue(undefined),
  } as unknown as Parameters<typeof deleteDraftsForThread>[0];
}

describe("deleteDraftsForThread", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDbEnabled = false;
  });

  it("should delete all drafts belonging to the thread", async () => {
    const client = createMockClient([
      { id: "draft-1", message: { id: "msg-1", threadId: "thread-A" } },
      { id: "draft-2", message: { id: "msg-2", threadId: "thread-A" } },
      { id: "draft-3", message: { id: "msg-3", threadId: "thread-B" } },
    ]);

    await deleteDraftsForThread(client, "account-1", "thread-A");

    expect(client.listDrafts).toHaveBeenCalledOnce();
    expect(client.deleteDraft).toHaveBeenCalledTimes(2);
    expect(client.deleteDraft).toHaveBeenCalledWith("draft-1");
    expect(client.deleteDraft).toHaveBeenCalledWith("draft-2");
  });

  it("should not delete drafts from other threads", async () => {
    const client = createMockClient([
      { id: "draft-1", message: { id: "msg-1", threadId: "thread-B" } },
      { id: "draft-2", message: { id: "msg-2", threadId: "thread-C" } },
    ]);

    await deleteDraftsForThread(client, "account-1", "thread-A");

    expect(client.deleteDraft).not.toHaveBeenCalled();
  });

  it("should delete the thread from local DB after deleting drafts", async () => {
    const client = createMockClient([
      { id: "draft-1", message: { id: "msg-1", threadId: "thread-A" } },
    ]);

    await deleteDraftsForThread(client, "account-1", "thread-A");

    expect(mockDeleteThread).toHaveBeenCalledWith("account-1", "thread-A");
  });

  it("should delete from local DB even when there are no matching drafts", async () => {
    const client = createMockClient([]);

    await deleteDraftsForThread(client, "account-1", "thread-A");

    expect(client.deleteDraft).not.toHaveBeenCalled();
    expect(mockDeleteThread).toHaveBeenCalledWith("account-1", "thread-A");
  });

  it("should handle single draft in thread", async () => {
    const client = createMockClient([
      { id: "draft-X", message: { id: "msg-X", threadId: "thread-A" } },
    ]);

    await deleteDraftsForThread(client, "acc-2", "thread-A");

    expect(client.deleteDraft).toHaveBeenCalledOnce();
    expect(client.deleteDraft).toHaveBeenCalledWith("draft-X");
    expect(mockDeleteThread).toHaveBeenCalledWith("acc-2", "thread-A");
  });

  it("preserves non-draft messages in a grouped thread when deleting only the draft copy", async () => {
    mockDbEnabled = true;
    mockDbSelect.mockResolvedValueOnce([{ count: 2 }]);
    const client = createMockClient([
      { id: "draft-1", message: { id: "msg-draft", threadId: "thread-grouped" } },
    ]);

    await deleteDraftsForThread(client, "acc-1", "thread-grouped");

    expect(client.deleteDraft).toHaveBeenCalledWith("draft-1");
    expect(mockDbExecute).toHaveBeenCalledWith(
      "DELETE FROM messages WHERE account_id = $1 AND id IN ($2)",
      ["acc-1", "msg-draft"],
    );
    expect(mockDbExecute).toHaveBeenCalledWith(
      "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'DRAFT'",
      ["acc-1", "thread-grouped"],
    );
    expect(mockRecomputeThreadStats).toHaveBeenCalledWith("acc-1", "thread-grouped");
    expect(mockDeleteThread).not.toHaveBeenCalled();
  });
});

describe("deleteDraftsForImapThread", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDbEnabled = true;
    mockFindSpecialFolder.mockResolvedValue("Drafts");
  });

  it("deletes only draft messages when an IMAP grouped thread also has non-draft emails", async () => {
    mockDbSelect.mockResolvedValueOnce([
      { id: "imap-acc-1-INBOX-10", imap_folder: "INBOX", imap_uid: 10 },
      { id: "imap-acc-1-Sent-11", imap_folder: "Sent", imap_uid: 11 },
      { id: "imap-acc-1-Drafts-99", imap_folder: "Drafts", imap_uid: 99 },
    ]);

    await deleteDraftsForImapThread("acc-1", "thread-grouped");

    expect(mockProviderDeleteDraft).toHaveBeenCalledTimes(1);
    expect(mockProviderDeleteDraft).toHaveBeenCalledWith("imap-acc-1-Drafts-99");
    expect(mockDbExecute).toHaveBeenCalledWith(
      "DELETE FROM messages WHERE account_id = $1 AND id IN ($2)",
      ["acc-1", "imap-acc-1-Drafts-99"],
    );
    expect(mockDbExecute).toHaveBeenCalledWith(
      expect.stringContaining("DELETE FROM thread_labels"),
      ["acc-1", "thread-grouped"],
    );
    expect(mockRecomputeThreadStats).toHaveBeenCalledWith("acc-1", "thread-grouped");
    expect(mockPermanentDeleteThread).not.toHaveBeenCalled();
    expect(mockDeleteThread).not.toHaveBeenCalled();
  });

  it("deletes the full IMAP thread when it contains only draft messages", async () => {
    mockDbSelect.mockResolvedValueOnce([
      { id: "imap-acc-1-Drafts-99", imap_folder: "Drafts", imap_uid: 99 },
    ]);

    await deleteDraftsForImapThread("acc-1", "thread-draft-only");

    expect(mockPermanentDeleteThread).toHaveBeenCalledWith("acc-1", "thread-draft-only", []);
    expect(mockDeleteThread).toHaveBeenCalledWith("acc-1", "thread-draft-only");
  });
});
