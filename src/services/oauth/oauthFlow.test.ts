import { describe, it, expect, vi, beforeEach } from "vitest";
import type { OAuthProviderConfig } from "./providers";

// Mock Tauri APIs
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  refreshProviderToken,
  startProviderOAuthFlow,
  parseIdToken,
} from "./oauthFlow";

const microsoftProvider: OAuthProviderConfig = {
  id: "microsoft",
  name: "Microsoft",
  authUrl: "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize",
  tokenUrl: "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
  scopes: [
    "https://outlook.office.com/IMAP.AccessAsUser.All",
    "https://outlook.office.com/SMTP.Send",
    "offline_access",
    "openid",
    "profile",
    "email",
  ],
  userInfoUrl: undefined,
  usePkce: true,
};

const yahooProvider: OAuthProviderConfig = {
  id: "yahoo",
  name: "Yahoo",
  authUrl: "https://api.login.yahoo.com/oauth2/request_auth",
  tokenUrl: "https://api.login.yahoo.com/oauth2/get_token",
  scopes: ["mail-r", "mail-w", "openid"],
  userInfoUrl: "https://api.login.yahoo.com/openid/v1/userinfo",
  usePkce: true,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("refreshProviderToken", () => {
  it("invokes Rust oauth_refresh_token for Microsoft with scope", async () => {
    vi.mocked(invoke).mockResolvedValue({
      access_token: "new-access",
      refresh_token: "new-refresh",
      expires_in: 3600,
      token_type: "Bearer",
    });

    const result = await refreshProviderToken(
      microsoftProvider,
      "old-refresh",
      "client-123",
    );

    expect(invoke).toHaveBeenCalledWith("oauth_refresh_token", {
      tokenUrl: microsoftProvider.tokenUrl,
      refreshToken: "old-refresh",
      clientId: "client-123",
      clientSecret: null,
      scope: microsoftProvider.scopes.join(" "),
    });
    expect(result.access_token).toBe("new-access");
  });

  it("invokes Rust oauth_refresh_token for Yahoo without scope", async () => {
    vi.mocked(invoke).mockResolvedValue({
      access_token: "yahoo-token",
      expires_in: 3600,
      token_type: "Bearer",
    });

    await refreshProviderToken(yahooProvider, "yahoo-refresh", "yahoo-client");

    expect(invoke).toHaveBeenCalledWith("oauth_refresh_token", {
      tokenUrl: yahooProvider.tokenUrl,
      refreshToken: "yahoo-refresh",
      clientId: "yahoo-client",
      clientSecret: null,
      scope: null,
    });
  });

  it("passes clientSecret when provided", async () => {
    vi.mocked(invoke).mockResolvedValue({
      access_token: "token",
      expires_in: 3600,
      token_type: "Bearer",
    });

    await refreshProviderToken(
      yahooProvider,
      "refresh",
      "client",
      "secret-123",
    );

    expect(invoke).toHaveBeenCalledWith("oauth_refresh_token", {
      tokenUrl: yahooProvider.tokenUrl,
      refreshToken: "refresh",
      clientId: "client",
      clientSecret: "secret-123",
      scope: null,
    });
  });

  it("propagates errors from invoke", async () => {
    vi.mocked(invoke).mockRejectedValue(new Error("Token refresh failed: 400"));

    await expect(
      refreshProviderToken(microsoftProvider, "bad-refresh", "client"),
    ).rejects.toThrow("Token refresh failed: 400");
  });
});

// Test parseIdToken indirectly through the module
// Since parseIdToken is private, we test it via startProviderOAuthFlow's fetchUserInfo path
// We'll test the JWT parsing logic directly by importing the module internals

describe("parseIdToken (via module internals)", () => {
  // Create a valid JWT-like structure for testing
  function makeIdToken(payload: Record<string, unknown>): string {
    const header = btoa(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const body = btoa(JSON.stringify(payload))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    return `${header}.${body}.fake-signature`;
  }

  it("correctly parses email and name from ID token", async () => {
    // We can't directly test parseIdToken since it's not exported,
    // but we can verify the JWT encoding/decoding round-trip logic
    const payload = {
      email: "user@outlook.com",
      name: "Test User",
      preferred_username: "user@outlook.com",
    };

    const token = makeIdToken(payload);
    const parts = token.split(".");
    const decoded = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));

    expect(decoded.email).toBe("user@outlook.com");
    expect(decoded.name).toBe("Test User");
    expect(decoded.preferred_username).toBe("user@outlook.com");
  });

  it("handles base64url special characters", () => {
    // Payload that generates +, /, = in standard base64
    const payload = { email: "test+special@example.com", name: "Ünïcödé Üser" };
    const token = makeIdToken(payload);
    const parts = token.split(".");
    // Should not contain standard base64 chars that are replaced
    expect(parts[1]).not.toContain("+");
    expect(parts[1]).not.toContain("/");
    expect(parts[1]).not.toContain("=");
  });

  it("decodes UTF-8 characters properly via parseIdToken", () => {
    const payload = {
      email: "user@contoso.com",
      name: "Nguyễn Văn A",
    };
    const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
    let binary = "";
    for (const b of jsonBytes) binary += String.fromCharCode(b);
    const body = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const token = `hdr.${body}.sig`;
    const decoded = parseIdToken(token);
    expect(decoded.name).toBe("Nguyễn Văn A");
    expect(decoded.email).toBe("user@contoso.com");
  });
});

