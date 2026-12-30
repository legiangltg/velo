import { useState, useEffect, useCallback, useRef } from "react";
import { useParams } from "@tanstack/react-router";
import { useUIStore } from "@/stores/uiStore";
import { navigateToLabel, navigateToSettings } from "@/router/navigate";
import { useAccountStore } from "@/stores/accountStore";
import { getSetting, setSetting, getSecureSetting, setSecureSetting } from "@/services/db/settings";
import { getDbStatus, setDatabasePassword, removeDatabasePassword, getDbStorageStats, compactDatabase } from "@/services/security/dbLock";
import {
  BASE_URL_SETTINGS,
  DEFAULT_BASE_URLS,
  DEFAULT_MODELS,
  MODEL_SETTINGS,
  PROVIDER_MODELS,
  type AiProvider,
} from "@/services/ai/types";

const AI_API_KEY_SETTINGS: Record<AiProvider, string> = {
  claude: "claude_api_key",
  openai: "openai_api_key",
  gemini: "gemini_api_key",
  ollama: "ollama_api_key",
  copilot: "copilot_api_key",
};
import {
  deleteAccount,
  getAccount,
  updateAccountOAuthCredentials,
  type DbAccount,
} from "@/services/db/accounts";
import {
  getPendingOpsCount,
  getFailedOpsCount,
  retryFailedOperations,
  clearFailedOperations,
} from "@/services/db/pendingOperations";
import { THUNDERBIRD_MICROSOFT_CLIENT_ID } from "@/services/oauth/providers";
import { removeClient, reauthorizeAccount } from "@/services/gmail/tokenManager";
import { triggerSync, forceFullSync, resyncAccount } from "@/services/gmail/syncManager";
import {
  registerComposeShortcut,
  getCurrentShortcut,
  DEFAULT_SHORTCUT,
} from "@/services/globalShortcut";
import {
  ArrowLeft,
  RefreshCw,
  Settings,
  PenLine,
  Bell,
  Filter,
  Users,
  UserCircle,
  Keyboard,
  Sparkles,
  Check,
  Mail,
  Info,
  ExternalLink,
  Github,
  Scale,
  Globe,
  Download,
  ChevronUp,
  ChevronDown,
  RotateCcw,
  Eye,
  EyeOff,
  Search,
  X,
  type LucideIcon,
} from "lucide-react";
import { SignatureEditor } from "./SignatureEditor";
import { TemplateEditor } from "./TemplateEditor";
import { FilterEditor } from "./FilterEditor";
import { LabelEditor } from "./LabelEditor";
import { ContactEditor } from "./ContactEditor";
import { SubscriptionManager } from "./SubscriptionManager";
import { SmartFolderEditor } from "./SmartFolderEditor";
import { QuickStepEditor } from "./QuickStepEditor";
import { SmartLabelEditor } from "./SmartLabelEditor";
import { SyncAuditSection } from "./SyncAuditSection";
import { SHORTCUTS, getDefaultKeyMap } from "@/constants/shortcuts";
import { useShortcutStore } from "@/stores/shortcutStore";
import { COLOR_THEMES } from "@/constants/themes";
import {
  getAliasesForAccount,
  setDefaultAlias,
  mapDbAlias,
  type SendAsAlias,
} from "@/services/db/sendAsAliases";
import { ALL_NAV_ITEMS } from "@/components/layout/Sidebar";
import type { SidebarNavItem } from "@/stores/uiStore";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/TextField";
import { SUPPORTED_LANGUAGES, useTranslation, type AppLanguage, type TranslationKey } from "@/i18n";
import appIcon from "@/assets/icon.png";

type SettingsTab = "general" | "notifications" | "composing" | "mail-rules" | "people" | "accounts" | "shortcuts" | "ai" | "about";
export type AccountOAuthKind = "google" | "microsoft" | "yahoo" | null;

export function getAccountOAuthKind(dbAccount: DbAccount | null): AccountOAuthKind {
  if (!dbAccount || dbAccount.provider === "caldav") return null;
  if (dbAccount.provider !== "imap") return "google";
  if (dbAccount.auth_method !== "oauth2") return null;
  const oauthProvider = dbAccount.oauth_provider?.toLowerCase() ?? "";
  if (oauthProvider === "google") return "google";
  if (oauthProvider === "yahoo") return "yahoo";
  if (oauthProvider === "microsoft" || oauthProvider.startsWith("microsoft:")) return "microsoft";
  return null;
}

function SecretTextField({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <TextField
        label={label}
        size="md"
        type={visible ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        className="[&_input]:pr-9"
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? `${t("common.hide")} ${label}` : `${t("common.show")} ${label}`}
        title={visible ? t("common.hide") : t("common.show")}
        className="absolute right-2.5 bottom-2 text-text-tertiary hover:text-text-primary transition-colors"
      >
        {visible ? <EyeOff size={15} /> : <Eye size={15} />}
      </button>
    </div>
  );
}

const tabs: { id: SettingsTab; labelKey: TranslationKey; icon: LucideIcon; keywords: string }[] = [
  { id: "general", labelKey: "settings.tab.general", icon: Settings, keywords: "language theme dark light reading pane density font accent color quote signature image phishing cache lock pin sidebar startup ngôn ngữ giao diện cỡ chữ trích dẫn chữ ký ảnh khóa" },
  { id: "notifications", labelKey: "settings.tab.notifications", icon: Bell, keywords: "notifications alert smart vip category thông báo cảnh báo" },
  { id: "composing", labelKey: "settings.tab.composing", icon: PenLine, keywords: "reply send archive mark read undo delay alias signature template soạn thư trả lời hoàn tác chữ ký mẫu thư" },
  { id: "mail-rules", labelKey: "settings.tab.mail-rules", icon: Filter, keywords: "filter rule label smart folder quick step bundle bộ lọc nhãn thư mục thông minh" },
  { id: "people", labelKey: "settings.tab.people", icon: Users, keywords: "contact people subscription unsubscribe danh bạ liên hệ hủy đăng ký" },
  { id: "accounts", labelKey: "settings.tab.accounts", icon: UserCircle, keywords: "account gmail imap smtp oauth sync audit caldav tài khoản đồng bộ" },
  { id: "shortcuts", labelKey: "settings.tab.shortcuts", icon: Keyboard, keywords: "keyboard shortcut keybind global hotkey phím tắt" },
  { id: "ai", labelKey: "settings.tab.ai", icon: Sparkles, keywords: "ai claude openai gemini ollama copilot model api key writing style trí tuệ nhân tạo" },
  { id: "about", labelKey: "settings.tab.about", icon: Info, keywords: "about version update license github giới thiệu phiên bản cập nhật" },
];

