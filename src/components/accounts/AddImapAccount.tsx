import { useState, useCallback, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  XCircle,
  Loader2,
  Server,
  Mail,
  Send,
  ShieldCheck,
  KeyRound,
  ChevronDown,
} from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { insertImapAccount, insertOAuthImapAccount } from "@/services/db/accounts";
import { getSetting, setSetting, getSecureSetting, setSecureSetting } from "@/services/db/settings";
import { useAccountStore } from "@/stores/accountStore";
import {
  discoverSettings,
  getDefaultImapPort,
  getDefaultSmtpPort,
  getExchangeOnlineSettings,
  type SecurityType,
} from "@/services/imap/autoDiscovery";
import { getOAuthProvider } from "@/services/oauth/providers";
import { startProviderOAuthFlow } from "@/services/oauth/oauthFlow";
import { startMicrosoftOAuthSignIn } from "@/services/oauth/oauthTokenManager";

export type ImapPresetId = "gmail" | "outlook" | "yahoo" | "icloud" | "custom";

interface AddImapAccountProps {
  onClose: () => void;
  onSuccess: () => void;
  onBack: () => void;
  initialPreset?: ImapPresetId;
}

type Step = "basic" | "imap" | "smtp" | "test";
type AuthMode = "password" | "oauth2";

interface ImapPresetConfig {
  id: ImapPresetId;
  label: string;
  imapHost?: string;
  imapPort?: number;
  imapSecurity?: SecurityType;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecurity?: SecurityType;
  authMode?: AuthMode;
  authMethods?: AuthMode[];
  oauthProvider?: string | null;
}

const IMAP_PRESETS: ImapPresetConfig[] = [
  {
    id: "gmail",
    label: "Gmail",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    imapSecurity: "ssl",
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpSecurity: "ssl",
    authMode: "password",
    authMethods: ["password", "oauth2"],
    oauthProvider: "google",
  },
  {
    id: "outlook",
    label: "Outlook / 365",
    imapHost: "outlook.office365.com",
    imapPort: 993,
    imapSecurity: "ssl",
    smtpHost: "smtp.office365.com",
    smtpPort: 587,
    smtpSecurity: "starttls",
    authMode: "oauth2",
    authMethods: ["oauth2", "password"],
    oauthProvider: "microsoft",
  },
  {
    id: "yahoo",
    label: "Yahoo",
    imapHost: "imap.mail.yahoo.com",
    imapPort: 993,
    imapSecurity: "ssl",
    smtpHost: "smtp.mail.yahoo.com",
    smtpPort: 465,
    smtpSecurity: "ssl",
    authMode: "password",
    authMethods: ["password", "oauth2"],
    oauthProvider: "yahoo",
  },
  {
    id: "icloud",
    label: "iCloud",
    imapHost: "imap.mail.me.com",
    imapPort: 993,
    imapSecurity: "ssl",
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    smtpSecurity: "starttls",
    authMode: "password",
    authMethods: ["password"],
    oauthProvider: null,
  },
  { id: "custom", label: "Custom", authMethods: ["password", "oauth2"] },
];

interface FormState {
  email: string;
  displayName: string;
  imapUsername: string;
  imapHost: string;
  imapPort: number;
  imapSecurity: SecurityType;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: SecurityType;
  password: string;
  smtpPassword: string;
  samePassword: boolean;
  acceptInvalidCerts: boolean;
  // OAuth2 fields
  authMode: AuthMode;
  oauthProvider: string | null;
  oauthClientId: string;
  oauthClientSecret: string;
  oauthTenantId: string;
  useCustomAzureApp: boolean;
  oauthAccessToken: string | null;
  oauthRefreshToken: string | null;
  oauthExpiresAt: number | null;
  oauthEmail: string | null;
}

const initialFormState: FormState = {
  email: "",
  displayName: "",
  imapUsername: "",
  imapHost: "",
  imapPort: 993,
  imapSecurity: "ssl",
  smtpHost: "",
  smtpPort: 465,
  smtpSecurity: "ssl",
  password: "",
  smtpPassword: "",
  samePassword: true,
  acceptInvalidCerts: false,
  authMode: "password",
  oauthProvider: null,
  oauthClientId: "",
  oauthClientSecret: "",
  oauthTenantId: "",
  useCustomAzureApp: false,
  oauthAccessToken: null,
  oauthRefreshToken: null,
  oauthExpiresAt: null,
  oauthEmail: null,
};

const steps: Step[] = ["basic", "imap", "smtp", "test"];

const stepLabels: Record<Step, string> = {
  basic: "Account",
  imap: "Incoming",
  smtp: "Outgoing",
  test: "Verify",
};

const stepIcons: Record<Step, React.ReactNode> = {
  basic: <Mail className="w-4 h-4" />,
  imap: <Server className="w-4 h-4" />,
  smtp: <Send className="w-4 h-4" />,
  test: <ShieldCheck className="w-4 h-4" />,
};

interface TestStatus {
  state: "idle" | "testing" | "success" | "error";
  message?: string;
}

const inputClass =
  "w-full px-3 py-2 bg-bg-secondary border border-border-primary rounded-lg text-sm text-text-primary outline-none focus:border-accent transition-colors";
const labelClass = "block text-xs font-medium text-text-secondary mb-1";
const selectClass =
  "w-full px-3 py-2 bg-bg-secondary border border-border-primary rounded-lg text-sm text-text-primary outline-none focus:border-accent transition-colors appearance-none";

