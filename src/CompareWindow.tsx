import { useCallback, useEffect, useRef, useState } from "react";
import { Columns2, ExternalLink, Link2, X } from "lucide-react";
import { MessageItem } from "./components/email/MessageItem";
import { SelectionTranslator } from "./components/ai/SelectionTranslator";
import { hydrateWindowLanguage } from "./hooks/useSyncWindowLanguage";
import { useAccountStore } from "./stores/accountStore";
import { useUIStore } from "./stores/uiStore";
import { runMigrations } from "./services/db/migrations";
import { getAllAccounts } from "./services/db/accounts";
import { getSetting } from "./services/db/settings";
import { initializeClients } from "./services/gmail/tokenManager";
import { getThreadById, getThreadLabelIds } from "./services/db/threads";
import { getMessagesForThread, type DbMessage } from "./services/db/messages";
import { getAllowlistedSenders } from "./services/db/imageAllowlist";
import { getThemeById, COLOR_THEMES, type ColorThemeId } from "./constants/themes";
import type { Thread } from "./stores/threadStore";
import { parseCompareParams } from "./utils/compareWindow";
import { formatFullDate } from "./utils/date";
import { useTranslation } from "./i18n";

export interface CompareColumnData {
  threadId: string;
  thread: Thread | null;
  messages: DbMessage[];
}