export function SettingsPage() {
  const { t, language } = useTranslation();
  const setLanguage = useUIStore((s) => s.setLanguage);
  const theme = useUIStore((s) => s.theme);
  const setTheme = useUIStore((s) => s.setTheme);
  const readingPanePosition = useUIStore((s) => s.readingPanePosition);
  const setReadingPanePosition = useUIStore((s) => s.setReadingPanePosition);
  const emailDensity = useUIStore((s) => s.emailDensity);
  const setEmailDensity = useUIStore((s) => s.setEmailDensity);
  const fontScale = useUIStore((s) => s.fontScale);
  const setFontScale = useUIStore((s) => s.setFontScale);
  const colorTheme = useUIStore((s) => s.colorTheme);
  const setColorTheme = useUIStore((s) => s.setColorTheme);
  const defaultReplyMode = useUIStore((s) => s.defaultReplyMode);
  const setDefaultReplyMode = useUIStore((s) => s.setDefaultReplyMode);
  const markAsReadBehavior = useUIStore((s) => s.markAsReadBehavior);
  const setMarkAsReadBehavior = useUIStore((s) => s.setMarkAsReadBehavior);
  const sendAndArchive = useUIStore((s) => s.sendAndArchive);
  const setSendAndArchive = useUIStore((s) => s.setSendAndArchive);
  const inboxViewMode = useUIStore((s) => s.inboxViewMode);
  const setInboxViewMode = useUIStore((s) => s.setInboxViewMode);
  const reduceMotion = useUIStore((s) => s.reduceMotion);
  const setReduceMotion = useUIStore((s) => s.setReduceMotion);
  const autoCollapseQuotes = useUIStore((s) => s.autoCollapseQuotes);
  const setAutoCollapseQuotes = useUIStore((s) => s.setAutoCollapseQuotes);
  const autoCollapseSignatures = useUIStore((s) => s.autoCollapseSignatures);
  const setAutoCollapseSignatures = useUIStore((s) => s.setAutoCollapseSignatures);
  const accounts = useAccountStore((s) => s.accounts);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const syncStatusByAccount = useAccountStore((s) => s.syncStatusByAccount) ?? {};
  const setActiveAccount = useAccountStore((s) => s.setActiveAccount);
  const removeAccountFromStore = useAccountStore((s) => s.removeAccount);
  const [selectedDbAccount, setSelectedDbAccount] = useState<DbAccount | null>(null);
  const [settingsSearch, setSettingsSearch] = useState("");
  const { tab } = useParams({ strict: false }) as { tab?: string };
  const activeTab = (tab && tabs.some((t) => t.id === tab) ? tab : "general") as SettingsTab;
  const setActiveTab = (t: SettingsTab) => navigateToSettings(t);
  const normalizedSearch = settingsSearch.trim().toLowerCase();
  const visibleTabs = normalizedSearch
    ? tabs.filter(
      (item) =>
        t(item.labelKey).toLowerCase().includes(normalizedSearch) ||
        item.keywords.includes(normalizedSearch),
    )
    : tabs;
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);
  const [notifTestStatus, setNotifTestStatus] = useState<"idle" | "sent" | "error">("idle");
  const [notifTestError, setNotifTestError] = useState<string | null>(null);
  const [undoSendDelay, setUndoSendDelay] = useState("5");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [apiSettingsSaved, setApiSettingsSaved] = useState(false);
  const [msClientId, setMsClientId] = useState("");
  const [msClientSecret, setMsClientSecret] = useState("");
  const [msTenantId, setMsTenantId] = useState("");
  const [msSettingsSaved, setMsSettingsSaved] = useState(false);
  const [yahooClientId, setYahooClientId] = useState("");
  const [yahooClientSecret, setYahooClientSecret] = useState("");
  const [yahooSettingsSaved, setYahooSettingsSaved] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncPeriodDays, setSyncPeriodDays] = useState("0");
  const [blockRemoteImages, setBlockRemoteImages] = useState(true);
  const [phishingDetectionEnabled, setPhishingDetectionEnabled] = useState(true);
  const [phishingSensitivity, setPhishingSensitivity] = useState<"low" | "default" | "high">("default");
  const [autostartEnabled, setAutostartEnabled] = useState(false);
  const [aiProvider, setAiProvider] = useState<AiProvider>("claude");
  const [aiApiKeys, setAiApiKeys] = useState<Record<AiProvider, string>>({
    claude: "",
    openai: "",
    gemini: "",
    ollama: "",
    copilot: "",
  });
  const [aiBaseUrls, setAiBaseUrls] = useState<Record<AiProvider, string>>({
    claude: "",
    openai: "",
    gemini: "",
    ollama: "http://localhost:11434",
    copilot: "",
  });
  const [aiModels, setAiModels] = useState<Record<AiProvider, string>>({
    claude: DEFAULT_MODELS.claude,
    openai: DEFAULT_MODELS.openai,
    gemini: DEFAULT_MODELS.gemini,
    ollama: DEFAULT_MODELS.ollama,
    copilot: DEFAULT_MODELS.copilot,
  });
  const [aiEnabled, setAiEnabled] = useState(true);
  const [aiAutoCategorize, setAiAutoCategorize] = useState(true);
  const [aiAutoSummarize, setAiAutoSummarize] = useState(true);
  const [aiQuickRepliesReceived, setAiQuickRepliesReceived] = useState(true);
  const [aiQuickRepliesSent, setAiQuickRepliesSent] = useState(false);
  const [aiKeySaved, setAiKeySaved] = useState(false);
  const [aiTesting, setAiTesting] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<"success" | "fail" | null>(null);
  const [aiAutoDraftEnabled, setAiAutoDraftEnabled] = useState(true);
  const [aiWritingStyleEnabled, setAiWritingStyleEnabled] = useState(true);
  const [styleAnalyzing, setStyleAnalyzing] = useState(false);
  const [styleAnalyzeDone, setStyleAnalyzeDone] = useState(false);
  const [cacheMaxMb, setCacheMaxMb] = useState("500");
  const [cacheSizeMb, setCacheSizeMb] = useState<number | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  const [dbSizeLabel, setDbSizeLabel] = useState<string | null>(null);
  const [compactingDb, setCompactingDb] = useState(false);
  const [compactDbNotice, setCompactDbNotice] = useState<string | null>(null);
  const [reauthStatus, setReauthStatus] = useState<Record<string, "idle" | "authorizing" | "done" | "error">>({});
  const [reauthError, setReauthError] = useState<Record<string, string | null>>({});
  const [resyncStatus, setResyncStatus] = useState<Record<string, "idle" | "syncing" | "done" | "error">>({});
  const [autoArchiveCategories, setAutoArchiveCategories] = useState<Set<string>>(() => new Set());
  const [smartNotifications, setSmartNotifications] = useState(true);
  const [notifyCategories, setNotifyCategories] = useState<Set<string>>(() => new Set(["Primary"]));
  const [vipSenders, setVipSenders] = useState<{ email_address: string; display_name: string | null }[]>([]);
  const [newVipEmail, setNewVipEmail] = useState("");
  const [appLockEnabled, setAppLockEnabledState] = useState(false);
  const [appLockHasPin, setAppLockHasPin] = useState(false);
  const [appLockHelloEnabled, setAppLockHelloEnabled] = useState(false);
  const [appLockHelloAvailable, setAppLockHelloAvailable] = useState(false);
  const [appLockTimeout, setAppLockTimeout] = useState(5);
  const [showPinForm, setShowPinForm] = useState(false);
  const [newPinValue, setNewPinValue] = useState("");
  const [confirmPinValue, setConfirmPinValue] = useState("");
  const [pinFormError, setPinFormError] = useState<string | null>(null);
  const [pinSavedNotice, setPinSavedNotice] = useState(false);
  const [dbEncrypted, setDbEncrypted] = useState(false);
  const [dbFormMode, setDbFormMode] = useState<"none" | "set" | "change" | "remove">("none");
  const [dbCurrentPassword, setDbCurrentPassword] = useState("");
  const [dbNewPassword, setDbNewPassword] = useState("");
  const [dbConfirmPassword, setDbConfirmPassword] = useState("");
  const [dbBusy, setDbBusy] = useState(false);
  const [dbFormError, setDbFormError] = useState<string | null>(null);
  const [dbNotice, setDbNotice] = useState<string | null>(null);

  // Load settings from DB
  useEffect(() => {
    async function load() {
      const notif = await getSetting("notifications_enabled");
      setNotificationsEnabled(notif !== "false");
      const delay = await getSetting("undo_send_delay_seconds");
      setUndoSendDelay(delay ?? "5");
      const blockImg = await getSetting("block_remote_images");
      setBlockRemoteImages(blockImg !== "false");
      const phishingEnabled = await getSetting("phishing_detection_enabled");
      setPhishingDetectionEnabled(phishingEnabled !== "false");
      const phishingSens = await getSetting("phishing_sensitivity");
      if (phishingSens === "low" || phishingSens === "high") setPhishingSensitivity(phishingSens);

      // Load autostart state
      try {
        const { isEnabled } = await import("@tauri-apps/plugin-autostart");
        setAutostartEnabled(await isEnabled());
      } catch {
        // autostart plugin may not be available in dev
      }

      // Load AI settings
      const provider = await getSetting("ai_provider");
      if (provider === "openai" || provider === "gemini" || provider === "ollama" || provider === "copilot") setAiProvider(provider);
      const providers: AiProvider[] = ["claude", "openai", "gemini", "ollama", "copilot"];
      const [loadedModels, loadedUrls, loadedKeys] = await Promise.all([
        Promise.all(providers.map((p) => getSetting(MODEL_SETTINGS[p]))),
        Promise.all(providers.map((p) => getSetting(BASE_URL_SETTINGS[p]))),
        Promise.all(providers.map((p) => getSecureSetting(AI_API_KEY_SETTINGS[p]))),
      ]);
      setAiModels((prev) => {
        const next = { ...prev };
        providers.forEach((p, idx) => {
          if (loadedModels[idx]) next[p] = loadedModels[idx]!;
        });
        return next;
      });
      setAiBaseUrls((prev) => {
        const next = { ...prev };
        providers.forEach((p, idx) => {
          if (loadedUrls[idx] !== null) next[p] = loadedUrls[idx]!;
        });
        return next;
      });
      setAiApiKeys((prev) => {
        const next = { ...prev };
        providers.forEach((p, idx) => {
          next[p] = loadedKeys[idx] ?? "";
        });
        return next;
      });
      const aiEn = await getSetting("ai_enabled");
      setAiEnabled(aiEn !== "false");
      const aiCat = await getSetting("ai_auto_categorize");
      setAiAutoCategorize(aiCat !== "false");
      const aiSum = await getSetting("ai_auto_summarize");
      setAiAutoSummarize(aiSum !== "false");
      const aiQrReceived = await getSetting("ai_quick_replies_received");
      setAiQuickRepliesReceived(aiQrReceived !== "false");
      const aiQrSent = await getSetting("ai_quick_replies_sent");
      setAiQuickRepliesSent(aiQrSent === "true");
      const aiDraft = await getSetting("ai_auto_draft_enabled");
      setAiAutoDraftEnabled(aiDraft !== "false");
      const aiStyle = await getSetting("ai_writing_style_enabled");
      setAiWritingStyleEnabled(aiStyle !== "false");

      // Load auto-archive categories
      const autoArchive = await getSetting("auto_archive_categories");
      if (autoArchive) {
        setAutoArchiveCategories(new Set(autoArchive.split(",").map((s) => s.trim()).filter(Boolean)));
      }

      // Load smart notification settings
      const smartNotif = await getSetting("smart_notifications");
      setSmartNotifications(smartNotif !== "false");
      const notifCats = await getSetting("notify_categories");
      if (notifCats) {
        setNotifyCategories(new Set(notifCats.split(",").map((s) => s.trim()).filter(Boolean)));
      }
      try {
        const { getAllVipSenders } = await import("@/services/db/notificationVips");
        const activeId = accounts.find((a) => a.isActive)?.id;
        if (activeId) {
          const vips = await getAllVipSenders(activeId);
          setVipSenders(vips.map((v) => ({ email_address: v.email_address, display_name: v.display_name })));
        }
      } catch {
        // VIP table may not exist yet
      }

      // Load cache settings
      const cacheMax = await getSetting("attachment_cache_max_mb");
      setCacheMaxMb(cacheMax ?? "500");
      try {
        const { getCacheSize } = await import("@/services/attachments/cacheManager");
        const size = await getCacheSize();
        setCacheSizeMb(Math.round(size / (1024 * 1024) * 10) / 10);
      } catch {
        // cache manager may not be available
      }

      // Load App Lock configuration
      try {
        const { getAppLockConfig, checkWindowsHelloAvailable } = await import("@/services/security/appLock");
        const [lockCfg, helloAvail] = await Promise.all([
          getAppLockConfig(),
          checkWindowsHelloAvailable(),
        ]);
        setAppLockEnabledState(lockCfg.enabled);
        setAppLockHasPin(lockCfg.hasPin);
        setAppLockHelloEnabled(lockCfg.windowsHelloEnabled);
        setAppLockTimeout(lockCfg.timeoutMinutes);
        setAppLockHelloAvailable(helloAvail);
      } catch {
        // ignore if appLock unavailable in tests
      }

      // Load Database Password status & storage size
      try {
        const [st, stats] = await Promise.all([getDbStatus(), getDbStorageStats()]);
        setDbEncrypted(st.isEncrypted);
        const totalMb = stats.totalBytes / (1024 * 1024);
        setDbSizeLabel(totalMb >= 1024 ? `${(totalMb / 1024).toFixed(2)} GB` : `${totalMb.toFixed(1)} MB`);
      } catch {
        // ignore if dbLock unavailable in tests
      }
    }
    load();
  }, []);

  const handleNotificationsToggle = useCallback(async () => {
    const newVal = !notificationsEnabled;
    setNotificationsEnabled(newVal);
    await setSetting("notifications_enabled", newVal ? "true" : "false");
    const { setNotificationsEnabled: syncNotifFlag } = await import("@/services/notifications/notificationManager");
    syncNotifFlag(newVal);
  }, [notificationsEnabled]);

  const handleUndoDelayChange = useCallback(async (value: string) => {
    setUndoSendDelay(value);
    await setSetting("undo_send_delay_seconds", value);
  }, []);

  // Load OAuth credentials and sync period scoped to the selected account
  const selectedAccountId = activeAccountId ?? accounts[0]?.id ?? null;
  const selectedAccountSummary = accounts.find((a) => a.id === selectedAccountId) ?? null;
  const selectedAccountEmail = selectedDbAccount?.email ?? selectedAccountSummary?.email ?? null;
  const selectedAccountProvider = selectedDbAccount?.provider ?? selectedAccountSummary?.provider ?? null;
  const selectedOAuthKind = getAccountOAuthKind(selectedDbAccount);

  useEffect(() => {
    let cancelled = false;
    async function loadAccountOAuth() {
      if (!selectedAccountId) {
        if (!cancelled) {
          setSelectedDbAccount(null);
          setClientId("");
          setClientSecret("");
          setMsClientId("");
          setMsClientSecret("");
          setMsTenantId("");
          setYahooClientId("");
          setYahooClientSecret("");
        }
        return;
      }

      setSelectedDbAccount((prev) => (prev?.id === selectedAccountId ? prev : null));
      const [dbAcct, perAccountSyncDays, globalSyncDays] = await Promise.all([
        getAccount(selectedAccountId).catch(() => null),
        getSetting(`sync_period_days_${selectedAccountId}`).catch(() => null),
        getSetting("sync_period_days").catch(() => null),
      ]);
      if (cancelled) return;
      setSelectedDbAccount(dbAcct);
      setSyncPeriodDays(perAccountSyncDays ?? globalSyncDays ?? "0");

      const kind = getAccountOAuthKind(dbAcct);
      if (kind === "google") {
        const [savedId, savedSecret] = await Promise.all([
          getSetting("google_client_id"),
          getSecureSetting("google_client_secret"),
        ]);
        if (cancelled) return;
        setClientId(dbAcct?.oauth_client_id?.trim() || savedId || "");
        setClientSecret(dbAcct?.oauth_client_secret?.trim() || savedSecret || "");
      } else if (kind === "microsoft") {
        const [savedMsId, savedMsSecret, savedMsTenant] = await Promise.all([
          getSetting("microsoft_client_id"),
          getSecureSetting("microsoft_client_secret"),
          getSetting("microsoft_tenant_id"),
        ]);
        if (cancelled) return;
        const acctClientId = dbAcct?.oauth_client_id?.trim() ?? "";
        const customAcctId =
          acctClientId && acctClientId !== THUNDERBIRD_MICROSOFT_CLIENT_ID ? acctClientId : "";
        const acctTenant = dbAcct?.oauth_provider?.startsWith("microsoft:")
          ? dbAcct.oauth_provider.slice("microsoft:".length)
          : "";
        setMsClientId(customAcctId || savedMsId || "");
        setMsClientSecret(dbAcct?.oauth_client_secret?.trim() || savedMsSecret || "");
        setMsTenantId(acctTenant || savedMsTenant || "");
      } else if (kind === "yahoo") {
        setYahooClientId(dbAcct?.oauth_client_id?.trim() || "");
        setYahooClientSecret(dbAcct?.oauth_client_secret?.trim() || "");
      }
    }
    loadAccountOAuth();
    return () => {
      cancelled = true;
    };
  }, [selectedAccountId, accounts.length]);

  const handleSaveApiSettings = useCallback(async () => {
    const trimmedId = clientId.trim();
    const trimmedSecret = clientSecret.trim();
    await setSetting("google_client_id", trimmedId);
    if (trimmedSecret) {
      await setSecureSetting("google_client_secret", trimmedSecret);
    } else {
      await setSetting("google_client_secret", "");
    }
    if (selectedDbAccount?.provider === "imap" && selectedOAuthKind === "google") {
      await updateAccountOAuthCredentials(selectedDbAccount.id, {
        oauthClientId: trimmedId || null,
        oauthClientSecret: trimmedSecret || null,
      });
    }
    setApiSettingsSaved(true);
    setTimeout(() => setApiSettingsSaved(false), 2000);
  }, [clientId, clientSecret, selectedDbAccount, selectedOAuthKind]);

  const handleSaveMicrosoftSettings = useCallback(async () => {
    const trimmedId = msClientId.trim();
    const trimmedSecret = msClientSecret.trim();
    const trimmedTenant = msTenantId.trim();
    await setSetting("microsoft_client_id", trimmedId);
    if (trimmedSecret) {
      await setSecureSetting("microsoft_client_secret", trimmedSecret);
    } else {
      await setSetting("microsoft_client_secret", "");
    }
    await setSetting("microsoft_tenant_id", trimmedTenant);
    if (selectedDbAccount?.provider === "imap" && selectedOAuthKind === "microsoft") {
      await updateAccountOAuthCredentials(selectedDbAccount.id, {
        oauthProvider: trimmedTenant ? `microsoft:${trimmedTenant}` : "microsoft",
        oauthClientId: trimmedId || THUNDERBIRD_MICROSOFT_CLIENT_ID,
        oauthClientSecret: trimmedSecret || null,
      });
    }
    setMsSettingsSaved(true);
    setTimeout(() => setMsSettingsSaved(false), 2000);
  }, [msClientId, msClientSecret, msTenantId, selectedDbAccount, selectedOAuthKind]);

  const handleSaveYahooSettings = useCallback(async () => {
    if (!selectedDbAccount || selectedOAuthKind !== "yahoo") return;
    await updateAccountOAuthCredentials(selectedDbAccount.id, {
      oauthClientId: yahooClientId.trim() || null,
      oauthClientSecret: yahooClientSecret.trim() || null,
    });
    setYahooSettingsSaved(true);
    setTimeout(() => setYahooSettingsSaved(false), 2000);
  }, [selectedDbAccount, selectedOAuthKind, yahooClientId, yahooClientSecret]);

  const getSyncTargetIds = useCallback(() => {
    if (selectedAccountId && selectedAccountProvider !== "caldav") {
      return [selectedAccountId];
    }
    return accounts.filter((a) => a.isActive && a.provider !== "caldav").map((a) => a.id);
  }, [accounts, selectedAccountId, selectedAccountProvider]);

  const handleManualSync = useCallback(async () => {
    const targetIds = getSyncTargetIds();
    if (targetIds.length === 0) return;
    setIsSyncing(true);
    try {
      await triggerSync(targetIds);
    } finally {
      setIsSyncing(false);
    }
  }, [getSyncTargetIds]);

  const handleForceFullSync = useCallback(async () => {
    const targetIds = getSyncTargetIds();
    if (targetIds.length === 0) return;
    setIsSyncing(true);
    try {
      await forceFullSync(targetIds);
    } finally {
      setIsSyncing(false);
    }
  }, [getSyncTargetIds]);

  const handleAutostartToggle = useCallback(async () => {
    try {
      const { enable, disable } = await import("@tauri-apps/plugin-autostart");
      if (autostartEnabled) {
        await disable();
      } else {
        await enable();
      }
      setAutostartEnabled(!autostartEnabled);
    } catch (err) {
      console.error("Failed to toggle autostart:", err);
    }
  }, [autostartEnabled]);

  const handleRemoveAccount = useCallback(
    async (accountId: string) => {
      removeClient(accountId);
      await deleteAccount(accountId);
      removeAccountFromStore(accountId);
    },
    [removeAccountFromStore],
  );

  const handleReauthorizeAccount = useCallback(
    async (accountId: string, email: string) => {
      setReauthStatus((prev) => ({ ...prev, [accountId]: "authorizing" }));
      setReauthError((prev) => ({ ...prev, [accountId]: null }));
      try {
        const { getAccount } = await import("@/services/db/accounts");
        const dbAccount = await getAccount(accountId);
        if (dbAccount?.provider === "imap" && dbAccount.auth_method === "oauth2") {
          const { reauthorizeOAuthImapAccount } = await import("@/services/oauth/oauthTokenManager");
          await reauthorizeOAuthImapAccount(accountId);
        } else {
          await reauthorizeAccount(accountId, email);
        }
        setReauthStatus((prev) => ({ ...prev, [accountId]: "done" }));
        void triggerSync([accountId]);
        setTimeout(() => {
          setReauthStatus((prev) => ({ ...prev, [accountId]: "idle" }));
        }, 3000);
      } catch (err) {
        console.error("Re-authorization failed:", err);
        const msg = err instanceof Error ? err.message : String(err ?? "Re-authorization failed");
        setReauthError((prev) => ({ ...prev, [accountId]: msg }));
        setReauthStatus((prev) => ({ ...prev, [accountId]: "error" }));
        setTimeout(() => {
          setReauthStatus((prev) => ({ ...prev, [accountId]: "idle" }));
        }, 5000);
      }
    },
    [],
  );

  const handleResyncAccount = useCallback(
    async (accountId: string) => {
      setResyncStatus((prev) => ({ ...prev, [accountId]: "syncing" }));
      try {
        await resyncAccount(accountId);
        setResyncStatus((prev) => ({ ...prev, [accountId]: "done" }));
        setTimeout(() => {
          setResyncStatus((prev) => ({ ...prev, [accountId]: "idle" }));
        }, 3000);
      } catch (err) {
        console.error("Resync failed:", err);
        setResyncStatus((prev) => ({ ...prev, [accountId]: "error" }));
        setTimeout(() => {
          setResyncStatus((prev) => ({ ...prev, [accountId]: "idle" }));
        }, 3000);
      }
    },
    [],
  );

  const activeTabDef = tabs.find((t) => t.id === activeTab);

  return (
    <div className="flex-1 flex flex-col min-w-0 overflow-hidden bg-bg-primary/50">
      {/* Header */}
      <div className="flex items-center gap-3 px-5 py-3 border-b border-border-primary shrink-0 bg-bg-primary/60 backdrop-blur-sm">
        <button
          onClick={() => navigateToLabel("inbox")}
          className="p-1.5 -ml-1 rounded-md text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors"
          title={t("settings.backToInbox")}
        >
          <ArrowLeft size={18} />
        </button>
        <h1 className="text-base font-semibold text-text-primary">{t("settings.title")}</h1>
      </div>

      {/* Body: sidebar nav + content */}
      <div className="flex flex-1 min-h-0">
        {/* Vertical tab sidebar */}
        <nav className="w-52 border-r border-border-primary py-2 overflow-y-auto shrink-0 bg-bg-primary/30 flex flex-col">
          <div className="px-3 pb-2">
            <div className="relative">
              <Search
                size={13}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-tertiary pointer-events-none"
              />
              <input
                type="text"
                value={settingsSearch}
                onChange={(e) => {
                  const val = e.target.value;
                  setSettingsSearch(val);
                  const q = val.trim().toLowerCase();
                  if (q) {
                    const firstMatch = tabs.find(
                      (item) =>
                        t(item.labelKey).toLowerCase().includes(q) ||
                        item.keywords.includes(q),
                    );
                    if (firstMatch && firstMatch.id !== activeTab) {
                      setActiveTab(firstMatch.id);
                    }
                  }
                }}
                placeholder={t("settings.searchPlaceholder")}
                aria-label={t("settings.searchPlaceholder")}
                className="w-full bg-bg-tertiary text-text-primary text-xs pl-7 pr-6 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none placeholder:text-text-tertiary"
              />
              {settingsSearch && (
                <button
                  type="button"
                  onClick={() => setSettingsSearch("")}
                  aria-label={t("common.close")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-primary"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>
          {visibleTabs.length === 0 ? (
            <div className="px-4 py-3 text-xs text-text-tertiary">
              {t("settings.searchNoMatch")}
            </div>
          ) : (
            visibleTabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-2.5 w-full px-4 py-2 text-[0.8125rem] transition-colors text-left ${isActive
                    ? "bg-bg-selected text-accent font-medium"
                    : "text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                    }`}
                >
                  <Icon size={15} className="shrink-0" />
                  {t(tab.labelKey)}
                </button>
              );
            })
          )}
        </nav>

        {/* Scrollable content */}
        <div className="flex-1 overflow-y-auto">
          <div className="max-w-2xl px-8 py-6">
            {/* Tab title */}
            {activeTabDef && (
              <div className="mb-6">
                <h2 className="text-lg font-semibold text-text-primary">
                  {t(activeTabDef.labelKey)}
                </h2>
              </div>
            )}

            <div className="space-y-8">
              {activeTab === "general" && (
                <>
                  <Section title={t("settings.general.appearance")}>
                    <SettingRow label={t("settings.general.language")}>
                      <select
                        aria-label={t("settings.general.language")}
                        value={language}
                        onChange={(e) => setLanguage(e.target.value as AppLanguage)}
                        className="w-48 bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                      >
                        {SUPPORTED_LANGUAGES.map((lang) => (
                          <option key={lang.id} value={lang.id}>
                            {lang.label}
                          </option>
                        ))}
                      </select>
                    </SettingRow>
                    <SettingRow label={t("settings.general.theme")}>
                      <select
                        value={theme}
                        onChange={(e) => {
                          const val = e.target.value as "light" | "dark" | "system";
                          setTheme(val);
                          setSetting("theme", val);
                        }}
                        className="w-48 bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                      >
                        <option value="system">{t("settings.general.themeSystem")}</option>
                        <option value="light">{t("settings.general.themeLight")}</option>
                        <option value="dark">{t("settings.general.themeDark")}</option>
                      </select>
                    </SettingRow>
                    <SettingRow label={t("settings.general.readingPane")}>
                      <select
                        value={readingPanePosition}
                        onChange={(e) => {
                          setReadingPanePosition(e.target.value as "right" | "bottom" | "hidden");
                        }}
                        className="w-48 bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                      >
                        <option value="right">{t("settings.general.readingPaneRight")}</option>
                        <option value="bottom">{t("settings.general.readingPaneBottom")}</option>
                        <option value="hidden">{t("settings.general.readingPaneHidden")}</option>
                      </select>
                    </SettingRow>
                    <SettingRow label={t("settings.general.emailDensity")}>
                      <select
                        value={emailDensity}
                        onChange={(e) => {
                          setEmailDensity(e.target.value as "compact" | "default" | "spacious");
                        }}
                        className="w-48 bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                      >
                        <option value="compact">{t("settings.general.densityCompact")}</option>
                        <option value="default">{t("settings.general.densityDefault")}</option>
                        <option value="spacious">{t("settings.general.densitySpacious")}</option>
                      </select>
                    </SettingRow>
                    <SettingRow label={t("settings.general.fontSize")}>
                      <select
                        value={fontScale}
                        onChange={(e) => {
                          setFontScale(e.target.value as "small" | "default" | "large" | "xlarge");
                        }}
                        className="w-48 bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                      >
                        <option value="small">{t("settings.general.fontSmall")}</option>
                        <option value="default">{t("settings.general.fontDefault")}</option>
                        <option value="large">{t("settings.general.fontLarge")}</option>
                        <option value="xlarge">{t("settings.general.fontXlarge")}</option>
                      </select>
                    </SettingRow>
                    <SettingRow label={t("settings.general.accentColor")}>
                      <div className="flex items-center gap-2">
                        {COLOR_THEMES.map((t) => {
                          const isSelected = colorTheme === t.id;
                          return (
                            <button
                              key={t.id}
                              onClick={() => setColorTheme(t.id)}
                              title={t.name}
                              className={`relative w-7 h-7 rounded-full transition-all ${isSelected
                                ? "ring-2 ring-offset-2 ring-offset-bg-primary scale-110"
                                : "hover:scale-105"
                                }`}
                              style={{
                                backgroundColor: t.swatch,
                                boxShadow: isSelected
                                  ? `0 0 0 2px var(--color-bg-primary), 0 0 0 4px ${t.swatch}`
                                  : undefined,
                              }}
                            >
                              {isSelected && (
                                <Check size={14} className="absolute inset-0 m-auto text-white drop-shadow-sm" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </SettingRow>
                    <SettingRow label={t("settings.general.inboxViewMode")}>
                      <select
                        value={inboxViewMode}
                        onChange={(e) => {
                          setInboxViewMode(e.target.value as "unified" | "split");
                        }}
                        className="w-48 bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                      >
                        <option value="unified">{t("settings.general.viewUnified")}</option>
                        <option value="split">{t("settings.general.viewSplit")}</option>
                      </select>
                    </SettingRow>
                    <ToggleRow
                      label={t("settings.general.reduceMotion")}
                      description={t("settings.general.reduceMotionDesc")}
                      checked={reduceMotion}
                      onToggle={() => setReduceMotion(!reduceMotion)}
                    />
                    <ToggleRow
                      label={t("settings.general.autoCollapseQuotes")}
                      description={t("settings.general.autoCollapseQuotesDesc")}
                      checked={autoCollapseQuotes}
                      onToggle={() => setAutoCollapseQuotes(!autoCollapseQuotes)}
                    />
                    <ToggleRow
                      label={t("settings.general.autoCollapseSignatures")}
                      description={t("settings.general.autoCollapseSignaturesDesc")}
                      checked={autoCollapseSignatures}
                      onToggle={() => setAutoCollapseSignatures(!autoCollapseSignatures)}
                    />
                  </Section>

                  <SidebarNavEditor />

                  <Section title={t("settings.general.startup")}>
                    <ToggleRow
                      label={t("settings.general.launchAtLogin")}
                      description={t("settings.general.launchAtLoginDesc")}
                      checked={autostartEnabled}
                      onToggle={handleAutostartToggle}
                    />
                  </Section>

                  <Section title={t("settings.general.privacySecurity")}>
                    <ToggleRow
                      label={t("settings.general.blockRemoteImages")}
                      description={t("settings.general.blockRemoteImagesDesc")}
                      checked={blockRemoteImages}
                      onToggle={async () => {
                        const newVal = !blockRemoteImages;
                        setBlockRemoteImages(newVal);
                        await setSetting("block_remote_images", newVal ? "true" : "false");
                      }}
                    />
                    <ToggleRow
                      label={t("settings.general.phishingDetection")}
                      description={t("settings.general.phishingDetectionDesc")}
                      checked={phishingDetectionEnabled}
                      onToggle={async () => {
                        const newVal = !phishingDetectionEnabled;
                        setPhishingDetectionEnabled(newVal);
                        await setSetting("phishing_detection_enabled", newVal ? "true" : "false");
                      }}
                    />
                    {phishingDetectionEnabled && (
                      <SettingRow label={t("settings.general.detectionSensitivity")}>
                        <select
                          value={phishingSensitivity}
                          onChange={async (e) => {
                            const val = e.target.value as "low" | "default" | "high";
                            setPhishingSensitivity(val);
                            await setSetting("phishing_sensitivity", val);
                          }}
                          className="w-48 bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                        >
                          <option value="low">{t("settings.general.sensitivityLow")}</option>
                          <option value="default">{t("settings.general.sensitivityDefault")}</option>
                          <option value="high">{t("settings.general.sensitivityHigh")}</option>
                        </select>
                      </SettingRow>
                    )}
                  </Section>

                  <Section title={t("appLock.section")}>
                    <ToggleRow
                      label={t("appLock.enableToggle")}
                      description={t("appLock.enableDescription")}
                      checked={appLockEnabled}
                      onToggle={async () => {
                        const { setAppLockEnabled } = await import("@/services/security/appLock");
                        if (!appLockEnabled) {
                          if (!appLockHasPin) {
                            setShowPinForm(true);
                            setPinFormError(null);
                            return;
                          }
                          await setAppLockEnabled(true);
                          setAppLockEnabledState(true);
                        } else {
                          await setAppLockEnabled(false);
                          setAppLockEnabledState(false);
                          setShowPinForm(false);
                        }
                        window.dispatchEvent(new Event("velo-app-lock-updated"));
                      }}
                    />

                    {(showPinForm || (appLockEnabled && !appLockHasPin)) && (
                      <div className="p-3 rounded-lg bg-bg-tertiary/60 border border-border-primary space-y-2.5">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <input
                            type="password"
                            inputMode="numeric"
                            autoComplete="off"
                            placeholder={t("appLock.newPin")}
                            value={newPinValue}
                            onChange={(e) => {
                              setNewPinValue(e.target.value.replace(/\D/g, ""));
                              setPinFormError(null);
                            }}
                            className="bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                          />
                          <input
                            type="password"
                            inputMode="numeric"
                            autoComplete="off"
                            placeholder={t("appLock.confirmPin")}
                            value={confirmPinValue}
                            onChange={(e) => {
                              setConfirmPinValue(e.target.value.replace(/\D/g, ""));
                              setPinFormError(null);
                            }}
                            className="bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                          />
                        </div>
                        {pinFormError && (
                          <p className="text-xs text-danger">{pinFormError}</p>
                        )}
                        <div className="flex items-center gap-2">
                          <Button
                            onClick={async () => {
                              const { isValidPinFormat, setupAppLockPin } = await import("@/services/security/appLock");
                              if (!isValidPinFormat(newPinValue)) {
                                setPinFormError(t("appLock.pinInvalid"));
                                return;
                              }
                              if (newPinValue !== confirmPinValue) {
                                setPinFormError(t("appLock.pinMismatch"));
                                return;
                              }
                              await setupAppLockPin(newPinValue);
                              setAppLockHasPin(true);
                              setAppLockEnabledState(true);
                              setShowPinForm(false);
                              setNewPinValue("");
                              setConfirmPinValue("");
                              setPinFormError(null);
                              setPinSavedNotice(true);
                              setTimeout(() => setPinSavedNotice(false), 2500);
                              window.dispatchEvent(new Event("velo-app-lock-updated"));
                            }}
                          >
                            {t("appLock.savePin")}
                          </Button>
                          <Button
                            variant="secondary"
                            onClick={() => {
                              setShowPinForm(false);
                              setNewPinValue("");
                              setConfirmPinValue("");
                              setPinFormError(null);
                            }}
                            className="bg-bg-tertiary text-text-primary border border-border-primary"
                          >
                            {t("appLock.cancel")}
                          </Button>
                        </div>
                      </div>
                    )}

                    {pinSavedNotice && (
                      <p className="text-xs text-accent">{t("appLock.pinSaved")}</p>
                    )}

                    {appLockHasPin && (
                      <>
                        <ToggleRow
                          label={t("appLock.windowsHelloToggle")}
                          description={
                            appLockHelloAvailable ? undefined : t("appLock.windowsHelloUnavailable")
                          }
                          checked={appLockHelloEnabled}
                          onToggle={async () => {
                            if (!appLockHelloAvailable && !appLockHelloEnabled) return;
                            const { setAppLockWindowsHello } = await import("@/services/security/appLock");
                            const next = !appLockHelloEnabled;
                            await setAppLockWindowsHello(next);
                            setAppLockHelloEnabled(next);
                            window.dispatchEvent(new Event("velo-app-lock-updated"));
                          }}
                        />

                        <SettingRow label={t("appLock.timeoutLabel")}>
                          <select
                            aria-label={t("appLock.timeoutLabel")}
                            value={String(appLockTimeout)}
                            onChange={async (e) => {
                              const minutes = Number(e.target.value);
                              const { setAppLockTimeoutMinutes } = await import("@/services/security/appLock");
                              setAppLockTimeout(minutes);
                              await setAppLockTimeoutMinutes(minutes);
                              window.dispatchEvent(new Event("velo-app-lock-updated"));
                            }}
                            className="w-48 bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                          >
                            <option value="-1">{t("appLock.timeoutStartupOnly")}</option>
                            <option value="0">{t("appLock.timeoutImmediate")}</option>
                            <option value="1">{t("appLock.timeout1m")}</option>
                            <option value="5">{t("appLock.timeout5m")}</option>
                            <option value="15">{t("appLock.timeout15m")}</option>
                            <option value="30">{t("appLock.timeout30m")}</option>
                          </select>
                        </SettingRow>

                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <Button
                            variant="secondary"
                            onClick={() => {
                              setShowPinForm(true);
                              setPinFormError(null);
                            }}
                            className="bg-bg-tertiary text-text-primary border border-border-primary"
                          >
                            {t("appLock.changePin")}
                          </Button>
                          {appLockEnabled && (
                            <Button
                              variant="secondary"
                              onClick={() => {
                                window.dispatchEvent(new Event("velo-lock-app"));
                              }}
                              className="bg-bg-tertiary text-text-primary border border-border-primary"
                            >
                              {t("appLock.lockNow")}
                            </Button>
                          )}
                          <Button
                            variant="secondary"
                            onClick={async () => {
                              const { disableAndClearAppLock } = await import("@/services/security/appLock");
                              await disableAndClearAppLock();
                              setAppLockEnabledState(false);
                              setAppLockHasPin(false);
                              setAppLockHelloEnabled(false);
                              setShowPinForm(false);
                              window.dispatchEvent(new Event("velo-app-lock-updated"));
                            }}
                            className="bg-bg-tertiary text-danger border border-border-primary"
                          >
                            {t("appLock.removePin")}
                          </Button>
                        </div>
                      </>
                    )}
                  </Section>

                  <Section title={t("dbLock.section")}>
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <span className="text-sm text-text-primary font-medium">
                          {dbEncrypted ? t("dbLock.protectedLabel") : t("dbLock.notProtectedLabel")}
                        </span>
                        <p className="text-xs text-text-tertiary mt-0.5">
                          {dbEncrypted ? t("dbLock.protectedDesc") : t("dbLock.notProtectedDesc")}
                        </p>
                      </div>
                    </div>

                    {dbFormMode === "none" && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {!dbEncrypted ? (
                          <Button
                            variant="secondary"
                            onClick={() => {
                              setDbFormMode("set");
                              setDbCurrentPassword("");
                              setDbNewPassword("");
                              setDbConfirmPassword("");
                              setDbFormError(null);
                              setDbNotice(null);
                            }}
                            className="bg-bg-tertiary text-text-primary border border-border-primary"
                          >
                            {t("dbLock.setPasswordBtn")}
                          </Button>
                        ) : (
                          <>
                            <Button
                              variant="secondary"
                              onClick={() => {
                                setDbFormMode("change");
                                setDbCurrentPassword("");
                                setDbNewPassword("");
                                setDbConfirmPassword("");
                                setDbFormError(null);
                                setDbNotice(null);
                              }}
                              className="bg-bg-tertiary text-text-primary border border-border-primary"
                            >
                              {t("dbLock.changePasswordBtn")}
                            </Button>
                            <Button
                              variant="secondary"
                              onClick={() => {
                                setDbFormMode("remove");
                                setDbCurrentPassword("");
                                setDbNewPassword("");
                                setDbConfirmPassword("");
                                setDbFormError(null);
                                setDbNotice(null);
                              }}
                              className="bg-bg-tertiary text-danger border border-border-primary"
                            >
                              {t("dbLock.removePasswordBtn")}
                            </Button>
                          </>
                        )}
                      </div>
                    )}

                    {dbFormMode !== "none" && (
                      <div className="p-3 rounded-lg bg-bg-tertiary/60 border border-border-primary space-y-2.5">
                        {(dbFormMode === "change" || dbFormMode === "remove") && (
                          <input
                            type="password"
                            autoComplete="off"
                            placeholder={t("dbLock.currentPassword")}
                            aria-label={t("dbLock.currentPassword")}
                            value={dbCurrentPassword}
                            disabled={dbBusy}
                            onChange={(e) => {
                              setDbCurrentPassword(e.target.value);
                              setDbFormError(null);
                            }}
                            className="w-full bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                          />
                        )}
                        {(dbFormMode === "set" || dbFormMode === "change") && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <input
                              type="password"
                              autoComplete="off"
                              placeholder={t("dbLock.newPassword")}
                              aria-label={t("dbLock.newPassword")}
                              value={dbNewPassword}
                              disabled={dbBusy}
                              onChange={(e) => {
                                setDbNewPassword(e.target.value);
                                setDbFormError(null);
                              }}
                              className="bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                            />
                            <input
                              type="password"
                              autoComplete="off"
                              placeholder={t("dbLock.confirmPassword")}
                              aria-label={t("dbLock.confirmPassword")}
                              value={dbConfirmPassword}
                              disabled={dbBusy}
                              onChange={(e) => {
                                setDbConfirmPassword(e.target.value);
                                setDbFormError(null);
                              }}
                              className="bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                            />
                          </div>
                        )}
                        {dbFormError && (
                          <p role="alert" className="text-xs text-danger">{dbFormError}</p>
                        )}
                        {dbBusy && (
                          <p className="text-xs text-text-secondary">{t("dbLock.processingNotice")}</p>
                        )}
                        <div className="flex items-center gap-2">
                          <Button
                            disabled={dbBusy}
                            onClick={async () => {
                              setDbFormError(null);
                              if ((dbFormMode === "change" || dbFormMode === "remove") && !dbCurrentPassword) {
                                setDbFormError(t("dbLock.currentRequired"));
                                return;
                              }
                              if (dbFormMode === "set" || dbFormMode === "change") {
                                if (dbNewPassword.length < 4) {
                                  setDbFormError(t("dbLock.passwordTooShort"));
                                  return;
                                }
                                if (dbNewPassword !== dbConfirmPassword) {
                                  setDbFormError(t("dbLock.passwordMismatch"));
                                  return;
                                }
                              }
                              setDbBusy(true);
                              try {
                                if (dbFormMode === "remove") {
                                  const st = await removeDatabasePassword(dbCurrentPassword);
                                  setDbEncrypted(st.isEncrypted);
                                  setDbNotice(t("dbLock.removedNotice"));
                                } else {
                                  const st = await setDatabasePassword(
                                    dbFormMode === "change" ? dbCurrentPassword : null,
                                    dbNewPassword,
                                  );
                                  setDbEncrypted(st.isEncrypted);
                                  setDbNotice(t("dbLock.savedNotice"));
                                }
                                setDbFormMode("none");
                                setDbCurrentPassword("");
                                setDbNewPassword("");
                                setDbConfirmPassword("");
                                setTimeout(() => setDbNotice(null), 3000);
                              } catch (err) {
                                const msg =
                                  typeof err === "string" && err.trim()
                                    ? err
                                    : err instanceof Error && err.message
                                      ? err.message
                                      : t("dbLock.actionFailed");
                                setDbFormError(msg);
                              } finally {
                                setDbBusy(false);
                              }
                            }}
                          >
                            {dbFormMode === "remove" ? t("dbLock.confirmRemove") : t("dbLock.savePassword")}
                          </Button>
                          <Button
                            variant="secondary"
                            disabled={dbBusy}
                            onClick={() => {
                              setDbFormMode("none");
                              setDbCurrentPassword("");
                              setDbNewPassword("");
                              setDbConfirmPassword("");
                              setDbFormError(null);
                            }}
                            className="bg-bg-tertiary text-text-primary border border-border-primary"
                          >
                            {t("dbLock.cancel")}
                          </Button>
                        </div>
                      </div>
                    )}

                    {dbNotice && (
                      <p className="text-xs text-accent">{dbNotice}</p>
                    )}
                  </Section>

                  <Section title={t("settings.general.storage")}>
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="text-sm text-text-secondary">{t("settings.general.attachmentCache")}</span>
                        <p className="text-xs text-text-tertiary mt-0.5">
                          {cacheSizeMb !== null ? t("settings.general.cacheUsed", { size: cacheSizeMb }) : t("settings.general.calculating")}
                        </p>
                      </div>
                      <Button
                        variant="secondary"
                        onClick={async () => {
                          setClearingCache(true);
                          try {
                            const { clearAllCache } = await import("@/services/attachments/cacheManager");
                            await clearAllCache();
                            setCacheSizeMb(0);
                          } catch (err) {
                            console.error("Failed to clear cache:", err);
                          } finally {
                            setClearingCache(false);
                          }
                        }}
                        disabled={clearingCache}
                        className="bg-bg-tertiary text-text-primary border border-border-primary"
                      >
                        {clearingCache ? t("settings.general.clearing") : t("settings.general.clearCache")}
                      </Button>
                    </div>
                    <SettingRow label={t("settings.general.maxCacheSize")}>
                      <select
                        value={cacheMaxMb}
                        onChange={async (e) => {
                          const val = e.target.value;
                          setCacheMaxMb(val);
                          await setSetting("attachment_cache_max_mb", val);
                        }}
                        className="w-48 bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                      >
                        <option value="100">100 MB</option>
                        <option value="250">250 MB</option>
                        <option value="500">500 MB</option>
                        <option value="1000">1 GB</option>
                        <option value="2000">2 GB</option>
                        <option value="5000">5 GB</option>
                        <option value="10000">10 GB</option>
                      </select>
                    </SettingRow>
                    <div className="flex items-center justify-between pt-2 border-t border-border-secondary">
                      <div>
                        <span className="text-sm text-text-secondary">{t("settings.general.databaseStorage")}</span>
                        <p className="text-xs text-text-tertiary mt-0.5">
                          {dbSizeLabel !== null
                            ? t("settings.general.databaseSize", { size: dbSizeLabel })
                            : t("settings.general.calculating")}
                        </p>
                        {compactDbNotice && (
                          <p className="text-xs text-accent mt-1">{compactDbNotice}</p>
                        )}
                      </div>
                      <Button
                        variant="secondary"
                        onClick={async () => {
                          setCompactingDb(true);
                          setCompactDbNotice(null);
                          try {
                            const stats = await compactDatabase();
                            const totalMb = stats.totalBytes / (1024 * 1024);
                            setDbSizeLabel(totalMb >= 1024 ? `${(totalMb / 1024).toFixed(2)} GB` : `${totalMb.toFixed(1)} MB`);
                            setCompactDbNotice(t("settings.general.compactDbDone"));
                            setTimeout(() => setCompactDbNotice(null), 3000);
                          } catch (err) {
                            console.error("Failed to compact DB:", err);
                          } finally {
                            setCompactingDb(false);
                          }
                        }}
                        disabled={compactingDb}
                        className="bg-bg-tertiary text-text-primary border border-border-primary"
                      >
                        {compactingDb ? t("settings.general.compactingDb") : t("settings.general.compactDb")}
                      </Button>
                    </div>
                  </Section>
                </>
              )}

              {activeTab === "notifications" && (
                <>
                  <Section title={t("settings.notifications.section")}>
                    <ToggleRow
                      label={t("settings.notifications.enable")}
                      checked={notificationsEnabled}
                      onToggle={handleNotificationsToggle}
                    />
                    <div className="flex items-center gap-3 pt-1">
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<Bell size={13} />}
                        onClick={async () => {
                          setNotifTestStatus("idle");
                          setNotifTestError(null);
                          try {
                            const { sendTestNotification } = await import("@/services/notifications/notificationManager");
                            await sendTestNotification();
                            setNotifTestStatus("sent");
                            setTimeout(() => setNotifTestStatus("idle"), 3000);
                          } catch (err) {
                            setNotifTestStatus("error");
                            setNotifTestError(err instanceof Error ? err.message : String(err));
                          }
                        }}
                        disabled={!notificationsEnabled}
                      >
                        {t("settings.notifications.testButton")}
                      </Button>
                      {notifTestStatus === "sent" && (
                        <span className="text-xs text-accent">{t("settings.notifications.testSent")}</span>
                      )}
                      {notifTestStatus === "error" && notifTestError && (
                        <span className="text-xs text-danger">{notifTestError}</span>
                      )}
                    </div>
                    <ToggleRow
                      label={t("settings.notifications.smart")}
                      description={t("settings.notifications.smartDesc")}
                      checked={smartNotifications}
                      onToggle={async () => {
                        const newVal = !smartNotifications;
                        setSmartNotifications(newVal);
                        await setSetting("smart_notifications", newVal ? "true" : "false");
                      }}
                    />
                  </Section>

                  {smartNotifications && (
                    <>
                      <Section title={t("settings.notifications.categoryFilters")}>
                        <div>
                          <span className="text-sm text-text-secondary">{t("settings.notifications.notifyCategories")}</span>
                          <div className="flex flex-wrap gap-2 mt-2">
                            {(["Primary", "Updates", "Promotions", "Social", "Newsletters"] as const).map((cat) => (
                              <button
                                key={cat}
                                onClick={async () => {
                                  const next = new Set(notifyCategories);
                                  if (next.has(cat)) next.delete(cat);
                                  else next.add(cat);
                                  setNotifyCategories(next);
                                  await setSetting("notify_categories", [...next].join(","));
                                }}
                                className={`px-2.5 py-1 text-xs rounded-full transition-colors border ${notifyCategories.has(cat)
                                  ? "bg-accent/15 text-accent border-accent/30"
                                  : "bg-bg-tertiary text-text-tertiary border-border-primary hover:text-text-primary"
                                  }`}
                              >
                                {t(`category.${cat}`)}
                              </button>
                            ))}
                          </div>
                        </div>
                      </Section>

                      <Section title={t("settings.notifications.vipSenders")}>
                        <p className="text-xs text-text-tertiary mb-2">
                          {t("settings.notifications.vipDesc")}
                        </p>
                        <div className="space-y-1.5">
                          {vipSenders.map((vip) => (
                            <div key={vip.email_address} className="flex items-center justify-between py-1.5 px-3 bg-bg-secondary rounded-md">
                              <span className="text-xs text-text-primary truncate">
                                {vip.display_name ? `${vip.display_name} (${vip.email_address})` : vip.email_address}
                              </span>
                              <button
                                onClick={async () => {
                                  const activeId = accounts.find((a) => a.isActive)?.id;
                                  if (!activeId) return;
                                  const { removeVipSender } = await import("@/services/db/notificationVips");
                                  await removeVipSender(activeId, vip.email_address);
                                  setVipSenders((prev) => prev.filter((v) => v.email_address !== vip.email_address));
                                }}
                                className="text-xs text-danger hover:text-danger/80 ml-2 shrink-0"
                              >
                                {t("common.remove")}
                              </button>
                            </div>
                          ))}
                        </div>
                        <div className="flex gap-2 mt-2">
                          <input
                            type="email"
                            value={newVipEmail}
                            onChange={(e) => setNewVipEmail(e.target.value)}
                            placeholder="email@example.com"
                            className="flex-1 px-3 py-1.5 bg-bg-tertiary border border-border-primary rounded-md text-xs text-text-primary outline-none focus:border-accent"
                            onKeyDown={async (e) => {
                              if (e.key !== "Enter" || !newVipEmail.trim()) return;
                              const activeId = accounts.find((a) => a.isActive)?.id;
                              if (!activeId) return;
                              const { addVipSender } = await import("@/services/db/notificationVips");
                              await addVipSender(activeId, newVipEmail.trim());
                              setVipSenders((prev) => [...prev, { email_address: newVipEmail.trim().toLowerCase(), display_name: null }]);
                              setNewVipEmail("");
                            }}
                          />
                          <Button
                            variant="primary"
                            onClick={async () => {
                              if (!newVipEmail.trim()) return;
                              const activeId = accounts.find((a) => a.isActive)?.id;
                              if (!activeId) return;
                              const { addVipSender } = await import("@/services/db/notificationVips");
                              await addVipSender(activeId, newVipEmail.trim());
                              setVipSenders((prev) => [...prev, { email_address: newVipEmail.trim().toLowerCase(), display_name: null }]);
                              setNewVipEmail("");
                            }}
                            disabled={!newVipEmail.trim()}
                          >
                            {t("common.add")}
                          </Button>
                        </div>
                      </Section>
                    </>
                  )}
                </>
              )}

              {activeTab === "composing" && (
                <>
                  <Section title={t("settings.composing.sendingSection")}>
                    <SettingRow label={t("settings.composing.undoSendDelay")}>
                      <select
                        value={undoSendDelay}
                        onChange={(e) => handleUndoDelayChange(e.target.value)}
                        className="w-48 bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                      >
                        <option value="5">{t("settings.composing.undoSendSeconds", { seconds: 5 })}</option>
                        <option value="10">{t("settings.composing.undoSendSeconds", { seconds: 10 })}</option>
                        <option value="30">{t("settings.composing.undoSendSeconds", { seconds: 30 })}</option>
                      </select>
                    </SettingRow>
                    <ToggleRow
                      label={t("settings.composing.sendAndArchive")}
                      description={t("settings.composing.sendAndArchiveDescAlt")}
                      checked={sendAndArchive}
                      onToggle={() => setSendAndArchive(!sendAndArchive)}
                    />
                  </Section>

                  <Section title={t("settings.composing.behaviorSection")}>
                    <SettingRow label={t("settings.composing.defaultReplyAction")}>
                      <select
                        value={defaultReplyMode}
                        onChange={(e) => {
                          setDefaultReplyMode(e.target.value as "reply" | "replyAll");
                        }}
                        className="w-48 bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                      >
                        <option value="reply">{t("settings.composing.reply")}</option>
                        <option value="replyAll">{t("settings.composing.replyAll")}</option>
                      </select>
                    </SettingRow>
                    <SettingRow label={t("settings.composing.markAsRead")}>
                      <select
                        value={markAsReadBehavior}
                        onChange={(e) => {
                          setMarkAsReadBehavior(e.target.value as "instant" | "2s" | "manual");
                        }}
                        className="w-48 bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                      >
                        <option value="instant">{t("settings.composing.markReadInstant")}</option>
                        <option value="2s">{t("settings.composing.markRead2s")}</option>
                        <option value="manual">{t("settings.composing.markReadManual")}</option>
                      </select>
                    </SettingRow>
                  </Section>

                  <Section title={t("settings.composing.signatures")}>
                    <SignatureEditor />
                  </Section>

                  <Section title={t("settings.composing.templatesTitle")}>
                    <TemplateEditor />
                  </Section>
                </>
              )}

              {activeTab === "mail-rules" && (
                <>
                  <Section title={t("settings.rules.labels")}>
                    <p className="text-xs text-text-tertiary mb-3">
                      {t("settings.rules.labelsDesc")}
                    </p>
                    <LabelEditor />
                  </Section>

                  <Section title={t("settings.rules.filters")}>
                    <p className="text-xs text-text-tertiary mb-3">
                      {t("settings.rules.filtersDesc")}
                    </p>
                    <FilterEditor />
                  </Section>

                  <Section title={t("settings.rules.smartLabels")}>
                    <p className="text-xs text-text-tertiary mb-3">
                      {t("settings.rules.smartLabelsDesc")}
                    </p>
                    <SmartLabelEditor />
                  </Section>

                  <Section title={t("settings.rules.smartFolders")}>
                    <p className="text-xs text-text-tertiary mb-3">
                      {t("settings.rules.smartFoldersDescPrefix")}
                      <code className="bg-bg-tertiary px-1 rounded">is:unread</code>, <code className="bg-bg-tertiary px-1 rounded">from:</code>, <code className="bg-bg-tertiary px-1 rounded">has:attachment</code>, <code className="bg-bg-tertiary px-1 rounded">after:</code>.
                    </p>
                    <SmartFolderEditor />
                  </Section>

                  <Section title={t("settings.rules.quickSteps")}>
                    <p className="text-xs text-text-tertiary mb-3">
                      {t("settings.rules.quickStepsDesc")}
                    </p>
                    <QuickStepEditor />
                  </Section>
                </>
              )}

              {activeTab === "people" && (
                <>
                  <Section title={t("settings.people.contacts")}>
                    <p className="text-xs text-text-tertiary mb-3">
                      {t("settings.people.contactsDesc")}
                    </p>
                    <ContactEditor />
                  </Section>

                  <Section title={t("settings.people.subscriptions")}>
                    <p className="text-xs text-text-tertiary mb-3">
                      {t("settings.people.subscriptionsDesc")}
                    </p>
                    <SubscriptionManager />
                  </Section>
                </>
              )}

              {activeTab === "accounts" && (
                <>
                  <Section title={t("settings.accounts.mailAccounts")}>
                    {accounts.filter((a) => a.provider !== "caldav").length === 0 ? (
                      <p className="text-sm text-text-tertiary">
                        {t("settings.accounts.noMailAccounts")}
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {accounts.filter((a) => a.provider !== "caldav").map((account) => {
                          const providerLabel = account.provider === "imap" ? "IMAP" : "Gmail";
                          const isSelected = account.id === selectedAccountId;
                          return (
                            <div
                              key={account.id}
                              onClick={() => setActiveAccount(account.id)}
                              className={`flex items-center justify-between py-2.5 px-4 rounded-lg cursor-pointer border transition-colors ${isSelected
                                ? "bg-accent/5 border-accent/40"
                                : "bg-bg-secondary border-transparent hover:bg-bg-hover/60"
                                }`}
                            >
                              <div>
                                <div className="text-sm font-medium text-text-primary flex items-center gap-2">
                                  {account.displayName ?? account.email}
                                  <span className="text-[0.6rem] font-medium px-1.5 py-0.5 rounded-full bg-bg-tertiary text-text-tertiary">
                                    {providerLabel}
                                  </span>
                                  {isSelected && (
                                    <span className="text-[0.6rem] font-medium px-1.5 py-0.5 rounded-full bg-accent/15 text-accent">
                                      {t("settings.accounts.selected")}
                                    </span>
                                  )}
                                </div>
                                <div className="text-xs text-text-tertiary">
                                  {account.email}
                                </div>
                                {reauthError[account.id] && (
                                  <div className="text-xs text-danger mt-1">
                                    {reauthError[account.id]}
                                  </div>
                                )}
                              </div>
                              <div className="flex items-center gap-3" onClick={(e) => e.stopPropagation()}>
                                <button
                                  onClick={() => handleReauthorizeAccount(account.id, account.email)}
                                  disabled={reauthStatus[account.id] === "authorizing"}
                                  className="text-xs text-accent hover:text-accent-hover transition-colors disabled:opacity-50"
                                >
                                  {reauthStatus[account.id] === "authorizing" && t("settings.accounts.waiting")}
                                  {reauthStatus[account.id] === "done" && t("settings.accounts.authorized")}
                                  {reauthStatus[account.id] === "error" && t("settings.accounts.failed")}
                                  {(!reauthStatus[account.id] || reauthStatus[account.id] === "idle") && t("settings.accounts.reauthorize")}
                                </button>
                                <button
                                  onClick={() => handleResyncAccount(account.id)}
                                  disabled={resyncStatus[account.id] === "syncing"}
                                  className="text-xs text-accent hover:text-accent-hover transition-colors disabled:opacity-50"
                                >
                                  {resyncStatus[account.id] === "syncing" && t("settings.accounts.resyncing")}
                                  {resyncStatus[account.id] === "done" && t("settings.accounts.authorized")}
                                  {resyncStatus[account.id] === "error" && t("settings.accounts.failed")}
                                  {(!resyncStatus[account.id] || resyncStatus[account.id] === "idle") && t("settings.accounts.resync")}
                                </button>
                                <button
                                  onClick={() => handleRemoveAccount(account.id)}
                                  className="text-xs text-danger hover:text-danger/80 transition-colors"
                                >
                                  {t("settings.accounts.remove")}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </Section>

                  {accounts.some((a) => a.provider === "caldav") && (
                    <Section title={t("settings.accounts.calendarAccounts")}>
                      <div className="space-y-2">
                        {accounts.filter((a) => a.provider === "caldav").map((account) => {
                          const isSelected = account.id === selectedAccountId;
                          return (
                            <div
                              key={account.id}
                              onClick={() => setActiveAccount(account.id)}
                              className={`flex items-center justify-between py-2.5 px-4 rounded-lg cursor-pointer border transition-colors ${isSelected
                                ? "bg-accent/5 border-accent/40"
                                : "bg-bg-secondary border-transparent hover:bg-bg-hover/60"
                                }`}
                            >
                              <div>
                                <div className="text-sm font-medium text-text-primary flex items-center gap-2">
                                  {account.displayName ?? account.email}
                                  <span className="text-[0.6rem] font-medium px-1.5 py-0.5 rounded-full bg-accent/10 text-accent">
                                    CalDAV
                                  </span>
                                  {isSelected && (
                                    <span className="text-[0.6rem] font-medium px-1.5 py-0.5 rounded-full bg-accent/15 text-accent">
                                      {t("settings.accounts.selected")}
                                    </span>
                                  )}
                                </div>
                                <div className="text-xs text-text-tertiary">
                                  {account.email}
                                </div>
                                {reauthError[account.id] && (
                                  <div className="text-xs text-danger mt-1">
                                    {reauthError[account.id]}
                                  </div>
                                )}
                              </div>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleRemoveAccount(account.id);
                                }}
                                className="text-xs text-danger hover:text-danger/80 transition-colors"
                              >
                                {t("settings.accounts.remove")}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </Section>
                  )}

                  {selectedOAuthKind === "google" && selectedDbAccount?.provider !== "imap" && (
                    <SendAsAliasesSection accountId={selectedDbAccount?.id ?? null} />
                  )}

                  <AccountCalDavSection
                    account={selectedDbAccount}
                    onSaved={async () => {
                      if (!selectedAccountId) return;
                      const refreshed = await getAccount(selectedAccountId).catch(() => null);
                      if (refreshed) setSelectedDbAccount(refreshed);
                    }}
                  />

                  {selectedOAuthKind === "google" && (
                    <Section title={`Google API — ${selectedDbAccount?.email ?? ""}`}>
                      <p className="text-xs text-text-tertiary mb-3">
                        {t("settings.accounts.googleOAuthDesc")}
                        <code className="bg-bg-tertiary px-1 rounded">http://127.0.0.1:17248</code>).
                      </p>
                      <div className="space-y-3">
                        <TextField
                          label={t("settings.accounts.clientId")}
                          size="md"
                          type="text"
                          value={clientId}
                          onChange={(e) => setClientId(e.target.value)}
                          placeholder="Google OAuth Client ID"
                          autoComplete="off"
                        />
                        <SecretTextField
                          label={t("settings.accounts.clientSecret")}
                          value={clientSecret}
                          onChange={setClientSecret}
                          placeholder="Google OAuth Client Secret"
                        />
                        <Button
                          variant="primary"
                          size="md"
                          onClick={handleSaveApiSettings}
                        >
                          {apiSettingsSaved ? t("settings.accounts.savedSuccess") : t("common.save")}
                        </Button>
                      </div>
                    </Section>
                  )}

                  {selectedOAuthKind === "microsoft" && (
                    <Section title={`Microsoft / Exchange Online OAuth — ${selectedDbAccount?.email ?? ""}`}>
                      <p className="text-xs text-text-tertiary mb-3">
                        {t("settings.accounts.msOAuthDesc")}
                        <code className="bg-bg-tertiary px-1 rounded">http://127.0.0.1:17248</code>).
                      </p>
                      <div className="space-y-3">
                        <TextField
                          label={t("settings.accounts.clientIdOptional")}
                          size="md"
                          type="text"
                          value={msClientId}
                          onChange={(e) => setMsClientId(e.target.value)}
                          placeholder="Leave blank for default Thunderbird-style sign-in"
                          autoComplete="off"
                        />
                        <SecretTextField
                          label={t("settings.accounts.clientSecretOptional")}
                          value={msClientSecret}
                          onChange={setMsClientSecret}
                          placeholder="Only needed for confidential Web apps"
                        />
                        <TextField
                          label={t("settings.accounts.tenantIdOptional")}
                          size="md"
                          type="text"
                          value={msTenantId}
                          onChange={(e) => setMsTenantId(e.target.value)}
                          placeholder="common (default), organizations, or Tenant GUID"
                          autoComplete="off"
                        />
                        <Button
                          variant="primary"
                          size="md"
                          onClick={handleSaveMicrosoftSettings}
                        >
                          {msSettingsSaved ? t("settings.accounts.savedSuccess") : t("common.save")}
                        </Button>
                      </div>
                    </Section>
                  )}

                  {selectedOAuthKind === "yahoo" && (
                    <Section title={`Yahoo OAuth — ${selectedDbAccount?.email ?? ""}`}>
                      <p className="text-xs text-text-tertiary mb-3">
                        {t("settings.accounts.yahooOAuthDesc")}
                        <code className="bg-bg-tertiary px-1 rounded">http://127.0.0.1:17248</code>).
                      </p>
                      <div className="space-y-3">
                        <TextField
                          label={t("settings.accounts.clientId")}
                          size="md"
                          type="text"
                          value={yahooClientId}
                          onChange={(e) => setYahooClientId(e.target.value)}
                          placeholder="Yahoo app Client ID"
                          autoComplete="off"
                        />
                        <SecretTextField
                          label={t("settings.accounts.clientSecretOptional")}
                          value={yahooClientSecret}
                          onChange={setYahooClientSecret}
                          placeholder="Leave blank for public clients"
                        />
                        <Button
                          variant="primary"
                          size="md"
                          onClick={handleSaveYahooSettings}
                        >
                          {yahooSettingsSaved ? t("settings.accounts.savedSuccess") : t("common.save")}
                        </Button>
                      </div>
                    </Section>
                  )}

                  {selectedAccountProvider !== "caldav" && (
                    <>
                      <Section
                        title={
                          selectedAccountEmail
                            ? `${t("settings.accounts.sync")} — ${selectedAccountEmail}`
                            : t("settings.accounts.sync")
                        }
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <span className="text-sm text-text-secondary">
                              {t("settings.accounts.checkNewMail")}
                            </span>
                            {selectedAccountId && syncStatusByAccount[selectedAccountId]?.status === "syncing" && (
                              <p className="text-xs text-accent tabular-nums mt-0.5">
                                {syncStatusByAccount[selectedAccountId]?.detail ?? syncStatusByAccount[selectedAccountId]?.text}
                              </p>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            {selectedAccountId && (syncStatusByAccount[selectedAccountId]?.status === "syncing" || isSyncing) && (
                              <Button
                                variant="danger"
                                size="md"
                                onClick={() => {
                                  void import("@/services/gmail/syncManager").then(({ cancelAccountSync }) =>
                                    cancelAccountSync?.(selectedAccountId),
                                  );
                                  setIsSyncing(false);
                                }}
                              >
                                {t("syncModal.stopSync")}
                              </Button>
                            )}
                            <Button
                              variant="primary"
                              size="md"
                              icon={<RefreshCw size={14} className={isSyncing ? "animate-spin" : ""} />}
                              onClick={handleManualSync}
                              disabled={isSyncing || accounts.length === 0}
                            >
                              {isSyncing ? t("syncModal.syncing") : t("settings.accounts.syncNow")}
                            </Button>
                          </div>
                        </div>
                        <div className="flex items-center justify-between">
                          <div>
                            <span className="text-sm text-text-secondary">
                              {t("settings.accounts.fullResync")}
                            </span>
                            <p className="text-xs text-text-tertiary mt-0.5">
                              {t("settings.accounts.fullResyncDesc")}
                            </p>
                          </div>
                          <Button
                            variant="secondary"
                            size="md"
                            icon={<RefreshCw size={14} className={isSyncing ? "animate-spin" : ""} />}
                            onClick={handleForceFullSync}
                            disabled={isSyncing || accounts.length === 0}
                            className="bg-bg-tertiary text-text-primary border border-border-primary"
                          >
                            {isSyncing ? t("syncModal.syncing") : t("settings.accounts.fullResync")}
                          </Button>
                        </div>
                      </Section>

                      <Section
                        title={
                          selectedAccountEmail
                            ? `${t("settings.accounts.syncPeriodTitle")} — ${selectedAccountEmail}`
                            : t("settings.accounts.syncPeriodTitle")
                        }
                      >
                        <SettingRow label={t("settings.accounts.syncEmailsFrom")}>
                          <select
                            aria-label={t("settings.accounts.syncEmailsFrom")}
                            value={syncPeriodDays}
                            onChange={async (e) => {
                              const val = e.target.value;
                              setSyncPeriodDays(val);
                              const key = selectedAccountId
                                ? `sync_period_days_${selectedAccountId}`
                                : "sync_period_days";
                              await setSetting(key, val);
                            }}
                            className="w-48 bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                          >
                            <option value="30">{t("settings.accounts.syncLast30Days")}</option>
                            <option value="90">{t("settings.accounts.syncLast90Days")}</option>
                            <option value="180">{t("settings.accounts.syncLast180Days")}</option>
                            <option value="365">{t("settings.accounts.syncLast1Year")}</option>
                            <option value="730">{t("settings.accounts.syncLast2Years")}</option>
                            <option value="0">{t("settings.accounts.syncAllTime")}</option>
                          </select>
                        </SettingRow>
                        <p className="text-xs text-text-tertiary">
                          {t("settings.accounts.syncPeriodNote")}
                        </p>
                      </Section>

                      <SyncAuditSection accountId={selectedAccountId} />
                    </>
                  )}

                  <SyncOfflineSection
                    accountId={selectedAccountId}
                    accountEmail={selectedAccountEmail}
                  />
                </>
              )}

              {activeTab === "shortcuts" && (
                <ShortcutsTab />
              )}

              {activeTab === "ai" && (
                <>
                  <Section title={t("settings.ai.providerSection")}>
                    <p className="text-xs text-text-tertiary mb-3">
                      {t("settings.ai.providerDesc")}
                    </p>
                    <SettingRow label={t("settings.ai.providerLabel")}>
                      <select
                        value={aiProvider}
                        onChange={async (e) => {
                          const val = e.target.value as AiProvider;
                          setAiProvider(val);
                          setAiTestResult(null);
                          await setSetting("ai_provider", val);
                          const { clearProviderClients } = await import("@/services/ai/providerManager");
                          clearProviderClients();
                        }}
                        className="w-48 bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:border-accent outline-none"
                      >
                        <option value="claude">Claude (Anthropic)</option>
                        <option value="openai">OpenAI / OpenAI-compatible</option>
                        <option value="gemini">Gemini (Google)</option>
                        <option value="ollama">Local AI (Ollama / LMStudio)</option>
                        <option value="copilot">GitHub Copilot</option>
                      </select>
                    </SettingRow>
                    <p className="text-xs text-text-tertiary">
                      {aiProvider === "ollama"
                        ? "Connect to a local Ollama or LMStudio server. API key is optional."
                        : aiProvider === "copilot"
                          ? `Uses ${aiModels.copilot || DEFAULT_MODELS.copilot}. Requires a GitHub PAT with models:read permission (or custom Base URL).`
                          : `Uses ${aiModels[aiProvider] || DEFAULT_MODELS[aiProvider]}.`}
                    </p>
                  </Section>

                  <Section title={t("settings.ai.configSection")}>
                    <div className="space-y-3">
                      <div>
                        <TextField
                          label={t("settings.ai.modelLabel")}
                          size="md"
                          value={aiModels[aiProvider]}
                          onChange={(e) =>
                            setAiModels((prev) => ({ ...prev, [aiProvider]: e.target.value }))
                          }
                          placeholder={DEFAULT_MODELS[aiProvider]}
                          list={aiProvider !== "ollama" ? `ai-models-${aiProvider}` : undefined}
                        />
                        {aiProvider !== "ollama" && (
                          <>
                            <datalist id={`ai-models-${aiProvider}`}>
                              {PROVIDER_MODELS[aiProvider].map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.label}
                                </option>
                              ))}
                            </datalist>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                              {PROVIDER_MODELS[aiProvider].map((m) => (
                                <button
                                  key={m.id}
                                  type="button"
                                  onClick={() =>
                                    setAiModels((prev) => ({ ...prev, [aiProvider]: m.id }))
                                  }
                                  className={`px-2 py-0.5 rounded text-[11px] border transition-colors ${aiModels[aiProvider] === m.id
                                    ? "bg-accent/15 text-accent border-accent/40 font-medium"
                                    : "bg-bg-tertiary text-text-secondary border-border-primary hover:text-text-primary"
                                    }`}
                                >
                                  {m.label}
                                </button>
                              ))}
                            </div>
                          </>
                        )}
                        <p className="text-xs text-text-tertiary mt-1">
                          {t("settings.ai.modelHint")}
                        </p>
                      </div>

                      <div>
                        <TextField
                          label={t("settings.ai.baseUrlLabel")}
                          size="md"
                          value={aiBaseUrls[aiProvider]}
                          onChange={(e) =>
                            setAiBaseUrls((prev) => ({ ...prev, [aiProvider]: e.target.value }))
                          }
                          placeholder={DEFAULT_BASE_URLS[aiProvider]}
                        />
                        <p className="text-xs text-text-tertiary mt-1">
                          {t("settings.ai.baseUrlHint", { defaultUrl: DEFAULT_BASE_URLS[aiProvider] })}
                        </p>
                      </div>

                      <SecretTextField
                        label={
                          aiProvider === "claude"
                            ? "Anthropic API Key"
                            : aiProvider === "openai"
                              ? "OpenAI API Key"
                              : aiProvider === "copilot"
                                ? "GitHub Personal Access Token"
                                : aiProvider === "ollama"
                                  ? t("settings.ai.apiKeyOptional")
                                  : "Google AI API Key"
                        }
                        value={aiApiKeys[aiProvider]}
                        onChange={(val) =>
                          setAiApiKeys((prev) => ({ ...prev, [aiProvider]: val }))
                        }
                        placeholder={
                          aiProvider === "claude"
                            ? "sk-ant-..."
                            : aiProvider === "openai"
                              ? "sk-..."
                              : aiProvider === "copilot"
                                ? "ghp_..."
                                : aiProvider === "ollama"
                                  ? "sk-..."
                                  : "AI..."
                        }
                      />

                      <div className="flex items-center gap-2 pt-1">
                        <Button
                          variant="primary"
                          size="md"
                          onClick={async () => {
                            const modelVal = aiModels[aiProvider].trim() || DEFAULT_MODELS[aiProvider];
                            const baseUrlVal =
                              aiBaseUrls[aiProvider].trim() ||
                              (aiProvider === "ollama" ? DEFAULT_BASE_URLS.ollama : "");
                            const keyVal = aiApiKeys[aiProvider].trim();
                            setAiModels((prev) => ({ ...prev, [aiProvider]: modelVal }));
                            if (aiProvider === "ollama" && !aiBaseUrls.ollama.trim()) {
                              setAiBaseUrls((prev) => ({ ...prev, ollama: baseUrlVal }));
                            }
                            await Promise.all([
                              setSetting(MODEL_SETTINGS[aiProvider], modelVal),
                              setSetting(BASE_URL_SETTINGS[aiProvider], baseUrlVal),
                              setSecureSetting(AI_API_KEY_SETTINGS[aiProvider], keyVal),
                            ]);
                            const { clearProviderClients } = await import("@/services/ai/providerManager");
                            clearProviderClients();
                            setAiKeySaved(true);
                            setTimeout(() => setAiKeySaved(false), 2000);
                          }}
                          disabled={!aiModels[aiProvider].trim()}
                        >
                          {aiKeySaved ? t("settings.accounts.savedSuccess") : t("common.save")}
                        </Button>
                        <Button
                          variant="secondary"
                          size="md"
                          onClick={async () => {
                            setAiTesting(true);
                            setAiTestResult(null);
                            try {
                              const modelVal = aiModels[aiProvider].trim() || DEFAULT_MODELS[aiProvider];
                              const baseUrlVal =
                                aiBaseUrls[aiProvider].trim() ||
                                (aiProvider === "ollama" ? DEFAULT_BASE_URLS.ollama : "");
                              const keyVal = aiApiKeys[aiProvider].trim();
                              await Promise.all([
                                setSetting(MODEL_SETTINGS[aiProvider], modelVal),
                                setSetting(BASE_URL_SETTINGS[aiProvider], baseUrlVal),
                                setSecureSetting(AI_API_KEY_SETTINGS[aiProvider], keyVal),
                              ]);
                              const { clearProviderClients } = await import("@/services/ai/providerManager");
                              clearProviderClients();
                              const { testConnection } = await import("@/services/ai/aiService");
                              const ok = await testConnection();
                              setAiTestResult(ok ? "success" : "fail");
                            } catch {
                              setAiTestResult("fail");
                            } finally {
                              setAiTesting(false);
                            }
                          }}
                          disabled={
                            aiTesting ||
                            !aiModels[aiProvider].trim() ||
                            (aiProvider === "ollama"
                              ? !aiBaseUrls.ollama.trim()
                              : !aiApiKeys[aiProvider].trim() && !aiBaseUrls[aiProvider].trim())
                          }
                          className="bg-bg-tertiary text-text-primary border border-border-primary"
                        >
                          {aiTesting ? t("settings.ai.testing") : t("settings.ai.testConnection")}
                        </Button>
                        {aiTestResult === "success" && (
                          <span className="text-xs text-success">{t("settings.ai.connected")}</span>
                        )}
                        {aiTestResult === "fail" && (
                          <span className="text-xs text-danger">{t("settings.ai.connectionFailed")}</span>
                        )}
                      </div>
                    </div>
                  </Section>

                  <Section title={t("settings.ai.featuresSection")}>
                    <ToggleRow
                      label={t("settings.ai.enableAi")}
                      description={t("settings.ai.enableAiDesc")}
                      checked={aiEnabled}
                      onToggle={async () => {
                        const newVal = !aiEnabled;
                        setAiEnabled(newVal);
                        await setSetting("ai_enabled", newVal ? "true" : "false");
                        window.dispatchEvent(new Event("velo-ai-settings-changed"));
                      }}
                    />
                    <ToggleRow
                      label={t("settings.ai.autoCategorize")}
                      description={t("settings.ai.autoCategorizeDesc")}
                      checked={aiAutoCategorize}
                      onToggle={async () => {
                        const newVal = !aiAutoCategorize;
                        setAiAutoCategorize(newVal);
                        await setSetting("ai_auto_categorize", newVal ? "true" : "false");
                      }}
                    />
                    <ToggleRow
                      label={t("settings.ai.autoSummarize")}
                      description={t("settings.ai.autoSummarizeDesc")}
                      checked={aiAutoSummarize}
                      onToggle={async () => {
                        const newVal = !aiAutoSummarize;
                        setAiAutoSummarize(newVal);
                        await setSetting("ai_auto_summarize", newVal ? "true" : "false");
                      }}
                    />
                    <ToggleRow
                      label={t("settings.ai.quickRepliesReceived")}
                      description={t("settings.ai.quickRepliesReceivedDesc")}
                      checked={aiQuickRepliesReceived}
                      onToggle={async () => {
                        const newVal = !aiQuickRepliesReceived;
                        setAiQuickRepliesReceived(newVal);
                        await setSetting("ai_quick_replies_received", newVal ? "true" : "false");
                        window.dispatchEvent(new Event("velo-ai-settings-changed"));
                      }}
                    />
                    <ToggleRow
                      label={t("settings.ai.quickRepliesSent")}
                      description={t("settings.ai.quickRepliesSentDesc")}
                      checked={aiQuickRepliesSent}
                      onToggle={async () => {
                        const newVal = !aiQuickRepliesSent;
                        setAiQuickRepliesSent(newVal);
                        await setSetting("ai_quick_replies_sent", newVal ? "true" : "false");
                        window.dispatchEvent(new Event("velo-ai-settings-changed"));
                      }}
                    />
                  </Section>

                  <Section title={t("settings.ai.autoDraftSection")}>
                    <ToggleRow
                      label={t("settings.ai.autoDraftSection")}
                      description={t("settings.ai.autoDraftDesc")}
                      checked={aiAutoDraftEnabled}
                      onToggle={async () => {
                        const newVal = !aiAutoDraftEnabled;
                        setAiAutoDraftEnabled(newVal);
                        await setSetting("ai_auto_draft_enabled", newVal ? "true" : "false");
                        window.dispatchEvent(new Event("velo-ai-settings-changed"));
                      }}
                    />
                    <ToggleRow
                      label={t("settings.ai.learnStyle")}
                      description={t("settings.ai.learnStyleDesc")}
                      checked={aiWritingStyleEnabled}
                      onToggle={async () => {
                        const newVal = !aiWritingStyleEnabled;
                        setAiWritingStyleEnabled(newVal);
                        await setSetting("ai_writing_style_enabled", newVal ? "true" : "false");
                      }}
                    />
                    {aiWritingStyleEnabled && (
                      <div className="flex items-center justify-between">
                        <div>
                          <span className="text-sm text-text-secondary">{t("settings.ai.styleProfile")}</span>
                          <p className="text-xs text-text-tertiary mt-0.5">
                            {t("settings.ai.styleProfileDesc")}
                          </p>
                        </div>
                        <Button
                          variant="secondary"
                          size="md"
                          onClick={async () => {
                            setStyleAnalyzing(true);
                            setStyleAnalyzeDone(false);
                            try {
                              const activeId = accounts.find((a) => a.isActive)?.id;
                              if (activeId) {
                                const { refreshWritingStyle } = await import("@/services/ai/writingStyleService");
                                await refreshWritingStyle(activeId);
                                setStyleAnalyzeDone(true);
                                setTimeout(() => setStyleAnalyzeDone(false), 3000);
                              }
                            } catch (err) {
                              console.error("Style analysis failed:", err);
                            } finally {
                              setStyleAnalyzing(false);
                            }
                          }}
                          disabled={styleAnalyzing}
                          className="bg-bg-tertiary text-text-primary border border-border-primary"
                        >
                          {styleAnalyzing ? t("settings.ai.analyzing") : styleAnalyzeDone ? t("settings.accounts.authorized") : t("settings.ai.reanalyze")}
                        </Button>
                      </div>
                    )}
                  </Section>

                  <Section title={t("settings.ai.categoriesSection")}>
                    <p className="text-xs text-text-tertiary mb-1">
                      {t("settings.ai.categoriesDesc1")}
                    </p>
                    <p className="text-xs text-text-tertiary mb-3">
                      {t("settings.ai.categoriesDesc2")}
                    </p>
                    {(["Updates", "Promotions", "Social", "Newsletters"] as const).map((cat) => (
                      <ToggleRow
                        key={cat}
                        label={t("settings.ai.autoArchiveCat", { category: t(`category.${cat}`) })}
                        description={t("settings.ai.skipInboxCat", { category: t(`category.${cat}`).toLowerCase() })}
                        checked={autoArchiveCategories.has(cat)}
                        onToggle={async () => {
                          const next = new Set(autoArchiveCategories);
                          if (next.has(cat)) next.delete(cat);
                          else next.add(cat);
                          setAutoArchiveCategories(next);
                          await setSetting("auto_archive_categories", [...next].join(","));
                        }}
                      />
                    ))}
                  </Section>

                  <Section title={t("settings.ai.bundlingSection")}>
                    <p className="text-xs text-text-tertiary mb-3">
                      {t("settings.ai.bundlingDesc")}
                    </p>
                    <BundleSettings />
                  </Section>
                </>
              )}

              {activeTab === "about" && (
                <>
                  <DeveloperTab />
                  <AboutTab />
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function SendAsAliasesSection({ accountId }: { accountId: string | null }) {
  const { t } = useTranslation();
  const [aliases, setAliases] = useState<SendAsAlias[]>([]);

  useEffect(() => {
    if (!accountId) {
      setAliases([]);
      return;
    }
    let cancelled = false;
    getAliasesForAccount(accountId).then((dbAliases) => {
      if (cancelled) return;
      setAliases(dbAliases.map(mapDbAlias));
    });
    return () => { cancelled = true; };
  }, [accountId]);

  const handleSetDefault = async (alias: SendAsAlias) => {
    if (!accountId) return;
    await setDefaultAlias(accountId, alias.id);
    setAliases((prev) =>
      prev.map((a) => ({
        ...a,
        isDefault: a.id === alias.id,
      })),
    );
  };

  return (
    <Section title={t("settings.composing.sendAsAliases")}>
      <p className="text-xs text-text-tertiary mb-3">
        {t("settings.accounts.aliasesDesc")}
      </p>
      {aliases.length === 0 ? (
        <p className="text-sm text-text-tertiary">
          {t("settings.accounts.noAliases")}
        </p>
      ) : (
        <div className="space-y-2">
          {aliases.map((alias) => (
            <div
              key={alias.id}
              className="flex items-center justify-between py-2.5 px-4 bg-bg-secondary rounded-lg"
            >
              <div className="flex items-center gap-3 min-w-0">
                <Mail size={15} className="text-text-tertiary shrink-0" />
                <div className="min-w-0">
                  <div className="text-sm font-medium text-text-primary truncate">
                    {alias.displayName ? `${alias.displayName} <${alias.email}>` : alias.email}
                  </div>
                  <div className="flex items-center gap-2 mt-0.5">
                    {alias.isPrimary && (
                      <span className="text-[0.625rem] bg-accent/15 text-accent px-1.5 py-0.5 rounded-full">
                        {t("settings.accounts.primaryBadge")}
                      </span>
                    )}
                    {alias.isDefault && (
                      <span className="text-[0.625rem] bg-success/15 text-success px-1.5 py-0.5 rounded-full">
                        {t("settings.accounts.defaultBadge")}
                      </span>
                    )}
                    {alias.verificationStatus !== "accepted" && (
                      <span className="text-[0.625rem] bg-warning/15 text-warning px-1.5 py-0.5 rounded-full">
                        {alias.verificationStatus}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              {!alias.isDefault && (
                <button
                  onClick={() => handleSetDefault(alias)}
                  className="text-xs text-accent hover:text-accent-hover transition-colors shrink-0 ml-3"
                >
                  {t("settings.accounts.setAsDefault")}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function SyncOfflineSection({
  accountId,
  accountEmail,
}: {
  accountId: string | null;
  accountEmail?: string | null;
}) {
  const { t } = useTranslation();
  const manualOffline = useUIStore((s) => s.manualOffline);
  const setManualOffline = useUIStore((s) => s.setManualOffline);
  const [pendingCount, setPendingCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [loading, setLoading] = useState(false);

  const loadCounts = useCallback(async () => {
    const targetId = accountId ?? undefined;
    setPendingCount(await getPendingOpsCount(targetId));
    setFailedCount(await getFailedOpsCount(targetId));
  }, [accountId]);

  useEffect(() => {
    loadCounts();
  }, [loadCounts]);

  const handleRetryFailed = async () => {
    setLoading(true);
    try {
      await retryFailedOperations(accountId ?? undefined);
      await loadCounts();
    } finally {
      setLoading(false);
    }
  };

  const handleClearFailed = async () => {
    setLoading(true);
    try {
      await clearFailedOperations(accountId ?? undefined);
      await loadCounts();
    } finally {
      setLoading(false);
    }
  };

  return (
    <Section
      title={
        accountEmail
          ? `${t("settings.accounts.syncOfflineTitle")} — ${accountEmail}`
          : t("settings.accounts.syncOfflineTitle")
      }
    >
      <div className="space-y-3">
        <ToggleRow
          label={t("settings.accounts.offlineMode")}
          description={t("settings.accounts.offlineModeDesc")}
          checked={manualOffline}
          onToggle={() => setManualOffline(!manualOffline)}
        />

        <div className="flex items-center justify-between">
          <div>
            <span className="text-sm text-text-secondary">{t("settings.accounts.pendingOps")}</span>
            <p className="text-xs text-text-tertiary mt-0.5">
              {t("settings.accounts.pendingOpsDesc")}
            </p>
          </div>
          <span className="text-sm font-mono text-text-primary">{pendingCount}</span>
        </div>

        <div className="flex items-center justify-between">
          <div>
            <span className="text-sm text-text-secondary">{t("settings.accounts.failedOps")}</span>
            <p className="text-xs text-text-tertiary mt-0.5">
              {t("settings.accounts.failedOpsDesc")}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-sm font-mono text-text-primary">{failedCount}</span>
            {failedCount > 0 && (
              <>
                <button
                  onClick={handleRetryFailed}
                  disabled={loading}
                  className="text-xs text-accent hover:text-accent-hover transition-colors disabled:opacity-50"
                >
                  {t("settings.accounts.retry")}
                </button>
                <button
                  onClick={handleClearFailed}
                  disabled={loading}
                  className="text-xs text-danger hover:opacity-80 transition-colors disabled:opacity-50"
                >
                  {t("settings.accounts.clear")}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </Section>
  );
}

function DeveloperTab() {
  const { t } = useTranslation();
  const [appVersion, setAppVersion] = useState("");
  const [tauriVersion, setTauriVersion] = useState("");
  const [webviewVersion, setWebviewVersion] = useState("");
  const [platformLabel, setPlatformLabel] = useState("...");
  const [checkingForUpdate, setCheckingForUpdate] = useState(false);
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  const [updateCheckDone, setUpdateCheckDone] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);

  useEffect(() => {
    async function load() {
      const { getVersion, getTauriVersion } = await import("@tauri-apps/api/app");
      setAppVersion(await getVersion());
      setTauriVersion(await getTauriVersion());

      // Extract WebView version from user agent
      const ua = navigator.userAgent;
      const edgMatch = /Edg\/(\S+)/.exec(ua);
      const chromeMatch = /Chrome\/(\S+)/.exec(ua);
      const webkitMatch = /AppleWebKit\/(\S+)/.exec(ua);
      setWebviewVersion(edgMatch?.[1] ?? chromeMatch?.[1] ?? webkitMatch?.[1] ?? "Unknown");

      // Detect platform via Tauri OS plugin (reliable native arch detection)
      const { platform, arch } = await import("@tauri-apps/plugin-os");
      const p = platform();
      const a = arch();
      const archLabel = a === "aarch64" || a === "arm" ? "ARM" : a === "x86_64" ? "x64" : a;
      if (p === "macos") {
        setPlatformLabel(a === "aarch64" ? "macOS (Apple Silicon)" : `macOS (${archLabel})`);
      } else if (p === "windows") {
        setPlatformLabel(`Windows (${archLabel})`);
      } else if (p === "linux") {
        setPlatformLabel(`Linux (${archLabel})`);
      } else {
        setPlatformLabel(`${p} (${archLabel})`);
      }

      // Check if there's already a known update
      const { getAvailableUpdate } = await import("@/services/updateManager");
      const existing = getAvailableUpdate();
      if (existing) setUpdateVersion(existing.version);
    }
    load();
  }, []);

  const handleCheckForUpdate = async () => {
    setCheckingForUpdate(true);
    setUpdateCheckDone(false);
    setUpdateVersion(null);
    try {
      const { checkForUpdateNow } = await import("@/services/updateManager");
      const result = await checkForUpdateNow();
      if (result) {
        setUpdateVersion(result.version);
      } else {
        setUpdateCheckDone(true);
      }
    } catch (err) {
      console.error("Update check failed:", err);
      setUpdateCheckDone(true);
    } finally {
      setCheckingForUpdate(false);
    }
  };

  const handleInstallUpdate = async () => {
    setInstallingUpdate(true);
    try {
      const { installUpdate } = await import("@/services/updateManager");
      await installUpdate();
    } catch (err) {
      console.error("Update install failed:", err);
      setInstallingUpdate(false);
    }
  };

  return (
    <>
      <Section title={t("settings.about.appInfo")}>
        <InfoRow label={t("settings.about.appVersion")} value={appVersion || "..."} />
        <InfoRow label={t("settings.about.tauriVersion")} value={tauriVersion || "..."} />
        <InfoRow label={t("settings.about.webviewVersion")} value={webviewVersion || "..."} />
        <InfoRow label={t("settings.about.platform")} value={platformLabel} />
      </Section>

      <Section title={t("settings.about.updates")}>
        <div className="flex items-center justify-between">
          <div>
            <span className="text-sm text-text-secondary">{t("settings.about.softwareUpdates")}</span>
            {updateVersion && (
              <p className="text-xs text-accent mt-0.5">
                {t("settings.about.versionAvailable", { version: updateVersion })}
              </p>
            )}
            {updateCheckDone && !updateVersion && (
              <p className="text-xs text-success mt-0.5">{t("settings.about.upToDate")}</p>
            )}
          </div>
          <div className="flex items-center gap-2">
            {updateVersion ? (
              <Button
                variant="primary"
                size="md"
                icon={<Download size={14} />}
                onClick={handleInstallUpdate}
                disabled={installingUpdate}
              >
                {installingUpdate ? t("settings.about.updating") : t("settings.about.updateRestart")}
              </Button>
            ) : (
              <Button
                variant="secondary"
                size="md"
                icon={<RefreshCw size={14} className={checkingForUpdate ? "animate-spin" : ""} />}
                onClick={handleCheckForUpdate}
                disabled={checkingForUpdate}
                className="bg-bg-tertiary text-text-primary border border-border-primary"
              >
                {checkingForUpdate ? t("settings.about.checking") : t("settings.about.checkUpdates")}
              </Button>
            )}
          </div>
        </div>
      </Section>

      <Section title={t("settings.about.devTools")}>
        <div className="flex items-center justify-between">
          <div>
            <span className="text-sm text-text-secondary">{t("settings.about.openDevTools")}</span>
            <p className="text-xs text-text-tertiary mt-0.5">
              {t("settings.about.openDevToolsDesc")}
            </p>
          </div>
          <Button
            variant="secondary"
            size="md"
            onClick={async () => {
              const { invoke } = await import("@tauri-apps/api/core");
              await invoke("open_devtools");
            }}
            className="bg-bg-tertiary text-text-primary border border-border-primary"
          >
            {t("settings.about.openDevTools")}
          </Button>
        </div>
      </Section>
    </>
  );
}

function AboutTab() {
  const { t } = useTranslation();
  const [appVersion, setAppVersion] = useState("");
  const [portableInfo, setPortableInfo] = useState<{
    is_portable: boolean;
    data_dir: string | null;
  } | null>(null);

  useEffect(() => {
    import("@tauri-apps/api/app").then(({ getVersion }) =>
      getVersion().then(setAppVersion),
    );
    import("@/utils/portable").then(({ getPortableConfig }) =>
      getPortableConfig().then(setPortableInfo),
    );
  }, []);

  const openExternal = async (url: string) => {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  };

  return (
    <>
      <Section title="Velo Mail">
        <div className="flex items-center gap-3 mb-2">
          <img src={appIcon} alt="Velo" className="w-12 h-12 rounded-xl" />
          <div>
            <h3 className="text-base font-semibold text-text-primary">Velo</h3>
            <p className="text-sm text-text-tertiary">
              {appVersion ? t("settings.about.versionLabel", { version: appVersion }) : t("common.loading")}
            </p>
          </div>
        </div>
        <p className="text-sm text-text-secondary leading-relaxed">
          {t("settings.about.description")}
        </p>
        {portableInfo && (
          <div className="mt-3 px-3 py-2 rounded-lg bg-bg-secondary text-xs text-text-secondary">
            <span className="font-medium text-text-primary">{t("settings.about.storageMode")}</span>
            {portableInfo.is_portable ? (
              <>
                {t("settings.about.portableMode")} (<code className="text-accent">{portableInfo.data_dir}</code>)
              </>
            ) : (
              t("settings.about.standardMode")
            )}
          </div>
        )}
      </Section>

      <Section title={t("settings.about.links")}>
        <div className="space-y-1">
          <button
            onClick={() => openExternal("https://velomail.app")}
            className="flex items-center gap-3 w-full px-4 py-2.5 rounded-lg bg-bg-secondary hover:bg-bg-hover transition-colors text-left"
          >
            <Globe size={16} className="text-text-tertiary shrink-0" />
            <div className="min-w-0 flex-1">
              <span className="text-sm text-text-primary">{t("settings.about.website")}</span>
              <p className="text-xs text-text-tertiary">velomail.app</p>
            </div>
            <ExternalLink size={14} className="text-text-tertiary shrink-0" />
          </button>

          <button
            onClick={() => openExternal("https://github.com/avihaymenahem/velo")}
            className="flex items-center gap-3 w-full px-4 py-2.5 rounded-lg bg-bg-secondary hover:bg-bg-hover transition-colors text-left"
          >
            <Github size={16} className="text-text-tertiary shrink-0" />
            <div className="min-w-0 flex-1">
              <span className="text-sm text-text-primary">{t("settings.about.github")}</span>
              <p className="text-xs text-text-tertiary">avihaymenahem/velo</p>
            </div>
            <ExternalLink size={14} className="text-text-tertiary shrink-0" />
          </button>

          <button
            onClick={() => openExternal("mailto:info@velomail.app")}
            className="flex items-center gap-3 w-full px-4 py-2.5 rounded-lg bg-bg-secondary hover:bg-bg-hover transition-colors text-left"
          >
            <Mail size={16} className="text-text-tertiary shrink-0" />
            <div className="min-w-0 flex-1">
              <span className="text-sm text-text-primary">{t("settings.about.contact")}</span>
              <p className="text-xs text-text-tertiary">info@velomail.app</p>
            </div>
            <ExternalLink size={14} className="text-text-tertiary shrink-0" />
          </button>
        </div>
      </Section>

      <Section title={t("settings.about.license")}>
        <div className="px-4 py-3 bg-bg-secondary rounded-lg">
          <div className="flex items-center gap-2 mb-2">
            <Scale size={15} className="text-text-tertiary" />
            <span className="text-sm font-medium text-text-primary">Apache License 2.0</span>
          </div>
          <p className="text-xs text-text-secondary leading-relaxed mb-3">
            Licensed under the Apache License, Version 2.0. You may obtain a copy of the License at{" "}
            <button
              onClick={() => openExternal("https://www.apache.org/licenses/LICENSE-2.0")}
              className="text-accent hover:text-accent-hover transition-colors"
            >
              apache.org/licenses/LICENSE-2.0
            </button>
          </p>
          <p className="text-xs text-text-tertiary leading-relaxed">
            Copyright 2025 Velo Mail. You may use, distribute, and modify this software under the terms of the Apache 2.0 license. This software is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND.
          </p>
        </div>
      </Section>
    </>
  );
}


function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-sm text-text-secondary">{label}</span>
      <span className="text-sm text-text-primary font-mono">{value}</span>
    </div>
  );
}

function ShortcutsTab() {
  const { t } = useTranslation();
  const keyMap = useShortcutStore((s) => s.keyMap);
  const setKey = useShortcutStore((s) => s.setKey);
  const resetKey = useShortcutStore((s) => s.resetKey);
  const resetAll = useShortcutStore((s) => s.resetAll);
  const defaults = getDefaultKeyMap();
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [composeShortcut, setComposeShortcut] = useState(DEFAULT_SHORTCUT);
  const [recordingGlobal, setRecordingGlobal] = useState(false);
  const globalRecorderRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const current = getCurrentShortcut();
    if (current) setComposeShortcut(current);
  }, []);

  const handleGlobalRecord = useCallback((e: React.KeyboardEvent) => {
    if (!recordingGlobal) return;
    e.preventDefault();
    e.stopPropagation();

    const parts: string[] = [];
    if (e.ctrlKey || e.metaKey) parts.push("CmdOrCtrl");
    if (e.altKey) parts.push("Alt");
    if (e.shiftKey) parts.push("Shift");

    const key = e.key;
    if (key !== "Control" && key !== "Meta" && key !== "Shift" && key !== "Alt") {
      parts.push(key.length === 1 ? key.toUpperCase() : key);
      const shortcut = parts.join("+");
      setComposeShortcut(shortcut);
      setRecordingGlobal(false);
      registerComposeShortcut(shortcut).catch((err) => {
        console.error("Failed to register shortcut:", err);
      });
    }
  }, [recordingGlobal]);

  const handleKeyRecord = useCallback((e: React.KeyboardEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();

    const parts: string[] = [];
    if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
    if (e.altKey) parts.push("Alt");
    if (e.shiftKey) parts.push("Shift");

    const key = e.key;
    if (key === "Control" || key === "Meta" || key === "Shift" || key === "Alt") return;

    if (parts.length > 0) {
      parts.push(key.length === 1 ? key.toUpperCase() : key);
    } else {
      parts.push(key);
    }

    setKey(id, parts.join("+"));
    setRecordingId(null);
  }, [setKey]);

  const hasCustom = Object.entries(keyMap).some(([id, keys]) => defaults[id] !== keys);

  return (
    <>
      <Section title={t("settings.shortcuts.globalSection")}>
        <div className="flex items-center justify-between">
          <div>
            <span className="text-sm text-text-secondary">{t("settings.shortcuts.quickCompose")}</span>
            <p className="text-xs text-text-tertiary mt-0.5">
              {t("settings.shortcuts.quickComposeDesc")}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <kbd className="text-xs bg-bg-tertiary px-2 py-1 rounded border border-border-primary font-mono">
              {composeShortcut}
            </kbd>
            <button
              ref={globalRecorderRef}
              onClick={() => setRecordingGlobal(true)}
              onKeyDown={handleGlobalRecord}
              onBlur={() => setRecordingGlobal(false)}
              className={`text-xs px-2.5 py-1 rounded-md transition-colors ${recordingGlobal
                ? "bg-accent text-white"
                : "bg-bg-tertiary text-text-secondary hover:text-text-primary border border-border-primary"
                }`}
            >
              {recordingGlobal ? t("settings.shortcuts.pressKeys") : t("settings.shortcuts.change")}
            </button>
          </div>
        </div>
      </Section>

      <div className="flex items-center justify-between mb-4">
        <p className="text-sm text-text-tertiary">
          {t("settings.shortcuts.hint")}
        </p>
        {hasCustom && (
          <button
            onClick={resetAll}
            className="text-xs text-accent hover:text-accent-hover transition-colors shrink-0 ml-4"
          >
            {t("settings.shortcuts.resetAll")}
          </button>
        )}
      </div>
      {SHORTCUTS.map((section) => (
        <Section key={section.category} title={section.category}>
          <div className="space-y-1">
            {section.items.map((item) => {
              const currentKey = keyMap[item.id] ?? item.keys;
              const isDefault = currentKey === defaults[item.id];
              const isRecording = recordingId === item.id;

              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between py-2 px-1"
                >
                  <span className="text-sm text-text-secondary">
                    {item.desc}
                  </span>
                  <div className="flex items-center gap-2 ml-4 shrink-0">
                    <button
                      onClick={() => setRecordingId(isRecording ? null : item.id)}
                      onKeyDown={(e) => {
                        if (isRecording) handleKeyRecord(e, item.id);
                      }}
                      onBlur={() => { if (isRecording) setRecordingId(null); }}
                      className={`text-xs px-2.5 py-1 rounded-md font-mono transition-colors ${isRecording
                        ? "bg-accent text-white"
                        : "bg-bg-tertiary text-text-tertiary hover:text-text-primary border border-border-primary"
                        }`}
                    >
                      {isRecording ? t("settings.shortcuts.pressKey") : currentKey}
                    </button>
                    {!isDefault && (
                      <button
                        onClick={() => resetKey(item.id)}
                        className="text-xs text-text-tertiary hover:text-text-primary"
                        title={`Reset to ${defaults[item.id]}`}
                      >
                        ×
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Section>
      ))}
    </>
  );
}

function AccountCalDavSection({
  account,
  onSaved,
}: {
  account: import("@/services/db/accounts").DbAccount | null;
  onSaved: () => void;
}) {
  const { t } = useTranslation();

  if (!account || (account.provider !== "imap" && account.provider !== "caldav")) {
    return null;
  }

  return (
    <Section title={`${t("settings.accounts.caldavTitle")} — ${account.email}`}>
      <CalDavSettingsInline key={account.id} account={account} onSaved={onSaved} />
    </Section>
  );
}

function CalDavSettingsInline({ account, onSaved }: { account: import("@/services/db/accounts").DbAccount; onSaved: () => void }) {
  const [CalDav, setCalDav] = useState<typeof import("@/components/settings/CalDavSettings").CalDavSettings | null>(null);

  useEffect(() => {
    import("@/components/settings/CalDavSettings").then((m) => setCalDav(() => m.CalDavSettings));
  }, []);

  if (!CalDav) return <div className="text-xs text-text-tertiary">Loading...</div>;

  return <CalDav account={account} onSaved={onSaved} />;
}

function SidebarNavEditor() {
  const { t } = useTranslation();
  const sidebarNavConfig = useUIStore((s) => s.sidebarNavConfig);
  const setSidebarNavConfig = useUIStore((s) => s.setSidebarNavConfig);

  const items: SidebarNavItem[] = (() => {
    if (!sidebarNavConfig) return ALL_NAV_ITEMS.map((i) => ({ id: i.id, visible: true }));
    // Append any ALL_NAV_ITEMS entries missing from saved config (e.g. newly added sections)
    const savedIds = new Set(sidebarNavConfig.map((i) => i.id));
    const missing = ALL_NAV_ITEMS.filter((i) => !savedIds.has(i.id)).map((i) => ({ id: i.id, visible: true }));
    return [...sidebarNavConfig, ...missing];
  })();
  const navLookup = new Map(ALL_NAV_ITEMS.map((n) => [n.id, n]));

  const moveItem = (index: number, direction: -1 | 1) => {
    const next = [...items];
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    const a = next[index];
    const b = next[target];
    if (!a || !b) return;
    next[index] = b;
    next[target] = a;
    setSidebarNavConfig(next);
  };

  const toggleItem = (index: number) => {
    const next = [...items];
    const current = next[index];
    // Inbox cannot be hidden
    if (!current || current.id === "inbox") return;
    next[index] = { ...current, visible: !current.visible };
    setSidebarNavConfig(next);
  };

  const resetToDefaults = () => {
    setSidebarNavConfig(ALL_NAV_ITEMS.map((i) => ({ id: i.id, visible: true })));
  };

  const isDefault =
    !sidebarNavConfig ||
    (items.length === ALL_NAV_ITEMS.length &&
      items.every((item, i) => item.id === ALL_NAV_ITEMS[i]?.id && item.visible));

  return (
    <Section title={t("settings.sidebar.title")}>
      <div className="space-y-1">
        {items.map((item, index) => {
          const nav = navLookup.get(item.id);
          if (!nav) return null;
          const Icon = nav.icon;
          const isInbox = item.id === "inbox";
          const navLabel = t(`nav.${item.id}` as TranslationKey);
          return (
            <div
              key={item.id}
              className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors ${item.visible ? "text-text-primary" : "text-text-tertiary"
                }`}
            >
              <button
                onClick={() => moveItem(index, -1)}
                disabled={index === 0}
                className="p-0.5 rounded text-text-tertiary hover:text-text-primary disabled:opacity-25 disabled:cursor-not-allowed transition-colors"
                title={t("settings.sidebar.moveUp")}
              >
                <ChevronUp size={14} />
              </button>
              <button
                onClick={() => moveItem(index, 1)}
                disabled={index === items.length - 1}
                className="p-0.5 rounded text-text-tertiary hover:text-text-primary disabled:opacity-25 disabled:cursor-not-allowed transition-colors"
                title={t("settings.sidebar.moveDown")}
              >
                <ChevronDown size={14} />
              </button>
              <Icon size={16} className="shrink-0 ml-1" />
              <span className="flex-1 truncate">{navLabel}</span>
              <button
                onClick={() => toggleItem(index)}
                disabled={isInbox}
                className={`relative w-10 h-5 rounded-full transition-colors shrink-0 ${isInbox
                  ? "bg-accent/40 cursor-not-allowed"
                  : item.visible
                    ? "bg-accent cursor-pointer"
                    : "bg-bg-tertiary cursor-pointer"
                  }`}
                title={isInbox ? t("settings.sidebar.inboxAlwaysVisible") : item.visible ? t("common.hide") : t("common.show")}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${item.visible ? "translate-x-5" : ""
                    }`}
                />
              </button>
            </div>
          );
        })}
      </div>
      {!isDefault && (
        <button
          onClick={resetToDefaults}
          className="flex items-center gap-1.5 text-xs text-accent hover:text-accent-hover mt-2 transition-colors"
        >
          <RotateCcw size={12} />
          {t("settings.sidebar.resetDefaults")}
        </button>
      )}
    </Section>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <h3 className="text-xs font-semibold uppercase tracking-wider text-text-tertiary mb-3">
        {title}
      </h3>
      <div className="space-y-3">{children}</div>
    </div>
  );
}

function SettingRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between">
      <label className="text-sm text-text-secondary">{label}</label>
      {children}
    </div>
  );
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function BundleSettings() {
  const { t } = useTranslation();
  const accounts = useAccountStore((s) => s.accounts);
  const activeAccountId = accounts.find((a) => a.isActive)?.id;
  const [rules, setRules] = useState<Record<string, { bundled: boolean; delivery: boolean; days: number[]; hour: number; minute: number }>>({});

  useEffect(() => {
    if (!activeAccountId) return;
    let cancelled = false;
    import("@/services/db/bundleRules")
      .then(async ({ getBundleRules }) => {
        const dbRules = await getBundleRules(activeAccountId);
        if (cancelled) return;
        const map: typeof rules = {};
        for (const r of dbRules) {
          let schedule = { days: [6], hour: 9, minute: 0 };
          try {
            if (r.delivery_schedule) schedule = JSON.parse(r.delivery_schedule);
          } catch { /* use defaults */ }
          map[r.category] = {
            bundled: r.is_bundled === 1,
            delivery: r.delivery_enabled === 1,
            days: schedule.days,
            hour: schedule.hour,
            minute: schedule.minute,
          };
        }
        setRules(map);
      })
      .catch(() => {
        // ignore if DB unavailable
      });
    return () => {
      cancelled = true;
    };
  }, [activeAccountId]);

  const saveRule = async (category: string, update: Partial<typeof rules[string]>) => {
    if (!activeAccountId) return;
    const current = rules[category] ?? { bundled: false, delivery: false, days: [6], hour: 9, minute: 0 };
    const merged = { ...current, ...update };
    setRules((prev) => ({ ...prev, [category]: merged }));
    const { setBundleRule } = await import("@/services/db/bundleRules");
    await setBundleRule(
      activeAccountId,
      category,
      merged.bundled,
      merged.delivery,
      merged.delivery ? { days: merged.days, hour: merged.hour, minute: merged.minute } : null,
    );
  };

  return (
    <div className="space-y-4">
      {(["Newsletters", "Promotions", "Social", "Updates"] as const).map((cat) => {
        const rule = rules[cat];
        return (
          <div key={cat} className="py-3 px-4 bg-bg-secondary rounded-lg space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-text-primary">{t(`category.${cat}`)}</span>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                  <input
                    type="checkbox"
                    checked={rule?.bundled ?? false}
                    onChange={() => saveRule(cat, { bundled: !(rule?.bundled ?? false) })}
                    className="accent-accent"
                  />
                  {t("settings.ai.bundleLabel")}
                </label>
                <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                  <input
                    type="checkbox"
                    checked={rule?.delivery ?? false}
                    onChange={() => saveRule(cat, { delivery: !(rule?.delivery ?? false) })}
                    className="accent-accent"
                  />
                  {t("settings.ai.scheduleLabel")}
                </label>
              </div>
            </div>
            {rule?.delivery && (
              <div className="space-y-2 pt-1">
                <div className="flex gap-1">
                  {DAY_NAMES.map((name, idx) => (
                    <button
                      key={name}
                      onClick={() => {
                        const days = rule.days.includes(idx)
                          ? rule.days.filter((d) => d !== idx)
                          : [...rule.days, idx].sort();
                        saveRule(cat, { days });
                      }}
                      className={`w-8 h-7 text-[0.625rem] rounded transition-colors ${rule.days.includes(idx)
                        ? "bg-accent text-white"
                        : "bg-bg-tertiary text-text-tertiary border border-border-primary"
                        }`}
                    >
                      {name}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-text-tertiary">at</span>
                  <input
                    type="time"
                    value={`${String(rule.hour).padStart(2, "0")}:${String(rule.minute).padStart(2, "0")}`}
                    onChange={(e) => {
                      const [h, m] = e.target.value.split(":").map(Number);
                      saveRule(cat, { hour: h ?? 9, minute: m ?? 0 });
                    }}
                    className="bg-bg-tertiary text-text-primary text-xs px-2 py-1 rounded border border-border-primary"
                  />
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function ToggleRow({
  label,
  description,
  checked,
  onToggle,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex items-center justify-between">
      <div>
        <span className="text-sm text-text-secondary">{label}</span>
        {description && (
          <p className="text-xs text-text-tertiary mt-0.5">{description}</p>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={onToggle}
        className={`w-10 h-5 rounded-full transition-colors relative shrink-0 ml-4 ${checked ? "bg-accent" : "bg-bg-tertiary"
          }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full transition-transform shadow ${checked ? "translate-x-5" : ""
            }`}
        />
      </button>
    </div>
  );
}
