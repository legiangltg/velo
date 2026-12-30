import {
  createCollapsibleWrapper,
  hasMeaningfulElementContent,
  toggleCollapsibleWrapper,
} from "@/utils/collapsibleBlock";

export interface CollapseSignaturesOptions {
  showLabel: string;
  hideLabel: string;
  expandedIndices?: Set<number>;
}

export interface LogicalLine {
  text: string;
  hasImage?: boolean;
  isTable?: boolean;
  isHr?: boolean;
  isHeavyBlock?: boolean;
}

export const SIGNATURE_DELIMITER_LINE_RE = /^--\s*$/;
export const MOBILE_SIGNATURE_RE =
  /^(?:Sent from (?:my )?(?:iPhone|iPad|iPod|Galaxy|Pixel|Android|Mail for Windows|Outlook|Yahoo Mail|Spark|Proton\s?Mail).*|Get Outlook for (?:iOS|Android).*|(?:Đã|Được) gửi từ (?:iPhone|iPad|Android|Outlook).*)$/i;
export const QUOTE_ATTRIBUTION_LINE_RE =
  /^(?:On .+ wrote:|Vào .+ đã viết:|Am .+ schrieb:|Le .+ a écrit\s*:|.+ <[^>]+> wrote:)\s*$/i;

export const SIGN_OFF_RE =
  /^(?:best\s+regards|kind\s+regards|warm\s+regards|regards|with\s+regards|best\s+wishes|best|thanks\s+and\s+regards|thank\s+you|many\s+thanks|thanks|sincerely(?:\s+yours)?|yours\s+(?:sincerely|truly|faithfully)|cheers|br|b\.r\.|trân\s+trọng(?:\s+cảm\s+ơn)?|xin\s+cảm\s+ơn|cảm\s+ơn|thân\s+ái|thân\s+mến|kính\s+chào|kính\s+thư|thân\s+chào)[.,!:\s]*$/i;

export const CONTACT_FIELD_RE =
  /^(?:add(?:ress)?|địa\s*chỉ|đ\/c|tel(?:ephone)?|phone|mobile(?:\/[a-z/]+)?|cell|hotline|fax|zalo|viber|whatsapp|sđt|đt|di\s*động|e-?mail|mail|web(?:site)?|url|homepage|trang\s*web|tax\s*(?:code|id|no)?|mst|mã\s*số\s*thuế|office|skype|linkedin|[tmefw])\s*[:：]/i;

export const DISCLAIMER_RE =
  /(?:information contained in this (?:communication|e-?mail|message)|intended recipient|confidential(?:ity)? notice|strictly prohibited|notify the sender and delete|free from viruses|virus-?free|accepts no liability|please consider the environment before printing|do not print this e-?mail|this (?:e-?mail|message) and any attachments? (?:are|is) confidential|thông tin trong email này|người nhận dự định|nghiêm cấm sao chép)/i;

export const COMPANY_LINE_RE =
  /(?:\b(?:công\s*ty|cổ\s*phần|tnhh|j\.?s\.?c\.?|co\.?,?\s*ltd|corp(?:oration)?|inc\.?|llc|ltd\.?|group|branch|chi\s*nhánh)\b)/i;

const EMAIL_OR_URL_OR_PHONE_RE =
  /(?:[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:https?:\/\/|www\.)\S+|\+?\d[\d\s().-]{7,}\d)/i;
const POSTSCRIPT_RE = /^(?:p\.?s\.?|tái\s*bút)\b/i;

export const MAX_FALLBACK_SIGNATURE_CHARS = 3500;
export const MAX_FALLBACK_SIGNATURE_LINES = 40;

function toBlockConfig(options: CollapseSignaturesOptions) {
  return {
    containerClass: "velo-signature-container",
    toggleClass: "velo-signature-toggle",
    contentClass: "velo-signature-content",
    iconClass: "velo-signature-icon",
    iconText: "—",
    labelClass: "velo-signature-label",
    indexDatasetKey: "veloSignatureIndex" as const,
    showLabel: options.showLabel,
    hideLabel: options.hideLabel,
    expandedIndices: options.expandedIndices,
  };
}

