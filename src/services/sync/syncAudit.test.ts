import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../db/connection", () => ({
  getDb: vi.fn(),
}));
vi.mock("../db/accounts", () => ({
  getAccount: vi.fn(),
}));
vi.mock("../db/folderSyncState", () => ({
  getAllFolderSyncStates: vi.fn(() => []),
}));
vi.mock("../imap/imapConfigBuilder", () => ({
  buildImapConfig: vi.fn(() => ({ host: "imap.example.com" })),
}));
vi.mock("../imap/folderMapper", () => ({
  getSyncableFolders: vi.fn((f: unknown[]) => f),
}));
vi.mock("../imap/tauriCommands", () => ({
  imapListFolders: vi.fn(),
  imapSearchFolder: vi.fn(),
}));
vi.mock("../imap/imapSync", () => ({
  formatImapDate: vi.fn((d: Date) => d.toISOString().slice(0, 10)),
}));
vi.mock("../oauth/oauthTokenManager", () => ({
  ensureFreshToken: vi.fn(),
}));
vi.mock("../gmail/tokenManager", () => ({
  getGmailClient: vi.fn(),
}));

import { auditAccountSync } from "./syncAudit";
import { getDb } from "../db/connection";
import { getAccount } from "../db/accounts";
import { getAllFolderSyncStates } from "../db/folderSyncState";
import { imapListFolders, imapSearchFolder } from "../imap/tauriCommands";
import { getGmailClient } from "../gmail/tokenManager";
import { createMockImapAccount, createMockImapFolder } from "../../test/mocks";

