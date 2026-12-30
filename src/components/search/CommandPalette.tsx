import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import { CSSTransition } from "react-transition-group";
import { useUIStore } from "@/stores/uiStore";
import { useComposerStore } from "@/stores/composerStore";
import { useThreadStore } from "@/stores/threadStore";
import { useAccountStore } from "@/stores/accountStore";
import { archiveThread, spamThread, starThread } from "@/services/emailActions";
import { triggerSync } from "@/services/gmail/syncManager";
import { getTemplatesForAccount, type DbTemplate } from "@/services/db/templates";
import { useActiveLabel } from "@/hooks/useRouteNavigation";
import { navigateToLabel, navigateBack, getSelectedThreadId } from "@/router/navigate";
import { useTranslation } from "@/i18n";

interface Command {
  id: string;
  label: string;
  shortcut?: string;
  category: string;
  action: () => void;
}

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
}

export function CommandPalette({ isOpen, onClose }: CommandPaletteProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const toggleSidebar = useUIStore((s) => s.toggleSidebar);
  const toggleContactSidebar = useUIStore((s) => s.toggleContactSidebar);
  const setTheme = useUIStore((s) => s.setTheme);
  const openComposer = useComposerStore((s) => s.openComposer);
  const activeLabel = useActiveLabel();
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const [templates, setTemplates] = useState<DbTemplate[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    setQuery("");
    setSelectedIdx(0);
    if (activeAccountId) {
      getTemplatesForAccount(activeAccountId).then(setTemplates);
    }
  }, [isOpen, activeAccountId]);

  const commands: Command[] = useMemo(() => {
    const navCat = t("palette.catNavigation");
    const actCat = t("palette.catActions");
    const taskCat = t("palette.catTasks");
    const aiCat = t("palette.catAi");
    const setCat = t("palette.catSettings");
    const tmplCat = t("palette.catTemplates");

    return [
      // Navigation
      { id: "go-inbox", label: t("palette.goInbox"), shortcut: "g i", category: navCat, action: () => { navigateToLabel("inbox"); onClose(); } },
      { id: "go-starred", label: t("palette.goStarred"), shortcut: "g s", category: navCat, action: () => { navigateToLabel("starred"); onClose(); } },
      { id: "go-sent", label: t("palette.goSent"), shortcut: "g t", category: navCat, action: () => { navigateToLabel("sent"); onClose(); } },
      { id: "go-drafts", label: t("palette.goDrafts"), shortcut: "g d", category: navCat, action: () => { navigateToLabel("drafts"); onClose(); } },
      { id: "go-snoozed", label: t("palette.goSnoozed"), category: navCat, action: () => { navigateToLabel("snoozed"); onClose(); } },
      { id: "go-trash", label: t("palette.goTrash"), category: navCat, action: () => { navigateToLabel("trash"); onClose(); } },
      { id: "go-all", label: t("palette.goAll"), category: navCat, action: () => { navigateToLabel("all"); onClose(); } },
      { id: "go-calendar", label: t("palette.goCalendar"), category: navCat, action: () => { navigateToLabel("calendar"); onClose(); } },
      { id: "go-attachments", label: t("palette.goAttachments"), shortcut: "g a", category: navCat, action: () => { navigateToLabel("attachments"); onClose(); } },
      { id: "go-notes", label: t("palette.goNotes"), category: navCat, action: () => { navigateToLabel("notes"); onClose(); } },
      { id: "go-settings", label: t("palette.goSettings"), category: navCat, action: () => { navigateToLabel("settings"); onClose(); } },
      { id: "go-help", label: t("palette.goHelp"), category: navCat, action: () => { navigateToLabel("help"); onClose(); } },

      // Actions
      { id: "compose", label: t("palette.compose"), shortcut: "c", category: actCat, action: () => { openComposer(); onClose(); } },
      { id: "sync-now", label: t("palette.syncNow"), shortcut: "F5", category: actCat, action: () => {
        onClose();
        if (activeAccountId) void triggerSync([activeAccountId]);
      } },
      { id: "archive", label: t("palette.archive"), shortcut: "e", category: actCat, action: async () => {
        onClose();
        const selectedId = getSelectedThreadId();
        const accountId = useAccountStore.getState().activeAccountId;
        if (!selectedId || !accountId) return;
        await archiveThread(accountId, selectedId, []);
      } },
      { id: "star", label: t("palette.star"), shortcut: "s", category: actCat, action: async () => {
        onClose();
        const selectedId = getSelectedThreadId();
        const accountId = useAccountStore.getState().activeAccountId;
        if (!selectedId || !accountId) return;
        const thread = useThreadStore.getState().threadMap.get(selectedId);
        await starThread(accountId, selectedId, [], !(thread?.isStarred ?? false));
      } },
      { id: "deselect", label: t("palette.closeThread"), shortcut: "Esc", category: actCat, action: () => { navigateBack(); onClose(); } },
      { id: "spam", label: activeLabel === "spam" ? t("action.notSpam") : t("action.spam"), shortcut: "!", category: actCat, action: async () => {
        onClose();
        const selectedId = getSelectedThreadId();
        const accountId = useAccountStore.getState().activeAccountId;
        if (!selectedId || !accountId) return;
        await spamThread(accountId, selectedId, [], activeLabel !== "spam");
      } },

      // Tasks
      { id: "task-create", label: t("palette.createTask"), category: taskCat, action: () => {
        onClose();
        useUIStore.getState().setTaskSidebarVisible(true);
      } },
      { id: "task-extract", label: t("palette.extractTask"), shortcut: "t", category: taskCat, action: () => {
        onClose();
        const threadId = getSelectedThreadId();
        if (threadId) {
          window.dispatchEvent(new CustomEvent("velo-extract-task", { detail: { threadId } }));
        }
      } },
      { id: "task-view", label: t("palette.viewTasks"), shortcut: "g k", category: taskCat, action: () => { navigateToLabel("tasks"); onClose(); } },
      { id: "task-toggle-panel", label: t("palette.toggleTaskPanel"), category: taskCat, action: () => { useUIStore.getState().toggleTaskSidebar(); onClose(); } },

      // AI
      { id: "ask-ai", label: t("palette.askAi"), category: aiCat, action: () => { onClose(); window.dispatchEvent(new Event("velo-toggle-ask-inbox")); } },

      // Settings / Panels
      { id: "toggle-sidebar", label: t("palette.toggleSidebar"), shortcut: "Ctrl+Shift+E", category: setCat, action: () => { toggleSidebar(); onClose(); } },
      { id: "toggle-contacts", label: t("palette.toggleContacts"), category: setCat, action: () => { toggleContactSidebar(); onClose(); } },
      { id: "theme-light", label: t("palette.themeLight"), category: setCat, action: () => { setTheme("light"); onClose(); } },
      { id: "theme-dark", label: t("palette.themeDark"), category: setCat, action: () => { setTheme("dark"); onClose(); } },
      { id: "theme-system", label: t("palette.themeSystem"), category: setCat, action: () => { setTheme("system"); onClose(); } },

      // Templates
      ...templates.map((tmpl) => ({
        id: `template-${tmpl.id}`,
        label: t("palette.insertTemplate", { name: tmpl.name }),
        category: tmplCat,
        action: () => {
          openComposer({
            mode: "new" as const,
            to: [],
            subject: tmpl.subject ?? "",
            bodyHtml: tmpl.body_html,
          });
          onClose();
        },
      })),
    ];
  }, [t, onClose, openComposer, activeLabel, activeAccountId, toggleSidebar, toggleContactSidebar, setTheme, templates]);

  const filtered = query
    ? commands.filter(
        (c) =>
          c.label.toLowerCase().includes(query.toLowerCase()) ||
          c.category.toLowerCase().includes(query.toLowerCase()),
      )
    : commands;

  useEffect(() => {
    itemRefs.current[selectedIdx]?.scrollIntoView({ block: "nearest" });
  }, [selectedIdx]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIdx((p) => Math.min(p + 1, Math.max(0, filtered.length - 1)));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((p) => Math.max(p - 1, 0));
      } else if (e.key === "Enter" && filtered[selectedIdx]) {
        filtered[selectedIdx].action();
      } else if (e.key === "Escape") {
        onClose();
      }
    },
    [filtered, selectedIdx, onClose],
  );

  const filteredIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    filtered.forEach((cmd, idx) => map.set(cmd.id, idx));
    return map;
  }, [filtered]);
  const categories = useMemo(() => [...new Set(filtered.map((c) => c.category))], [filtered]);

  return (
    <CSSTransition nodeRef={overlayRef} in={isOpen} timeout={200} classNames="modal" unmountOnExit>
    <div ref={overlayRef} className="fixed inset-0 z-[60] flex items-start justify-center pt-[15vh]">
      <div className="absolute inset-0 bg-black/30 glass-backdrop" onClick={onClose} />
      <div className="relative bg-bg-primary border border-border-primary rounded-lg glass-modal w-full max-w-lg overflow-hidden modal-panel">
        {/* Input */}
        <div className="px-4 py-3 border-b border-border-primary">
          <input
            ref={inputRef}
            autoFocus
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder={t("palette.placeholder")}
            className="w-full bg-transparent text-sm text-text-primary outline-none placeholder:text-text-tertiary"
          />
        </div>

        {/* Results */}
        <div className="max-h-80 overflow-y-auto py-1">
          {filtered.length === 0 ? (
            <div className="px-4 py-6 text-center text-sm text-text-tertiary">
              {t("palette.noResults")}
            </div>
          ) : (
            categories.map((cat) => (
              <div key={cat}>
                <div className="px-4 py-1 text-[0.625rem] font-semibold uppercase tracking-wider text-text-tertiary">
                  {cat}
                </div>
                {filtered
                  .filter((c) => c.category === cat)
                  .map((cmd) => {
                    const globalIdx = filteredIndexMap.get(cmd.id) ?? -1;
                    return (
                      <button
                        key={cmd.id}
                        ref={(el) => {
                          if (globalIdx >= 0) itemRefs.current[globalIdx] = el;
                        }}
                        onClick={cmd.action}
                        className={`w-full text-left px-4 py-2 flex items-center justify-between hover:bg-bg-hover text-sm ${
                          globalIdx === selectedIdx ? "bg-bg-hover" : ""
                        }`}
                      >
                        <span className="text-text-primary">{cmd.label}</span>
                        {cmd.shortcut && (
                          <kbd className="text-[0.625rem] text-text-tertiary bg-bg-tertiary px-1.5 py-0.5 rounded">
                            {cmd.shortcut}
                          </kbd>
                        )}
                      </button>
                    );
                  })}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
    </CSSTransition>
  );
}
