import type { ParsedSearchQuery } from "./searchParser";

interface BuiltQuery {
  sql: string;
  params: unknown[];
}

/**
 * Build a parameterized SQL query from a parsed search query.
 * Returns { sql, params } for safe execution.
 */
export interface SearchDateFilter {
  year?: number | null;
  month?: number | null;
}

const DATE_MS_EXPR = "(CASE WHEN m.date > 100000000000 THEN m.date ELSE m.date * 1000 END)";

/**
 * Append SQLite year/month filter clauses for `m.date` (supports seconds and milliseconds).
 * Returns the next unused `$N` parameter index.
 */
export function appendMessageDateFilterClauses(
  dateFilter: SearchDateFilter | undefined,
  whereClauses: string[],
  params: unknown[],
  paramIdx: number,
): number {
  const year = dateFilter?.year ?? null;
  const month = dateFilter?.month ?? null;
  if (year === null && month === null) return paramIdx;

  if (year !== null && month !== null) {
    const startMs = new Date(year, month - 1, 1).getTime();
    const endMs = new Date(year, month, 1).getTime();
    whereClauses.push(`${DATE_MS_EXPR} >= $${paramIdx} AND ${DATE_MS_EXPR} < $${paramIdx + 1}`);
    params.push(startMs, endMs);
    return paramIdx + 2;
  }

  if (year !== null) {
    const startMs = new Date(year, 0, 1).getTime();
    const endMs = new Date(year + 1, 0, 1).getTime();
    whereClauses.push(`${DATE_MS_EXPR} >= $${paramIdx} AND ${DATE_MS_EXPR} < $${paramIdx + 1}`);
    params.push(startMs, endMs);
    return paramIdx + 2;
  }

  whereClauses.push(
    `CAST(strftime('%m', ${DATE_MS_EXPR} / 1000, 'unixepoch', 'localtime') AS INTEGER) = $${paramIdx}`,
  );
  params.push(month);
  return paramIdx + 1;
}

/**
 * Scope message search to a folder/label when searching inside a specific folder,
 * or exclude TRASH/SPAM when explicitly searching All Mail (scopeLabelId === "").
 */
export function appendSearchScopeClauses(
  scopeLabelId: string | undefined,
  whereClauses: string[],
  params: unknown[],
  paramIdx: number,
): number {
  if (scopeLabelId === undefined) return paramIdx;

  if (scopeLabelId === "") {
    whereClauses.push(
      `NOT EXISTS (SELECT 1 FROM thread_labels tl_s WHERE tl_s.account_id = m.account_id AND tl_s.thread_id = m.thread_id AND tl_s.label_id IN ('TRASH', 'SPAM'))`,
    );
    return paramIdx;
  }

  whereClauses.push(
    `EXISTS (SELECT 1 FROM thread_labels tl_s WHERE tl_s.account_id = m.account_id AND tl_s.thread_id = m.thread_id AND tl_s.label_id = $${paramIdx})`,
  );
  params.push(scopeLabelId);

  if (scopeLabelId === "SENT") {
    whereClauses.push(
      `(m.imap_folder IN (SELECT l.imap_folder_path FROM labels l WHERE l.account_id = m.account_id AND l.id = 'SENT' AND l.imap_folder_path IS NOT NULL) OR lower(coalesce(m.from_address, '')) = lower(coalesce((SELECT a.email FROM accounts a WHERE a.id = m.account_id LIMIT 1), '')) OR EXISTS (SELECT 1 FROM send_as_aliases sa WHERE sa.account_id = m.account_id AND lower(sa.email) = lower(coalesce(m.from_address, ''))))`,
    );
  }

  return paramIdx + 1;
}

