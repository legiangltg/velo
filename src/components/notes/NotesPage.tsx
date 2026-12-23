import { useState, useEffect, useCallback, useMemo, type ReactNode } from "react";
import { StickyNote, Search, X, ExternalLink, Pencil, Trash2, Check, LayoutGrid, List } from "lucide-react";
import { useAccountStore } from "@/stores/accountStore";
import { useThreadStore } from "@/stores/threadStore";
import {
  getAllNotesForAccount,
  upsertThreadNote,
  deleteThreadNote,
  upsertMessageNote,
  deleteMessageNote,
  type ThreadNoteWithContext,
} from "@/services/db/threadNotes";
import {
  THREAD_NOTE_CHANGED_EVENT,
  emitThreadNoteChanged,
} from "@/components/email/ThreadNoteBanner";
import { EmptyState } from "@/components/ui/EmptyState";
import { navigateToLabel } from "@/router/navigate";
import { formatRelativeDate } from "@/utils/date";
import { useTranslation } from "@/i18n";

type NoteSortOrder = "updatedDesc" | "updatedAsc";
type NotesViewMode = "keep" | "list";

const NOTES_VIEW_STORAGE_KEY = "velo_notes_view_mode";

function getInitialViewMode(): NotesViewMode {
  try {
    const saved = localStorage.getItem(NOTES_VIEW_STORAGE_KEY);
    if (saved === "list" || saved === "keep") return saved;
  } catch {
    // ignore storage failures
  }
  return "keep";
}

function getKeepColumnsClass(count: number): string {
  if (count <= 1) return "columns-1 max-w-md mx-auto";
  if (count === 2) return "columns-1 sm:columns-2 max-w-3xl mx-auto gap-3.5";
  if (count === 3) return "columns-1 sm:columns-2 lg:columns-3 max-w-5xl mx-auto gap-3.5";
  return "columns-1 sm:columns-2 lg:columns-3 xl:columns-4 max-w-6xl mx-auto gap-3.5";
}

