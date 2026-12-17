import { createBackgroundChecker, type BackgroundChecker } from "../backgroundCheckers";
import { getDb } from "../db/connection";
import { getSetting } from "../db/settings";
import { getEmailProvider } from "../email/providerFactory";
import { cacheAttachment } from "./cacheManager";
import { useUIStore } from "@/stores/uiStore";

const MAX_ATTACHMENT_SIZE = 5 * 1024 * 1024; // 5MB
const MAX_SYNC_ATTACHMENT_SIZE = 25 * 1024 * 1024; // 25MB per attachment during full sync caching
const RECENT_DAYS = 7;
const BATCH_LIMIT = 20;
const CACHE_CONCURRENCY = 3;

let checker: BackgroundChecker | null = null;

function decodeBase64ToBytes(raw: string): Uint8Array {
  const base64 = raw.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

async function getRemainingCacheBudget(
  db: Awaited<ReturnType<typeof getDb>>,
): Promise<number> {
  const sizeResult = await db.select<{ total: number | null }[]>(
    "SELECT SUM(cache_size) as total FROM attachments WHERE cached_at IS NOT NULL",
  );
  const currentCacheSize = sizeResult[0]?.total ?? 0;
  const maxCacheMb = parseInt((await getSetting("attachment_cache_max_mb")) ?? "500", 10);
  const maxCacheBytes = (Number.isNaN(maxCacheMb) ? 500 : maxCacheMb) * 1024 * 1024;
  return Math.max(0, maxCacheBytes - currentCacheSize);
}

/**
 * Download and locally cache uncached attachments for specific synced messages
 * (or for the entire account when `messageIds` is omitted) so offline mode and
 * email previews have full attachment payloads available.
 */
export async function cacheAttachmentsForMessages(
  accountId: string,
  messageIds?: string[],
): Promise<number> {
  if (!useUIStore.getState().isOnline) return 0;
  if (messageIds && messageIds.length === 0) return 0;

  let cachedCount = 0;
  try {
    const db = await getDb();
    let remainingBudget = await getRemainingCacheBudget(db);
    if (remainingBudget <= 0) return 0;

    interface CacheRow {
      id: string;
      message_id: string;
      account_id: string;
      size: number | null;
      gmail_attachment_id: string | null;
      imap_part_id: string | null;
    }

    const rows: CacheRow[] = [];
    if (messageIds && messageIds.length > 0) {
      for (let i = 0; i < messageIds.length; i += 200) {
        const chunk = messageIds.slice(i, i + 200);
        const placeholders = chunk.map((_, idx) => `$${idx + 3}`).join(", ");
        const partRows = await db.select<CacheRow[]>(
          `SELECT a.id, a.message_id, a.account_id, a.size, a.gmail_attachment_id, a.imap_part_id
           FROM attachments a
           WHERE a.account_id = $1
             AND a.cached_at IS NULL
             AND (a.size IS NULL OR a.size <= $2)
             AND a.message_id IN (${placeholders})`,
          [accountId, MAX_SYNC_ATTACHMENT_SIZE, ...chunk],
        );
        rows.push(...partRows);
      }
    } else {
      const partRows = await db.select<CacheRow[]>(
        `SELECT a.id, a.message_id, a.account_id, a.size, a.gmail_attachment_id, a.imap_part_id
         FROM attachments a
         INNER JOIN messages m ON m.account_id = a.account_id AND m.id = a.message_id
         WHERE a.account_id = $1
           AND a.cached_at IS NULL
           AND (a.size IS NULL OR a.size <= $2)
         ORDER BY m.date DESC
         LIMIT 200`,
        [accountId, MAX_SYNC_ATTACHMENT_SIZE],
      );
      rows.push(...partRows);
    }

    if (rows.length === 0) return 0;

    const provider = await getEmailProvider(accountId);
    let idx = 0;

    const worker = async () => {
      while (idx < rows.length) {
        if (!useUIStore.getState().isOnline) return;
        const att = rows[idx++];
        if (!att) return;
        if ((att.size ?? 0) > remainingBudget) continue;

        const attachmentId = att.gmail_attachment_id ?? att.imap_part_id;
        if (!attachmentId) continue;

        try {
          const result = await provider.fetchAttachment(att.message_id, attachmentId);
          const binary = decodeBase64ToBytes(result.data);
          if (binary.length > remainingBudget) continue;
          await cacheAttachment(att.id, binary);
          remainingBudget = Math.max(0, remainingBudget - binary.length);
          cachedCount++;
        } catch {
          // Best-effort — failed items remain uncached and can retry later
        }
      }
    };

    const workers = Array.from(
      { length: Math.min(CACHE_CONCURRENCY, rows.length) },
      () => worker(),
    );
    await Promise.all(workers);
  } catch {
    // DB or provider unavailable (e.g. unit tests)
  }
  return cachedCount;
}

async function preCacheRecent(): Promise<void> {
  // Skip if offline
  if (!useUIStore.getState().isOnline) return;

  const db = await getDb();

  // Get total cache size
  const sizeResult = await db.select<{ total: number | null }[]>(
    "SELECT SUM(cache_size) as total FROM attachments WHERE cached_at IS NOT NULL",
  );
  const currentCacheSize = sizeResult[0]?.total ?? 0;

  const maxCacheMb = parseInt((await getSetting("attachment_cache_max_mb")) ?? "500", 10);
  const maxCacheBytes = maxCacheMb * 1024 * 1024;

  if (currentCacheSize >= maxCacheBytes) return;

  // Find uncached small recent attachments
  const cutoff = Math.floor(Date.now() / 1000) - RECENT_DAYS * 24 * 60 * 60;
  const attachments = await db.select<{
    id: string;
    message_id: string;
    account_id: string;
    size: number;
    gmail_attachment_id: string | null;
    imap_part_id: string | null;
  }[]>(
    `SELECT a.id, a.message_id, a.account_id, a.size, a.gmail_attachment_id, a.imap_part_id
     FROM attachments a
     INNER JOIN messages m ON m.account_id = a.account_id AND m.id = a.message_id
     WHERE a.cached_at IS NULL
       AND a.is_inline = 0
       AND a.size IS NOT NULL AND a.size <= $1
       AND m.date >= $2
     ORDER BY m.date DESC
     LIMIT $3`,
    [MAX_ATTACHMENT_SIZE, cutoff, BATCH_LIMIT],
  );

  for (const att of attachments) {
    // Check cache limit
    if (currentCacheSize + (att.size ?? 0) > maxCacheBytes) break;

    try {
      const attachmentId = att.gmail_attachment_id ?? att.imap_part_id;
      if (!attachmentId) continue;

      const provider = await getEmailProvider(att.account_id);
      const result = await provider.fetchAttachment(att.message_id, attachmentId);

      const binary = decodeBase64ToBytes(result.data);
      await cacheAttachment(att.id, binary);
    } catch {
      // Silently skip — will retry next interval
    }
  }
}

export function startPreCacheManager(): void {
  if (checker) return;
  checker = createBackgroundChecker("AttachmentPreCache", preCacheRecent, 900_000);
  checker.start();
}

export function stopPreCacheManager(): void {
  checker?.stop();
  checker = null;
}
