import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../db/accounts", () => ({
  getAccount: vi.fn(),
  updateAccountTokens: vi.fn(),
  updateAccountAllTokens: vi.fn(),
}));

vi.mock("../db/settings", () => ({
  getSetting: vi.fn().mockResolvedValue(null),
  getSecureSetting: vi.fn().mockResolvedValue(null),
}));

vi.mock("./providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./providers")>();
  return {
    ...actual,
    getOAuthProvider: vi.fn(),
  };
});

vi.mock("./oauthFlow", () => ({
  refreshProviderToken: vi.fn(),
  startProviderOAuthFlow: vi.fn(),
}));

import {
  ensureFreshToken,
  startMicrosoftOAuthSignIn,
} from "./oauthTokenManager";
import { updateAccountTokens, updateAccountAllTokens } from "../db/accounts";
import { getSetting } from "../db/settings";
import { getOAuthProvider, THUNDERBIRD_MICROSOFT_CLIENT_ID } from "./providers";
import { refreshProviderToken, startProviderOAuthFlow } from "./oauthFlow";
import { createMockDbAccount } from "../../test/mocks";

const oauthOverrides = {
  email: "user@outlook.com",
  display_name: "Test",
  access_token: "current-token",
  refresh_token: "refresh-token",
  token_expires_at: Math.floor(Date.now() / 1000) + 3600,
  imap_host: "outlook.office365.com",
  smtp_host: "smtp.office365.com",
  auth_method: "oauth2",
  oauth_provider: "microsoft",
  oauth_client_id: "client-id-123",
} as const;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ensureFreshToken", () => {
  it("returns existing token when not expired", async () => {
    const account = createMockDbAccount(oauthOverrides);
    const token = await ensureFreshToken(account);
    expect(token).toBe("current-token");
    expect(refreshProviderToken).not.toHaveBeenCalled();
  });

  it("returns password for non-oauth accounts", async () => {
    const account = createMockDbAccount({
      ...oauthOverrides,
      auth_method: "password",
      oauth_provider: null,
      access_token: null,
      imap_password: "my-password",
    });
    const token = await ensureFreshToken(account);
    expect(token).toBe("my-password");
    expect(refreshProviderToken).not.toHaveBeenCalled();
  });

  it("refreshes token when expired", async () => {
    const account = createMockDbAccount({
      ...oauthOverrides,
      token_expires_at: Math.floor(Date.now() / 1000) - 60, // expired
    });

    const mockProvider = { id: "microsoft", name: "Microsoft" };
    vi.mocked(getOAuthProvider).mockReturnValue(mockProvider as ReturnType<typeof getOAuthProvider>);
    vi.mocked(refreshProviderToken).mockResolvedValue({
      access_token: "new-token",
      expires_in: 3600,
      token_type: "Bearer",
    });

    const token = await ensureFreshToken(account);

    expect(token).toBe("new-token");
    expect(refreshProviderToken).toHaveBeenCalledWith(
      mockProvider,
      "refresh-token",
      "client-id-123",
      undefined,
    );
    expect(updateAccountTokens).toHaveBeenCalledWith(
      "acc-1",
      "new-token",
      expect.any(Number),
    );
  });

  it("refreshes token within 5-minute buffer", async () => {
    const account = createMockDbAccount({
      ...oauthOverrides,
      token_expires_at: Math.floor(Date.now() / 1000) + 120, // 2 minutes from now (within 5-min buffer)
    });

    const mockProvider = { id: "microsoft", name: "Microsoft" };
    vi.mocked(getOAuthProvider).mockReturnValue(mockProvider as ReturnType<typeof getOAuthProvider>);
    vi.mocked(refreshProviderToken).mockResolvedValue({
      access_token: "refreshed-token",
      expires_in: 3600,
      token_type: "Bearer",
    });

    const token = await ensureFreshToken(account);
    expect(token).toBe("refreshed-token");
  });

  it("throws when no access token", async () => {
    const account = createMockDbAccount({ ...oauthOverrides, access_token: null });
    await expect(ensureFreshToken(account)).rejects.toThrow("no access token");
  });

  it("throws when no refresh token", async () => {
    const account = createMockDbAccount({
      ...oauthOverrides,
      refresh_token: null,
      token_expires_at: Math.floor(Date.now() / 1000) - 60,
    });
    await expect(ensureFreshToken(account)).rejects.toThrow("no refresh token");
  });

  it("throws for unknown provider", async () => {
    const account = createMockDbAccount({
      ...oauthOverrides,
      oauth_provider: "unknown",
      token_expires_at: Math.floor(Date.now() / 1000) - 60,
    });
    vi.mocked(getOAuthProvider).mockReturnValue(null);
    await expect(ensureFreshToken(account)).rejects.toThrow("Unknown OAuth provider");
  });

  it("persists rotated refresh_token via updateAccountAllTokens", async () => {
    const account = createMockDbAccount({
      ...oauthOverrides,
      token_expires_at: Math.floor(Date.now() / 1000) - 60,
    });

    const mockProvider = { id: "microsoft", name: "Microsoft" };
    vi.mocked(getOAuthProvider).mockReturnValue(mockProvider as ReturnType<typeof getOAuthProvider>);
    vi.mocked(refreshProviderToken).mockResolvedValue({
      access_token: "new-access",
      refresh_token: "rotated-refresh",
      expires_in: 3600,
      token_type: "Bearer",
    });

    const token = await ensureFreshToken(account);
    expect(token).toBe("new-access");
    expect(updateAccountAllTokens).toHaveBeenCalledWith(
      "acc-1",
      "new-access",
      "rotated-refresh",
      expect.any(Number),
    );
    expect(account.refresh_token).toBe("rotated-refresh");
  });

  it("deduplicates concurrent refreshes for the same account", async () => {
    const account = createMockDbAccount({
      ...oauthOverrides,
      token_expires_at: Math.floor(Date.now() / 1000) - 60,
    });

    const mockProvider = { id: "microsoft", name: "Microsoft" };
    vi.mocked(getOAuthProvider).mockReturnValue(mockProvider as ReturnType<typeof getOAuthProvider>);
    vi.mocked(refreshProviderToken).mockResolvedValue({
      access_token: "deduped-token",
      refresh_token: "deduped-refresh",
      expires_in: 3600,
      token_type: "Bearer",
    });

    const [t1, t2] = await Promise.all([
      ensureFreshToken(account),
      ensureFreshToken(account),
    ]);

    expect(t1).toBe("deduped-token");
    expect(t2).toBe("deduped-token");
    expect(refreshProviderToken).toHaveBeenCalledTimes(1);
  });
});

