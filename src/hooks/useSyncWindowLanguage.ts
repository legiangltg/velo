import { getSetting } from "@/services/db/settings";
import { setI18nLanguage, type AppLanguage } from "@/i18n";
import { useUIStore } from "@/stores/uiStore";

/**
 * Load the persisted UI language from SQLite settings and apply it to both
 * i18n and uiStore for secondary Tauri windows (ThreadWindow, ComposerWindow,
 * CompareWindow) without writing back to the database.
 */
export async function hydrateWindowLanguage(): Promise<AppLanguage | null> {
  const saved = await getSetting("language");
  if (saved === "en" || saved === "vi") {
    setI18nLanguage(saved);
    useUIStore.setState({ language: saved });
    if (typeof document !== "undefined") {
      document.documentElement.lang = saved;
    }
    return saved;
  }
  return null;
}