function hasMeaningfulNodeContent(node: Node): boolean {
  if (node.nodeType === 3) {
    return (node.textContent ?? "").trim().length > 0;
  }
  if (node.nodeType === 1) {
    return hasMeaningfulElementContent(node as Element);
  }
  return false;
}

function isLegacyVeloSignature(el: Element): boolean {
  if (el.tagName !== "DIV") return false;
  const style = (el.getAttribute("style") ?? "").toLowerCase().replace(/\s+/g, "");
  return (
    style.includes("margin-top:16px") &&
    style.includes("border-top:1pxsolid#e5e5e5") &&
    style.includes("padding-top:12px")
  );
}

function hasSignatureClass(el: Element): boolean {
  for (const cls of Array.from(el.classList)) {
    if (
      cls === "gmail_signature" ||
      cls === "moz-signature" ||
      cls === "protonmail_signature_block" ||
      cls === "AppleMailSignature" ||
      cls === "OutlookSignature" ||
      cls === "velo-signature" ||
      /^(?:m_[^_]+_)?(?:x_)?gmail_signature$/i.test(cls) ||
      /^(?:x_)?Signature$/i.test(cls)
    ) {
      return true;
    }
  }
  return false;
}

function isExplicitSignatureElement(el: Element): boolean {
  return (
    hasSignatureClass(el) ||
    el.getAttribute("data-smartmail") === "gmail_signature" ||
    el.getAttribute("data-velo-sig") === "1" ||
    isLegacyVeloSignature(el)
  );
}

function isInsideSkippedContainer(node: Node, root: Element): boolean {
  let cur: Node | null = node;
  while (cur && cur !== root) {
    if (cur.nodeType === 1) {
      const el = cur as Element;
      if (
        el.classList.contains("velo-quote-container") ||
        el.classList.contains("velo-signature-container")
      ) {
        return true;
      }
    }
    cur = cur.parentNode;
  }
  return false;
}

function isDelimiterElement(el: Element): boolean {
  if (!["P", "DIV", "SPAN", "FONT"].includes(el.tagName)) return false;
  if (el.querySelector("img, table, video, audio, svg, .velo-quote-container, .velo-signature-container")) {
    return false;
  }
  return (el.textContent ?? "").trim() === "--";
}

function collectPrecedingPrefixNodes(sigEl: Element): Node[] {
  const absorbed: Node[] = [];
  let cur: ChildNode | null = sigEl.previousSibling;
  const pendingBreaks: Node[] = [];

  while (cur) {
    if (cur.nodeType === 3) {
      const raw = cur.textContent ?? "";
      if (raw.trim().length === 0) {
        pendingBreaks.unshift(cur);
        cur = cur.previousSibling;
        continue;
      }
      if (raw.trim() === "--") {
        absorbed.unshift(cur, ...pendingBreaks);
        break;
      }
      break;
    }

    if (cur.nodeType === 1) {
      const el = cur as Element;
      if (el.tagName === "BR") {
        pendingBreaks.unshift(el);
        cur = cur.previousSibling;
        continue;
      }
      if (
        el.classList.contains("gmail_signature_prefix") ||
        isDelimiterElement(el)
      ) {
        absorbed.unshift(el, ...pendingBreaks);
        break;
      }
      if ((el.textContent ?? "").trim().length === 0 && !el.querySelector("img, table, video, audio, svg")) {
        pendingBreaks.unshift(el);
        cur = cur.previousSibling;
        continue;
      }
      break;
    }

    break;
  }

  return absorbed;
}

function hasContentBeforeNode(root: Element, target: Node): boolean {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let cur: Node | null = walker.nextNode();
  while (cur && cur !== target) {
    if (cur.nodeType === 3) {
      if ((cur.textContent ?? "").trim().length > 0 && !isInsideSkippedContainer(cur, root)) {
        return true;
      }
    } else if (cur.nodeType === 1) {
      const el = cur as Element;
      if (el.matches("img, table, video, audio, svg") && !isInsideSkippedContainer(el, root)) {
        return true;
      }
    }
    cur = walker.nextNode();
  }
  return false;
}

