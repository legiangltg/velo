import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock all dependencies before importing the module under test
vi.mock("./tokenManager", () => ({
  getGmailClient: vi.fn(),
}));
vi.mock("./sync", () => ({
  initialSync: vi.fn(),
  deltaSync: vi.fn(),
  syncPeriod: vi.fn(),
  syncMissingForLabel: vi.fn(),
}));
vi.mock("../db/accounts", () => ({
  getAccount: vi.fn(),
  clearAccountHistoryId: vi.fn(),
}));
vi.mock("../db/settings", () => ({
  getSetting: vi.fn().mockResolvedValue("365"),
}));
vi.mock("../db/threads", () => ({
  getThreadCountForAccount: vi.fn(),
  deleteAllThreadsForAccount: vi.fn(),
}));
vi.mock("../db/messages", () => ({
  deleteAllMessagesForAccount: vi.fn(),
}));
vi.mock("../imap/imapSync", () => ({
  imapInitialSync: vi.fn(),
  imapDeltaSync: vi.fn(),
  imapSyncPeriod: vi.fn(),
  imapSyncFolderMissing: vi.fn(),
}));
vi.mock("../db/folderSyncState", () => ({
  clearAllFolderSyncStates: vi.fn(),
}));
vi.mock("../oauth/oauthTokenManager", () => ({
  ensureFreshToken: vi.fn(),
}));
vi.mock("../calendar/providerFactory", () => ({
  hasCalendarSupport: vi.fn().mockResolvedValue(false),
  getCalendarProvider: vi.fn(),
}));
vi.mock("../db/calendars", () => ({
  getVisibleCalendars: vi.fn().mockResolvedValue([]),
  upsertCalendar: vi.fn(),
  updateCalendarSyncToken: vi.fn(),
}));
vi.mock("../db/calendarEvents", () => ({
  upsertCalendarEvent: vi.fn(),
  deleteEventByRemoteId: vi.fn(),
}));

// Import after mocks
import {
  syncAccount,
  startBackgroundSync,
  stopBackgroundSync,
  triggerSync,
  syncAccountPeriod,
  syncMissingForFolder,
  resolveSyncPeriodRange,
  onSyncStatus,
} from "./syncManager";
import { getAccount, type DbAccount } from "../db/accounts";
import { getSetting } from "../db/settings";
import { getGmailClient } from "./tokenManager";
import { initialSync, deltaSync, syncPeriod as gmailSyncPeriod, syncMissingForLabel } from "./sync";
import { imapSyncPeriod, imapSyncFolderMissing } from "../imap/imapSync";

const mockGetAccount = vi.mocked(getAccount);
const mockGetGmailClient = vi.mocked(getGmailClient);
const mockInitialSync = vi.mocked(initialSync);
const mockDeltaSync = vi.mocked(deltaSync);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function makeGmailAccount(id: string, historyId: string | null = null): DbAccount {
  const now = Math.floor(Date.now() / 1000);
  return {
    id,
    email: `${id}@gmail.com`,
    display_name: id,
    avatar_url: null,
    is_active: 1,
    provider: "gmail_api",
    history_id: historyId,
    refresh_token: "tok",
    access_token: "tok",
    token_expires_at: now + 3600,
    last_sync_at: null,
    created_at: now,
    updated_at: now,
    imap_host: null,
    imap_port: null,
    imap_security: null,
    smtp_host: null,
    smtp_port: null,
    smtp_security: null,
    auth_method: "oauth2",
    imap_password: null,
    oauth_provider: "google",
    oauth_client_id: "cid",
    oauth_client_secret: null,
    imap_username: null,
    caldav_url: null,
    caldav_username: null,
    caldav_password: null,
    caldav_principal_url: null,
    caldav_home_url: null,
    calendar_provider: null,
    accept_invalid_certs: 0,
  };
}

