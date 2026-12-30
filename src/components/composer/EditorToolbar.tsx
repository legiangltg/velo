import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { InputDialog } from "@/components/ui/InputDialog";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Code,
  Highlighter,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Palette,
  Quote,
  Redo2,
  RemoveFormatting,
  Sparkles,
  Strikethrough,
  Underline,
  Undo2,
  Unlink,
} from "lucide-react";
import {
  FONT_SIZE_OPTIONS,
  HIGHLIGHT_SWATCHES,
  TEXT_COLOR_SWATCHES,
  insertImageFilesIntoEditor,
} from "./editorConfig";
import { useTranslation } from "@/i18n";

interface EditorToolbarProps {
  editor: Editor | null;
  onToggleAiAssist?: () => void;
  aiAssistOpen?: boolean;
  compact?: boolean;
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^(https?:|mailto:|tel:)/i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function EditorToolbar({
  editor,
  onToggleAiAssist,
  aiAssistOpen,
  compact = false,
}: EditorToolbarProps) {
  const { t } = useTranslation();
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const popoverContainerRef = useRef<HTMLDivElement | null>(null);
  const [showLinkDialog, setShowLinkDialog] = useState(false);
  const [openMenu, setOpenMenu] = useState<"color" | "highlight" | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        popoverContainerRef.current &&
        !popoverContainerRef.current.contains(e.target as Node)
      ) {
        setOpenMenu(null);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [openMenu]);

  if (!editor) return null;

  const hasExtension = (name: string) =>
    Boolean(editor.extensionManager?.extensions.some((ext) => ext.name === name));

