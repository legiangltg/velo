import { useState, useEffect, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import { Languages, X, Copy, Check, Loader2 } from "lucide-react";
import { isAiAvailable } from "@/services/ai/providerManager";
import { translateSelectedText } from "@/services/ai/aiService";
import { useTranslation } from "@/i18n";

export const SELECTION_EVENT = "velo-text-selection";
export const SELECTION_CLEAR_EVENT = "velo-text-selection-clear";

export interface TextSelectionDetail {
  text: string;
  x: number;
  y: number;
}

const VIETNAMESE_CHAR_REGEX =
  /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ]/;

/**
 * If selected text contains Vietnamese diacritics, default target to English;
 * otherwise default target to Vietnamese.
 */
export function detectDefaultTranslateTarget(text: string): "en" | "vi" {
  return VIETNAMESE_CHAR_REGEX.test(text) ? "en" : "vi";
}

export function dispatchTextSelection(detail: TextSelectionDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<TextSelectionDetail>(SELECTION_EVENT, { detail }));
}

export function dispatchClearTextSelection(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(SELECTION_CLEAR_EVENT));
}

export function SelectionTranslator() {
  const { t } = useTranslation();
  const [selection, setSelection] = useState<TextSelectionDetail | null>(null);
  const [mode, setMode] = useState<"pill" | "panel">("pill");
  const [targetLang, setTargetLang] = useState<"en" | "vi">("vi");
  const [translatedText, setTranslatedText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const requestIdRef = useRef(0);

  const close = useCallback(() => {
    requestIdRef.current++;
    setSelection(null);
    setMode("pill");
    setTranslatedText(null);
    setError(null);
    setLoading(false);
    setCopied(false);
  }, []);

  const openForSelection = useCallback(async (detail: TextSelectionDetail) => {
    const clean = detail.text.trim();
    if (clean.length < 2) return;
    const available = await isAiAvailable();
    if (!available) return;

    requestIdRef.current++;
    setSelection({ ...detail, text: clean });
    setTargetLang(detectDefaultTranslateTarget(clean));
    setMode("pill");
    setTranslatedText(null);
    setError(null);
    setLoading(false);
    setCopied(false);
  }, []);

  // Listen to selections inside EmailRenderer iframes and global document
  useEffect(() => {
    const onIframeSelect = (e: Event) => {
      const custom = e as CustomEvent<TextSelectionDetail>;
      if (custom.detail?.text) {
        openForSelection(custom.detail);
      }
    };
    const onIframeClear = () => close();

    const handleDocSelectCheck = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (target && containerRef.current?.contains(target)) return;
      if (target instanceof HTMLInputElement && target.type === "password") return;

      setTimeout(() => {
        const sel = window.getSelection();
        const text = sel?.toString().trim() ?? "";
        if (text.length >= 2 && sel && sel.rangeCount > 0) {
          const anchorNode = sel.anchorNode;
          const anchorEl =
            anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement;
          if (anchorEl && containerRef.current?.contains(anchorEl)) return;

          const rect = sel.getRangeAt(0).getBoundingClientRect();
          if (rect.width > 0 || rect.height > 0) {
            openForSelection({
              text,
              x: rect.left + rect.width / 2,
              y: rect.bottom + 8,
            });
            return;
          }
        }
        // Fallback for selections inside input/textarea
        if (
          target instanceof HTMLTextAreaElement ||
          (target instanceof HTMLInputElement && target.type !== "password")
        ) {
          const start = target.selectionStart ?? 0;
          const end = target.selectionEnd ?? 0;
          if (end > start) {
            const sub = target.value.slice(start, end).trim();
            if (sub.length >= 2) {
              const r = target.getBoundingClientRect();
              openForSelection({
                text: sub,
                x: r.left + r.width / 2,
                y: r.bottom + 8,
              });
              return;
            }
          }
        }
      }, 15);
    };

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && containerRef.current?.contains(target)) return;
      close();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.shiftKey || (e.ctrlKey && e.key.toLowerCase() === "a")) {
        handleDocSelectCheck(e);
      }
    };

    window.addEventListener(SELECTION_EVENT, onIframeSelect);
    window.addEventListener(SELECTION_CLEAR_EVENT, onIframeClear);
    document.addEventListener("mouseup", handleDocSelectCheck);
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keyup", handleKeyUp);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener(SELECTION_EVENT, onIframeSelect);
      window.removeEventListener(SELECTION_CLEAR_EVENT, onIframeClear);
      document.removeEventListener("mouseup", handleDocSelectCheck);
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keyup", handleKeyUp);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [openForSelection, close]);

  const handleTranslate = useCallback(
    async (lang: "en" | "vi") => {
      if (!selection) return;
      const reqId = ++requestIdRef.current;
      setTargetLang(lang);
      setMode("panel");
      setLoading(true);
      setError(null);
      setCopied(false);

      try {
        const result = await translateSelectedText(selection.text, lang);
        if (requestIdRef.current !== reqId) return;
        setTranslatedText(result);
      } catch (err) {
        if (requestIdRef.current !== reqId) return;
        setError(err instanceof Error ? err.message : t("ai.translateError"));
      } finally {
        if (requestIdRef.current === reqId) {
          setLoading(false);
        }
      }
    },
    [selection, t],
  );

  const handleCopy = useCallback(async () => {
    if (!translatedText) return;
    try {
      await navigator.clipboard.writeText(translatedText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard might fail in non-secure environments
    }
  }, [translatedText]);

  if (!selection) return null;

  const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
  const vh = typeof window !== "undefined" ? window.innerHeight : 768;
  const boxWidth = mode === "panel" ? 380 : 250;
  const boxHeight = mode === "panel" ? 260 : 40;
  const left = Math.max(12, Math.min(selection.x - boxWidth / 2, vw - boxWidth - 12));
  const top = Math.max(12, Math.min(selection.y, vh - boxHeight - 12));

  return createPortal(
    <div
      ref={containerRef}
      data-selection-translator
      style={{ position: "fixed", left, top, zIndex: 70 }}
      className="select-text"
    >
      {mode === "pill" ? (
        <div className="flex items-center gap-1 px-2 py-1 rounded-full bg-bg-primary border border-border-primary shadow-lg glass-modal text-xs">
          <Languages size={13} className="text-accent shrink-0" />
          <button
            type="button"
            onClick={() => handleTranslate("vi")}
            className={`px-2 py-0.5 rounded-full transition-colors ${
              targetLang === "vi"
                ? "bg-accent text-white font-medium"
                : "text-text-secondary hover:bg-bg-hover hover:text-text-primary"
            }`}
            title={t("ai.translateToVi")}
          >
            VI
          </button>
          <button
            type="button"
            onClick={() => handleTranslate("en")}
            className={`px-2 py-0.5 rounded-full transition-colors ${
              targetLang === "en"
                ? "bg-accent text-white font-medium"
                : "text-text-secondary hover:bg-bg-hover hover:text-text-primary"
            }`}
            title={t("ai.translateToEn")}
          >
            EN
          </button>
          <button
            type="button"
            onClick={close}
            className="p-0.5 text-text-tertiary hover:text-text-primary"
            aria-label={t("common.close")}
          >
            <X size={12} />
          </button>
        </div>
      ) : (
        <div className="w-[380px] max-w-[calc(100vw-24px)] rounded-xl bg-bg-primary border border-border-primary shadow-2xl glass-modal overflow-hidden">
          <div className="flex items-center justify-between px-3 py-2 border-b border-border-secondary bg-bg-secondary">
            <div className="flex items-center gap-1.5">
              <Languages size={14} className="text-accent" />
              <span className="text-xs font-semibold text-text-primary">
                {t("ai.translateTitle")}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => handleTranslate("vi")}
                disabled={loading}
                className={`px-2 py-0.5 text-[0.6875rem] rounded transition-colors ${
                  targetLang === "vi"
                    ? "bg-accent text-white font-medium"
                    : "text-text-secondary hover:bg-bg-hover"
                }`}
                title={t("ai.translateToVi")}
              >
                Tiếng Việt
              </button>
              <button
                type="button"
                onClick={() => handleTranslate("en")}
                disabled={loading}
                className={`px-2 py-0.5 text-[0.6875rem] rounded transition-colors ${
                  targetLang === "en"
                    ? "bg-accent text-white font-medium"
                    : "text-text-secondary hover:bg-bg-hover"
                }`}
                title={t("ai.translateToEn")}
              >
                English
              </button>
              <button
                type="button"
                onClick={close}
                className="p-1 text-text-tertiary hover:text-text-primary"
                aria-label={t("common.close")}
              >
                <X size={13} />
              </button>
            </div>
          </div>

          <div className="p-3 space-y-2.5 max-h-64 overflow-y-auto">
            <p className="text-[0.6875rem] text-text-tertiary line-clamp-2 border-l-2 border-border-primary pl-2">
              {selection.text}
            </p>

            {loading ? (
              <div className="flex items-center gap-2 py-2 text-xs text-text-secondary">
                <Loader2 size={14} className="animate-spin text-accent" />
                <span>{t("ai.translating")}</span>
              </div>
            ) : error ? (
              <p className="text-xs text-danger">{error}</p>
            ) : (
              translatedText && (
                <div className="space-y-2">
                  <p className="text-xs text-text-primary leading-relaxed whitespace-pre-wrap">
                    {translatedText}
                  </p>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleCopy}
                      className="flex items-center gap-1 px-2 py-1 text-[0.6875rem] text-text-secondary hover:text-text-primary bg-bg-tertiary hover:bg-bg-hover rounded border border-border-secondary transition-colors"
                    >
                      {copied ? <Check size={11} className="text-success" /> : <Copy size={11} />}
                      {copied ? t("ai.translateCopied") : t("ai.translateCopy")}
                    </button>
                  </div>
                </div>
              )
            )}
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
