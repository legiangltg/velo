import { describe, it, expect, vi, beforeEach } from "vitest";
import { deltaSync, syncPeriod } from "./sync";
import { GmailClient } from "./client";

// Mock all DB modules
vi.mock("../db/labels", () => ({
  upsertLabel: vi.fn(),
}));
vi.mock("../db/threads", () => ({
  upsertThread: vi.fn(),
  setThreadLabels: vi.fn(),
  getMutedThreadIds: vi.fn().mockResolvedValue(new Set()),
  getExistingThreadIds: vi.fn().mockResolvedValue(new Set()),
  recomputeThreadStats: vi.fn(),
}));
vi.mock("../db/messages", () => ({
  upsertMessage: vi.fn(),
}));
vi.mock("../db/attachments", () => ({
  upsertAttachment: vi.fn(),
}));
vi.mock("../db/accounts", () => ({
  updateAccountSyncState: vi.fn(),
}));
vi.mock("../db/settings", () => ({
  getSetting: vi.fn().mockResolvedValue(null),
}));
vi.mock("../db/threadCategories", () => ({
  getThreadCategoryWithManual: vi.fn().mockResolvedValue(null),
  setThreadCategory: vi.fn(),
  getThreadCategory: vi.fn().mockResolvedValue(null),
}));
vi.mock("../db/notificationVips", () => ({
  getVipSenders: vi.fn().mockResolvedValue(new Set()),
}));
vi.mock("@/services/categorization/ruleEngine", () => ({
  categorizeByRules: vi.fn().mockReturnValue("Primary"),
}));
vi.mock("../filters/filterEngine", () => ({
  applyFiltersToMessages: vi.fn(),
}));
vi.mock("@/services/ai/categorizationManager", () => ({
  categorizeNewThreads: vi.fn(),
}));
vi.mock("@/services/db/bundleRules", () => ({
  getBundleRule: vi.fn().mockResolvedValue(null),
  holdThread: vi.fn(),
  getNextDeliveryTime: vi.fn(),
}));
vi.mock("@/services/db/pendingOperations", () => ({
  getPendingOpsForResource: vi.fn().mockResolvedValue([]),
}));

const mockNotify = vi.fn();
const mockShouldNotify = vi.fn().mockReturnValue(true);
vi.mock("../notifications/notificationManager", () => ({
  queueNewEmailNotification: (...args: unknown[]) => mockNotify(...args),
  shouldNotifyForMessage: (...args: unknown[]) => mockShouldNotify(...args),
}));

// Mock parseGmailMessage
vi.mock("./messageParser", () => ({
  parseGmailMessage: (msg: { id: string; threadId: string; labelIds: string[] }) => ({
    id: msg.id,
    threadId: msg.threadId,
    labelIds: msg.labelIds ?? [],
    fromAddress: "sender@example.com",
    fromName: "Sender",
    toAddresses: "me@example.com",
    ccAddresses: "",
    bccAddresses: "",
    replyTo: "",
    subject: `Subject for ${msg.id}`,
    snippet: "snippet",
    date: "2024-01-01T00:00:00Z",
    isRead: !msg.labelIds?.includes("UNREAD"),
    isStarred: false,
    bodyHtml: "<p>test</p>",
    bodyText: "test",
    rawSize: 100,
    internalDate: "1704067200000",
    hasAttachments: false,
    attachments: [],
  }),
}));

function createMockClient(historyItems: unknown[]): GmailClient {
  return {
    getHistory: vi.fn().mockResolvedValue({
      history: historyItems,
      historyId: "200",
    }),
    getThread: vi.fn().mockImplementation((threadId: string) =>
      Promise.resolve({
        id: threadId,
        historyId: "200",
        messages: [
          {
            id: `msg-${threadId}`,
            threadId,
            labelIds: ["INBOX", "UNREAD"],
            snippet: "test",
            historyId: "200",
            internalDate: "1704067200000",
            payload: { partId: "", mimeType: "text/plain", filename: "", headers: [], body: { size: 0 } },
            sizeEstimate: 100,
          },
        ],
      }),
    ),
  } as unknown as GmailClient;
}

describe("deltaSync notifications", () => {
  beforeEach(() => {
    mockNotify.mockClear();
    mockShouldNotify.mockClear();
    mockShouldNotify.mockReturnValue(true);
  });

  it("sends notification for new unread inbox message", async () => {
    const client = createMockClient([
      {
        id: "100",
        messagesAdded: [
          {
            message: {
              id: "msg-thread-1",
              threadId: "thread-1",
              labelIds: ["INBOX", "UNREAD"],
            },
          },
        ],
      },
    ]);

    await deltaSync(client, "account-1", "99");

    expect(mockNotify).toHaveBeenCalledWith(
      "Sender",
      "Subject for msg-thread-1",
      "thread-1",
      "account-1",
      "sender@example.com",
    );
  });

  it("does not send notification for read messages", async () => {
    const client = createMockClient([
      {
        id: "100",
        messagesAdded: [
          {
            message: {
              id: "msg-thread-2",
              threadId: "thread-2",
              labelIds: ["INBOX"], // no UNREAD
            },
          },
        ],
      },
    ]);

    await deltaSync(client, "account-1", "99");

    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("does not send notification for sent messages", async () => {
    const client = createMockClient([
      {
        id: "100",
        messagesAdded: [
          {
            message: {
              id: "msg-thread-3",
              threadId: "thread-3",
              labelIds: ["SENT"],
            },
          },
        ],
      },
    ]);

    await deltaSync(client, "account-1", "99");

    expect(mockNotify).not.toHaveBeenCalled();
  });
});

describe("syncPeriod prioritization", () => {
  it("fetches missing threads before refreshing existing threads", async () => {
    const { getExistingThreadIds } = await import("../db/threads");
    vi.mocked(getExistingThreadIds).mockResolvedValue(new Set(["t-existing"]));

    const fetchOrder: string[] = [];
    const client = {
      listLabels: vi.fn().mockResolvedValue({ labels: [] }),
      listThreads: vi.fn().mockResolvedValue({
        threads: [{ id: "t-existing" }, { id: "t-missing-1" }, { id: "t-missing-2" }],
      }),
      getThread: vi.fn().mockImplementation(async (threadId: string) => {
        fetchOrder.push(threadId);
        return {
          id: threadId,
          historyId: "500",
          messages: [
            {
              id: `msg-${threadId}`,
              threadId,
              labelIds: ["INBOX"],
              snippet: "test",
              historyId: "500",
              internalDate: "1704067200000",
              payload: { partId: "", mimeType: "text/plain", filename: "", headers: [], body: { size: 0 } },
              sizeEstimate: 100,
            },
          ],
        };
      }),
    } as unknown as GmailClient;

    const start = new Date(2025, 2, 1);
    const end = new Date(2025, 3, 1);
    await syncPeriod(client, "account-1", start, end, "100");

    expect(client.listThreads).toHaveBeenCalledWith(
      expect.objectContaining({
        q: `after:${Math.floor(start.getTime() / 1000)} before:${Math.floor(end.getTime() / 1000)}`,
      }),
    );
    expect(fetchOrder.slice(0, 2)).toEqual(["t-missing-1", "t-missing-2"]);
    expect(fetchOrder[2]).toBe("t-existing");

    const { recomputeThreadStats } = await import("../db/threads");
    expect(recomputeThreadStats).toHaveBeenCalledWith("account-1", "t-missing-1");
    expect(recomputeThreadStats).toHaveBeenCalledWith("account-1", "t-missing-2");
    expect(recomputeThreadStats).toHaveBeenCalledWith("account-1", "t-existing");
  });
});
