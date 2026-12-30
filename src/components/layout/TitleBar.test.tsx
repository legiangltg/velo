import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";

const mockMinimize = vi.fn();
const mockToggleMaximize = vi.fn();
const mockClose = vi.fn();
const mockIsMaximized = vi.fn().mockResolvedValue(false);
const mockOnResized = vi.fn().mockResolvedValue(() => {});

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    minimize: mockMinimize,
    toggleMaximize: mockToggleMaximize,
    close: mockClose,
    isMaximized: mockIsMaximized,
    onResized: mockOnResized,
  }),
}));

const mockNavigateToLabel = vi.fn();
const mockNavigateBack = vi.fn();
let mockActiveLabel = "inbox";
let mockSelectedThreadId: string | null = null;

vi.mock("@/router/navigate", () => ({
  getActiveLabel: () => mockActiveLabel,
  getSelectedThreadId: () => mockSelectedThreadId,
  navigateToLabel: (...args: unknown[]) => mockNavigateToLabel(...args),
  navigateBack: (...args: unknown[]) => mockNavigateBack(...args),
}));

const mockAuditAccountSync = vi.fn();
const mockSyncMissingForFolder = vi.fn();
const mockCancelAccountSync = vi.fn();

vi.mock("@/services/sync/syncAudit", () => ({
  auditAccountSync: (...args: unknown[]) => mockAuditAccountSync(...args),
}));

vi.mock("@/services/gmail/syncManager", () => ({
  syncMissingForFolder: (...args: unknown[]) => mockSyncMissingForFolder(...args),
  cancelAccountSync: (...args: unknown[]) => mockCancelAccountSync(...args),
}));

vi.mock("@/services/db/settings", () => ({
  setSetting: vi.fn().mockResolvedValue(undefined),
}));

import { useAccountStore, sortAccountsByOrder } from "@/stores/accountStore";
import { setSetting } from "@/services/db/settings";
import { TitleBar } from "./TitleBar";