/**
 * Normalize passwords for Gmail IMAP/SMTP when users paste a grouped
 * 16-letter Google App Password (e.g. "abcd efgh ijkl mnop").
 */
function normalizePasswordForHost(password: string, host: string): string {
  const isGmailHost = /(^|\.)(gmail|googlemail)\.com$/i.test(host.trim());
  if (isGmailHost) {
    const collapsed = password.replace(/\s+/g, "");
    if (/^[a-z]{16}$/.test(collapsed)) {
      return collapsed;
    }
  }
  return password;
}
/** Map UI security value ("ssl") to Rust config value ("tls") */
function mapSecurity(security: string): string {
  if (security === "ssl") return "tls";
  return security;
}

function getInitialFormState(presetId?: ImapPresetId): FormState {
  const preset = IMAP_PRESETS.find((p) => p.id === presetId);
  if (!preset || preset.id === "custom") {
    return initialFormState;
  }
  return {
    ...initialFormState,
    imapHost: preset.imapHost ?? initialFormState.imapHost,
    imapPort: preset.imapPort ?? initialFormState.imapPort,
    imapSecurity: preset.imapSecurity ?? initialFormState.imapSecurity,
    smtpHost: preset.smtpHost ?? initialFormState.smtpHost,
    smtpPort: preset.smtpPort ?? initialFormState.smtpPort,
    smtpSecurity: preset.smtpSecurity ?? initialFormState.smtpSecurity,
    authMode: preset.authMode ?? initialFormState.authMode,
    oauthProvider: preset.oauthProvider ?? initialFormState.oauthProvider,
  };
}

const PRESET_IMAP_HOSTS = new Set(
  IMAP_PRESETS.map((p) => p.imapHost).filter((h): h is string => Boolean(h)),
);

function getHostDefaultsForOAuthProvider(providerId: string) {
  if (providerId === "microsoft") {
    return getExchangeOnlineSettings();
  }
  const preset = IMAP_PRESETS.find((p) => p.oauthProvider === providerId);
  if (
    preset?.imapHost &&
    preset.imapPort &&
    preset.imapSecurity &&
    preset.smtpHost &&
    preset.smtpPort &&
    preset.smtpSecurity
  ) {
    return {
      imapHost: preset.imapHost,
      imapPort: preset.imapPort,
      imapSecurity: preset.imapSecurity,
      smtpHost: preset.smtpHost,
      smtpPort: preset.smtpPort,
      smtpSecurity: preset.smtpSecurity,
    };
  }
  return {};
}

