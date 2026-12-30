import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { DbAccount } from "@/services/db/accounts";

const mockGetAccount = vi.fn();
const mockUpdateAccountOAuthCredentials = vi.fn();
const mockGetSetting = vi.fn();
const mockSetSetting = vi.fn();
const mockGetSecureSetting = vi.fn();
const mockSetSecureSetting = vi.fn();
const mockSetActiveAccount = vi.fn();

let mockTab = "accounts";
let mockActiveAccountId: string | null = "acc-imap-pw";
let mockAccounts = [
  {
    id: "acc-imap-pw",
    email: "admin@hilo.com.vn",
    displayName: "Admin Hilo",
    avatarUrl: null,
    isActive: true,
    provider: "imap",
  },
  {
    id: "acc-google-oauth",
    email: "alice@gmail.com",
    displayName: "Alice Gmail",
    avatarUrl: null,
    isActive: true,
    provider: "imap",
  },
  {
    id: "acc-ms-oauth",
    email: "bob@contoso.com",
    displayName: "Bob M365",
    avatarUrl: null,
    isActive: true,
    provider: "imap",
  },
];

vi.mock("@tanstack/react-router", () => ({
  useParams: () => ({ tab: mockTab }),
}));

vi.mock("@/router/navigate", () => ({
  navigateToLabel: vi.fn(),
  navigateToSettings: vi.fn(),
}));

vi.mock("@/stores/accountStore", () => ({
  useAccountStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      accounts: mockAccounts,
      activeAccountId: mockActiveAccountId,
      setActiveAccount: mockSetActiveAccount,
      removeAccount: vi.fn(),
    }),
}));

vi.mock("@/services/db/accounts", () => ({
  deleteAccount: vi.fn(),
  getAccount: (...args: unknown[]) => mockGetAccount(...args),
  updateAccountOAuthCredentials: (...args: unknown[]) =>
    mockUpdateAccountOAuthCredentials(...args),
}));

vi.mock("@/services/db/settings", () => ({
  getSetting: (...args: unknown[]) => mockGetSetting(...args),
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
  getSecureSetting: (...args: unknown[]) => mockGetSecureSetting(...args),
  setSecureSetting: (...args: unknown[]) => mockSetSecureSetting(...args),
}));

vi.mock("@/services/db/connection", () => ({
  getDb: vi.fn(() =>
    Promise.resolve({
      select: vi.fn().mockResolvedValue([]),
      execute: vi.fn().mockResolvedValue({ rowsAffected: 0 }),
    }),
  ),
}));

vi.mock("@/services/gmail/tokenManager", () => ({
  removeClient: vi.fn(),
  reauthorizeAccount: vi.fn(),
}));

const mockTriggerSync = vi.fn();
const mockGetPendingOpsCount = vi.fn().mockResolvedValue(0);
const mockGetFailedOpsCount = vi.fn().mockResolvedValue(0);
const mockSyncAuditAccountId = vi.fn();

vi.mock("@/services/gmail/syncManager", () => ({
  triggerSync: (...args: unknown[]) => mockTriggerSync(...args),
  forceFullSync: vi.fn(),
  resyncAccount: vi.fn(),
}));

vi.mock("@/services/db/sendAsAliases", () => ({
  getAliasesForAccount: vi.fn().mockResolvedValue([]),
  setDefaultAlias: vi.fn(),
  mapDbAlias: vi.fn(),
}));

vi.mock("./SyncAuditSection", () => ({
  SyncAuditSection: ({ accountId }: { accountId?: string | null }) => {
    mockSyncAuditAccountId(accountId);
    return <div data-testid="sync-audit-section" data-account-id={accountId ?? ""} />;
  },
}));

vi.mock("./CalDavSettings", () => ({
  CalDavSettings: () => null,
}));

vi.mock("@/services/db/bundleRules", () => ({
  getBundleRules: vi.fn().mockResolvedValue([]),
  upsertBundleRule: vi.fn(),
}));