function collapseDelimiterFallback(
  root: HTMLElement,
  options: CollapseSignaturesOptions,
  startIndex: number,
): number {
  const doc = root.ownerDocument;
  const blockConfig = toBlockConfig(options);
  const candidates: Node[] = [];

  const scan = (el: Element) => {
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 3) {
        const parentTag = el.tagName;
        if (
          parentTag !== "PRE" &&
          parentTag !== "CODE" &&
          (child.textContent ?? "").trim() === "--"
        ) {
          candidates.push(child);
        }
        continue;
      }
      if (child.nodeType !== 1) continue;
      const childEl = child as Element;
      if (
        childEl.classList.contains("velo-quote-container") ||
        childEl.classList.contains("velo-signature-container")
      ) {
        continue;
      }
      if (isDelimiterElement(childEl)) {
        candidates.push(childEl);
      } else {
        scan(childEl);
      }
    }
  };

  scan(root);

  for (let i = candidates.length - 1; i >= 0; i--) {
    const delimiter = candidates[i]!;
    if (!hasContentBeforeNode(root, delimiter)) continue;

    const sigNodes: Node[] = [delimiter];
    let hitQuote = false;
    let cur: ChildNode | null = delimiter.nextSibling;
    while (cur) {
      if (
        cur.nodeType === 1 &&
        ((cur as Element).classList.contains("velo-quote-container") ||
          (cur as Element).querySelector(".velo-quote-container") !== null)
      ) {
        hitQuote = true;
        break;
      }
      sigNodes.push(cur);
      cur = cur.nextSibling;
    }

    if (hitQuote) {
      while (sigNodes.length > 1) {
        const last = sigNodes[sigNodes.length - 1]!;
        const txt = (last.textContent ?? "").trim();
        if (txt.length === 0 || QUOTE_ATTRIBUTION_LINE_RE.test(txt)) {
          sigNodes.pop();
        } else {
          break;
        }
      }
    }

    const bodyNodes = sigNodes.slice(1);
    if (!bodyNodes.some(hasMeaningfulNodeContent)) continue;

    const sigText = bodyNodes.map((n) => n.textContent ?? "").join("\n").trim();
    const lineCount = sigText ? sigText.split(/\r?\n/).length : 0;
    if (sigText.length > MAX_FALLBACK_SIGNATURE_CHARS || lineCount > MAX_FALLBACK_SIGNATURE_LINES) {
      continue;
    }

    if (createCollapsibleWrapper(doc, sigNodes, startIndex, blockConfig)) {
      return startIndex + 1;
    }
  }

  return startIndex;
}

function hasNonEmptyUnitBefore(lines: LogicalLine[], beforeIndex: number): boolean {
  for (let i = 0; i < beforeIndex; i++) {
    const line = lines[i]!;
    if (line.text.trim().length > 0 || line.hasImage || line.isTable) {
      return true;
    }
  }
  return false;
}

function isSentenceLine(text: string): boolean {
  if (!text) return false;
  if (text.length > 100) return true;
  if (/:$/.test(text)) return true;
  if (/[?!]$/.test(text)) return true;
  if (/\.$/.test(text) && !COMPANY_LINE_RE.test(text) && !/\b(?:Co|Ltd|Inc|Corp|J\.S\.C|Jr|Sr)\.?$/i.test(text)) {
    return true;
  }
  return false;
}

/**
 * Shared heuristic detector for corporate / sign-off / disclaimer / mobile
 * signatures on a sequence of logical lines (non-quote body up to quote boundary).
 * Returns the index in `lines` where the signature starts, or `null` if none.
 */
