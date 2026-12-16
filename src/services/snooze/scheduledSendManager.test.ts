import { describe, it, expect, beforeEach, vi } from "vitest";

const mockSendMessage = vi.fn();
const mockGetEmailProvider = vi.fn();
const mockGetPendingScheduledEmails = vi.fn();
const mockUpdateScheduledEmailStatus = vi.fn();
const mockGetAccount = vi.fn();

vi.mock("../db/scheduledEmails", () => ({
  getPendingScheduledEmails: () => mockGetPendingScheduledEmails(),
  updateScheduledEmailStatus: (id: string, status: string) =>
    mockUpdateScheduledEmailStatus(id, status),
}));

vi.mock("../db/accounts", () => ({
  getAccount: (id: string) => mockGetAccount(id),
}));

vi.mock("../email/providerFactory", () => ({
  getEmailProvider: (accountId: string) => mockGetEmailProvider(accountId),
}));

import { checkScheduledEmails } from "./scheduledSendManager";

describe("scheduledSendManager", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetEmailProvider.mockResolvedValue({
      sendMessage: mockSendMessage,
    });
    mockSendMessage.mockResolvedValue({ id: "sent-1" });
    mockUpdateScheduledEmailStatus.mockResolvedValue(undefined);
  });

  it("sends scheduled email via active provider for IMAP/Microsoft accounts", async () => {
    mockGetPendingScheduledEmails.mockResolvedValue([
      {
        id: "sched-1",
        account_id: "imap-ms-1",
        to_addresses: "alice@example.com",
        cc_addresses: null,
        bcc_addresses: null,
        subject: "Scheduled IMAP Email",
        body_html: "<p>Hello later</p>",
        thread_id: "thread-9",
        attachment_paths: null,
      },
    ]);
    mockGetAccount.mockResolvedValue({
      id: "imap-ms-1",
      email: "user@outlook.com",
      provider: "imap",
    });

    await checkScheduledEmails();

    expect(mockUpdateScheduledEmailStatus).toHaveBeenNthCalledWith(1, "sched-1", "sending");
    expect(mockGetEmailProvider).toHaveBeenCalledWith("imap-ms-1");
    expect(mockSendMessage).toHaveBeenCalledWith(expect.any(String), "thread-9");
    expect(mockUpdateScheduledEmailStatus).toHaveBeenNthCalledWith(2, "sched-1", "sent");
  });

  it("reverts to pending on transient network error and marks failed on permanent error", async () => {
    mockGetPendingScheduledEmails.mockResolvedValue([
      {
        id: "sched-net",
        account_id: "imap-1",
        to_addresses: "bob@example.com",
        cc_addresses: null,
        bcc_addresses: null,
        subject: "Test",
        body_html: "<p>Hi</p>",
        thread_id: null,
        attachment_paths: null,
      },
      {
        id: "sched-perm",
        account_id: "imap-1",
        to_addresses: "bob@example.com",
        cc_addresses: null,
        bcc_addresses: null,
        subject: "Test 2",
        body_html: "<p>Hi 2</p>",
        thread_id: null,
        attachment_paths: null,
      },
    ]);
    mockGetAccount.mockResolvedValue({
      id: "imap-1",
      email: "user@example.com",
      provider: "imap",
    });
    mockSendMessage
      .mockRejectedValueOnce(new Error("Network timeout"))
      .mockRejectedValueOnce(new Error("Invalid recipient"));

    await checkScheduledEmails();

    expect(mockUpdateScheduledEmailStatus).toHaveBeenCalledWith("sched-net", "pending");
    expect(mockUpdateScheduledEmailStatus).toHaveBeenCalledWith("sched-perm", "failed");
  });
});