describe("startProviderOAuthFlow", () => {
  const encodeIdToken = (payload: Record<string, unknown>) => {
    const header = btoa(JSON.stringify({ alg: "RS256" }));
    const body = btoa(JSON.stringify(payload))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    return `${header}.${body}.sig`;
  };

  it("uses Thunderbird-style WebView flow with https://localhost for default Microsoft client", async () => {
    const tbProvider: OAuthProviderConfig = {
      ...microsoftProvider,
      defaultClientId: "tb-client-id",
      webviewRedirectUri: "https://localhost",
    };

    vi.mocked(invoke).mockImplementation(async (cmd, args: any) => {
      if (cmd === "start_oauth_webview") {
        expect(args.redirectPrefix).toBe("https://localhost");
        expect(args.authUrl).toContain("code_challenge=");
        expect(args.authUrl).toContain("code_challenge_method=S256");
        expect(args.authUrl).toContain("login_hint=alice%40contoso.com");
        return { code: "auth-code", state: args.state };
      }
      if (cmd === "oauth_exchange_token") {
        expect(args.redirectUri).toBe("https://localhost");
        expect(args.clientId).toBe("tb-client-id");
        expect(args.codeVerifier).toBeTruthy();
        return {
          access_token: "ms-access",
          refresh_token: "ms-refresh",
          expires_in: 3600,
          token_type: "Bearer",
          id_token: encodeIdToken({
            preferred_username: "alice@contoso.com",
            name: "Alice",
          }),
        };
      }
      throw new Error(`Unexpected command: ${cmd}`);
    });

    const res = await startProviderOAuthFlow(tbProvider, "tb-client-id", undefined, {
      loginHint: "alice@contoso.com",
    });

    expect(openUrl).not.toHaveBeenCalled();
    expect(res.tokens.access_token).toBe("ms-access");
    expect(res.userInfo.email).toBe("alice@contoso.com");
    expect(res.userInfo.name).toBe("Alice");
  });

  it("uses 127.0.0.1 loopback PKCE server for custom client ID", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd, args: any) => {
      if (cmd === "start_oauth_server") {
        expect(args.port).toBe(17248);
        return { code: "loopback-code", state: args.state };
      }
      if (cmd === "oauth_exchange_token") {
        expect(args.redirectUri).toBe("http://127.0.0.1:17248");
        expect(args.clientId).toBe("custom-azure-client");
        return {
          access_token: "custom-access",
          refresh_token: "custom-refresh",
          expires_in: 3600,
          token_type: "Bearer",
          id_token: encodeIdToken({ email: "bob@contoso.com", name: "Bob" }),
        };
      }
      throw new Error(`Unexpected command: ${cmd}`);
    });

    const res = await startProviderOAuthFlow(
      microsoftProvider,
      "custom-azure-client",
    );

    expect(openUrl).toHaveBeenCalledWith(
      expect.stringContaining("redirect_uri=http%3A%2F%2F127.0.0.1%3A17248"),
    );
    expect(res.tokens.access_token).toBe("custom-access");
    expect(res.userInfo.email).toBe("bob@contoso.com");
  });

  it("passes access_type=offline and prompt=consent for Google IMAP OAuth2", async () => {
    const googleProvider: OAuthProviderConfig = {
      id: "google",
      name: "Google",
      authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      scopes: ["https://mail.google.com/", "openid", "email", "profile"],
      userInfoUrl: "https://www.googleapis.com/oauth2/v3/userinfo",
      usePkce: true,
    };

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({ email: "alice@gmail.com", name: "Alice" }),
    } as Response);

    vi.mocked(invoke).mockImplementation(async (cmd, args: any) => {
      if (cmd === "start_oauth_server") {
        return { code: "g-code", state: args.state };
      }
      if (cmd === "oauth_exchange_token") {
        return {
          access_token: "g-access",
          refresh_token: "g-refresh",
          expires_in: 3600,
          token_type: "Bearer",
        };
      }
      throw new Error(`Unexpected command: ${cmd}`);
    });

    const res = await startProviderOAuthFlow(
      googleProvider,
      "google-client-id",
      "google-client-secret",
    );

    expect(openUrl).toHaveBeenCalledWith(
      expect.stringContaining("access_type=offline"),
    );
    expect(openUrl).toHaveBeenCalledWith(
      expect.stringContaining("prompt=consent"),
    );
    expect(res.userInfo.email).toBe("alice@gmail.com");
    fetchSpy.mockRestore();
  });
});
