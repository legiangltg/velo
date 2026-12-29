import { escapeHtml } from "@/utils/sanitize";
import {
  createCollapsibleWrapper,
  hasMeaningfulElementContent,
  toggleCollapsibleWrapper,
} from "@/utils/collapsibleBlock";
import {
  COMPANY_LINE_RE,
  CONTACT_FIELD_RE,
  DISCLAIMER_RE,
  MAX_FALLBACK_SIGNATURE_CHARS,
  MAX_FALLBACK_SIGNATURE_LINES,
  MOBILE_SIGNATURE_RE,
  QUOTE_ATTRIBUTION_LINE_RE,
  SIGNATURE_DELIMITER_LINE_RE,
  SIGN_OFF_RE,
  findSignatureStartLineIndex,
} from "@/utils/signatureCollapse";

export interface CollapseQuotesOptions {
  showLabel: string;
  hideLabel: string;
  expandedIndices?: Set<number>;
}

const PLAIN_PRE_STYLE = "white-space: pre-wrap; font-family: inherit;";
const PLAIN_SEGMENT_PRE_STYLE = "white-space: pre-wrap; font-family: inherit; margin: 0;";

function toBlockConfig(options: CollapseQuotesOptions) {
  return {
    containerClass: "velo-quote-container",
    toggleClass: "velo-quote-toggle",
    contentClass: "velo-quote-content",
    iconClass: "velo-quote-dots",
    iconText: "•••",
    labelClass: "velo-quote-label",
    indexDatasetKey: "veloQuoteIndex" as const,
    showLabel: options.showLabel,
    hideLabel: options.hideLabel,
    expandedIndices: options.expandedIndices,
  };
}

interface PlainTextNode {
  depth: number;
  items: Array<
    | { kind: "lines"; lines: string[] }
    | { kind: "quote"; node: PlainTextNode }
  >;
}

function getPlainTextQuoteDepth(line: string): number {
  const match = line.match(/^(\s*(?:>\s*)+)/);
  if (!match?.[1]) return 0;
  let count = 0;
  for (const ch of match[1]) {
    if (ch === ">") count++;
  }
  return count;
}

function pruneEmptyPlainTextShells(node: PlainTextNode): PlainTextNode {
  const prunedItems: PlainTextNode["items"] = [];
  for (const item of node.items) {
    if (item.kind === "lines") {
      prunedItems.push(item);
      continue;
    }

    const child = pruneEmptyPlainTextShells(item.node);
    const nonEmptyItems = child.items.filter(
      (sub) => sub.kind === "quote" || sub.lines.some((l) => l.trim().length > 0),
    );
    if (nonEmptyItems.length === 1 && nonEmptyItems[0]?.kind === "quote") {
      prunedItems.push(nonEmptyItems[0]);
    } else if (nonEmptyItems.length > 0) {
      prunedItems.push({ kind: "quote", node: child });
    }
  }

  return { depth: node.depth, items: prunedItems };
}

function trimTrailingBlankLines(lines: string[]): string[] {
  let end = lines.length;
  while (end > 0 && lines[end - 1]?.trim().length === 0) {
    end--;
  }
  return lines.slice(0, end);
}

function buildSplitSignatureHtml(
  beforeLines: string[],
  sigLines: string[],
  attributionLines: string[],
): string {
  const chunks: string[] = [];
  if (beforeLines.some((l) => l.trim().length > 0)) {
    chunks.push(`<pre style="${PLAIN_SEGMENT_PRE_STYLE}">${escapeHtml(beforeLines.join("\n"))}</pre>`);
  }
  chunks.push(
    `<div class="velo-signature"><pre style="${PLAIN_SEGMENT_PRE_STYLE}">${escapeHtml(sigLines.join("\n"))}</pre></div>`,
  );
  if (attributionLines.some((l) => l.trim().length > 0)) {
    chunks.push(
      `<pre style="${PLAIN_SEGMENT_PRE_STYLE}">${escapeHtml(attributionLines.join("\n"))}</pre>`,
    );
  }
  return chunks.join("");
}

