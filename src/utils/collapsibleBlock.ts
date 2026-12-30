export interface CollapsibleBlockConfig {
  containerClass: string;
  toggleClass: string;
  contentClass: string;
  iconClass: string;
  iconText: string;
  labelClass: string;
  indexDatasetKey: "veloQuoteIndex" | "veloSignatureIndex";
  showLabel: string;
  hideLabel: string;
  expandedIndices?: Set<number>;
}

/**
 * Check whether an element contains visible text or embedded media.
 */
export function hasMeaningfulElementContent(el: Element): boolean {
  if ((el.textContent ?? "").trim().length > 0) return true;
  return el.querySelector("img, table, video, audio, svg, hr") !== null;
}

/**
 * Wrap one or more contiguous DOM nodes in a collapsible container that
 * defaults to hidden unless `index` is present in `config.expandedIndices`.
 */
export function createCollapsibleWrapper(
  doc: Document,
  nodes: Node[],
  index: number,
  config: CollapsibleBlockConfig,
): HTMLElement | null {
  const firstNode = nodes[0];
  const parent = firstNode?.parentNode;
  if (!firstNode || !parent) return null;

  const isExpanded = config.expandedIndices?.has(index) ?? false;

  const container = doc.createElement("div");
  container.className = config.containerClass;
  container.dataset[config.indexDatasetKey] = String(index);

  const button = doc.createElement("button");
  button.type = "button";
  button.className = config.toggleClass;
  button.setAttribute("aria-expanded", String(isExpanded));
  button.title = isExpanded ? config.hideLabel : config.showLabel;

  const icon = doc.createElement("span");
  icon.className = config.iconClass;
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = config.iconText;

  const label = doc.createElement("span");
  label.className = config.labelClass;
  label.textContent = isExpanded ? config.hideLabel : config.showLabel;

  button.appendChild(icon);
  button.appendChild(label);

  const content = doc.createElement("div");
  content.className = config.contentClass;
  if (!isExpanded) {
    content.setAttribute("hidden", "until-found");
  }

  container.appendChild(button);
  container.appendChild(content);

  parent.insertBefore(container, firstNode);
  for (const node of nodes) {
    content.appendChild(node);
  }

  return container;
}

/**
 * Toggle a collapsible container created by `createCollapsibleWrapper`.
 * Returns the new expanded state (`true` when shown, `false` when hidden).
 */
export function toggleCollapsibleWrapper(
  button: HTMLButtonElement,
  config: Pick<
    CollapsibleBlockConfig,
    | "containerClass"
    | "contentClass"
    | "labelClass"
    | "indexDatasetKey"
    | "showLabel"
    | "hideLabel"
    | "expandedIndices"
  >,
): boolean {
  const container = button.closest<HTMLElement>(`.${config.containerClass}`);
  if (!container) return false;
  const content = container.querySelector<HTMLElement>(`:scope > .${config.contentClass}`);
  if (!content) return false;

  const nextExpanded = button.getAttribute("aria-expanded") !== "true";
  button.setAttribute("aria-expanded", String(nextExpanded));
  button.title = nextExpanded ? config.hideLabel : config.showLabel;

  const labelEl = button.querySelector(`.${config.labelClass}`);
  if (labelEl) {
    labelEl.textContent = nextExpanded ? config.hideLabel : config.showLabel;
  }
  if (nextExpanded) {
    content.removeAttribute("hidden");
  } else {
    content.setAttribute("hidden", "until-found");
  }

  const indexStr = container.dataset[config.indexDatasetKey];
  if (indexStr !== undefined && config.expandedIndices) {
    const idx = Number(indexStr);
    if (!Number.isNaN(idx)) {
      if (nextExpanded) {
        config.expandedIndices.add(idx);
      } else {
        config.expandedIndices.delete(idx);
      }
    }
  }

  return nextExpanded;
}

/**
 * Sync toggle button and expanded index state when browser find-in-page (`beforematch`)
 * automatically reveals a `hidden="until-found"` collapsible container.
 */
export function syncCollapsibleOnBeforeMatch(
  target: Element,
  config: Pick<
    CollapsibleBlockConfig,
    | "containerClass"
    | "toggleClass"
    | "labelClass"
    | "indexDatasetKey"
    | "hideLabel"
    | "expandedIndices"
  >,
): boolean {
  const container = target.closest<HTMLElement>(`.${config.containerClass}`);
  if (!container) return false;
  const button = container.querySelector<HTMLButtonElement>(`:scope > .${config.toggleClass}`);
  if (!button) return false;

  button.setAttribute("aria-expanded", "true");
  button.title = config.hideLabel;
  const labelEl = button.querySelector(`.${config.labelClass}`);
  if (labelEl) {
    labelEl.textContent = config.hideLabel;
  }

  const indexStr = container.dataset[config.indexDatasetKey];
  if (indexStr !== undefined && config.expandedIndices) {
    const idx = Number(indexStr);
    if (!Number.isNaN(idx)) {
      config.expandedIndices.add(idx);
    }
  }
  return true;
}
