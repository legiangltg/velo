/**
 * Normalize an email address for case-insensitive comparison.
 * Email addresses are case-insensitive per RFC 5321.
 */
export function normalizeEmail(email: string): string {
  return email.toLowerCase().trim();
}

/**
 * Extract the bare lowercase email address from a string such as
 * `"Jane Doe" <Jane@Example.com>` or `Jane@Example.com`.
 */
export function extractEmailAddress(raw: string): string {
  const trimmed = raw.trim();
  const angleMatch = /<([^<>]+)>/.exec(trimmed);
  return normalizeEmail(angleMatch ? angleMatch[1]! : trimmed);
}

/**
 * Split a comma-separated email address header while preserving commas
 * inside quoted display names (e.g. `"Doe, John" <john@example.com>`).
 */
export function splitAddressList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const items: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '"' && raw[i - 1] !== "\\") {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === "," && !inQuotes) {
      const trimmed = current.trim();
      if (trimmed) items.push(trimmed);
      current = "";
    } else {
      current += ch;
    }
  }

  const tail = current.trim();
  if (tail) items.push(tail);
  return items;
}

export interface ReplyAllRecipientsInput {
  replyTo?: string | null;
  toAddresses?: string | null;
  ccAddresses?: string | null;
  selfEmails?: Iterable<string | null | undefined>;
}

/**
 * Build deduplicated `to` and `cc` recipient lists for Reply All,
 * excluding any address belonging to the current user's account/aliases
 * (case-insensitively and regardless of display-name formatting).
 */
export function buildReplyAllRecipients({
  replyTo,
  toAddresses,
  ccAddresses,
  selfEmails = [],
}: ReplyAllRecipientsInput): { to: string[]; cc: string[] } {
  const selfSet = new Set<string>();
  for (const email of selfEmails) {
    if (!email) continue;
    const extracted = extractEmailAddress(email);
    if (extracted) selfSet.add(extracted);
  }

  const seenEmails = new Set<string>();
  const toList: string[] = [];
  const ccList: string[] = [];

  const addEntry = (raw: string, target: string[]) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const addr = extractEmailAddress(trimmed);
    if (!addr || selfSet.has(addr) || seenEmails.has(addr)) return;
    seenEmails.add(addr);
    target.push(trimmed);
  };

  for (const entry of splitAddressList(replyTo)) {
    addEntry(entry, toList);
  }
  for (const entry of splitAddressList(toAddresses)) {
    addEntry(entry, toList);
  }
  for (const entry of splitAddressList(ccAddresses)) {
    addEntry(entry, ccList);
  }

  // Fallback for self-sent notes to self with zero other recipients
  if (toList.length === 0 && ccList.length === 0 && replyTo) {
    const fallback = replyTo.trim();
    if (fallback) toList.push(fallback);
  }

  return { to: toList, cc: ccList };
}

/**
 * Strip any of the user's send-as alias emails from an existing recipient array,
 * returning the original list unchanged only if stripping would remove every single entry.
 */
export function excludeSelfFromAddressArray(
  addresses: string[],
  selfEmails: Iterable<string | null | undefined>,
): string[] {
  const selfSet = new Set<string>();
  for (const email of selfEmails) {
    if (!email) continue;
    const extracted = extractEmailAddress(email);
    if (extracted) selfSet.add(extracted);
  }
  if (selfSet.size === 0) return addresses;
  return addresses.filter((entry) => {
    const addr = extractEmailAddress(entry);
    return Boolean(addr) && !selfSet.has(addr);
  });
}

export interface RelatedContactTarget {
  email: string | null;
  name: string | null;
}

/**
 * Resolve the primary external contact for a message inside a thread.
 * When the message was sent by the current account (`selfEmail`), picks the
 * first non-self recipient from To / Cc / Bcc / Reply-To so the ContactSidebar
 * shows the related counterparty instead of the user's own account.
 */
export function resolveRelatedContactForMessage(
  msg: {
    from_address?: string | null;
    from_name?: string | null;
    to_addresses?: string | null;
    cc_addresses?: string | null;
    bcc_addresses?: string | null;
    reply_to?: string | null;
  } | null | undefined,
  selfEmail?: string | null,
): RelatedContactTarget {
  if (!msg) return { email: null, name: null };

  const selfNormalized = selfEmail ? extractEmailAddress(selfEmail) : "";
  const fromAddr = msg.from_address ? extractEmailAddress(msg.from_address) : "";
  const isFromSelf = Boolean(selfNormalized && fromAddr && fromAddr === selfNormalized);

  if (!isFromSelf && msg.from_address) {
    return { email: msg.from_address, name: msg.from_name ?? null };
  }

  for (const field of [msg.to_addresses, msg.cc_addresses, msg.bcc_addresses, msg.reply_to]) {
    for (const raw of splitAddressList(field)) {
      const addr = extractEmailAddress(raw);
      if (!addr) continue;
      if (selfNormalized && addr === selfNormalized) continue;
      const angleMatch = /^(.*?)\s*<[^<>]+>$/.exec(raw.trim());
      const displayName = angleMatch?.[1]?.replace(/^"|"$/g, "").trim() || null;
      return { email: addr, name: displayName };
    }
  }

  return {
    email: msg.from_address ?? null,
    name: msg.from_name ?? null,
  };
}
