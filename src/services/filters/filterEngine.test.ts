import { describe, it, expect, vi, beforeEach } from "vitest";
import { messageMatchesFilter, computeFilterActions, applyFiltersToExistingMessages } from "./filterEngine";
import type { FilterCriteria, FilterActions } from "../db/filters";
import { createMockParsedMessage } from "@/test/mocks";

const mockGetFilters = vi.fn();
const mockGetEnabledFilters = vi.fn();
const mockGetAccount = vi.fn();
const mockGetLabels = vi.fn();
const mockDbSelect = vi.fn();
const mockMoveThread = vi.fn().mockResolvedValue({ success: true });
const mockMarkThreadRead = vi.fn().mockResolvedValue({ success: true });

vi.mock("../db/filters", () => ({
  getFiltersForAccount: (...args: unknown[]) => mockGetFilters(...args),
  getEnabledFiltersForAccount: (...args: unknown[]) => mockGetEnabledFilters(...args),
}));

vi.mock("../db/accounts", () => ({
  getAccount: (...args: unknown[]) => mockGetAccount(...args),
}));

vi.mock("../db/labels", () => ({
  getLabelsForAccount: (...args: unknown[]) => mockGetLabels(...args),
}));

vi.mock("../db/connection", () => ({
  getDb: vi.fn().mockResolvedValue({
    select: (...args: unknown[]) => mockDbSelect(...args),
  }),
}));

vi.mock("../emailActions", () => ({
  addThreadLabel: vi.fn().mockResolvedValue({ success: true }),
  removeThreadLabel: vi.fn().mockResolvedValue({ success: true }),
  markThreadRead: (...args: unknown[]) => mockMarkThreadRead(...args),
  starThread: vi.fn().mockResolvedValue({ success: true }),
  archiveThread: vi.fn().mockResolvedValue({ success: true }),
  trashThread: vi.fn().mockResolvedValue({ success: true }),
  moveThread: (...args: unknown[]) => mockMoveThread(...args),
}));

describe("messageMatchesFilter", () => {
  it("matches from criteria (case-insensitive)", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { from: "alice" };
    expect(messageMatchesFilter(msg, criteria)).toBe(true);
  });

  it("matches from name", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { from: "Smith" };
    expect(messageMatchesFilter(msg, criteria)).toBe(true);
  });

  it("does not match wrong from", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { from: "charlie" };
    expect(messageMatchesFilter(msg, criteria)).toBe(false);
  });

  it("matches to criteria", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { to: "bob" };
    expect(messageMatchesFilter(msg, criteria)).toBe(true);
  });

  it("does not match wrong to", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { to: "charlie" };
    expect(messageMatchesFilter(msg, criteria)).toBe(false);
  });

  it("matches subject criteria", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { subject: "project" };
    expect(messageMatchesFilter(msg, criteria)).toBe(true);
  });

  it("does not match wrong subject", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { subject: "invoice" };
    expect(messageMatchesFilter(msg, criteria)).toBe(false);
  });

  it("matches body criteria in text", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { body: "hello from" };
    expect(messageMatchesFilter(msg, criteria)).toBe(true);
  });

  it("matches hasAttachment criteria", () => {
    const msg = createMockParsedMessage({ hasAttachments: true });
    const criteria: FilterCriteria = { hasAttachment: true };
    expect(messageMatchesFilter(msg, criteria)).toBe(true);
  });

  it("does not match hasAttachment when no attachments", () => {
    const msg = createMockParsedMessage({ hasAttachments: false });
    const criteria: FilterCriteria = { hasAttachment: true };
    expect(messageMatchesFilter(msg, criteria)).toBe(false);
  });

  it("ANDs multiple criteria together", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { from: "alice", subject: "project" };
    expect(messageMatchesFilter(msg, criteria)).toBe(true);
  });

  it("fails AND when one criterion misses", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { from: "alice", subject: "invoice" };
    expect(messageMatchesFilter(msg, criteria)).toBe(false);
  });

  it("matches with empty criteria (matches everything)", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = {};
    expect(messageMatchesFilter(msg, criteria)).toBe(true);
  });

  it("handles null fromAddress gracefully", () => {
    const msg = createMockParsedMessage({ fromAddress: null, fromName: null });
    const criteria: FilterCriteria = { from: "alice" };
    expect(messageMatchesFilter(msg, criteria)).toBe(false);
  });

  it("handles null toAddresses gracefully", () => {
    const msg = createMockParsedMessage({ toAddresses: null });
    const criteria: FilterCriteria = { to: "bob" };
    expect(messageMatchesFilter(msg, criteria)).toBe(false);
  });
});

