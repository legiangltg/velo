import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act, fireEvent } from "@testing-library/react";
import { EmailList } from "./EmailList";
import { GroupedDeleteConfirmHost } from "../ui/GroupedDeleteConfirmHost";
import { useThreadStore } from "@/stores/threadStore";
import { useAccountStore } from "@/stores/accountStore";
import { useUIStore } from "@/stores/uiStore";

const mockGetThreadsForAccount = vi.fn();
const mockGetThreadsByIds = vi.fn();
const mockSearchMessages = vi.fn();
const mockGetThreadLabelIds = vi.fn().mockResolvedValue(["SENT"]);
const mockPermanentDeleteThread = vi.fn().mockResolvedValue({ success: true });
const mockTrashThread = vi.fn().mockResolvedValue({ success: true });
const mockMergeThreads = vi.fn().mockResolvedValue({ success: true, mergedThreadId: "t-1" });
const mockDeleteThread = vi.fn().mockResolvedValue(undefined);
const mockScanDuplicateEmails = vi.fn();
const mockRemoveDuplicateEmails = vi.fn();

vi.mock("@/services/db/deduplicateEmails", () => ({
  scanDuplicateEmails: (...args: unknown[]) => mockScanDuplicateEmails(...args),
  removeDuplicateEmails: (...args: unknown[]) => mockRemoveDuplicateEmails(...args),
}));

vi.mock("@/services/db/threads", () => ({
  getThreadsForAccount: (...args: unknown[]) => mockGetThreadsForAccount(...args),
  getThreadsForCategory: vi.fn().mockResolvedValue([]),
  getThreadsByIds: (...args: unknown[]) => mockGetThreadsByIds(...args),
  getAvailableThreadYears: vi.fn().mockResolvedValue([2026]),
  getThreadLabelIds: (...args: unknown[]) => mockGetThreadLabelIds(...args),
  deleteThread: (...args: unknown[]) => mockDeleteThread(...args),
}));

vi.mock("@/services/emailActions", () => ({
  archiveThread: vi.fn().mockResolvedValue({ success: true }),
  trashThread: (...args: unknown[]) => mockTrashThread(...args),
  untrashThread: vi.fn().mockResolvedValue({ success: true }),
  permanentDeleteThread: (...args: unknown[]) => mockPermanentDeleteThread(...args),
  spamThread: vi.fn().mockResolvedValue({ success: true }),
  mergeThreads: (...args: unknown[]) => mockMergeThreads(...args),
}));

vi.mock("@/services/db/search", () => ({
  SEARCH_RESULT_LIMIT: 500,
  SIDEBAR_LABEL_MAP: {
    inbox: "INBOX",
    starred: "STARRED",
    sent: "SENT",
    drafts: "DRAFT",
    trash: "TRASH",
    spam: "SPAM",
    snoozed: "SNOOZED",
    all: "",
  },
  resolveSidebarLabelId: (activeLabel: string) => {
    if (activeLabel.startsWith("smart-folder:")) return "";
    const map: Record<string, string> = {
      inbox: "INBOX",
      starred: "STARRED",
      sent: "SENT",
      drafts: "DRAFT",
      trash: "TRASH",
      spam: "SPAM",
      snoozed: "SNOOZED",
      all: "",
    };
    return map[activeLabel] ?? activeLabel;
  },
  searchMessages: (...args: unknown[]) => mockSearchMessages(...args),
}));

vi.mock("@/services/db/threadCategories", () => ({
  getCategoriesForThreads: vi.fn().mockResolvedValue(new Map()),
  getCategoryUnreadCounts: vi.fn().mockResolvedValue(new Map()),
}));

vi.mock("@/services/db/followUpReminders", () => ({
  getActiveFollowUpThreadIds: vi.fn().mockResolvedValue(new Set()),
}));

vi.mock("@/services/db/bundleRules", () => ({
  getBundleRules: vi.fn().mockResolvedValue([]),
  getHeldThreadIds: vi.fn().mockResolvedValue(new Set()),
  getBundleSummaries: vi.fn().mockResolvedValue(new Map()),
}));

let mockActiveLabel = "sent";

vi.mock("@/hooks/useRouteNavigation", () => ({
  useActiveLabel: () => mockActiveLabel,
  useSelectedThreadId: () => null,
  useActiveCategory: () => "All",
}));

vi.mock("../search/SearchBar", () => ({
  SearchBar: () => <div data-testid="search-bar" />,
}));

vi.mock("../sync/AccountSyncStatusModal", () => ({
  AccountSyncStatusModal: () => null,
}));

