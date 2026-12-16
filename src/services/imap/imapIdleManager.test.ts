import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockListen = vi.fn();
const mockGetAccount = vi.fn();
const mockEnsureFreshToken = vi.fn();
const mockBuildImapConfig = vi.fn();
const mockImapStartIdle = vi.fn();
const mockImapStopIdle = vi.fn();

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => mockListen(...args),
}));

vi.mock("../db/accounts", () => ({
  getAccount: (...args: unknown[]) => mockGetAccount(...args),
}));

vi.mock("../oauth/oauthTokenManager", () => ({
  ensureFreshToken: (...args: unknown[]) => mockEnsureFreshToken(...args),
}));

vi.mock("./imapConfigBuilder", () => ({
  buildImapConfig: (...args: unknown[]) => mockBuildImapConfig(...args),
}));

vi.mock("./tauriCommands", () => ({
  imapStartIdle: (...args: unknown[]) => mockImapStartIdle(...args),
  imapStopIdle: (...args: unknown[]) => mockImapStopIdle(...args),
}));

import {
  startImapIdleListeners,
  startImapIdleForAccount,
  stopImapIdleListeners,
} from "./imapIdleManager";

describe("imapIdleManager", () => {
  let listeners: Map<string, (event: { payload: { account_id: string; folder: string } }) => void>;

  beforeEach(() => {
    vi.useFakeTimers();
    listeners = new Map();
    mockListen.mockReset().mockImplementation((eventName: string, cb: (event: { payload: { account_id: string; folder: string } }) => void) => {
      listeners.set(eventName, cb);
      return Promise.resolve(() => {
        listeners.delete(eventName);
      });
    });
    mockGetAccount.mockReset();
    mockEnsureFreshToken.mockReset().mockResolvedValue("oauth-token");
    mockBuildImapConfig.mockReset().mockImplementation((acc: { id: string }) => ({
      host: "imap.example.com",
      port: 993,
      security: "tls",
      email: `${acc.id}@example.com`,
      password: "secret",
      auth_method: "password",
    }));
    mockImapStartIdle.mockReset().mockResolvedValue(undefined);
    mockImapStopIdle.mockReset().mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await stopImapIdleListeners();
    vi.useRealTimers();
  });

  it("starts IDLE watchers only for synced IMAP accounts with hosts", async () => {
    mockGetAccount.mockImplementation(async (id: string) => {
      if (id === "imap-1") {
        return { id: "imap-1", provider: "imap", auth_method: "password", imap_host: "imap.hilo.com.vn", history_id: "imap-synced-1" };
      }
      if (id === "imap-initial") {
        return { id: "imap-initial", provider: "imap", auth_method: "oauth2", imap_host: "outlook.office365.com", history_id: null };
      }
      if (id === "gmail-1") {
        return { id: "gmail-1", provider: "gmail", auth_method: "oauth2", imap_host: null, history_id: "100" };
      }
      return null;
    });

    const onNewMail = vi.fn();
    await startImapIdleListeners(["imap-1", "imap-initial", "gmail-1"], onNewMail);

    expect(mockImapStartIdle).toHaveBeenCalledTimes(1);
    expect(mockImapStartIdle).toHaveBeenCalledWith("imap-1", expect.objectContaining({ host: "imap.example.com" }));
  });

  it("starts IDLE for an account after initial sync completes via startImapIdleForAccount", async () => {
    mockGetAccount.mockResolvedValue({
      id: "ms-1",
      provider: "imap",
      auth_method: "oauth2",
      imap_host: "outlook.office365.com",
      history_id: null,
    });

    const onNewMail = vi.fn();
    await startImapIdleListeners(["ms-1"], onNewMail);
    expect(mockImapStartIdle).not.toHaveBeenCalled();

    // Initial sync completes and sets history_id
    mockGetAccount.mockResolvedValue({
      id: "ms-1",
      provider: "imap",
      auth_method: "oauth2",
      imap_host: "outlook.office365.com",
      history_id: "imap-synced-999",
    });
    await startImapIdleForAccount("ms-1", onNewMail);
    expect(mockImapStartIdle).toHaveBeenCalledTimes(1);
    expect(mockImapStartIdle).toHaveBeenCalledWith("ms-1", expect.any(Object));
  });

  it("refreshes OAuth2 token when starting IDLE for OAuth2 IMAP accounts", async () => {
    mockGetAccount.mockResolvedValue({
      id: "imap-oauth",
      provider: "imap",
      auth_method: "oauth2",
      imap_host: "outlook.office365.com",
      history_id: "imap-synced-1",
    });

    await startImapIdleListeners(["imap-oauth"], vi.fn());

    expect(mockEnsureFreshToken).toHaveBeenCalledTimes(1);
    expect(mockBuildImapConfig).toHaveBeenCalledWith(expect.objectContaining({ id: "imap-oauth" }), "oauth-token");
  });

  it("debounces burst imap-idle-new-mail events before calling onNewMail", async () => {
    mockGetAccount.mockResolvedValue({
      id: "imap-1",
      provider: "imap",
      auth_method: "password",
      imap_host: "imap.hilo.com.vn",
      history_id: "imap-synced-1",
    });

    const onNewMail = vi.fn();
    await startImapIdleListeners(["imap-1"], onNewMail);

    const handler = listeners.get("imap-idle-new-mail");
    expect(handler).toBeDefined();

    // Burst of 3 unilateral server notifications
    handler!({ payload: { account_id: "imap-1", folder: "INBOX" } });
    handler!({ payload: { account_id: "imap-1", folder: "INBOX" } });
    handler!({ payload: { account_id: "imap-1", folder: "INBOX" } });

    expect(onNewMail).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1_000);
    expect(onNewMail).toHaveBeenCalledTimes(1);
    expect(onNewMail).toHaveBeenCalledWith("imap-1");
  });

  it("stops all active IDLE watchers on stopImapIdleListeners", async () => {
    mockGetAccount.mockResolvedValue({
      id: "imap-1",
      provider: "imap",
      auth_method: "password",
      imap_host: "imap.hilo.com.vn",
      history_id: "imap-synced-1",
    });

    await startImapIdleListeners(["imap-1"], vi.fn());
    await stopImapIdleListeners();

    expect(mockImapStopIdle).toHaveBeenCalledWith("imap-1");
  });
});
