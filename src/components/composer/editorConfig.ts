import type { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import Image from "@tiptap/extension-image";
import { TextStyle, FontSize, FontFamily } from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import Highlight from "@tiptap/extension-highlight";
import TextAlign from "@tiptap/extension-text-align";
import { escapeHtml, sanitizeHtml } from "@/utils/sanitize";

export const PROSE_EDITOR_CLASS =
  "prose prose-sm max-w-none focus:outline-none text-text-primary leading-relaxed";

export const FONT_SIZE_OPTIONS = [
  { label: "Small", value: "12px" },
  { label: "Normal", value: "14px" },
  { label: "Medium", value: "16px" },
  { label: "Large", value: "18px" },
  { label: "Huge", value: "24px" },
] as const;

export const TEXT_COLOR_SWATCHES = [
  { label: "Default", value: "" },
  { label: "Charcoal", value: "#1c1917" },
  { label: "Slate", value: "#475569" },
  { label: "Red", value: "#dc2626" },
  { label: "Orange", value: "#ea580c" },
  { label: "Green", value: "#16a34a" },
  { label: "Blue", value: "#2563eb" },
  { label: "Purple", value: "#7c3aed" },
] as const;

export const HIGHLIGHT_SWATCHES = [
  { label: "None", value: "" },
  { label: "Yellow", value: "#fef08a" },
  { label: "Green", value: "#bbf7d0" },
  { label: "Blue", value: "#bfdbfe" },
  { label: "Pink", value: "#fbcfe8" },
  { label: "Orange", value: "#fed7aa" },
] as const;

export function createComposerExtensions(options: {
  placeholder: string;
  allowImages?: boolean;
}) {
  const base = [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      link: {
        openOnClick: false,
        autolink: true,
        HTMLAttributes: {
          rel: "noopener noreferrer",
        },
      },
    }),
    TextStyle,
    Color,
    FontSize,
    FontFamily,
    Highlight.configure({ multicolor: true }),
    TextAlign.configure({
      types: ["heading", "paragraph"],
    }),
    Placeholder.configure({
      placeholder: options.placeholder,
    }),
  ];

  if (options.allowImages !== false) {
    return [
      ...base,
      Image.configure({
        inline: true,
        allowBase64: true,
      }),
    ];
  }

  return base;
}

/**
 * Read dropped/pasted image files as base64 data URLs and insert them inline
 * at the current TipTap selection.
 */
export function insertImageFilesIntoEditor(
  editor: Editor | null,
  files: File[],
): boolean {
  if (!editor) return false;
  const imageFiles = files.filter((f) => f.type.startsWith("image/"));
  if (imageFiles.length === 0) return false;

  for (const file of imageFiles) {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result;
      if (typeof dataUrl === "string") {
        editor.chain().focus().setImage({ src: dataUrl }).run();
      }
    };
    reader.readAsDataURL(file);
  }
  return true;
}

export interface QuoteMessageLike {
  from_name: string | null;
  from_address: string | null;
  date: string | number;
  subject?: string | null;
  to_addresses?: string | null;
  body_html: string | null;
  body_text: string | null;
}

function renderQuoteBody(msg: QuoteMessageLike): string {
  if (msg.body_html) return sanitizeHtml(msg.body_html);
  const text = msg.body_text ?? "";
  return escapeHtml(text).replace(/\r?\n/g, "<br>");
}

/**
 * Build TipTap-friendly reply quote HTML using <blockquote> so indentation and
 * left border are preserved cleanly inside the rich-text editor and sent HTML.
 */
export function buildReplyQuoteHtml(msg: QuoteMessageLike): string {
  const date = escapeHtml(new Date(msg.date).toLocaleString());
  const from = msg.from_name
    ? `${escapeHtml(msg.from_name)} &lt;${escapeHtml(msg.from_address ?? "")}&gt;`
    : escapeHtml(msg.from_address ?? "Unknown");
  const body = renderQuoteBody(msg);
  return `<p></p><blockquote style="border-left:3px solid #cbd5e1;padding-left:12px;margin:12px 0;color:#64748b"><p>On ${date}, ${from} wrote:</p>${body}</blockquote>`;
}

/**
 * Build TipTap-friendly forwarded message HTML with an editable empty line at top.
 */
export function buildForwardQuoteHtml(msg: QuoteMessageLike): string {
  const date = escapeHtml(new Date(msg.date).toLocaleString());
  const from = msg.from_name
    ? `${escapeHtml(msg.from_name)} &lt;${escapeHtml(msg.from_address ?? "")}&gt;`
    : escapeHtml(msg.from_address ?? "");
  const body = renderQuoteBody(msg);
  return `<p></p><hr><p><strong>---------- Forwarded message ---------</strong><br>From: ${from}<br>Date: ${date}<br>Subject: ${escapeHtml(msg.subject ?? "")}<br>To: ${escapeHtml(msg.to_addresses ?? "")}</p>${body}`;
}

/**
 * Merge an AI-generated reply draft above any existing quoted reply block
 * so the quoted original thread below stays intact.
 */
export function mergeReplyDraftHtml(existingHtml: string, draftHtml: string): string {
  const trimmed = draftHtml.trim();
  if (!trimmed) return existingHtml;

  const normalizedDraft = /<[a-z][\s\S]*>/i.test(trimmed)
    ? trimmed
    : trimmed
        .split(/\r?\n\r?\n/)
        .map((para) => `<p>${escapeHtml(para).replace(/\r?\n/g, "<br>")}</p>`)
        .join("");

  const quoteMatch = /<blockquote[\s>]/i.exec(existingHtml);
  if (quoteMatch) {
    return `${normalizedDraft}${existingHtml.slice(quoteMatch.index)}`;
  }

  return normalizedDraft;
}