vi.mock("@/services/db/notificationVips", () => ({
  getAllVipSenders: vi.fn().mockResolvedValue([]),
  addVipSender: vi.fn(),
  removeVipSender: vi.fn(),
}));

vi.mock("@/services/attachments/cacheManager", () => ({
  getCacheSize: vi.fn().mockResolvedValue(0),
  clearCache: vi.fn(),
}));

vi.mock("@/services/db/pendingOperations", () => ({
  getPendingOpsCount: (...args: unknown[]) => mockGetPendingOpsCount(...args),
  getFailedOpsCount: (...args: unknown[]) => mockGetFailedOpsCount(...args),
  retryFailedOperations: vi.fn(),
  clearFailedOperations: vi.fn(),
}));

vi.mock("@/services/security/appLock", () => ({
  getAppLockConfig: vi.fn().mockResolvedValue({
    enabled: false,
    hasPin: false,
    windowsHelloEnabled: false,
    timeoutMinutes: 5,
  }),
  checkWindowsHelloAvailable: vi.fn().mockResolvedValue(false),
}));

vi.mock("@/services/security/dbLock", () => ({
  getDbStatus: vi.fn().mockResolvedValue({
    exists: true,
    isEncrypted: false,
    isUnlocked: true,
  }),
  setDatabasePassword: vi.fn().mockResolvedValue({
    exists: true,
    isEncrypted: true,
    isUnlocked: true,
  }),
  removeDatabasePassword: vi.fn().mockResolvedValue({
    exists: true,
    isEncrypted: false,
    isUnlocked: true,
  }),
  getDbStorageStats: vi.fn().mockResolvedValue({
    dbBytes: 1024 * 1024 * 50,
    walBytes: 0,
    shmBytes: 0,
    totalBytes: 1024 * 1024 * 50,
  }),
  compactDatabase: vi.fn().mockResolvedValue({
    dbBytes: 1024 * 1024 * 35,
    walBytes: 0,
    shmBytes: 0,
    totalBytes: 1024 * 1024 * 35,
  }),
}));

import { SettingsPage, getAccountOAuthKind } from "./SettingsPage";
import { useUIStore } from "@/stores/uiStore";

function makeDbAccount(overrides: Partial<DbAccount>): DbAccount {
  return {
    id: "acc-1",
    email: "user@example.com",
    display_name: "User",
    avatar_url: null,
    access_token: null,
    refresh_token: null,
    token_expires_at: null,
    history_id: null,
    last_sync_at: null,
    is_active: 1,
    created_at: 0,
    updated_at: 0,
    provider: "imap",
    imap_host: null,
    imap_port: null,
    imap_security: null,
    smtp_host: null,
    smtp_port: null,
    smtp_security: null,
    auth_method: "password",
    imap_password: null,
    oauth_provider: null,
    oauth_client_id: null,
    oauth_client_secret: null,
    imap_username: null,
    caldav_url: null,
    caldav_username: null,
    caldav_password: null,
    caldav_principal_url: null,
    caldav_home_url: null,
    calendar_provider: null,
    accept_invalid_certs: 0,
    ...overrides,
  };
}

describe("getAccountOAuthKind", () => {
  it("classifies Gmail API and Google/Microsoft/Yahoo OAuth2 accounts accurately", () => {
    expect(getAccountOAuthKind(null)).toBeNull();
    expect(getAccountOAuthKind(makeDbAccount({ provider: "caldav" }))).toBeNull();
    expect(getAccountOAuthKind(makeDbAccount({ provider: "gmail" }))).toBe("google");
    expect(
      getAccountOAuthKind(makeDbAccount({ provider: "imap", auth_method: "password" })),
    ).toBeNull();
    expect(
      getAccountOAuthKind(
        makeDbAccount({ provider: "imap", auth_method: "oauth2", oauth_provider: "google" }),
      ),
    ).toBe("google");
    expect(
      getAccountOAuthKind(
        makeDbAccount({ provider: "imap", auth_method: "oauth2", oauth_provider: "microsoft:common" }),
      ),
    ).toBe("microsoft");
    expect(
      getAccountOAuthKind(
        makeDbAccount({ provider: "imap", auth_method: "oauth2", oauth_provider: "yahoo" }),
      ),
    ).toBe("yahoo");
  });
});

