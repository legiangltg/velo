import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { SearchBar, getSearchPlaceholder } from "./SearchBar";
import { useUIStore } from "@/stores/uiStore";

let mockActiveLabel = "inbox";
const mockSetSearch = vi.fn();
const mockClearSearch = vi.fn();
const mockSearchMessages = vi.fn();
let mockStoreQuery = "";
let mockSearchThreadIds: Set<string> | null = null;
let mockSearchMessageIds: Map<string, string> | null = null;

vi.mock("@/services/db/search", () => ({
  SEARCH_RESULT_LIMIT: 500,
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

vi.mock("@/hooks/useRouteNavigation", () => ({
  useActiveLabel: () => mockActiveLabel,
}));

vi.mock("@/stores/accountStore", () => ({
  useAccountStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ activeAccountId: "acc-1" }),
}));

vi.mock("@/stores/threadStore", () => ({
  useThreadStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) =>
      selector({ searchQuery: mockStoreQuery }),
    {
      getState: () => ({
        searchQuery: mockStoreQuery,
        searchThreadIds: mockSearchThreadIds,
        searchMessageIds: mockSearchMessageIds,
        setSearch: (query: string, threadIds: Set<string> | null, messageIds: Map<string, string> | null = null) => {
          mockStoreQuery = query;
          mockSearchThreadIds = threadIds;
          mockSearchMessageIds = messageIds;
          mockSetSearch(query, threadIds, messageIds);
        },
        clearSearch: () => {
          mockStoreQuery = "";
          mockSearchThreadIds = null;
          mockSearchMessageIds = null;
          mockClearSearch();
        },
      }),
    },
  ),
}));

vi.mock("@/stores/smartFolderStore", () => ({
  useSmartFolderStore: {
    getState: () => ({ createFolder: vi.fn() }),
  },
}));

describe("getSearchPlaceholder", () => {
  it("shows from:, has:attachment, cc:, bcc: in inbox", () => {
    expect(getSearchPlaceholder("inbox")).toBe(
      "Search... (from: cc: subject: body: has:attachment)",
    );
  });

  it("shows to:, has:attachment, cc:, bcc: in sent", () => {
    expect(getSearchPlaceholder("sent")).toBe(
      "Search... (to: cc: bcc: subject: body: has:attachment)",
    );
  });

  it("shows all operators (from:, to:, has:attachment, cc:, bcc:) in other folders", () => {
    for (const label of ["drafts", "trash", "spam", "all", "folder-UPS"]) {
      expect(getSearchPlaceholder(label)).toBe(
        "Search... (from: to: cc: bcc: subject: body: has:attachment)",
      );
    }
  });
});

