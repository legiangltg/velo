import { getDb } from "./connection";
import { parseSearchQuery, hasSearchOperators } from "../search/searchParser";
import {
  buildSearchQuery,
  appendMessageDateFilterClauses,
  type SearchDateFilter,
} from "../search/searchQueryBuilder";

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
 * Full-text search across messages using FTS5.
 * Supports search operators: from:, to:, cc:, bcc:, subject:, has:attachment, is:unread, etc.
 */
export async function searchMessages(
  query: string,
  accountId?: string,
  limit = 50,
  dateFilter?: SearchDateFilter,
): Promise<SearchResult[]> {
  const db = await getDb();

  const ftsQuery = query.trim();
  if (!ftsQuery) return [];

  // Check if query contains search operators
  if (hasSearchOperators(ftsQuery)) {
    const parsed = parseSearchQuery(ftsQuery);
    // If we have no free text and no operators matched usefully, fall through
    if (parsed.freeText || parsed.from || parsed.to || parsed.cc || parsed.bcc ||
        parsed.subject || parsed.hasAttachment || parsed.isUnread || parsed.isRead ||
        parsed.isStarred || parsed.before !== undefined || parsed.after !== undefined ||
        parsed.label) {
      const { sql, params } = buildSearchQuery(parsed, accountId, limit, dateFilter);
      return db.select<SearchResult[]>(sql, params);
    }
  }

  // Fall through to standard FTS5 search
  const whereClauses = ["messages_fts MATCH $1"];
  const params: unknown[] = [ftsQuery];
  let paramIdx = 2;

  if (accountId) {
    whereClauses.push(`m.account_id = $${paramIdx}`);
    params.push(accountId);
    paramIdx++;
  }

  paramIdx = appendMessageDateFilterClauses(dateFilter, whereClauses, params, paramIdx);
  params.push(limit);

  return db.select<SearchResult[]>(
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
}