describe("SettingsPage Accounts OAuth visibility per account", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTab = "accounts";
    useUIStore.getState().setLanguage("en");
    mockGetAccount.mockResolvedValue(null);
    mockGetSetting.mockResolvedValue(null);
    mockGetSecureSetting.mockResolvedValue(null);
  });

  it("hides Google and Microsoft OAuth sections for plain IMAP password accounts", async () => {
    mockActiveAccountId = "acc-imap-pw";
    mockGetAccount.mockResolvedValue(
      makeDbAccount({
        id: "acc-imap-pw",
        email: "admin@hilo.com.vn",
        provider: "imap",
        auth_method: "password",
      }),
    );

    render(<SettingsPage />);

    await vi.waitFor(() => {
      expect(mockGetAccount).toHaveBeenCalledWith("acc-imap-pw");
    });

    expect(screen.queryByText(/Google API/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Microsoft \/ Exchange Online OAuth/)).not.toBeInTheDocument();
  });

  it("shows only Google API with account Client ID/Secret and toggles secret visibility for Google OAuth accounts", async () => {
    mockActiveAccountId = "acc-google-oauth";
    mockGetAccount.mockResolvedValue(
      makeDbAccount({
        id: "acc-google-oauth",
        email: "alice@gmail.com",
        provider: "imap",
        auth_method: "oauth2",
        oauth_provider: "google",
        oauth_client_id: "g-client-123",
        oauth_client_secret: "g-secret-456",
      }),
    );

    render(<SettingsPage />);

    await vi.waitFor(() => {
      expect(screen.getByText(/Google API — alice@gmail\.com/)).toBeInTheDocument();
    });

    expect(screen.queryByText(/Microsoft \/ Exchange Online OAuth/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Client ID")).toHaveValue("g-client-123");

    const secretInput = screen.getByLabelText("Client Secret") as HTMLInputElement;
    expect(secretInput.value).toBe("g-secret-456");
    expect(secretInput.type).toBe("password");

    fireEvent.click(screen.getByRole("button", { name: "Show Client Secret" }));
    expect(secretInput.type).toBe("text");
  });

  it("shows only Microsoft OAuth section when a Microsoft OAuth2 account is selected", async () => {
    mockActiveAccountId = "acc-ms-oauth";
    mockGetAccount.mockResolvedValue(
      makeDbAccount({
        id: "acc-ms-oauth",
        email: "bob@contoso.com",
        provider: "imap",
        auth_method: "oauth2",
        oauth_provider: "microsoft:my-tenant",
        oauth_client_id: "ms-custom-id",
        oauth_client_secret: "ms-secret",
      }),
    );

    render(<SettingsPage />);

    await vi.waitFor(() => {
      expect(
        screen.getByText(/Microsoft \/ Exchange Online OAuth — bob@contoso\.com/),
      ).toBeInTheDocument();
    });

    expect(screen.queryByText(/Google API/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Client ID (optional)")).toHaveValue("ms-custom-id");
    expect(screen.getByLabelText("Tenant ID (optional)")).toHaveValue("my-tenant");
  });

  it("allows switching UI language to Vietnamese in General settings", () => {
    mockTab = "general";
    mockGetAccount.mockResolvedValue(null);

    render(<SettingsPage />);

    const langSelect = screen.getByLabelText("Language") as HTMLSelectElement;
    expect(langSelect.value).toBe("en");

    fireEvent.change(langSelect, { target: { value: "vi" } });

    expect(useUIStore.getState().language).toBe("vi");
    expect(screen.getByText("Cài đặt")).toBeInTheDocument();
    expect(screen.getByLabelText("Ngôn ngữ")).toHaveValue("vi");
  });

  it("scopes Calendar (CalDAV) section to the selected IMAP/CalDAV account and hides it for Gmail", async () => {
    mockActiveAccountId = "acc-imap-1";
    mockGetAccount.mockResolvedValue(
      makeDbAccount({
        id: "acc-imap-1",
        email: "imap@company.com",
        provider: "imap",
        auth_method: "password",
      }),
    );

    const { rerender } = render(<SettingsPage />);

    await vi.waitFor(() => {
      expect(screen.getByText(/Calendar \(CalDAV\) — imap@company\.com/)).toBeInTheDocument();
    });

    mockActiveAccountId = "acc-gmail-1";
    mockGetAccount.mockResolvedValue(
      makeDbAccount({
        id: "acc-gmail-1",
        email: "alice@gmail.com",
        provider: "gmail",
      }),
    );

    rerender(<SettingsPage />);

    await vi.waitFor(() => {
      expect(screen.getByText(/Google API — alice@gmail\.com/)).toBeInTheDocument();
    });
    expect(screen.queryByText(/Calendar \(CalDAV\)/)).not.toBeInTheDocument();
  });

  it("allows editing custom Model, Base URL, and API Key in AI settings and saving them", async () => {
    mockTab = "ai";
    mockGetSetting.mockResolvedValue(null);
    mockGetSecureSetting.mockResolvedValue(null);

    render(<SettingsPage />);

    const modelInput = await screen.findByLabelText("Model");
    const baseUrlInput = screen.getByLabelText("Base URL");
    const apiKeyInput = screen.getByLabelText("Anthropic API Key");

    fireEvent.change(modelInput, { target: { value: "claude-sonnet-4-5" } });
    fireEvent.change(baseUrlInput, { target: { value: "https://proxy.example.com/v1" } });
    fireEvent.change(apiKeyInput, { target: { value: "sk-custom-key" } });

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => {
      expect(mockSetSetting).toHaveBeenCalledWith("claude_model", "claude-sonnet-4-5");
      expect(mockSetSetting).toHaveBeenCalledWith("claude_base_url", "https://proxy.example.com/v1");
      expect(mockSetSecureSetting).toHaveBeenCalledWith("claude_api_key", "sk-custom-key");
    });
  });

  it("renders separate Quick Replies toggles for received (on by default) and sent (off by default) emails", async () => {
    mockTab = "ai";
    useUIStore.getState().setLanguage("en");
    mockGetSetting.mockResolvedValue(null);
    mockGetSecureSetting.mockResolvedValue(null);

    render(<SettingsPage />);

    const receivedSwitch = await screen.findByRole("switch", {
      name: "Quick replies for received emails",
    });
    const sentSwitch = screen.getByRole("switch", {
      name: "Quick replies for sent emails",
    });

    expect(receivedSwitch).toHaveAttribute("aria-checked", "true");
    expect(sentSwitch).toHaveAttribute("aria-checked", "false");

    fireEvent.click(receivedSwitch);
    await vi.waitFor(() => {
      expect(mockSetSetting).toHaveBeenCalledWith("ai_quick_replies_received", "false");
    });

    fireEvent.click(sentSwitch);
    await vi.waitFor(() => {
      expect(mockSetSetting).toHaveBeenCalledWith("ai_quick_replies_sent", "true");
    });
  });

  it("scopes Sync, Sync Period, SyncAuditSection, and SyncOfflineSection to the selected account", async () => {
    mockTab = "accounts";
    mockActiveAccountId = "acc-google-oauth";
    useUIStore.getState().setLanguage("en");
    mockGetAccount.mockResolvedValue(
      makeDbAccount({
        id: "acc-google-oauth",
        email: "alice@gmail.com",
        provider: "gmail",
      }),
    );
    mockGetSetting.mockImplementation(async (key: string) => {
      if (key === "sync_period_days_acc-google-oauth") return "90";
      return null;
    });

    render(<SettingsPage />);

    await vi.waitFor(() => {
      expect(screen.getByText(/Sync — alice@gmail\.com/)).toBeInTheDocument();
      expect(screen.getByText(/Sync Period — alice@gmail\.com/)).toBeInTheDocument();
      expect(screen.getByText(/Sync & Offline — alice@gmail\.com/)).toBeInTheDocument();
      expect(mockSyncAuditAccountId).toHaveBeenCalledWith("acc-google-oauth");
      expect(mockGetPendingOpsCount).toHaveBeenCalledWith("acc-google-oauth");
      expect(mockGetFailedOpsCount).toHaveBeenCalledWith("acc-google-oauth");
      expect((screen.getByLabelText("Sync emails from") as HTMLSelectElement).value).toBe("90");
    });

    // Manual Sync targets only the selected account
    fireEvent.click(screen.getByRole("button", { name: "Sync Now" }));
    await vi.waitFor(() => {
      expect(mockTriggerSync).toHaveBeenCalledWith(["acc-google-oauth"]);
    });

    // Changing sync period persists per-account setting
    const select = screen.getByLabelText("Sync emails from") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "0" } });
    await vi.waitFor(() => {
      expect(mockSetSetting).toHaveBeenCalledWith("sync_period_days_acc-google-oauth", "0");
    });
  });

  it("offers 5 GB and 10 GB attachment cache size options in General settings", async () => {
    mockTab = "general";
    mockGetAccount.mockResolvedValue(null);

    render(<SettingsPage />);

    const option5Gb = await screen.findByRole("option", { name: "5 GB" });
    const option10Gb = await screen.findByRole("option", { name: "10 GB" });
    expect((option5Gb as HTMLOptionElement).value).toBe("5000");
    expect((option10Gb as HTMLOptionElement).value).toBe("10000");

    const select = option5Gb.closest("select") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "10000" } });
    await vi.waitFor(() => {
      expect(mockSetSetting).toHaveBeenCalledWith("attachment_cache_max_mb", "10000");
    });
  });

  it("filters settings tabs and jumps to first matching tab via search box", async () => {
    mockTab = "general";
    mockGetAccount.mockResolvedValue(null);
    const { navigateToSettings } = await import("@/router/navigate");

    render(<SettingsPage />);

    const searchInput = await screen.findByPlaceholderText("Search settings...");
    fireEvent.change(searchInput, { target: { value: "ollama" } });

    expect(navigateToSettings).toHaveBeenCalledWith("ai");
    expect(screen.getByRole("button", { name: "AI" })).toBeInTheDocument();
  });

  it("sets and validates a database password in General settings", async () => {
    mockTab = "general";
    mockGetAccount.mockResolvedValue(null);
    const { setDatabasePassword } = await import("@/services/security/dbLock");

    render(<SettingsPage />);

    const setBtn = await screen.findByRole("button", { name: "Set database password" });
    fireEvent.click(setBtn);

    const newPwInput = screen.getByLabelText("New password (min 4 characters)");
    const confirmInput = screen.getByLabelText("Confirm new password");

    fireEvent.change(newPwInput, { target: { value: "secret123" } });
    fireEvent.change(confirmInput, { target: { value: "secret123" } });
    fireEvent.click(screen.getByRole("button", { name: "Save password" }));

    await vi.waitFor(() => {
      expect(setDatabasePassword).toHaveBeenCalledWith(null, "secret123");
      expect(screen.getByText("Database password updated.")).toBeInTheDocument();
    });
  });

  it("displays database disk usage and compacts database in General Storage settings", async () => {
    mockTab = "general";
    mockGetAccount.mockResolvedValue(null);
    const { compactDatabase } = await import("@/services/security/dbLock");

    render(<SettingsPage />);

    expect(await screen.findByText("50.0 MB used on disk")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Compact DB" }));

    await vi.waitFor(() => {
      expect(compactDatabase).toHaveBeenCalled();
      expect(screen.getByText("35.0 MB used on disk")).toBeInTheDocument();
      expect(screen.getByText("Database compacted.")).toBeInTheDocument();
    });
  });
});