describe("TitleBar account tabs & per-account sync status", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockActiveLabel = "inbox";
    mockSelectedThreadId = null;
    useAccountStore.setState({
      accounts: [
        {
          id: "acc-1",
          email: "admin@hilo.com.vn",
          displayName: "Admin Hilo",
          avatarUrl: null,
          isActive: true,
          provider: "imap",
        },
        {
          id: "acc-2",
          email: "gianglt@hilo.com.vn",
          displayName: "Giang Lê Thanh",
          avatarUrl: null,
          isActive: true,
          provider: "imap",
        },
      ],
      activeAccountId: "acc-1",
      syncStatusByAccount: {},
    });
  });

  it("renders accounts as top tabs and switches active account on click", () => {
    render(<TitleBar onAddAccount={vi.fn()} />);

    const tab1 = screen.getByRole("tab", { name: /Admin Hilo/i });
    const tab2 = screen.getByRole("tab", { name: /Giang Lê Thanh/i });
    expect(tab1).toHaveAttribute("aria-selected", "true");
    expect(tab2).toHaveAttribute("aria-selected", "false");
    expect(tab1.parentElement).toHaveAttribute("data-active-tab", "true");
    expect(tab1.parentElement?.className).toContain("border-t-accent");
    expect(tab1.parentElement?.className).toContain("bg-accent/15");
    expect(tab2.parentElement).toHaveAttribute("data-active-tab", "false");
    expect(tab2.parentElement?.className).toContain("opacity-75");

    fireEvent.click(tab2);
    expect(useAccountStore.getState().activeAccountId).toBe("acc-2");
    expect(mockNavigateToLabel).not.toHaveBeenCalled();
  });

  it("navigates out of account-specific custom folder or thread when switching account", () => {
    mockActiveLabel = "folder-Work";
    render(<TitleBar onAddAccount={vi.fn()} />);

    fireEvent.click(screen.getByRole("tab", { name: /Giang Lê Thanh/i }));
    expect(useAccountStore.getState().activeAccountId).toBe("acc-2");
    expect(mockNavigateToLabel).toHaveBeenCalledWith("inbox");
  });

  it("navigates back from thread detail view when switching account on system folder", () => {
    mockActiveLabel = "inbox";
    mockSelectedThreadId = "thread-1";
    render(<TitleBar onAddAccount={vi.fn()} />);

    fireEvent.click(screen.getByRole("tab", { name: /Giang Lê Thanh/i }));
    expect(mockNavigateBack).toHaveBeenCalled();
  });

  it("displays syncing progress and error badges directly on each account tab", () => {
    const onDismiss = vi.fn();
    useAccountStore.setState({
      syncStatusByAccount: {
        "acc-1": { status: "syncing", text: "250/59605", detail: "Syncing 250/59605" },
        "acc-2": { status: "error", text: "Error", detail: "Sync failed: Timeout" },
      },
    });

    render(<TitleBar onAddAccount={vi.fn()} onDismissAccountSync={onDismiss} />);

    const tab1 = screen.getByRole("tab", { name: /Admin Hilo/i });
    const tab2 = screen.getByRole("tab", { name: /Giang Lê Thanh/i });

    expect(within(tab1.parentElement!).getByText("250/59605")).toBeInTheDocument();
    expect(within(tab1.parentElement!).queryByText("Error")).not.toBeInTheDocument();

    expect(within(tab2.parentElement!).getByText("Error")).toBeInTheDocument();
    const dismissBtn = within(tab2.parentElement!).getByRole("button", { name: "Dismiss sync error" });
    fireEvent.click(dismissBtn);
    expect(onDismiss).toHaveBeenCalledWith("acc-2");
    // Dismissing error must not switch active tab
    expect(useAccountStore.getState().activeAccountId).toBe("acc-1");
  });

  it("calls onAddAccount when clicking the Add account tab button", () => {
    const onAddAccount = vi.fn();
    render(<TitleBar onAddAccount={onAddAccount} />);

    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
    expect(onAddAccount).toHaveBeenCalledTimes(1);
  });

  it("opens Server vs Local sync status modal when clicking the syncing badge on an account tab", async () => {
    mockAuditAccountSync.mockResolvedValueOnce({
      accountId: "acc-2",
      email: "gianglt@hilo.com.vn",
      provider: "imap",
      checkedAt: 1700000000,
      totalServerMessages: 500,
      totalLocalMessages: 450,
      totalMissingMessages: 50,
      folders: [
        {
          key: "INBOX",
          name: "INBOX",
          serverMessages: 500,
          localMessages: 450,
          missingMessages: 50,
          lastSyncAt: 1700000000,
        },
      ],
    });

    useAccountStore.setState({
      syncStatusByAccount: {
        "acc-2": { status: "syncing", text: "250/59605", detail: "Syncing 250/59605" },
      },
    });

    render(<TitleBar onAddAccount={vi.fn()} />);

    const tab2 = screen.getByRole("tab", { name: /Giang Lê Thanh/i });
    const badge = within(tab2.parentElement!).getByRole("button", { name: "View sync status" });
    fireEvent.click(badge);

    // Should keep current active tab unchanged while inspecting acc-2 sync state
    expect(useAccountStore.getState().activeAccountId).toBe("acc-1");
    expect(mockAuditAccountSync).toHaveBeenCalledWith("acc-2");

    await vi.waitFor(() => {
      expect(screen.getByText(/Sync Status — gianglt@hilo\.com\.vn/)).toBeInTheDocument();
      expect(screen.getByText(/Syncing 250\/59605/)).toBeInTheDocument();
      expect(screen.getByText(/Missing 50 messages \(450 local \/ 500 on server\)/)).toBeInTheDocument();
    });
  });

  it("reorders account tabs via drag-and-drop and persists tab order", () => {
    render(<TitleBar onAddAccount={vi.fn()} />);

    const tab1Wrapper = screen.getByRole("tab", { name: /Admin Hilo/i }).parentElement!;
    const tab2Wrapper = screen.getByRole("tab", { name: /Giang Lê Thanh/i }).parentElement!;

    expect(tab1Wrapper).toHaveAttribute("draggable", "true");
    const dataTransfer = {
      data: {} as Record<string, string>,
      effectAllowed: "",
      dropEffect: "",
      setData(k: string, v: string) {
        this.data[k] = v;
      },
      getData(k: string) {
        return this.data[k] ?? "";
      },
    };

    fireEvent.dragStart(tab2Wrapper, { dataTransfer });
    fireEvent.dragOver(tab1Wrapper, { dataTransfer });
    fireEvent.drop(tab1Wrapper, { dataTransfer });

    expect(useAccountStore.getState().accounts.map((a) => a.id)).toEqual(["acc-2", "acc-1"]);
    expect(setSetting).toHaveBeenCalledWith("account_tab_order", '["acc-2","acc-1"]');

    const sorted = sortAccountsByOrder(
      [
        { id: "acc-1", email: "a@x", displayName: null, avatarUrl: null, isActive: true },
        { id: "acc-2", email: "b@x", displayName: null, avatarUrl: null, isActive: true },
      ],
      '["acc-2","acc-1"]',
    );
    expect(sorted.map((a) => a.id)).toEqual(["acc-2", "acc-1"]);
  });

  it("renders a Stop sync button on syncing account tabs and cancels sync on click", async () => {
    useAccountStore.setState({
      syncStatusByAccount: {
        "acc-1": { status: "syncing", text: "+12/500", detail: "Synced +12 emails (12/500)", syncedCount: 12, totalCount: 500 },
      },
    });

    render(<TitleBar onAddAccount={vi.fn()} />);

    const tab1 = screen.getByRole("tab", { name: /Admin Hilo/i });
    expect(within(tab1.parentElement!).getByText("+12/500")).toBeInTheDocument();

    const stopBtn = within(tab1.parentElement!).getByRole("button", { name: "Stop sync" });
    fireEvent.click(stopBtn);

    await vi.waitFor(() => {
      expect(mockCancelAccountSync).toHaveBeenCalledWith("acc-1");
    });
  });

  it("displays 'Syncing' instead of '+0' when scanning with zero new emails yet", () => {
    useAccountStore.setState({
      syncStatusByAccount: {
        "acc-1": { status: "syncing", text: "+0", detail: "Scanning folders..." },
      },
    });

    render(<TitleBar onAddAccount={vi.fn()} />);

    const tab1 = screen.getByRole("tab", { name: /Admin Hilo/i });
    expect(within(tab1.parentElement!).getByText("Syncing")).toBeInTheDocument();
    expect(within(tab1.parentElement!).queryByText("+0")).not.toBeInTheDocument();
  });
});