  const supportsColor = hasExtension("color") || hasExtension("textStyle");
  const supportsFontSize = hasExtension("fontSize");
  const supportsHighlight = hasExtension("highlight");
  const supportsTextAlign = hasExtension("textAlign");

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (files.length > 0) {
      insertImageFilesIntoEditor(editor, files);
    }
    if (imageInputRef.current) imageInputRef.current.value = "";
  };

  const iconBtn = (
    icon: React.ReactNode,
    isActive: boolean,
    onClick: () => void,
    title: string,
    disabled = false,
  ) => (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={`p-1.5 rounded transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${isActive
        ? "bg-accent/15 text-accent"
        : "text-text-secondary hover:bg-bg-hover hover:text-text-primary"
        }`}
    >
      {icon}
    </button>
  );

  const currentBlockValue = editor.isActive("heading", { level: 1 })
    ? "h1"
    : editor.isActive("heading", { level: 2 })
      ? "h2"
      : editor.isActive("heading", { level: 3 })
        ? "h3"
        : "p";

  const handleBlockChange = (val: string) => {
    const chain = editor.chain().focus();
    if (val === "h1") chain.setHeading({ level: 1 }).run();
    else if (val === "h2") chain.setHeading({ level: 2 }).run();
    else if (val === "h3") chain.setHeading({ level: 3 }).run();
    else chain.setParagraph().run();
  };

  const textStyleAttrs = supportsColor
    ? (editor.getAttributes("textStyle") as { color?: string; fontSize?: string })
    : {};
  const currentColor = textStyleAttrs.color ?? "";
  const currentFontSize = textStyleAttrs.fontSize ?? "";
  const currentHighlight = supportsHighlight
    ? ((editor.getAttributes("highlight") as { color?: string }).color ?? "")
    : "";

  const handleFontSizeChange = (size: string) => {
    const chain = editor.chain().focus();
    if (!size) {
      chain.unsetFontSize().run();
    } else {
      chain.setFontSize(size).run();
    }
  };

  const divider = <div className="w-px h-4 bg-border-primary mx-1 shrink-0" />;

  return (
    <div
      ref={popoverContainerRef}
      className={`flex items-center gap-0.5 px-3 border-b border-border-secondary bg-bg-secondary flex-wrap select-none ${compact ? "py-1" : "py-1.5"
        }`}
    >
      {!compact && (
        <>
          {/* Paragraph / Heading selector */}
          <select
            aria-label={t("editor.textStyle")}
            title={t("editor.textStyle")}
            value={currentBlockValue}
            onChange={(e) => handleBlockChange(e.target.value)}
            className="h-7 px-1.5 text-xs bg-transparent text-text-secondary hover:bg-bg-hover rounded border border-transparent hover:border-border-primary outline-none cursor-pointer"
          >
            <option value="p">{t("editor.normal")}</option>
            <option value="h1">{t("editor.heading1")}</option>
            <option value="h2">{t("editor.heading2")}</option>
            <option value="h3">{t("editor.heading3")}</option>
          </select>

          {/* Font size selector */}
          {supportsFontSize && (
            <select
              aria-label={t("editor.fontSize")}
              title={t("editor.fontSize")}
              value={currentFontSize}
              onChange={(e) => handleFontSizeChange(e.target.value)}
              className="h-7 px-1.5 text-xs bg-transparent text-text-secondary hover:bg-bg-hover rounded border border-transparent hover:border-border-primary outline-none cursor-pointer"
            >
              <option value="">{t("editor.sizeDefault")}</option>
              {FONT_SIZE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          )}
          {divider}
        </>
      )}

      {/* Text formatting */}
      {iconBtn(
        <Bold size={14} />,
        editor.isActive("bold"),
        () => editor.chain().focus().toggleBold().run(),
        t("editor.bold"),
      )}
      {iconBtn(
        <Italic size={14} />,
        editor.isActive("italic"),
        () => editor.chain().focus().toggleItalic().run(),
        t("editor.italic"),
      )}
      {iconBtn(
        <Underline size={14} />,
        editor.isActive("underline"),
        () => editor.chain().focus().toggleUnderline().run(),
        t("editor.underline"),
      )}
      {iconBtn(
        <Strikethrough size={14} />,
        editor.isActive("strike"),
        () => editor.chain().focus().toggleStrike().run(),
        t("editor.strike"),
      )}

      {/* Text Color & Highlight */}
      {(supportsColor || supportsHighlight) && (
        <div className="relative flex items-center gap-0.5">
          {supportsColor && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setOpenMenu((m) => (m === "color" ? null : "color"))}
              title={t("editor.textColor")}
              aria-label={t("editor.textColor")}
              className={`p-1.5 rounded transition-colors flex flex-col items-center justify-center ${openMenu === "color" || currentColor
                ? "bg-accent/15 text-accent"
                : "text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                }`}
            >
              <Palette size={13} />
              <span
                className="w-3.5 h-0.5 rounded-full mt-0.5"
                style={{ backgroundColor: currentColor || "currentColor" }}
              />
            </button>
          )}

          {supportsHighlight && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() =>
                setOpenMenu((m) => (m === "highlight" ? null : "highlight"))
              }
              title={t("editor.highlight")}
              aria-label={t("editor.highlight")}
              className={`p-1.5 rounded transition-colors flex flex-col items-center justify-center ${openMenu === "highlight" || currentHighlight
                ? "bg-accent/15 text-accent"
                : "text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                }`}
            >
              <Highlighter size={13} />
              <span
                className="w-3.5 h-0.5 rounded-full mt-0.5"
                style={{ backgroundColor: currentHighlight || "transparent" }}
              />
            </button>
          )}

          {openMenu === "color" && (
            <div className="absolute top-full left-0 mt-1 p-2 bg-bg-primary border border-border-primary rounded-lg shadow-lg z-50 flex items-center gap-1.5">
              {TEXT_COLOR_SWATCHES.map((swatch) => (
                <button
                  key={swatch.label}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const chain = editor.chain().focus();
                    if (!swatch.value) chain.unsetColor().run();
                    else chain.setColor(swatch.value).run();
                    setOpenMenu(null);
                  }}
                  title={swatch.label}
                  className={`w-5 h-5 rounded-full border transition-transform hover:scale-110 flex items-center justify-center text-[10px] ${currentColor === swatch.value
                    ? "ring-2 ring-accent ring-offset-1 border-accent"
                    : "border-border-primary"
                    }`}
                  style={{
                    backgroundColor: swatch.value || "transparent",
                  }}
                >
                  {!swatch.value && "×"}
                </button>
              ))}
            </div>
          )}

          {openMenu === "highlight" && (
            <div className="absolute top-full left-6 mt-1 p-2 bg-bg-primary border border-border-primary rounded-lg shadow-lg z-50 flex items-center gap-1.5">
              {HIGHLIGHT_SWATCHES.map((swatch) => (
                <button
                  key={swatch.label}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const chain = editor.chain().focus();
                    if (!swatch.value) chain.unsetHighlight().run();
                    else chain.toggleHighlight({ color: swatch.value }).run();
                    setOpenMenu(null);
                  }}
                  title={swatch.label}
                  className={`w-5 h-5 rounded-full border transition-transform hover:scale-110 flex items-center justify-center text-[10px] ${currentHighlight === swatch.value
                    ? "ring-2 ring-accent ring-offset-1 border-accent"
                    : "border-border-primary"
                    }`}
                  style={{
                    backgroundColor: swatch.value || "transparent",
                  }}
                >
                  {!swatch.value && "×"}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {divider}

      {/* Lists & Blocks */}
      {iconBtn(
        <List size={14} />,
        editor.isActive("bulletList"),
        () => editor.chain().focus().toggleBulletList().run(),
        t("editor.bulletList"),
      )}
      {iconBtn(
        <ListOrdered size={14} />,
        editor.isActive("orderedList"),
        () => editor.chain().focus().toggleOrderedList().run(),
        t("editor.orderedList"),
      )}
      {iconBtn(
        <Quote size={14} />,
        editor.isActive("blockquote"),
        () => editor.chain().focus().toggleBlockquote().run(),
        t("editor.quote"),
      )}
      {!compact && (
        <>
          {iconBtn(
            <Code size={14} />,
            editor.isActive("codeBlock"),
            () => editor.chain().focus().toggleCodeBlock().run(),
            t("editor.codeBlock"),
          )}
          {iconBtn(
            <Minus size={14} />,
            false,
            () => editor.chain().focus().setHorizontalRule().run(),
            t("editor.divider"),
          )}
        </>
      )}

      {/* Alignment */}
      {supportsTextAlign && (
        <>
          {divider}
          {iconBtn(
            <AlignLeft size={14} />,
            editor.isActive({ textAlign: "left" }),
            () => editor.chain().focus().setTextAlign("left").run(),
            t("editor.alignLeft"),
          )}
          {iconBtn(
            <AlignCenter size={14} />,
            editor.isActive({ textAlign: "center" }),
            () => editor.chain().focus().setTextAlign("center").run(),
            t("editor.alignCenter"),
          )}
          {iconBtn(
            <AlignRight size={14} />,
            editor.isActive({ textAlign: "right" }),
            () => editor.chain().focus().setTextAlign("right").run(),
            t("editor.alignRight"),
          )}
        </>
      )}

      {divider}

      {/* Link & Image */}
      {iconBtn(
        editor.isActive("link") ? <Unlink size={14} /> : <Link2 size={14} />,
        editor.isActive("link"),
        () => {
          if (editor.isActive("link")) {
            editor.chain().focus().unsetLink().run();
          } else {
            setShowLinkDialog(true);
          }
        },
        editor.isActive("link") ? t("editor.removeLink") : t("editor.insertLink"),
      )}

      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={handleImageSelect}
      />
      {iconBtn(
        <ImagePlus size={14} />,
        false,
        () => imageInputRef.current?.click(),
        t("editor.insertImage"),
      )}

      {iconBtn(
        <RemoveFormatting size={14} />,
        false,
        () => editor.chain().focus().unsetAllMarks().clearNodes().run(),
        t("editor.clearFormatting"),
      )}

      <div className="flex-1" />

      {onToggleAiAssist && (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onToggleAiAssist}
          title={t("editor.aiAssist")}
          className={`px-2 py-1 text-xs rounded hover:bg-bg-hover transition-colors flex items-center gap-1 ${aiAssistOpen
            ? "bg-accent/15 text-accent font-medium"
            : "text-text-secondary hover:text-text-primary"
            }`}
        >
          <Sparkles size={13} />
          <span>AI</span>
        </button>
      )}

      {!compact && (
        <>
          {iconBtn(
            <Undo2 size={14} />,
            false,
            () => editor.chain().focus().undo().run(),
            t("editor.undo"),
            !editor.can().undo(),
          )}
          {iconBtn(
            <Redo2 size={14} />,
            false,
            () => editor.chain().focus().redo().run(),
            t("editor.redo"),
            !editor.can().redo(),
          )}
        </>
      )}

      <InputDialog
        isOpen={showLinkDialog}
        onClose={() => setShowLinkDialog(false)}
        onSubmit={(values) => {
          const normalized = normalizeUrl(values.url ?? "");
          if (normalized) {
            editor.chain().focus().setLink({ href: normalized }).run();
          }
        }}
        title={t("editor.linkDialogTitle")}
        fields={[{ key: "url", label: "URL", placeholder: "https://example.com" }]}
        submitLabel={t("editor.linkDialogSubmit")}
      />
    </div>
  );
}
