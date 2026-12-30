import { useRef, useCallback, useLayoutEffect, useMemo, useState, useEffect } from "react";
import { ImageOff } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { stripRemoteImages, hasBlockedImages } from "@/utils/imageBlocker";
import { addToAllowlist } from "@/services/db/imageAllowlist";
import { sanitizeHtml } from "@/utils/sanitize";
import {
  collapseQuotesInElement,
  formatPlainTextWithQuotes,
  toggleQuoteElement,
} from "@/utils/quoteCollapse";
import {
  collapseSignaturesInElement,
  toggleSignatureElement,
} from "@/utils/signatureCollapse";
import { syncCollapsibleOnBeforeMatch } from "@/utils/collapsibleBlock";
import { useUIStore } from "@/stores/uiStore";
import { dispatchTextSelection, dispatchClearTextSelection } from "@/components/ai/SelectionTranslator";
import type { DbAttachment } from "@/services/db/attachments";
import { resolveAttachmentPartId } from "@/utils/attachmentDownload";
import { useTranslation } from "@/i18n";

interface EmailRendererProps {
  html: string | null;
  text: string | null;
  blockImages?: boolean;
  senderAddress?: string | null;
  accountId?: string | null;
  senderAllowlisted?: boolean;
  messageId?: string | null;
  inlineAttachments?: DbAttachment[];
  onInteract?: () => void;
}

