import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import CompareWindow from "./CompareWindow";
import { useUIStore } from "./stores/uiStore";

const mockGetThreadById = vi.fn();
const mockGetThreadLabelIds = vi.fn();
const mockGetMessagesForThread = vi.fn();

vi.mock("./services/db/migrations", () => ({
  runMigrations: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./services/db/accounts", () => ({
  getAllAccounts: vi.fn().mockResolvedValue([
    {
      id: "acc-1",
      email: "me@example.com",
      display_name: "Me",
      avatar_url: null,
      is_active: 1,
      provider: "gmail",
    },
  ]),
}));

vi.mock("./services/db/settings", () => ({
  getSetting: vi.fn().mockResolvedValue(null),
  setSetting: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./services/gmail/tokenManager", () => ({
  initializeClients: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./services/db/imageAllowlist", () => ({
  getAllowlistedSenders: vi.fn().mockResolvedValue(new Set<string>()),
}));

vi.mock("./services/db/threads", () => ({
  getThreadById: (...args: unknown[]) => mockGetThreadById(...args),
  getThreadLabelIds: (...args: unknown[]) => mockGetThreadLabelIds(...args),
}));

vi.mock("./services/db/messages", () => ({
  getMessagesForThread: (...args: unknown[]) => mockGetMessagesForThread(...args),
}));

vi.mock("./components/email/MessageItem", () => ({
  MessageItem: ({ message }: { message: { id: string; body_text: string | null } }) => (
    <div data-testid={`msg-${message.id}`}>{message.body_text}</div>
  ),
}));

describe("CompareWindow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUIStore.getState().setLanguage("en");
    mockGetThreadLabelIds.mockResolvedValue(["INBOX"]);
  });

  it("renders 3 split columns for 3 selected emails and allows closing down to 2", async () => {
    window.history.replaceState({}, "", "?compare=t1,t2,t3&account=acc-1");
    mockGetThreadById.mockImplementation(async (_acc: string, id: string) => ({
      id,
      account_id: "acc-1",
      subject: `Subject ${id}`,
      snippet: `Snippet ${id}`,
      last_message_at: 1700000000000,
      message_count: 1,
      is_read: 1,
      is_starred: 0,
      is_pinned: 0,
      is_muted: 0,
      has_attachments: 0,
      from_name: `Sender ${id}`,
      from_address: `${id}@example.com`,
    }));
    mockGetMessagesForThread.mockImplementation(async (_acc: string, id: string) => [
      {
        id: `m-${id}`,
        account_id: "acc-1",
        thread_id: id,
        subject: `Subject ${id}`,
        from_name: `Sender ${id}`,
        from_address: `${id}@example.com`,
        to_addresses: "me@example.com",
        body_text: `Body for ${id}`,
        body_html: null,
        snippet: `Snippet ${id}`,
        date: 1700000000000,
        is_read: 1,
        is_starred: 0,
        is_draft: 0,
      },
    ]);

    render(<CompareWindow />);

    await waitFor(() => {
      expect(screen.getByText("Compare 3 emails")).toBeInTheDocument();
    });

    expect(screen.getByText("Subject t1")).toBeInTheDocument();
    expect(screen.getByText("Subject t2")).toBeInTheDocument();
    expect(screen.getByText("Subject t3")).toBeInTheDocument();
    expect(screen.getByTestId("msg-m-t1")).toHaveTextContent("Body for t1");
    expect(screen.getByTestId("msg-m-t2")).toHaveTextContent("Body for t2");
    expect(screen.getByTestId("msg-m-t3")).toHaveTextContent("Body for t3");

    // 3 columns => Close column buttons visible (3)
    const closeBtns = screen.getAllByTitle("Close column");
    expect(closeBtns).toHaveLength(3);
    fireEvent.click(closeBtns[1]!);

    expect(screen.getByText("Compare 2 emails")).toBeInTheDocument();
    expect(screen.queryByText("Subject t2")).not.toBeInTheDocument();
    // Down to 2 columns => Close column buttons hidden so >=2 remain
    expect(screen.queryByTitle("Close column")).not.toBeInTheDocument();
  });

  it("renders 4 columns when 4 emails are selected", async () => {
    window.history.replaceState({}, "", "?compare=t1,t2,t3,t4&account=acc-1");
    mockGetThreadById.mockImplementation(async (_acc: string, id: string) => ({
      id,
      account_id: "acc-1",
      subject: `Mail ${id}`,
      snippet: "",
      last_message_at: 1700000000000,
      message_count: 1,
      is_read: 1,
      is_starred: 0,
      is_pinned: 0,
      is_muted: 0,
      has_attachments: 0,
      from_name: `Sender ${id}`,
      from_address: `${id}@example.com`,
    }));
    mockGetMessagesForThread.mockResolvedValue([]);

    render(<CompareWindow />);

    await waitFor(() => {
      expect(screen.getByText("Compare 4 emails")).toBeInTheDocument();
    });
    expect(screen.getByText("4 columns")).toBeInTheDocument();
    expect(screen.getByText("Mail t4")).toBeInTheDocument();
  });

  it("shows error when fewer than 2 threads are passed", async () => {
    window.history.replaceState({}, "", "?compare=t1&account=acc-1");
    render(<CompareWindow />);

    await waitFor(() => {
      expect(screen.getByText("Select 2 to 4 emails to compare.")).toBeInTheDocument();
    });
  });
});