describe("startMicrosoftOAuthSignIn", () => {
  it("defaults to Thunderbird-style webview login when no custom client ID is configured", async () => {
    vi.mocked(getSetting).mockResolvedValue(null);
    vi.mocked(startProviderOAuthFlow).mockResolvedValue({
      tokens: {
        access_token: "ms-tok",
        refresh_token: "ms-ref",
        expires_in: 3600,
        token_type: "Bearer",
      },
      userInfo: { email: "user@contoso.com", name: "User" },
    });

    const res = await startMicrosoftOAuthSignIn({ emailHint: "user@contoso.com" });

    expect(res.mode).toBe("webview");
    expect(res.clientId).toBe(THUNDERBIRD_MICROSOFT_CLIENT_ID);
    expect(res.oauthProviderId).toBe("microsoft");
    expect(startProviderOAuthFlow).toHaveBeenCalledWith(
      expect.objectContaining({ id: "microsoft" }),
      THUNDERBIRD_MICROSOFT_CLIENT_ID,
      undefined,
      { loginHint: "user@contoso.com", mode: "webview" },
    );
  });

  it("uses loopback mode when custom client ID and tenant ID are provided", async () => {
    vi.mocked(startProviderOAuthFlow).mockResolvedValue({
      tokens: {
        access_token: "ms-tok",
        refresh_token: "ms-ref",
        expires_in: 3600,
        token_type: "Bearer",
      },
      userInfo: { email: "user@contoso.com", name: "User" },
    });

    const res = await startMicrosoftOAuthSignIn({
      customClientId: "enterprise-client-id",
      tenantId: "organizations",
    });

    expect(res.mode).toBe("loopback");
    expect(res.clientId).toBe("enterprise-client-id");
    expect(res.oauthProviderId).toBe("microsoft:organizations");
    expect(startProviderOAuthFlow).toHaveBeenCalledWith(
      expect.objectContaining({
        authUrl: "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize",
      }),
      "enterprise-client-id",
      undefined,
      { loginHint: undefined, mode: "loopback" },
    );
  });
});
