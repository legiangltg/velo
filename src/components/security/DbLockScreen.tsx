import { useState, useEffect, useRef } from "react";
import { Database, Eye, EyeOff } from "lucide-react";
import { unlockDatabase } from "@/services/security/dbLock";
import { useTranslation } from "@/i18n";
import { Button } from "@/components/ui/Button";

interface DbLockScreenProps {
  onUnlocked: () => void;
}

export function DbLockScreen({ onUnlocked }: DbLockScreenProps) {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || verifying) return;
    setVerifying(true);
    setError(null);
    try {
      await unlockDatabase(password);
      setPassword("");
      onUnlocked();
    } catch {
      setError(t("dbLock.wrongPassword"));
      setPassword("");
      inputRef.current?.focus();
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("dbLock.title")}
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-bg-primary p-6 select-none"
    >
      <div className="w-full max-w-sm rounded-2xl border border-border-primary bg-bg-secondary p-6 shadow-2xl">
        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-12 h-12 rounded-full bg-accent/15 text-accent flex items-center justify-center mb-3">
            <Database size={22} />
          </div>
          <h1 className="text-base font-semibold text-text-primary">{t("dbLock.title")}</h1>
          <p className="text-xs text-text-secondary mt-1">{t("dbLock.subtitle")}</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="relative">
            <input
              ref={inputRef}
              type={showPassword ? "text" : "password"}
              autoComplete="off"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
              }}
              placeholder={t("dbLock.passwordPlaceholder")}
              aria-label={t("dbLock.passwordPlaceholder")}
              disabled={verifying}
              className="w-full bg-bg-tertiary text-text-primary text-sm px-3.5 py-2.5 pr-10 rounded-lg border border-border-primary focus:border-accent outline-none"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? t("dbLock.hidePassword") : t("dbLock.showPassword")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-text-tertiary hover:text-text-primary"
            >
              {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>

          {error && (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          )}

          <Button
            type="submit"
            disabled={verifying || password.length === 0}
            className="w-full justify-center"
          >
            {verifying ? t("dbLock.unlocking") : t("dbLock.unlock")}
          </Button>
        </form>
      </div>
    </div>
  );
}
