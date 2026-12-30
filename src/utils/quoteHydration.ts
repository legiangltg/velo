import { getAttachmentsForMessage, type DbAttachment } from "@/services/db/attachments";
import { fetchAttachmentBytes, resolveAttachmentPartId } from "@/utils/attachmentDownload";
import { bytesToBase64 } from "@/utils/fileUtils";

export interface HydratedForwardAttachment {
  filename: string;
  mimeType: string;
  size: number;
  content: string;
  bytes: Uint8Array;
}

function normalizeCid(raw: string): string {
  return raw.trim().replace(/^<|>$/g, "").toLowerCase();
}

function collectReferencedCids(html: string | null | undefined): Set<string> {
  const cids = new Set<string>();
  if (!html) return cids;
  const regex = /\bcid:([^"'\s)<>]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    cids.add(normalizeCid(match[1]!));
  }
  return cids;
}

/**
 * Replace `cid:...` inline image URLs inside quoted/forwarded HTML with
 * base64 `data:` URIs fetched from the message's inline attachments so
 * TipTap displays them and `buildRawEmail` re-embeds them on send.
 */
export async function resolveCidImagesInHtml(
  accountId: string,
  messageId: string,
  html: string,
  prefetchedAttachments?: DbAttachment[],
): Promise<string> {
  if (!html || !/\bcid:/i.test(html)) return html;

  const attachments =
    prefetchedAttachments ??
    (await getAttachmentsForMessage(accountId, messageId).catch(() => []));
  if (attachments.length === 0) return html;

  const cidLookup = new Map<string, DbAttachment>();
  for (const att of attachments) {
    if (!att.content_id) continue;
    cidLookup.set(normalizeCid(att.content_id), att);
  }
  if (cidLookup.size === 0) return html;

  const referenced = collectReferencedCids(html);
  const resolvedDataUris = new Map<string, string>();

  await Promise.all(
    Array.from(referenced).map(async (cidKey) => {
      const att = cidLookup.get(cidKey);
      const partId = att ? resolveAttachmentPartId(att) ?? att.id : null;
      if (!att || !partId) return;
      try {
        const bytes = await fetchAttachmentBytes(accountId, messageId, partId);
        const mime = att.mime_type || "image/png";
        resolvedDataUris.set(cidKey, `data:${mime};base64,${bytesToBase64(bytes)}`);
      } catch {
        // Leave individual unresolved CID intact rather than failing the whole message
      }
    }),
  );

  if (resolvedDataUris.size === 0) return html;

  return html.replace(/\bcid:([^"'\s)<>]+)/gi, (match, cidRef: string) => {
    return resolvedDataUris.get(normalizeCid(cidRef)) ?? match;
  });
}

/**
 * Load non-inline file/image attachments from an original message so they are
 * included when forwarding.
 */
export async function loadForwardAttachments(
  accountId: string,
  messageId: string,
  bodyHtml?: string | null,
  prefetchedAttachments?: DbAttachment[],
): Promise<HydratedForwardAttachment[]> {
  const attachments =
    prefetchedAttachments ??
    (await getAttachmentsForMessage(accountId, messageId).catch(() => []));
  if (attachments.length === 0) return [];

  const referencedCids = collectReferencedCids(bodyHtml);
  const seen = new Set<string>();
  const candidates = attachments.filter((att) => {
    if (att.content_id && referencedCids.has(normalizeCid(att.content_id))) {
      return false;
    }
    if (att.is_inline && !att.filename) {
      return false;
    }
    const key = `${att.filename ?? ""}:${att.size ?? 0}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return Boolean(resolveAttachmentPartId(att) ?? att.id);
  });

  const hydrated: HydratedForwardAttachment[] = [];
  for (const att of candidates) {
    const partId = resolveAttachmentPartId(att) ?? att.id;
    if (!partId) continue;
    try {
      const bytes = await fetchAttachmentBytes(accountId, messageId, partId);
      hydrated.push({
        filename: att.filename || "attachment",
        mimeType: att.mime_type || "application/octet-stream",
        size: att.size ?? bytes.byteLength,
        content: bytesToBase64(bytes),
        bytes,
      });
    } catch {
      // Skip attachments that fail to fetch cleanly
    }
  }

  return hydrated;
}