describe("syncManager", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stopBackgroundSync();
    mockGetGmailClient.mockResolvedValue(
      {} as ReturnType<typeof getGmailClient> extends Promise<infer T>
      ? T
      : never,
    );
    mockInitialSync.mockResolvedValue();
    mockDeltaSync.mockResolvedValue();
  });

  afterEach(() => {
    stopBackgroundSync();
  });

  describe("syncAccount", () => {
    it("runs initial sync for an account without history_id", async () => {
      mockGetAccount.mockResolvedValue(makeGmailAccount("a1"));

      await syncAccount("a1");

      expect(mockInitialSync).toHaveBeenCalledTimes(1);
      expect(mockDeltaSync).not.toHaveBeenCalled();
    });

    it("runs delta sync for an account with history_id", async () => {
      mockGetAccount.mockResolvedValue(makeGmailAccount("a1", "12345"));

      await syncAccount("a1");

      expect(mockDeltaSync).toHaveBeenCalledTimes(1);
      expect(mockInitialSync).not.toHaveBeenCalled();
    });

    it("queues a second account while sync is in progress", async () => {
      const a1 = makeGmailAccount("a1", "100");
      const a2 = makeGmailAccount("a2", "200");

      mockGetAccount.mockImplementation(async (id: string) => {
        if (id === "a1") return a1;
        if (id === "a2") return a2;
        return null;
      });

      // Make first sync slow
      const barrier = new Promise<void>((r) => {
        // Resolve after 50ms
        setTimeout(r, 50);
      });
      let firstCall = true;
      mockDeltaSync.mockImplementation(() => {
        if (firstCall) {
          firstCall = false;
          return barrier;
        }
        return Promise.resolve();
      });

      const first = syncAccount("a1");
      // a2 will be queued since a1 is in progress
      const second = syncAccount("a2");

      await first;
      await second;

      // Both accounts synced (a1 directly, a2 via queue drain)
      expect(mockDeltaSync).toHaveBeenCalledTimes(2);
    });
  });

  describe("startBackgroundSync", () => {
    it("triggers an immediate sync by default", async () => {
      mockGetAccount.mockResolvedValue(makeGmailAccount("a1", "100"));

      startBackgroundSync(["a1"]);

      // Wait for async sync chain to complete
      await wait(50);

      expect(mockDeltaSync).toHaveBeenCalledTimes(1);
    });

    it("skips immediate sync when skipImmediateSync is true", async () => {
      mockGetAccount.mockResolvedValue(makeGmailAccount("a1", "100"));

      startBackgroundSync(["a1"], true);

      // Wait — no sync should have fired (next interval is 15s away)
      await wait(50);

      expect(mockDeltaSync).not.toHaveBeenCalled();
      expect(mockGetAccount).not.toHaveBeenCalled();
    });
  });

  describe("new account sync priority", () => {
    it("new account syncs immediately when background sync skips immediate run", async () => {
      const existingAccount = makeGmailAccount("existing", "100");
      const newAccount = makeGmailAccount("new-acc");

      mockGetAccount.mockImplementation(async (id: string) => {
        if (id === "existing") return existingAccount;
        if (id === "new-acc") return newAccount;
        return null;
      });

      // Simulate the fix: sync new account first, then start background with skipImmediate
      const syncPromise = syncAccount("new-acc");
      startBackgroundSync(["existing", "new-acc"], true);

      await syncPromise;

      // The new account got an initial sync immediately
      expect(mockInitialSync).toHaveBeenCalledTimes(1);
      // No delta sync ran (background timer hasn't fired)
      expect(mockDeltaSync).not.toHaveBeenCalled();
    });

    it("without the fix, new account sync would be blocked by existing account sync", async () => {
      const existingAccount = makeGmailAccount("existing", "100");
      const newAccount = makeGmailAccount("new-acc");

      // Track the order of sync calls
      const syncOrder: string[] = [];

      mockGetAccount.mockImplementation(async (id: string) => {
        if (id === "existing") return existingAccount;
        if (id === "new-acc") return newAccount;
        return null;
      });

      mockDeltaSync.mockImplementation(async () => {
        syncOrder.push("delta-existing");
      });
      mockInitialSync.mockImplementation(async () => {
        syncOrder.push("initial-new");
      });

      // Old behavior: startBackgroundSync first (with immediate sync), then syncAccount
      // This would queue new-acc behind existing account's delta sync
      startBackgroundSync(["existing", "new-acc"]);

      // Wait for both to complete
      await wait(50);

      // existing account's delta sync ran BEFORE new account's initial sync
      expect(syncOrder).toEqual(["delta-existing", "initial-new"]);
    });
  });

  describe("triggerSync", () => {
    it("syncs all provided accounts", async () => {
      const a1 = makeGmailAccount("a1", "100");
      const a2 = makeGmailAccount("a2", "200");

      mockGetAccount.mockImplementation(async (id: string) => {
        if (id === "a1") return a1;
        if (id === "a2") return a2;
        return null;
      });

      await triggerSync(["a1", "a2"]);

      expect(mockDeltaSync).toHaveBeenCalledTimes(2);
    });
  });

  describe("error coercion", () => {
    it("propagates plain string errors from Tauri IPC (not 'Unknown error')", async () => {
      const account = makeGmailAccount("a1", "100");
      mockGetAccount.mockResolvedValue(account);
      // Tauri IPC rejects with a plain string, not an Error instance
      mockDeltaSync.mockRejectedValue("authentication failed for user@test.com");

      const errors: string[] = [];
      const unsub = onSyncStatus((_id, status, _progress, error) => {
        if (status === "error" && error) errors.push(error);
      });

      await syncAccount("a1");
      unsub();

      expect(errors).toHaveLength(1);
      expect(errors[0]).toBe("authentication failed for user@test.com");
      expect(errors[0]).not.toBe("Unknown error");
    });

    it("handles null/undefined errors gracefully", async () => {
      const account = makeGmailAccount("a1", "100");
      mockGetAccount.mockResolvedValue(account);
      mockDeltaSync.mockRejectedValue(null);

      const errors: string[] = [];
      const unsub = onSyncStatus((_id, status, _progress, error) => {
        if (status === "error" && error) errors.push(error);
      });

      await syncAccount("a1");
      unsub();

      expect(errors).toHaveLength(1);
      expect(errors[0]).toBe("Unknown error");
    });
  });

  describe("sync_period_days parsing", () => {
    it("passes 0 (All time) rather than falling back to 365 when sync_period_days is '0'", async () => {
      const account = makeGmailAccount("a1", null);
      mockGetAccount.mockResolvedValue(account);
      vi.mocked(getSetting).mockResolvedValueOnce("0");
      mockInitialSync.mockResolvedValue(undefined);

      await syncAccount("a1");

      expect(mockInitialSync).toHaveBeenCalledWith(
        expect.anything(),
        "a1",
        0,
        expect.any(Function),
        expect.any(AbortSignal),
      );
    });
  });

  describe("resolveSyncPeriodRange & syncAccountPeriod", () => {
    it("returns null when neither year nor month is set", () => {
      expect(resolveSyncPeriodRange(null, null)).toBeNull();
    });

    it("computes exact month bounds when year and month are set", () => {
      const range = resolveSyncPeriodRange(2025, 3)!;
      expect(range.label).toBe("2025-03");
      expect(range.startDate.getFullYear()).toBe(2025);
      expect(range.startDate.getMonth()).toBe(2);
      expect(range.startDate.getDate()).toBe(1);
      expect(range.endExclusiveDate.getFullYear()).toBe(2025);
      expect(range.endExclusiveDate.getMonth()).toBe(3);
      expect(range.endExclusiveDate.getDate()).toBe(1);
    });

    it("computes full year bounds when only year is set", () => {
      const range = resolveSyncPeriodRange(2024, null)!;
      expect(range.label).toBe("2024");
      expect(range.startDate.getFullYear()).toBe(2024);
      expect(range.startDate.getMonth()).toBe(0);
      expect(range.endExclusiveDate.getFullYear()).toBe(2025);
      expect(range.endExclusiveDate.getMonth()).toBe(0);
    });

    it("uses fallback year when only month is set", () => {
      const range = resolveSyncPeriodRange(null, 7, new Date(2026, 11, 9))!;
      expect(range.label).toBe("2026-07");
      expect(range.startDate.getFullYear()).toBe(2026);
      expect(range.startDate.getMonth()).toBe(6);
      expect(range.endExclusiveDate.getMonth()).toBe(7);
    });

    it("routes syncAccountPeriod to imapSyncPeriod for IMAP accounts", async () => {
      mockGetAccount.mockResolvedValue({
        ...makeGmailAccount("imap-1"),
        provider: "imap",
        auth_method: "password",
      });
      vi.mocked(imapSyncPeriod).mockResolvedValue({ messages: [] });
      const range = resolveSyncPeriodRange(2025, 5)!;

      await syncAccountPeriod("imap-1", range);

      expect(imapSyncPeriod).toHaveBeenCalledWith(
        "imap-1",
        range.startDate,
        range.endExclusiveDate,
        expect.any(Function),
        expect.any(AbortSignal),
      );
      expect(gmailSyncPeriod).not.toHaveBeenCalled();
    });

    it("routes syncAccountPeriod to gmailSyncPeriod for Gmail accounts", async () => {
      mockGetAccount.mockResolvedValue(makeGmailAccount("g-1", "900"));
      vi.mocked(gmailSyncPeriod).mockResolvedValue(undefined);
      const range = resolveSyncPeriodRange(2025, 5)!;

      await syncAccountPeriod("g-1", range);

      expect(gmailSyncPeriod).toHaveBeenCalledWith(
        expect.anything(),
        "g-1",
        range.startDate,
        range.endExclusiveDate,
        "900",
        expect.any(Function),
        expect.any(AbortSignal),
      );
      expect(imapSyncPeriod).not.toHaveBeenCalled();
    });

    it("routes syncMissingForFolder to IMAP or Gmail missing-sync handlers", async () => {
      mockGetAccount.mockResolvedValue({
        ...makeGmailAccount("imap-1"),
        provider: "imap",
        auth_method: "password",
      });
      vi.mocked(imapSyncFolderMissing).mockResolvedValue({ fetched: 5 });

      await syncMissingForFolder("imap-1", "INBOX");
      expect(imapSyncFolderMissing).toHaveBeenCalledWith(
        "imap-1",
        "INBOX",
        expect.any(Function),
        expect.any(AbortSignal),
      );

      mockGetAccount.mockResolvedValue(makeGmailAccount("g-1", "900"));
      vi.mocked(syncMissingForLabel).mockResolvedValue({ fetched: 3 });

      await syncMissingForFolder("g-1", "SENT");
      expect(syncMissingForLabel).toHaveBeenCalledWith(
        expect.anything(),
        "g-1",
        "SENT",
        "900",
        expect.any(Function),
        expect.any(AbortSignal),
      );
    });

    it("does not block a second account or single-folder missing sync behind a slow first account", async () => {
      const slowAccount = makeGmailAccount("slow-acc");
      const fastAccount = {
        ...makeGmailAccount("fast-acc"),
        provider: "imap",
        auth_method: "oauth2",
      };

      mockGetAccount.mockImplementation(async (id: string) => {
        if (id === "slow-acc") return slowAccount;
        if (id === "fast-acc") return fastAccount;
        return null;
      });

      let resolveSlow!: () => void;
      const slowBarrier = new Promise<void>((r) => {
        resolveSlow = r;
      });
      mockInitialSync.mockReturnValue(slowBarrier);
      vi.mocked(imapSyncFolderMissing).mockResolvedValue({ fetched: 1 });

      const slowPromise = syncAccount("slow-acc");
      await wait(10);

      // Single-folder missing sync on fast-acc should finish immediately without waiting for slow-acc
      await syncMissingForFolder("fast-acc", "Drafts");
      expect(imapSyncFolderMissing).toHaveBeenCalledWith(
        "fast-acc",
        "Drafts",
        expect.any(Function),
        expect.any(AbortSignal),
      );

      resolveSlow();
      await slowPromise;
    });

    it("triggers periodic background sync every 2 minutes", async () => {
      vi.useFakeTimers();
      try {
        mockGetAccount.mockResolvedValue(makeGmailAccount("a1", "100"));
        mockDeltaSync.mockResolvedValue(undefined);

        startBackgroundSync(["a1"], true);
        expect(mockDeltaSync).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(119_000);
        expect(mockDeltaSync).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1_000);
        expect(mockDeltaSync).toHaveBeenCalledTimes(1);
      } finally {
        stopBackgroundSync();
        vi.useRealTimers();
      }
    });
  });
});
