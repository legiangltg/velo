import { useState, useEffect, useCallback, useMemo } from "react";
import { Trash2, Pencil, X, Play, Loader2 } from "lucide-react";
import { TextField } from "@/components/ui/TextField";
import { useAccountStore } from "@/stores/accountStore";
import { useLabelStore } from "@/stores/labelStore";
import { getLabelsForAccount, type DbLabel } from "@/services/db/labels";
import { applyFiltersToExistingMessages } from "@/services/filters/filterEngine";
import { useTranslation } from "@/i18n";
import {
  getFiltersForAccount,
  insertFilter,
  updateFilter,
  deleteFilter,
  type DbFilterRule,
  type FilterCriteria,
  type FilterActions,
} from "@/services/db/filters";

export function FilterEditor() {
  const { t } = useTranslation();
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const storeLabels = useLabelStore((s) => s.labels);
  const [filters, setFilters] = useState<DbFilterRule[]>([]);
  const [dbLabels, setDbLabels] = useState<DbLabel[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runningFilterId, setRunningFilterId] = useState<string | null>(null);
  const [runStatus, setRunStatus] = useState<string | null>(null);

  // Form state
  const [name, setName] = useState("");
  const [criteriaFrom, setCriteriaFrom] = useState("");
  const [criteriaTo, setCriteriaTo] = useState("");
  const [criteriaSubject, setCriteriaSubject] = useState("");
  const [criteriaBody, setCriteriaBody] = useState("");
  const [criteriaHasAttachment, setCriteriaHasAttachment] = useState(false);
  const [actionLabel, setActionLabel] = useState("");
  const [actionArchive, setActionArchive] = useState(false);
  const [actionStar, setActionStar] = useState(false);
  const [actionMarkRead, setActionMarkRead] = useState(false);
  const [actionTrash, setActionTrash] = useState(false);

  const loadFilters = useCallback(async () => {
    if (!activeAccountId) return;
    const f = await getFiltersForAccount(activeAccountId);
    setFilters(f);
  }, [activeAccountId]);

  useEffect(() => {
    if (!activeAccountId) return;
    loadFilters();
    getLabelsForAccount(activeAccountId).then((l) =>
      setDbLabels(l.filter((lb) => lb.type === "user")),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadFilters is stable, only re-run on activeAccountId change
  }, [activeAccountId, storeLabels]);

  const labels = useMemo(() => {
    const accountStoreLabels = storeLabels.filter(
      (lb) => lb.accountId === activeAccountId && lb.type === "user",
    );
    if (accountStoreLabels.length > 0) {
      return accountStoreLabels.map((lb) => ({ id: lb.id, name: lb.name }));
    }
    return dbLabels.map((lb) => ({ id: lb.id, name: lb.name }));
  }, [storeLabels, dbLabels, activeAccountId]);

  const resetForm = useCallback(() => {
    setName("");
    setCriteriaFrom("");
    setCriteriaTo("");
    setCriteriaSubject("");
    setCriteriaBody("");
    setCriteriaHasAttachment(false);
    setActionLabel("");
    setActionArchive(false);
    setActionStar(false);
    setActionMarkRead(false);
    setActionTrash(false);
    setEditingId(null);
    setShowForm(false);
  }, []);

  const buildCriteria = (): FilterCriteria => {
    const c: FilterCriteria = {};
    if (criteriaFrom.trim()) c.from = criteriaFrom.trim();
    if (criteriaTo.trim()) c.to = criteriaTo.trim();
    if (criteriaSubject.trim()) c.subject = criteriaSubject.trim();
    if (criteriaBody.trim()) c.body = criteriaBody.trim();
    if (criteriaHasAttachment) c.hasAttachment = true;
    return c;
  };

  const buildActions = (): FilterActions => {
    const a: FilterActions = {};
    if (actionLabel) a.applyLabel = actionLabel;
    if (actionArchive) a.archive = true;
    if (actionStar) a.star = true;
    if (actionMarkRead) a.markRead = true;
    if (actionTrash) a.trash = true;
    return a;
  };

  const handleSave = useCallback(async () => {
    if (!activeAccountId || !name.trim()) return;
    setError(null);
    const criteria = buildCriteria();
    const actions = buildActions();

    try {
      if (editingId) {
        await updateFilter(editingId, { name: name.trim(), criteria, actions });
      } else {
        await insertFilter({
          accountId: activeAccountId,
          name: name.trim(),
          criteria,
          actions,
        });
      }

      resetForm();
      await loadFilters();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save filter");
    }
  }, [activeAccountId, name, editingId, resetForm, loadFilters, criteriaFrom, criteriaTo, criteriaSubject, criteriaBody, criteriaHasAttachment, actionLabel, actionArchive, actionStar, actionMarkRead, actionTrash]);

  const handleEdit = useCallback((filter: DbFilterRule) => {
    setError(null);
    setEditingId(filter.id);
    setName(filter.name);

    let criteria: FilterCriteria = {};
    let actions: FilterActions = {};
    try { criteria = JSON.parse(filter.criteria_json); } catch { /* empty */ }
    try { actions = JSON.parse(filter.actions_json); } catch { /* empty */ }

    setCriteriaFrom(criteria.from ?? "");
    setCriteriaTo(criteria.to ?? "");
    setCriteriaSubject(criteria.subject ?? "");
    setCriteriaBody(criteria.body ?? "");
    setCriteriaHasAttachment(criteria.hasAttachment ?? false);
    setActionLabel(actions.applyLabel ?? "");
    setActionArchive(actions.archive ?? false);
    setActionStar(actions.star ?? false);
    setActionMarkRead(actions.markRead ?? false);
    setActionTrash(actions.trash ?? false);
    setShowForm(true);
  }, []);

  const handleDelete = useCallback(async (id: string) => {
    setError(null);
    try {
      await deleteFilter(id);
      if (editingId === id) resetForm();
      await loadFilters();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete filter");
    }
  }, [editingId, resetForm, loadFilters]);

  const handleToggleEnabled = useCallback(async (filter: DbFilterRule) => {
    setError(null);
    try {
      await updateFilter(filter.id, { isEnabled: filter.is_enabled !== 1 });
      await loadFilters();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update filter");
    }
  }, [loadFilters]);

  const handleRunFiltersNow = useCallback(async (filterId?: string) => {
    if (!activeAccountId || runningFilterId) return;
    setError(null);
    setRunStatus(null);
    setRunningFilterId(filterId ?? "__all__");
    try {
      const { matchedThreads } = await applyFiltersToExistingMessages(activeAccountId, filterId);
      setRunStatus(
        matchedThreads > 0
          ? t("settings.rules.filterAppliedCount", { count: matchedThreads })
          : t("settings.rules.filterAppliedNone"),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply filter");
    } finally {
      setRunningFilterId(null);
    }
  }, [activeAccountId, runningFilterId, t]);

  const filterDescriptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const filter of filters) {
      try {
        const c = JSON.parse(filter.criteria_json) as FilterCriteria;
        const parts: string[] = [];
        if (c.from) parts.push(`from: ${c.from}`);
        if (c.to) parts.push(`to: ${c.to}`);
        if (c.subject) parts.push(`subject: ${c.subject}`);
        if (c.body) parts.push(`body: ${c.body}`);
        if (c.hasAttachment) parts.push("has attachment");
        map.set(filter.id, parts.join(", ") || t("settings.rules.noCriteria"));
      } catch {
        map.set(filter.id, t("settings.rules.invalidCriteria"));
      }
    }
    return map;
  }, [filters, t]);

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
      {runStatus && (
        <div className="flex items-center gap-2 px-3 py-2 bg-accent/10 text-accent text-xs rounded-md">
          <span className="flex-1">{runStatus}</span>
          <button onClick={() => setRunStatus(null)} className="shrink-0">
            <X size={12} />
          </button>
        </div>
      )}
      {filters.map((filter) => (
        <div
          key={filter.id}
          className="flex items-center justify-between py-2 px-3 bg-bg-secondary rounded-md"
        >
          <div className="flex-1 min-w-0">
            <div className="text-sm font-medium text-text-primary flex items-center gap-2">
              {filter.name}
              {filter.is_enabled !== 1 && (
                <span className="text-[0.625rem] bg-bg-tertiary text-text-tertiary px-1.5 py-0.5 rounded">
                  {t("settings.rules.disabledBadge")}
                </span>
              )}
            </div>
            <div className="text-xs text-text-tertiary truncate">
              {filterDescriptions.get(filter.id) ?? t("settings.rules.noCriteria")}
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => handleToggleEnabled(filter)}
              className={`w-8 h-4 rounded-full transition-colors relative ${
                filter.is_enabled === 1 ? "bg-accent" : "bg-bg-tertiary"
              }`}
              title={filter.is_enabled === 1 ? t("settings.rules.disable") : t("settings.rules.enable")}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-3 h-3 bg-white rounded-full transition-transform shadow ${
                  filter.is_enabled === 1 ? "translate-x-4" : ""
                }`}
              />
            </button>
            <button
              onClick={() => handleRunFiltersNow(filter.id)}
              disabled={Boolean(runningFilterId)}
              className="p-1 text-text-tertiary hover:text-accent disabled:opacity-40"
              title={t("settings.rules.runFilterNow")}
            >
              {runningFilterId === filter.id ? (
                <Loader2 size={13} className="animate-spin text-accent" />
              ) : (
                <Play size={13} />
              )}
            </button>
            <button
              onClick={() => handleEdit(filter)}
              className="p-1 text-text-tertiary hover:text-text-primary"
              title={t("settings.rules.edit")}
            >
              <Pencil size={13} />
            </button>
            <button
              onClick={() => handleDelete(filter.id)}
              className="p-1 text-text-tertiary hover:text-danger"
              title={t("settings.rules.delete")}
            >
              <Trash2 size={13} />
            </button>
          </div>
        </div>
      ))}

      {showForm ? (
        <div className="border border-border-primary rounded-md p-3 space-y-3">
          <TextField
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("settings.rules.filterName")}
          />

          <div>
            <div className="text-xs font-medium text-text-secondary mb-1.5">{t("settings.rules.matchCriteria")}</div>
            <div className="space-y-1.5">
              <TextField
                type="text"
                value={criteriaFrom}
                onChange={(e) => setCriteriaFrom(e.target.value)}
                placeholder={t("settings.rules.fromContains")}
              />
              <TextField
                type="text"
                value={criteriaTo}
                onChange={(e) => setCriteriaTo(e.target.value)}
                placeholder={t("settings.rules.toContains")}
              />
              <TextField
                type="text"
                value={criteriaSubject}
                onChange={(e) => setCriteriaSubject(e.target.value)}
                placeholder={t("settings.rules.subjectContains")}
              />
              <TextField
                type="text"
                value={criteriaBody}
                onChange={(e) => setCriteriaBody(e.target.value)}
                placeholder={t("settings.rules.bodyContains")}
              />
              <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                <input
                  type="checkbox"
                  checked={criteriaHasAttachment}
                  onChange={(e) => setCriteriaHasAttachment(e.target.checked)}
                  className="rounded"
                />
                {t("settings.rules.hasAttachment")}
              </label>
            </div>
          </div>

          <div>
            <div className="text-xs font-medium text-text-secondary mb-1.5">{t("settings.rules.actions")}</div>
            <div className="space-y-1.5">
              {labels.length > 0 && (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-text-secondary w-20">{t("settings.rules.applyLabel")}</span>
                  <select
                    value={actionLabel}
                    onChange={(e) => setActionLabel(e.target.value)}
                    className="flex-1 bg-bg-tertiary text-text-primary text-xs px-2 py-1 rounded border border-border-primary"
                  >
                    <option value="">{t("settings.rules.none")}</option>
                    {labels.map((l) => (
                      <option key={l.id} value={l.id}>{l.name}</option>
                    ))}
                  </select>
                </div>
              )}
              <div className="flex flex-wrap gap-3">
                <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                  <input type="checkbox" checked={actionArchive} onChange={(e) => setActionArchive(e.target.checked)} className="rounded" />
                  {t("settings.rules.archive")}
                </label>
                <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                  <input type="checkbox" checked={actionStar} onChange={(e) => setActionStar(e.target.checked)} className="rounded" />
                  {t("settings.rules.star")}
                </label>
                <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                  <input type="checkbox" checked={actionMarkRead} onChange={(e) => setActionMarkRead(e.target.checked)} className="rounded" />
                  {t("settings.rules.markAsRead")}
                </label>
                <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                  <input type="checkbox" checked={actionTrash} onChange={(e) => setActionTrash(e.target.checked)} className="rounded" />
                  {t("settings.rules.trash")}
                </label>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleSave}
              disabled={!name.trim()}
              className="px-3 py-1.5 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50"
            >
              {editingId ? t("settings.rules.update") : t("settings.rules.save")}
            </button>
            <button
              onClick={resetForm}
              className="px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary rounded-md transition-colors"
            >
              {t("settings.rules.cancel")}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-4">
          <button
            onClick={() => setShowForm(true)}
            className="text-xs text-accent hover:text-accent-hover"
          >
            {t("settings.rules.addFilter")}
          </button>
          {filters.some((f) => f.is_enabled === 1) && (
            <button
              onClick={() => handleRunFiltersNow()}
              disabled={Boolean(runningFilterId)}
              className="inline-flex items-center gap-1 text-xs text-text-secondary hover:text-accent disabled:opacity-40"
            >
              {runningFilterId === "__all__" ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Play size={12} />
              )}
              <span>
                {runningFilterId === "__all__"
                  ? t("settings.rules.runningFilters")
                  : t("settings.rules.runAllFilters")}
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
