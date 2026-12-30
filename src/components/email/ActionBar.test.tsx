import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ActionBar } from "./ActionBar";
import type { Thread } from "@/stores/threadStore";

vi.mock("@/stores/threadStore", () => ({
  useThreadStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      updateThread: vi.fn(),
      removeThread: vi.fn(),
      mergeSession: null,
      startMergeSession: vi.fn(),
      toggleMergeSource: vi.fn(),
    }),
}));

vi.mock("@/stores/accountStore", () => ({
  useAccountStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) =>
      selector({ activeAccountId: "acc-1", accounts: [] }),
    { getState: () => ({ accounts: [] }) },
  ),
}));

vi.mock("@/hooks/useRouteNavigation", () => ({
  useActiveLabel: () => "inbox",
}));

vi.mock("@/services/db/followUpReminders", () => ({
  insertFollowUpReminder: vi.fn(),
  getFollowUpForThread: vi.fn().mockResolvedValue(null),
  cancelFollowUpForThread: vi.fn(),
}));

vi.mock("./SnoozeDialog", () => ({ SnoozeDialog: () => null }));
vi.mock("./FollowUpDialog", () => ({ FollowUpDialog: () => null }));

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: "t-1",
    accountId: "acc-1",
    subject: "Subject",
    snippet: "Snippet",
    lastMessageAt: 1000,
    messageCount: 1,
    isRead: false,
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

describe("ActionBar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps destructive Delete Permanently and secondary actions inside More actions menu", () => {
    render(<ActionBar thread={makeThread()} />);

    // Primary actions are directly visible
    expect(screen.getByTitle("Archive (e)")).toBeInTheDocument();
    expect(screen.getByTitle("Delete (#)")).toBeInTheDocument();

    // Secondary / dangerous actions are tucked inside More actions menu initially
    expect(screen.queryByRole("menuitem", { name: /Delete Permanently/i })).toBeNull();

    const moreBtn = screen.getByRole("button", { name: "More actions" });
    fireEvent.click(moreBtn);

    expect(screen.getByRole("menuitem", { name: /Delete Permanently/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Print/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Report spam/i })).toBeInTheDocument();
  });

  it("shows Back button when onBack callback is provided", () => {
    const onBack = vi.fn();
    render(<ActionBar thread={makeThread()} onBack={onBack} />);

    const backBtn = screen.getByRole("button", { name: "Back" });
    fireEvent.click(backBtn);
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
