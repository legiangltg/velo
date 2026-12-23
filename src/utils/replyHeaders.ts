import { getMessageById } from "@/services/db/messages";
import { parseReferences } from "@/services/threading/threadBuilder";

export interface ReplyHeaders {
  inReplyTo?: string;
  references?: string;
}

/**
 * Format a raw RFC 2822 Message-ID into `<local@domain>` form.
 * Returns null for empty strings or internal DB/synthetic IDs so they
 * never leak into outgoing `In-Reply-To` or `References` headers.
 */
export function formatAngleBracketId(rawId: string | null | undefined): string | null {
  if (!rawId) return null;
  const trimmed = rawId.trim();
  if (!trimmed) return null;
  const bare = trimmed.replace(/^<|>$/g, "").trim();
  if (!bare || !bare.includes("@")) return null;
  if (/^(?:imap-|synthetic-)/i.test(bare)) return null;
  return `<${bare}>`;
}

/**
 * Build RFC 2822 `In-Reply-To` and `References` header values from the parent
 * message's stored `message_id_header` and `references_header`.
 */
export function buildReplyHeaderValues(
  msg?: {
    message_id_header?: string | null;
    references_header?: string | null;
  } | null,
): ReplyHeaders {
  const inReplyTo = formatAngleBracketId(msg?.message_id_header) ?? undefined;
  const refChain: string[] = [];
  const seenLower = new Set<string>();

  for (const ref of parseReferences(msg?.references_header ?? null)) {
    const formatted = formatAngleBracketId(ref);
    if (!formatted) continue;
    const key = formatted.toLowerCase();
    if (!seenLower.has(key)) {
      seenLower.add(key);
      refChain.push(formatted);
    }
  }

  if (inReplyTo) {
    const key = inReplyTo.toLowerCase();
    if (!seenLower.has(key)) {
      seenLower.add(key);
      refChain.push(inReplyTo);
    }
  }

  return {
    inReplyTo,
    references: refChain.length > 0 ? refChain.join(" ") : undefined,
  };
}

/**
 * Resolve true RFC 2822 `In-Reply-To` and `References` headers from a local DB
 * message ID (or a direct RFC Message-ID if already supplied).
 */
export async function resolveReplyHeaders(
  accountId: string,
  replyToDbMessageId?: string | null,
): Promise<ReplyHeaders> {
  if (!replyToDbMessageId) return {};

  try {
    if (typeof getMessageById === "function") {
      const parent = await getMessageById(accountId, replyToDbMessageId);
      if (parent && (parent.message_id_header || parent.references_header)) {
        return buildReplyHeaderValues(parent);
      }
    }
  } catch {
    // Non-fatal in mocked or partial DB contexts
  }

  const direct = formatAngleBracketId(replyToDbMessageId);
  if (direct) {
    return { inReplyTo: direct, references: direct };
  }

  return {};
}