describe("auditAccountSync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("compares IMAP server folder exists counts against local SQLite counts", async () => {
    vi.mocked(getAccount).mockResolvedValue(
      createMockImapAccount({ id: "acc-imap", email: "user@example.com" }) as never,
    );
    vi.mocked(imapListFolders).mockResolvedValue([
      createMockImapFolder({ path: "INBOX", raw_path: "INBOX", exists: 120 }),
      createMockImapFolder({ path: "Sent", raw_path: "Sent", exists: 40 }),
    ]);
    vi.mocked(getAllFolderSyncStates).mockResolvedValue([
      {
        account_id: "acc-imap",
        folder_path: "INBOX",
        uidvalidity: 1,
        last_uid: 100,
        modseq: null,
        last_sync_at: 1700000000,
      },
    ]);
    vi.mocked(getDb).mockResolvedValue({
      select: vi.fn().mockResolvedValue([
        { imap_folder: "INBOX", cnt: 100 },
        { imap_folder: "Sent", cnt: 40 },
      ]),
    } as never);

    const res = await auditAccountSync("acc-imap");

    expect(res.provider).toBe("imap");
    expect(res.totalServerMessages).toBe(160);
    expect(res.totalLocalMessages).toBe(140);
    expect(res.totalMissingMessages).toBe(20);
    expect(res.folders[0]).toMatchObject({
      key: "INBOX",
      serverMessages: 120,
      localMessages: 100,
      missingMessages: 20,
      lastSyncAt: 1700000000,
    });
    expect(res.folders[1]).toMatchObject({
      key: "Sent",
      serverMessages: 40,
      localMessages: 40,
      missingMessages: 0,
    });
  });

  it("compares Gmail profile & label totals against local SQLite counts", async () => {
    vi.mocked(getAccount).mockResolvedValue({
      ...createMockImapAccount({ id: "acc-gmail", email: "user@gmail.com" }),
      provider: "gmail_api",
      last_sync_at: 1700000500,
    } as never);

    const mockClient = {
      getProfile: vi.fn().mockResolvedValue({
        emailAddress: "user@gmail.com",
        messagesTotal: 500,
        threadsTotal: 250,
        historyId: "999",
      }),
      getLabel: vi.fn(async (id: string) => {
        if (id === "INBOX") return { id, name: "INBOX", messagesTotal: 200, threadsTotal: 100 };
        return { id, name: id, messagesTotal: 50, threadsTotal: 25 };
      }),
    };
    vi.mocked(getGmailClient).mockResolvedValue(mockClient as never);

    const mockSelect = vi
      .fn()
      .mockResolvedValueOnce([{ cnt: 450 }]) // total messages
      .mockResolvedValueOnce([{ cnt: 220 }]) // total threads
      .mockResolvedValueOnce([{ label_id: "INBOX", msg_cnt: 190, thread_cnt: 95 }]);
    vi.mocked(getDb).mockResolvedValue({ select: mockSelect } as never);

    const res = await auditAccountSync("acc-gmail");

    expect(res.provider).toBe("gmail_api");
    expect(res.totalServerMessages).toBe(500);
    expect(res.totalLocalMessages).toBe(450);
    expect(res.totalMissingMessages).toBe(50);
    expect(res.folders[0]).toMatchObject({
      key: "ALL",
      serverMessages: 500,
      localMessages: 450,
      missingMessages: 50,
    });
    expect(res.folders[1]).toMatchObject({
      key: "INBOX",
      serverMessages: 200,
      localMessages: 190,
      missingMessages: 10,
    });
  });

  it("filters IMAP server vs local comparison when year/month dateFilter is provided", async () => {
    vi.mocked(getAccount).mockResolvedValue(
      createMockImapAccount({ id: "acc-imap", email: "user@example.com" }) as never,
    );
    vi.mocked(imapListFolders).mockResolvedValue([
      createMockImapFolder({ path: "INBOX", raw_path: "INBOX", exists: 500 }),
      createMockImapFolder({ path: "Sent", raw_path: "Sent", exists: 200 }),
    ]);
    vi.mocked(imapSearchFolder)
      .mockResolvedValueOnce({ uids: [10, 11, 12], folder_status: { uidvalidity: 1, uidnext: 13, exists: 500, unseen: 0 } } as never)
      .mockResolvedValueOnce({ uids: [5, 6], folder_status: { uidvalidity: 1, uidnext: 7, exists: 200, unseen: 0 } } as never);
    vi.mocked(getDb).mockResolvedValue({
      select: vi.fn().mockResolvedValue([
        { imap_folder: "INBOX", cnt: 2 },
        { imap_folder: "Sent", cnt: 2 },
      ]),
    } as never);

    const res = await auditAccountSync("acc-imap", { year: 2025, month: 4 });

    expect(res.periodLabel).toBe("2025-04");
    expect(imapSearchFolder).toHaveBeenCalledTimes(2);
    expect(res.totalServerMessages).toBe(5);
    expect(res.totalLocalMessages).toBe(4);
    expect(res.totalMissingMessages).toBe(1);
    expect(res.folders[0]).toMatchObject({
      key: "INBOX",
      serverMessages: 3,
      localMessages: 2,
      missingMessages: 1,
    });
  });

  it("filters Gmail server vs local comparison when year/month dateFilter is provided", async () => {
    vi.mocked(getAccount).mockResolvedValue({
      ...createMockImapAccount({ id: "acc-gmail", email: "user@gmail.com" }),
      provider: "gmail_api",
      last_sync_at: 1700000500,
    } as never);

    const mockClient = {
      listThreads: vi.fn(async (params: { labelIds?: string[] }) => {
        if (!params.labelIds) return { resultSizeEstimate: 25 };
        if (params.labelIds[0] === "INBOX") return { resultSizeEstimate: 12 };
        return { resultSizeEstimate: 3 };
      }),
    };
    vi.mocked(getGmailClient).mockResolvedValue(mockClient as never);

    const mockSelect = vi
      .fn()
      .mockResolvedValueOnce([{ cnt: 20 }]) // total local threads in period
      .mockResolvedValueOnce([{ label_id: "INBOX", msg_cnt: 14, thread_cnt: 10 }]);
    vi.mocked(getDb).mockResolvedValue({ select: mockSelect } as never);

    const res = await auditAccountSync("acc-gmail", { year: 2025, month: null });

    expect(res.periodLabel).toBe("2025");
    expect(res.totalServerMessages).toBe(25);
    expect(res.totalLocalMessages).toBe(20);
    expect(res.totalMissingMessages).toBe(5);
    expect(res.folders[1]).toMatchObject({
      key: "INBOX",
      serverMessages: 12,
      localMessages: 10,
      missingMessages: 2,
    });
  });
});
