import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { ConfirmDialog } from "./ConfirmDialog";
import { useConfirmDialogStore } from "@/stores/confirmDialogStore";
import { useLabelStore } from "@/stores/labelStore";
import { useTranslation } from "@/i18n";

export function GroupedDeleteConfirmHost() {
  const { t } = useTranslation();
  const request = useConfirmDialogStore((s) => s.groupedDeleteRequest);
  const resolveGroupedDelete = useConfirmDialogStore((s) => s.resolveGroupedDelete);
  const labelErrorRequest = useConfirmDialogStore((s) => s.labelDeleteErrorRequest);
  const closeLabelDeleteError = useConfirmDialogStore((s) => s.closeLabelDeleteError);
  const [removingLocal, setRemovingLocal] = useState(false);

  const handleForceLocalLabelDelete = async () => {
    if (!labelErrorRequest || removingLocal) return;
    setRemovingLocal(true);
    try {
      await useLabelStore
        .getState()
        .deleteLabel(labelErrorRequest.accountId, labelErrorRequest.labelId, {
          localOnly: true,
        });
    } catch (err) {
      console.error("Failed to remove label locally:", err);
    } finally {
      setRemovingLocal(false);
      closeLabelDeleteError();
    }
  };

  if (request) {
    const {
      groupedThreadCount,
      totalMessageCount,
      permanent,
      isUngroupedPermanent,
      selectedCount,
    } = request;

    if (isUngroupedPermanent) {
      const count = selectedCount ?? 1;
      return (
        <ConfirmDialog
          isOpen
          onClose={() => resolveGroupedDelete(false)}
          onConfirm={() => resolveGroupedDelete(true)}
          title={t("confirm.permanentDeleteTitle")}
          variant="danger"
          confirmLabel={t("action.deletePermanent")}
          cancelLabel={t("common.cancel")}
          message={
            <div className="flex items-start gap-2.5">
              <AlertTriangle size={18} className="text-error shrink-0 mt-0.5" />
              <p className="text-sm text-text-secondary leading-relaxed">
                {count === 1
                  ? t("confirm.permanentDeleteMessageOne")
                  : t("confirm.permanentDeleteMessageMany", { count })}
              </p>
            </div>
          }
        />
      );
    }

    const isSingleGrouped = groupedThreadCount === 1;
    const isDraftsOnly = Boolean(request.draftsOnly);

    const title = isDraftsOnly
      ? t("confirm.draftsGroupedDeleteTitle")
      : permanent
        ? t("confirm.groupedDeletePermanentTitle")
        : t("confirm.groupedDeleteTrashTitle");

    const confirmLabel = isDraftsOnly
      ? t("action.deleteDraft")
      : permanent
        ? t("action.deletePermanent")
        : t("confirm.groupedDeleteTrashConfirm");

    const bodyText = isDraftsOnly
      ? isSingleGrouped
        ? t("confirm.draftsGroupedDeleteSingleMessage", { count: totalMessageCount })
        : t("confirm.draftsGroupedDeleteMultiMessage", {
            threadCount: groupedThreadCount,
            messageCount: totalMessageCount,
          })
      : isSingleGrouped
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

  if (labelErrorRequest) {
    return (
      <ConfirmDialog
        isOpen
        onClose={closeLabelDeleteError}
        onConfirm={() => void handleForceLocalLabelDelete()}
        title={t("confirm.labelDeleteErrorTitle", { name: labelErrorRequest.labelName })}
        variant="danger"
        confirmLabel={t("confirm.labelDeleteLocalOnlyConfirm")}
        cancelLabel={t("common.close")}
        loading={removingLocal}
        message={
          <div className="flex items-start gap-2.5">
            <AlertTriangle size={18} className="text-error shrink-0 mt-0.5" />
            <div className="space-y-2">
              <p className="text-sm text-text-secondary leading-relaxed">
                {t("confirm.labelDeleteErrorMessage", {
                  name: labelErrorRequest.labelName,
                  error: labelErrorRequest.errorMessage,
                })}
              </p>
              <p className="text-xs text-text-tertiary leading-relaxed">
                {t("confirm.labelDeleteLocalOnlyHint")}
              </p>
            </div>
          </div>
        }
      />
    );
  }

  return null;
}
