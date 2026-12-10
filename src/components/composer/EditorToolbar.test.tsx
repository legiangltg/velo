import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { EditorToolbar } from "./EditorToolbar";
import {
  buildForwardQuoteHtml,
  buildReplyQuoteHtml,
  createComposerExtensions,
} from "./editorConfig";

function createMockChain() {
  const chain: Record<string, ReturnType<typeof vi.fn>> = {
    focus: vi.fn(),
    toggleBold: vi.fn(),
    toggleItalic: vi.fn(),
    toggleUnderline: vi.fn(),
    toggleStrike: vi.fn(),
    toggleBulletList: vi.fn(),
    toggleOrderedList: vi.fn(),
    toggleBlockquote: vi.fn(),
    toggleCodeBlock: vi.fn(),
    setHorizontalRule: vi.fn(),
    setHeading: vi.fn(),
    setParagraph: vi.fn(),
    setColor: vi.fn(),
    unsetColor: vi.fn(),
    setFontSize: vi.fn(),
    unsetFontSize: vi.fn(),
    toggleHighlight: vi.fn(),
    unsetHighlight: vi.fn(),
    setTextAlign: vi.fn(),
    setLink: vi.fn(),
    unsetLink: vi.fn(),
    unsetAllMarks: vi.fn(),
    clearNodes: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    run: vi.fn(),
  };
  for (const key of Object.keys(chain)) {
    if (key !== "run") {
      chain[key]!.mockReturnValue(chain);
    }
  }
  return chain;
}

function createMockEditor(chain = createMockChain()) {
  return {
    isActive: vi.fn(() => false),
    getAttributes: vi.fn(() => ({})),
    can: vi.fn(() => ({ undo: () => true, redo: () => false })),
    chain: vi.fn(() => chain),
    extensionManager: {
      extensions: [
        { name: "textStyle" },
        { name: "color" },
        { name: "fontSize" },
        { name: "highlight" },
        { name: "textAlign" },
      ],
    },
  } as unknown as Editor;
}

describe("editorConfig quote builders and extensions", () => {
  it("builds safe blockquote reply HTML preserving sender and body", () => {
    const html = buildReplyQuoteHtml({
      from_name: "Alice <Boss>",
      from_address: "alice@example.com",
      date: 1700000000000,
      body_html: "<p>Hello <strong>Team</strong></p>",
      body_text: "Hello Team",
    });

    expect(html).toContain("<blockquote");
    expect(html).toContain("Alice &lt;Boss&gt;");
    expect(html).toContain("<strong>Team</strong>");
    expect(html.startsWith("<p></p>")).toBe(true);
  });

  it("builds forwarded message HTML with escaped metadata and newline breaks for plain text", () => {
    const html = buildForwardQuoteHtml({
      from_name: "Bob",
      from_address: "bob@example.com",
      date: 1700000000000,
      subject: "Report <Q4>",
      to_addresses: "team@example.com",
      body_html: null,
      body_text: "Line 1\nLine 2",
    });

    expect(html).toContain("Forwarded message");
    expect(html).toContain("Report &lt;Q4&gt;");
    expect(html).toContain("Line 1<br>Line 2");
  });

  it("includes expected TipTap formatting extensions", () => {
    const exts = createComposerExtensions({ placeholder: "Write...", allowImages: true });
    expect(exts.length).toBeGreaterThanOrEqual(8);
  });
});

describe("EditorToolbar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("dispatches bold, heading, font size, and alignment commands", () => {
    const chain = createMockChain();
    const editor = createMockEditor(chain);

    render(<EditorToolbar editor={editor} />);

    fireEvent.click(screen.getByTitle("Bold (Ctrl+B)"));
    expect(chain.toggleBold).toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Text style"), { target: { value: "h2" } });
    expect(chain.setHeading).toHaveBeenCalledWith({ level: 2 });

    fireEvent.change(screen.getByLabelText("Font size"), { target: { value: "18px" } });
    expect(chain.setFontSize).toHaveBeenCalledWith("18px");

    fireEvent.click(screen.getByTitle("Align center"));
    expect(chain.setTextAlign).toHaveBeenCalledWith("center");
  });

  it("normalizes link URLs missing protocol when inserting links", () => {
    const chain = createMockChain();
    const editor = createMockEditor(chain);

    render(<EditorToolbar editor={editor} />);

    fireEvent.click(screen.getByTitle("Insert link"));
    fireEvent.change(screen.getByPlaceholderText("https://example.com"), {
      target: { value: "velo.dev/docs" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Insert" }));

    expect(chain.setLink).toHaveBeenCalledWith({ href: "https://velo.dev/docs" });
  });

  it("omits heading/font-size dropdowns and undo/redo in compact mode", () => {
    const editor = createMockEditor();

    render(<EditorToolbar editor={editor} compact />);

    expect(screen.queryByLabelText("Text style")).toBeNull();
    expect(screen.queryByLabelText("Font size")).toBeNull();
    expect(screen.getByTitle("Bold (Ctrl+B)")).toBeInTheDocument();
  });
});
