import {
  getAccount,
  updateAccountTokens,
  updateAccountAllTokens,
  type DbAccount,
} from "../db/accounts";
import { getSetting, getSecureSetting } from "../db/settings";
import {
  DEFAULT_MICROSOFT_TENANT,
  THUNDERBIRD_MICROSOFT_CLIENT_ID,
  getMicrosoftProvider,
  getOAuthProvider,
} from "./providers";
import {
  refreshProviderToken,
  startProviderOAuthFlow,
  type ProviderUserInfo,
  type TokenResponse,
} from "./oauthFlow";
import { normalizeEmail } from "@/utils/emailUtils";

/** Buffer before expiry to trigger a refresh (5 minutes) */
const REFRESH_BUFFER_MS = 5 * 60 * 1000;

/** Per-account refresh mutex to prevent concurrent refresh races on rotating tokens */
const refreshLocks = new Map<string, Promise<string>>();

/**
 * Ensure the account has a fresh OAuth2 access token.
 * If the token is within 5 minutes of expiry, refresh it and update the DB.
 * Returns the current (or refreshed) access token.
 *
 * Only applies to IMAP accounts with auth_method "oauth2".
 * For Gmail API accounts, token refresh is handled by GmailClient.
 */
export async function ensureFreshToken(account: DbAccount): Promise<string> {
  if (account.auth_method !== "oauth2" || !account.oauth_provider) {
    // Not an OAuth IMAP account — return whatever password/token is stored
    return account.access_token ?? account.imap_password ?? "";
  }

  if (!account.access_token) {
    throw new Error(`OAuth account ${account.email} has no access token`);
  }
  if (!account.refresh_token) {
    throw new Error(`OAuth account ${account.email} has no refresh token`);
  }

  const now = Date.now();
  const expiresAt = (account.token_expires_at ?? 0) * 1000; // DB stores seconds

  if (expiresAt - now > REFRESH_BUFFER_MS) {
    // Token is still valid
    return account.access_token;
  }

  // Deduplicate concurrent refreshes for the same account
  const existingRefresh = refreshLocks.get(account.id);
  if (existingRefresh) {
    const token = await existingRefresh;
    account.access_token = token;
    return token;
  }

  const refreshPromise = (async (): Promise<string> => {
    const provider = getOAuthProvider(account.oauth_provider!);
    if (!provider) {
      throw new Error(`Unknown OAuth provider: ${account.oauth_provider}`);
    }

    const clientId = account.oauth_client_id || provider.defaultClientId;
    if (!clientId) {
      throw new Error(`OAuth account ${account.email} has no client ID`);
    }

    const tokens = await refreshProviderToken(
      provider,
      account.refresh_token!,
      clientId,
      account.oauth_client_secret ?? undefined,
    );

    const newExpiresAt = Math.floor(Date.now() / 1000) + tokens.expires_in;

    // Microsoft rotates refresh tokens; persist the new refresh token when returned
    if (tokens.refresh_token) {
      await updateAccountAllTokens(
        account.id,
        tokens.access_token,
        tokens.refresh_token,
        newExpiresAt,
      );
      account.refresh_token = tokens.refresh_token;
    } else {
      await updateAccountTokens(account.id, tokens.access_token, newExpiresAt);
    }

    // Update the in-memory account object so callers get the fresh token
    account.access_token = tokens.access_token;
    account.token_expires_at = newExpiresAt;

    return tokens.access_token;
  })().finally(() => {
    refreshLocks.delete(account.id);
  });

  refreshLocks.set(account.id, refreshPromise);
  return refreshPromise;
}

export interface MicrosoftSignInOptions {
  emailHint?: string;
  customClientId?: string;
  customClientSecret?: string;
  tenantId?: string;
}

export interface MicrosoftSignInResult {
  tokens: TokenResponse;
  userInfo: ProviderUserInfo;
  clientId: string;
  clientSecret: string | null;
  oauthProviderId: string;
  mode: "webview" | "loopback";
}

/**
 * Start Microsoft OAuth2 + PKCE sign-in (supporting both Thunderbird-style
 * zero-config WebView login and custom Azure App Registration loopback login).
 */
export async function startMicrosoftOAuthSignIn(
  options?: MicrosoftSignInOptions,
): Promise<MicrosoftSignInResult> {
  const savedClientId = (await getSetting("microsoft_client_id"))?.trim() || "";
  const savedClientSecret =
    (await getSecureSetting("microsoft_client_secret"))?.trim() || "";
  const savedTenantId = (await getSetting("microsoft_tenant_id"))?.trim() || "";

  const effectiveTenant =
    options?.tenantId?.trim() || savedTenantId || DEFAULT_MICROSOFT_TENANT;
  const customClientId = options?.customClientId?.trim() || savedClientId;
  const customClientSecret =
    options?.customClientSecret?.trim() || (options?.customClientId ? "" : savedClientSecret);

  const useCustomApp = Boolean(customClientId);
  const clientId = useCustomApp ? customClientId : THUNDERBIRD_MICROSOFT_CLIENT_ID;
  const clientSecret = useCustomApp && customClientSecret ? customClientSecret : undefined;
  const mode: "webview" | "loopback" = useCustomApp ? "loopback" : "webview";

  const provider = getMicrosoftProvider(effectiveTenant);
  const oauthProviderId =
    effectiveTenant === DEFAULT_MICROSOFT_TENANT
      ? "microsoft"
      : `microsoft:${effectiveTenant}`;

  const { tokens, userInfo } = await startProviderOAuthFlow(
    provider,
    clientId,
    clientSecret,
    {
      loginHint: options?.emailHint,
      mode,
    },
  );

  return {
    tokens,
    userInfo,
    clientId,
    clientSecret: clientSecret ?? null,
    oauthProviderId,
    mode,
  };
}

/**
 * Re-authorize an existing OAuth2 IMAP/SMTP account (Microsoft or Yahoo)
 * and persist the refreshed access + refresh tokens.
 */
export async function reauthorizeOAuthImapAccount(
  accountId: string,
): Promise<void> {
  const account = await getAccount(accountId);
  if (!account) {
    throw new Error(`Account ${accountId} not found`);
  }
  if (!account.oauth_provider) {
    throw new Error(`Account ${account.email} is not configured for OAuth2`);
  }

  const provider = getOAuthProvider(account.oauth_provider);
  if (!provider) {
    throw new Error(`Unknown OAuth provider: ${account.oauth_provider}`);
  }

  const clientId = account.oauth_client_id || provider.defaultClientId;
  if (!clientId) {
    throw new Error(`OAuth account ${account.email} has no client ID`);
  }

  const isThunderbirdWebview =
    Boolean(provider.webviewRedirectUri) &&
    clientId === provider.defaultClientId;

  const { tokens, userInfo } = await startProviderOAuthFlow(
    provider,
    clientId,
    account.oauth_client_secret ?? undefined,
    {
      loginHint: account.email,
      mode: isThunderbirdWebview ? "webview" : "loopback",
    },
  );

  if (
    userInfo.email &&
    normalizeEmail(userInfo.email) !== normalizeEmail(account.email)
  ) {
    throw new Error(
      `Signed in as ${userInfo.email}, but expected ${account.email}. Please sign in with the correct account.`,
    );
  }

  if (!tokens.refresh_token) {
    throw new Error("OAuth provider did not return a refresh token.");
  }

  const expiresAt = Math.floor(Date.now() / 1000) + tokens.expires_in;
  await updateAccountAllTokens(
    account.id,
    tokens.access_token,
    tokens.refresh_token,
    expiresAt,
  );
}
