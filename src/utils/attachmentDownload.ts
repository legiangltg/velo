import { getEmailProvider } from "@/services/email/providerFactory";
import { cacheAttachment, loadCachedAttachment } from "@/services/attachments/cacheManager";
import { getDb } from "@/services/db/connection";
import { useUIStore } from "@/stores/uiStore";

/**
 * Decode URL-safe or standard base64 (with optional whitespace) into raw bytes.
 */
export function normalizeBase64ToBytes(raw: string): Uint8Array {
  const base64 = raw.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
  const binaryStr = atob(base64);
  const bytes = new Uint8Array(binaryStr.length);
  for (let i = 0; i < binaryStr.length; i++) {
    bytes[i] = binaryStr.charCodeAt(i);
  }
  return bytes;
}

/**
 * Fetch an email attachment from local offline cache first, or via the active
 * mail provider when online (and cache it locally for future offline access).
 */
export async function fetchAttachmentBytes(
  accountId: string,
  messageId: string,
  attachmentPartId: string,
): Promise<Uint8Array> {
  let cachedRow: { id: string; local_path: string | null } | null = null;
  try {
    const db = await getDb();
    const rows = await db.select<{ id: string; local_path: string | null }[]>(
      `SELECT id, local_path FROM attachments
       WHERE account_id = $1 AND message_id = $2
         AND (gmail_attachment_id = $3 OR imap_part_id = $3 OR id = $3)
       LIMIT 1`,
      [accountId, messageId, attachmentPartId],
    );
    cachedRow = rows[0] ?? null;
    if (cachedRow?.local_path) {
      const cached = await loadCachedAttachment(cachedRow.local_path);
      if (cached) {
        return cached;
      }
    }
  } catch {
    // DB or cache unavailable (e.g. unit test mocks) — fall through to provider fetch
  }

  const isOffline =
    (useUIStore as unknown as { getState?: () => { isOnline?: boolean } }).getState?.()?.isOnline === false;
  if (isOffline) {
    throw new Error("Offline mode: attachment is not available in local cache");
  }

  const provider = await getEmailProvider(accountId);
  const response = await provider.fetchAttachment(messageId, attachmentPartId);
  const bytes = normalizeBase64ToBytes(response.data);

  if (cachedRow?.id) {
    cacheAttachment(cachedRow.id, bytes).catch(() => {});
  }

  return bytes;
}

/**
 * Prompt the user for a destination path and write attachment bytes to disk.
 * Returns true if saved, false if the user cancelled the save dialog.
 */
export async function saveAttachmentBytes(
  bytes: Uint8Array,
  defaultFilename: string,
): Promise<boolean> {
  const [{ save }, { writeFile }] = await Promise.all([
    import("@tauri-apps/plugin-dialog"),
    import("@tauri-apps/plugin-fs"),
  ]);
  const filePath = await save({
    defaultPath: defaultFilename,
    filters: [{ name: "All Files", extensions: ["*"] }],
  });
  if (!filePath) return false;
  await writeFile(filePath, bytes);
  return true;
}

/**
 * Write attachment bytes to an app-managed temp directory and open with the OS default application.
 */
export async function openAttachmentBytesWithDefaultApp(
  bytes: Uint8Array,
  filename: string,
): Promise<string> {
  const safeName = (filename || "attachment").replace(/[\\/:*?"<>|]/g, "_") || "attachment";
  const [{ appDataDir, join }, { mkdir, writeFile, BaseDirectory }, { openPath }] = await Promise.all([
    import("@tauri-apps/api/path"),
    import("@tauri-apps/plugin-fs"),
    import("@tauri-apps/plugin-opener"),
  ]);

  try {
    await mkdir("shared_preview", { baseDir: BaseDirectory.AppData, recursive: true });
  } catch {
    // Directory may already exist
  }

  const relPath = await join("shared_preview", safeName);
  await writeFile(relPath, bytes, { baseDir: BaseDirectory.AppData });
  const baseDir = await appDataDir();
  const fullPath = await join(baseDir, "shared_preview", safeName);
  await openPath(fullPath);
  return fullPath;
}

export function resolveAttachmentPartId(att: {
  gmail_attachment_id?: string | null;
  imap_part_id?: string | null;
  local_path?: string | null;
  id?: string;
}): string | null {
  return att.gmail_attachment_id || att.imap_part_id || (att.local_path ? att.id ?? null : null);
}

/**
 * Prompt the user to choose a folder and download multiple attachments into it.
 * Deduplicates colliding filenames by appending " (1)", " (2)", etc.
 */
export async function saveMultipleAttachmentsToDirectory(
  accountId: string,
  messageId: string,
  items: {
    id?: string;
    gmail_attachment_id?: string | null;
    imap_part_id?: string | null;
    local_path?: string | null;
    filename: string | null;
  }[],
): Promise<{ savedCount: number; cancelled: boolean }> {
  const valid = items
    .map((att) => ({ att, partId: resolveAttachmentPartId(att) }))
    .filter((entry): entry is { att: (typeof items)[number]; partId: string } => Boolean(entry.partId));
  if (valid.length === 0) return { savedCount: 0, cancelled: false };

  const [{ open }, { writeFile }, { join }] = await Promise.all([
    import("@tauri-apps/plugin-dialog"),
    import("@tauri-apps/plugin-fs"),
    import("@tauri-apps/api/path"),
  ]);

  const selectedDir = await open({ directory: true, multiple: false });
  if (!selectedDir || Array.isArray(selectedDir)) {
    return { savedCount: 0, cancelled: true };
  }

  const usedNames = new Map<string, number>();
  let savedCount = 0;

  for (const { att, partId } of valid) {
    const rawName = (att.filename || "attachment").replace(/[\\/:*?"<>|]/g, "_") || "attachment";
    const dotIdx = rawName.lastIndexOf(".");
    const base = dotIdx > 0 ? rawName.slice(0, dotIdx) : rawName;
    const ext = dotIdx > 0 ? rawName.slice(dotIdx) : "";
    const count = usedNames.get(rawName.toLowerCase()) ?? 0;
    usedNames.set(rawName.toLowerCase(), count + 1);
    const finalName = count === 0 ? rawName : `${base} (${count})${ext}`;

    const bytes = await fetchAttachmentBytes(accountId, messageId, partId);
    const targetPath = await join(selectedDir, finalName);
    await writeFile(targetPath, bytes);
    savedCount += 1;
  }

  return { savedCount, cancelled: false };
}