export function findSignatureStartLineIndex(lines: LogicalLine[]): number | null {
  let end = lines.length;
  while (end > 0) {
    const u = lines[end - 1]!;
    if (u.text.trim().length === 0 && !u.hasImage && !u.isTable) {
      end--;
    } else {
      break;
    }
  }
  if (end === 0) return null;

  const trimmedLines = lines.slice(0, end);

  // Pass 1: Sign-off anchored (e.g. "Best Regards.", "Trân trọng,", etc.)
  for (let i = end - 1; i >= 1; i--) {
    const unit = trimmedLines[i]!;
    if (unit.isHeavyBlock) break;
    const text = unit.text.trim();
    if (!text || !SIGN_OFF_RE.test(text)) continue;
    if (!hasNonEmptyUnitBefore(trimmedLines, i)) continue;

    let sigStart = i + 1;
    while (sigStart < end) {
      const next = trimmedLines[sigStart]!;
      if (next.text.trim().length === 0 && !next.hasImage && !next.isTable && !next.isHr) {
        sigStart++;
      } else {
        break;
      }
    }
    if (sigStart >= end) continue;

    const tail = trimmedLines.slice(sigStart, end);
    if (tail.some((u) => u.isHeavyBlock || POSTSCRIPT_RE.test(u.text.trim()))) continue;

    const tailText = tail.map((u) => u.text.trim()).filter(Boolean).join("\n");
    const nonEmptyCount = tail.filter((u) => u.text.trim().length > 0 || u.hasImage || u.isTable).length;
    if (tailText.length > MAX_FALLBACK_SIGNATURE_CHARS || tail.length > MAX_FALLBACK_SIGNATURE_LINES) {
      continue;
    }

    const hasSignal = tail.some((u) => {
      const t = u.text.trim();
      return (
        u.hasImage ||
        u.isTable ||
        CONTACT_FIELD_RE.test(t) ||
        DISCLAIMER_RE.test(t) ||
        COMPANY_LINE_RE.test(t) ||
        EMAIL_OR_URL_OR_PHONE_RE.test(t)
      );
    });

    if (hasSignal || nonEmptyCount >= 2) {
      return sigStart;
    }
  }

  // Pass 2: Contact-cluster / Disclaimer anchored (no sign-off line)
  const windowStart = Math.max(0, end - MAX_FALLBACK_SIGNATURE_LINES);
  let contactCount = 0;
  let hasDisclaimer = false;
  let hasCompany = false;
  let anchorIdx = -1;

  for (let i = windowStart; i < end; i++) {
    const unit = trimmedLines[i]!;
    if (unit.isHeavyBlock) {
      contactCount = 0;
      hasDisclaimer = false;
      hasCompany = false;
      anchorIdx = -1;
      continue;
    }
    const subLines = unit.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const isContact = subLines.some((l) => CONTACT_FIELD_RE.test(l));
    const isDisc = DISCLAIMER_RE.test(unit.text);
    const isComp = COMPANY_LINE_RE.test(unit.text);

    if (isContact) {
      const fieldLines = subLines.filter((l) => CONTACT_FIELD_RE.test(l)).length;
      contactCount += Math.max(1, fieldLines);
      if (anchorIdx === -1) anchorIdx = i;
    }
    if (isDisc) {
      hasDisclaimer = true;
      if (anchorIdx === -1) anchorIdx = i;
    }
    if (isComp) {
      hasCompany = true;
    }
  }

  if (anchorIdx !== -1 && (contactCount >= 2 || hasDisclaimer)) {
    let sigStart = anchorIdx;
    let absorbedHeaderCount = 0;

    // Walk backward to include banner image, <hr>, and up to 3 short name/title/company header lines
    for (let j = anchorIdx - 1; j >= windowStart && absorbedHeaderCount < 4; j--) {
      const prev = trimmedLines[j]!;
      const prevText = prev.text.trim();
      if (prev.isHeavyBlock) break;
      if (prevText.length === 0 && !prev.hasImage && !prev.isTable && !prev.isHr) {
        sigStart = j;
        continue;
      }
      if (prev.isHr) {
        sigStart = j;
        break;
      }
      if (prev.hasImage && prevText.length === 0) {
        sigStart = j;
        continue;
      }
      if (SIGN_OFF_RE.test(prevText)) {
        break;
      }
      if (isSentenceLine(prevText) && !DISCLAIMER_RE.test(prevText)) {
        break;
      }
      if (absorbedHeaderCount < 3) {
        sigStart = j;
        absorbedHeaderCount++;
        if (COMPANY_LINE_RE.test(prevText)) {
          hasCompany = true;
        }
      } else {
        break;
      }
    }

    // Trim leading blank lines at sigStart
    while (
      sigStart < end &&
      trimmedLines[sigStart]!.text.trim().length === 0 &&
      !trimmedLines[sigStart]!.hasImage &&
      !trimmedLines[sigStart]!.isTable &&
      !trimmedLines[sigStart]!.isHr
    ) {
      sigStart++;
    }

    const tail = trimmedLines.slice(sigStart, end);
    const tailText = tail.map((u) => u.text.trim()).filter(Boolean).join("\n");
    if (
      hasNonEmptyUnitBefore(trimmedLines, sigStart) &&
      tailText.length <= MAX_FALLBACK_SIGNATURE_CHARS &&
      (hasDisclaimer || hasCompany || contactCount >= 3 || (contactCount >= 2 && absorbedHeaderCount > 0))
    ) {
      return sigStart;
    }
  }

  // Pass 3: Single-line trailing mobile signature (e.g. "Sent from my iPhone")
  const last = trimmedLines[end - 1]!;
  const lastText = last.text.trim();
  if (
    !last.hasImage &&
    !last.isTable &&
    lastText.length <= 120 &&
    MOBILE_SIGNATURE_RE.test(lastText) &&
    hasNonEmptyUnitBefore(trimmedLines, end - 1)
  ) {
    return end - 1;
  }

  return null;
}