function renderDepthZeroLinesWithSignature(
  segLines: string[],
  followedByQuote: boolean,
  hasPriorContent: boolean,
): { html: string; hasSignature: boolean } {
  let attributionStart = segLines.length;
  if (followedByQuote) {
    let idx = segLines.length - 1;
    while (idx >= 0 && segLines[idx]?.trim().length === 0) {
      idx--;
    }
    if (idx >= 0 && QUOTE_ATTRIBUTION_LINE_RE.test(segLines[idx]!)) {
      attributionStart = idx;
    }
  }

  const headLines = segLines.slice(0, attributionStart);
  const attributionLines = segLines.slice(attributionStart);

  // 1. Check standard RFC 3676 `-- ` / `--` signature delimiter
  for (let i = headLines.length - 1; i >= 0; i--) {
    if (!SIGNATURE_DELIMITER_LINE_RE.test(headLines[i]!)) continue;

    const beforeLines = trimTrailingBlankLines(headLines.slice(0, i));
    const sigLines = trimTrailingBlankLines(headLines.slice(i));
    const hasBodyBefore =
      hasPriorContent || beforeLines.some((l) => l.trim().length > 0);
    const sigContentLines = sigLines.slice(1).filter((l) => l.trim().length > 0);
    const sigText = sigLines.slice(1).join("\n").trim();

    if (
      hasBodyBefore &&
      sigContentLines.length > 0 &&
      sigContentLines.length <= MAX_FALLBACK_SIGNATURE_LINES &&
      sigText.length <= MAX_FALLBACK_SIGNATURE_CHARS
    ) {
      return {
        html: buildSplitSignatureHtml(beforeLines, sigLines, attributionLines),
        hasSignature: true,
      };
    }
  }

  // 2. Shared heuristic detector (sign-off, contact cluster, disclaimer, mobile)
  const logicalLines = headLines.map((line) => ({ text: line }));
  if (hasPriorContent) {
    logicalLines.unshift({ text: "__prior__" });
  }
  const detectedIdx = findSignatureStartLineIndex(logicalLines);
  if (detectedIdx !== null) {
    const startIdx = hasPriorContent ? detectedIdx - 1 : detectedIdx;
    if (startIdx >= 0 && startIdx < headLines.length) {
      const beforeLines = trimTrailingBlankLines(headLines.slice(0, startIdx));
      const sigLines = trimTrailingBlankLines(headLines.slice(startIdx));
      if (sigLines.some((l) => l.trim().length > 0)) {
        return {
          html: buildSplitSignatureHtml(beforeLines, sigLines, attributionLines),
          hasSignature: true,
        };
      }
    }
  }

  return {
    html: `<pre style="${PLAIN_SEGMENT_PRE_STYLE}">${escapeHtml(segLines.join("\n"))}</pre>`,
    hasSignature: false,
  };
}

function renderPlainTextNode(node: PlainTextNode): { html: string; hasQuoteOrSignature: boolean } {
  const parts: string[] = [];
  let hasQuoteOrSignature = false;
  let hasPriorContent = false;

  for (let i = 0; i < node.items.length; i++) {
    const item = node.items[i]!;
    if (item.kind === "quote") {
      hasQuoteOrSignature = true;
      const inner = renderPlainTextNode(item.node);
      parts.push(`<blockquote class="velo-plaintext-quote">${inner.html}</blockquote>`);
      hasPriorContent = true;
      continue;
    }

    // Trim at most one leading blank line immediately after a quote block so
    // the quote container's margin does not double up with a blank <pre> line.
    let segLines = item.lines;
    const prevWasQuoted = i > 0 && node.items[i - 1]?.kind === "quote";
    if (prevWasQuoted && segLines.length > 0 && segLines[0] === "") {
      segLines = segLines.slice(1);
    }
    if (segLines.length === 0 || segLines.every((l) => l === "")) {
      continue;
    }

    if (node.depth === 0) {
      const followedByQuote = i + 1 < node.items.length && node.items[i + 1]?.kind === "quote";
      const res = renderDepthZeroLinesWithSignature(segLines, followedByQuote, hasPriorContent);
      if (res.hasSignature) hasQuoteOrSignature = true;
      parts.push(res.html);
    } else {
      parts.push(`<pre style="${PLAIN_SEGMENT_PRE_STYLE}">${escapeHtml(segLines.join("\n"))}</pre>`);
    }
    hasPriorContent = true;
  }

  return { html: parts.join(""), hasQuoteOrSignature };
}

/**
 * Convert plain-text email body into HTML, nesting contiguous `>`, `>>`, `>>>`
 * quoted line blocks into nested `<blockquote>` elements and wrapping top-level
 * `-- ` or mobile signatures in `.velo-signature` containers.
 */
export function formatPlainTextWithQuotes(text: string): string {
  const lines = text.split(/\r?\n/);
  const hasQuotedLine = lines.some((line) => getPlainTextQuoteDepth(line) > 0);
  const hasSignatureCandidate = lines.some((line) => {
    const t = line.trim();
    return (
      SIGNATURE_DELIMITER_LINE_RE.test(line) ||
      MOBILE_SIGNATURE_RE.test(t) ||
      SIGN_OFF_RE.test(t) ||
      CONTACT_FIELD_RE.test(t) ||
      DISCLAIMER_RE.test(t) ||
      COMPANY_LINE_RE.test(t)
    );
  });
  if (!hasQuotedLine && !hasSignatureCandidate) {
    return `<pre style="${PLAIN_PRE_STYLE}">${escapeHtml(text)}</pre>`;
  }

  const root: PlainTextNode = { depth: 0, items: [] };
  const stack: PlainTextNode[] = [root];

  for (const line of lines) {
    const depth = getPlainTextQuoteDepth(line);

    while (stack.length > 1 && stack[stack.length - 1]!.depth > depth) {
      stack.pop();
    }
    while (stack[stack.length - 1]!.depth < depth) {
      const nextNode: PlainTextNode = {
        depth: stack[stack.length - 1]!.depth + 1,
        items: [],
      };
      stack[stack.length - 1]!.items.push({ kind: "quote", node: nextNode });
      stack.push(nextNode);
    }

    const current = stack[stack.length - 1]!;
    const lastItem = current.items[current.items.length - 1];
    if (lastItem?.kind === "lines") {
      lastItem.lines.push(line);
    } else {
      current.items.push({ kind: "lines", lines: [line] });
    }
  }

  const pruned = pruneEmptyPlainTextShells(root);
  const rendered = renderPlainTextNode(pruned);
  if (!rendered.html || !rendered.hasQuoteOrSignature) {
    return `<pre style="${PLAIN_PRE_STYLE}">${escapeHtml(text)}</pre>`;
  }
  return rendered.html;
}

