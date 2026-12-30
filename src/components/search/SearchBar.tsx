import { useState, useRef, useCallback, useEffect } from "react";
import { searchMessages, SEARCH_RESULT_LIMIT, resolveSidebarLabelId } from "@/services/db/search";
import { useAccountStore } from "@/stores/accountStore";
import { useThreadStore } from "@/stores/threadStore";
import { useSmartFolderStore } from "@/stores/smartFolderStore";
import { useUIStore } from "@/stores/uiStore";
import { useActiveLabel } from "@/hooks/useRouteNavigation";
import { useClickOutside } from "@/hooks/useClickOutside";
import { InputDialog } from "@/components/ui/InputDialog";
import { Search, X, FolderPlus, HelpCircle, Command, Sparkles } from "lucide-react";
import { translate, useTranslation, type TranslationKey } from "@/i18n";

const SEARCH_GUIDE_ITEMS: { token: string; insert: string; descKey: TranslationKey }[] = [
  { token: "from:alice", insert: "from:", descKey: "search.guideFrom" },
  { token: "to:bob@", insert: "to:", descKey: "search.guideTo" },
  { token: "cc:lan", insert: "cc:", descKey: "search.guideCc" },
  { token: "bcc:audit", insert: "bcc:", descKey: "search.guideBcc" },
  { token: 'subject:"Q3 report"', insert: "subject:", descKey: "search.guideSubject" },
  { token: 'body:"keyword"', insert: "body:", descKey: "search.guideBody" },
  { token: "filename:.pdf", insert: "filename:", descKey: "search.guideFilename" },
  { token: "has:attachment", insert: "has:attachment ", descKey: "search.guideAttachment" },
  { token: "is:unread", insert: "is:unread ", descKey: "search.guideUnread" },
  { token: "label:work", insert: "label:", descKey: "search.guideLabel" },
];

export function getSearchPlaceholder(activeLabel: string): string {
  if (activeLabel === "inbox") {
    return translate("search.placeholderInbox");
  }
  if (activeLabel === "sent") {
    return translate("search.placeholderSent");
  }
  return translate("search.placeholderOther");
}

