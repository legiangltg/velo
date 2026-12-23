import { getPendingOpsForResource } from "../db/pendingOperations";
import {
  deleteThreadIfEmpty,
  getThreadLabelIds,
  recomputeThreadStats,
  setThreadLabels,
} from "../db/threads";
import {
  normalizeSubject,
  parseReferences,
  type ThreadGroup,
  type ThreadableMessage,
} from "../threading/threadBuilder";

type ThreadScope = "active" | "trash" | "spam" | "draft";

interface ExistingMsgRow {
  id: string;
  thread_id: string;
  message_id_header: string | null;
  in_reply_to_header: string | null;
  references_header: string | null;
  subject: string | null;
  date: number;
  label_ids_csv: string;
}

const PLACEHOLDER_SUBJECTS = new Set(["(no subject)", "(không có tiêu đề)"]);

function normalizeRfcId(rawId: string | null | undefined): string | null {
  if (!rawId) return null;
  const bare = rawId.trim().replace(/^<|>$/g, "").trim().toLowerCase();
  if (!bare || /^(?:imap-|synthetic-)/i.test(bare)) return null;
  return bare;
}

function normalizeSubjectKey(subject: string | null | undefined): string | null {
  const norm = normalizeSubject(subject ?? null).trim().toLowerCase();
  if (!norm || PLACEHOLDER_SUBJECTS.has(norm)) return null;
  return norm;
}

function getScopeFromThreadAndLabels(threadId: string, labels: readonly string[]): ThreadScope {
  if (threadId.endsWith(":trash") || labels.includes("TRASH")) return "trash";
  if (threadId.endsWith(":spam") || labels.includes("SPAM")) return "spam";
  if (threadId.endsWith(":draft") || labels.includes("DRAFT")) return "draft";
  return "active";
}

function filterLabelsForScope(labels: readonly string[], scope: ThreadScope): string[] {
  const out: string[] = [];
  for (const lid of labels) {
    if (scope === "trash") {
      if (lid === "TRASH" || lid === "UNREAD" || lid === "STARRED") out.push(lid);
    } else if (scope === "spam") {
      if (lid === "SPAM" || lid === "UNREAD" || lid === "STARRED") out.push(lid);
    } else if (scope === "draft") {
      if (lid === "DRAFT" || lid === "UNREAD" || lid === "STARRED") out.push(lid);
    } else {
      if (lid !== "TRASH" && lid !== "SPAM" && lid !== "DRAFT") out.push(lid);
    }
  }
  return out;
}

function addToIndex(index: Map<string, Set<string>>, key: string, threadId: string): void {
  let set = index.get(key);
  if (!set) {
    set = new Set();
    index.set(key, set);
  }
  set.add(threadId);
}

function rewriteIndexThreadId(
  index: Map<string, Set<string>>,
  fromThreadId: string,
  toThreadId: string,
): void {
  for (const set of index.values()) {
    if (set.delete(fromThreadId)) {
      set.add(toThreadId);
    }
  }
}

/**
 * Reconcile newly threaded IMAP groups (from delta, period, or missing-UID syncs)
 * against messages and threads already stored in SQLite for the same account & scope.
 *
 * Matches by RFC `Message-ID` / `In-Reply-To` / `References` as well as normalized
 * subject (matching initial JWZ sync behavior), while respecting `split-*` user-split
 * threads and `TRASH` / `SPAM` / `DRAFT` scope isolation.
 */
async function tryGetDb() {
  try {
    const conn = await import("../db/connection");
    if (typeof conn.getDb !== "function") return null;
    const db = await conn.getDb();
    if (!db || typeof db.select !== "function" || typeof db.execute !== "function") {
      return null;
    }
    return db;
  } catch {
    return null;
  }
}