describe("SearchBar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockActiveLabel = "inbox";
    mockStoreQuery = "";
    mockSearchThreadIds = null;
    mockSearchMessageIds = null;
    useUIStore.setState({ yearFilter: null, monthFilter: null });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders folder-specific search placeholder", () => {
    mockActiveLabel = "inbox";
    const { rerender } = render(<SearchBar />);
    expect(
      screen.getByPlaceholderText("Search... (from: cc: subject: body: has:attachment)"),
    ).toBeInTheDocument();

    mockActiveLabel = "sent";
    rerender(<SearchBar />);
    expect(
      screen.getByPlaceholderText("Search... (to: cc: bcc: subject: body: has:attachment)"),
    ).toBeInTheDocument();

    mockActiveLabel = "folder-UPS";
    rerender(<SearchBar />);
    expect(
      screen.getByPlaceholderText(
        "Search... (from: to: cc: bcc: subject: body: has:attachment)",
      ),
    ).toBeInTheDocument();
  });

  it("does not drop typed characters when an earlier async search resolves", async () => {
    vi.useFakeTimers();

    let resolveFirst!: (hits: unknown[]) => void;
    const firstPromise = new Promise<unknown[]>((resolve) => {
      resolveFirst = resolve;
    });

    mockSearchMessages
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce([{ thread_id: "t-2", message_id: "m-2" }]);

    render(<SearchBar />);
    const input = screen.getByRole("textbox") as HTMLInputElement;

    // Type "abc" and trigger the 200ms debounce so searchMessages("abc") is in-flight
    fireEvent.change(input, { target: { value: "abc" } });
    await act(async () => {
      vi.advanceTimersByTime(200);
    });

    // User continues typing "abcd" before the first query finishes
    fireEvent.change(input, { target: { value: "abcd" } });
    expect(input.value).toBe("abcd");

    // Stale first query resolves — must NOT overwrite "abcd" back to "abc" or apply stale hits
    await act(async () => {
      resolveFirst([{ thread_id: "t-stale", message_id: "m-stale" }]);
      await Promise.resolve();
    });
    expect(input.value).toBe("abcd");
    expect(mockStoreQuery).toBe("abcd");
    expect(mockSearchThreadIds).toBeNull();

    // Advance timer for "abcd" query and verify latest results apply
    await act(async () => {
      vi.advanceTimersByTime(200);
      await Promise.resolve();
    });
    expect(input.value).toBe("abcd");
    expect(mockSearchThreadIds).toEqual(new Set(["t-2"]));
  });

  it("toggles search syntax guide popover and inserts clicked operator", () => {
    render(<SearchBar />);

    const guideBtn = screen.getByRole("button", { name: "Search syntax guide" });
    expect(guideBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("dialog", { name: "Search syntax guide" })).not.toBeInTheDocument();

    fireEvent.click(guideBtn);
    expect(guideBtn).toHaveAttribute("aria-expanded", "true");
    const dialog = screen.getByRole("dialog", { name: "Search syntax guide" });
    expect(dialog).toBeInTheDocument();
    expect(dialog.textContent).toContain("from:alice");
    expect(dialog.textContent).toContain("cc:lan");
    expect(dialog.textContent).toContain("bcc:audit");
    expect(dialog.textContent).toContain('body:"keyword"');
    expect(dialog.textContent).toContain("filename:.pdf");
    expect(dialog.textContent).toContain("has:attachment");

    fireEvent.click(screen.getByText("from:alice"));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    expect(input.value).toBe("from:");
    expect(screen.queryByRole("dialog", { name: "Search syntax guide" })).not.toBeInTheDocument();
  });

  it("passes active yearFilter and monthFilter to searchMessages", async () => {
    vi.useFakeTimers();
    useUIStore.setState({ yearFilter: 2025, monthFilter: 4 });
    mockSearchMessages.mockResolvedValueOnce([{ thread_id: "t-1", message_id: "m-1" }]);

    render(<SearchBar />);
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "invoice" } });

    await act(async () => {
      vi.advanceTimersByTime(200);
      await Promise.resolve();
    });

    expect(mockSearchMessages).toHaveBeenCalledWith(
      "invoice",
      "acc-1",
      500,
      {
        year: 2025,
        month: 4,
      },
      undefined,
      "INBOX",
    );
  });

  it("passes SENT scope when searching inside sent folder and empty scope in all mail", async () => {
    vi.useFakeTimers();
    mockActiveLabel = "sent";
    mockSearchMessages.mockResolvedValueOnce([{ thread_id: "t-1", message_id: "m-1" }]);

    const { rerender } = render(<SearchBar />);
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "to:hienhv" } });

    await act(async () => {
      vi.advanceTimersByTime(200);
      await Promise.resolve();
    });

    expect(mockSearchMessages).toHaveBeenCalledWith(
      "to:hienhv",
      "acc-1",
      500,
      undefined,
      undefined,
      "SENT",
    );

    mockActiveLabel = "all";
    mockSearchMessages.mockResolvedValueOnce([{ thread_id: "t-2", message_id: "m-2" }]);
    rerender(<SearchBar />);
    fireEvent.change(input, { target: { value: "to:hienhv " } });

    await act(async () => {
      vi.advanceTimersByTime(200);
      await Promise.resolve();
    });

    expect(mockSearchMessages).toHaveBeenLastCalledWith(
      "to:hienhv ",
      "acc-1",
      500,
      undefined,
      undefined,
      "",
    );
  });
});
