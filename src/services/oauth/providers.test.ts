import { describe, it, expect } from "vitest";
import {
  getOAuthProvider,
  getAllOAuthProviders,
  getMicrosoftProvider,
  THUNDERBIRD_MICROSOFT_CLIENT_ID,
  THUNDERBIRD_REDIRECT_URI,
} from "./providers";

describe("getOAuthProvider", () => {
  it("returns microsoft provider config with common endpoint and Thunderbird defaults", () => {
    const provider = getOAuthProvider("microsoft");
    expect(provider).not.toBeNull();
    expect(provider!.id).toBe("microsoft");
    expect(provider!.name).toBe("Microsoft");
    expect(provider!.authUrl).toBe(
      "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    );
    expect(provider!.tokenUrl).toBe(
      "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    );
    expect(provider!.scopes).toContain("https://outlook.office.com/IMAP.AccessAsUser.All");
    expect(provider!.scopes).toContain("https://outlook.office.com/SMTP.Send");
    expect(provider!.scopes).toContain("offline_access");
    expect(provider!.scopes).toContain("openid");
    expect(provider!.scopes).toContain("profile");
    expect(provider!.scopes).toContain("email");
    expect(provider!.userInfoUrl).toBeUndefined();
    expect(provider!.usePkce).toBe(true);
    expect(provider!.defaultClientId).toBe(THUNDERBIRD_MICROSOFT_CLIENT_ID);
    expect(provider!.webviewRedirectUri).toBe(THUNDERBIRD_REDIRECT_URI);
  });

  it("supports tenant-scoped microsoft provider IDs", () => {
    const provider = getOAuthProvider("microsoft:organizations");
    expect(provider).not.toBeNull();
    expect(provider!.authUrl).toBe(
      "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize",
    );
    expect(provider!.tokenUrl).toBe(
      "https://login.microsoftonline.com/organizations/oauth2/v2.0/token",
    );
  });

  it("builds custom tenant URLs via getMicrosoftProvider", () => {
    const provider = getMicrosoftProvider("contoso.onmicrosoft.com");
    expect(provider.authUrl).toContain("/contoso.onmicrosoft.com/oauth2/v2.0/authorize");
    expect(provider.tokenUrl).toContain("/contoso.onmicrosoft.com/oauth2/v2.0/token");
  });

  it("returns yahoo provider config", () => {
    const provider = getOAuthProvider("yahoo");
    expect(provider).not.toBeNull();
    expect(provider!.id).toBe("yahoo");
    expect(provider!.name).toBe("Yahoo");
    expect(provider!.authUrl).toContain("login.yahoo.com");
    expect(provider!.scopes).toContain("mail-r");
    expect(provider!.scopes).toContain("mail-w");
    expect(provider!.usePkce).toBe(true);
  });

  it("returns google provider config for Gmail IMAP/SMTP XOAUTH2", () => {
    const provider = getOAuthProvider("google");
    expect(provider).not.toBeNull();
    expect(provider!.id).toBe("google");
    expect(provider!.name).toBe("Google");
    expect(provider!.authUrl).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(provider!.tokenUrl).toBe("https://oauth2.googleapis.com/token");
    expect(provider!.scopes).toContain("https://mail.google.com/");
    expect(provider!.userInfoUrl).toBe("https://www.googleapis.com/oauth2/v3/userinfo");
    expect(provider!.usePkce).toBe(true);
  });

  it("returns null for unknown provider", () => {
    expect(getOAuthProvider("unknown")).toBeNull();
  });

  it("returns null for empty string", () => {
    expect(getOAuthProvider("")).toBeNull();
  });
});

describe("getAllOAuthProviders", () => {
  it("returns all registered providers", () => {
    const providers = getAllOAuthProviders();
    expect(providers.length).toBeGreaterThanOrEqual(3);
    const ids = providers.map((p) => p.id);
    expect(ids).toContain("google");
    expect(ids).toContain("microsoft");
    expect(ids).toContain("yahoo");
  });
});
