import { useState } from "react";
import { Mail, Calendar, ShieldCheck, CheckCircle2, XCircle, Loader2 } from "lucide-react";
import { startOAuthFlow } from "@/services/gmail/auth";
import {
  insertAccount,
  insertOAuthImapAccount,
} from "@/services/db/accounts";
import { getClientId, getClientSecret } from "@/services/gmail/tokenManager";
import { startMicrosoftOAuthSignIn } from "@/services/oauth/oauthTokenManager";
import {
  discoverSettings,
  getExchangeOnlineSettings,
} from "@/services/imap/autoDiscovery";
import {
  imapTestConnection,
  smtpTestConnection,
} from "@/services/imap/tauriCommands";
import { useAccountStore } from "@/stores/accountStore";
import { Modal } from "@/components/ui/Modal";
import { SetupClientId } from "./SetupClientId";
import { AddImapAccount, type ImapPresetId } from "./AddImapAccount";
import { AddCalDavAccount } from "./AddCalDavAccount";
import { getCurrentUnixTimestamp } from "@/utils/timestamp";

interface AddAccountProps {
  onClose: () => void;
  onSuccess: () => void;
}

type View = "select-provider" | "gmail" | "microsoft" | "imap" | "caldav";

export function AddAccount({ onClose, onSuccess }: AddAccountProps) {
  const [view, setView] = useState<View>("select-provider");
  const [imapPreset, setImapPreset] = useState<ImapPresetId>("custom");
  const [status, setStatus] = useState<
    "idle" | "checking" | "authenticating" | "verifying" | "error"
  >("idle");
  const [error, setError] = useState<string | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);

  // Microsoft / Exchange Online state
  const [msEmailHint, setMsEmailHint] = useState("");
  const [msShowAdvanced, setMsShowAdvanced] = useState(false);
  const [msCustomClientId, setMsCustomClientId] = useState("");
  const [msCustomClientSecret, setMsCustomClientSecret] = useState("");
  const [msTenantId, setMsTenantId] = useState("");
  const [msVerifyStatus, setMsVerifyStatus] = useState<{
    imap?: "ok" | "fail";
    smtp?: "ok" | "fail";
  }>({});

  const addAccount = useAccountStore((s) => s.addAccount);
  const setActiveAccount = useAccountStore((s) => s.setActiveAccount);

  const handleAddGmailAccount = async () => {
    setStatus("checking");
    setError(null);

    try {
      const clientId = await getClientId();
      const clientSecret = await getClientSecret();
      setStatus("authenticating");

      const { tokens, userInfo } = await startOAuthFlow(clientId, clientSecret);

      const accountId = crypto.randomUUID();
      const expiresAt = getCurrentUnixTimestamp() + tokens.expires_in;

      await insertAccount({
        id: accountId,
        email: userInfo.email,
        displayName: userInfo.name,
        avatarUrl: userInfo.picture,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token ?? "",
        tokenExpiresAt: expiresAt,
      });

      addAccount({
        id: accountId,
        email: userInfo.email,
        displayName: userInfo.name,
        avatarUrl: userInfo.picture,
        isActive: true,
      });
      setActiveAccount(accountId);

      onSuccess();
    } catch (err) {
      console.error("Add account error:", err);
      const message =
        err instanceof Error ? err.message : String(err);
      if (message.includes("Client ID not configured")) {
        setNeedsSetup(true);
      } else {
        setError(message);
        setStatus("error");
      }
    }
  };

  const handleAddMicrosoftAccount = async () => {
    setStatus("authenticating");
    setError(null);
    setMsVerifyStatus({});

    try {
      const result = await startMicrosoftOAuthSignIn({
        emailHint: msEmailHint.trim() || undefined,
        customClientId: msCustomClientId.trim() || undefined,
        customClientSecret: msCustomClientSecret.trim() || undefined,
        tenantId: msTenantId.trim() || undefined,
      });

      const resolvedEmail = result.userInfo.email || msEmailHint.trim();
      if (!resolvedEmail || !resolvedEmail.includes("@")) {
        throw new Error(
          "Microsoft did not return an email address. Please enter your email address above and try again.",
        );
      }
      if (!result.tokens.refresh_token) {
        throw new Error(
          "Microsoft did not return a refresh token. Ensure offline_access permission is granted and try again.",
        );
      }

      // Use Exchange Online endpoints by default, or Outlook.com settings if discovered
      const discovered = discoverSettings(resolvedEmail);
      const serverSettings =
        discovered?.oauthProviderId === "microsoft"
          ? discovered.settings
          : getExchangeOnlineSettings();

      setStatus("verifying");

      // Verify IMAP & SMTP XOAUTH2 connectivity before saving
      await imapTestConnection({
        host: serverSettings.imapHost,
        port: serverSettings.imapPort,
        security: serverSettings.imapSecurity === "ssl" ? "tls" : serverSettings.imapSecurity,
        username: resolvedEmail,
        password: result.tokens.access_token,
        auth_method: "oauth2",
        accept_invalid_certs: false,
      });
      setMsVerifyStatus((prev) => ({ ...prev, imap: "ok" }));

      const smtpResult = await smtpTestConnection({
        host: serverSettings.smtpHost,
        port: serverSettings.smtpPort,
        security: serverSettings.smtpSecurity === "ssl" ? "tls" : serverSettings.smtpSecurity,
        username: resolvedEmail,
        password: result.tokens.access_token,
        auth_method: "oauth2",
        accept_invalid_certs: false,
      });
      if (!smtpResult.success) {
        setMsVerifyStatus({ imap: "ok", smtp: "fail" });
        throw new Error(`SMTP XOAUTH2 verification failed: ${smtpResult.message}`);
      }
      setMsVerifyStatus({ imap: "ok", smtp: "ok" });

      const accountId = crypto.randomUUID();
      const expiresAt = getCurrentUnixTimestamp() + result.tokens.expires_in;
      const displayName = result.userInfo.name || null;

      await insertOAuthImapAccount({
        id: accountId,
        email: resolvedEmail,
        displayName,
        avatarUrl: null,
        imapHost: serverSettings.imapHost,
        imapPort: serverSettings.imapPort,
        imapSecurity: serverSettings.imapSecurity,
        smtpHost: serverSettings.smtpHost,
        smtpPort: serverSettings.smtpPort,
        smtpSecurity: serverSettings.smtpSecurity,
        accessToken: result.tokens.access_token,
        refreshToken: result.tokens.refresh_token,
        tokenExpiresAt: expiresAt,
        oauthProvider: result.oauthProviderId,
        oauthClientId: result.clientId,
        oauthClientSecret: result.clientSecret,
        imapUsername: null,
        acceptInvalidCerts: false,
      });

      addAccount({
        id: accountId,
        email: resolvedEmail,
        displayName,
        avatarUrl: null,
        isActive: true,
        provider: "imap",
      });
      setActiveAccount(accountId);

      onSuccess();
    } catch (err) {
      console.error("Add Microsoft account error:", err);
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      setStatus("error");
    }
  };

  if (needsSetup) {
    return (
      <SetupClientId
        onComplete={() => {
          setNeedsSetup(false);
          setStatus("idle");
        }}
        onCancel={onClose}
        onUseGmailImap={() => {
          setNeedsSetup(false);
          setStatus("idle");
          setError(null);
          setImapPreset("gmail");
          setView("imap");
        }}
      />
    );
  }

  if (view === "caldav") {
    return (
      <AddCalDavAccount
        onClose={onClose}
        onSuccess={onSuccess}
        onBack={() => setView("select-provider")}
      />
    );
  }

  if (view === "imap") {
    return (
      <AddImapAccount
        onClose={onClose}
        onSuccess={onSuccess}
        onBack={() => setView("select-provider")}
        initialPreset={imapPreset}
      />
    );
  }

  if (view === "microsoft") {
    const busy = status === "authenticating" || status === "verifying";
    return (
      <Modal
        isOpen={true}
        onClose={onClose}
        title="Add Microsoft 365 / Exchange Online"
        width="w-full max-w-md"
      >
        <div className="p-4 space-y-4">
          <p className="text-text-secondary text-sm">
            Sign in with Microsoft using OAuth2 (XOAUTH2) for Exchange Online, Microsoft 365, or Outlook.com — no password stored.
          </p>

          <div>
            <label htmlFor="ms-email-hint" className="block text-xs font-medium text-text-secondary mb-1">
              Email Address (optional)
            </label>
            <input
              id="ms-email-hint"
              type="email"
              value={msEmailHint}
              onChange={(e) => setMsEmailHint(e.target.value)}
              placeholder="you@company.com or you@outlook.com"
              disabled={busy}
              className="w-full px-3 py-2 bg-bg-secondary border border-border-primary rounded-lg text-sm text-text-primary outline-none focus:border-accent transition-colors"
              autoFocus
            />
          </div>

          <button
            type="button"
            onClick={() => setMsShowAdvanced((v) => !v)}
            className="text-xs text-accent hover:text-accent-hover transition-colors"
          >
            {msShowAdvanced
              ? "Hide custom Azure App / Tenant settings"
              : "Advanced: Use custom Azure App / Tenant ID"}
          </button>

          {msShowAdvanced && (
            <div className="space-y-2.5 p-3 rounded-lg bg-bg-secondary border border-border-primary">
              <div>
                <label htmlFor="ms-tenant-id" className="block text-xs font-medium text-text-secondary mb-1">
                  Tenant ID (optional)
                </label>
                <input
                  id="ms-tenant-id"
                  type="text"
                  value={msTenantId}
                  onChange={(e) => setMsTenantId(e.target.value)}
                  placeholder="common (default), organizations, or Tenant GUID"
                  disabled={busy}
                  className="w-full px-3 py-1.5 bg-bg-primary border border-border-primary rounded-md text-xs text-text-primary outline-none focus:border-accent"
                />
              </div>
              <div>
                <label htmlFor="ms-client-id" className="block text-xs font-medium text-text-secondary mb-1">
                  Custom Azure Client ID (optional)
                </label>
                <input
                  id="ms-client-id"
                  type="text"
                  value={msCustomClientId}
                  onChange={(e) => setMsCustomClientId(e.target.value)}
                  placeholder="Leave blank for Thunderbird-style sign-in"
                  disabled={busy}
                  className="w-full px-3 py-1.5 bg-bg-primary border border-border-primary rounded-md text-xs text-text-primary outline-none focus:border-accent"
                />
              </div>
              <div>
                <label htmlFor="ms-client-secret" className="block text-xs font-medium text-text-secondary mb-1">
                  Client Secret (optional)
                </label>
                <input
                  id="ms-client-secret"
                  type="password"
                  value={msCustomClientSecret}
                  onChange={(e) => setMsCustomClientSecret(e.target.value)}
                  placeholder="Only for confidential web apps"
                  disabled={busy}
                  className="w-full px-3 py-1.5 bg-bg-primary border border-border-primary rounded-md text-xs text-text-primary outline-none focus:border-accent"
                />
              </div>
              <p className="text-[11px] text-text-tertiary">
                Custom Azure Apps must allow redirect URI{" "}
                <code className="text-accent">http://127.0.0.1:17248</code>.
              </p>
            </div>
          )}

          {error && (
            <div className="bg-danger/10 border border-danger/20 rounded-lg p-3 text-sm text-danger">
              {error}
            </div>
          )}

          {status === "authenticating" && (
            <div className="flex items-center gap-2 text-text-secondary text-sm py-2">
              <Loader2 className="w-4 h-4 animate-spin text-accent" />
              <span>Complete Microsoft sign-in in the popup window...</span>
            </div>
          )}

          {status === "verifying" && (
            <div className="space-y-1.5 text-xs text-text-secondary py-1">
              <div className="flex items-center gap-2">
                {msVerifyStatus.imap === "ok" ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-success" />
                ) : (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" />
                )}
                <span>Verifying Exchange Online IMAP (XOAUTH2)...</span>
              </div>
              <div className="flex items-center gap-2">
                {msVerifyStatus.smtp === "ok" ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-success" />
                ) : msVerifyStatus.smtp === "fail" ? (
                  <XCircle className="w-3.5 h-3.5 text-danger" />
                ) : msVerifyStatus.imap === "ok" ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" />
                ) : (
                  <div className="w-3.5 h-3.5" />
                )}
                <span>Verifying Exchange Online SMTP (XOAUTH2)...</span>
              </div>
            </div>
          )}

          <div className="flex gap-3 justify-between pt-2">
            <button
              onClick={() => {
                setView("select-provider");
                setStatus("idle");
                setError(null);
              }}
              disabled={busy}
              className="px-4 py-2 text-sm text-text-secondary hover:text-text-primary transition-colors disabled:opacity-50"
            >
              Back
            </button>
            <div className="flex gap-3">
              <button
                onClick={onClose}
                className="px-4 py-2 text-sm text-text-secondary hover:text-text-primary transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleAddMicrosoftAccount}
                disabled={busy}
                className="flex items-center gap-2 px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ShieldCheck className="w-4 h-4" />
                {status === "authenticating"
                  ? "Signing in..."
                  : status === "verifying"
                    ? "Connecting..."
                    : "Sign in with Microsoft"}
              </button>
            </div>
          </div>
        </div>
      </Modal>
    );
  }

  if (view === "gmail") {
    return (
      <Modal isOpen={true} onClose={onClose} title="Add Gmail Account" width="w-full max-w-md">
        <div className="p-4">
          <p className="text-text-secondary text-sm mb-4">
            Sign in with your Google account to connect it to Velo.
          </p>

          <button
            type="button"
            onClick={() => {
              setImapPreset("gmail");
              setView("imap");
              setStatus("idle");
              setError(null);
            }}
            className="mb-5 text-xs text-accent hover:underline"
          >
            Or connect Gmail via IMAP + App Password (no Client ID required)
          </button>

          {error && (
            <div className="bg-danger/10 border border-danger/20 rounded-lg p-3 mb-4 text-sm text-danger">
              {error}
            </div>
          )}

          {status === "authenticating" && (
            <div className="text-center py-4 text-text-secondary text-sm">
              <div className="mb-2">Waiting for Google sign-in...</div>
              <div className="text-xs text-text-tertiary">
                Complete the sign-in in your browser, then return here.
              </div>
            </div>
          )}

          <div className="flex gap-3 justify-between">
            <button
              onClick={() => {
                setView("select-provider");
                setStatus("idle");
                setError(null);
              }}
              className="px-4 py-2 text-sm text-text-secondary hover:text-text-primary transition-colors"
            >
              Back
            </button>
            <div className="flex gap-3">
              <button
                onClick={onClose}
                className="px-4 py-2 text-sm text-text-secondary hover:text-text-primary transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleAddGmailAccount}
                disabled={status === "authenticating" || status === "checking"}
                className="px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {status === "authenticating"
                  ? "Waiting..."
                  : status === "checking"
                    ? "Checking..."
                    : "Sign in with Google"}
              </button>
            </div>
          </div>
        </div>
      </Modal>
    );
  }

  // Provider selection view
  return (
    <Modal isOpen={true} onClose={onClose} title="Add Account" width="w-full max-w-md">
      <div className="p-4">
        <p className="text-text-secondary text-sm mb-4">
          Choose how you want to connect your email account.
        </p>

        <div className="space-y-3">
          <button
            onClick={() => setView("gmail")}
            className="w-full flex items-center gap-4 p-4 rounded-lg border border-border-primary bg-bg-secondary hover:bg-bg-hover transition-colors text-left group"
          >
            <div className="flex-shrink-0 w-10 h-10 rounded-lg bg-bg-tertiary flex items-center justify-center">
              <svg className="w-5 h-5" viewBox="0 0 24 24">
                <path
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
                  fill="#4285F4"
                />
                <path
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                  fill="#34A853"
                />
                <path
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                  fill="#FBBC05"
                />
                <path
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                  fill="#EA4335"
                />
              </svg>
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-text-primary group-hover:text-accent transition-colors">
                Google (Gmail)
              </div>
              <div className="text-xs text-text-tertiary mt-0.5">
                Connect via OAuth with full Gmail API support
              </div>
            </div>
          </button>

          <button
            onClick={() => setView("microsoft")}
            className="w-full flex items-center gap-4 p-4 rounded-lg border border-border-primary bg-bg-secondary hover:bg-bg-hover transition-colors text-left group"
          >
            <div className="flex-shrink-0 w-10 h-10 rounded-lg bg-bg-tertiary flex items-center justify-center">
              <svg className="w-5 h-5" viewBox="0 0 21 21">
                <rect x="1" y="1" width="9" height="9" fill="#F25022" />
                <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
                <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
                <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
              </svg>
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-text-primary group-hover:text-accent transition-colors">
                Microsoft 365 / Exchange Online
              </div>
              <div className="text-xs text-text-tertiary mt-0.5">
                Sign in with Microsoft OAuth2 (XOAUTH2 for Outlook &amp; work mail)
              </div>
            </div>
          </button>

          <button
            onClick={() => {
              setImapPreset("custom");
              setView("imap");
            }}
            className="w-full flex items-center gap-4 p-4 rounded-lg border border-border-primary bg-bg-secondary hover:bg-bg-hover transition-colors text-left group"
          >
            <div className="flex-shrink-0 w-10 h-10 rounded-lg bg-bg-tertiary flex items-center justify-center">
              <Mail className="w-5 h-5 text-text-secondary" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-text-primary group-hover:text-accent transition-colors">
                IMAP / SMTP
              </div>
              <div className="text-xs text-text-tertiary mt-0.5">
                Connect Gmail (App Password), Yahoo, iCloud, or any custom IMAP/SMTP server
              </div>
            </div>
          </button>

          <button
            onClick={() => setView("caldav")}
            className="w-full flex items-center gap-4 p-4 rounded-lg border border-border-primary bg-bg-secondary hover:bg-bg-hover transition-colors text-left group"
          >
            <div className="flex-shrink-0 w-10 h-10 rounded-lg bg-bg-tertiary flex items-center justify-center">
              <Calendar className="w-5 h-5 text-text-secondary" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-text-primary group-hover:text-accent transition-colors">
                CalDAV (Calendar Only)
              </div>
              <div className="text-xs text-text-tertiary mt-0.5">
                Connect iCloud, Fastmail, Nextcloud, or any CalDAV calendar server
              </div>
            </div>
          </button>
        </div>

        <div className="flex justify-end mt-4">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm text-text-secondary hover:text-text-primary transition-colors"
          >
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  );
}
