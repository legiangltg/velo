import { useState, useEffect, useCallback } from "react";
import { Trash2, Pencil, ChevronUp, ChevronDown, X, GripVertical } from "lucide-react";
import { useAccountStore } from "@/stores/accountStore";
import { useLabelStore, isSystemLabel, type Label } from "@/stores/labelStore";
import { notifyLabelDeleteFailed } from "@/stores/confirmDialogStore";
import { LabelForm } from "@/components/labels/LabelForm";
import { useTranslation } from "@/i18n";

export function LabelEditor() {
  const { t } = useTranslation();
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const { labels, loadLabels, deleteLabel, reorderLabels } = useLabelStore();

  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draggedLabelId, setDraggedLabelId] = useState<string | null>(null);
  const [dragOverLabelId, setDragOverLabelId] = useState<string | null>(null);

  useEffect(() => {
    if (activeAccountId) {
      loadLabels(activeAccountId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadLabels is a stable store function, only re-run on activeAccountId change
  }, [activeAccountId]);

  const resetForm = useCallback(() => {
    setEditingId(null);
    setShowForm(false);
    setError(null);
  }, []);

  const handleEdit = useCallback((label: Label) => {
    setEditingId(label.id);
    setShowForm(true);
    setError(null);
  }, []);

  const handleDelete = useCallback(async (label: Label) => {
    if (!activeAccountId) return;
    setError(null);
    try {
      await deleteLabel(activeAccountId, label.id);
      if (editingId === label.id) resetForm();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to delete label";
      setError(message);
      notifyLabelDeleteFailed({
        accountId: activeAccountId,
        labelId: label.id,
        labelName: label.name,
        errorMessage: message,
      });
    }
  }, [activeAccountId, deleteLabel, editingId, resetForm]);

  const handleMoveUp = useCallback(async (index: number) => {
    if (!activeAccountId || index === 0) return;
    const newOrder = labels.map((l) => l.id);
    const a = newOrder[index - 1]!;
    const b = newOrder[index]!;
    newOrder[index - 1] = b;
    newOrder[index] = a;
    await reorderLabels(activeAccountId, newOrder);
  }, [activeAccountId, labels, reorderLabels]);

  const handleMoveDown = useCallback(async (index: number) => {
    if (!activeAccountId || index >= labels.length - 1) return;
    const newOrder = labels.map((l) => l.id);
    const a = newOrder[index]!;
    const b = newOrder[index + 1]!;
    newOrder[index] = b;
    newOrder[index + 1] = a;
    await reorderLabels(activeAccountId, newOrder);
  }, [activeAccountId, labels, reorderLabels]);

  const handleDragStart = useCallback(
    (e: React.DragEvent, labelId: string) => {
      setDraggedLabelId(labelId);
      setDragOverLabelId(null);
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", labelId);
      }
    },
    [],
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent, targetLabelId: string) => {
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = "move";
      }
      if (draggedLabelId && draggedLabelId !== targetLabelId) {
        setDragOverLabelId(targetLabelId);
      }
    },
    [draggedLabelId],
  );

  const handleDrop = useCallback(
    async (e: React.DragEvent, targetLabelId: string) => {
      e.preventDefault();
      const sourceId = draggedLabelId ?? e.dataTransfer?.getData("text/plain") ?? "";
      setDraggedLabelId(null);
      setDragOverLabelId(null);
      if (!activeAccountId || !sourceId || sourceId === targetLabelId) return;

      const currentOrder = labels.map((l) => l.id);
      const fromIdx = currentOrder.indexOf(sourceId);
      const toIdx = currentOrder.indexOf(targetLabelId);
      if (fromIdx === -1 || toIdx === -1) return;

      const nextOrder = [...currentOrder];
      const [moved] = nextOrder.splice(fromIdx, 1);
      nextOrder.splice(toIdx, 0, moved!);
      await reorderLabels(activeAccountId, nextOrder);
    },
    [activeAccountId, draggedLabelId, labels, reorderLabels],
  );

  const handleDragEnd = useCallback(() => {
    setDraggedLabelId(null);
    setDragOverLabelId(null);
  }, []);

  const editingLabel = editingId ? labels.find((l) => l.id === editingId) ?? null : null;

  return (
    <div className="space-y-3">
      {error && (
        <div className="flex items-center gap-2 px-3 py-2 bg-danger/10 text-danger text-xs rounded-md">
          <span className="flex-1">{error}</span>
          <button onClick={() => setError(null)} className="shrink-0">
            <X size={12} />
          </button>
        </div>
      )}

      {labels.length === 0 && !showForm && (
        <p className="text-sm text-text-tertiary">{t("settings.rules.noUserLabels")}</p>
      )}

      {labels.map((label, index) => {
        const canModify = !isSystemLabel(label.id, label.type);
        const isDragging = draggedLabelId === label.id;
        const isDragOver = dragOverLabelId === label.id;
        return (
          <div key={label.id}>
            <div
              draggable={labels.length > 1}
              onDragStart={(e) => handleDragStart(e, label.id)}
              onDragOver={(e) => handleDragOver(e, label.id)}
              onDrop={(e) => handleDrop(e, label.id)}
              onDragEnd={handleDragEnd}
              className={`flex items-center justify-between py-2 px-3 bg-bg-secondary rounded-md transition-all ${
                labels.length > 1 ? "cursor-grab active:cursor-grabbing" : ""
              } ${isDragging ? "opacity-50" : ""} ${
                isDragOver ? "ring-2 ring-accent bg-accent/5" : ""
              }`}
            >
              <div className="flex items-center gap-2 flex-1 min-w-0">
                {labels.length > 1 && (
                  <span
                    className="text-text-tertiary shrink-0"
                    title={t("settings.rules.dragToReorder")}
                    aria-label={t("settings.rules.dragToReorder")}
                  >
                    <GripVertical size={13} />
                  </span>
                )}
                {label.colorBg ? (
                  <span
                    className="w-3 h-3 rounded-full shrink-0"
                    style={{ backgroundColor: label.colorBg }}
                  />
                ) : (
                  <span className="w-3 h-3 rounded-full shrink-0 bg-text-tertiary/30" />
                )}
                <span className="text-sm font-medium text-text-primary truncate">
                  {label.name}
                </span>
              </div>
              <div className="flex items-center gap-0.5">
                <button
                  onClick={() => handleMoveUp(index)}
                  disabled={index === 0}
                  className="p-1 text-text-tertiary hover:text-text-primary disabled:opacity-30 disabled:cursor-not-allowed"
                  title={t("settings.rules.moveUp")}
                >
                  <ChevronUp size={13} />
                </button>
                <button
                  onClick={() => handleMoveDown(index)}
                  disabled={index === labels.length - 1}
                  className="p-1 text-text-tertiary hover:text-text-primary disabled:opacity-30 disabled:cursor-not-allowed"
                  title={t("settings.rules.moveDown")}
                >
                  <ChevronDown size={13} />
                </button>
                {canModify && (
                  <>
                    <button
                      onClick={() => handleEdit(label)}
                      className="p-1 text-text-tertiary hover:text-text-primary"
                      title={t("settings.rules.edit")}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      onClick={() => handleDelete(label)}
                      className="p-1 text-text-tertiary hover:text-danger"
                      title={t("settings.rules.delete")}
                    >
                      <Trash2 size={13} />
                    </button>
                  </>
                )}
              </div>
            </div>
            {/* Inline edit form under the label being edited */}
            {canModify && showForm && editingId === label.id && activeAccountId && (
              <div className="mt-1">
                <LabelForm
                  accountId={activeAccountId}
                  label={editingLabel}
                  onDone={resetForm}
                />
              </div>
            )}
          </div>
        );
      })}

      {/* New label form at bottom */}
      {showForm && !editingId && activeAccountId ? (
        <LabelForm
          accountId={activeAccountId}
          onDone={resetForm}
        />
      ) : !showForm && (
        <button
          onClick={() => { setShowForm(true); setEditingId(null); setError(null); }}
          className="text-xs text-accent hover:text-accent-hover"
        >
          {t("settings.rules.addLabel")}
        </button>
      )}
    </div>
  );
}