export async function reconcileScopedThreadGroupsWithDb(
  accountId: string,
  threadGroups: ThreadGroup[],
  getThreadable: (localMessageId: string) => ThreadableMessage | undefined,
  getLabelIds: (localMessageId: string) => readonly string[],
): Promise<ThreadGroup[]> {
  if (threadGroups.length === 0) {
    return threadGroups;
  }

  const db = await tryGetDb();
  if (!db) {
    return threadGroups;
  }

  let existingRows: ExistingMsgRow[];
  try {
    existingRows = await db.select<ExistingMsgRow[]>(
      `SELECT
         m.id,
         m.thread_id,
         m.message_id_header,
         m.in_reply_to_header,
         m.references_header,
         m.subject,
         m.date,
         COALESCE(
           (SELECT GROUP_CONCAT(tl.label_id, ',')
            FROM thread_labels tl
            WHERE tl.account_id = m.account_id AND tl.thread_id = m.thread_id),
           ''
         ) AS label_ids_csv
       FROM messages m
       WHERE m.account_id = $1
         AND m.thread_id NOT LIKE 'split-%'`,
      [accountId],
    );
  } catch {
    return threadGroups;
  }

  const byRfcId = new Map<ThreadScope, Map<string, Set<string>>>();
  const byRefTarget = new Map<ThreadScope, Map<string, Set<string>>>();
  const bySubject = new Map<ThreadScope, Map<string, Set<string>>>();
  const existingDbThreadsByScope = new Map<ThreadScope, Set<string>>();
  const earliestDateByThread = new Map<string, number>();

  const ensureScopeMap = (root: Map<ThreadScope, Map<string, Set<string>>>, scope: ThreadScope) => {
    let m = root.get(scope);
    if (!m) {
      m = new Map();
      root.set(scope, m);
    }
    return m;
  };

  for (const row of existingRows) {
    const labels = row.label_ids_csv ? row.label_ids_csv.split(",").filter(Boolean) : [];
    const scope = getScopeFromThreadAndLabels(row.thread_id, labels);

    let dbSet = existingDbThreadsByScope.get(scope);
    if (!dbSet) {
      dbSet = new Set();
      existingDbThreadsByScope.set(scope, dbSet);
    }
    dbSet.add(row.thread_id);

    const rowDateMs = row.date > 100_000_000_000 ? row.date : row.date * 1000;
    const prevDate = earliestDateByThread.get(row.thread_id);
    if (prevDate === undefined || (rowDateMs > 0 && rowDateMs < prevDate)) {
      earliestDateByThread.set(row.thread_id, rowDateMs);
    }

    const rfcMap = ensureScopeMap(byRfcId, scope);
    const refMap = ensureScopeMap(byRefTarget, scope);
    const subjMap = ensureScopeMap(bySubject, scope);

    const ownId = normalizeRfcId(row.message_id_header);
    if (ownId) addToIndex(rfcMap, ownId, row.thread_id);

    for (const ref of parseReferences(row.in_reply_to_header)) {
      const normRef = normalizeRfcId(ref);
      if (normRef) addToIndex(refMap, normRef, row.thread_id);
    }
    for (const ref of parseReferences(row.references_header)) {
      const normRef = normalizeRfcId(ref);
      if (normRef) addToIndex(refMap, normRef, row.thread_id);
    }

    const normSubj = normalizeSubjectKey(row.subject);
    if (normSubj) addToIndex(subjMap, normSubj, row.thread_id);
  }

  const pendingMergeCache = new Map<string, boolean>();
  const hasPendingOps = async (threadId: string): Promise<boolean> => {
    if (pendingMergeCache.has(threadId)) return pendingMergeCache.get(threadId)!;
    try {
      const ops = await getPendingOpsForResource(accountId, threadId);
      const result = Array.isArray(ops) && ops.length > 0;
      pendingMergeCache.set(threadId, result);
      return result;
    } catch {
      pendingMergeCache.set(threadId, false);
      return false;
    }
  };

  const mergeDbThreadIntoTarget = async (
    sourceThreadId: string,
    targetThreadId: string,
    scope: ThreadScope,
  ): Promise<void> => {
    if (sourceThreadId === targetThreadId) return;
    if (await hasPendingOps(sourceThreadId)) return;

    const sourceLabels = (await getThreadLabelIds(accountId, sourceThreadId)) ?? [];
    const targetLabels = (await getThreadLabelIds(accountId, targetThreadId)) ?? [];

    await db.execute(
      "UPDATE messages SET thread_id = $1 WHERE account_id = $2 AND thread_id = $3",
      [targetThreadId, accountId, sourceThreadId],
    );

    const mergedLabels = new Set<string>(filterLabelsForScope(targetLabels, scope));
    for (const lid of filterLabelsForScope(sourceLabels, scope)) {
      mergedLabels.add(lid);
    }
    await setThreadLabels(accountId, targetThreadId, [...mergedLabels]);

    await db.execute(
      "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2",
      [accountId, sourceThreadId],
    );
    await deleteThreadIfEmpty(accountId, sourceThreadId);
    await recomputeThreadStats(accountId, targetThreadId);

    const dbSet = existingDbThreadsByScope.get(scope);
    dbSet?.delete(sourceThreadId);
    dbSet?.add(targetThreadId);

    const srcDate = earliestDateByThread.get(sourceThreadId);
    const tgtDate = earliestDateByThread.get(targetThreadId);
    if (srcDate !== undefined && (tgtDate === undefined || srcDate < tgtDate)) {
      earliestDateByThread.set(targetThreadId, srcDate);
    }

    const rfcMap = byRfcId.get(scope);
    const refMap = byRefTarget.get(scope);
    const subjMap = bySubject.get(scope);
    if (rfcMap) rewriteIndexThreadId(rfcMap, sourceThreadId, targetThreadId);
    if (refMap) rewriteIndexThreadId(refMap, sourceThreadId, targetThreadId);
    if (subjMap) rewriteIndexThreadId(subjMap, sourceThreadId, targetThreadId);
  };

  const coalesced = new Map<string, ThreadGroup>();

  for (const group of threadGroups) {
    const firstMsgId = group.messageIds[0];
    const scope: ThreadScope = firstMsgId
      ? getScopeFromThreadAndLabels(group.threadId, getLabelIds(firstMsgId))
      : "active";

    const rfcMap = ensureScopeMap(byRfcId, scope);
    const refMap = ensureScopeMap(byRefTarget, scope);
    const subjMap = ensureScopeMap(bySubject, scope);
    const dbSet = existingDbThreadsByScope.get(scope);

    const matchedThreadIds = new Set<string>();
    if (dbSet?.has(group.threadId)) {
      matchedThreadIds.add(group.threadId);
    }

    const groupOwnIds: string[] = [];
    const groupRefIds: string[] = [];
    const groupSubjKeys: string[] = [];
    let groupEarliestDate = Number.POSITIVE_INFINITY;

    for (const localId of group.messageIds) {
      const tMsg = getThreadable(localId);
      if (!tMsg) continue;
      if (tMsg.date > 0 && tMsg.date < groupEarliestDate) {
        groupEarliestDate = tMsg.date;
      }

      const ownId = normalizeRfcId(tMsg.messageId);
      if (ownId) {
        groupOwnIds.push(ownId);
        for (const tid of rfcMap.get(ownId) ?? []) matchedThreadIds.add(tid);
        for (const tid of refMap.get(ownId) ?? []) matchedThreadIds.add(tid);
      }

      for (const ref of [...parseReferences(tMsg.inReplyTo), ...parseReferences(tMsg.references)]) {
        const normRef = normalizeRfcId(ref);
        if (!normRef) continue;
        groupRefIds.push(normRef);
        for (const tid of rfcMap.get(normRef) ?? []) matchedThreadIds.add(tid);
      }

      const subjKey = normalizeSubjectKey(tMsg.subject);
      if (subjKey) {
        groupSubjKeys.push(subjKey);
        for (const tid of subjMap.get(subjKey) ?? []) matchedThreadIds.add(tid);
      }
    }

    let targetThreadId = group.threadId;
    if (matchedThreadIds.size > 0) {
      const candidates = [...matchedThreadIds];
      candidates.sort((a, b) => {
        const aIsImapThread = a.startsWith("imap-thread-") ? 0 : 1;
        const bIsImapThread = b.startsWith("imap-thread-") ? 0 : 1;
        if (aIsImapThread !== bIsImapThread) return aIsImapThread - bIsImapThread;
        const aDate = earliestDateByThread.get(a) ?? Number.POSITIVE_INFINITY;
        const bDate = earliestDateByThread.get(b) ?? Number.POSITIVE_INFINITY;
        if (aDate !== bDate) return aDate - bDate;
        return a.localeCompare(b);
      });
      targetThreadId = candidates[0]!;

      for (const otherTid of candidates.slice(1)) {
        await mergeDbThreadIntoTarget(otherTid, targetThreadId, scope);
      }
    }

    // Register this group's IDs/subject in the in-memory indices so subsequent
    // groups in the same batch (e.g. Sent following Inbox) coalesce cleanly.
    for (const ownId of groupOwnIds) addToIndex(rfcMap, ownId, targetThreadId);
    for (const refId of groupRefIds) addToIndex(refMap, refId, targetThreadId);
    for (const subjKey of groupSubjKeys) addToIndex(subjMap, subjKey, targetThreadId);
    if (Number.isFinite(groupEarliestDate)) {
      const prev = earliestDateByThread.get(targetThreadId);
      if (prev === undefined || groupEarliestDate < prev) {
        earliestDateByThread.set(targetThreadId, groupEarliestDate);
      }
    }

    const existing = coalesced.get(targetThreadId);
    if (existing) {
      const mergedIds = new Set([...existing.messageIds, ...group.messageIds]);
      existing.messageIds = [...mergedIds];
    } else {
      coalesced.set(targetThreadId, {
        threadId: targetThreadId,
        messageIds: [...group.messageIds],
      });
    }
  }

  return [...coalesced.values()];
}

