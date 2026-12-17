import { getDb } from "./connection";
import { parseSearchQuery, hasSearchOperators } from "../search/searchParser";
import {
  buildSearchQuery,
  appendMessageDateFilterClauses,
  appendSearchScopeClauses,
  type SearchDateFilter,
} from "../search/searchQueryBuilder";
import type { ThreadReadFilter } from "./threads";

export const SEARCH_RESULT_LIMIT = 500;

export const SIDEBAR_LABEL_MAP: Record<string, string> = {
  inbox: "INBOX",
  starred: "STARRED",
  sent: "SENT",
  drafts: "DRAFT",
  trash: "TRASH",
  spam: "SPAM",
  snoozed: "SNOOZED",
  all: "",
};

/**
 * Resolve sidebar activeLabel to the corresponding SQLite label_id.
 * Returns "" for All Mail and smart folders (searches across all non-Trash/Spam mail).
 */
export function resolveSidebarLabelId(activeLabel: string): string {
  if (activeLabel.startsWith("smart-folder:")) return "";
  return SIDEBAR_LABEL_MAP[activeLabel] ?? activeLabel;
}

export interface SearchResult {
  message_id: string;
  account_id: string;
  thread_id: string;
  subject: string | null;
  from_name: string | null;
  from_address: string | null;
  snippet: string | null;
  date: number;
  rank: number;
}

/**
 * Escape tokens with punctuation/special characters so FTS5 MATCH doesn't throw syntax errors.
 */
export function buildSafeFtsQuery(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return "";
  // Preserve explicit user quotes when balanced
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed;
  }
  return trimmed
    .split(/\s+/)
    .filter(Boolean)
    .map((token) =>
      /[^\p{L}\p{N}_]/u.test(token) ? `"${token.replace(/"/g, '""')}"` : token,
    )
    .join(" ");
}

/**
 * Full-text search across messages using FTS5 plus LIKE fallback for HTML bodies and short queries.
 * Supports search operators: from:, to:, cc:, bcc:, subject:, body:, has:attachment, is:unread, etc.
 */
export async function searchMessages(
  query: string,
  accountId?: string,
  limit = 50,
  dateFilter?: SearchDateFilter,
  readFilter?: ThreadReadFilter,
  scopeLabelId?: string,
): Promise<SearchResult[]> {
  const db = await getDb();

  const ftsQuery = query.trim();
  if (!ftsQuery) return [];

  // Check if query contains search operators
  if (hasSearchOperators(ftsQuery)) {
    const parsed = parseSearchQuery(ftsQuery);
    // If we have no free text and no operators matched usefully, fall through
    if (parsed.freeText || parsed.from || parsed.to || parsed.cc || parsed.bcc ||
      parsed.subject || parsed.body || parsed.filename || parsed.hasAttachment || parsed.isUnread || parsed.isRead ||
      parsed.isStarred || parsed.before !== undefined || parsed.after !== undefined ||
      parsed.label) {
      const adjusted =
        readFilter === "unread" && !parsed.isRead
          ? { ...parsed, isUnread: true }
          : readFilter === "read" && !parsed.isUnread
            ? { ...parsed, isRead: true }
            : parsed;
      const safeAdjusted = adjusted.freeText
        ? { ...adjusted, freeText: buildSafeFtsQuery(adjusted.freeText) }
        : adjusted;
      const { sql, params } = buildSearchQuery(safeAdjusted, accountId, limit, dateFilter, 0, scopeLabelId);
      try {
        return await db.select<SearchResult[]>(sql, params);
      } catch (err) {
        // Fallback if FTS5 fails on combined operator + freeText (or short trigram)
        if (adjusted.freeText) {
          const fallbackParsed = {
            ...adjusted,
            freeText: "",
            body: adjusted.body ?? adjusted.freeText,
          };
          const fallback = buildSearchQuery(fallbackParsed, accountId, limit, dateFilter, 0, scopeLabelId);
          return db.select<SearchResult[]>(fallback.sql, fallback.params);
        }
        throw err;
      }
    }
  }

  // Standard FTS5 search for 3+ character queries
  let ftsHits: SearchResult[] = [];
  const safeFts = buildSafeFtsQuery(ftsQuery);
  if (ftsQuery.length >= 3 && safeFts) {
    const whereClauses = ["messages_fts MATCH $1"];
    const params: unknown[] = [safeFts];
    let paramIdx = 2;

    if (accountId) {
      whereClauses.push(`m.account_id = $${paramIdx}`);
      params.push(accountId);
      paramIdx++;
    }

    if (readFilter === "unread") {
      whereClauses.push("m.is_read = 0");
    } else if (readFilter === "read") {
      whereClauses.push("m.is_read = 1");
    }

    paramIdx = appendMessageDateFilterClauses(dateFilter, whereClauses, params, paramIdx);
    paramIdx = appendSearchScopeClauses(scopeLabelId, whereClauses, params, paramIdx);
    params.push(limit);

    try {
      ftsHits = await db.select<SearchResult[]>(
        `SELECT
          m.id as message_id,
          m.account_id,
          m.thread_id,
          m.subject,
          m.from_name,
          m.from_address,
          m.snippet,
          m.date,
          rank
        FROM messages_fts
        JOIN messages m ON m.rowid = messages_fts.rowid
        WHERE ${whereClauses.join(" AND ")}
        ORDER BY rank
        LIMIT $${paramIdx}`,
        params,
      );
    } catch {
      ftsHits = [];
    }
  }

  if (ftsHits.length >= limit) {
    return ftsHits;
  }

  // Supplement with LIKE search across subject, sender, snippet, body_text, AND body_html
  // (covers HTML-only messages, <3-char queries, and special-char tokens missed by trigram FTS5)
  const likeClauses = [
    "(m.subject LIKE '%' || $1 || '%' OR m.from_name LIKE '%' || $1 || '%' OR m.from_address LIKE '%' || $1 || '%' OR m.snippet LIKE '%' || $1 || '%' OR m.body_text LIKE '%' || $1 || '%' OR m.body_html LIKE '%' || $1 || '%')",
  ];
  const likeParams: unknown[] = [ftsQuery];
  let likeIdx = 2;

  if (accountId) {
    likeClauses.push(`m.account_id = $${likeIdx}`);
    likeParams.push(accountId);
    likeIdx++;
  }

  if (readFilter === "unread") {
    likeClauses.push("m.is_read = 0");
  } else if (readFilter === "read") {
    likeClauses.push("m.is_read = 1");
  }

  likeIdx = appendMessageDateFilterClauses(dateFilter, likeClauses, likeParams, likeIdx);
  likeIdx = appendSearchScopeClauses(scopeLabelId, likeClauses, likeParams, likeIdx);
  likeParams.push(limit);

  const likeHits = await db.select<SearchResult[]>(
    `SELECT
      m.id as message_id,
      m.account_id,
      m.thread_id,
      m.subject,
      m.from_name,
      m.from_address,
      m.snippet,
      m.date,
      0 as rank
    FROM messages m
    WHERE ${likeClauses.join(" AND ")}
    ORDER BY m.date DESC
    LIMIT $${likeIdx}`,
    likeParams,
  );

  if (ftsHits.length === 0) return likeHits;

  const seen = new Set(ftsHits.map((h) => h.message_id));
  const merged = [...ftsHits];
  for (const hit of likeHits) {
    if (!seen.has(hit.message_id)) {
      seen.add(hit.message_id);
      merged.push(hit);
      if (merged.length >= limit) break;
    }
  }
  return merged;
}