export function SearchBar() {
  const { t } = useTranslation();
  const searchQuery = useThreadStore((s) => s.searchQuery);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const yearFilter = useUIStore((s) => s.yearFilter);
  const monthFilter = useUIStore((s) => s.monthFilter);
  const readFilter = useUIStore((s) => s.readFilter);
  const activeLabel = useActiveLabel();
  const [localQuery, setLocalQuery] = useState(searchQuery);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestIdRef = useRef(0);

  const [showSaveModal, setShowSaveModal] = useState(false);
  const [showGuide, setShowGuide] = useState(false);

  const closeGuide = useCallback(() => setShowGuide(false), []);
  useClickOutside(containerRef, closeGuide);

  // Sync local input when search is cleared externally (e.g. switching folder/account)
  useEffect(() => {
    if (searchQuery === "") {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      requestIdRef.current += 1;
      setLocalQuery("");
    }
  }, [searchQuery]);

  // Clear pending debounce timer on unmount
  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const handleSaveAsSmartFolder = useCallback(() => {
    if (localQuery.trim().length < 2) return;
    setShowSaveModal(true);
  }, [localQuery]);

  const handleChange = useCallback(
    (value: string) => {
      setLocalQuery(value);
      const reqId = ++requestIdRef.current;

      const store = useThreadStore.getState();
      if (debounceRef.current) clearTimeout(debounceRef.current);

      if (value.trim().length < 2) {
        store.setSearch(value, null, null);
        return;
      }

      store.setSearch(value, store.searchThreadIds, store.searchMessageIds ?? null);

      debounceRef.current = setTimeout(async () => {
        try {
          const dateFilter =
            yearFilter !== null || monthFilter !== null
              ? { year: yearFilter, month: monthFilter }
              : undefined;
          const scopeLabelId = resolveSidebarLabelId(activeLabel);
          const hits =
            readFilter !== "all"
              ? await searchMessages(
                value,
                activeAccountId ?? undefined,
                SEARCH_RESULT_LIMIT,
                dateFilter,
                readFilter,
                scopeLabelId,
              )
              : await searchMessages(
                value,
                activeAccountId ?? undefined,
                SEARCH_RESULT_LIMIT,
                dateFilter,
                undefined,
                scopeLabelId,
              );
          if (reqId !== requestIdRef.current) return;
          const threadIds = new Set<string>();
          const messageIds = new Map<string, string>();
          for (const hit of hits) {
            threadIds.add(hit.thread_id);
            if (!messageIds.has(hit.thread_id)) {
              messageIds.set(hit.thread_id, hit.message_id);
            }
          }
          useThreadStore.getState().setSearch(value, threadIds, messageIds);
        } catch {
          if (reqId !== requestIdRef.current) return;
          useThreadStore.getState().setSearch(value, null, null);
        }
      }, 200);
    },
    [activeAccountId, activeLabel, yearFilter, monthFilter, readFilter],
  );

  const handleClear = useCallback(() => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    requestIdRef.current += 1;
    setLocalQuery("");
    useThreadStore.getState().clearSearch();
    inputRef.current?.focus();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      if (showGuide) {
        setShowGuide(false);
        return;
      }
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      requestIdRef.current += 1;
      setLocalQuery("");
      useThreadStore.getState().clearSearch();
      inputRef.current?.blur();
    }
  };

  const handleInsertToken = useCallback(
    (token: string) => {
      const trimmed = localQuery.trimEnd();
      const next = trimmed ? `${trimmed} ${token}` : token;
      handleChange(next);
      setShowGuide(false);
      inputRef.current?.focus();
    },
    [localQuery, handleChange],
  );

  return (
    <div ref={containerRef} className="relative">
      <div className="flex items-center gap-1.5">
        <div className="relative flex-1 min-w-0">
          <Search
            size={14}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-tertiary pointer-events-none"
          />
          <input
            ref={inputRef}
            type="text"
            value={localQuery}
            onChange={(e) => handleChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={getSearchPlaceholder(activeLabel)}
            className="w-full bg-bg-tertiary text-text-primary text-sm pl-8 pr-14 py-1.5 rounded-md border border-border-primary focus:border-accent focus:outline-none placeholder:text-text-tertiary"
          />
          {localQuery && (
            <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
              {localQuery.trim().length >= 2 && (
                <button
                  onClick={handleSaveAsSmartFolder}
                  className="text-text-tertiary hover:text-accent transition-colors"
                  title={t("search.saveSmartFolder")}
                >
                  <FolderPlus size={14} />
                </button>
              )}
              <button
                onClick={handleClear}
                className="text-text-tertiary hover:text-text-primary transition-colors"
              >
                <X size={14} />
              </button>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event("velo-toggle-ask-inbox"))}
          title={t("search.askAiHint")}
          aria-label={t("search.askAiHint")}
          className="p-1.5 rounded-md border bg-bg-tertiary border-border-primary text-text-tertiary hover:text-accent hover:border-accent/40 transition-colors shrink-0"
        >
          <Sparkles size={15} />
        </button>
        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event("velo-toggle-command-palette"))}
          title={t("search.commandPaletteHint")}
          aria-label={t("search.commandPaletteHint")}
          className="p-1.5 rounded-md border bg-bg-tertiary border-border-primary text-text-tertiary hover:text-text-primary transition-colors shrink-0"
        >
          <Command size={15} />
        </button>
        <button
          type="button"
          onClick={() => setShowGuide((v) => !v)}
          title={t("search.guideTitle")}
          aria-label={t("search.guideTitle")}
          aria-expanded={showGuide}
          className={`p-1.5 rounded-md border transition-colors shrink-0 ${showGuide
            ? "bg-accent/10 border-accent text-accent"
            : "bg-bg-tertiary border-border-primary text-text-tertiary hover:text-text-primary"
            }`}
        >
          <HelpCircle size={15} />
        </button>
      </div>

      {showGuide && (
        <div
          role="dialog"
          aria-label={t("search.guideTitle")}
          className="absolute left-0 right-0 top-full mt-1.5 z-50 bg-bg-primary border border-border-primary rounded-lg shadow-lg p-3 text-xs space-y-2.5 max-h-[70vh] overflow-y-auto"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-text-primary">{t("search.guideTitle")}</span>
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              aria-label={t("search.closeGuide")}
              className="text-text-tertiary hover:text-text-primary"
            >
              <X size={13} />
            </button>
          </div>
          <p className="text-[0.6875rem] text-text-secondary leading-relaxed">
            {t("search.guideDescPrefix")}<strong>{t("search.guideDescBold")}</strong>{t("search.guideDescSuffix")}<code className="px-1 py-0.5 rounded bg-bg-tertiary">&quot;Q3 report&quot;</code>.
          </p>
          <div className="space-y-1">
            {SEARCH_GUIDE_ITEMS.map((item) => (
              <button
                key={item.insert}
                type="button"
                onClick={() => handleInsertToken(item.insert)}
                className="w-full flex items-center justify-between gap-2 px-2 py-1 rounded hover:bg-bg-hover text-left transition-colors"
              >
                <code className="text-[0.6875rem] font-mono text-accent shrink-0">
                  {item.token}
                </code>
                <span className="text-[0.6875rem] text-text-secondary truncate">
                  {t(item.descKey)}
                </span>
              </button>
            ))}
          </div>
          <div className="pt-1.5 border-t border-border-secondary text-[0.6875rem] text-text-tertiary">
            {t("search.guideExample")} <code className="font-mono text-text-secondary">from:alice has:attachment is:unread invoice</code>
          </div>
        </div>
      )}

      <InputDialog
        isOpen={showSaveModal}
        onClose={() => setShowSaveModal(false)}
        onSubmit={(values) => {
          useSmartFolderStore.getState().createFolder(values.name!.trim(), localQuery.trim(), activeAccountId ?? undefined);
        }}
        title={t("search.saveSmartFolder")}
        fields={[
          { key: "name", label: t("sidebar.smartFolderName"), defaultValue: localQuery.trim() },
        ]}
        submitLabel={t("common.save")}
      />
    </div>
  );
}