function highlightMatches(text: string, query: string): ReactNode {
  const trimmed = query.trim();
  if (!trimmed) return text;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(${escaped})`, "ig");
  const parts = text.split(regex);
  if (parts.length <= 1) return text;
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark
        key={idx}
        className="bg-amber-300/60 dark:bg-amber-500/35 text-inherit rounded px-0.5"
      >
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

function toMs(unixSecondsOrMs: number): number {
  return unixSecondsOrMs > 1e12 ? unixSecondsOrMs : unixSecondsOrMs * 1000;
}

export function NotesPage() {
  const { t } = useTranslation();
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const accounts = useAccountStore((s) => s.accounts);
  const accountId = activeAccountId ?? accounts.find((a) => a.isActive)?.id ?? null;

  const [notes, setNotes] = useState<ThreadNoteWithContext[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [sortOrder, setSortOrder] = useState<NoteSortOrder>("updatedDesc");
  const [viewMode, setViewMode] = useState<NotesViewMode>(getInitialViewMode);
  const [editingNoteKey, setEditingNoteKey] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [saving, setSaving] = useState(false);

  const getNoteKey = useCallback(
    (item: ThreadNoteWithContext) => `${item.account_id}:${item.thread_id}:${item.message_id ?? ""}`,
    [],
  );

  const handleViewModeChange = useCallback((nextMode: NotesViewMode) => {
    setViewMode(nextMode);
    try {
      localStorage.setItem(NOTES_VIEW_STORAGE_KEY, nextMode);
    } catch {
      // ignore storage failures
    }
  }, []);

  const loadNotes = useCallback(async (acctId: string) => {
    setLoading(true);
    try {
      const rows = await getAllNotesForAccount(acctId);
      setNotes(rows);
    } catch (err) {
      console.error("Failed to load email notes:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (accountId) {
      loadNotes(accountId);
    } else {
      setNotes([]);
      setLoading(false);
    }
    setEditingNoteKey(null);
  }, [accountId, loadNotes]);

  useEffect(() => {
    if (!accountId) return;
    const onChanged = (e: Event) => {
      const detail = (e as CustomEvent).detail as { accountId?: string } | undefined;
      if (!detail || detail.accountId === accountId) {
        loadNotes(accountId);
      }
    };
    const onSyncDone = () => loadNotes(accountId);
    window.addEventListener(THREAD_NOTE_CHANGED_EVENT, onChanged);
    window.addEventListener("velo-sync-done", onSyncDone);
    return () => {
      window.removeEventListener(THREAD_NOTE_CHANGED_EVENT, onChanged);
      window.removeEventListener("velo-sync-done", onSyncDone);
    };
  }, [accountId, loadNotes]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? notes.filter((item) => {
          if (item.note.toLowerCase().includes(q)) return true;
          if (item.subject?.toLowerCase().includes(q)) return true;
          if (item.from_name?.toLowerCase().includes(q)) return true;
          if (item.from_address?.toLowerCase().includes(q)) return true;
          return false;
        })
      : [...notes];

    list.sort((a, b) =>
      sortOrder === "updatedDesc" ? b.updated_at - a.updated_at : a.updated_at - b.updated_at,
    );
    return list;
  }, [notes, searchQuery, sortOrder]);

  const startEditing = useCallback((item: ThreadNoteWithContext) => {
    setEditingNoteKey(getNoteKey(item));
    setEditDraft(item.note);
  }, [getNoteKey]);

  const handleSaveEdit = useCallback(
    async (item: ThreadNoteWithContext) => {
      if (!accountId || saving) return;
      setSaving(true);
      const trimmed = editDraft.trim();
      try {
        if (item.message_id) {
          await upsertMessageNote(accountId, item.message_id, item.thread_id, trimmed);
        } else {
          await upsertThreadNote(accountId, item.thread_id, trimmed);
        }
        emitThreadNoteChanged(accountId, item.thread_id, trimmed || null, item.message_id);
        setEditingNoteKey(null);
      } finally {
        setSaving(false);
      }
    },
    [accountId, editDraft, saving],
  );

  const handleDelete = useCallback(
    async (item: ThreadNoteWithContext) => {
      if (!accountId || saving) return;
      setSaving(true);
      const key = getNoteKey(item);
      try {
        if (item.message_id) {
          await deleteMessageNote(accountId, item.message_id);
        } else {
          await deleteThreadNote(accountId, item.thread_id);
        }
        emitThreadNoteChanged(accountId, item.thread_id, null, item.message_id);
        if (editingNoteKey === key) {
          setEditingNoteKey(null);
        }
      } finally {
        setSaving(false);
      }
    },
    [accountId, editingNoteKey, getNoteKey, saving],
  );

  const handleOpenEmail = useCallback((item: ThreadNoteWithContext) => {
    if (item.message_id) {
      useThreadStore.getState().setTargetMessage(item.thread_id, item.message_id);
    }
    navigateToLabel("all", { threadId: item.thread_id });
  }, []);

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="shrink-0 px-4 py-3 border-b border-border-primary">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <StickyNote size={18} className="text-amber-500" />
            <h1 className="text-base font-semibold text-text-primary">{t("notesPage.title")}</h1>
            <span className="text-xs text-text-tertiary">({filtered.length})</span>
          </div>

          <div className="flex-1" />

          {/* Search inside notes */}
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-tertiary" />
            <input
              type="text"
              placeholder={t("notesPage.searchPlaceholder")}
              aria-label={t("notesPage.searchPlaceholder")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-8 pr-7 py-1.5 text-xs rounded-md border border-border-primary bg-bg-secondary text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-1 focus:ring-accent w-64"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label={t("notesPage.clearSearch")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-primary"
              >
                <X size={12} />
              </button>
            )}
          </div>

          {/* Sort */}
          <select
            aria-label={t("notesPage.sortLabel")}
            value={sortOrder}
            onChange={(e) => setSortOrder(e.target.value as NoteSortOrder)}
            className="text-xs rounded-md border border-border-primary bg-bg-secondary text-text-primary px-2 py-1.5 focus:outline-none focus:ring-1 focus:ring-accent"
          >
            <option value="updatedDesc">{t("notesPage.sortNewest")}</option>
            <option value="updatedAsc">{t("notesPage.sortOldest")}</option>
          </select>

          {/* View mode toggle: Keep masonry vs List */}
          <div className="flex border border-border-primary rounded-md overflow-hidden">
            <button
              type="button"
              onClick={() => handleViewModeChange("keep")}
              aria-pressed={viewMode === "keep"}
              aria-label={t("notesPage.keepView")}
              title={t("notesPage.keepView")}
              className={`p-1.5 transition-colors ${
                viewMode === "keep"
                  ? "bg-accent/15 text-accent"
                  : "text-text-tertiary hover:text-text-primary"
              }`}
            >
              <LayoutGrid size={14} />
            </button>
            <button
              type="button"
              onClick={() => handleViewModeChange("list")}
              aria-pressed={viewMode === "list"}
              aria-label={t("notesPage.listView")}
              title={t("notesPage.listView")}
              className={`p-1.5 transition-colors ${
                viewMode === "list"
                  ? "bg-accent/15 text-accent"
                  : "text-text-tertiary hover:text-text-primary"
              }`}
            >
              <List size={14} />
            </button>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4">
        {loading ? (
          <div className="flex items-center justify-center h-full">
            <p className="text-sm text-text-tertiary">{t("common.loading")}</p>
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={StickyNote}
            title={notes.length === 0 ? t("notesPage.emptyTitle") : t("notesPage.emptySearchTitle")}
            subtitle={
              notes.length === 0
                ? t("notesPage.emptySubtitle")
                : t("notesPage.emptySearchSubtitle")
            }
          />
        ) : (
          <div
            data-testid="notes-container"
            data-view-mode={viewMode}
            className={
              viewMode === "keep"
                ? getKeepColumnsClass(filtered.length)
                : "space-y-3 max-w-4xl mx-auto"
            }
          >
            {filtered.map((item) => {
              const noteKey = getNoteKey(item);
              const isEditing = editingNoteKey === noteKey;
              const sender = item.from_name || item.from_address || t("common.unknown");
              const subject = item.subject || t("thread.noSubject");
              const editorBlock = (
                <div className="space-y-2">
                  <textarea
                    value={editDraft}
                    onChange={(e) => setEditDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                        e.preventDefault();
                        handleSaveEdit(item);
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        setEditingNoteKey(null);
                      }
                    }}
                    rows={viewMode === "keep" ? 4 : 3}
                    autoFocus
                    aria-label={t("thread.noteTitle")}
                    className="w-full px-2.5 py-2 text-xs bg-bg-primary text-text-primary border border-border-primary rounded-md outline-none focus:border-amber-500 resize-y"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEditingNoteKey(null)}
                      disabled={saving}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-text-secondary hover:bg-bg-hover rounded transition-colors"
                    >
                      <X size={12} />
                      {t("thread.noteCancel")}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveEdit(item)}
                      disabled={saving}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-amber-600 hover:bg-amber-700 text-white rounded transition-colors disabled:opacity-50"
                    >
                      <Check size={12} />
                      {t("thread.noteSave")}
                    </button>
                  </div>
                </div>
              );

              if (viewMode === "keep") {
                return (
                  <div
                    key={noteKey}
                    className="break-inside-avoid mb-3.5 rounded-xl border border-amber-500/35 bg-amber-50/75 dark:bg-amber-950/20 p-4 shadow-sm hover:shadow-md hover:border-amber-500/55 transition-all flex flex-col gap-3"
                  >
                    {/* Keep card: note content prominent on top */}
                    {isEditing ? (
                      editorBlock
                    ) : (
                      <div
                        onClick={() => startEditing(item)}
                        className="text-[0.8125rem] text-text-primary whitespace-pre-wrap break-words leading-relaxed cursor-pointer"
                      >
                        {highlightMatches(item.note, searchQuery)}
                      </div>
                    )}

                    {/* Email reference + quick actions footer */}
                    <div className="pt-2.5 border-t border-amber-500/20 flex items-end justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => handleOpenEmail(item)}
                        className="text-left min-w-0 flex-1 group"
                        title={t("notesPage.openEmail")}
                      >
                        <div className="flex items-center gap-1 text-xs font-medium text-text-secondary group-hover:text-accent transition-colors truncate">
                          <span className="truncate">{highlightMatches(subject, searchQuery)}</span>
                          <ExternalLink size={11} className="shrink-0 opacity-60 group-hover:opacity-100" />
                        </div>
                        <div className="text-[0.6875rem] text-text-tertiary mt-0.5 truncate">
                          {highlightMatches(sender, searchQuery)} · {formatRelativeDate(toMs(item.updated_at))}
                        </div>
                      </button>

                      {!isEditing && (
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => startEditing(item)}
                            title={t("action.editNote")}
                            aria-label={t("action.editNote")}
                            className="p-1.5 rounded text-text-tertiary hover:text-text-primary hover:bg-amber-500/15 transition-colors"
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(item)}
                            disabled={saving}
                            title={t("thread.noteDelete")}
                            aria-label={t("thread.noteDelete")}
                            className="p-1.5 rounded text-text-tertiary hover:text-danger hover:bg-danger/10 transition-colors disabled:opacity-50"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={noteKey}
                  className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3.5 transition-colors hover:border-amber-500/50"
                >
                  {/* Email context header */}
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => handleOpenEmail(item)}
                      className="text-left min-w-0 flex-1 group"
                      title={t("notesPage.openEmail")}
                    >
                      <div className="flex items-center gap-1.5 text-sm font-medium text-text-primary group-hover:text-accent transition-colors truncate">
                        <span className="truncate">{highlightMatches(subject, searchQuery)}</span>
                        <ExternalLink size={12} className="shrink-0 opacity-60 group-hover:opacity-100" />
                      </div>
                      <div className="text-xs text-text-tertiary mt-0.5 flex items-center gap-2 truncate">
                        <span className="truncate">{highlightMatches(sender, searchQuery)}</span>
                        <span>·</span>
                        <span className="shrink-0">
                          {t("notesPage.updatedAt", {
                            time: formatRelativeDate(toMs(item.updated_at)),
                          })}
                        </span>
                      </div>
                    </button>

                    {!isEditing && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => startEditing(item)}
                          title={t("action.editNote")}
                          aria-label={t("action.editNote")}
                          className="p-1.5 rounded text-text-tertiary hover:text-text-primary hover:bg-bg-hover transition-colors"
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(item)}
                          disabled={saving}
                          title={t("thread.noteDelete")}
                          aria-label={t("thread.noteDelete")}
                          className="p-1.5 rounded text-text-tertiary hover:text-danger hover:bg-danger/10 transition-colors disabled:opacity-50"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Note body / editor */}
                  {isEditing ? (
                    <div className="mt-2.5">{editorBlock}</div>
                  ) : (
                    <div
                      onClick={() => startEditing(item)}
                      className="mt-2.5 px-3 py-2 rounded-md bg-bg-primary/70 border border-border-secondary text-xs text-text-primary whitespace-pre-wrap break-words leading-relaxed cursor-pointer hover:border-amber-500/40 transition-colors"
                    >
                      {highlightMatches(item.note, searchQuery)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
