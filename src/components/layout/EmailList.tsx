import { useEffect, useCallback, useMemo, useRef, useState } from "react";
import { useClickOutside } from "@/hooks/useClickOutside";
import { CSSTransition } from "react-transition-group";
import { ThreadCard } from "../email/ThreadCard";
import { CategoryTabs } from "../email/CategoryTabs";
import { SearchBar } from "../search/SearchBar";
import { EmailListSkeleton } from "../ui/Skeleton";
import { useThreadStore, type Thread } from "@/stores/threadStore";
import {
  confirmGroupedThreadDelete,
  confirmPermanentThreadDelete,
  hasGroupedThreads,
  resolveThreadsWithLiveCounts,
} from "@/stores/confirmDialogStore";
import { useAccountStore } from "@/stores/accountStore";
import { useUIStore } from "@/stores/uiStore";
import { useActiveLabel, useSelectedThreadId, useActiveCategory } from "@/hooks/useRouteNavigation";
import { navigateToThread, navigateToLabel } from "@/router/navigate";
import {
  getThreadsForAccount,
  getThreadsForCategory,
  getThreadsByIds,
  getAvailableThreadYears,
  getThreadLabelIds,
  deleteThread as deleteThreadFromDb,
} from "@/services/db/threads";
import { getCategoriesForThreads, getCategoryUnreadCounts } from "@/services/db/threadCategories";
import { getActiveFollowUpThreadIds } from "@/services/db/followUpReminders";
import { getThreadNotesForThreads } from "@/services/db/threadNotes";
import { THREAD_NOTE_CHANGED_EVENT } from "@/components/email/ThreadNoteBanner";
import { getBundleRules, getHeldThreadIds, getBundleSummaries, type DbBundleRule } from "@/services/db/bundleRules";
import { getGmailClient } from "@/services/gmail/tokenManager";
import { deleteDraftsForThread, deleteDraftsForImapThread } from "@/services/gmail/draftDeletion";
import {
  archiveThread,
  trashThread,
  untrashThread,
  permanentDeleteThread,
  spamThread,
  mergeThreads,
} from "@/services/emailActions";
import { useLabelStore } from "@/stores/labelStore";
import { useSmartFolderStore } from "@/stores/smartFolderStore";
import { useContextMenuStore } from "@/stores/contextMenuStore";
import { useComposerStore } from "@/stores/composerStore";
import { getMessagesForThread } from "@/services/db/messages";
import {
  searchMessages,
  SEARCH_RESULT_LIMIT,
  SIDEBAR_LABEL_MAP,
  resolveSidebarLabelId,
} from "@/services/db/search";
import { getSmartFolderSearchQuery, mapSmartFolderRows, type SmartFolderRow } from "@/services/search/smartFolderQuery";
import { getDb } from "@/services/db/connection";
import { Archive, Trash2, RotateCcw, RefreshCw, X, Ban, Filter, ChevronRight, Package, FolderSearch, Columns2, Merge, CopyMinus, Loader2 } from "lucide-react";
import { Modal } from "../ui/Modal";
import {
  scanDuplicateEmails,
  removeDuplicateEmails,
  type DuplicateEmailScanResult,
} from "@/services/db/deduplicateEmails";
import { openCompareWindow } from "@/utils/compareWindow";
import {
  triggerSync,
  syncAccountPeriod,
  resolveSyncPeriodRange,
} from "@/services/gmail/syncManager";
import { AccountSyncStatusModal } from "../sync/AccountSyncStatusModal";
import { useTranslation, type TranslationKey } from "@/i18n";
import { EmptyState } from "../ui/EmptyState";
import {
  InboxClearIllustration,
  NoSearchResultsIllustration,
  NoAccountIllustration,
  GenericEmptyIllustration,
} from "../ui/illustrations";

const PAGE_SIZE = 50;

// Map sidebar labels to Gmail label IDs
const LABEL_MAP = SIDEBAR_LABEL_MAP;

function formatRecipientPreview(toAddresses: string | null | undefined): string {
  if (!toAddresses) return "";
  const first = toAddresses.split(",")[0]?.trim() ?? "";
  if (!first) return "";
  const angleMatch = /^"?([^"<]+?)"?\s*<([^>]+)>$/.exec(first);
  const label = angleMatch
    ? angleMatch[1]!.trim() || angleMatch[2]!.trim()
    : first.replace(/^<|>$/g, "").trim();
  return toAddresses.includes(",") ? `${label}, ...` : label;
}

