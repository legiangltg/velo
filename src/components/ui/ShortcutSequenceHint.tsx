import { useEffect, useState } from "react";
import { useTranslation } from "@/i18n";

export function ShortcutSequenceHint() {
  const { t } = useTranslation();
  const [prefix, setPrefix] = useState<string | null>(null);

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ prefix?: string | null }>).detail;
      setPrefix(detail?.prefix ?? null);
    };
    window.addEventListener("velo-shortcut-pending", handler);
    return () => window.removeEventListener("velo-shortcut-pending", handler);
  }, []);

  if (prefix !== "g") return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 right-4 z-50 px-3 py-2 rounded-lg bg-bg-primary/95 border border-border-primary shadow-xl glass-panel flex items-center gap-2 text-xs"
    >
      <kbd className="px-1.5 py-0.5 rounded bg-accent/15 text-accent font-mono font-semibold border border-accent/30">
        {t("shortcuts.pendingG")}
      </kbd>
      <span className="text-text-secondary">{t("shortcuts.pendingGHint")}</span>
    </div>
  );
}
