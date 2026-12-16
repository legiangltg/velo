import { Download, Eye, ExternalLink, FolderOpen } from "lucide-react";
import { formatFileSize, getFileIcon, canPreview } from "@/utils/fileTypeHelpers";
import type { AttachmentWithContext } from "@/services/db/attachments";
import { useTranslation } from "@/i18n";

interface AttachmentListItemProps {
  attachment: AttachmentWithContext;
  onPreview: () => void;
  onOpenDefault?: () => void;
  onDownload: () => void;
  onJumpToEmail: () => void;
}

function formatShortDate(timestamp: number | null, dateLocale: string): string {
  if (!timestamp) return "";
  return new Date(timestamp).toLocaleDateString(dateLocale, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function AttachmentListItem({ attachment, onPreview, onOpenDefault, onDownload, onJumpToEmail }: AttachmentListItemProps) {
  const { t, dateLocale } = useTranslation();
  const previewable = canPreview(attachment.mime_type, attachment.filename);
  const senderName = attachment.from_name || attachment.from_address || t("common.unknown");

  return (
    <div className="group flex items-center gap-3 px-3 py-2 hover:bg-bg-hover rounded-md transition-colors">
      {/* Icon */}
      <span className="text-lg shrink-0 w-7 text-center">{getFileIcon(attachment.mime_type)}</span>

      {/* Filename */}
      <span className="text-sm text-text-primary truncate min-w-0 flex-1" title={attachment.filename ?? undefined}>
        {attachment.filename ?? t("attachmentLib.unnamed")}
      </span>

      {/* Sender */}
      <span className="text-xs text-text-secondary truncate w-36 shrink-0 hidden md:block" title={senderName}>
        {senderName}
      </span>

      {/* Date */}
      <span className="text-xs text-text-tertiary w-24 shrink-0 text-right hidden md:block">
        {formatShortDate(attachment.date, dateLocale)}
      </span>

      {/* Size */}
      <span className="text-xs text-text-tertiary w-16 shrink-0 text-right">
        {attachment.size != null ? formatFileSize(attachment.size) : ""}
      </span>

      {/* Actions */}
      <div className="flex gap-1 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
        {previewable ? (
          <button
            onClick={onPreview}
            className="p-1.5 rounded-md text-text-secondary hover:text-text-primary hover:bg-bg-secondary transition-colors"
            title={t("attachment.preview")}
          >
            <Eye size={14} />
          </button>
        ) : onOpenDefault && (
          <button
            onClick={onOpenDefault}
            className="p-1.5 rounded-md text-text-secondary hover:text-text-primary hover:bg-bg-secondary transition-colors"
            title={t("attachment.openWithDefault")}
          >
            <FolderOpen size={14} />
          </button>
        )}
        <button
          onClick={onDownload}
          className="p-1.5 rounded-md text-text-secondary hover:text-text-primary hover:bg-bg-secondary transition-colors"
          title={t("attachment.download")}
        >
          <Download size={14} />
        </button>
        <button
          onClick={onJumpToEmail}
          className="p-1.5 rounded-md text-text-secondary hover:text-text-primary hover:bg-bg-secondary transition-colors"
          title={t("attachmentLib.jumpToEmail")}
        >
          <ExternalLink size={14} />
        </button>
      </div>
    </div>
  );
}
