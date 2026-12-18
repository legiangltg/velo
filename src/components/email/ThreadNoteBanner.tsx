import { useState, useEffect, useRef } from "react";
import { StickyNote, Pencil, Trash2, Check, X } from "lucide-react";
import { upsertThreadNote, deleteThreadNote } from "@/services/db/threadNotes";
import { useTranslation } from "@/i18n";

export const THREAD_NOTE_CHANGED_EVENT = "velo-thread-note-changed";

interface ThreadNoteBannerProps {
  accountId: string;
  threadId: string;
  noteText: string | null;
  isEditing: boolean;
  onEditingChange: (editing: boolean) => void;
  onNoteChange: (note: string | null) => void;
}

export function emitThreadNoteChanged(
  accountId: string,
  threadId: string,
  note: string | null,
): void {
  window.dispatchEvent(
    new CustomEvent(THREAD_NOTE_CHANGED_EVENT, {
      detail: { accountId, threadId, note },
    }),
  );
}

export function ThreadNoteBanner({
  accountId,
  threadId,
  noteText,
  isEditing,
  onEditingChange,
  onNoteChange,
}: ThreadNoteBannerProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(noteText ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (isEditing) {
      setDraft(noteText ?? "");
      setError(null);
      setTimeout(() => textareaRef.current?.focus(), 0);
    }
  }, [isEditing, noteText, threadId]);

  if (!isEditing && !noteText) {
    return null;
  }

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    const trimmed = draft.trim();
    try {
      await upsertThreadNote(accountId, threadId, trimmed);
      const nextValue = trimmed || null;
      onNoteChange(nextValue);
      emitThreadNoteChanged(accountId, threadId, nextValue);
      onEditingChange(false);
    } catch {
      setError(t("thread.noteSaveError"));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await deleteThreadNote(accountId, threadId);
      onNoteChange(null);
      emitThreadNoteChanged(accountId, threadId, null);
      onEditingChange(false);
    } catch {
      setError(t("thread.noteSaveError"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-4 mt-2 p-3 rounded-lg bg-amber-500/10 border border-amber-500/30">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300">
          <StickyNote size={14} className="shrink-0" />
          <span>{t("thread.noteTitle")}</span>
        </div>
        {!isEditing && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onEditingChange(true)}
              className="p-1 rounded text-text-tertiary hover:text-text-primary hover:bg-amber-500/15 transition-colors"
              title={t("action.editNote")}
              aria-label={t("action.editNote")}
            >
              <Pencil size={12} />
            </button>
            <button
              type="button"
              onClick={handleDelete}
              disabled={saving}
              className="p-1 rounded text-text-tertiary hover:text-danger hover:bg-danger/10 transition-colors disabled:opacity-50"
              title={t("thread.noteDelete")}
              aria-label={t("thread.noteDelete")}
            >
              <Trash2 size={12} />
            </button>
          </div>
        )}
      </div>

      {isEditing ? (
        <div className="mt-2 space-y-2">
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                handleSave();
              } else if (e.key === "Escape") {
                e.preventDefault();
                onEditingChange(false);
              }
            }}
            rows={3}
            placeholder={t("thread.notePlaceholder")}
            aria-label={t("thread.noteTitle")}
            className="w-full px-2.5 py-2 text-xs bg-bg-primary text-text-primary border border-border-primary rounded-md outline-none focus:border-amber-500 resize-y"
          />
          {error && <p className="text-xs text-danger">{error}</p>}
          <div className="flex items-center justify-between gap-2">
            <div>
              {noteText && (
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={saving}
                  className="inline-flex items-center gap-1 px-2 py-1 text-xs text-danger hover:bg-danger/10 rounded transition-colors disabled:opacity-50"
                >
                  <Trash2 size={12} />
                  {t("thread.noteDelete")}
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onEditingChange(false)}
                disabled={saving}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-text-secondary hover:bg-bg-hover rounded transition-colors"
              >
                <X size={12} />
                {t("thread.noteCancel")}
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-amber-600 hover:bg-amber-700 text-white rounded transition-colors disabled:opacity-50"
              >
                <Check size={12} />
                {t("thread.noteSave")}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div
          onClick={() => onEditingChange(true)}
          className="mt-1.5 text-xs text-text-primary whitespace-pre-wrap break-words leading-relaxed cursor-pointer hover:opacity-90"
        >
          {noteText}
        </div>
      )}
    </div>
  );
}
