import DOMPurify from "dompurify";

const SIGNATURE_ID_RE =
  /^(?:x_)?(?:Signature|ms-outlook-mobile-signature|MailSignature|gmail_signature)$/i;

let hooksRegistered = false;
function ensureSignatureHook() {
  if (hooksRegistered || typeof DOMPurify.addHook !== "function") return;
  hooksRegistered = true;
  DOMPurify.addHook("uponSanitizeAttribute", (node, data) => {
    if (
      data.attrName === "id" &&
      SIGNATURE_ID_RE.test(data.attrValue) &&
      "setAttribute" in node
    ) {
      (node as Element).setAttribute("data-velo-sig", "1");
    }
  });
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function sanitizeHtml(html: string): string {
  ensureSignatureHook();
  return DOMPurify.sanitize(html, {
    ALLOW_UNKNOWN_PROTOCOLS: false,
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form"],
    ALLOWED_ATTR: [
      "href", "src", "alt", "title", "width", "height", "class", "style",
      "target", "rel", "colspan", "rowspan", "cellpadding", "cellspacing",
      "border", "align", "valign", "bgcolor", "color", "dir", "lang",
      "data-blocked-src", "data-smartmail", "data-velo-sig",
    ],
  });
}