function isQuoteContainerClass(el: Element): boolean {
  return (
    el.classList.contains("gmail_quote") ||
    el.classList.contains("gmail_quote_container") ||
    el.classList.contains("yahoo_quoted") ||
    el.classList.contains("protonmail_quote")
  );
}

function isQuoteElement(el: Element): boolean {
  return el.tagName === "BLOCKQUOTE" || isQuoteContainerClass(el);
}

function isAttributionSibling(el: Element): boolean {
  if (el.classList.contains("gmail_attr")) return true;
  if (el.tagName === "BR") return true;
  return (el.textContent ?? "").trim().length === 0;
}

function isDirectBodyBlockquote(parent: Element, child: Element): boolean {
  if (child.tagName !== "BLOCKQUOTE") return false;
  if (isQuoteContainerClass(child)) return true;

  for (const sibling of Array.from(parent.children)) {
    if (sibling === child) return true;
    if (!isAttributionSibling(sibling)) return false;
  }
  return false;
}

function isRedundantEmptyQuoteShell(el: Element): boolean {
  let innerQuoteCount = 0;

  const inspect = (node: Element): boolean => {
    for (const childNode of Array.from(node.childNodes)) {
      if (childNode.nodeType === 3) {
        if ((childNode.textContent ?? "").trim().length > 0) return false;
        continue;
      }
      if (childNode.nodeType !== 1) continue;

      const childEl = childNode as Element;
      if (isQuoteElement(childEl)) {
        if (hasMeaningfulElementContent(childEl)) {
          innerQuoteCount++;
          if (innerQuoteCount > 1) return false;
        }
        continue;
      }

      if (childEl.matches("img, table, video, audio, svg, hr")) {
        return false;
      }

      if (!inspect(childEl)) return false;
    }
    return true;
  };

  return inspect(el) && innerQuoteCount === 1;
}

/**
 * Wrap quote elements (`<blockquote>`, `.gmail_quote`, `.yahoo_quoted`,
 * `.protonmail_quote`) inside `root` in collapsible containers that start
 * collapsed by default (unless their index is present in `expandedIndices`).
 * Nested quote levels are wrapped independently so users can open one level
 * at a time. Returns the number of quote blocks wrapped.
 */
export function collapseQuotesInElement(
  root: HTMLElement,
  options: CollapseQuotesOptions,
): number {
  const doc = root.ownerDocument;
  const blockConfig = toBlockConfig(options);
  let nextIndex = 0;

  const walk = (parent: Element, parentContainer: Element | null) => {
    let skippedBodyForParent = false;
    let seenNonAttributionBefore = false;

    for (const child of Array.from(parent.children)) {
      if (
        child.classList.contains("velo-quote-container") ||
        child.classList.contains("velo-quote-toggle")
      ) {
        continue;
      }

      if (
        parentContainer &&
        !skippedBodyForParent &&
        isDirectBodyBlockquote(parent, child)
      ) {
        skippedBodyForParent = true;
        walk(child, null);
        continue;
      }

      if (isQuoteElement(child)) {
        if (!hasMeaningfulElementContent(child)) {
          continue;
        }
        if (isRedundantEmptyQuoteShell(child)) {
          walk(child, null);
          continue;
        }
        const quoteIndex = nextIndex++;
        createCollapsibleWrapper(doc, [child], quoteIndex, blockConfig);
        const childIsWrapperContainer =
          child.tagName !== "BLOCKQUOTE" && isQuoteContainerClass(child);
        walk(child, childIsWrapperContainer ? child : null);
      } else {
        const preserveParent =
          parentContainer &&
            !skippedBodyForParent &&
            !seenNonAttributionBefore &&
            child.tagName === "DIV"
            ? parentContainer
            : null;
        walk(child, preserveParent);
        if (!isAttributionSibling(child)) {
          seenNonAttributionBefore = true;
        }
      }
    }
  };

  walk(root, null);
  return nextIndex;
}

/**
 * Toggle the expanded/collapsed state of the quote controlled by `button`.
 * Returns the new expanded state (`true` if opened, `false` if closed).
 */
export function toggleQuoteElement(
  button: HTMLButtonElement,
  options: CollapseQuotesOptions,
): boolean {
  return toggleCollapsibleWrapper(button, toBlockConfig(options));
}
