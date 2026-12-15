import { useState, useCallback, useEffect } from "react";
import { Loader2, CheckCircle2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/TextField";
import { discoverCalDavSettings, testCalDavConnection } from "@/services/calendar/autoDiscovery";
import { updateAccountCalDav, type DbAccount } from "@/services/db/accounts";
import { removeCalendarProvider } from "@/services/calendar/providerFactory";
import { useTranslation } from "@/i18n";

interface CalDavSettingsProps {
  account: DbAccount;
  onSaved: () => void;
}

export function CalDavSettings({ account, onSaved }: CalDavSettingsProps) {
  const { t } = useTranslation();
  const [caldavUrl, setCaldavUrl] = useState(account.caldav_url ?? "");
  const [username, setUsername] = useState(account.caldav_username ?? account.email);
  const [password, setPassword] = useState(account.caldav_password ?? "");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  // Sync form state whenever the selected account or its saved CalDAV fields change
  useEffect(() => {
    setCaldavUrl(account.caldav_url ?? "");
    setUsername(account.caldav_username ?? account.email);
    setPassword(account.caldav_password ?? "");
    setTestResult(null);
    setSavedNotice(false);
  }, [account.id, account.caldav_url, account.caldav_username, account.caldav_password, account.email]);

  // Auto-discover on mount / account switch if not already configured
  useEffect(() => {
    if (account.caldav_url) return;
    let cancelled = false;
    discoverCalDavSettings(account.email).then((result) => {
      if (!cancelled && result.caldavUrl) {
        setCaldavUrl((prev) => prev || result.caldavUrl || "");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [account.id, account.email, account.caldav_url]);

  const handleTest = useCallback(async () => {
    setTesting(true);
    setTestResult(null);
    const result = await testCalDavConnection(caldavUrl, username, password);
    setTestResult(result);
    setTesting(false);
  }, [caldavUrl, username, password]);

  const handleSave = useCallback(async () => {
    setSaving(true);
    setSavedNotice(false);
    try {
      await updateAccountCalDav(account.id, {
        caldavUrl,
        caldavUsername: username,
        caldavPassword: password,
        calendarProvider: "caldav",
      });
      removeCalendarProvider(account.id);
      setSavedNotice(true);
      onSaved();
    } catch (err) {
      console.error("Failed to save CalDAV settings:", err);
    } finally {
      setSaving(false);
    }
  }, [account.id, caldavUrl, username, password, onSaved]);

  const handleRemove = useCallback(async () => {
    setSaving(true);
    try {
      await updateAccountCalDav(account.id, {
        caldavUrl: "",
        caldavUsername: "",
        caldavPassword: "",
        calendarProvider: "",
      });
      removeCalendarProvider(account.id);
      setCaldavUrl("");
      setUsername(account.email);
      setPassword("");
      setTestResult(null);
      setSavedNotice(false);
      onSaved();
    } finally {
      setSaving(false);
    }
  }, [account.id, account.email, onSaved]);

  const isConfigured = !!account.caldav_url;
  const isStandaloneCalDav = account.provider === "caldav";

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-text-tertiary">
          {isStandaloneCalDav
            ? t("settings.accounts.caldavDescStandalone")
            : t("settings.accounts.caldavDescImap")}
        </p>
        {isConfigured && (
          <span className="shrink-0 text-xs text-success font-medium">
            {t("settings.accounts.caldavConnected")}
          </span>
        )}
      </div>

      <TextField
        label={t("settings.accounts.caldavServerUrl")}
        type="url"
        value={caldavUrl}
        onChange={(e) => setCaldavUrl(e.target.value)}
        placeholder="https://caldav.example.com/"
      />

      <TextField
        label={t("settings.accounts.caldavUsername")}
        type="text"
        value={username}
        onChange={(e) => setUsername(e.target.value)}
        placeholder="your@email.com"
      />

      <TextField
        label={t("settings.accounts.caldavPassword")}
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder="App-specific password"
      />

      {testResult && (
        <div className={`flex items-center gap-2 text-xs ${testResult.success ? "text-success" : "text-danger"}`}>
          {testResult.success ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
          {testResult.message}
        </div>
      )}

      <div className="flex items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={handleTest}
          disabled={testing || !caldavUrl || !password}
        >
          {testing && <Loader2 size={14} className="animate-spin" />}
          {testing ? t("settings.accounts.caldavTesting") : t("settings.accounts.caldavTest")}
        </Button>

        <Button
          variant="primary"
          size="sm"
          onClick={handleSave}
          disabled={saving || !caldavUrl || !password}
        >
          {saving
            ? t("settings.accounts.caldavSaving")
            : savedNotice
              ? t("settings.accounts.savedSuccess")
              : t("common.save")}
        </Button>

        {isConfigured && !isStandaloneCalDav && (
          <Button
            variant="ghost"
            size="sm"
            onClick={handleRemove}
            disabled={saving}
          >
            {t("settings.accounts.remove")}
          </Button>
        )}
      </div>
    </div>
  );
}