export function AddImapAccount({
  onClose,
  onSuccess,
  onBack,
  initialPreset = "custom",
}: AddImapAccountProps) {
  const initialPresetConfig = IMAP_PRESETS.find((p) => p.id === initialPreset);
  const [currentStep, setCurrentStep] = useState<Step>("basic");
  const [selectedPreset, setSelectedPreset] = useState<ImapPresetId>(initialPreset);
  const [form, setForm] = useState<FormState>(() => getInitialFormState(initialPreset));
  const [imapTest, setImapTest] = useState<TestStatus>({ state: "idle" });
  const [smtpTest, setSmtpTest] = useState<TestStatus>({ state: "idle" });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [lastDiscoveredEmail, setLastDiscoveredEmail] = useState("");
  const [oauthConnecting, setOauthConnecting] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [detectedAuthMethods, setDetectedAuthMethods] = useState<AuthMode[]>(
    () => initialPresetConfig?.authMethods ?? ["password", "oauth2"],
  );
  const [detectedOAuthProviderId, setDetectedOAuthProviderId] = useState<string | null>(
    () => initialPresetConfig?.oauthProvider ?? null,
  );

  // Pre-fill Google Client ID / Secret from Settings if already configured
  useEffect(() => {
    const activeProvider = form.oauthProvider ?? detectedOAuthProviderId;
    if (form.authMode !== "oauth2" || activeProvider !== "google" || form.oauthClientId.trim()) {
      return;
    }
    let cancelled = false;
    Promise.all([
      getSetting("google_client_id").catch(() => null),
      getSecureSetting("google_client_secret").catch(() => null),
    ]).then(([savedId, savedSecret]) => {
      if (cancelled || !savedId?.trim()) return;
      setForm((prev) => ({
        ...prev,
        oauthClientId: prev.oauthClientId || savedId.trim(),
        oauthClientSecret: prev.oauthClientSecret || (savedSecret?.trim() ?? ""),
      }));
    });
    return () => {
      cancelled = true;
    };
  }, [form.authMode, form.oauthProvider, form.oauthClientId, detectedOAuthProviderId]);

  const addAccount = useAccountStore((s) => s.addAccount);
  const setActiveAccount = useAccountStore((s) => s.setActiveAccount);

  const currentStepIndex = steps.indexOf(currentStep);

  const updateForm = useCallback(
    <K extends keyof FormState>(key: K, value: FormState[K]) => {
      setForm((prev) => ({ ...prev, [key]: value }));
    },
    [],
  );

  const applyPreset = useCallback((presetId: ImapPresetId) => {
    setSelectedPreset(presetId);
    setOauthError(null);
    const preset = IMAP_PRESETS.find((p) => p.id === presetId);
    if (!preset || preset.id === "custom") {
      setForm((prev) => ({
        ...prev,
        oauthProvider: null,
      }));
      setDetectedAuthMethods(["password", "oauth2"]);
      setDetectedOAuthProviderId(null);
      return;
    }

    setForm((prev) => {
      const nextProvider = preset.oauthProvider ?? null;
      const providerChanged = nextProvider !== prev.oauthProvider;
      return {
        ...prev,
        imapHost: preset.imapHost ?? prev.imapHost,
        imapPort: preset.imapPort ?? prev.imapPort,
        imapSecurity: preset.imapSecurity ?? prev.imapSecurity,
        smtpHost: preset.smtpHost ?? prev.smtpHost,
        smtpPort: preset.smtpPort ?? prev.smtpPort,
        smtpSecurity: preset.smtpSecurity ?? prev.smtpSecurity,
        authMode: preset.authMode ?? "password",
        oauthProvider: nextProvider,
        acceptInvalidCerts: false,
        ...(providerChanged
          ? {
            oauthAccessToken: null,
            oauthRefreshToken: null,
            oauthExpiresAt: null,
            oauthEmail: null,
          }
          : {}),
      };
    });

    setDetectedAuthMethods(
      preset.authMethods ?? (preset.oauthProvider ? ["oauth2", "password"] : ["password"]),
    );
    setDetectedOAuthProviderId(preset.oauthProvider ?? null);
  }, []);

  const applyDiscoveryForEmail = useCallback((rawEmail: string) => {
    const trimmed = rawEmail.trim();
    if (!trimmed || trimmed === lastDiscoveredEmail) return;
    if (selectedPreset !== "custom") return;

    const result = discoverSettings(trimmed);
    if (!result) return;

    const prevDiscovered = lastDiscoveredEmail ? discoverSettings(lastDiscoveredEmail) : null;
    const hostsWereAutoFilled =
      (!form.imapHost && !form.smtpHost) ||
      (prevDiscovered &&
        form.imapHost === prevDiscovered.settings.imapHost &&
        form.smtpHost === prevDiscovered.settings.smtpHost);

    const domain = trimmed.split("@")[1]?.toLowerCase() ?? "";
    if (domain === "gmail.com" || domain === "googlemail.com") {
      setSelectedPreset("gmail");
    } else if (result.oauthProviderId === "microsoft") {
      setSelectedPreset("outlook");
    } else if (result.oauthProviderId === "yahoo") {
      setSelectedPreset("yahoo");
    } else if (domain === "icloud.com" || domain === "me.com" || domain === "mac.com") {
      setSelectedPreset("icloud");
    }

    setForm((prev) => ({
      ...prev,
      ...(hostsWereAutoFilled
        ? {
          imapHost: result.settings.imapHost,
          imapPort: result.settings.imapPort,
          imapSecurity: result.settings.imapSecurity,
          smtpHost: result.settings.smtpHost,
          smtpPort: result.settings.smtpPort,
          smtpSecurity: result.settings.smtpSecurity,
          acceptInvalidCerts: result.acceptInvalidCerts ?? false,
        }
        : {}),
      authMode: result.authMethods[0] === "oauth2" ? "oauth2" : prev.authMode,
      oauthProvider:
        result.oauthProviderId ?? (prev.authMode === "oauth2" ? (prev.oauthProvider ?? "microsoft") : null),
    }));
    setDetectedAuthMethods(
      domain === "icloud.com" || domain === "me.com" || domain === "mac.com"
        ? ["password"]
        : result.oauthProviderId
          ? result.authMethods
          : ["password", "oauth2"],
    );
    setDetectedOAuthProviderId(result.oauthProviderId ?? null);
    setLastDiscoveredEmail(trimmed);
  }, [form.imapHost, form.smtpHost, lastDiscoveredEmail, selectedPreset]);

  const handleEmailBlur = useCallback(() => {
    applyDiscoveryForEmail(form.email);
  }, [applyDiscoveryForEmail, form.email]);

  const handleImapSecurityChange = useCallback(
    (security: SecurityType) => {
      setForm((prev) => ({
        ...prev,
        imapSecurity: security,
        imapPort: getDefaultImapPort(security),
      }));
    },
    [],
  );

  const handleSmtpSecurityChange = useCallback(
    (security: SecurityType) => {
      setForm((prev) => ({
        ...prev,
        smtpSecurity: security,
        smtpPort: getDefaultSmtpPort(security),
      }));
    },
    [],
  );

  const isOAuth = form.authMode === "oauth2";
  const hasOAuthTokens = !!(form.oauthAccessToken && form.oauthRefreshToken);

  const canAdvanceFromBasic =
    form.email.trim().includes("@") &&
    (isOAuth ? hasOAuthTokens : form.password.trim().length > 0);
  const canAdvanceFromImap = form.imapHost.trim().length > 0 && form.imapPort > 0;
  const canAdvanceFromSmtp = form.smtpHost.trim().length > 0 && form.smtpPort > 0;
  const bothTestsPassed = imapTest.state === "success" && smtpTest.state === "success";

  const goNext = useCallback(() => {
    if (currentStep === "basic") {
      applyDiscoveryForEmail(form.email);
    }
    const idx = steps.indexOf(currentStep);
    if (idx < steps.length - 1) {
      setCurrentStep(steps[idx + 1]!);
    }
  }, [currentStep, applyDiscoveryForEmail, form.email]);

  const goPrev = useCallback(() => {
    const idx = steps.indexOf(currentStep);
    if (idx > 0) {
      setCurrentStep(steps[idx - 1]!);
    } else {
      onBack();
    }
  }, [currentStep, onBack]);

  const canGoNext = (): boolean => {
    switch (currentStep) {
      case "basic":
        return canAdvanceFromBasic;
      case "imap":
        return canAdvanceFromImap;
      case "smtp":
        return canAdvanceFromSmtp;
      case "test":
        return false;
      default:
        return false;
    }
  };

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" && currentStep !== "test" && canGoNext()) {
        e.preventDefault();
        goNext();
      }
    },
    [currentStep, goNext, canGoNext],
  );

  const handleOAuthConnect = async (providerId: string) => {
    setOauthConnecting(true);
    setOauthError(null);

    try {
      if (providerId === "microsoft") {
        const result = await startMicrosoftOAuthSignIn({
          emailHint: form.email.trim() || undefined,
          customClientId: form.useCustomAzureApp ? form.oauthClientId.trim() : undefined,
          customClientSecret: form.useCustomAzureApp ? form.oauthClientSecret.trim() : undefined,
          tenantId: form.useCustomAzureApp ? form.oauthTenantId.trim() : undefined,
        });

        const expiresAt = Math.floor(Date.now() / 1000) + result.tokens.expires_in;
        const resolvedEmail = result.userInfo.email || form.email.trim();
        const exchangeDefaults = getExchangeOnlineSettings();
        const discovered = resolvedEmail ? discoverSettings(resolvedEmail) : null;
        const targetSettings =
          discovered?.oauthProviderId === "microsoft"
            ? discovered.settings
            : exchangeDefaults;

        setForm((prev) => {
          const shouldApplyExchangeHosts =
            !prev.imapHost ||
            !prev.smtpHost ||
            (resolvedEmail.includes("@") &&
              prev.imapHost === `imap.${resolvedEmail.split("@")[1]}`);
          return {
            ...prev,
            oauthAccessToken: result.tokens.access_token,
            oauthRefreshToken: result.tokens.refresh_token ?? null,
            oauthExpiresAt: expiresAt,
            oauthEmail: resolvedEmail,
            email: resolvedEmail || prev.email,
            displayName: result.userInfo.name || prev.displayName,
            oauthProvider: result.oauthProviderId,
            oauthClientId: result.clientId,
            oauthClientSecret: result.clientSecret ?? "",
            ...(shouldApplyExchangeHosts
              ? {
                imapHost: targetSettings.imapHost,
                imapPort: targetSettings.imapPort,
                imapSecurity: targetSettings.imapSecurity,
                smtpHost: targetSettings.smtpHost,
                smtpPort: targetSettings.smtpPort,
                smtpSecurity: targetSettings.smtpSecurity,
              }
              : {}),
          };
        });
        return;
      }

      const provider = getOAuthProvider(providerId);
      if (!provider) {
        setOauthError(`Unknown provider: ${providerId}`);
        return;
      }

      if (!form.oauthClientId.trim()) {
        setOauthError("Please enter a Client ID first.");
        return;
      }

      const { tokens, userInfo } = await startProviderOAuthFlow(
        provider,
        form.oauthClientId.trim(),
        form.oauthClientSecret.trim() || undefined,
        { loginHint: form.email.trim() || undefined },
      );

      const expiresAt = Math.floor(Date.now() / 1000) + tokens.expires_in;

      if (providerId === "google") {
        setSetting("google_client_id", form.oauthClientId.trim()).catch(() => { });
        const trimmedSecret = form.oauthClientSecret.trim();
        if (trimmedSecret) {
          setSecureSetting("google_client_secret", trimmedSecret).catch(() => { });
        }
      }

      setForm((prev) => ({
        ...prev,
        oauthAccessToken: tokens.access_token,
        oauthRefreshToken: tokens.refresh_token ?? null,
        oauthExpiresAt: expiresAt,
        oauthEmail: userInfo.email,
        email: userInfo.email || prev.email,
        displayName: userInfo.name || prev.displayName,
        oauthProvider: providerId,
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setOauthError(message);
    } finally {
      setOauthConnecting(false);
    }
  };

  const testImapConnection = async () => {
    setImapTest({ state: "testing" });
    try {
      const host = form.imapHost.trim();
      const username = (
        form.imapUsername.trim() ||
        (isOAuth ? (form.oauthEmail ?? form.email) : form.email)
      ).trim();
      const password = isOAuth
        ? (form.oauthAccessToken ?? "")
        : normalizePasswordForHost(form.password, host);
      const result = await invoke<string>(
        "imap_test_connection",
        {
          config: {
            host,
            port: form.imapPort,
            security: mapSecurity(form.imapSecurity),
            username,
            password,
            auth_method: isOAuth ? "oauth2" : "password",
            accept_invalid_certs: form.acceptInvalidCerts,
          },
        },
      );
      setImapTest({ state: "success", message: result });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setImapTest({ state: "error", message });
    }
  };

  const testSmtpConnection = async () => {
    setSmtpTest({ state: "testing" });
    try {
      const host = form.smtpHost.trim();
      const username = (
        form.imapUsername.trim() ||
        (isOAuth ? (form.oauthEmail ?? form.email) : form.email)
      ).trim();
      const rawSmtpPassword = form.samePassword ? form.password : form.smtpPassword;
      const smtpPassword = isOAuth
        ? (form.oauthAccessToken ?? "")
        : normalizePasswordForHost(rawSmtpPassword, host);
      const result = await invoke<{ success: boolean; message: string }>(
        "smtp_test_connection",
        {
          config: {
            host,
            port: form.smtpPort,
            security: mapSecurity(form.smtpSecurity),
            username,
            password: smtpPassword,
            auth_method: isOAuth ? "oauth2" : "password",
            accept_invalid_certs: form.acceptInvalidCerts,
          },
        },
      );
      setSmtpTest({
        state: result.success ? "success" : "error",
        message: result.message,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSmtpTest({ state: "error", message });
    }
  };

  const testBothConnections = async () => {
    await Promise.all([testImapConnection(), testSmtpConnection()]);
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const accountId = crypto.randomUUID();
      const email = (isOAuth ? form.oauthEmail : null) ?? form.email.trim();

      const imapUsername = form.imapUsername.trim() || null;

      if (isOAuth) {
        await insertOAuthImapAccount({
          id: accountId,
          email,
          displayName: form.displayName.trim() || null,
          avatarUrl: null,
          imapHost: form.imapHost.trim(),
          imapPort: form.imapPort,
          imapSecurity: form.imapSecurity,
          smtpHost: form.smtpHost.trim(),
          smtpPort: form.smtpPort,
          smtpSecurity: form.smtpSecurity,
          accessToken: form.oauthAccessToken!,
          refreshToken: form.oauthRefreshToken!,
          tokenExpiresAt: form.oauthExpiresAt!,
          oauthProvider: form.oauthProvider!,
          oauthClientId: form.oauthClientId.trim(),
          oauthClientSecret: form.oauthClientSecret.trim() || null,
          imapUsername,
          acceptInvalidCerts: form.acceptInvalidCerts,
        });
      } else {
        await insertImapAccount({
          id: accountId,
          email,
          displayName: form.displayName.trim() || null,
          avatarUrl: null,
          imapHost: form.imapHost.trim(),
          imapPort: form.imapPort,
          imapSecurity: form.imapSecurity,
          smtpHost: form.smtpHost.trim(),
          smtpPort: form.smtpPort,
          smtpSecurity: form.smtpSecurity,
          authMethod: "password",
          password: normalizePasswordForHost(form.password, form.imapHost.trim()),
          imapUsername,
          acceptInvalidCerts: form.acceptInvalidCerts,
        });
      }

      addAccount({
        id: accountId,
        email,
        displayName: form.displayName.trim() || null,
        avatarUrl: null,
        isActive: true,
        provider: "imap",
      });
      setActiveAccount(accountId);

      onSuccess();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSaveError(message);
      setSaving(false);
    }
  };

  const renderStepIndicator = () => (
    <div className="flex items-center justify-center gap-1 mb-6">
      {steps.map((step, i) => {
        const isActive = i === currentStepIndex;
        const isCompleted = i < currentStepIndex;
        return (
          <div key={step} className="flex items-center gap-1">
            {i > 0 && (
              <div
                className={`w-6 h-px ${isCompleted ? "bg-accent" : "bg-border-primary"}`}
              />
            )}
            <div
              className={`flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium transition-colors ${isActive
                  ? "bg-accent/10 text-accent"
                  : isCompleted
                    ? "text-accent"
                    : "text-text-tertiary"
                }`}
            >
              {stepIcons[step]}
              <span className="hidden sm:inline">{stepLabels[step]}</span>
            </div>
          </div>
        );
      })}
    </div>
  );

  const selectOAuthMode = () => {
    const targetProvider = form.oauthProvider ?? detectedOAuthProviderId ?? "microsoft";
    const domain = form.email.trim().split("@")[1]?.toLowerCase() ?? "";
    const isAutoOrPresetHost =
      !form.imapHost ||
      PRESET_IMAP_HOSTS.has(form.imapHost) ||
      (domain && form.imapHost === `imap.${domain}`);

    setForm((prev) => ({
      ...prev,
      authMode: "oauth2",
      oauthProvider: targetProvider,
      ...(isAutoOrPresetHost ? getHostDefaultsForOAuthProvider(targetProvider) : {}),
    }));
  };

  const renderAuthModeSelector = () => {
    const allowPassword =
      detectedAuthMethods.includes("password") || !detectedOAuthProviderId;
    const allowOAuth = detectedAuthMethods.includes("oauth2");

    return (
      <div className="mb-4">
        <label className={labelClass}>Authentication Method</label>
        <div className="flex gap-2">
          {allowPassword && (
            <button
              type="button"
              onClick={() => updateForm("authMode", "password")}
              className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 text-sm rounded-lg border transition-colors ${form.authMode === "password"
                  ? "border-accent bg-accent/10 text-accent"
                  : "border-border-primary bg-bg-secondary text-text-secondary hover:bg-bg-hover"
                }`}
            >
              <KeyRound className="w-4 h-4" />
              Password
            </button>
          )}
          {allowOAuth && (
            <button
              type="button"
              onClick={selectOAuthMode}
              className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 text-sm rounded-lg border transition-colors ${form.authMode === "oauth2"
                  ? "border-accent bg-accent/10 text-accent"
                  : "border-border-primary bg-bg-secondary text-text-secondary hover:bg-bg-hover"
                }`}
            >
              <ShieldCheck className="w-4 h-4" />
              OAuth2 (XOAUTH2)
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderOAuthSection = () => {
    const rawProviderId = form.oauthProvider ?? detectedOAuthProviderId ?? "microsoft";
    const providerId = rawProviderId.startsWith("microsoft:") ? "microsoft" : rawProviderId;
    const providerName =
      providerId === "microsoft"
        ? "Microsoft"
        : providerId === "google"
          ? "Google"
          : providerId === "yahoo"
            ? "Yahoo"
            : "Provider";
    const needsManualClientId =
      providerId !== "microsoft" || form.useCustomAzureApp;
    const canConnect =
      !oauthConnecting &&
      (!needsManualClientId || form.oauthClientId.trim().length > 0);

    return (
      <div className="space-y-3">
        {!detectedOAuthProviderId && !hasOAuthTokens && (
          <div>
            <label htmlFor="oauth-provider-select" className={labelClass}>
              OAuth Identity Provider
            </label>
            <div className="relative">
              <select
                id="oauth-provider-select"
                value={providerId}
                onChange={(e) => {
                  const next = e.target.value;
                  const domain = form.email.trim().split("@")[1]?.toLowerCase() ?? "";
                  const isAutoOrPresetHost =
                    !form.imapHost ||
                    PRESET_IMAP_HOSTS.has(form.imapHost) ||
                    (domain && form.imapHost === `imap.${domain}`);
                  setOauthError(null);
                  setForm((prev) => ({
                    ...prev,
                    oauthProvider: next,
                    ...(isAutoOrPresetHost ? getHostDefaultsForOAuthProvider(next) : {}),
                  }));
                }}
                className={`${selectClass} pr-8`}
              >
                <option value="google">Google (Gmail IMAP/SMTP)</option>
                <option value="microsoft">Microsoft 365 / Exchange Online</option>
                <option value="yahoo">Yahoo</option>
              </select>
              <ChevronDown className="w-4 h-4 text-text-tertiary pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
            </div>
          </div>
        )}

        {providerId === "microsoft" && !hasOAuthTokens && (
          <div className="flex items-center gap-2">
            <input
              id="use-custom-azure-app"
              type="checkbox"
              checked={form.useCustomAzureApp}
              onChange={(e) => updateForm("useCustomAzureApp", e.target.checked)}
              className="rounded border-border-primary text-accent focus:ring-accent"
            />
            <label
              htmlFor="use-custom-azure-app"
              className="text-xs text-text-secondary"
            >
              Use custom Azure App (Client ID / Tenant ID)
            </label>
          </div>
        )}

        {needsManualClientId && (
          <>
            {providerId === "microsoft" && (
              <div>
                <label htmlFor="oauth-tenant-id" className={labelClass}>
                  Tenant ID (optional)
                </label>
                <input
                  id="oauth-tenant-id"
                  type="text"
                  value={form.oauthTenantId}
                  onChange={(e) => updateForm("oauthTenantId", e.target.value)}
                  placeholder="common (default), organizations, or Tenant GUID"
                  className={inputClass}
                  disabled={hasOAuthTokens}
                />
              </div>
            )}
            <div>
              <label htmlFor="oauth-client-id" className={labelClass}>
                Client ID
              </label>
              <input
                id="oauth-client-id"
                type="text"
                value={form.oauthClientId}
                onChange={(e) => updateForm("oauthClientId", e.target.value)}
                placeholder={`${providerName} app Client ID`}
                className={inputClass}
                disabled={hasOAuthTokens}
              />
            </div>
            <div>
              <label htmlFor="oauth-client-secret" className={labelClass}>
                Client Secret (optional)
              </label>
              <input
                id="oauth-client-secret"
                type="password"
                value={form.oauthClientSecret}
                onChange={(e) => updateForm("oauthClientSecret", e.target.value)}
                placeholder="Leave blank for public clients"
                className={inputClass}
                disabled={hasOAuthTokens}
              />
            </div>
          </>
        )}

        {hasOAuthTokens ? (
          <div className="flex items-center gap-2 p-3 rounded-lg bg-success/10 border border-success/20">
            <CheckCircle2 className="w-4 h-4 text-success flex-shrink-0" />
            <div className="text-sm text-success">
              Connected as <span className="font-medium">{form.oauthEmail}</span>
            </div>
          </div>
        ) : (
          <button
            onClick={() => handleOAuthConnect(providerId)}
            disabled={!canConnect}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {oauthConnecting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Connecting...
              </>
            ) : (
              <>
                <ShieldCheck className="w-4 h-4" />
                Sign in with {providerName}
              </>
            )}
          </button>
        )}

        {oauthError && (
          <div className="bg-danger/10 border border-danger/20 rounded-lg p-3 text-sm text-danger">
            {oauthError}
          </div>
        )}

        <p className="text-xs text-text-tertiary">
          {providerId === "microsoft" && !form.useCustomAzureApp ? (
            <>Uses Thunderbird-compatible Microsoft OAuth2 PKCE sign-in for Exchange Online &amp; Outlook.</>
          ) : providerId === "microsoft" ? (
            <>Register at the Azure Portal (App Registrations) with redirect URI <code className="text-accent">http://127.0.0.1:17248</code>.</>
          ) : providerId === "google" ? (
            <>Register in Google Cloud Console (or configure in Settings &rarr; Google API) with redirect URI <code className="text-accent">http://127.0.0.1:17248</code> and IMAP scope <code className="text-accent">https://mail.google.com/</code>.</>
          ) : (
            <>Register at the Yahoo Developer Network with redirect URI <code className="text-accent">http://127.0.0.1:17248</code>.</>
          )}
        </p>
      </div>
    );
  };

  const renderBasicStep = () => (
    <div className="space-y-4">
      <div>
        <label className={labelClass}>Provider Preset</label>
        <div className="flex flex-wrap gap-1.5">
          {IMAP_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyPreset(preset.id)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors ${selectedPreset === preset.id
                  ? "border-accent bg-accent/10 text-accent"
                  : "border-border-primary bg-bg-secondary text-text-secondary hover:bg-bg-hover"
                }`}
            >
              {preset.label}
            </button>
          ))}
        </div>
        {selectedPreset === "gmail" && (
          <p className="text-xs text-accent mt-1.5">
            Gmail IMAP preset selected (imap.gmail.com:993 &middot; smtp.gmail.com:465)
          </p>
        )}
      </div>

      <div>
        <label htmlFor="imap-email" className={labelClass}>
          Email Address
        </label>
        <input
          id="imap-email"
          type="email"
          value={form.email}
          onChange={(e) => updateForm("email", e.target.value)}
          onBlur={handleEmailBlur}
          placeholder={selectedPreset === "gmail" ? "you@gmail.com" : "you@example.com"}
          className={inputClass}
          autoFocus
          disabled={isOAuth && hasOAuthTokens}
        />
      </div>

      {renderAuthModeSelector()}

      {isOAuth ? (
        renderOAuthSection()
      ) : (
        <>
          <div>
            <label htmlFor="imap-display-name" className={labelClass}>
              Display Name (optional)
            </label>
            <input
              id="imap-display-name"
              type="text"
              value={form.displayName}
              onChange={(e) => updateForm("displayName", e.target.value)}
              placeholder="Your Name"
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor="imap-username" className={labelClass}>
              Username (optional)
            </label>
            <input
              id="imap-username"
              type="text"
              value={form.imapUsername}
              onChange={(e) => updateForm("imapUsername", e.target.value)}
              placeholder="Leave blank to use your email address"
              className={inputClass}
            />
            <p className="text-xs text-text-tertiary mt-1">
              Only needed if your login username differs from your email address.
            </p>
          </div>
          <div>
            <label htmlFor="imap-password" className={labelClass}>
              Password
            </label>
            <input
              id="imap-password"
              type="password"
              value={form.password}
              onChange={(e) => updateForm("password", e.target.value)}
              placeholder="Enter your email password or app password"
              className={inputClass}
            />
            <p className="text-xs text-text-tertiary mt-1">
              {selectedPreset === "gmail"
                ? "For Gmail, use a 16-character Google App Password (myaccount.google.com/apppasswords), or switch to OAuth2 (XOAUTH2) above."
                : selectedPreset === "yahoo"
                  ? "For Yahoo, generate an app password in Account Security, or switch to OAuth2 (XOAUTH2) above."
                  : selectedPreset === "icloud"
                    ? "For iCloud Mail, generate an app-specific password at account.apple.com (Apple does not support OAuth2/XOAUTH2 for third-party IMAP/SMTP)."
                    : "If your provider requires it, use an app-specific password."}
            </p>
          </div>
        </>
      )}

      {isOAuth && hasOAuthTokens && (
        <div>
          <label htmlFor="imap-display-name" className={labelClass}>
            Display Name (optional)
          </label>
          <input
            id="imap-display-name"
            type="text"
            value={form.displayName}
            onChange={(e) => updateForm("displayName", e.target.value)}
            placeholder="Your Name"
            className={inputClass}
          />
        </div>
      )}
    </div>
  );

  const renderImapStep = () => (
    <div className="space-y-4">
      {isOAuth && (
        <p className="text-xs text-text-tertiary">
          Server settings have been auto-configured for your provider. You can adjust them if needed.
        </p>
      )}
      <div>
        <label htmlFor="imap-host" className={labelClass}>
          IMAP Server
        </label>
        <input
          id="imap-host"
          type="text"
          value={form.imapHost}
          onChange={(e) => updateForm("imapHost", e.target.value)}
          placeholder="imap.example.com"
          className={inputClass}
          autoFocus
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="imap-port" className={labelClass}>
            Port
          </label>
          <input
            id="imap-port"
            type="number"
            value={form.imapPort}
            onChange={(e) =>
              updateForm("imapPort", parseInt(e.target.value, 10) || 0)
            }
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="imap-security" className={labelClass}>
            Security
          </label>
          <select
            id="imap-security"
            value={form.imapSecurity}
            onChange={(e) =>
              handleImapSecurityChange(e.target.value as SecurityType)
            }
            className={selectClass}
          >
            <option value="ssl">SSL/TLS</option>
            <option value="starttls">STARTTLS</option>
            <option value="none">None</option>
          </select>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <input
          id="accept-invalid-certs"
          type="checkbox"
          checked={form.acceptInvalidCerts}
          onChange={(e) => updateForm("acceptInvalidCerts", e.target.checked)}
          className="rounded border-border-primary text-accent focus:ring-accent"
        />
        <label
          htmlFor="accept-invalid-certs"
          className="text-sm text-text-secondary"
        >
          Accept self-signed certificates
        </label>
      </div>
      <p className="text-xs text-text-tertiary -mt-2 ml-6">
        Enable for local mail bridges like ProtonMail Bridge
      </p>
    </div>
  );

  const renderSmtpStep = () => (
    <div className="space-y-4">
      {isOAuth && (
        <p className="text-xs text-text-tertiary">
          Server settings have been auto-configured for your provider. You can adjust them if needed.
        </p>
      )}
      <div>
        <label htmlFor="smtp-host" className={labelClass}>
          SMTP Server
        </label>
        <input
          id="smtp-host"
          type="text"
          value={form.smtpHost}
          onChange={(e) => updateForm("smtpHost", e.target.value)}
          placeholder="smtp.example.com"
          className={inputClass}
          autoFocus
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="smtp-port" className={labelClass}>
            Port
          </label>
          <input
            id="smtp-port"
            type="number"
            value={form.smtpPort}
            onChange={(e) =>
              updateForm("smtpPort", parseInt(e.target.value, 10) || 0)
            }
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="smtp-security" className={labelClass}>
            Security
          </label>
          <select
            id="smtp-security"
            value={form.smtpSecurity}
            onChange={(e) =>
              handleSmtpSecurityChange(e.target.value as SecurityType)
            }
            className={selectClass}
          >
            <option value="ssl">SSL/TLS</option>
            <option value="starttls">STARTTLS</option>
            <option value="none">None</option>
          </select>
        </div>
      </div>
      {!isOAuth && (
        <>
          <div className="flex items-center gap-2">
            <input
              id="smtp-same-password"
              type="checkbox"
              checked={form.samePassword}
              onChange={(e) => updateForm("samePassword", e.target.checked)}
              className="rounded border-border-primary text-accent focus:ring-accent"
            />
            <label
              htmlFor="smtp-same-password"
              className="text-sm text-text-secondary"
            >
              Use same password as IMAP
            </label>
          </div>
          {!form.samePassword && (
            <div>
              <label htmlFor="smtp-password" className={labelClass}>
                SMTP Password
              </label>
              <input
                id="smtp-password"
                type="password"
                value={form.smtpPassword}
                onChange={(e) => updateForm("smtpPassword", e.target.value)}
                placeholder="SMTP password"
                className={inputClass}
              />
            </div>
          )}
        </>
      )}
    </div>
  );

  const renderTestResult = (label: string, status: TestStatus) => {
    const icon =
      status.state === "testing" ? (
        <Loader2 className="w-4 h-4 animate-spin text-accent" />
      ) : status.state === "success" ? (
        <CheckCircle2 className="w-4 h-4 text-success" />
      ) : status.state === "error" ? (
        <XCircle className="w-4 h-4 text-danger" />
      ) : (
        <div className="w-4 h-4 rounded-full border-2 border-border-primary" />
      );

    return (
      <div className="flex items-start gap-3 p-3 rounded-lg bg-bg-secondary border border-border-primary">
        <div className="mt-0.5">{icon}</div>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium text-text-primary">{label}</div>
          {status.message && (
            <div
              className={`text-xs mt-0.5 ${status.state === "error"
                  ? "text-danger"
                  : status.state === "success"
                    ? "text-success"
                    : "text-text-tertiary"
                }`}
            >
              {status.message}
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderTestStep = () => {
    const combinedError = `${imapTest.message ?? ""} ${smtpTest.message ?? ""}`;
    const isGmailAuthError =
      (imapTest.state === "error" || smtpTest.state === "error") &&
      /(gmail|googlemail)\.com/i.test(`${form.imapHost} ${form.smtpHost} ${form.email}`) &&
      /AUTHENTICATIONFAILED|535|5\.7\.8|BadCredentials|Invalid credentials/i.test(combinedError);

    return (
      <div className="space-y-4">
        <div className="text-sm text-text-secondary mb-2">
          Test your connection settings before adding the account.
        </div>

        <div className="space-y-3">
          {renderTestResult("IMAP Connection", imapTest)}
          {renderTestResult("SMTP Connection", smtpTest)}
        </div>

        {isGmailAuthError && (
          <div className="bg-amber-500/10 border border-amber-500/30 rounded-lg p-3 text-xs text-text-secondary space-y-1">
            <div className="font-medium text-text-primary">
              Google rejected the password (App Password required)
            </div>
            <p>
              Gmail does not allow your regular Google account password for IMAP/SMTP. Turn on{" "}
              <span className="font-medium text-text-primary">2-Step Verification</span> and generate a{" "}
              <span className="font-medium text-text-primary">16-character App Password</span> at{" "}
              <code className="text-accent">myaccount.google.com/apppasswords</code>, then paste it into the Password field.
            </p>
          </div>
        )}

        <button
          onClick={testBothConnections}
          disabled={imapTest.state === "testing" || smtpTest.state === "testing"}
          className="w-full px-4 py-2 text-sm bg-bg-secondary border border-border-primary rounded-lg text-text-primary hover:bg-bg-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {imapTest.state === "testing" || smtpTest.state === "testing"
            ? "Testing..."
            : imapTest.state === "idle" && smtpTest.state === "idle"
              ? "Test Connection"
              : "Re-test Connection"}
        </button>

        {saveError && (
          <div className="bg-danger/10 border border-danger/20 rounded-lg p-3 text-sm text-danger">
            {saveError}
          </div>
        )}
      </div>
    );
  };

  const renderStepContent = () => {
    switch (currentStep) {
      case "basic":
        return renderBasicStep();
      case "imap":
        return renderImapStep();
      case "smtp":
        return renderSmtpStep();
      case "test":
        return renderTestStep();
    }
  };

  return (
    <Modal
      isOpen={true}
      onClose={onClose}
      title="Add IMAP/SMTP Account"
      width="w-full max-w-lg"
    >
      <div className="p-4" onKeyDown={handleKeyDown}>
        {renderStepIndicator()}
        {renderStepContent()}

        <div className="flex items-center justify-between mt-6">
          <button
            onClick={goPrev}
            className="flex items-center gap-1 px-3 py-2 text-sm text-text-secondary hover:text-text-primary transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back
          </button>

          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="px-4 py-2 text-sm text-text-secondary hover:text-text-primary transition-colors"
            >
              Cancel
            </button>

            {currentStep === "test" ? (
              <button
                onClick={handleSave}
                disabled={!bothTestsPassed || saving}
                className="px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {saving ? "Adding..." : "Add Account"}
              </button>
            ) : (
              <button
                onClick={goNext}
                disabled={!canGoNext()}
                className="flex items-center gap-1 px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Next
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