vi.mock("../email/ThreadCard", () => ({
  ThreadCard: ({ thread }: { thread: { id: string; subject: string | null } }) => (
    <div data-testid={`thread-${thread.id}`}>{thread.subject}</div>
  ),
}));

function makeDbThread(id: string, subject: string, lastMessageAt: number) {
  return {
    id,
    account_id: "acc-1",
    subject,
    snippet: subject,
    last_message_at: lastMessageAt,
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
    account_email: "giang@example.com",
  };
}

describe("EmailList search beyond initial 50-thread page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockActiveLabel = "sent";
    useAccountStore.setState({
      accounts: [
        {
          id: "acc-1",
          email: "giang@example.com",
          displayName: "Giang",
          avatarUrl: null,
          provider: "gmail",
          isActive: true,
        },
      ],
      activeAccountId: "acc-1",
    });
    useUIStore.setState({
      readFilter: "all",
      yearFilter: null,
      monthFilter: null,
      readingPanePosition: "right",
      inboxViewMode: "unified",
      syncStatuses: {},
    });
    useThreadStore.setState({
      threads: [],
      threadMap: new Map(),
      selectedThreadId: null,
      selectedThreadIds: new Set(),
      searchQuery: "",
      searchThreadIds: null,
      searchMessageIds: null,
    });
  });

  it("loads all matching threads from SQLite when searching even if older hits were outside the 50-thread page", async () => {
    const initialPage = [makeDbThread("t-recent", "Recent hit", 2000)];
    const olderMatches = [
      makeDbThread("t-recent", "Recent hit", 2000),
      makeDbThread("t-old-1", "Old hit 1", 1000),
      makeDbThread("t-old-2", "Old hit 2", 500),
    ];

    mockGetThreadsForAccount.mockResolvedValue(initialPage);
    mockGetThreadsByIds.mockResolvedValue(olderMatches);

    render(<EmailList />);

    await waitFor(() => {
      expect(screen.getByTestId("thread-t-recent")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("thread-t-old-1")).not.toBeInTheDocument();

    act(() => {
      useThreadStore
        .getState()
        .setSearch(
          "to:hienhv",
          new Set(["t-recent", "t-old-1", "t-old-2"]),
          new Map([
            ["t-recent", "m-1"],
            ["t-old-1", "m-2"],
            ["t-old-2", "m-3"],
          ]),
        );
    });

    await waitFor(() => {
      expect(mockGetThreadsByIds).toHaveBeenCalledWith(
        "acc-1",
        ["t-recent", "t-old-1", "t-old-2"],
        { labelId: "SENT", readFilter: "all" },
      );
      expect(screen.getByTestId("thread-t-old-1")).toBeInTheDocument();
      expect(screen.getByTestId("thread-t-old-2")).toBeInTheDocument();
    });

    // Clearing search restores the folder pagination view
    act(() => {
      useThreadStore.getState().clearSearch();
    });

    await waitFor(() => {
      expect(screen.queryByTestId("thread-t-old-1")).not.toBeInTheDocument();
      expect(screen.getByTestId("thread-t-recent")).toBeInTheDocument();
    });
  });

  it("shows permanent delete button in multi-select bar outside Trash and deletes permanently after confirmation", async () => {
    mockGetThreadsForAccount.mockResolvedValue([
      makeDbThread("t-1", "Mail 1", 2000),
      makeDbThread("t-2", "Mail 2", 1000),
    ]);

    render(
      <>
        <EmailList />
        <GroupedDeleteConfirmHost />
      </>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("thread-t-1")).toBeInTheDocument();
    });

    act(() => {
      useThreadStore.setState({ selectedThreadIds: new Set(["t-1", "t-2"]) });
    });

    expect(screen.getByRole("button", { name: "Delete selected" })).toBeInTheDocument();
    const permBtn = screen.getByRole("button", { name: "Delete selected permanently" });
    expect(permBtn).toBeInTheDocument();

    fireEvent.click(permBtn);
    expect(await screen.findByText("Delete permanently?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete Permanently" }));

    await waitFor(() => {
      expect(mockPermanentDeleteThread).toHaveBeenCalledWith("acc-1", "t-1", []);
      expect(mockPermanentDeleteThread).toHaveBeenCalledWith("acc-1", "t-2", []);
      expect(mockDeleteThread).toHaveBeenCalledWith("acc-1", "t-1");
      expect(mockDeleteThread).toHaveBeenCalledWith("acc-1", "t-2");
    });
    expect(mockTrashThread).not.toHaveBeenCalled();
  });

  it("shows Group button in multi-select bar when 2+ threads are selected and calls mergeThreads", async () => {
    mockGetThreadsForAccount.mockResolvedValue([
      makeDbThread("t-1", "Mail 1", 2000),
      makeDbThread("t-2", "Mail 2", 1000),
    ]);

    render(<EmailList />);

    await waitFor(() => {
      expect(screen.getByTestId("thread-t-1")).toBeInTheDocument();
    });

    act(() => {
      useThreadStore.setState({ selectedThreadIds: new Set(["t-1", "t-2"]) });
    });

    const mergeBtn = screen.getByRole("button", { name: "Group" });
    expect(mergeBtn).toBeInTheDocument();
    fireEvent.click(mergeBtn);

    await waitFor(() => {
      expect(mockMergeThreads).toHaveBeenCalledWith("acc-1", ["t-1", "t-2"]);
    });
  });

  it("scans and removes duplicate emails from the EmailList toolbar button", async () => {
    mockGetThreadsForAccount.mockResolvedValue([makeDbThread("t-1", "Mail 1", 2000)]);
    mockScanDuplicateEmails.mockResolvedValue({
      totalMessages: 4,
      duplicateGroups: 1,
      duplicateCount: 2,
      affectedThreads: 1,
      groups: [],
    });
    mockRemoveDuplicateEmails.mockResolvedValue({
      removedMessages: 2,
      removedThreads: 1,
      updatedThreads: 1,
    });

    render(<EmailList />);

    await waitFor(() => {
      expect(screen.getByTestId("thread-t-1")).toBeInTheDocument();
    });

    const dedupeBtn = screen.getByRole("button", {
      name: "Scan and remove duplicate emails in this account",
    });
    fireEvent.click(dedupeBtn);

    expect(await screen.findByText("Remove Duplicate Emails")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove 2 duplicates" }));

    await waitFor(() => {
      expect(mockRemoveDuplicateEmails).toHaveBeenCalledWith("acc-1");
      expect(screen.getByText("Removed 2 duplicate emails.")).toBeInTheDocument();
    });
  });

  it("renders cross-folder merge bar when mergeSession is active and submits preferred target ID", async () => {
    mockGetThreadsForAccount.mockResolvedValue([makeDbThread("t-sent", "Sent reply", 3000)]);

    act(() => {
      useThreadStore.setState({
        mergeSession: {
          accountId: "acc-1",
          target: {
            id: "t-inbox-target",
            subject: "Customer inquiry",
            fromName: "Alice",
            fromAddress: "alice@example.com",
            messageCount: 1,
          },
          sources: [
            {
              id: "t-sent",
              subject: "Sent reply",
              fromName: "Me",
              fromAddress: "me@example.com",
              messageCount: 1,
            },
          ],
        },
      });
    });

    render(<EmailList />);

    expect(await screen.findByTestId("cross-folder-merge-bar")).toBeInTheDocument();
    expect(screen.getByText("Customer inquiry")).toBeInTheDocument();

    const commitBtn = screen.getByRole("button", { name: "Group 1 into target" });
    fireEvent.click(commitBtn);

    await waitFor(() => {
      expect(mockMergeThreads).toHaveBeenCalledWith(
        "acc-1",
        ["t-inbox-target", "t-sent"],
        "t-inbox-target",
      );
      expect(useThreadStore.getState().mergeSession).toBeNull();
    });
  });

  it("prompts confirmation before permanently deleting selected drafts in Drafts view", async () => {
    mockActiveLabel = "drafts";
    mockGetThreadsForAccount.mockResolvedValue([
      makeDbThread("t-d1", "Draft 1", 2000),
      makeDbThread("t-d2", "Draft 2", 1000),
    ]);

    render(
      <>
        <EmailList />
        <GroupedDeleteConfirmHost />
      </>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("thread-t-d1")).toBeInTheDocument();
    });

    act(() => {
      useThreadStore.setState({ selectedThreadIds: new Set(["t-d1", "t-d2"]) });
    });

    const deleteBtn = screen.getByRole("button", { name: "Delete selected permanently" });
    fireEvent.click(deleteBtn);

    expect(await screen.findByText("Delete permanently?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mockPermanentDeleteThread).not.toHaveBeenCalled();
  });

  it("opens Filter popover and displays active filter chips with quick reset", async () => {
    mockGetThreadsForAccount.mockResolvedValue([makeDbThread("t-1", "Mail 1", 2000)]);

    render(<EmailList />);
    await waitFor(() => {
      expect(screen.getByTestId("thread-t-1")).toBeInTheDocument();
    });

    const filterBtn = screen.getByRole("button", { name: "Filter" });
    fireEvent.click(filterBtn);

    const readSelect = screen.getByLabelText("Read filter");
    fireEvent.change(readSelect, { target: { value: "unread" } });

    expect(await screen.findByRole("button", { name: "Unread" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Reset filters" }).length).toBeGreaterThanOrEqual(1);
  });

  it("uses label_ids_raw from DB rows without issuing N+1 getThreadLabelIds IPC calls", async () => {
    mockGetThreadsForAccount.mockResolvedValue([
      { ...makeDbThread("t-batch-1", "Batched Mail", 2000), label_ids_raw: "INBOX\x1fUNREAD\x1fINBOX" },
      { ...makeDbThread("t-batch-2", "No Labels Mail", 1000), label_ids_raw: null },
    ]);

    render(<EmailList />);

    expect(await screen.findByTestId("thread-t-batch-1")).toBeInTheDocument();
    expect(screen.getByTestId("thread-t-batch-2")).toBeInTheDocument();
    expect(mockGetThreadLabelIds).not.toHaveBeenCalled();

    const stored = useThreadStore.getState().threads;
    expect(stored.find((t) => t.id === "t-batch-1")?.labelIds).toEqual(["INBOX", "UNREAD"]);
    expect(stored.find((t) => t.id === "t-batch-2")?.labelIds).toEqual([]);
  });

  it("drops stale previous-account responses on rapid switch and renders cached threads immediately on switch back", async () => {
    let resolveAcc1!: (rows: ReturnType<typeof makeDbThread>[]) => void;
    let resolveAcc2!: (rows: ReturnType<typeof makeDbThread>[]) => void;

    mockGetThreadsForAccount.mockImplementation((accountId: string) => {
      if (accountId === "acc-1") {
        return new Promise((res) => {
          resolveAcc1 = res;
        });
      }
      return new Promise((res) => {
        resolveAcc2 = res;
      });
    });

    useAccountStore.setState({
      accounts: [
        { id: "acc-1", email: "a1@example.com", displayName: "A1", avatarUrl: null, provider: "gmail", isActive: true },
        { id: "acc-2", email: "a2@example.com", displayName: "A2", avatarUrl: null, provider: "gmail", isActive: false },
      ],
      activeAccountId: "acc-1",
    });

    render(<EmailList />);

    // Rapidly switch to acc-2 before acc-1 resolves
    act(() => {
      useAccountStore.getState().setActiveAccount("acc-2");
    });

    await waitFor(() => {
      expect(mockGetThreadsForAccount).toHaveBeenCalledWith("acc-2", "SENT", 50, 0, undefined, "all");
    });

    // Resolve acc-2 first, then resolve stale acc-1 out of order
    await act(async () => {
      resolveAcc2([{ ...makeDbThread("t-acc2", "Acc 2 Mail", 3000), account_id: "acc-2", label_ids_raw: "SENT" }]);
    });
    expect(await screen.findByTestId("thread-t-acc2")).toBeInTheDocument();

    await act(async () => {
      resolveAcc1([{ ...makeDbThread("t-acc1-stale", "Acc 1 Stale", 1000), account_id: "acc-1", label_ids_raw: "SENT" }]);
    });
    // Stale acc-1 response must NOT overwrite acc-2
    expect(screen.getByTestId("thread-t-acc2")).toBeInTheDocument();
    expect(screen.queryByTestId("thread-t-acc1-stale")).not.toBeInTheDocument();

    // Now switch back to acc-1 (resolve cleanly), then switch acc-2 (cached!) -> instant render
    mockGetThreadsForAccount.mockImplementation((accountId: string) => {
      if (accountId === "acc-1") {
        return Promise.resolve([{ ...makeDbThread("t-acc1-fresh", "Acc 1 Fresh", 4000), account_id: "acc-1", label_ids_raw: "SENT" }]);
      }
      // Keep acc-2 background refresh pending to prove cached thread displays immediately
      return new Promise(() => {});
    });

    act(() => {
      useAccountStore.getState().setActiveAccount("acc-1");
    });
    expect(await screen.findByTestId("thread-t-acc1-fresh")).toBeInTheDocument();

    act(() => {
      useAccountStore.getState().setActiveAccount("acc-2");
    });
    // Cached acc-2 thread renders immediately even while background refresh is pending
    expect(await screen.findByTestId("thread-t-acc2")).toBeInTheDocument();
  });
});
