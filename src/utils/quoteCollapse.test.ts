import {
  collapseQuotesInElement,
  formatPlainTextWithQuotes,
  toggleQuoteElement,
} from "./quoteCollapse";

describe("quoteCollapse", () => {
  const opts = {
    showLabel: "Show quoted text",
    hideLabel: "Hide quoted text",
  };

  describe("formatPlainTextWithQuotes", () => {
    it("keeps plain text without quotes in a single pre element", () => {
      const html = formatPlainTextWithQuotes("Hello\nWorld");
      expect(html).toContain("<pre");
      expect(html).not.toContain("<blockquote");
      expect(html).toContain("Hello\nWorld");
    });

    it("escapes HTML in plain text", () => {
      const html = formatPlainTextWithQuotes("<script>alert(1)</script>");
      expect(html).not.toContain("<script>");
      expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    });

    it("wraps contiguous > quoted lines in blockquote while preserving surrounding text", () => {
      const text = [
        "Sounds good!",
        "",
        "On Mon, Alice wrote:",
        "> Hi Bob,",
        "> Are we still on for 2pm?",
        "",
        "See you then.",
      ].join("\n");

      const html = formatPlainTextWithQuotes(text);
      const container = document.createElement("div");
      container.innerHTML = html;

      const blockquotes = container.querySelectorAll("blockquote.velo-plaintext-quote");
      expect(blockquotes).toHaveLength(1);
      expect(blockquotes[0]!.textContent).toContain("> Hi Bob,");
      expect(blockquotes[0]!.textContent).toContain("> Are we still on for 2pm?");
      expect(container.textContent).toContain("Sounds good!");
      expect(container.textContent).toContain("On Mon, Alice wrote:");
      expect(container.textContent).toContain("See you then.");
    });

    it("handles multiple separate plain-text quote blocks", () => {
      const text = [
        "> Question 1",
        "Answer 1",
        "",
        "> Question 2",
        "Answer 2",
      ].join("\n");

      const html = formatPlainTextWithQuotes(text);
      const container = document.createElement("div");
      container.innerHTML = html;

      expect(container.querySelectorAll("blockquote.velo-plaintext-quote")).toHaveLength(2);
    });

    it("nests multi-level plain-text quotes (>, >>, >>>) so each level collapses separately", () => {
      const text = [
        "Reply 3",
        "On Tue, Bob wrote:",
        "> Reply 2",
        "> On Mon, Alice wrote:",
        ">> Msg 1",
        ">> On Sun, Carol wrote:",
        ">>> Msg 0",
        "> Back to level 1",
      ].join("\n");

      const html = formatPlainTextWithQuotes(text);
      const root = document.createElement("div");
      root.innerHTML = html;

      const count = collapseQuotesInElement(root, opts);
      expect(count).toBe(3);

      const contents = root.querySelectorAll<HTMLElement>(".velo-quote-content");
      const toggles = root.querySelectorAll<HTMLButtonElement>(".velo-quote-toggle");
      expect(contents).toHaveLength(3);
      expect(contents[0]!.hidden).toBe(true);
      expect(contents[1]!.hidden).toBe(true);
      expect(contents[2]!.hidden).toBe(true);

      // Open level 1: reveals Reply 2 + Back to level 1, while level 2 remains closed
      toggleQuoteElement(toggles[0]!, opts);
      expect(contents[0]!.hidden).toBe(false);
      expect(contents[1]!.hidden).toBe(true);
      expect(contents[2]!.hidden).toBe(true);
      expect(contents[0]!.textContent).toContain("> Reply 2");
      expect(contents[0]!.textContent).toContain("> Back to level 1");

      // Open level 2: reveals Msg 1, while level 3 remains closed
      toggleQuoteElement(toggles[1]!, opts);
      expect(contents[1]!.hidden).toBe(false);
      expect(contents[2]!.hidden).toBe(true);
      expect(contents[1]!.textContent).toContain(">> Msg 1");

      // Open level 3: reveals Msg 0
      toggleQuoteElement(toggles[2]!, opts);
      expect(contents[2]!.hidden).toBe(false);
      expect(contents[2]!.textContent).toContain(">>> Msg 0");
    });

    it("supports space-separated > > markers and prunes empty intermediate levels", () => {
      const text = [
        "Hello",
        "> > Deep quote directly",
      ].join("\n");

      const html = formatPlainTextWithQuotes(text);
      const root = document.createElement("div");
      root.innerHTML = html;

      const count = collapseQuotesInElement(root, opts);
      expect(count).toBe(1);
      expect(root.querySelector(".velo-quote-content")?.textContent).toContain("> > Deep quote directly");
    });

    it("wraps plain-text -- signature separately from trailing attribution and quote", () => {
      const text = [
        "Sounds good!",
        "",
        "-- ",
        "Bob Smith",
        "Engineer",
        "",
        "On Mon, Alice wrote:",
        "> Earlier message",
      ].join("\n");

      const html = formatPlainTextWithQuotes(text);
      const root = document.createElement("div");
      root.innerHTML = html;

      const sig = root.querySelector(".velo-signature");
      expect(sig).toBeTruthy();
      expect(sig?.textContent).toContain("-- ");
      expect(sig?.textContent).toContain("Bob Smith");
      expect(sig?.textContent).not.toContain("On Mon, Alice wrote:");
      expect(root.querySelector("blockquote.velo-plaintext-quote")?.textContent).toContain("> Earlier message");
    });
  });

  describe("collapseQuotesInElement", () => {
    it("collapses standard blockquotes by default and toggles open/closed on click", () => {
      const root = document.createElement("div");
      root.innerHTML = `
        <p>Latest reply</p>
        <blockquote><p>On Mon, Alice wrote:</p><p>Original message</p></blockquote>
      `;

      const expandedIndices = new Set<number>();
      const count = collapseQuotesInElement(root, { ...opts, expandedIndices });

      expect(count).toBe(1);
      const toggle = root.querySelector<HTMLButtonElement>(".velo-quote-toggle")!;
      const content = root.querySelector<HTMLElement>(".velo-quote-content")!;

      expect(toggle).toBeTruthy();
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(toggle.textContent).toContain("Show quoted text");
      expect(content.hidden).toBe(true);
      expect(content.textContent).toContain("Original message");

      // Expand
      const opened = toggleQuoteElement(toggle, { ...opts, expandedIndices });
      expect(opened).toBe(true);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(toggle.textContent).toContain("Hide quoted text");
      expect(content.hidden).toBe(false);
      expect(expandedIndices.has(0)).toBe(true);

      // Collapse again
      const closed = toggleQuoteElement(toggle, { ...opts, expandedIndices });
      expect(closed).toBe(false);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(toggle.textContent).toContain("Show quoted text");
      expect(content.hidden).toBe(true);
      expect(expandedIndices.has(0)).toBe(false);
    });

    it("does not double-wrap gmail_quote div and its direct blockquote.gmail_quote body", () => {
      const root = document.createElement("div");
      root.innerHTML = `
        <div>My reply</div>
        <div class="gmail_quote gmail_quote_container">
          <div class="gmail_attr">On Mon, Alice wrote:<br></div>
          <blockquote class="gmail_quote"><p>Previous message</p></blockquote>
        </div>
      `;

      const count = collapseQuotesInElement(root, opts);
      expect(count).toBe(1);

      const toggles = root.querySelectorAll(".velo-quote-toggle");
      expect(toggles).toHaveLength(1);
      expect(root.querySelector(".velo-quote-content")?.hidden).toBe(true);
    });

    it("collapses nested quotes independently without double-wrapping container bodies", () => {
      const root = document.createElement("div");
      root.innerHTML = `
        <div>Reply 3</div>
        <div class="gmail_quote">
          <div class="gmail_attr">On Tue, Bob wrote:</div>
          <blockquote class="gmail_quote">
            <p>Reply 2</p>
            <div class="gmail_quote">
              <div class="gmail_attr">On Mon, Alice wrote:</div>
              <blockquote class="gmail_quote"><p>Message 1</p></blockquote>
            </div>
          </blockquote>
        </div>
      `;

      const count = collapseQuotesInElement(root, opts);
      expect(count).toBe(2);

      const containers = root.querySelectorAll<HTMLElement>(".velo-quote-container");
      expect(containers).toHaveLength(2);
      expect(containers[0]!.dataset.veloQuoteIndex).toBe("0");
      expect(containers[1]!.dataset.veloQuoteIndex).toBe("1");

      // Both start collapsed
      const contents = root.querySelectorAll<HTMLElement>(".velo-quote-content");
      expect(contents[0]!.hidden).toBe(true);
      expect(contents[1]!.hidden).toBe(true);

      // Opening outer quote leaves inner quote still collapsed
      const outerToggle = containers[0]!.querySelector<HTMLButtonElement>(
        ":scope > .velo-quote-toggle",
      )!;
      toggleQuoteElement(outerToggle, opts);
      expect(contents[0]!.hidden).toBe(false);
      expect(contents[1]!.hidden).toBe(true);
    });

    it("collapses yahoo_quoted and protonmail_quote blocks", () => {
      const root = document.createElement("div");
      root.innerHTML = `
        <p>Reply</p>
        <div class="yahoo_quoted"><p>Yahoo quote</p></div>
        <div class="protonmail_quote"><p>Proton quote</p></div>
      `;

      const count = collapseQuotesInElement(root, opts);
      expect(count).toBe(2);
      expect(root.querySelectorAll(".velo-quote-toggle")).toHaveLength(2);
    });

    it("skips empty blockquotes", () => {
      const root = document.createElement("div");
      root.innerHTML = `<p>Hello</p><blockquote>   </blockquote>`;

      const count = collapseQuotesInElement(root, opts);
      expect(count).toBe(0);
      expect(root.querySelectorAll(".velo-quote-toggle")).toHaveLength(0);
    });

    it("unwraps redundant empty outer quote shell around a single inner quote", () => {
      const root = document.createElement("div");
      root.innerHTML = `
        <p>Hello</p>
        <div class="gmail_quote"><blockquote class="gmail_quote"><p>Inner text</p></blockquote></div>
      `;

      const count = collapseQuotesInElement(root, opts);
      expect(count).toBe(1);
      expect(root.querySelectorAll(".velo-quote-toggle")).toHaveLength(1);
      expect(root.querySelector(".velo-quote-content")?.textContent).toContain("Inner text");
    });

    it("does not double-wrap gmail_quote when blockquote is inside a wrapper div", () => {
      const root = document.createElement("div");
      root.innerHTML = `
        <p>Reply</p>
        <div class="gmail_quote">
          <div>
            <div class="gmail_attr">On Mon, Alice wrote:</div>
            <blockquote class="gmail_quote"><p>Quoted body</p></blockquote>
          </div>
        </div>
      `;

      const count = collapseQuotesInElement(root, opts);
      expect(count).toBe(1);
      expect(root.querySelectorAll(".velo-quote-toggle")).toHaveLength(1);
    });

    it("restores previously expanded quotes via expandedIndices", () => {
      const root = document.createElement("div");
      root.innerHTML = `
        <blockquote><p>First quote</p></blockquote>
        <blockquote><p>Second quote</p></blockquote>
      `;

      const expandedIndices = new Set<number>([1]);
      collapseQuotesInElement(root, { ...opts, expandedIndices });

      const toggles = root.querySelectorAll<HTMLButtonElement>(".velo-quote-toggle");
      const contents = root.querySelectorAll<HTMLElement>(".velo-quote-content");

      expect(toggles[0]!.getAttribute("aria-expanded")).toBe("false");
      expect(contents[0]!.hidden).toBe(true);
      expect(toggles[1]!.getAttribute("aria-expanded")).toBe("true");
      expect(contents[1]!.hidden).toBe(false);
    });
  });
});
