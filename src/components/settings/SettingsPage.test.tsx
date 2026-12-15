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

vi.mock("@/services/gmail/tokenManager", () => ({
  removeClient: vi.fn(),
  reauthorizeAccount: vi.fn(),
}));

vi.mock("@/services/gmail/syncManager", () => ({
  triggerSync: vi.fn(),
  forceFullSync: vi.fn(),
  resyncAccount: vi.fn(),
}));

vi.mock("@/services/db/sendAsAliases", () => ({
  getAliasesForAccount: vi.fn().mockResolvedValue([]),
  setDefaultAlias: vi.fn(),
  mapDbAlias: vi.fn(),
}));

vi.mock("./SyncAuditSection", () => ({
  SyncAuditSection: () => null,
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
  getPendingOpsCount: vi.fn().mockResolvedValue(0),
  getFailedOpsCount: vi.fn().mockResolvedValue(0),
  retryFailedOperations: vi.fn(),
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
});