export function buildSearchQuery(
  parsed: ParsedSearchQuery,
  accountId?: string,
  limit = 50,
  dateFilter?: SearchDateFilter,
  offset = 0,
  scopeLabelId?: string,
): BuiltQuery {
  const params: unknown[] = [];
  let paramIdx = 1;

  const whereClauses: string[] = [];
  let needsFts = false;

  // Base query - we'll add FTS join conditionally
  let fromClause = "FROM messages m";

  // Free text search via FTS5
  if (parsed.freeText) {
    needsFts = true;
    fromClause = "FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid";
    whereClauses.push(`messages_fts MATCH $${paramIdx}`);
    params.push(parsed.freeText);
    paramIdx++;
  }

  // Account filter
  if (accountId) {
    whereClauses.push(`m.account_id = $${paramIdx}`);
    params.push(accountId);
    paramIdx++;
  }

  // from: operator
  if (parsed.from) {
    whereClauses.push(`(m.from_address LIKE '%' || $${paramIdx} || '%' OR m.from_name LIKE '%' || $${paramIdx} || '%')`);
    params.push(parsed.from);
    paramIdx++;
  }

  // to: operator
  if (parsed.to) {
    whereClauses.push(`m.to_addresses LIKE '%' || $${paramIdx} || '%'`);
    params.push(parsed.to);
    paramIdx++;
  }

  // cc: operator
  if (parsed.cc) {
    whereClauses.push(`m.cc_addresses LIKE '%' || $${paramIdx} || '%'`);
    params.push(parsed.cc);
    paramIdx++;
  }

  // bcc: operator
  if (parsed.bcc) {
    whereClauses.push(`m.bcc_addresses LIKE '%' || $${paramIdx} || '%'`);
    params.push(parsed.bcc);
    paramIdx++;
  }

  // subject: operator
  if (parsed.subject) {
    whereClauses.push(`m.subject LIKE '%' || $${paramIdx} || '%'`);
    params.push(parsed.subject);
    paramIdx++;
  }

  // body: operator (searches both plain-text and HTML bodies)
  if (parsed.body) {
    whereClauses.push(
      `(m.body_text LIKE '%' || $${paramIdx} || '%' OR m.body_html LIKE '%' || $${paramIdx} || '%')`,
    );
    params.push(parsed.body);
    paramIdx++;
  }

  // has:attachment
  if (parsed.hasAttachment) {
    whereClauses.push(
      `EXISTS (SELECT 1 FROM attachments a WHERE a.account_id = m.account_id AND a.message_id = m.id)`,
    );
  }

  // filename: operator
  if (parsed.filename) {
    whereClauses.push(
      `EXISTS (SELECT 1 FROM attachments a WHERE a.account_id = m.account_id AND a.message_id = m.id AND a.filename LIKE '%' || $${paramIdx} || '%')`,
    );
    params.push(parsed.filename);
    paramIdx++;
  }

  // is:unread
  if (parsed.isUnread) {
    whereClauses.push(`m.is_read = 0`);
  }

  // is:read
  if (parsed.isRead) {
    whereClauses.push(`m.is_read = 1`);
  }

  // is:starred
  if (parsed.isStarred) {
    whereClauses.push(`m.is_starred = 1`);
  }

  const dateSecExpr = "(CASE WHEN m.date > 100000000000 THEN m.date / 1000 ELSE m.date END)";

  // before: date
  if (parsed.before !== undefined) {
    whereClauses.push(`${dateSecExpr} < $${paramIdx}`);
    params.push(parsed.before);
    paramIdx++;
  }

  // after: date
  if (parsed.after !== undefined) {
    whereClauses.push(`${dateSecExpr} > $${paramIdx}`);
    params.push(parsed.after);
    paramIdx++;
  }

  // Optional year / month filter (ms timestamps)
  paramIdx = appendMessageDateFilterClauses(dateFilter, whereClauses, params, paramIdx);

  // Optional folder / label scope (undefined = unscoped, "" = All Mail excluding TRASH/SPAM)
  paramIdx = appendSearchScopeClauses(scopeLabelId, whereClauses, params, paramIdx);

  // label: operator
  if (parsed.label) {
    whereClauses.push(
      `EXISTS (SELECT 1 FROM thread_labels tl JOIN labels l ON l.account_id = tl.account_id AND l.id = tl.label_id WHERE tl.account_id = m.account_id AND tl.thread_id = m.thread_id AND LOWER(l.name) = LOWER($${paramIdx}))`,
    );
    params.push(parsed.label);
    paramIdx++;
  }

  const whereStr = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";
  const orderBy = needsFts ? "ORDER BY rank" : "ORDER BY m.date DESC";

  params.push(limit);
  const limitParamIdx = paramIdx;
  let offsetClause = "";
  if (offset > 0) {
    paramIdx++;
    params.push(offset);
    offsetClause = `\n  OFFSET $${paramIdx}`;
  }

  const sql = `SELECT DISTINCT
    m.id as message_id,
    m.account_id,
    m.thread_id,
    m.subject,
    m.from_name,
    m.from_address,
    m.snippet,
    m.date,
    ${needsFts ? "rank" : "0 as rank"}
  ${fromClause}
  ${whereStr}
  ${orderBy}
  LIMIT $${limitParamIdx}${offsetClause}`;

  return { sql, params };
}
