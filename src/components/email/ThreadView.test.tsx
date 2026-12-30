import { describe, it, expect, vi, beforeEach } from "vitest";
import { forwardRef } from "react";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import type { DbMessage } from "@/services/db/messages";
import type { Thread } from "@/stores/threadStore";

let mockReturnedMessages: DbMessage[] = [];
const mockMessages: DbMessage[] = [
  {
    id: "m-older",
    account_id: "acct-1",
    thread_id: "t-1",
    from_address: "alice@example.com",
    from_name: "Alice",
    to_addresses: "me@example.com",
    cc_addresses: null,
    bcc_addresses: null,
    reply_to: null,
    subject: "Thread Subject",
    snippet: "Older message snippet",
    date: 1000,
    is_read: 1,
    is_starred: 0,
    body_html: "<p>Older message body</p>",
    body_text: "Older message body",
    body_cached: 1,
    raw_size: 100,
    internal_date: null,
    list_unsubscribe: null,
    list_unsubscribe_post: null,
    auth_results: null,
    message_id_header: null,
    references_header: null,
    in_reply_to_header: null,
  },
  {
    id: "m-newer",
    account_id: "acct-1",
    thread_id: "t-1",
    from_address: "me@example.com",
    from_name: "Me",
    to_addresses: "alice@example.com",
    cc_addresses: null,
    bcc_addresses: null,
    reply_to: null,
    subject: "Re: Thread Subject",
    snippet: "Newer reply snippet",
    date: 2000,
    is_read: 1,
    is_starred: 0,
    body_html: "<p>Newer reply body</p>",
    body_text: "Newer reply body",
    body_cached: 1,
    raw_size: 120,
    internal_date: null,
    list_unsubscribe: null,
    list_unsubscribe_post: null,
    auth_results: null,
    message_id_header: null,
    references_header: null,
    in_reply_to_header: null,
  },
];

let mockThreadStoreState = {
  updateThread: vi.fn(),
  searchMessageIds: null as Map<string, string> | null,
  targetMessage: null as { threadId: string; messageId: string } | null,
};

vi.mock("@/services/db/messages", () => ({
  getMessagesForThread: vi.fn(() => Promise.resolve(mockReturnedMessages)),
}));

const mockOpenComposer = vi.fn();

vi.mock("@/stores/accountStore", () => ({
  useAccountStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      activeAccountId: "acct-1",
      accounts: [{ id: "acct-1", email: "me@example.com" }],
    }),
}));

let mockContactSidebarVisible = false;

vi.mock("@/stores/uiStore", () => ({
  useUIStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) =>
      selector({
        contactSidebarVisible: mockContactSidebarVisible,
        toggleContactSidebar: vi.fn(),
        taskSidebarVisible: false,
        markAsReadBehavior: "instant",
        defaultReplyMode: "reply",
        readingPanePosition: "right",
      }),
    { getState: () => ({ toggleTaskSidebar: vi.fn() }) },
  ),
}));

vi.mock("@/stores/threadStore", () => ({
  useThreadStore: (selector: (s: typeof mockThreadStoreState) => unknown) =>
    selector(mockThreadStoreState),
}));

vi.mock("@/stores/composerStore", () => ({
  useComposerStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ openComposer: mockOpenComposer }),
}));

vi.mock("@/stores/contextMenuStore", () => ({
  useContextMenuStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ openMenu: vi.fn() }),
}));

vi.mock("@/services/emailActions", () => ({
  markThreadRead: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/services/db/settings", () => ({
  getSetting: vi.fn(() => Promise.resolve("false")),
}));

vi.mock("@/services/db/imageAllowlist", () => ({
  getAllowlistedSenders: vi.fn(() => Promise.resolve(new Set<string>())),
}));

