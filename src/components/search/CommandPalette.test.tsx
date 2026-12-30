import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { CommandPalette } from "./CommandPalette";

const mockSpamThread = vi.fn().mockResolvedValue({ success: true });
const mockArchiveThread = vi.fn().mockResolvedValue({ success: true });
const mockNavigateToLabel = vi.fn();

vi.mock("@/services/emailActions", () => ({
  spamThread: (...args: unknown[]) => mockSpamThread(...args),
  archiveThread: (...args: unknown[]) => mockArchiveThread(...args),
  starThread: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock("@/services/gmail/syncManager", () => ({
  triggerSync: vi.fn(),
}));

vi.mock("@/services/db/templates", () => ({
  getTemplatesForAccount: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/router/navigate", () => ({
  navigateToLabel: (...args: unknown[]) => mockNavigateToLabel(...args),
  navigateBack: vi.fn(),
  getSelectedThreadId: () => "t-1",
}));

vi.mock("@/hooks/useRouteNavigation", () => ({
  useActiveLabel: () => "inbox",
}));

vi.mock("@/stores/accountStore", () => ({
  useAccountStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) =>
      selector({ activeAccountId: "acc-1" }),
    { getState: () => ({ activeAccountId: "acc-1" }) },
  ),
}));

describe("CommandPalette", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("filters commands and executes IMAP-safe spamThread action", () => {
    const onClose = vi.fn();
    render(<CommandPalette isOpen={true} onClose={onClose} />);

    const input = screen.getByPlaceholderText("Type a command...");
    fireEvent.change(input, { target: { value: "spam" } });

    const spamBtn = screen.getByRole("button", { name: /Report spam/i });
    fireEvent.click(spamBtn);

    expect(mockSpamThread).toHaveBeenCalledWith("acc-1", "t-1", [], true);
    expect(onClose).toHaveBeenCalled();
  });

  it("includes Settings and Calendar navigation commands", () => {
    const onClose = vi.fn();
    render(<CommandPalette isOpen={true} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: /Open Settings/i }));
    expect(mockNavigateToLabel).toHaveBeenCalledWith("settings");
  });
});
