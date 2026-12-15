import { useCallback, useSyncExternalStore } from "react";
import { en, type TranslationKey } from "./locales/en";
import { vi } from "./locales/vi";
import type { AppLanguage } from "./types";

export type { AppLanguage, TranslationKey };

export const SUPPORTED_LANGUAGES: { id: AppLanguage; label: string }[] = [
  { id: "en", label: "English" },
  { id: "vi", label: "Tiếng Việt" },
];

const DICTS: Record<AppLanguage, Record<TranslationKey, string>> = {
  en,
  vi,
};

let currentLanguage: AppLanguage = "en";
const listeners = new Set<() => void>();

export function getI18nLanguage(): AppLanguage {
  return currentLanguage;
}

export function setI18nLanguage(language: AppLanguage): void {
  if (currentLanguage === language) return;
  currentLanguage = language;
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getDateLocale(language: AppLanguage = currentLanguage): string {
  return language === "vi" ? "vi-VN" : "en-US";
}

export function translate(
  key: TranslationKey,
  params?: Record<string, string | number>,
  language: AppLanguage = currentLanguage,
): string {
  const dict = DICTS[language] ?? en;
  let template = dict[key] ?? en[key] ?? key;
  if (!params) return template;
  for (const [paramKey, value] of Object.entries(params)) {
    template = template.replace(new RegExp(`\\{\\{${paramKey}\\}\\}`, "g"), String(value));
  }
  return template;
}

export function useTranslation() {
  const language = useSyncExternalStore(subscribe, getI18nLanguage, getI18nLanguage);

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(key, params, language),
    [language],
  );

  return {
    t,
    language,
    dateLocale: getDateLocale(language),
  };
}
