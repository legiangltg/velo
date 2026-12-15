export const MIN_COMPARE_THREADS = 2;
export const MAX_COMPARE_THREADS = 4;

export interface CompareWindowParams {
  accountId: string;
  threadIds: string[];
}

export function normalizeCompareThreadIds(threadIds: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of threadIds) {
    const trimmed = id.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= MAX_COMPARE_THREADS) break;
  }
  return result;
}

export function parseCompareParams(search: string): CompareWindowParams | null {
  const params = new URLSearchParams(search);
  const accountId = params.get("account")?.trim() ?? "";
  const rawCompare = params.get("compare") ?? "";
  if (!accountId || !rawCompare) return null;

  const threadIds = normalizeCompareThreadIds(rawCompare.split(","));
  if (threadIds.length < MIN_COMPARE_THREADS) return null;

  return { accountId, threadIds };
}

export function getCompareWindowSize(columnCount: number): { width: number; height: number } {
  if (columnCount >= 4) return { width: 1600, height: 860 };
  if (columnCount === 3) return { width: 1440, height: 840 };
  return { width: 1200, height: 820 };
}

export function buildCompareWindowLabel(accountId: string, threadIds: string[]): string {
  const raw = `${accountId}:${threadIds.join(",")}`;
  let hash = 0;
  for (let i = 0; i < raw.length; i++) {
    hash = ((hash << 5) - hash + raw.charCodeAt(i)) | 0;
  }
  const hex = (hash >>> 0).toString(16).padStart(8, "0");
  return `compare-${threadIds.length}-${hex}`;
}

export async function openCompareWindow(
  accountId: string,
  threadIds: string[],
  title?: string,
): Promise<boolean> {
  const normalized = normalizeCompareThreadIds(threadIds);
  if (normalized.length < MIN_COMPARE_THREADS) {
    return false;
  }

  try {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const windowLabel = buildCompareWindowLabel(accountId, normalized);
    const existing = await WebviewWindow.getByLabel(windowLabel);
    if (existing) {
      await existing.setFocus();
      return true;
    }

    const url = `index.html?compare=${encodeURIComponent(normalized.join(","))}&account=${encodeURIComponent(accountId)}`;
    const { width, height } = getCompareWindowSize(normalized.length);

    const win = new WebviewWindow(windowLabel, {
      url,
      title: title ?? `Compare (${normalized.length})`,
      width,
      height,
      center: true,
      dragDropEnabled: false,
    });

    win.once("tauri://error", (e) => {
      console.error("Failed to create compare window:", e);
    });
    return true;
  } catch (err) {
    console.error("Failed to open compare window:", err);
    return false;
  }
}
