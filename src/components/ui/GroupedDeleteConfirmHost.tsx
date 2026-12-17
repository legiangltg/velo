import { AlertTriangle } from "lucide-react";
import { ConfirmDialog } from "./ConfirmDialog";
import { useConfirmDialogStore } from "@/stores/confirmDialogStore";
import { useTranslation } from "@/i18n";

export function GroupedDeleteConfirmHost() {
  const { t } = useTranslation();
  const request = useConfirmDialogStore((s) => s.groupedDeleteRequest);
  const resolveGroupedDelete = useConfirmDialogStore((s) => s.resolveGroupedDelete);

  if (!request) return null;

  const { groupedThreadCount, totalMessageCount, permanent } = request;
  const isSingleGrouped = groupedThreadCount === 1;

  const title = permanent
    ? t("confirm.groupedDeletePermanentTitle")
    : t("confirm.groupedDeleteTrashTitle");

  const confirmLabel = permanent
    ? t("action.deletePermanent")
    : t("confirm.groupedDeleteTrashConfirm");

  const bodyText = isSingleGrouped
    ? permanent
      ? t("confirm.groupedDeleteSinglePermanentMessage", { count: totalMessageCount })
      : t("confirm.groupedDeleteSingleTrashMessage", { count: totalMessageCount })
    : permanent
      ? t("confirm.groupedDeleteMultiPermanentMessage", {
          threadCount: groupedThreadCount,
          messageCount: totalMessageCount,
        })
      : t("confirm.groupedDeleteMultiTrashMessage", {
          threadCount: groupedThreadCount,
          messageCount: totalMessageCount,
        });

  return (
    <ConfirmDialog
      isOpen
      onClose={() => resolveGroupedDelete(false)}
      onConfirm={() => resolveGroupedDelete(true)}
      title={title}
      variant="danger"
      confirmLabel={confirmLabel}
      cancelLabel={t("common.cancel")}
      message={
        <div className="flex items-start gap-2.5">
          <AlertTriangle size={18} className="text-error shrink-0 mt-0.5" />
          <div className="space-y-1.5">
            <div className="inline-flex items-center px-2 py-0.5 text-xs font-semibold text-accent bg-accent/15 border border-accent/30 rounded-full">
              {t("thread.messagesMany", { count: totalMessageCount })}
            </div>
            <p className="text-sm text-text-secondary leading-relaxed">{bodyText}</p>
          </div>
        </div>
      }
    />
  );
}