async function openSingleThreadWindow(thread: Thread) {
  try {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const windowLabel = `thread-${thread.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
    const url = `index.html?thread=${encodeURIComponent(thread.id)}&account=${encodeURIComponent(thread.accountId)}`;
    const existing = await WebviewWindow.getByLabel(windowLabel);
    if (existing) {
      await existing.setFocus();
      return;
    }
    const win = new WebviewWindow(windowLabel, {
      url,
      title: thread.subject ?? "Thread",
      width: 800,
      height: 700,
      center: true,
      dragDropEnabled: false,
    });
    win.once("tauri://error", (e) => {
      console.error("Failed to create pop-out window:", e);
    });
  } catch (err) {
    console.error("Failed to open pop-out window:", err);
  }
}

export default function CompareWindow() {
  const { t } = useTranslation();
  const { setTheme, setFontScale, setColorTheme, setLanguage } = useUIStore();
  const { setAccounts } = useAccountStore();

  const [columns, setColumns] = useState<CompareColumnData[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [blockImages, setBlockImages] = useState<boolean | null>(null);
  const [allowlistedSenders, setAllowlistedSenders] = useState<Set<string>>(new Set());
  const [syncScroll, setSyncScroll] = useState(false);

  const scrollRefs = useRef<(HTMLDivElement | null)[]>([]);
  const isSyncingScrollRef = useRef(false);

  useEffect(() => {
    const parsed = parseCompareParams(window.location.search);
    if (!parsed) {
      setError(t("compare.missingParams"));
      setLoading(false);
      return;
    }
    const { accountId, threadIds } = parsed;

    async function init() {
      try {
        await runMigrations();

        const [savedTheme, savedFontScale, savedColorTheme, savedLanguage, savedBlockImages] =
          await Promise.all([
            getSetting("theme"),
            getSetting("font_size"),
            getSetting("color_theme"),
            getSetting("language"),
            getSetting("block_remote_images"),
          ]);

        if (savedTheme === "light" || savedTheme === "dark" || savedTheme === "system") {
          setTheme(savedTheme);
        }
        if (
          savedFontScale === "small" ||
          savedFontScale === "default" ||
          savedFontScale === "large" ||
          savedFontScale === "xlarge"
        ) {
          setFontScale(savedFontScale);
        }
        if (savedColorTheme && COLOR_THEMES.some((th) => th.id === savedColorTheme)) {
          setColorTheme(savedColorTheme as ColorThemeId);
        }
        if (savedLanguage === "en" || savedLanguage === "vi") {
          setLanguage(savedLanguage);
        }
        setBlockImages(savedBlockImages !== "false");

        const dbAccounts = await getAllAccounts();
        setAccounts(
          dbAccounts.map((a) => ({
            id: a.id,
            email: a.email,
            displayName: a.display_name,
            avatarUrl: a.avatar_url,
            isActive: a.is_active === 1,
            provider: a.provider,
          })),
        );
        useAccountStore.setState({ activeAccountId: accountId });

        await initializeClients();

        const loaded = await Promise.all(
          threadIds.map(async (threadId): Promise<CompareColumnData> => {
            const dbThread = await getThreadById(accountId, threadId);
            if (!dbThread) {
              return { threadId, thread: null, messages: [] };
            }
            const [labelIds, messages] = await Promise.all([
              getThreadLabelIds(accountId, threadId),
              getMessagesForThread(accountId, threadId),
            ]);
            return {
              threadId,
              thread: {
                id: dbThread.id,
                accountId: dbThread.account_id,
                subject: dbThread.subject,
                snippet: dbThread.snippet,
                lastMessageAt: dbThread.last_message_at ?? 0,
                messageCount: dbThread.message_count,
                isRead: dbThread.is_read === 1,
                isStarred: dbThread.is_starred === 1,
                isPinned: dbThread.is_pinned === 1,
                isMuted: dbThread.is_muted === 1,
                hasAttachments: dbThread.has_attachments === 1,
                labelIds,
                fromName: dbThread.from_name,
                fromAddress: dbThread.from_address,
              },
              messages,
            };
          }),
        );

        setColumns(loaded);

        const uniqueSenders = [
          ...new Set(
            loaded
              .flatMap((col) => col.messages)
              .map((m) => m.from_address)
              .filter((addr): addr is string => Boolean(addr)),
          ),
        ];
        if (uniqueSenders.length > 0) {
          const allowed = await getAllowlistedSenders(accountId, uniqueSenders).catch(
            () => new Set<string>(),
          );
          setAllowlistedSenders(allowed);
        }
      } catch (err) {
        console.error("Failed to initialize compare window:", err);
        setError(t("compare.loadError"));
      }
      setLoading(false);
    }

    init();

    const handleFocus = () => {
      hydrateWindowLanguage().catch(() => {});
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on window mount
  }, []);

  // Sync theme class to <html>
  const theme = useUIStore((s) => s.theme);
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") {
      root.classList.add("dark");
    } else if (theme === "light") {
      root.classList.remove("dark");
    } else if (typeof window.matchMedia === "function") {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      const apply = () => {
        if (mq.matches) root.classList.add("dark");
        else root.classList.remove("dark");
      };
      apply();
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
  }, [theme]);

  // Sync font-scale class to <html>
  const fontScale = useUIStore((s) => s.fontScale);
  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove(
      "font-scale-small",
      "font-scale-default",
      "font-scale-large",
      "font-scale-xlarge",
    );
    root.classList.add(`font-scale-${fontScale}`);
  }, [fontScale]);

  // Apply color theme CSS custom properties to <html>
  const colorTheme = useUIStore((s) => s.colorTheme);
  useEffect(() => {
    const root = document.documentElement;
    const props = [
      "--color-accent",
      "--color-accent-hover",
      "--color-accent-light",
      "--color-bg-selected",
      "--color-sidebar-active",
    ];

    const apply = () => {
      if (colorTheme === "indigo") {
        for (const p of props) root.style.removeProperty(p);
        return;
      }
      const themeData = getThemeById(colorTheme);
      const isDark =
        theme === "dark" ||
        (theme === "system" &&
          typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-color-scheme: dark)").matches);
      const colors = isDark ? themeData.dark : themeData.light;
      root.style.setProperty("--color-accent", colors.accent);
      root.style.setProperty("--color-accent-hover", colors.accentHover);
      root.style.setProperty("--color-accent-light", colors.accentLight);
      root.style.setProperty("--color-bg-selected", colors.bgSelected);
      root.style.setProperty("--color-sidebar-active", colors.sidebarActive);
    };

    apply();

    if (theme === "system" && typeof window.matchMedia === "function") {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
  }, [colorTheme, theme]);

  const handleColumnScroll = useCallback(
    (sourceIndex: number) => {
      if (!syncScroll || isSyncingScrollRef.current) return;
      const source = scrollRefs.current[sourceIndex];
      if (!source) return;
      const maxScroll = source.scrollHeight - source.clientHeight;
      const ratio = maxScroll > 0 ? source.scrollTop / maxScroll : 0;

      isSyncingScrollRef.current = true;
      scrollRefs.current.forEach((el, idx) => {
        if (!el || idx === sourceIndex) return;
        const targetMax = el.scrollHeight - el.clientHeight;
        if (targetMax > 0) {
          el.scrollTop = Math.round(ratio * targetMax);
        }
      });
      requestAnimationFrame(() => {
        isSyncingScrollRef.current = false;
      });
    },
    [syncScroll],
  );

  const handleRemoveColumn = useCallback((threadId: string) => {
    setColumns((prev) => (prev.length > 2 ? prev.filter((c) => c.threadId !== threadId) : prev));
  }, []);

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-bg-primary text-text-secondary">
        <span className="text-sm">{t("compare.loading")}</span>
      </div>
    );
  }

  if (error || columns.length === 0) {
    return (
      <div className="flex h-screen items-center justify-center bg-bg-primary text-text-secondary">
        <span className="text-sm">{error ?? t("compare.missingParams")}</span>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen bg-bg-primary text-text-primary">
      {/* Top toolbar */}
      <header className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-border-primary bg-bg-secondary/70 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Columns2 size={16} className="text-accent shrink-0" />
          <h1 className="text-sm font-semibold text-text-primary truncate">
            {t("compare.windowTitle", { count: columns.length })}
          </h1>
          <span className="text-[0.6875rem] font-medium px-2 py-0.5 rounded-full bg-accent/10 text-accent shrink-0">
            {t("compare.columnsBadge", { count: columns.length })}
          </span>
        </div>

        <button
          type="button"
          onClick={() => setSyncScroll((v) => !v)}
          aria-pressed={syncScroll}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
            syncScroll
              ? "bg-accent/10 text-accent border-accent/40"
              : "bg-bg-primary text-text-secondary border-border-primary hover:bg-bg-hover"
          }`}
        >
          <Link2 size={13} />
          <span>{t("compare.syncScroll")}</span>
        </button>
      </header>

      {/* Split columns */}
      <div
        className="flex-1 min-h-0 grid divide-x divide-border-primary overflow-x-auto"
        style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(280px, 1fr))` }}
      >
        {columns.map((col, idx) => {
          const lastMsg = col.messages[col.messages.length - 1];
          const fromDisplay =
            col.thread?.fromName ??
            col.thread?.fromAddress ??
            lastMsg?.from_name ??
            lastMsg?.from_address ??
            t("common.unknown");

          return (
            <section
              key={col.threadId}
              aria-label={`Column ${idx + 1}: ${col.thread?.subject ?? col.threadId}`}
              className="flex flex-col min-w-0 min-h-0 bg-bg-primary"
            >
              {/* Sticky column header */}
              <div className="px-3.5 py-2.5 border-b border-border-primary bg-bg-secondary/40 shrink-0">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[0.6875rem] font-semibold px-1.5 py-0.5 rounded bg-bg-tertiary text-text-secondary shrink-0 tabular-nums">
                      #{idx + 1}
                    </span>
                    <h2
                      className="text-sm font-semibold text-text-primary truncate"
                      title={col.thread?.subject ?? t("thread.noSubject")}
                    >
                      {col.thread ? (col.thread.subject ?? t("thread.noSubject")) : t("compare.threadNotFound")}
                    </h2>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {col.thread && (
                      <button
                        type="button"
                        onClick={() => openSingleThreadWindow(col.thread!)}
                        title={t("compare.openSingleWindow")}
                        className="p-1 text-text-tertiary hover:text-text-primary hover:bg-bg-hover rounded transition-colors"
                      >
                        <ExternalLink size={13} />
                      </button>
                    )}
                    {columns.length > 2 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveColumn(col.threadId)}
                        title={t("compare.removeColumn")}
                        className="p-1 text-text-tertiary hover:text-danger hover:bg-bg-hover rounded transition-colors"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                </div>

                {col.thread && (
                  <div className="mt-1 flex items-center justify-between gap-2 text-[0.75rem] text-text-tertiary">
                    <span className="truncate">{fromDisplay}</span>
                    <span className="shrink-0 tabular-nums">
                      {col.thread.lastMessageAt > 0
                        ? formatFullDate(col.thread.lastMessageAt)
                        : ""}
                    </span>
                  </div>
                )}
              </div>

              {/* Scrollable messages body */}
              <div
                ref={(el) => {
                  scrollRefs.current[idx] = el;
                }}
                onScroll={() => handleColumnScroll(idx)}
                className="flex-1 min-h-0 overflow-y-auto"
              >
                {!col.thread ? (
                  <div className="p-6 text-sm text-text-tertiary text-center">
                    {t("compare.threadNotFound")}
                  </div>
                ) : (
                  col.messages.map((msg, msgIdx) => (
                    <MessageItem
                      key={msg.id}
                      message={msg}
                      isLast={msgIdx === col.messages.length - 1}
                      defaultExpanded={msgIdx === col.messages.length - 1}
                      blockImages={blockImages}
                      senderAllowlisted={
                        msg.from_address ? allowlistedSenders.has(msg.from_address) : false
                      }
                      isSpam={col.thread?.labelIds.includes("SPAM")}
                    />
                  ))
                )}
              </div>
            </section>
          );
        })}
      </div>
      <SelectionTranslator />
    </div>
  );
}
