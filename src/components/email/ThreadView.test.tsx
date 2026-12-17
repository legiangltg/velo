import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import type { DbMessage } from "@/services/db/messages";
import type { Thread } from "@/stores/threadStore";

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
  getMessagesForThread: vi.fn(() => Promise.resolve(mockMessages)),
}));

vi.mock("@/stores/accountStore", () => ({
  useAccountStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ activeAccountId: "acct-1" }),
}));

vi.mock("@/stores/uiStore", () => ({
  useUIStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) =>
      selector({
        contactSidebarVisible: false,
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
    selector({ openComposer: vi.fn() }),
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

vi.mock("./ActionBar", () => ({
  ActionBar: () => <div data-testid="action-bar" />,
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
  ContactSidebar: () => null,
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
  MessageItem: ({
    message,
    isLast,
    defaultExpanded,
  }: {
    message: DbMessage;
    isLast: boolean;
    defaultExpanded?: boolean;
  }) => (
    <div
      data-testid={`msg-${message.id}`}
      data-expanded={String(defaultExpanded ?? isLast)}
    >
      {message.from_name}
    </div>
  ),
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
});
