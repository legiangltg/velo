import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const mockPermanentDeleteThread = vi.fn(() => Promise.resolve({ success: true }));
const mockTrashThread = vi.fn(() => Promise.resolve({ success: true }));
const mockUntrashThread = vi.fn(() => Promise.resolve({ success: true }));
const mockDeleteThreadFromDb = vi.fn(() => Promise.resolve());
const mockCloseMenu = vi.fn();
const mockConfirmPermanentThreadDelete = vi.fn(() => Promise.resolve(true));
let mockActiveLabel = "inbox";

vi.mock("@/hooks/useClickOutside", () => ({
  useClickOutside: vi.fn(),
}));

vi.mock("@/stores/contextMenuStore", () => ({
  useContextMenuStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      menuType: "thread",
      position: { x: 100, y: 100 },
      data: { threadId: "t-1" },
      closeMenu: mockCloseMenu,
    }),
}));

vi.mock("@/stores/threadStore", () => ({
  useThreadStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) =>
      selector({
        threads: [
          {
            id: "t-1",
            accountId: "acct-1",
            subject: "Hello",
            snippet: "Body",
            lastMessageAt: 1000,
            messageCount: 1,
            isRead: true,
            isStarred: false,
            isPinned: false,
            isMuted: false,
            hasAttachments: false,
            labelIds: ["INBOX"],
            fromName: "Alice",
            fromAddress: "alice@example.com",
            category: null,
          },
        ],
        selectedThreadIds: new Set<string>(),
      }),
    {
      getState: () => ({
        threads: [],
        removeThread: vi.fn(),
        updateThread: vi.fn(),
      }),
    },
  ),
}));

vi.mock("@/stores/accountStore", () => ({
  useAccountStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) =>
      selector({ activeAccountId: "acct-1" }),
    {
      getState: () => ({
        accounts: [{ id: "acct-1", email: "me@example.com", provider: "imap" }],
      }),
    },
  ),
}));

vi.mock("@/router/navigate", () => ({
  getActiveLabel: () => mockActiveLabel,
  navigateToThread: vi.fn(),
}));

vi.mock("@/stores/confirmDialogStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/stores/confirmDialogStore")>();
  return {
    ...actual,
    confirmPermanentThreadDelete: (...args: unknown[]) => mockConfirmPermanentThreadDelete(...args),
    resolveThreadsWithLiveCounts: vi.fn(async (_acc: string, _ids: string[], fallback: unknown[]) => fallback),
  };
});

vi.mock("@/stores/composerStore", () => ({
  useComposerStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ openComposer: vi.fn() }),
}));

vi.mock("@/stores/labelStore", () => ({
  useLabelStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ labels: [] }),
}));

vi.mock("@/services/emailActions", () => ({
  archiveThread: vi.fn(),
  trashThread: (...args: unknown[]) => mockTrashThread(...args),
  untrashThread: (...args: unknown[]) => mockUntrashThread(...args),
  permanentDeleteThread: (...args: unknown[]) => mockPermanentDeleteThread(...args),
  markThreadRead: vi.fn(),
  starThread: vi.fn(),
  spamThread: vi.fn(),
  addThreadLabel: vi.fn(),
  removeThreadLabel: vi.fn(),
  mergeThreads: vi.fn(() => Promise.resolve({ success: true, mergedThreadId: "t-1" })),
}));

vi.mock("@/services/db/threads", () => ({
  deleteThread: (...args: unknown[]) => mockDeleteThreadFromDb(...args),
  pinThread: vi.fn(),
  unpinThread: vi.fn(),
  muteThread: vi.fn(),
  unmuteThread: vi.fn(),
}));

vi.mock("@/services/gmail/draftDeletion", () => ({
  deleteDraftsForThread: vi.fn(),
  deleteDraftsForImapThread: vi.fn(),
}));

vi.mock("@/services/gmail/tokenManager", () => ({
  getGmailClient: vi.fn(),
}));

vi.mock("@/services/db/messages", () => ({
  getMessagesForThread: vi.fn(),
}));

vi.mock("@/services/snooze/snoozeManager", () => ({
  snoozeThread: vi.fn(),
}));

vi.mock("@/services/db/quickSteps", () => ({
  getEnabledQuickStepsForAccount: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/services/quickSteps/executor", () => ({
  executeQuickStep: vi.fn(),
}));

vi.mock("@/services/gmail/syncManager", () => ({
  triggerSync: vi.fn(),
}));

vi.mock("@/stores/uiStore", () => ({
  useUIStore: {
    getState: () => ({ setSyncingFolder: vi.fn() }),
  },
}));

vi.mock("@/services/db/threadCategories", () => ({
  setThreadCategory: vi.fn(),
  ALL_CATEGORIES: ["Primary"],
}));

vi.mock("@/components/composer/editorConfig", () => ({
  buildForwardQuoteHtml: vi.fn(() => ""),
  buildReplyQuoteHtml: vi.fn(() => ""),
}));

import { ContextMenuPortal } from "./ContextMenuPortal";

describe("ContextMenuPortal permanent delete action", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockActiveLabel = "inbox";
  });

  it("shows both Delete and Delete Permanently outside Trash and deletes permanently on click", async () => {
    render(<ContextMenuPortal />);

    expect(screen.getByText("Delete")).toBeInTheDocument();
    const permDeleteItem = screen.getByText("Delete Permanently");
    expect(permDeleteItem).toBeInTheDocument();

    fireEvent.click(permDeleteItem);

    await vi.waitFor(() => {
      expect(mockPermanentDeleteThread).toHaveBeenCalledWith("acct-1", "t-1", []);
      expect(mockDeleteThreadFromDb).toHaveBeenCalledWith("acct-1", "t-1");
    });
    expect(mockTrashThread).not.toHaveBeenCalled();
  });

  it("renders Delete Permanently once in Trash view", () => {
    mockActiveLabel = "trash";
    render(<ContextMenuPortal />);

    expect(screen.queryByText("Delete")).not.toBeInTheDocument();
    expect(screen.getAllByText("Delete Permanently")).toHaveLength(1);
  });

  it("shows Restore to Inbox in Trash view and calls untrashThread on click", async () => {
    mockActiveLabel = "trash";
    render(<ContextMenuPortal />);

    const restoreItem = screen.getByText("Restore to Inbox");
    expect(restoreItem).toBeInTheDocument();

    fireEvent.click(restoreItem);

    await vi.waitFor(() => {
      expect(mockUntrashThread).toHaveBeenCalledWith("acct-1", "t-1", []);
    });
  });

  it("requires confirmation before deleting grouped/ungrouped drafts in Drafts view", async () => {
    mockActiveLabel = "drafts";
    mockConfirmPermanentThreadDelete.mockResolvedValueOnce(false);
    render(<ContextMenuPortal />);

    fireEvent.click(screen.getByText("Delete"));

    await vi.waitFor(() => {
      expect(mockConfirmPermanentThreadDelete).toHaveBeenCalledTimes(1);
    });
    expect(mockPermanentDeleteThread).not.toHaveBeenCalled();
  });
});