const mockGetThreadNote = vi.fn();
const mockGetMessageNotesForThread = vi.fn().mockResolvedValue(new Map());
vi.mock("@/services/db/threadNotes", () => ({
  getThreadNote: (...args: unknown[]) => mockGetThreadNote(...args),
  getMessageNotesForThread: (...args: unknown[]) => mockGetMessageNotesForThread(...args),
  upsertThreadNote: vi.fn().mockResolvedValue(undefined),
  deleteThreadNote: vi.fn().mockResolvedValue(undefined),
  upsertMessageNote: vi.fn().mockResolvedValue(undefined),
  deleteMessageNote: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./ActionBar", () => ({
  ActionBar: ({
    onToggleNote,
    onReplyAll,
    hasNote,
  }: {
    onToggleNote?: () => void;
    onReplyAll?: () => void;
    hasNote?: boolean;
  }) => (
    <div data-testid="action-bar" data-has-note={String(Boolean(hasNote))}>
      {onToggleNote && (
        <button type="button" onClick={onToggleNote}>
          Toggle Note
        </button>
      )}
      {onReplyAll && (
        <button type="button" onClick={onReplyAll}>
          Trigger Reply All
        </button>
      )}
    </div>
  ),
}));
vi.mock("./ThreadSummary", () => ({
  ThreadSummary: () => null,
}));
vi.mock("./SmartReplySuggestions", () => ({
  SmartReplySuggestions: () => null,
}));
vi.mock("./InlineReply", () => ({
  InlineReply: () => null,
}));
vi.mock("./ContactSidebar", () => ({
  ContactSidebar: ({ email, name }: { email: string; name: string | null }) => (
    <div data-testid="contact-sidebar" data-email={email} data-name={name ?? ""} />
  ),
}));
vi.mock("@/components/tasks/TaskSidebar", () => ({
  TaskSidebar: () => null,
}));
vi.mock("@/components/tasks/AiTaskExtractDialog", () => ({
  AiTaskExtractDialog: () => null,
}));
vi.mock("./RawMessageModal", () => ({
  RawMessageModal: () => null,
}));
vi.mock("./MessageItem", () => ({
  MessageItem: forwardRef<
    HTMLDivElement,
    {
      message: DbMessage;
      isLast: boolean;
      defaultExpanded?: boolean;
      focused?: boolean;
      onSelect?: () => void;
    }
  >(function MockMessageItem({ message, isLast, defaultExpanded, focused, onSelect }, ref) {
    return (
      <div
        ref={ref}
        data-testid={`msg-${message.id}`}
        data-expanded={String(defaultExpanded ?? isLast)}
        data-focused={String(Boolean(focused))}
        onClick={onSelect}
      >
        {message.from_name}
      </div>
    );
  }),
}));

import { ThreadView } from "./ThreadView";

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: "t-1",
    accountId: "acct-1",
    subject: "Thread Subject",
    snippet: "Older message snippet",
    lastMessageAt: 2000,
    messageCount: 2,
    isRead: true,
    isStarred: false,
    isPinned: false,
    isMuted: false,
    hasAttachments: false,
    labelIds: ["INBOX"],
    fromName: "Alice",
    fromAddress: "alice@example.com",
    ...overrides,
  };
}

