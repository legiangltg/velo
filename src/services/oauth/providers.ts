export interface OAuthProviderConfig {
  id: string;
  name: string;
  authUrl: string;
  tokenUrl: string;
  scopes: string[];
  userInfoUrl?: string;
  /** Whether PKCE is required (Microsoft requires it, Yahoo supports it) */
  usePkce: boolean;
  /** Built-in public Client ID (Thunderbird-style zero-config OAuth) */
  defaultClientId?: string;
  /** Redirect URI used with the in-app WebView OAuth flow */
  webviewRedirectUri?: string;
}

/**
 * Mozilla Thunderbird's multi-tenant Microsoft Entra ID public client ID.
 * Used as the zero-config default (Thunderbird-style in-app WebView login
 * intercepting `https://localhost`) when no custom Azure App Client ID is set.
 */
export const THUNDERBIRD_MICROSOFT_CLIENT_ID =
  "9e5f94bc-e8a4-4e73-b8be-63364c29d753";
export const THUNDERBIRD_REDIRECT_URI = "https://localhost";
export const DEFAULT_MICROSOFT_TENANT = "common";

function buildMicrosoftUrls(tenant: string): { authUrl: string; tokenUrl: string } {
  const encodedTenant = encodeURIComponent(tenant.trim() || DEFAULT_MICROSOFT_TENANT);
  return {
    authUrl: `https://login.microsoftonline.com/${encodedTenant}/oauth2/v2.0/authorize`,
    tokenUrl: `https://login.microsoftonline.com/${encodedTenant}/oauth2/v2.0/token`,
  };
}

const microsoftBaseUrls = buildMicrosoftUrls(DEFAULT_MICROSOFT_TENANT);

const providers: Record<string, OAuthProviderConfig> = {
  google: {
    id: "google",
    name: "Google",
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scopes: [
      "https://mail.google.com/",
      "openid",
      "email",
      "profile",
    ],
    userInfoUrl: "https://www.googleapis.com/oauth2/v3/userinfo",
    usePkce: true,
  },
  microsoft: {
    id: "microsoft",
    name: "Microsoft",
    authUrl: microsoftBaseUrls.authUrl,
    tokenUrl: microsoftBaseUrls.tokenUrl,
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
    defaultClientId: THUNDERBIRD_MICROSOFT_CLIENT_ID,
    webviewRedirectUri: THUNDERBIRD_REDIRECT_URI,
  },
  yahoo: {
    id: "yahoo",
    name: "Yahoo",
    authUrl: "https://api.login.yahoo.com/oauth2/request_auth",
    tokenUrl: "https://api.login.yahoo.com/oauth2/get_token",
    scopes: ["mail-r", "mail-w", "openid", "sdps-r"],
    userInfoUrl: "https://api.login.yahoo.com/openid/v1/userinfo",
    usePkce: true,
  },
};

/**
 * Build a Microsoft Identity Platform OAuth config for a specific tenant
 * (`common`, `organizations`, `consumers`, or a specific Entra ID tenant GUID).
 */
export function getMicrosoftProvider(tenantId?: string | null): OAuthProviderConfig {
  const base = providers.microsoft!;
  const trimmed = tenantId?.trim();
  if (!trimmed || trimmed === DEFAULT_MICROSOFT_TENANT) {
    return base;
  }
  const urls = buildMicrosoftUrls(trimmed);
  return {
    ...base,
    authUrl: urls.authUrl,
    tokenUrl: urls.tokenUrl,
  };
}

export function getOAuthProvider(id: string): OAuthProviderConfig | null {
  if (id.startsWith("microsoft:")) {
    const tenant = id.slice("microsoft:".length);
    return getMicrosoftProvider(tenant);
  }
  return providers[id] ?? null;
}

export function getAllOAuthProviders(): OAuthProviderConfig[] {
  return Object.values(providers);
}
