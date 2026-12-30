import { useRef } from "react";
import { CSSTransition } from "react-transition-group";
import { Loader2, RotateCcw, X } from "lucide-react";
import { useActionToastStore } from "@/stores/actionToastStore";
import { useTranslation } from "@/i18n";

export function ActionToastHost() {
  const { t } = useTranslation();
  const current = useActionToastStore((s) => s.current);
  const undoing = useActionToastStore((s) => s.undoing);
  const dismiss = useActionToastStore((s) => s.dismiss);
  const triggerUndo = useActionToastStore((s) => s.triggerUndo);
  const toastRef = useRef<HTMLDivElement>(null);

  let text = current?.message ?? "";
  if (current?.kind === "archive") {
    text =
      current.count > 1
        ? t("toast.archivedMany", { count: current.count })
        : t("toast.archivedOne");
  } else if (current?.kind === "trash") {
    text =
      current.count > 1
        ? t("toast.trashedMany", { count: current.count })
        : t("toast.trashedOne");
  } else if (current?.kind === "spam") {
    text =
      current.count > 1
        ? t("toast.spammedMany", { count: current.count })
        : t("toast.spammedOne");
  }

  return (
    <CSSTransition
      nodeRef={toastRef}
      in={Boolean(current)}
      timeout={200}
      classNames="toast"
      unmountOnExit
    >
      <div
        ref={toastRef}
        role="status"
        aria-live="polite"
        className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 bg-text-primary text-bg-primary rounded-lg shadow-xl border border-white/10 px-4 py-2.5 flex items-center gap-3 text-sm"
      >
        <span>{text}</span>
        {current && current.undoActions.length > 0 && (
          <button
            type="button"
            onClick={() => void triggerUndo()}
            disabled={undoing}
            className="inline-flex items-center gap-1 font-medium text-accent hover:underline disabled:opacity-50 cursor-pointer"
          >
            {undoing ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />}
            <span>{t("common.undo")}</span>
          </button>
        )}
        <button
          type="button"
          onClick={dismiss}
          aria-label={t("common.dismiss")}
          className="opacity-70 hover:opacity-100 p-0.5 cursor-pointer"
        >
          <X size={14} />
        </button>
      </div>
    </CSSTransition>
  );
}
