import { useState, useEffect, useRef } from "react";
import { Lock, Fingerprint, Eye, EyeOff } from "lucide-react";
import {
  checkWindowsHelloAvailable,
  verifyAppLockPin,
  verifyWindowsHello,
} from "@/services/security/appLock";
import { useTranslation } from "@/i18n";
import { Button } from "@/components/ui/Button";

interface AppLockScreenProps {
  windowsHelloEnabled: boolean;
  onUnlock: () => void;
}

export function AppLockScreen({ windowsHelloEnabled, onUnlock }: AppLockScreenProps) {
  const { t } = useTranslation();
  const [pin, setPin] = useState("");
  const [showPin, setShowPin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [helloAvailable, setHelloAvailable] = useState(false);
  const autoPromptedRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleWindowsHello = async () => {
    setVerifying(true);
    setError(null);
    try {
      const ok = await verifyWindowsHello(t("appLock.title"));
      if (ok) {
        onUnlock();
      } else {
        setError(t("appLock.helloFailed"));
        inputRef.current?.focus();
      }
    } finally {
      setVerifying(false);
    }
  };

  useEffect(() => {
    inputRef.current?.focus();
    if (!windowsHelloEnabled) return;

    let cancelled = false;
    checkWindowsHelloAvailable().then((avail) => {
      if (cancelled) return;
      setHelloAvailable(avail);
      if (avail && !autoPromptedRef.current) {
        autoPromptedRef.current = true;
        void handleWindowsHello();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [windowsHelloEnabled]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pin || verifying) return;
    setVerifying(true);
    setError(null);
    try {
      const ok = await verifyAppLockPin(pin);
      if (ok) {
        setPin("");
        onUnlock();
      } else {
        setError(t("appLock.wrongPin"));
        setPin("");
        inputRef.current?.focus();
      }
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("appLock.title")}
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-bg-primary p-6 select-none"
    >
      <div className="w-full max-w-sm rounded-2xl border border-border-primary bg-bg-secondary p-6 shadow-2xl">
        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-12 h-12 rounded-full bg-accent/15 text-accent flex items-center justify-center mb-3">
            <Lock size={22} />
          </div>
          <h1 className="text-base font-semibold text-text-primary">{t("appLock.title")}</h1>
          <p className="text-xs text-text-secondary mt-1">{t("appLock.subtitle")}</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="relative">
            <input
              ref={inputRef}
              type={showPin ? "text" : "password"}
              inputMode="numeric"
              autoComplete="off"
              value={pin}
              onChange={(e) => {
                setPin(e.target.value.replace(/\D/g, ""));
                if (error) setError(null);
              }}
              placeholder={t("appLock.pinPlaceholder")}
              aria-label={t("appLock.pinPlaceholder")}
              disabled={verifying}
              className="w-full bg-bg-tertiary text-text-primary text-sm tracking-widest px-3.5 py-2.5 pr-10 rounded-lg border border-border-primary focus:border-accent outline-none"
            />
            <button
              type="button"
              onClick={() => setShowPin((prev) => !prev)}
              aria-label={showPin ? t("appLock.hidePin") : t("appLock.showPin")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-text-tertiary hover:text-text-primary"
            >
              {showPin ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>

          {error && (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          )}

          <Button
            type="submit"
            disabled={verifying || pin.length === 0}
            className="w-full justify-center"
          >
            {verifying ? t("appLock.verifying") : t("appLock.unlock")}
          </Button>
        </form>

        {windowsHelloEnabled && helloAvailable && (
          <div className="mt-3 pt-3 border-t border-border-primary">
            <Button
              type="button"
              variant="secondary"
              disabled={verifying}
              onClick={handleWindowsHello}
              className="w-full justify-center gap-2 bg-bg-tertiary text-text-primary border border-border-primary"
            >
              <Fingerprint size={16} />
              {t("appLock.unlockWithHello")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