/**
 * Scan already-stored IMAP threads in SQLite and merge any same-scope threads
 * (excluding `split-*` user-split threads) that belong together by RFC
 * `Message-ID` / `In-Reply-To` / `References` or normalized subject.
 * Returns the number of secondary threads merged.
 */
export async function healExistingImapThreadsInDb(
  accountId: string,
): Promise<number> {
  const db = await tryGetDb();
  if (!db) return 0;

  let existingRows: ExistingMsgRow[];
  try {
    existingRows = await db.select<ExistingMsgRow[]>(
      `SELECT
         m.id,
         m.thread_id,
         m.message_id_header,
         m.in_reply_to_header,
         m.references_header,
         m.subject,
         m.date,
         COALESCE(
           (SELECT GROUP_CONCAT(tl.label_id, ',')
            FROM thread_labels tl
            WHERE tl.account_id = m.account_id AND tl.thread_id = m.thread_id),
           ''
         ) AS label_ids_csv
       FROM messages m
       WHERE m.account_id = $1
         AND m.thread_id NOT LIKE 'split-%'`,
      [accountId],
    );
  } catch {
    return 0;
  }

  if (existingRows.length <= 1) return 0;

  let mergedCount = 0;

  const byScope = new Map<ThreadScope, ExistingMsgRow[]>();
  for (const row of existingRows) {
    const labels = row.label_ids_csv ? row.label_ids_csv.split(",").filter(Boolean) : [];
    const scope = getScopeFromThreadAndLabels(row.thread_id, labels);
    let list = byScope.get(scope);
    if (!list) {
      list = [];
      byScope.set(scope, list);
    }
    list.push(row);
  }

  for (const [scope, rows] of byScope) {
    const parent = new Map<string, string>();
    const earliestDate = new Map<string, number>();

    const find = (x: string): string => {
      let cur = x;
      while (parent.get(cur) !== cur) {
        const p = parent.get(cur)!;
        parent.set(cur, parent.get(p) ?? p);
        cur = p;
      }
      return cur;
    };

    const union = (a: string, b: string) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) {
        parent.set(rb, ra);
      }
    };

    for (const row of rows) {
      if (!parent.has(row.thread_id)) parent.set(row.thread_id, row.thread_id);
      const rowDateMs = row.date > 100_000_000_000 ? row.date : row.date * 1000;
      const prev = earliestDate.get(row.thread_id);
      if (prev === undefined || (rowDateMs > 0 && rowDateMs < prev)) {
        earliestDate.set(row.thread_id, rowDateMs);
      }
    }

    if (parent.size <= 1) continue;

    const ownerByRfcId = new Map<string, string>();
    const ownerBySubj = new Map<string, string>();

    for (const row of rows) {
      const linkToOwner = (map: Map<string, string>, key: string | null) => {
        if (!key) return;
        const owner = map.get(key);
        if (owner) {
          union(owner, row.thread_id);
        } else {
          map.set(key, row.thread_id);
        }
      };

      linkToOwner(ownerByRfcId, normalizeRfcId(row.message_id_header));
      for (const ref of parseReferences(row.in_reply_to_header)) {
        linkToOwner(ownerByRfcId, normalizeRfcId(ref));
      }
      for (const ref of parseReferences(row.references_header)) {
        linkToOwner(ownerByRfcId, normalizeRfcId(ref));
      }
      linkToOwner(ownerBySubj, normalizeSubjectKey(row.subject));
    }

    const components = new Map<string, string[]>();
    for (const tid of parent.keys()) {
      const root = find(tid);
      let comp = components.get(root);
      if (!comp) {
        comp = [];
        components.set(root, comp);
      }
      comp.push(tid);
    }

    for (const comp of components.values()) {
      if (comp.length <= 1) continue;

      comp.sort((a, b) => {
        const aIsImapThread = a.startsWith("imap-thread-") ? 0 : 1;
        const bIsImapThread = b.startsWith("imap-thread-") ? 0 : 1;
        if (aIsImapThread !== bIsImapThread) return aIsImapThread - bIsImapThread;
        const aDate = earliestDate.get(a) ?? Number.POSITIVE_INFINITY;
        const bDate = earliestDate.get(b) ?? Number.POSITIVE_INFINITY;
        if (aDate !== bDate) return aDate - bDate;
        return a.localeCompare(b);
      });

      const targetThreadId = comp[0]!;

      for (const sourceThreadId of comp.slice(1)) {
        try {
          const ops = await getPendingOpsForResource(accountId, sourceThreadId);
          if (Array.isArray(ops) && ops.length > 0) continue;
        } catch {
          // ignore pending-ops lookup errors
        }

        const sourceLabels = (await getThreadLabelIds(accountId, sourceThreadId)) ?? [];
        const targetLabels = (await getThreadLabelIds(accountId, targetThreadId)) ?? [];

        await db.execute(
          "UPDATE messages SET thread_id = $1 WHERE account_id = $2 AND thread_id = $3",
          [targetThreadId, accountId, sourceThreadId],
        );

        const mergedLabels = new Set<string>(filterLabelsForScope(targetLabels, scope));
        for (const lid of filterLabelsForScope(sourceLabels, scope)) {
          mergedLabels.add(lid);
        }
        await setThreadLabels(accountId, targetThreadId, [...mergedLabels]);

        await db.execute(
          "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2",
          [accountId, sourceThreadId],
        );
        await deleteThreadIfEmpty(accountId, sourceThreadId);
        await recomputeThreadStats(accountId, targetThreadId);
        mergedCount++;
      }
    }
  }

  return mergedCount;
}