export function EmailRenderer({
  html,
  text,
  blockImages = false,
  senderAddress,
  accountId,
  senderAllowlisted = false,
  messageId,
  inlineAttachments,
  onInteract,
}: EmailRendererProps) {
  const { t } = useTranslation();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const rafRef = useRef<number>(0);
  const onInteractRef = useRef(onInteract);
  onInteractRef.current = onInteract;
  const [overrideShow, setOverrideShow] = useState(false);
  const [cidMap, setCidMap] = useState<Map<string, string>>(new Map());
  const expandedQuotesRef = useRef<Set<number>>(new Set());
  const expandedSignaturesRef = useRef<Set<number>>(new Set());
  const contentKey = `${messageId ?? ""}\0${html ?? ""}\0${text ?? ""}`;
  const prevContentKeyRef = useRef(contentKey);
  if (prevContentKeyRef.current !== contentKey) {
    prevContentKeyRef.current = contentKey;
    expandedQuotesRef.current = new Set();
    expandedSignaturesRef.current = new Set();
  }

  const showQuotedLabel = t("message.showQuoted");
  const hideQuotedLabel = t("message.hideQuoted");
  const showSignatureLabel = t("message.showSignature");
  const hideSignatureLabel = t("message.hideSignature");

  const theme = useUIStore((s) => s.theme);
  const autoCollapseQuotes = useUIStore((s) => s.autoCollapseQuotes ?? true);
  const autoCollapseSignatures = useUIStore((s) => s.autoCollapseSignatures ?? true);
  const isDark = theme === "dark"
    || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);

  const shouldBlock = blockImages && !senderAllowlisted && !overrideShow;

  // Resolve cid: references by fetching inline attachment data
  useEffect(() => {
    if (!accountId || !messageId || !inlineAttachments?.length) return;

    const cidAttachments = inlineAttachments.filter(
      (a) => Boolean(a.content_id && resolveAttachmentPartId(a)),
    );
    if (cidAttachments.length === 0) return;

    let cancelled = false;

    (async () => {
      try {
        const { fetchAttachmentBytes } = await import("@/utils/attachmentDownload");
        const resolved = new Map<string, string>();

        await Promise.all(
          cidAttachments.map(async (att) => {
            const partId = resolveAttachmentPartId(att);
            if (!partId || !att.content_id) return;
            try {
              const bytes = await fetchAttachmentBytes(
                accountId,
                messageId,
                partId,
              );
              let binary = "";
              for (let i = 0; i < bytes.length; i++) {
                binary += String.fromCharCode(bytes[i]!);
              }
              const base64 = btoa(binary);
              const normalizedCid = att.content_id.trim().replace(/^<|>$/g, "").toLowerCase();
              resolved.set(normalizedCid, `data:${att.mime_type ?? "image/png"};base64,${base64}`);
            } catch {
              // Skip individual failures
            }
          }),
        );

        if (!cancelled && resolved.size > 0) {
          setCidMap(resolved);
        }
      } catch {
        // Non-critical — images just won't render
      }
    })();

    return () => { cancelled = true; };
  }, [accountId, messageId, inlineAttachments]);

  // Sanitize once — reused by both content and blocked-image check
  const sanitizedBody = useMemo(() => {
    if (!html) return null;
    return sanitizeHtml(html);
  }, [html]);

  const isPlainText = !sanitizedBody;

  const bodyHtml = useMemo(() => {
    let body = sanitizedBody ?? formatPlainTextWithQuotes(text ?? "");

    if (shouldBlock && sanitizedBody) {
      body = stripRemoteImages(body);
    }

    // Replace cid: references with resolved data URIs
    if (cidMap.size > 0) {
      body = body.replace(
        /\bcid:([^"'\s)<>]+)/gi,
        (match, cidRef: string) =>
          cidMap.get(cidRef.trim().replace(/^<|>$/g, "").toLowerCase()) ?? match,
      );
    }

    return body;
  }, [sanitizedBody, text, shouldBlock, cidMap]);

  const blocked = useMemo(() => {
    if (!shouldBlock || !sanitizedBody) return false;
    return hasBlockedImages(stripRemoteImages(sanitizedBody));
  }, [shouldBlock, sanitizedBody]);

  // Write content directly into iframe document — synchronous, no srcDoc async parsing
  useLayoutEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;

    observerRef.current?.disconnect();

    const doc = iframe.contentDocument;
    if (!doc) return;

    doc.open();
    // Plain text: blend with app theme (dark text on light bg, light text on dark bg)
    // HTML emails: always render on a light background since senders design for white/light
    const plainTextDark = isDark && isPlainText;
    const htmlDark = isDark && !isPlainText;
    doc.write(`<!DOCTYPE html>
<html>
<head>
  <style>
    body {
      margin: 0;
      padding: 16px;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      font-size: 14px;
      line-height: 1.6;
      color: ${plainTextDark ? "#e5e7eb" : "#1f2937"};
      background: ${htmlDark ? "#f8f9fa" : plainTextDark ? "transparent" : "#ffffff"};
      word-wrap: break-word;
      overflow-wrap: break-word;
      overflow: hidden;
    }
    img { max-width: 100%; height: auto; }
    a { color: ${plainTextDark ? "#60a5fa" : "#3b82f6"}; }
    blockquote {
      border-left: 3px solid ${plainTextDark ? "#4b5563" : "#d1d5db"};
      margin: 8px 0;
      padding: 4px 12px;
      color: ${plainTextDark ? "#9ca3af" : "#6b7280"};
    }
    pre { overflow-x: auto; }
    table { max-width: 100%; }
    .velo-quote-container,
    .velo-signature-container {
      margin: 10px 0;
    }
    .velo-quote-toggle,
    .velo-signature-toggle {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 12px;
      font-family: inherit;
      font-size: 12px;
      line-height: 1.4;
      font-weight: 500;
      border-radius: 9999px;
      cursor: pointer;
      user-select: none;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
      transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
      background: ${plainTextDark ? "rgba(96, 165, 250, 0.12)" : "#f3f4f6"};
      color: ${plainTextDark ? "#bfdbfe" : "#374151"};
      border: 1px solid ${plainTextDark ? "rgba(96, 165, 250, 0.28)" : "#d1d5db"};
    }
    .velo-quote-toggle:hover,
    .velo-signature-toggle:hover {
      background: ${plainTextDark ? "rgba(96, 165, 250, 0.22)" : "#e5e7eb"};
      border-color: ${plainTextDark ? "rgba(96, 165, 250, 0.45)" : "#9ca3af"};
      color: ${plainTextDark ? "#ffffff" : "#111827"};
    }
    .velo-quote-toggle:focus-visible,
    .velo-signature-toggle:focus-visible {
      outline: 2px solid #3b82f6;
      outline-offset: 2px;
    }
    .velo-quote-dots,
    .velo-signature-icon {
      letter-spacing: 1px;
      font-size: 11px;
      opacity: 0.8;
    }
    .velo-quote-content,
    .velo-signature-content {
      margin-top: 6px;
    }
    .velo-quote-content[hidden],
    .velo-signature-content[hidden] {
      display: none !important;
    }
  </style>
</head>
<body>${bodyHtml}</body>
</html>`);
    doc.close();

    if (doc.body) {
      if (autoCollapseQuotes) {
        collapseQuotesInElement(doc.body, {
          showLabel: showQuotedLabel,
          hideLabel: hideQuotedLabel,
          expandedIndices: expandedQuotesRef.current,
        });
      }
      if (autoCollapseSignatures) {
        collapseSignaturesInElement(doc.body, {
          showLabel: showSignatureLabel,
          hideLabel: hideSignatureLabel,
          expandedIndices: expandedSignaturesRef.current,
        });
      }
    }

    // Calculate and set height synchronously before paint
    const applyHeight = () => {
      if (!doc.body) return;
      const prevHeight = iframe.style.height;
      iframe.style.height = "0px";
      const h = doc.body.scrollHeight;
      if (h > 0) {
        iframe.style.height = `${h}px`;
      } else {
        iframe.style.height = prevHeight;
      }
    };
    applyHeight();

    // Watch for dynamic changes (images loading, etc.) — batched with rAF
    const resizeObserver = new ResizeObserver(() => {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(applyHeight);
    });
    resizeObserver.observe(doc.body);
    observerRef.current = resizeObserver;

    // Handle quote toggles and open links in external browser via Tauri opener
    const handleClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const quoteToggle = target.closest<HTMLButtonElement>(".velo-quote-toggle");
      if (quoteToggle) {
        e.preventDefault();
        e.stopPropagation();
        toggleQuoteElement(quoteToggle, {
          showLabel: showQuotedLabel,
          hideLabel: hideQuotedLabel,
          expandedIndices: expandedQuotesRef.current,
        });
        applyHeight();
        return;
      }

      const signatureToggle = target.closest<HTMLButtonElement>(".velo-signature-toggle");
      if (signatureToggle) {
        e.preventDefault();
        e.stopPropagation();
        toggleSignatureElement(signatureToggle, {
          showLabel: showSignatureLabel,
          hideLabel: hideSignatureLabel,
          expandedIndices: expandedSignaturesRef.current,
        });
        applyHeight();
        return;
      }

      const anchor = target.closest("a");
      if (anchor?.href) {
        e.preventDefault();
        openUrl(anchor.href).catch((err) => {
          console.error("Failed to open link:", err);
        });
      }
    };
    // Forward text selection inside the email iframe to SelectionTranslator
    const checkIframeSelection = () => {
      const sel = doc.getSelection();
      const selected = sel?.toString().trim() ?? "";
      if (selected.length >= 2 && sel && sel.rangeCount > 0) {
        const rangeRect = sel.getRangeAt(0).getBoundingClientRect();
        const iframeRect = iframe.getBoundingClientRect();
        dispatchTextSelection({
          text: selected,
          x: iframeRect.left + rangeRect.left + rangeRect.width / 2,
          y: iframeRect.top + rangeRect.bottom + 8,
        });
      }
    };
    const handleMouseUp = () => setTimeout(checkIframeSelection, 15);
    const handleMouseDown = () => {
      dispatchClearTextSelection();
      onInteractRef.current?.();
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.shiftKey || (e.ctrlKey && e.key.toLowerCase() === "a")) {
        setTimeout(checkIframeSelection, 15);
      }
    };

    const handleBeforeMatch = (e: Event) => {
      const target = e.target as Element | null;
      if (!target) return;
      const matchedQuote = syncCollapsibleOnBeforeMatch(target, {
        containerClass: "velo-quote-container",
        toggleClass: "velo-quote-toggle",
        labelClass: "velo-quote-label",
        indexDatasetKey: "veloQuoteIndex",
        hideLabel: hideQuotedLabel,
        expandedIndices: expandedQuotesRef.current,
      });
      const matchedSig = syncCollapsibleOnBeforeMatch(target, {
        containerClass: "velo-signature-container",
        toggleClass: "velo-signature-toggle",
        labelClass: "velo-signature-label",
        indexDatasetKey: "veloSignatureIndex",
        hideLabel: hideSignatureLabel,
        expandedIndices: expandedSignaturesRef.current,
      });
      if (matchedQuote || matchedSig) {
        applyHeight();
      }
    };

    doc.addEventListener("click", handleClick);
    doc.addEventListener("beforematch", handleBeforeMatch, true);
    doc.addEventListener("mouseup", handleMouseUp);
    doc.addEventListener("mousedown", handleMouseDown);
    doc.addEventListener("keyup", handleKeyUp);

    return () => {
      doc.removeEventListener("click", handleClick);
      doc.removeEventListener("beforematch", handleBeforeMatch, true);
      doc.removeEventListener("mouseup", handleMouseUp);
      doc.removeEventListener("mousedown", handleMouseDown);
      doc.removeEventListener("keyup", handleKeyUp);
      observerRef.current?.disconnect();
      cancelAnimationFrame(rafRef.current);
    };
  }, [
    bodyHtml,
    isDark,
    isPlainText,
    autoCollapseQuotes,
    autoCollapseSignatures,
    showQuotedLabel,
    hideQuotedLabel,
    showSignatureLabel,
    hideSignatureLabel,
  ]);

  const handleLoadImages = useCallback(() => {
    setOverrideShow(true);
  }, []);

  const handleAlwaysLoad = useCallback(async () => {
    if (accountId && senderAddress) {
      await addToAllowlist(accountId, senderAddress);
    }
    setOverrideShow(true);
  }, [accountId, senderAddress]);

  return (
    <div>
      {blocked && (
        <div className="flex items-center gap-2 px-3 py-2 mb-2 text-xs bg-bg-tertiary rounded-md border border-border-secondary">
          <ImageOff size={14} className="text-text-tertiary shrink-0" />
          <span className="text-text-secondary">
            {t("message.imagesBlocked")}
          </span>
          <button
            onClick={handleLoadImages}
            className="text-accent hover:text-accent-hover font-medium"
          >
            {t("message.loadImages")}
          </button>
          {senderAddress && accountId && (
            <button
              onClick={handleAlwaysLoad}
              className="text-accent hover:text-accent-hover font-medium"
            >
              {t("message.alwaysAllowImages")}
            </button>
          )}
        </div>
      )}
      <iframe
        ref={iframeRef}
        sandbox="allow-same-origin"
        className={`w-full border-0 ${isDark && !isPlainText ? "rounded-md" : ""}`}
        style={{ overflow: "hidden" }}
        title="Email content"
      />
    </div>
  );
}