describe("ThreadView target message expansion", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockContactSidebarVisible = false;
    mockReturnedMessages = mockMessages;
    mockGetThreadNote.mockResolvedValue(null);
    Element.prototype.scrollIntoView = vi.fn();
    mockThreadStoreState = {
      updateThread: vi.fn(),
      searchMessageIds: null,
      targetMessage: null,
    };
  });

  it("expands the clicked/picked older message instead of always expanding the newest message", async () => {
    render(<ThreadView thread={makeThread({ pickedMessageId: "m-older" })} />);

    await waitFor(() => {
      expect(screen.getByTestId("msg-m-older")).toHaveAttribute("data-expanded", "true");
    });
    expect(screen.getByTestId("msg-m-newer")).toHaveAttribute("data-expanded", "false");
  });

  it("expands the search-matched message over the newest message", async () => {
    mockThreadStoreState.searchMessageIds = new Map([["t-1", "m-older"]]);

    render(<ThreadView thread={makeThread({ pickedMessageId: "m-newer" })} />);

    await waitFor(() => {
      expect(screen.getByTestId("msg-m-older")).toHaveAttribute("data-expanded", "true");
    });
    expect(screen.getByTestId("msg-m-newer")).toHaveAttribute("data-expanded", "false");
  });

  it("defaults to expanding the newest message when no target message is specified", async () => {
    render(<ThreadView thread={makeThread()} />);

    await waitFor(() => {
      expect(screen.getByTestId("msg-m-newer")).toHaveAttribute("data-expanded", "true");
    });
    expect(screen.getByTestId("msg-m-older")).toHaveAttribute("data-expanded", "false");
  });

  it("highlights the grouped message count badge in accent color when messages.length > 1", async () => {
    render(<ThreadView thread={makeThread({ messageCount: 2 })} />);

    await waitFor(() => {
      const badge = screen.getByText("2 messages in this thread");
      expect(badge.className).toContain("text-accent");
      expect(badge.className).toContain("bg-accent/15");
      expect(badge.className).toContain("font-semibold");
    });
  });

  it("renders quick-jump numbers 1..N when < 15 messages, highlights current, and scrolls to clicked message", async () => {
    mockReturnedMessages = Array.from({ length: 4 }, (_, idx) => ({
      ...mockMessages[0]!,
      id: `m-${idx + 1}`,
      date: (idx + 1) * 1000,
    }));

    render(<ThreadView thread={makeThread({ messageCount: 4 })} />);

    const nav = await screen.findByRole("navigation", { name: "Jump to message" });
    const buttons = nav.querySelectorAll("button");
    expect(buttons).toHaveLength(4);
    expect(Array.from(buttons).map((b) => b.textContent)).toEqual(["1", "2", "3", "4"]);

    // Default expanded/current is #4 (newest)
    expect(buttons[3]).toHaveAttribute("aria-current", "true");
    expect(buttons[3]!.className).toContain("bg-accent");
    expect(buttons[3]!.className).toContain("text-white");
    expect(buttons[3]!.className).toContain("font-bold");
    expect(buttons[1]).not.toHaveAttribute("aria-current");

    const scrollSpy = vi.fn();
    screen.getByTestId("msg-m-2").scrollIntoView = scrollSpy;

    fireEvent.click(buttons[1]!);

    await waitFor(() => {
      expect(scrollSpy).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
      expect(buttons[1]).toHaveAttribute("aria-current", "true");
      expect(buttons[1]!.className).toContain("bg-accent");
      expect(buttons[3]).not.toHaveAttribute("aria-current");
      expect(screen.getByTestId("msg-m-2")).toHaveAttribute("data-focused", "true");
    });
  });

  it("caps quick-jump numbers at max 15 when thread has more than 15 messages", async () => {
    mockReturnedMessages = Array.from({ length: 18 }, (_, idx) => ({
      ...mockMessages[0]!,
      id: `m-${idx + 1}`,
      date: (idx + 1) * 1000,
    }));

    render(<ThreadView thread={makeThread({ messageCount: 18 })} />);

    const nav = await screen.findByRole("navigation", { name: "Jump to message" });
    const buttons = nav.querySelectorAll("button");
    expect(buttons).toHaveLength(15);
    expect(buttons[0]!.textContent).toBe("1");
    expect(buttons[14]!.textContent).toBe("15");

    // Clicking "+3 more" reveals remaining jump pills
    const showMoreBtn = screen.getByRole("button", { name: "+3 more" });
    fireEvent.click(showMoreBtn);
    expect(nav.querySelectorAll("button")).toHaveLength(18);
  });

  it("toggles Expand all / Collapse all in multi-message thread header", async () => {
    render(<ThreadView thread={makeThread({ messageCount: 2 })} />);

    const expandAllBtn = await screen.findByRole("button", { name: "Expand all" });
    fireEvent.click(expandAllBtn);

    expect(await screen.findByRole("button", { name: "Collapse all" })).toBeInTheDocument();
  });

  it("loads existing email note and opens editor when ActionBar note button is clicked", async () => {
    mockGetThreadNote.mockResolvedValue({
      account_id: "acct-1",
      thread_id: "t-1",
      note: "Important approval note",
      created_at: 100,
      updated_at: 100,
    });

    render(<ThreadView thread={makeThread()} />);

    expect(await screen.findByText("Important approval note")).toBeInTheDocument();
    expect(screen.getByTestId("action-bar")).toHaveAttribute("data-has-note", "true");

    fireEvent.click(screen.getByRole("button", { name: "Toggle Note" }));
    expect(await screen.findByLabelText("Private Note")).toHaveValue("Important approval note");
  });

  it("excludes self email from To and Cc when triggering Reply All", async () => {
    mockReturnedMessages = [
      {
        ...mockMessages[0]!,
        id: "m-multi",
        from_address: "alice@example.com",
        to_addresses: '"Me" <Me@Example.COM>, bob@example.com',
        cc_addresses: "me@example.com, carol@example.com",
      },
    ];

    render(<ThreadView thread={makeThread()} />);

    await waitFor(() => {
      expect(screen.getByTestId("msg-m-multi")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Trigger Reply All" }));

    expect(mockOpenComposer).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "replyAll",
        to: ["alice@example.com", "bob@example.com"],
        cc: ["carol@example.com"],
      }),
    );
  });

  it("reloads messages when velo-sync-done fires so grouped thread count matches synced messages", async () => {
    render(<ThreadView thread={makeThread({ messageCount: 2 })} />);

    expect(await screen.findByText("2 messages in this thread")).toBeInTheDocument();

    mockReturnedMessages = [
      ...mockMessages,
      {
        ...mockMessages[1]!,
        id: "m-newest",
        date: 3000,
      },
    ];
    window.dispatchEvent(new Event("velo-sync-done"));

    expect(await screen.findByText("3 messages in this thread")).toBeInTheDocument();
  });

  it("updates ContactSidebar to reflect the selected email and resolves external recipient for sent replies", async () => {
    mockContactSidebarVisible = true;
    mockReturnedMessages = [
      mockMessages[0]!, // Alice -> Me
      {
        ...mockMessages[1]!, // Me -> Bob
        id: "m-sent-to-bob",
        from_address: "me@example.com",
        from_name: "Me",
        to_addresses: '"Bob" <bob@partner.com>',
      },
      {
        ...mockMessages[0]!,
        id: "m-carol",
        from_address: "carol@vendor.com",
        from_name: "Carol",
        date: 3000,
      },
    ];

    render(<ThreadView thread={makeThread({ messageCount: 3 })} />);

    // Initially focuses newest message (Carol)
    await waitFor(() => {
      expect(screen.getByTestId("contact-sidebar")).toHaveAttribute("data-email", "carol@vendor.com");
    });

    // Clicking first message selects Alice
    fireEvent.click(screen.getByTestId("msg-m-older"));
    expect(screen.getByTestId("contact-sidebar")).toHaveAttribute("data-email", "alice@example.com");

    // Clicking second message (sent by user to Bob) resolves Bob rather than user's own email
    fireEvent.click(screen.getByTestId("msg-m-sent-to-bob"));
    expect(screen.getByTestId("contact-sidebar")).toHaveAttribute("data-email", "bob@partner.com");
    expect(screen.getByTestId("contact-sidebar")).toHaveAttribute("data-name", "Bob");
  });

  it("ignores stale thread responses on rapid switch and renders cached thread immediately on switch back", async () => {
    const { getMessagesForThread } = await import("@/services/db/messages");
    let resolveT1!: (msgs: typeof mockMessages) => void;
    let resolveT2!: (msgs: typeof mockMessages) => void;

    vi.mocked(getMessagesForThread).mockImplementation((_acc, threadId) => {
      if (threadId === "t-1") {
        return new Promise((res) => {
          resolveT1 = res;
        });
      }
      return new Promise((res) => {
        resolveT2 = res;
      });
    });

    const { rerender } = render(<ThreadView thread={makeThread({ id: "t-1" })} />);
    rerender(<ThreadView thread={makeThread({ id: "t-2" })} />);

    await waitFor(() => {
      expect(getMessagesForThread).toHaveBeenCalledWith("acct-1", "t-2");
    });

    resolveT2([{ ...mockMessages[1]!, id: "m-t2", from_name: "Bob T2" }]);
    expect(await screen.findByTestId("msg-m-t2")).toBeInTheDocument();

    // Stale t-1 response resolves late -> must NOT overwrite t-2
    resolveT1([{ ...mockMessages[0]!, id: "m-t1-stale", from_name: "Alice Stale" }]);
    await Promise.resolve();
    expect(screen.getByTestId("msg-m-t2")).toBeInTheDocument();
    expect(screen.queryByTestId("msg-m-t1-stale")).not.toBeInTheDocument();

    // Switch back to t-1, resolve, then switch to cached t-2 while refresh stays pending
    vi.mocked(getMessagesForThread).mockImplementation((_acc, threadId) => {
      if (threadId === "t-1") {
        return Promise.resolve([{ ...mockMessages[0]!, id: "m-t1-fresh", from_name: "Alice Fresh" }]);
      }
      return new Promise(() => {});
    });

    rerender(<ThreadView thread={makeThread({ id: "t-1" })} />);
    expect(await screen.findByTestId("msg-m-t1-fresh")).toBeInTheDocument();

    rerender(<ThreadView thread={makeThread({ id: "t-2" })} />);
    expect(await screen.findByTestId("msg-m-t2")).toBeInTheDocument();
  });
});