describe("computeFilterActions", () => {
  it("returns empty result for empty actions", () => {
    const result = computeFilterActions({});
    expect(result.addLabelIds).toEqual([]);
    expect(result.removeLabelIds).toEqual([]);
    expect(result.markRead).toBe(false);
    expect(result.star).toBe(false);
  });

  it("adds label", () => {
    const actions: FilterActions = { applyLabel: "Label_123" };
    const result = computeFilterActions(actions);
    expect(result.addLabelIds).toContain("Label_123");
  });

  it("archives (removes INBOX)", () => {
    const actions: FilterActions = { archive: true };
    const result = computeFilterActions(actions);
    expect(result.removeLabelIds).toContain("INBOX");
  });

  it("trashes (adds TRASH, removes INBOX)", () => {
    const actions: FilterActions = { trash: true };
    const result = computeFilterActions(actions);
    expect(result.addLabelIds).toContain("TRASH");
    expect(result.removeLabelIds).toContain("INBOX");
  });

  it("stars (adds STARRED)", () => {
    const actions: FilterActions = { star: true };
    const result = computeFilterActions(actions);
    expect(result.addLabelIds).toContain("STARRED");
    expect(result.star).toBe(true);
  });

  it("marks as read", () => {
    const actions: FilterActions = { markRead: true };
    const result = computeFilterActions(actions);
    expect(result.markRead).toBe(true);
  });

  it("combines multiple actions", () => {
    const actions: FilterActions = {
      applyLabel: "Label_1",
      archive: true,
      star: true,
      markRead: true,
    };
    const result = computeFilterActions(actions);
    expect(result.addLabelIds).toContain("Label_1");
    expect(result.addLabelIds).toContain("STARRED");
    expect(result.removeLabelIds).toContain("INBOX");
    expect(result.markRead).toBe(true);
    expect(result.star).toBe(true);
  });
});

describe("applyFiltersToExistingMessages", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("applies matching filter to existing IMAP emails and moves folder when archive + applyLabel are set", async () => {
    mockGetFilters.mockResolvedValueOnce([
      {
        id: "f-1",
        account_id: "imap-1",
        name: "Invoices",
        is_enabled: 1,
        criteria_json: JSON.stringify({ subject: "invoice" }),
        actions_json: JSON.stringify({ applyLabel: "folder-Invoices", archive: true, markRead: true }),
        sort_order: 0,
        created_at: 1000,
      },
    ]);
    mockDbSelect.mockResolvedValueOnce([
      {
        thread_id: "t-match",
        from_name: "Billing",
        from_address: "billing@vendor.com",
        to_addresses: "me@example.com",
        subject: "Monthly Invoice #42",
        body_text: "Attached",
        body_html: null,
        has_attachments: 1,
      },
      {
        thread_id: "t-other",
        from_name: "Friend",
        from_address: "friend@example.com",
        to_addresses: "me@example.com",
        subject: "Lunch",
        body_text: "Hey",
        body_html: null,
        has_attachments: 0,
      },
    ]);
    mockGetAccount.mockResolvedValueOnce({ id: "imap-1", provider: "imap" });
    mockGetLabels.mockResolvedValueOnce([
      { id: "folder-Invoices", imap_folder_path: "INBOX.Invoices" },
    ]);

    const res = await applyFiltersToExistingMessages("imap-1", "f-1");
    expect(res.matchedThreads).toBe(1);
    expect(mockMoveThread).toHaveBeenCalledWith("imap-1", "t-match", [], "INBOX.Invoices");
    expect(mockMarkThreadRead).toHaveBeenCalledWith("imap-1", "t-match", [], true);
  });
});
