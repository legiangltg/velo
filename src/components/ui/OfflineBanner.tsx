import { useUIStore } from "@/stores/uiStore";
import { Wifi, WifiOff } from "lucide-react";
import { useTranslation } from "@/i18n";

export function OfflineBanner() {
  const isOnline = useUIStore((s) => s.isOnline);
  const manualOffline = useUIStore((s) => s.manualOffline);
  const setManualOffline = useUIStore((s) => s.setManualOffline);
  const { t } = useTranslation();

  if (isOnline) return null;

  return (
    <div className="fixed top-8 left-0 right-0 z-50 flex items-center justify-center gap-2.5 bg-warning/90 text-white text-xs px-4 py-1.5 backdrop-blur-sm">
      <WifiOff size={14} />
      <span>{manualOffline ? t("offline.manualBanner") : t("offline.banner")}</span>
      {manualOffline && (
        <button
          type="button"
          onClick={() => setManualOffline(false)}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/20 hover:bg-white/30 text-white font-medium transition-colors"
        >
          <Wifi size={12} />
          {t("offline.goOnline")}
        </button>
      )}
    </div>
  );
}