export function EmailList({
  width,
  heightPct,
  listRef,
}: {
  width?: number;
  heightPct?: number;
  listRef?: React.Ref<HTMLDivElement>;
}) {
  const { t } = useTranslation();
  const threads = useThreadStore((s) => s.threads);
  const selectedThreadId = useSelectedThreadId();
  const selectedThreadIds = useThreadStore((s) => s.selectedThreadIds);
  const mergeSession = useThreadStore((s) => s.mergeSession);
  const addMergeSources = useThreadStore((s) => s.addMergeSources);
  const removeMergeSource = useThreadStore((s) => s.removeMergeSource);
  const clearMergeSession = useThreadStore((s) => s.clearMergeSession);
  const isLoading = useThreadStore((s) => s.isLoading);
  const setThreads = useThreadStore((s) => s.setThreads);
  const setLoading = useThreadStore((s) => s.setLoading);
  const removeThreads = useThreadStore((s) => s.removeThreads);
  const clearMultiSelect = useThreadStore((s) => s.clearMultiSelect);
  const selectAll = useThreadStore((s) => s.selectAll);
  const accounts = useAccountStore((s) => s.accounts);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? null;
  const activeLabel = useActiveLabel();
  const readFilter = useUIStore((s) => s.readFilter);
  const setReadFilter = useUIStore((s) => s.setReadFilter);
  const yearFilter = useUIStore((s) => s.yearFilter);
  const setYearFilter = useUIStore((s) => s.setYearFilter);
  const monthFilter = useUIStore((s) => s.monthFilter);
  const setMonthFilter = useUIStore((s) => s.setMonthFilter);
  const [availableYears, setAvailableYears] = useState<number[]>([]);
  const readingPanePosition = useUIStore((s) => s.readingPanePosition);
  const userLabels = useLabelStore((s) => s.labels);
  const smartFolders = useSmartFolderStore((s) => s.folders);

  // Detect smart folder mode
  const isSmartFolder = activeLabel.startsWith("smart-folder:");
  const smartFolderId = isSmartFolder ? activeLabel.replace("smart-folder:", "") : null;
  const activeSmartFolder = smartFolderId ? smartFolders.find((f) => f.id === smartFolderId) ?? null : null;

  const inboxViewMode = useUIStore((s) => s.inboxViewMode);
  const routerCategory = useActiveCategory();

  // In split mode, use the router's category; in unified mode, always use "All"
  const activeCategory = inboxViewMode === "split" ? routerCategory : "All";
  const setActiveCategory = inboxViewMode === "split"
    ? (cat: string) => navigateToLabel("inbox", { category: cat })
    : () => { };

  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [isManualSyncing, setIsManualSyncing] = useState(false);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [syncAuditRefreshKey, setSyncAuditRefreshKey] = useState(0);
  const [dedupeScanning, setDedupeScanning] = useState(false);
  const [dedupeRemoving, setDedupeRemoving] = useState(false);
  const [dedupeScanResult, setDedupeScanResult] = useState<DuplicateEmailScanResult | null>(null);
  const [dedupeNotice, setDedupeNotice] = useState<{ type: "info" | "error"; text: string } | null>(null);
  const [mergeSubmitting, setMergeSubmitting] = useState(false);

  const activeMergeSession =
    mergeSession && activeAccountId && mergeSession.accountId === activeAccountId
      ? mergeSession
      : null;

  useEffect(() => {
    if (mergeSession && activeAccountId && mergeSession.accountId !== activeAccountId) {
      clearMergeSession();
    }
  }, [mergeSession, activeAccountId, clearMergeSession]);

  const handleCommitMergeSession = useCallback(async () => {
    if (!activeAccountId || !activeMergeSession || activeMergeSession.sources.length === 0 || mergeSubmitting) {
      return;
    }
    setMergeSubmitting(true);
    try {
      const ids = [
        activeMergeSession.target.id,
        ...activeMergeSession.sources.map((s) => s.id),
      ];
      const res = await mergeThreads(activeAccountId, ids, activeMergeSession.target.id);
      if (res.success && res.mergedThreadId) {
        clearMergeSession();
        useThreadStore.getState().selectThread(res.mergedThreadId);
        navigateToThread(res.mergedThreadId);
      } else {
        setDedupeNotice({
          type: "error",
          text: t("emailList.mergeError", { error: res.error ?? "Unknown error" }),
        });
      }
    } finally {
      setMergeSubmitting(false);
    }
  }, [activeAccountId, activeMergeSession, mergeSubmitting, clearMergeSession, t]);
  const activeAccountSync = useAccountStore((s) =>
    activeAccountId ? s.syncStatusByAccount[activeAccountId] : undefined,
  );
  const isAccountSyncing = activeAccountSync?.status === "syncing" || isManualSyncing;
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [categoryMap, setCategoryMap] = useState<Map<string, string>>(() => new Map());
  const [categoryUnreadCounts, setCategoryUnreadCounts] = useState<Map<string, number>>(() => new Map());
  const [followUpThreadIds, setFollowUpThreadIds] = useState<Set<string>>(() => new Set());
  const [noteMap, setNoteMap] = useState<Map<string, string>>(() => new Map());
  const [bundleRules, setBundleRules] = useState<DbBundleRule[]>([]);
  const [heldThreadIds, setHeldThreadIds] = useState<Set<string>>(() => new Set());
  const [expandedBundles, setExpandedBundles] = useState<Set<string>>(() => new Set());
  const [bundleSummaries, setBundleSummaries] = useState<Map<string, { count: number; latestSubject: string | null; latestSender: string | null }>>(() => new Map());
  const [filterOpen, setFilterOpen] = useState(false);
  const filterRef = useRef<HTMLDivElement | null>(null);
  const closeFilter = useCallback(() => setFilterOpen(false), []);
  useClickOutside(filterRef, closeFilter);

  useEffect(() => {
    if (!filterOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFilterOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filterOpen]);

  const activeFilterCount =
    (readFilter !== "all" ? 1 : 0) +
    (yearFilter !== null ? 1 : 0) +
    (monthFilter !== null ? 1 : 0);

  const openMenu = useContextMenuStore((s) => s.openMenu);
  const multiSelectCount = selectedThreadIds.size;

  const openComposer = useComposerStore((s) => s.openComposer);
  const multiSelectBarRef = useRef<HTMLDivElement>(null);

  const handleThreadContextMenu = useCallback((e: React.MouseEvent, threadId: string) => {
    e.preventDefault();
    openMenu("thread", { x: e.clientX, y: e.clientY }, { threadId });
  }, [openMenu]);

  const handleDraftClick = useCallback(async (thread: Thread) => {
    if (!activeAccountId) return;
    try {
      const messages = await getMessagesForThread(activeAccountId, thread.id);
      // Get the last message (the draft)
      const draftMsg = messages[messages.length - 1];
      if (!draftMsg) return;

      // Look up draft ID so auto-save and delete draft act on the existing draft
      let draftId: string | null = null;
      const account = useAccountStore.getState().accounts.find((a) => a.id === activeAccountId);
      if (account?.provider === "imap") {
        draftId = draftMsg.id;
      } else {
        try {
          const client = await getGmailClient(activeAccountId);
          const drafts = await client.listDrafts();
          const match = drafts.find((d) => d.message.id === draftMsg.id);
          if (match) draftId = match.id;
        } catch {
          // If we can't get draft ID, composer will create a new draft on save
        }
      }

      const to = draftMsg.to_addresses
        ? draftMsg.to_addresses.split(",").map((a) => a.trim()).filter(Boolean)
        : [];
      const cc = draftMsg.cc_addresses
        ? draftMsg.cc_addresses.split(",").map((a) => a.trim()).filter(Boolean)
        : [];
      const bcc = draftMsg.bcc_addresses
        ? draftMsg.bcc_addresses.split(",").map((a) => a.trim()).filter(Boolean)
        : [];

      openComposer({
        mode: "new",
        to,
        cc,
        bcc,
        subject: draftMsg.subject ?? "",
        bodyHtml: draftMsg.body_html ?? draftMsg.body_text ?? "",
        threadId: thread.id,
        draftId,
      });
    } catch (err) {
      console.error("Failed to open draft:", err);
    }
  }, [activeAccountId, openComposer]);

  const handleThreadClick = useCallback((thread: Thread) => {
    if (activeLabel === "drafts") {
      handleDraftClick(thread);
    } else {
      const store = useThreadStore.getState();
      const targetMsgId =
        store.searchMessageIds?.get(thread.id) ?? thread.pickedMessageId ?? null;
      store.setTargetMessage(thread.id, targetMsgId);
      navigateToThread(thread.id);
    }
  }, [activeLabel, handleDraftClick]);

  const handleManualSync = useCallback(async () => {
    if (!activeAccountId) return;
    setSyncModalOpen(true);
    if (isManualSyncing) return;
    setIsManualSyncing(true);
    try {
      const range = resolveSyncPeriodRange(yearFilter, monthFilter);
      if (range) {
        await syncAccountPeriod(activeAccountId, range);
      } else {
        await triggerSync([activeAccountId]);
      }
    } catch (err) {
      console.error("Manual sync failed:", err);
    } finally {
      setIsManualSyncing(false);
      setSyncAuditRefreshKey((k) => k + 1);
    }
  }, [activeAccountId, isManualSyncing, yearFilter, monthFilter]);

  const handleScanDuplicates = useCallback(async () => {
    if (!activeAccountId || dedupeScanning || dedupeRemoving) return;
    setDedupeScanning(true);
    setDedupeNotice(null);
    try {
      const scan = await scanDuplicateEmails(activeAccountId);
      if (scan.duplicateCount === 0) {
        setDedupeNotice({ type: "info", text: t("emailList.dedupeNone") });
      } else {
        setDedupeScanResult(scan);
      }
    } catch (err) {
      setDedupeNotice({
        type: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDedupeScanning(false);
    }
  }, [activeAccountId, dedupeScanning, dedupeRemoving, t]);

  const handleConfirmRemoveDuplicates = useCallback(async () => {
    if (!activeAccountId || dedupeRemoving) return;
    setDedupeRemoving(true);
    try {
      const res = await removeDuplicateEmails(activeAccountId);
      setDedupeScanResult(null);
      setDedupeNotice({
        type: "info",
        text: t("emailList.dedupeSuccess", { count: res.removedMessages }),
      });
    } catch (err) {
      setDedupeScanResult(null);
      setDedupeNotice({
        type: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDedupeRemoving(false);
    }
  }, [activeAccountId, dedupeRemoving, t]);

  const handleBulkDelete = async () => {
    if (!activeAccountId || multiSelectCount === 0) return;
    const isTrashView = activeLabel === "trash";
    const isDraftsView = activeLabel === "drafts";
    const ids = [...selectedThreadIds];
    const targetThreads = ids
      .map((id) => threads.find((t) => t.id === id))
      .filter((t): t is Thread => Boolean(t));
    const resolvedThreads = await resolveThreadsWithLiveCounts(
      activeAccountId,
      ids,
      targetThreads,
    );
    if (isTrashView || isDraftsView) {
      if (
        !(await confirmPermanentThreadDelete(resolvedThreads, ids.length, {
          draftsOnly: isDraftsView,
        }))
      ) {
        return;
      }
    } else if (
      hasGroupedThreads(resolvedThreads) &&
      !(await confirmGroupedThreadDelete(resolvedThreads, false))
    ) {
      return;
    }
    removeThreads(ids);
    try {
      for (const id of ids) {
        if (isTrashView) {
          await permanentDeleteThread(activeAccountId, id, []);
          await deleteThreadFromDb(activeAccountId, id);
        } else if (isDraftsView) {
          const account = useAccountStore.getState().accounts.find((a) => a.id === activeAccountId);
          if (account?.provider === "imap") {
            await deleteDraftsForImapThread(activeAccountId, id);
          } else {
            const client = await getGmailClient(activeAccountId);
            await deleteDraftsForThread(client, activeAccountId, id);
          }
        } else {
          await trashThread(activeAccountId, id, []);
        }
      }
    } catch (err) {
      console.error("Bulk delete failed:", err);
    }
  };

  const handleBulkPermanentDelete = async () => {
    if (!activeAccountId || multiSelectCount === 0) return;
    const isDraftsView = activeLabel === "drafts";
    const ids = [...selectedThreadIds];
    const targetThreads = ids
      .map((id) => threads.find((t) => t.id === id))
      .filter((t): t is Thread => Boolean(t));
    const resolvedThreads = await resolveThreadsWithLiveCounts(
      activeAccountId,
      ids,
      targetThreads,
    );
    if (
      !(await confirmPermanentThreadDelete(resolvedThreads, ids.length, {
        draftsOnly: isDraftsView,
      }))
    ) {
      return;
    }
    removeThreads(ids);
    try {
      for (const id of ids) {
        if (isDraftsView) {
          const account = useAccountStore.getState().accounts.find((a) => a.id === activeAccountId);
          if (account?.provider === "imap") {
            await deleteDraftsForImapThread(activeAccountId, id);
          } else {
            const client = await getGmailClient(activeAccountId);
            await deleteDraftsForThread(client, activeAccountId, id);
          }
        } else {
          await permanentDeleteThread(activeAccountId, id, []);
          await deleteThreadFromDb(activeAccountId, id);
        }
      }
    } catch (err) {
      console.error("Bulk permanent delete failed:", err);
    }
  };

  const handleBulkRestore = async () => {
    if (!activeAccountId || multiSelectCount === 0) return;
    const ids = [...selectedThreadIds];
    removeThreads(ids);
    try {
      for (const id of ids) {
        await untrashThread(activeAccountId, id, []);
      }
    } catch (err) {
      console.error("Bulk restore failed:", err);
    }
  };

  const handleBulkArchive = async () => {
    if (!activeAccountId || multiSelectCount === 0) return;
    const ids = [...selectedThreadIds];
    removeThreads(ids);
    try {
      for (const id of ids) {
        await archiveThread(activeAccountId, id, []);
      }
    } catch (err) {
      console.error("Bulk archive failed:", err);
    }
  };

  const handleBulkSpam = async () => {
    if (!activeAccountId || multiSelectCount === 0) return;
    const ids = [...selectedThreadIds];
    const isSpamView = activeLabel === "spam";
    removeThreads(ids);
    try {
      for (const id of ids) {
        await spamThread(activeAccountId, id, [], !isSpamView);
      }
    } catch (err) {
      console.error("Bulk spam failed:", err);
    }
  };

  const searchThreadIds = useThreadStore((s) => s.searchThreadIds);
  const searchQuery = useThreadStore((s) => s.searchQuery);

  const filteredThreads = useMemo(() => {
    let filtered = threads;
    // Apply search filter
    if (searchThreadIds !== null) {
      filtered = filtered.filter((t) => searchThreadIds.has(t.id));
    }
    // Apply read filter
    if (readFilter === "unread") filtered = filtered.filter((t) => !t.isRead);
    else if (readFilter === "read") filtered = filtered.filter((t) => t.isRead);
    // Category and year/month filtering are handled server-side across folders, labels, smart folders, and search
    return filtered;
  }, [threads, readFilter, searchThreadIds]);

  // Pre-compute bundled category Set for O(1) lookups in filter
  const bundledCategorySet = useMemo(
    () => new Set(bundleRules.map((r) => r.category)),
    [bundleRules],
  );

  // Memoize visible threads (excludes bundled/held threads in "All" inbox view when not searching)
  const visibleThreads = useMemo(() => {
    if (searchThreadIds !== null || activeLabel !== "inbox" || activeCategory !== "All") {
      return filteredThreads;
    }
    return filteredThreads.filter((t) => {
      const cat = categoryMap.get(t.id);
      if (cat && bundledCategorySet.has(cat)) return false;
      if (heldThreadIds.has(t.id)) return false;
      return true;
    });
  }, [filteredThreads, searchThreadIds, activeLabel, activeCategory, categoryMap, bundledCategorySet, heldThreadIds]);

  const mapDbThreads = useCallback(async (dbThreads: Awaited<ReturnType<typeof getThreadsForAccount>>): Promise<Thread[]> => {
    return Promise.all(
      dbThreads.map(async (t) => {
        const labelIds =
          t.label_ids_raw !== undefined
            ? t.label_ids_raw
              ? Array.from(new Set(t.label_ids_raw.split("\x1f").filter(Boolean)))
              : []
            : await getThreadLabelIds(t.account_id, t.id);
        let fromName = t.from_name;
        const fromAddress = t.from_address;

        if (activeLabel === "sent") {
          const recipient = formatRecipientPreview(t.to_addresses);
          fromName = recipient ? `Đến: ${recipient}` : (t.from_name ?? t.from_address);
        } else if (activeLabel === "drafts") {
          const recipient = formatRecipientPreview(t.to_addresses);
          fromName = recipient ? `Bản nháp → ${recipient}` : "Bản nháp";
        } else if (
          t.from_address &&
          t.account_email &&
          t.from_address.toLowerCase() === t.account_email.toLowerCase() &&
          t.to_addresses
        ) {
          const recipient = formatRecipientPreview(t.to_addresses);
          if (recipient) {
            fromName = `Tôi → ${recipient}`;
          }
        }

        return {
          id: t.id,
          accountId: t.account_id,
          subject: t.subject,
          snippet: t.folder_snippet ?? t.snippet,
          lastMessageAt: t.last_message_at ?? 0,
          messageCount: t.message_count,
          isRead: t.is_read === 1,
          isStarred: t.is_starred === 1,
          isPinned: t.is_pinned === 1,
          isMuted: t.is_muted === 1,
          hasAttachments: t.has_attachments === 1,
          labelIds,
          fromName,
          fromAddress,
          pickedMessageId: t.picked_message_id ?? null,
        };
      }),
    );
  }, [activeLabel]);

  const clearSearch = useThreadStore((s) => s.clearSearch);

  // Clear search only when switching account, folder/label, or inbox category —
  // never when background sync completes or year/month filter changes.
  useEffect(() => {
    clearSearch();
  }, [activeAccountId, activeLabel, activeCategory, clearSearch]);

  const smartFolderOffsetRef = useRef(0);
  const loadedSearchSetRef = useRef<Set<string> | null>(null);
  const prevSearchThreadIdsRef = useRef<Set<string> | null>(null);
  const prevContextKeyRef = useRef<string>("");
  const viewCacheRef = useRef<Map<string, { threads: Thread[]; hasMore: boolean }>>(new Map());
  const loadReqIdRef = useRef(0);
  const lastLoadContextRef = useRef<string>("");
  const availableYearsCacheRef = useRef<Map<string, number[]>>(new Map());

  const loadThreads = useCallback(async (opts?: { silent?: boolean }) => {
    const reqId = ++loadReqIdRef.current;

    if (!activeAccountId) {
      lastLoadContextRef.current = "";
      setThreads([]);
      setLoading(false);
      return;
    }

    const silent = opts?.silent ?? false;
    const viewKey = `${activeAccountId}|${activeLabel}|${activeCategory}|${yearFilter ?? ""}|${monthFilter ?? ""}|${readFilter}`;
    const contextSwitched = lastLoadContextRef.current !== viewKey;
    lastLoadContextRef.current = viewKey;

    const activeSearch = useThreadStore.getState().searchQuery;
    const isSearchActive = activeSearch.trim().length >= 2;
    const cached = !silent && !isSearchActive ? viewCacheRef.current.get(viewKey) : undefined;

    if (cached) {
      setThreads(cached.threads);
      setHasMore(cached.hasMore);
      setLoading(false);
    } else if (!silent) {
      if (contextSwitched && !isSearchActive) {
        setThreads([]);
      }
      setLoading(true);
      setHasMore(true);
    }

    try {
      const dateFilter =
        yearFilter !== null || monthFilter !== null
          ? { year: yearFilter, month: monthFilter }
          : undefined;

      // If user is currently viewing search results (e.g. filter change or sync completion),
      // fetch matching hits and load all matching threads directly from SQLite.
      if (isSearchActive) {
        const scopeLabelId = resolveSidebarLabelId(activeLabel);
        const hits = await searchMessages(
          activeSearch,
          activeAccountId,
          SEARCH_RESULT_LIMIT,
          dateFilter,
          readFilter,
          scopeLabelId,
        );
        if (loadReqIdRef.current !== reqId || useThreadStore.getState().searchQuery !== activeSearch) return;
        const hitThreadIds = new Set<string>();
        const hitMessageIds = new Map<string, string>();
        for (const hit of hits) {
          hitThreadIds.add(hit.thread_id);
          if (!hitMessageIds.has(hit.thread_id)) {
            hitMessageIds.set(hit.thread_id, hit.message_id);
          }
        }
        const dbThreads = await getThreadsByIds(
          activeAccountId,
          [...hitThreadIds],
          { labelId: scopeLabelId || undefined, readFilter },
        );
        if (loadReqIdRef.current !== reqId || useThreadStore.getState().searchQuery !== activeSearch) return;
        const mapped = await mapDbThreads(dbThreads);
        if (loadReqIdRef.current !== reqId || useThreadStore.getState().searchQuery !== activeSearch) return;
        loadedSearchSetRef.current = hitThreadIds;
        setThreads(mapped);
        setHasMore(false);
        useThreadStore.getState().setSearch(
          activeSearch,
          hitThreadIds,
          hitMessageIds,
        );
        return;
      }

      // Smart folder query path
      if (isSmartFolder && activeSmartFolder) {
        const { sql, params } = getSmartFolderSearchQuery(
          activeSmartFolder.query,
          activeAccountId,
          PAGE_SIZE,
          dateFilter,
          0,
          readFilter,
        );
        const db = await getDb();
        const rows = await db.select<SmartFolderRow[]>(sql, params);
        if (loadReqIdRef.current !== reqId) return;
        smartFolderOffsetRef.current = rows.length;
        const mapped = await mapSmartFolderRows(rows);
        if (loadReqIdRef.current !== reqId) return;
        const nextHasMore = rows.length === PAGE_SIZE;
        viewCacheRef.current.set(viewKey, { threads: mapped, hasMore: nextHasMore });
        setThreads(mapped);
        setHasMore(nextHasMore);
      } else {
        let dbThreads;
        // Server-side category filtering for inbox
        if (activeLabel === "inbox" && activeCategory !== "All") {
          dbThreads = await getThreadsForCategory(
            activeAccountId,
            activeCategory,
            PAGE_SIZE,
            0,
            dateFilter,
            readFilter,
          );
        } else {
          const gmailLabelId = LABEL_MAP[activeLabel] ?? activeLabel;
          dbThreads = await getThreadsForAccount(
            activeAccountId,
            gmailLabelId || undefined,
            PAGE_SIZE,
            0,
            dateFilter,
            readFilter,
          );
        }
        if (loadReqIdRef.current !== reqId) return;

        const mapped = await mapDbThreads(dbThreads);
        if (loadReqIdRef.current !== reqId) return;
        const nextHasMore = dbThreads.length === PAGE_SIZE;
        viewCacheRef.current.set(viewKey, { threads: mapped, hasMore: nextHasMore });
        setThreads(mapped);
        setHasMore(nextHasMore);
      }
    } catch (err) {
      console.error("Failed to load threads:", err);
    } finally {
      if (!silent && !cached && loadReqIdRef.current === reqId) {
        setLoading(false);
      }
    }
  }, [activeAccountId, activeLabel, activeCategory, yearFilter, monthFilter, readFilter, isSmartFolder, activeSmartFolder, setThreads, setLoading, mapDbThreads]);

  const loadMore = useCallback(async () => {
    if (!activeAccountId || loadingMore || !hasMore || searchThreadIds !== null) return;

    const reqId = loadReqIdRef.current;
    setLoadingMore(true);
    try {
      const dateFilter =
        yearFilter !== null || monthFilter !== null
          ? { year: yearFilter, month: monthFilter }
          : undefined;

      if (isSmartFolder && activeSmartFolder) {
        const { sql, params } = getSmartFolderSearchQuery(
          activeSmartFolder.query,
          activeAccountId,
          PAGE_SIZE,
          dateFilter,
          smartFolderOffsetRef.current,
          readFilter,
        );
        const db = await getDb();
        const rows = await db.select<SmartFolderRow[]>(sql, params);
        if (loadReqIdRef.current !== reqId) return;
        smartFolderOffsetRef.current += rows.length;
        const mapped = await mapSmartFolderRows(rows);
        if (loadReqIdRef.current !== reqId) return;
        if (mapped.length > 0) {
          const existingIds = new Set(threads.map((t) => t.id));
          setThreads([...threads, ...mapped.filter((t) => !existingIds.has(t.id))]);
        }
        setHasMore(rows.length === PAGE_SIZE);
      } else {
        const offset = threads.length;
        let dbThreads;
        if (activeLabel === "inbox" && activeCategory !== "All") {
          dbThreads = await getThreadsForCategory(
            activeAccountId,
            activeCategory,
            PAGE_SIZE,
            offset,
            dateFilter,
            readFilter,
          );
        } else {
          const gmailLabelId = LABEL_MAP[activeLabel] ?? activeLabel;
          dbThreads = await getThreadsForAccount(
            activeAccountId,
            gmailLabelId || undefined,
            PAGE_SIZE,
            offset,
            dateFilter,
            readFilter,
          );
        }
        if (loadReqIdRef.current !== reqId) return;

        const mapped = await mapDbThreads(dbThreads);
        if (loadReqIdRef.current !== reqId) return;
        if (mapped.length > 0) {
          setThreads([...threads, ...mapped]);
        }
        setHasMore(dbThreads.length === PAGE_SIZE);
      }
    } catch (err) {
      console.error("Failed to load more threads:", err);
    } finally {
      if (loadReqIdRef.current === reqId) {
        setLoadingMore(false);
      }
    }
  }, [activeAccountId, activeLabel, activeCategory, yearFilter, monthFilter, readFilter, isSmartFolder, activeSmartFolder, threads, loadingMore, hasMore, searchThreadIds, setThreads, mapDbThreads]);

  useEffect(() => {
    loadThreads();
  }, [loadThreads]);

  // Load full matching threads from SQLite whenever searchThreadIds changes so results
  // beyond the initial 50-thread page are always displayed, and restore folder view on clear.
  useEffect(() => {
    const contextKey = `${activeAccountId ?? ""}|${activeLabel}|${activeCategory}`;
    const contextChanged = prevContextKeyRef.current !== contextKey;
    prevContextKeyRef.current = contextKey;

    const prevIds = prevSearchThreadIdsRef.current;
    prevSearchThreadIdsRef.current = searchThreadIds;

    if (contextChanged) {
      loadedSearchSetRef.current = null;
      return;
    }

    if (!activeAccountId) return;

    if (searchThreadIds === null) {
      loadedSearchSetRef.current = null;
      if (prevIds !== null) {
        void loadThreads({ silent: true });
      }
      return;
    }

    if (loadedSearchSetRef.current === searchThreadIds) {
      return;
    }

    let cancelled = false;
    const fetchSearchThreads = async () => {
      try {
        if (searchThreadIds.size === 0) {
          loadedSearchSetRef.current = searchThreadIds;
          setThreads([]);
          setHasMore(false);
          return;
        }
        const scopeLabelId = resolveSidebarLabelId(activeLabel);
        const dbThreads = await getThreadsByIds(
          activeAccountId,
          [...searchThreadIds],
          { labelId: scopeLabelId || undefined, readFilter },
        );
        if (cancelled || useThreadStore.getState().searchThreadIds !== searchThreadIds) return;
        const mapped = await mapDbThreads(dbThreads);
        if (cancelled || useThreadStore.getState().searchThreadIds !== searchThreadIds) return;
        loadedSearchSetRef.current = searchThreadIds;
        setThreads(mapped);
        setHasMore(false);
      } catch (err) {
        console.error("Failed to load searched threads:", err);
      }
    };

    void fetchSearchThreads();
    return () => {
      cancelled = true;
    };
  }, [activeAccountId, activeLabel, activeCategory, searchThreadIds, readFilter, setThreads, mapDbThreads, loadThreads]);

  useEffect(() => {
    const currentYear = new Date().getFullYear();
    const fallbackYears = Array.from({ length: 11 }, (_, idx) => currentYear - idx);
    if (!activeAccountId) {
      setAvailableYears(fallbackYears);
      return;
    }
    const cachedYears = availableYearsCacheRef.current.get(activeAccountId);
    if (cachedYears) {
      setAvailableYears(cachedYears);
      return;
    }
    let cancelled = false;
    getAvailableThreadYears(activeAccountId)
      .then((years) => {
        if (!cancelled) {
          const merged = Array.from(new Set([...years, ...fallbackYears])).sort((a, b) => b - a);
          availableYearsCacheRef.current.set(activeAccountId, merged);
          setAvailableYears(merged);
        }
      })
      .catch(() => {
        if (!cancelled) setAvailableYears(fallbackYears);
      });
    return () => {
      cancelled = true;
    };
  }, [activeAccountId]);

  // Stable thread ID key — only changes when the actual set of thread IDs changes, not on every array reference
  const threadIdKey = useMemo(() => threads.map((t) => t.id).join(","), [threads]);

  // Load all thread metadata (categories, unread counts, follow-ups, bundles) in one coordinated effect
  useEffect(() => {
    let cancelled = false;

    if (!activeAccountId) {
      setCategoryMap(new Map());
      setCategoryUnreadCounts(new Map());
      setFollowUpThreadIds(new Set());
      setNoteMap(new Map());
      setBundleRules([]);
      setHeldThreadIds(new Set());
      setBundleSummaries(new Map());
      return;
    }

    const threadIds = threadIdKey ? threadIdKey.split(",") : [];
    const isInbox = activeLabel === "inbox";
    const isAllCategory = activeCategory === "All";

    const loadMetadata = async () => {
      try {
        // Build all promises based on current view
        const promises: Promise<void>[] = [];

        // Categories (only for inbox "All" tab with threads)
        if (isInbox && isAllCategory && threadIds.length > 0) {
          promises.push(
            getCategoriesForThreads(activeAccountId, threadIds).then((result) => {
              if (!cancelled) setCategoryMap(result);
            }),
          );
        } else {
          setCategoryMap(new Map());
        }

        // Unread counts (only for inbox)
        if (isInbox) {
          promises.push(
            getCategoryUnreadCounts(activeAccountId).then((result) => {
              if (!cancelled) setCategoryUnreadCounts(result);
            }),
          );
        } else {
          setCategoryUnreadCounts(new Map());
        }

        // Follow-up & note indicators
        if (threadIds.length > 0) {
          promises.push(
            getActiveFollowUpThreadIds(activeAccountId, threadIds).then((result) => {
              if (!cancelled) setFollowUpThreadIds(result);
            }).catch(() => {
              if (!cancelled) setFollowUpThreadIds(new Set());
            }),
          );
          promises.push(
            getThreadNotesForThreads(activeAccountId, threadIds).then((result) => {
              if (!cancelled) setNoteMap(result);
            }).catch(() => {
              if (!cancelled) setNoteMap(new Map());
            }),
          );
        } else {
          setFollowUpThreadIds(new Set());
          setNoteMap(new Map());
        }

        // Bundle rules + held threads (only for inbox)
        if (isInbox) {
          promises.push(
            getBundleRules(activeAccountId).then(async (rules) => {
              if (cancelled) return;
              const bundled = rules.filter((r) => r.is_bundled);
              setBundleRules(bundled);
              // Batch-fetch all summaries in 2 queries instead of 2N
              if (bundled.length > 0) {
                const summaries = await getBundleSummaries(activeAccountId, bundled.map((r) => r.category)).catch(() => new Map());
                if (!cancelled) setBundleSummaries(summaries);
              } else {
                if (!cancelled) setBundleSummaries(new Map());
              }
            }).catch(() => {
              if (!cancelled) setBundleRules([]);
            }),
          );
          promises.push(
            getHeldThreadIds(activeAccountId).then((result) => {
              if (!cancelled) setHeldThreadIds(result);
            }).catch(() => {
              if (!cancelled) setHeldThreadIds(new Set());
            }),
          );
        } else {
          setBundleRules([]);
          setHeldThreadIds(new Set());
          setBundleSummaries(new Map());
        }

        await Promise.all(promises);
      } catch (err) {
        console.error("Failed to load thread metadata:", err);
      }
    };

    loadMetadata();
    return () => { cancelled = true; };
  }, [threadIdKey, activeLabel, activeCategory, activeAccountId]);

  // Auto-scroll selected thread into view (triggered by keyboard navigation)
  useEffect(() => {
    if (!selectedThreadId || !scrollContainerRef.current) return;
    const el = scrollContainerRef.current.querySelector(`[data-thread-id="${CSS.escape(selectedThreadId)}"]`);
    if (el) {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [selectedThreadId]);

  // Update note badge map live when notes are added/edited/deleted
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as
        | { accountId: string; threadId: string; note: string | null; messageId?: string | null }
        | undefined;
      if (!detail || detail.accountId !== activeAccountId) return;
      if (detail.messageId && !detail.note) {
        getThreadNotesForThreads(activeAccountId, [detail.threadId])
          .then((res) => {
            setNoteMap((prev) => {
              const next = new Map(prev);
              const fallback = res.get(detail.threadId);
              if (fallback) next.set(detail.threadId, fallback);
              else next.delete(detail.threadId);
              return next;
            });
          })
          .catch(() => { });
        return;
      }
      setNoteMap((prev) => {
        const next = new Map(prev);
        if (detail.note) next.set(detail.threadId, detail.note);
        else next.delete(detail.threadId);
        return next;
      });
    };
    window.addEventListener(THREAD_NOTE_CHANGED_EVENT, handler);
    return () => window.removeEventListener(THREAD_NOTE_CHANGED_EVENT, handler);
  }, [activeAccountId]);

  // Listen for sync completion to reload (debounced to avoid waterfall from multiple emitters)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const handler = () => {
      if (activeAccountId) {
        const prefix = `${activeAccountId}|`;
        for (const key of viewCacheRef.current.keys()) {
          if (key.startsWith(prefix)) {
            viewCacheRef.current.delete(key);
          }
        }
        availableYearsCacheRef.current.delete(activeAccountId);
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => loadThreads({ silent: true }), 500);
    };
    window.addEventListener("velo-sync-done", handler);
    return () => {
      window.removeEventListener("velo-sync-done", handler);
      if (timer) clearTimeout(timer);
    };
  }, [loadThreads, activeAccountId, activeLabel]);

  // Infinite scroll: load more when near bottom
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const handleScroll = () => {
      const { scrollTop, scrollHeight, clientHeight } = container;
      if (scrollHeight - scrollTop - clientHeight < 200) {
        loadMore();
      }
    };

    container.addEventListener("scroll", handleScroll, { passive: true });
    return () => container.removeEventListener("scroll", handleScroll);
  }, [loadMore]);

  return (
    <div
      ref={listRef}
      className={`flex flex-col bg-bg-secondary/50 glass-panel ${readingPanePosition === "right"
        ? "min-w-[240px] max-w-[calc(100%-320px)] shrink-0"
        : readingPanePosition === "bottom"
          ? "w-full border-b border-border-primary min-h-[160px] shrink-0"
          : "w-full flex-1"
        }`}
      style={
        readingPanePosition === "right" && width
          ? { width }
          : readingPanePosition === "bottom"
            ? { height: `${heightPct ?? 40}%` }
            : undefined
      }
    >
      {/* Search */}
      <div className="px-3 py-2 border-b border-border-secondary">
        <SearchBar />
      </div>

      {/* Header */}
      <div className="px-4 py-2 border-b border-border-primary flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-text-primary capitalize flex items-center gap-1.5">
            {isSmartFolder && <FolderSearch size={14} className="text-accent shrink-0" />}
            <span className="truncate">
              {isSmartFolder
                ? activeSmartFolder?.name ?? t("nav.smart-folders")
                : activeLabel === "inbox" && inboxViewMode === "split" && activeCategory !== "All"
                  ? `${t("nav.inbox")} — ${t(`category.${activeCategory}` as TranslationKey)}`
                  : LABEL_MAP[activeLabel] !== undefined
                    ? t(`nav.${activeLabel}` as TranslationKey)
                    : userLabels.find((l) => l.id === activeLabel)?.name ??
                    (activeLabel.startsWith("folder-") ? activeLabel.slice(7) : activeLabel)}
            </span>
          </h2>
          <span className="text-xs text-text-tertiary">
            {filteredThreads.length === 1
              ? t("emailList.conversationOne", { count: filteredThreads.length })
              : t("emailList.conversationMany", { count: filteredThreads.length })}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <div ref={filterRef} className="relative">
            <button
              type="button"
              onClick={() => setFilterOpen((v) => !v)}
              title={t("emailList.filter")}
              aria-label={t("emailList.filter")}
              aria-expanded={filterOpen}
              className={`inline-flex items-center gap-1 px-2 py-1 text-xs rounded border transition-colors ${activeFilterCount > 0 || filterOpen
                ? "bg-accent/15 text-accent border-accent/30 font-medium"
                : "bg-bg-tertiary text-text-secondary hover:text-text-primary hover:bg-bg-hover border-border-primary"
                }`}
            >
              <Filter size={12} />
              <span>{t("emailList.filter")}</span>
              {activeFilterCount > 0 && (
                <span className="inline-flex items-center justify-center min-w-[1rem] h-4 px-1 text-[10px] font-semibold rounded-full bg-accent text-white tabular-nums">
                  {activeFilterCount}
                </span>
              )}
            </button>
            {filterOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-60 p-3 rounded-lg bg-bg-primary border border-border-primary shadow-xl z-40 glass-modal space-y-2.5">
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-text-secondary">
                    {t("emailList.filterReadLabel")}
                  </label>
                  <select
                    aria-label="Read filter"
                    value={readFilter}
                    onChange={(e) => setReadFilter(e.target.value as "all" | "read" | "unread")}
                    className="w-full text-xs bg-bg-tertiary text-text-primary px-2 py-1.5 rounded border border-border-primary focus:border-accent outline-none"
                  >
                    <option value="all">{t("emailList.filterAll")}</option>
                    <option value="unread">{t("emailList.filterUnread")}</option>
                    <option value="read">{t("emailList.filterRead")}</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-medium text-text-secondary">
                      {t("emailList.filterYear")}
                    </label>
                    <select
                      aria-label={t("emailList.filterYearAria")}
                      value={yearFilter ?? ""}
                      onChange={(e) => setYearFilter(e.target.value ? Number(e.target.value) : null)}
                      className="w-full text-xs bg-bg-tertiary text-text-primary px-2 py-1.5 rounded border border-border-primary focus:border-accent outline-none"
                    >
                      <option value="">{t("emailList.filterYear")}</option>
                      {(yearFilter !== null && !availableYears.includes(yearFilter)
                        ? [yearFilter, ...availableYears]
                        : availableYears
                      ).map((yr) => (
                        <option key={yr} value={yr}>
                          {yr}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] font-medium text-text-secondary">
                      {t("emailList.filterMonth")}
                    </label>
                    <select
                      aria-label={t("emailList.filterMonthAria")}
                      value={monthFilter ?? ""}
                      onChange={(e) => setMonthFilter(e.target.value ? Number(e.target.value) : null)}
                      className="w-full text-xs bg-bg-tertiary text-text-primary px-2 py-1.5 rounded border border-border-primary focus:border-accent outline-none"
                    >
                      <option value="">{t("emailList.filterMonth")}</option>
                      {Array.from({ length: 12 }, (_, idx) => idx + 1).map((m) => (
                        <option key={m} value={m}>
                          {String(m).padStart(2, "0")}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setReadFilter("all");
                      setYearFilter(null);
                      setMonthFilter(null);
                    }}
                    className="w-full py-1 text-xs font-medium text-accent hover:bg-accent/10 rounded transition-colors"
                  >
                    {t("emailList.filterReset")}
                  </button>
                )}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={handleScanDuplicates}
            disabled={!activeAccountId || dedupeScanning || dedupeRemoving}
            title={t("emailList.dedupeTooltip")}
            aria-label={t("emailList.dedupeTooltip")}
            className="p-1 text-xs bg-bg-tertiary text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded border border-border-primary disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {dedupeScanning ? (
              <Loader2 size={13} className="animate-spin text-accent" />
            ) : (
              <CopyMinus size={13} />
            )}
          </button>
          <button
            type="button"
            onClick={handleManualSync}
            disabled={!activeAccountId || isAccountSyncing}
            title={
              yearFilter !== null && monthFilter !== null
                ? t("emailList.syncYearMonth", { year: yearFilter, month: String(monthFilter).padStart(2, "0") })
                : yearFilter !== null
                  ? t("emailList.syncYear", { year: yearFilter })
                  : monthFilter !== null
                    ? t("emailList.syncMonth", { month: String(monthFilter).padStart(2, "0") })
                    : t("emailList.syncNow")
            }
            aria-label={
              yearFilter !== null || monthFilter !== null
                ? t("emailList.syncFiltered")
                : t("emailList.syncNow")
            }
            className="p-1 text-xs bg-bg-tertiary text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded border border-border-primary disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            <RefreshCw size={13} className={isAccountSyncing ? "animate-spin text-accent" : ""} />
          </button>
        </div>
      </div>

      {activeFilterCount > 0 && (
        <div className="px-3 py-1.5 border-b border-border-secondary bg-bg-tertiary/40 flex items-center flex-wrap gap-1.5">
          {readFilter !== "all" && (
            <button
              type="button"
              onClick={() => setReadFilter("all")}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-full bg-accent/15 text-accent border border-accent/25 hover:bg-accent/25 transition-colors"
            >
              <span>{readFilter === "unread" ? t("emailList.filterUnread") : t("emailList.filterRead")}</span>
              <X size={10} />
            </button>
          )}
          {yearFilter !== null && (
            <button
              type="button"
              onClick={() => setYearFilter(null)}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-full bg-accent/15 text-accent border border-accent/25 hover:bg-accent/25 transition-colors"
            >
              <span>{yearFilter}</span>
              <X size={10} />
            </button>
          )}
          {monthFilter !== null && (
            <button
              type="button"
              onClick={() => setMonthFilter(null)}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-full bg-accent/15 text-accent border border-accent/25 hover:bg-accent/25 transition-colors"
            >
              <span>{t("emailList.filterMonthValue", { month: String(monthFilter).padStart(2, "0") })}</span>
              <X size={10} />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setReadFilter("all");
              setYearFilter(null);
              setMonthFilter(null);
            }}
            className="ml-auto text-[11px] text-text-tertiary hover:text-text-primary transition-colors"
          >
            {t("emailList.filterReset")}
          </button>
        </div>
      )}

      {dedupeNotice && (
        <div
          className={`px-3 py-1.5 text-xs border-b flex items-center justify-between gap-2 ${dedupeNotice.type === "error"
            ? "bg-danger/10 border-danger/25 text-danger"
            : "bg-accent/10 border-accent/20 text-accent"
            }`}
        >
          <span className="truncate">{dedupeNotice.text}</span>
          <button
            type="button"
            onClick={() => setDedupeNotice(null)}
            className="shrink-0 opacity-70 hover:opacity-100"
            aria-label={t("emailList.clearSelectionTooltip")}
          >
            <X size={12} />
          </button>
        </div>
      )}

      {activeMergeSession && (
        <div
          data-testid="cross-folder-merge-bar"
          className="px-3 py-2.5 border-b border-accent/30 bg-accent/10 space-y-2"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-accent">
                <Merge size={13} className="shrink-0" />
                <span>{t("emailList.mergeBarTitle")}</span>
                <span className="truncate text-text-primary">
                  {activeMergeSession.target.subject || t("thread.noSubject")}
                </span>
              </div>
              <p className="text-[11px] text-text-secondary mt-0.5">
                {t("emailList.mergeBarHint")}
              </p>
            </div>
            <button
              type="button"
              onClick={clearMergeSession}
              className="text-text-tertiary hover:text-text-primary p-0.5 rounded shrink-0"
              title={t("emailList.mergeBarCancel")}
              aria-label={t("emailList.mergeBarCancel")}
            >
              <X size={14} />
            </button>
          </div>

          {activeMergeSession.sources.length > 0 && (
            <div className="flex items-center flex-wrap gap-1.5">
              {activeMergeSession.sources.map((src) => (
                <span
                  key={src.id}
                  className="inline-flex items-center gap-1 max-w-[220px] px-2 py-0.5 text-[11px] rounded-full bg-bg-primary border border-border-primary text-text-primary"
                >
                  <span className="truncate">
                    {src.subject || src.fromName || src.fromAddress || "(No subject)"}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeMergeSource(src.id)}
                    className="text-text-tertiary hover:text-danger shrink-0"
                    aria-label={`${t("common.remove")} ${src.subject ?? src.id}`}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 flex-wrap">
            {multiSelectCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  const picked = [...selectedThreadIds]
                    .map((id) => threads.find((th) => th.id === id))
                    .filter((th): th is Thread => Boolean(th));
                  if (activeAccountId && picked.length > 0) {
                    addMergeSources(activeAccountId, picked);
                  }
                }}
                className="px-2.5 py-1 text-xs font-medium text-accent bg-bg-primary border border-accent/30 rounded hover:bg-accent/10 transition-colors"
              >
                {t("emailList.mergeBarAddSelected", { count: multiSelectCount })}
              </button>
            )}
            <button
              type="button"
              onClick={handleCommitMergeSession}
              disabled={activeMergeSession.sources.length === 0 || mergeSubmitting}
              className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {mergeSubmitting && <Loader2 size={12} className="animate-spin" />}
              <span>
                {t("emailList.mergeBarCommit", { count: activeMergeSession.sources.length })}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Category tabs (inbox + split mode only) */}
      {activeLabel === "inbox" && inboxViewMode === "split" && (
        <CategoryTabs
          activeCategory={activeCategory}
          onCategoryChange={setActiveCategory}
          unreadCounts={Object.fromEntries(categoryUnreadCounts)}
        />
      )}

      {/* Multi-select action bar */}
      <CSSTransition nodeRef={multiSelectBarRef} in={multiSelectCount > 0} timeout={150} classNames="slide-down" unmountOnExit>
        <div ref={multiSelectBarRef} className="px-3 py-2 border-b border-border-primary bg-accent/5 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-text-primary">
              {t("emailList.selectedCount", { count: multiSelectCount })}
            </span>
            {multiSelectCount < filteredThreads.length && (
              <button
                onClick={selectAll}
                className="text-xs text-accent hover:text-accent-hover transition-colors"
              >
                {t("emailList.selectAll")}
              </button>
            )}
            <button
              type="button"
              onClick={clearMultiSelect}
              className="text-xs text-text-secondary hover:text-text-primary transition-colors"
            >
              {t("emailList.clearSelection")}
            </button>
          </div>
          <div className="flex items-center gap-1">
            {multiSelectCount >= 2 && (
              <>
                <button
                  type="button"
                  onClick={async () => {
                    if (!activeAccountId) return;
                    const res = await mergeThreads(activeAccountId, [...selectedThreadIds]);
                    if (res.success && res.mergedThreadId) {
                      useThreadStore.getState().selectThread(res.mergedThreadId);
                      navigateToThread(res.mergedThreadId);
                    } else if (!res.success) {
                      setDedupeNotice({
                        type: "error",
                        text: t("emailList.mergeError", { error: res.error ?? "Unknown error" }),
                      });
                    }
                  }}
                  title={t("emailList.mergeTooltip", { count: multiSelectCount })}
                  aria-label={t("emailList.merge")}
                  className="flex items-center gap-1 px-2 py-1 text-xs font-medium text-accent hover:bg-bg-hover rounded transition-colors"
                >
                  <Merge size={13} />
                  <span>{t("emailList.merge")}</span>
                </button>
                <button
                  onClick={() => {
                    if (activeAccountId && multiSelectCount <= 4) {
                      openCompareWindow(
                        activeAccountId,
                        [...selectedThreadIds],
                        t("compare.windowTitle", { count: multiSelectCount }),
                      );
                    }
                  }}
                  disabled={multiSelectCount > 4}
                  title={
                    multiSelectCount > 4
                      ? t("emailList.compareLimitTooltip")
                      : t("emailList.compareTooltip", { count: multiSelectCount })
                  }
                  className="flex items-center gap-1 px-2 py-1 text-xs font-medium text-accent hover:bg-bg-hover rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Columns2 size={13} />
                  <span>{t("emailList.compare")}</span>
                </button>
              </>
            )}
            {activeLabel === "trash" && (
              <button
                onClick={handleBulkRestore}
                title={t("emailList.restoreTooltip")}
                className="flex items-center gap-1 px-2 py-1 text-xs font-medium text-accent hover:bg-bg-hover rounded transition-colors"
              >
                <RotateCcw size={13} />
                <span>{t("emailList.restore")}</span>
              </button>
            )}
            <button
              onClick={handleBulkArchive}
              title={t("emailList.archiveTooltip")}
              className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded transition-colors"
            >
              <Archive size={14} />
            </button>
            <button
              onClick={handleBulkDelete}
              title={
                activeLabel === "trash" || activeLabel === "drafts"
                  ? t("emailList.deletePermanentTooltip")
                  : t("emailList.deleteTooltip")
              }
              aria-label={
                activeLabel === "trash" || activeLabel === "drafts"
                  ? t("emailList.deletePermanentTooltip")
                  : t("emailList.deleteTooltip")
              }
              className="p-1.5 text-text-secondary hover:text-error hover:bg-bg-hover rounded transition-colors"
            >
              <Trash2 size={14} />
            </button>
            {activeLabel !== "trash" && activeLabel !== "drafts" && (
              <button
                onClick={handleBulkPermanentDelete}
                title={t("emailList.deletePermanentTooltip")}
                aria-label={t("emailList.deletePermanentTooltip")}
                className="relative p-1.5 text-error bg-error/10 hover:bg-error/20 border border-error/25 rounded transition-colors"
              >
                <Trash2 size={14} />
                <X
                  size={8}
                  strokeWidth={3}
                  className="absolute -top-1 -right-1 bg-bg-primary text-error rounded-full"
                />
              </button>
            )}
            <button
              onClick={handleBulkSpam}
              title={activeLabel === "spam" ? t("emailList.notSpamTooltip") : t("emailList.reportSpamTooltip")}
              className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded transition-colors"
            >
              <Ban size={14} />
            </button>
            <button
              onClick={clearMultiSelect}
              title={t("emailList.clearSelectionTooltip")}
              className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded transition-colors"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      </CSSTransition>

      {/* Thread list */}
      <div ref={scrollContainerRef} className="flex-1 overflow-y-auto">
        {isLoading && threads.length === 0 ? (
          <EmailListSkeleton />
        ) : filteredThreads.length === 0 && (searchThreadIds !== null || bundleRules.length === 0) ? (
          <EmptyStateForContext
            searchQuery={searchQuery}
            activeAccountId={activeAccountId}
            activeLabel={activeLabel}
            readFilter={readFilter}
            hasDateFilter={yearFilter !== null || monthFilter !== null}
            activeCategory={activeCategory}
          />
        ) : (
          <>
            {/* Bundle rows for "All" inbox view */}
            {searchThreadIds === null && activeLabel === "inbox" && activeCategory === "All" && bundleRules.map((rule) => {
              const summary = bundleSummaries.get(rule.category);
              if (!summary || summary.count === 0) return null;
              const isExpanded = expandedBundles.has(rule.category);
              const bundledThreads = isExpanded
                ? filteredThreads.filter((t) => categoryMap.get(t.id) === rule.category)
                : [];
              return (
                <div key={`bundle-${rule.category}`}>
                  <button
                    onClick={() => {
                      setExpandedBundles((prev) => {
                        const next = new Set(prev);
                        if (next.has(rule.category)) next.delete(rule.category);
                        else next.add(rule.category);
                        return next;
                      });
                    }}
                    className="w-full text-left px-4 py-3 border-b border-border-secondary hover:bg-bg-hover transition-colors flex items-center gap-3"
                  >
                    <div className="w-9 h-9 rounded-full bg-accent/15 flex items-center justify-center shrink-0">
                      <Package size={16} className="text-accent" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-text-primary">
                          {rule.category}
                        </span>
                        <span className="text-xs bg-accent/15 text-accent px-1.5 rounded-full">
                          {summary.count}
                        </span>
                      </div>
                      <span className="text-xs text-text-tertiary truncate block mt-0.5">
                        {summary.latestSender && `${summary.latestSender}: `}{summary.latestSubject ?? ""}
                      </span>
                    </div>
                    <ChevronRight
                      size={14}
                      className={`text-text-tertiary transition-transform shrink-0 ${isExpanded ? "rotate-90" : ""}`}
                    />
                  </button>
                  {isExpanded && bundledThreads.map((thread) => (
                    <div key={thread.id} className="pl-4">
                      <ThreadCard
                        thread={thread}
                        isSelected={thread.id === selectedThreadId}
                        onClick={handleThreadClick}
                        onContextMenu={handleThreadContextMenu}
                        category={rule.category}
                        hasFollowUp={followUpThreadIds.has(thread.id)}
                        notePreview={noteMap.get(thread.id)}
                      />
                    </div>
                  ))}
                </div>
              );
            })}
            {visibleThreads.map((thread, idx) => {
              const prevThread = idx > 0 ? filteredThreads[idx - 1] : undefined;
              const showDivider = prevThread?.isPinned && !thread.isPinned;
              return (
                <div
                  key={thread.id}
                  data-thread-id={thread.id}
                  className={idx < 15 ? "stagger-in" : undefined}
                  style={idx < 15 ? { animationDelay: `${idx * 30}ms` } : undefined}
                >
                  {showDivider && (
                    <div className="px-4 py-1.5 text-xs font-medium text-text-tertiary uppercase tracking-wider bg-bg-tertiary/50 border-b border-border-secondary">
                      {t("emailList.otherEmails")}
                    </div>
                  )}
                  <ThreadCard
                    thread={thread}
                    isSelected={thread.id === selectedThreadId}
                    onClick={handleThreadClick}
                    onContextMenu={handleThreadContextMenu}
                    category={categoryMap.get(thread.id)}
                    showCategoryBadge={activeLabel === "inbox" && activeCategory === "All"}
                    hasFollowUp={followUpThreadIds.has(thread.id)}
                    notePreview={noteMap.get(thread.id)}
                  />
                </div>
              );
            })}
            {loadingMore && (
              <div className="px-4 py-3 text-center text-xs text-text-tertiary">
                {t("emailList.loadingMore")}
              </div>
            )}
            {!hasMore && threads.length > PAGE_SIZE && (
              <div className="px-4 py-3 text-center text-xs text-text-tertiary">
                {t("emailList.allLoaded")}
              </div>
            )}
          </>
        )}
      </div>

      <AccountSyncStatusModal
        account={syncModalOpen ? activeAccount : null}
        onClose={() => setSyncModalOpen(false)}
        dateFilter={
          yearFilter !== null || monthFilter !== null
            ? { year: yearFilter, month: monthFilter }
            : undefined
        }
        refreshKey={syncAuditRefreshKey}
      />

      {dedupeScanResult && (
        <Modal
          isOpen={true}
          onClose={() => { if (!dedupeRemoving) setDedupeScanResult(null); }}
          title={t("emailList.dedupeConfirmTitle")}
          width="w-[440px]"
        >
          <div className="p-4 space-y-4">
            <p className="text-sm text-text-secondary leading-relaxed">
              {t("emailList.dedupeConfirmMessage", {
                count: dedupeScanResult.duplicateCount,
                groups: dedupeScanResult.duplicateGroups,
              })}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDedupeScanResult(null)}
                disabled={dedupeRemoving}
                className="px-3 py-1.5 text-xs font-medium text-text-secondary hover:text-text-primary bg-bg-tertiary border border-border-primary rounded-md transition-colors disabled:opacity-50"
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                onClick={handleConfirmRemoveDuplicates}
                disabled={dedupeRemoving}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-danger hover:bg-danger/90 rounded-md transition-colors disabled:opacity-50"
              >
                {dedupeRemoving && <Loader2 size={12} className="animate-spin" />}
                {t("emailList.dedupeConfirmAction", { count: dedupeScanResult.duplicateCount })}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function EmptyStateForContext({
  searchQuery,
  activeAccountId,
  activeLabel,
  readFilter,
  hasDateFilter,
  activeCategory,
}: {
  searchQuery: string | null;
  activeAccountId: string | null;
  activeLabel: string;
  readFilter: string;
  hasDateFilter: boolean;
  activeCategory: string;
}) {
  const { t } = useTranslation();

  if (searchQuery) {
    return <EmptyState illustration={NoSearchResultsIllustration} title={t("emailList.emptySearchTitle")} subtitle={t("emailList.emptySearchSubtitle")} />;
  }
  if (readFilter !== "all") {
    const filterLabel = readFilter === "unread" ? t("emailList.filterUnread").toLowerCase() : t("emailList.filterRead").toLowerCase();
    return <EmptyState icon={Filter} title={t("emailList.emptyFilteredReadTitle", { filter: filterLabel })} subtitle={t("emailList.emptyFilteredSubtitle")} />;
  }
  if (hasDateFilter) {
    return <EmptyState icon={Filter} title={t("emailList.emptyDateTitle")} subtitle={t("emailList.emptyDateSubtitle")} />;
  }
  if (!activeAccountId) {
    return <EmptyState illustration={NoAccountIllustration} title={t("emailList.emptyAccountTitle")} subtitle={t("emailList.emptyAccountSubtitle")} />;
  }

  switch (activeLabel) {
    case "inbox":
      if (activeCategory !== "All") {
        const categoryMessages: Record<string, { title: string; subtitle: string }> = {
          Primary: { title: t("emailList.emptyPrimaryTitle"), subtitle: t("emailList.emptyPrimarySubtitle") },
          Updates: { title: t("emailList.emptyUpdatesTitle"), subtitle: t("emailList.emptyUpdatesSubtitle") },
          Promotions: { title: t("emailList.emptyPromotionsTitle"), subtitle: t("emailList.emptyPromotionsSubtitle") },
          Social: { title: t("emailList.emptySocialTitle"), subtitle: t("emailList.emptySocialSubtitle") },
          Newsletters: { title: t("emailList.emptyNewslettersTitle"), subtitle: t("emailList.emptyNewslettersSubtitle") },
        };
        const msg = categoryMessages[activeCategory];
        if (msg) return <EmptyState illustration={InboxClearIllustration} title={msg.title} subtitle={msg.subtitle} />;
      }
      return <EmptyState illustration={InboxClearIllustration} title={t("emailList.emptyInboxTitle")} subtitle={t("emailList.emptyInboxSubtitle")} />;
    case "starred":
      return <EmptyState illustration={GenericEmptyIllustration} title={t("emailList.emptyStarredTitle")} subtitle={t("emailList.emptyStarredSubtitle")} />;
    case "snoozed":
      return <EmptyState illustration={GenericEmptyIllustration} title={t("emailList.emptySnoozedTitle")} subtitle={t("emailList.emptySnoozedSubtitle")} />;
    case "sent":
      return <EmptyState illustration={GenericEmptyIllustration} title={t("emailList.emptySentTitle")} />;
    case "drafts":
      return <EmptyState illustration={GenericEmptyIllustration} title={t("emailList.emptyDraftsTitle")} />;
    case "trash":
      return <EmptyState illustration={GenericEmptyIllustration} title={t("emailList.emptyTrashTitle")} />;
    case "spam":
      return <EmptyState illustration={GenericEmptyIllustration} title={t("emailList.emptySpamTitle")} subtitle={t("emailList.emptySpamSubtitle")} />;
    case "all":
      return <EmptyState illustration={GenericEmptyIllustration} title={t("emailList.emptyAllTitle")} />;
    default:
      if (activeLabel.startsWith("smart-folder:")) {
        return <EmptyState icon={FolderSearch} title={t("emailList.emptyDateTitle")} subtitle={t("emailList.emptySmartFolderSubtitle")} />;
      }
      return <EmptyState illustration={GenericEmptyIllustration} title={t("emailList.emptyGenericTitle")} subtitle={t("emailList.emptyGenericSubtitle")} />;
  }
}
