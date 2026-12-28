import { escapeHtml } from "@/utils/sanitize";

export interface CollapseQuotesOptions {
  showLabel: string;
  hideLabel: string;
  expandedIndices?: Set<number>;
}

const PLAIN_PRE_STYLE = "white-space: pre-wrap; font-family: inherit;";
const PLAIN_SEGMENT_PRE_STYLE = "white-space: pre-wrap; font-family: inherit; margin: 0;";

/**
 * Convert plain-text email body into HTML, wrapping contiguous `>`-quoted
 * line blocks in `<blockquote>` elements so they can be collapsed uniformly
 * alongside HTML quotes.
 */
export function formatPlainTextWithQuotes(text: string): string {
  const lines = text.split(/\r?\n/);
  const hasQuotedLine = lines.some((line) => /^\s*>/.test(line));
  if (!hasQuotedLine) {
    return `<pre style="${PLAIN_PRE_STYLE}">${escapeHtml(text)}</pre>`;
  }

  const segments: Array<{ quoted: boolean; lines: string[] }> = [];
  for (const line of lines) {
    const quoted = /^\s*>/.test(line);
    const last = segments[segments.length - 1];
    if (last && last.quoted === quoted) {
      last.lines.push(line);
    } else {
      segments.push({ quoted, lines: [line] });
    }
  }

  const parts: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (seg.quoted) {
      parts.push(
        `<blockquote class="velo-plaintext-quote"><pre style="${PLAIN_SEGMENT_PRE_STYLE}">${escapeHtml(seg.lines.join("\n"))}</pre></blockquote>`,
      );
      continue;
    }

    // Trim at most one leading blank line immediately after a quote block so
    // the quote container's margin does not double up with a blank <pre> line.
    let segLines = seg.lines;
    const prevWasQuoted = i > 0 && segments[i - 1]?.quoted;
    if (prevWasQuoted && segLines.length > 0 && segLines[0] === "") {
      segLines = segLines.slice(1);
    }
    if (segLines.length === 0 || segLines.every((l) => l === "")) {
      continue;
    }
    parts.push(`<pre style="${PLAIN_SEGMENT_PRE_STYLE}">${escapeHtml(segLines.join("\n"))}</pre>`);
  }

  return parts.join("");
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

function hasMeaningfulContent(el: Element): boolean {
  if ((el.textContent ?? "").trim().length > 0) return true;
  return el.querySelector("img, table, video, audio, svg, hr") !== null;
}

function isAttributionSibling(el: Element): boolean {
  if (el.classList.contains("gmail_attr")) return true;
  if (el.tagName === "BR") return true;
  return (el.textContent ?? "").trim().length === 0;
}

/**
 * Determine whether a direct `<blockquote>` child inside a quote container
 * (such as `<div class="gmail_quote">`) represents that container's own body
 * rather than a deeper nested quote, so we do not add two toggles for one quote.
 */
function isDirectBodyBlockquote(container: Element, child: Element): boolean {
  if (child.tagName !== "BLOCKQUOTE") return false;
  if (isQuoteContainerClass(child)) return true;

  for (const sibling of Array.from(container.children)) {
    if (sibling === child) return true;
    if (!isAttributionSibling(sibling)) return false;
  }
  return false;
}

function createQuoteWrapper(
  doc: Document,
  quoteEl: Element,
  quoteIndex: number,
  options: CollapseQuotesOptions,
): HTMLElement {
  const isExpanded = options.expandedIndices?.has(quoteIndex) ?? false;

  const container = doc.createElement("div");
  container.className = "velo-quote-container";
  container.dataset.veloQuoteIndex = String(quoteIndex);

  const button = doc.createElement("button");
  button.type = "button";
  button.className = "velo-quote-toggle";
  button.setAttribute("aria-expanded", String(isExpanded));
  button.title = isExpanded ? options.hideLabel : options.showLabel;

  const dots = doc.createElement("span");
  dots.className = "velo-quote-dots";
  dots.setAttribute("aria-hidden", "true");
  dots.textContent = "•••";

  const label = doc.createElement("span");
  label.className = "velo-quote-label";
  label.textContent = isExpanded ? options.hideLabel : options.showLabel;

  button.appendChild(dots);
  button.appendChild(label);

  const content = doc.createElement("div");
  content.className = "velo-quote-content";
  if (!isExpanded) {
    content.hidden = true;
  }

  container.appendChild(button);
  container.appendChild(content);

  quoteEl.parentNode?.replaceChild(container, quoteEl);
  content.appendChild(quoteEl);

  return container;
}

/**
 * Wrap quote elements (`<blockquote>`, `.gmail_quote`, `.yahoo_quoted`,
 * `.protonmail_quote`) inside `root` in collapsible containers that start
 * collapsed by default (unless their index is present in `expandedIndices`).
 * Returns the number of quote blocks wrapped.
 */
export function collapseQuotesInElement(
  root: HTMLElement,
  options: CollapseQuotesOptions,
): number {
  const doc = root.ownerDocument;
  let nextIndex = 0;

  const walk = (parent: Element, parentContainer: Element | null) => {
    let skippedBodyForParent = false;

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
        isDirectBodyBlockquote(parentContainer, child)
      ) {
        skippedBodyForParent = true;
        walk(child, null);
        continue;
      }

      if (isQuoteElement(child)) {
        if (!hasMeaningfulContent(child)) {
          continue;
        }
        const quoteIndex = nextIndex++;
        createQuoteWrapper(doc, child, quoteIndex, options);
        const childIsWrapperContainer =
          child.tagName !== "BLOCKQUOTE" && isQuoteContainerClass(child);
        walk(child, childIsWrapperContainer ? child : null);
      } else {
        walk(child, null);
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
  const container = button.closest<HTMLElement>(".velo-quote-container");
  if (!container) return false;
  const content = container.querySelector<HTMLElement>(":scope > .velo-quote-content");
  if (!content) return false;

  const nextExpanded = button.getAttribute("aria-expanded") !== "true";
  button.setAttribute("aria-expanded", String(nextExpanded));
  button.title = nextExpanded ? options.hideLabel : options.showLabel;

  const labelEl = button.querySelector(".velo-quote-label");
  if (labelEl) {
    labelEl.textContent = nextExpanded ? options.hideLabel : options.showLabel;
  }
  content.hidden = !nextExpanded;

  const indexStr = container.dataset.veloQuoteIndex;
  if (indexStr !== undefined && options.expandedIndices) {
    const idx = Number(indexStr);
    if (!Number.isNaN(idx)) {
      if (nextExpanded) {
        options.expandedIndices.add(idx);
      } else {
        options.expandedIndices.delete(idx);
      }
    }
  }

  return nextExpanded;
}
