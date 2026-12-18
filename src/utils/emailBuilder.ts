/**
 * Build an RFC 2822 email message and encode as base64url for the Gmail API.
 */
export interface EmailAttachment {
  filename: string;
  mimeType: string;
  content: string; // base64-encoded content
}

export interface EmailDraft {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  htmlBody: string;
  inReplyTo?: string;
  references?: string;
  threadId?: string;
  attachments?: EmailAttachment[];
}

function base64UrlEncode(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function normalizeCrlf(input: string): string {
  return input.replace(/\r\n|\r|\n/g, "\r\n");
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function htmlToPlainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\r\n")
    .replace(/<\/p>/gi, "\r\n\r\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

function buildAlternativePart(boundary: string, htmlBody: string): string[] {
  const textContent = htmlToPlainText(htmlBody);
  const lines: string[] = [];

  lines.push(`--${boundary}`);
  lines.push("Content-Type: text/plain; charset=UTF-8");
  lines.push("");
  lines.push(textContent);
  lines.push("");

  lines.push(`--${boundary}`);
  lines.push("Content-Type: text/html; charset=UTF-8");
  lines.push("");
  lines.push(htmlBody);
  lines.push("");

  lines.push(`--${boundary}--`);
  return lines;
}

interface InlineImage {
  cid: string;
  mimeType: string;
  base64: string;
}

/**
 * Extract base64 data URLs from HTML and replace with cid: references.
 * Returns the modified HTML and extracted inline images.
 */
function extractInlineImages(html: string): { html: string; images: InlineImage[] } {
  const images: InlineImage[] = [];
  const baseStamp = Date.now();
  const processed = html.replace(
    /<img([^>]*?)\ssrc\s*=\s*(?:"data:([^;"'\s]+)(?:;[^"']*?)?;base64,([^"]+)"|'data:([^;"'\s]+)(?:;[^"']*?)?;base64,([^']+)')([^>]*)>/gi,
    (
      _match,
      before: string,
      dMime: string | undefined,
      dData: string | undefined,
      sMime: string | undefined,
      sData: string | undefined,
      after: string,
    ) => {
      const mime = (dMime ?? sMime ?? "image/png").trim();
      const data = (dData ?? sData ?? "").replace(/\s+/g, "");
      const cid = `inline_${baseStamp}_${images.length}@velomail`;
      images.push({ cid, mimeType: mime, base64: data });
      return `<img${before} src="cid:${cid}"${after}>`;
    },
  );
  return { html: processed, images };
}

/**
 * Generate a unique Message-ID for outgoing emails.
 */
function generateMessageId(from: string): string {
  const timestamp = Date.now();
  const random = Math.random().toString(36).slice(2, 10);
  const domain = from.includes("@") ? from.split("@")[1] : "velomail.local";
  return `<${timestamp}.${random}@${domain}>`;
}

export function buildRawEmail(draft: EmailDraft): string {
  const from = sanitizeHeaderValue(draft.from);
  const messageId = generateMessageId(from);
  const lines: string[] = [
    `From: ${from}`,
    `To: ${draft.to.map(sanitizeHeaderValue).join(", ")}`,
  ];

  if (draft.cc && draft.cc.length > 0) {
    lines.push(`Cc: ${draft.cc.map(sanitizeHeaderValue).join(", ")}`);
  }
  if (draft.bcc && draft.bcc.length > 0) {
    lines.push(`Bcc: ${draft.bcc.map(sanitizeHeaderValue).join(", ")}`);
  }

  lines.push(`Date: ${new Date().toUTCString()}`);
  lines.push(`Message-ID: ${messageId}`);
  lines.push(`Subject: ${sanitizeHeaderValue(draft.subject)}`);
  lines.push(`MIME-Version: 1.0`);

  if (draft.inReplyTo) {
    lines.push(`In-Reply-To: ${sanitizeHeaderValue(draft.inReplyTo)}`);
  }
  if (draft.references) {
    lines.push(`References: ${sanitizeHeaderValue(draft.references)}`);
  }

  const { html: processedHtml, images: inlineImages } = extractInlineImages(draft.htmlBody);
  const hasAttachments = draft.attachments && draft.attachments.length > 0;
  const hasInlineImages = inlineImages.length > 0;

  if (hasAttachments || hasInlineImages) {
    const mixedBoundary = `----=_Mixed_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const relatedBoundary = `----=_Related_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const altBoundary = `----=_Alt_${Date.now()}_${Math.random().toString(36).slice(2)}`;

    if (hasAttachments) {
      lines.push(`Content-Type: multipart/mixed; boundary="${mixedBoundary}"`);
      lines.push("");

      lines.push(`--${mixedBoundary}`);
    }

    if (hasInlineImages) {
      lines.push(`Content-Type: multipart/related; boundary="${relatedBoundary}"`);
      lines.push("");

      lines.push(`--${relatedBoundary}`);
      lines.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
      lines.push("");
      lines.push(...buildAlternativePart(altBoundary, processedHtml));
      lines.push("");

      // Inline image parts
      for (const img of inlineImages) {
        lines.push(`--${relatedBoundary}`);
        lines.push(`Content-Type: ${sanitizeHeaderValue(img.mimeType)}`);
        lines.push("Content-Transfer-Encoding: base64");
        lines.push(`Content-ID: <${img.cid}>`);
        lines.push("Content-Disposition: inline");
        lines.push("");
        const cleanBase64 = img.base64.replace(/\s+/g, "");
        for (let i = 0; i < cleanBase64.length; i += 76) {
          lines.push(cleanBase64.slice(i, i + 76));
        }
        lines.push("");
      }
      lines.push(`--${relatedBoundary}--`);
    } else {
      // No inline images, just alternative
      lines.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
      lines.push("");
      lines.push(...buildAlternativePart(altBoundary, processedHtml));
    }

    if (hasAttachments) {
      lines.push("");
      // Attachment parts
      for (const att of draft.attachments!) {
        const cleanFilename = sanitizeHeaderValue(att.filename).replace(/"/g, "'");
        lines.push(`--${mixedBoundary}`);
        lines.push(`Content-Type: ${sanitizeHeaderValue(att.mimeType)}; name="${cleanFilename}"`);
        lines.push("Content-Transfer-Encoding: base64");
        lines.push(`Content-Disposition: attachment; filename="${cleanFilename}"`);
        lines.push("");
        const raw = att.content.replace(/\s+/g, "");
        for (let i = 0; i < raw.length; i += 76) {
          lines.push(raw.slice(i, i + 76));
        }
        lines.push("");
      }
      lines.push(`--${mixedBoundary}--`);
    }
  } else {
    const altBoundary = `----=_Part_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    lines.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
    lines.push("");
    lines.push(...buildAlternativePart(altBoundary, processedHtml));
  }

  return base64UrlEncode(normalizeCrlf(lines.join("\r\n")));
}