interface HtmlUnit extends LogicalLine {
  parent: Element;
  nodes: Node[];
}

function normalizeNodeText(nodes: Node[]): string {
  return nodes
    .map((n) => n.textContent ?? "")
    .join("")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function collectHtmlUnits(root: Element): { units: HtmlUnit[]; stoppedAtQuote: boolean } {
  const units: HtmlUnit[] = [];
  let stopScanning = false;

  const isBlockTag = (el: Element) =>
    ["P", "DIV", "TABLE", "HR", "UL", "OL", "H1", "H2", "H3", "H4", "H5", "H6", "PRE", "SECTION", "ARTICLE"].includes(
      el.tagName,
    );

  const hasNestedBlock = (el: Element) =>
    el.querySelector("p, div, table, hr, ul, ol, h1, h2, h3, h4, h5, h6, pre, .velo-quote-container") !== null;

  const walk = (parent: Element) => {
    let inlineNodes: Node[] = [];

    const flushInline = () => {
      if (inlineNodes.length === 0) return;
      const text = normalizeNodeText(inlineNodes);
      const hasImage = inlineNodes.some(
        (n) =>
          n.nodeType === 1 &&
          ((n as Element).tagName === "IMG" || (n as Element).querySelector("img") !== null),
      );
      if (text.length > 0 || hasImage) {
        units.push({ parent, nodes: inlineNodes, text, hasImage });
      }
      inlineNodes = [];
    };

    for (const child of Array.from(parent.childNodes)) {
      if (stopScanning) break;

      if (child.nodeType === 1) {
        const el = child as Element;
        if (el.classList.contains("velo-quote-container")) {
          flushInline();
          stopScanning = true;
          break;
        }
        if (el.classList.contains("velo-signature-container")) {
          flushInline();
          continue;
        }
        if (el.querySelector(".velo-quote-container")) {
          flushInline();
          walk(el);
          continue;
        }
        if (el.tagName === "BR") {
          flushInline();
          continue;
        }
        if (el.tagName === "HR") {
          flushInline();
          units.push({ parent, nodes: [el], text: "", isHr: true });
          continue;
        }
        if (el.tagName === "TABLE") {
          flushInline();
          const rowCount = el.querySelectorAll("tr").length;
          const text = (el.textContent ?? "").replace(/\u00a0/g, " ").trim();
          units.push({
            parent,
            nodes: [el],
            text,
            hasImage: el.querySelector("img") !== null,
            isTable: true,
            isHeavyBlock: rowCount > 8,
          });
          continue;
        }
        if (["UL", "OL", "PRE", "H1", "H2", "H3", "H4", "H5", "H6"].includes(el.tagName)) {
          flushInline();
          units.push({
            parent,
            nodes: [el],
            text: normalizeNodeText([el]),
            hasImage: el.querySelector("img") !== null,
            isHeavyBlock: /^H[1-6]$/.test(el.tagName),
          });
          continue;
        }
        if (isBlockTag(el)) {
          flushInline();
          if (hasNestedBlock(el) || el.querySelector("br") !== null) {
            walk(el);
          } else {
            const text = normalizeNodeText([el]);
            const hasImage = el.querySelector("img") !== null;
            if (text.length > 0 || hasImage) {
              units.push({ parent, nodes: [el], text, hasImage });
            }
          }
          continue;
        }
      }

      inlineNodes.push(child);
    }

    flushInline();
  };

  walk(root);
  return { units, stoppedAtQuote: stopScanning };
}

function findLowestCommonAncestor(a: Node, b: Node): Element | null {
  const ancestors = new Set<Node>();
  let cur: Node | null = a.parentNode;
  while (cur) {
    ancestors.add(cur);
    cur = cur.parentNode;
  }
  cur = b.parentNode;
  while (cur) {
    if (ancestors.has(cur) && cur.nodeType === 1) {
      return cur as Element;
    }
    cur = cur.parentNode;
  }
  return null;
}

function hasMeaningfulSiblingBefore(node: Node): boolean {
  let prev = node.previousSibling;
  while (prev) {
    if (hasMeaningfulNodeContent(prev)) return true;
    prev = prev.previousSibling;
  }
  return false;
}

function hasMeaningfulSiblingAfter(node: Node): boolean {
  let next = node.nextSibling;
  while (next) {
    if (hasMeaningfulNodeContent(next)) return true;
    next = next.nextSibling;
  }
  return false;
}

function trimTrailingBrs(el: Element) {
  while (el.lastChild) {
    const last = el.lastChild;
    if (last.nodeType === 1 && (last as Element).tagName === "BR") {
      el.removeChild(last);
    } else if (last.nodeType === 3 && (last.textContent ?? "").trim().length === 0) {
      el.removeChild(last);
    } else {
      break;
    }
  }
}

function liftNodeToAncestorStart(doc: Document, startNode: Node, lca: Element): Node {
  let cur: Node = startNode;
  while (cur.parentNode && cur.parentNode !== lca) {
    const parent = cur.parentNode as Element;
    if (!hasMeaningfulSiblingBefore(cur)) {
      cur = parent;
      continue;
    }
    const tailClone = doc.createElement(parent.tagName.toLowerCase());
    for (const attr of Array.from(parent.attributes)) {
      tailClone.setAttribute(attr.name, attr.value);
    }
    let move: Node | null = cur;
    while (move) {
      const next: ChildNode | null = move.nextSibling;
      tailClone.appendChild(move);
      move = next;
    }
    trimTrailingBrs(parent);
    parent.parentNode?.insertBefore(tailClone, parent.nextSibling);
    cur = tailClone;
  }
  return cur;
}

function liftNodeToAncestorEnd(doc: Document, endNode: Node, lca: Element): Node {
  let cur: Node = endNode;
  while (cur.parentNode && cur.parentNode !== lca) {
    const parent = cur.parentNode as Element;
    if (!hasMeaningfulSiblingAfter(cur)) {
      cur = parent;
      continue;
    }
    const afterClone = doc.createElement(parent.tagName.toLowerCase());
    for (const attr of Array.from(parent.attributes)) {
      afterClone.setAttribute(attr.name, attr.value);
    }
    let move: ChildNode | null = cur.nextSibling;
    while (move) {
      const next: ChildNode | null = move.nextSibling;
      afterClone.appendChild(move);
      move = next;
    }
    parent.parentNode?.insertBefore(afterClone, parent.nextSibling);
    cur = parent;
  }
  return cur;
}

function collapseHeuristicSignatureFallback(
  root: HTMLElement,
  options: CollapseSignaturesOptions,
  startIndex: number,
): number {
  const { units: rawUnits, stoppedAtQuote } = collectHtmlUnits(root);
  const units = [...rawUnits];
  if (stoppedAtQuote) {
    while (units.length > 0) {
      const tail = units[units.length - 1]!;
      const txt = tail.text.trim();
      if ((txt.length === 0 && !tail.hasImage && !tail.isTable) || QUOTE_ATTRIBUTION_LINE_RE.test(txt)) {
        units.pop();
      } else {
        break;
      }
    }
  }
  if (units.length < 2) return startIndex;

  const sigStartIdx = findSignatureStartLineIndex(units);
  if (sigStartIdx === null) return startIndex;

  const firstUnit = units[sigStartIdx]!;
  const lastUnit = units[units.length - 1]!;
  const firstRaw = firstUnit.nodes[0];
  const lastRaw = lastUnit.nodes[lastUnit.nodes.length - 1];
  if (!firstRaw || !lastRaw) return startIndex;

  const lca = findLowestCommonAncestor(firstRaw, lastRaw);
  if (!lca) return startIndex;

  const doc = root.ownerDocument;
  const startTop = liftNodeToAncestorStart(doc, firstRaw, lca);
  const endTop = liftNodeToAncestorEnd(doc, lastRaw, lca);

  const nodesToWrap: Node[] = [];
  let cur: Node | null = startTop;
  while (cur) {
    nodesToWrap.push(cur);
    if (cur === endTop) break;
    cur = cur.nextSibling;
  }

  if (nodesToWrap.length === 0) return startIndex;
  if (createCollapsibleWrapper(doc, nodesToWrap, startIndex, toBlockConfig(options))) {
    return startIndex + 1;
  }
  return startIndex;
}

/**
 * Wrap email signature blocks inside `root` in collapsible containers that start
 * hidden by default (unless their index is present in `expandedIndices`).
 * Runs after quote collapsing so signatures inside quoted history are untouched.
 * Returns the number of signature blocks wrapped.
 */
export function collapseSignaturesInElement(
  root: HTMLElement,
  options: CollapseSignaturesOptions,
): number {
  const doc = root.ownerDocument;
  const blockConfig = toBlockConfig(options);
  let nextIndex = 0;

  const walkExplicit = (parent: Element) => {
    for (const child of Array.from(parent.children)) {
      if (
        child.classList.contains("velo-quote-container") ||
        child.classList.contains("velo-signature-container") ||
        child.classList.contains("velo-signature-toggle")
      ) {
        continue;
      }

      if (isExplicitSignatureElement(child)) {
        if (!hasMeaningfulElementContent(child)) continue;
        const prefixNodes = collectPrecedingPrefixNodes(child);
        const nodesToWrap = [...prefixNodes, child];
        if (createCollapsibleWrapper(doc, nodesToWrap, nextIndex, blockConfig)) {
          nextIndex++;
        }
        continue;
      }

      walkExplicit(child);
    }
  };

  walkExplicit(root);

  if (nextIndex === 0) {
    nextIndex = collapseDelimiterFallback(root, options, nextIndex);
  }
  if (nextIndex === 0) {
    nextIndex = collapseHeuristicSignatureFallback(root, options, nextIndex);
  }

  return nextIndex;
}

/**
 * Toggle the expanded/collapsed state of the signature controlled by `button`.
 * Returns the new expanded state (`true` if shown, `false` if hidden).
 */
export function toggleSignatureElement(
  button: HTMLButtonElement,
  options: CollapseSignaturesOptions,
): boolean {
  return toggleCollapsibleWrapper(button, toBlockConfig(options));
}
