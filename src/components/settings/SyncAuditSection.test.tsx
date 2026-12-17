import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const mockAuditAccountSync = vi.fn();
const mockSyncMissingForFolder = vi.fn();

const mockStoreState = {
  activeAccountId: "acc-1",
  accounts: [
    { id: "acc-1", email: "me@example.com", provider: "imap" },
    { id: "acc-2", email: "second@example.com", provider: "gmail" },
  ],
};

vi.mock("@/stores/accountStore", () => ({
  useAccountStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector(mockStoreState),
}));

vi.mock("@/services/sync/syncAudit", () => ({
  auditAccountSync: (...args: unknown[]) => mockAuditAccountSync(...args),
}));

vi.mock("@/services/gmail/syncManager", () => ({
  syncMissingForFolder: (...args: unknown[]) => mockSyncMissingForFolder(...args),
}));

import { SyncAuditSection } from "./SyncAuditSection";

describe("SyncAuditSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("displays folder counts and triggers missing sync for a folder", async () => {
    mockAuditAccountSync
      .mockResolvedValueOnce({
        accountId: "acc-1",
        email: "me@example.com",
        provider: "imap",
        checkedAt: 1700000000,
        totalServerMessages: 150,
        totalLocalMessages: 120,
        totalMissingMessages: 30,
        folders: [
          {
            key: "INBOX",
            name: "INBOX",
            serverMessages: 100,
            localMessages: 70,
            missingMessages: 30,
            lastSyncAt: 1700000000,
          },
          {
            key: "Sent",
            name: "Sent",
            serverMessages: 50,
            localMessages: 50,
            missingMessages: 0,
            lastSyncAt: 1700000000,
          },
        ],
      })
      .mockResolvedValueOnce({
        accountId: "acc-1",
        email: "me@example.com",
        provider: "imap",
        checkedAt: 1700000100,
        totalServerMessages: 150,
        totalLocalMessages: 150,
        totalMissingMessages: 0,
        folders: [
          {
            key: "INBOX",
            name: "INBOX",
            serverMessages: 100,
            localMessages: 100,
            missingMessages: 0,
            lastSyncAt: 1700000100,
          },
          {
            key: "Sent",
            name: "Sent",
            serverMessages: 50,
            localMessages: 50,
            missingMessages: 0,
            lastSyncAt: 1700000100,
          },
        ],
      });
    mockSyncMissingForFolder.mockResolvedValue(undefined);

    render(<SyncAuditSection />);

    fireEvent.click(screen.getByRole("button", { name: /Check Server vs Local/i }));

    await vi.waitFor(() => {
      expect(screen.getByText(/Missing 30 messages/)).toBeInTheDocument();
      expect(screen.getByText("Sync Missing (30)")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Sync missing" }));

    await vi.waitFor(() => {
      expect(mockSyncMissingForFolder).toHaveBeenCalledWith("acc-1", "INBOX");
      expect(screen.getByText(/All synced \(150 \/ 150 messages\)/)).toBeInTheDocument();
    });
  });

  it("follows controlled accountId prop without showing a separate selector dropdown", () => {
    const { rerender } = render(<SyncAuditSection accountId="acc-1" />);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText(/me@example\.com/)).toBeInTheDocument();

    rerender(<SyncAuditSection accountId="acc-2" />);
    expect(screen.getByText(/second@example\.com/)).toBeInTheDocument();
  });
});
