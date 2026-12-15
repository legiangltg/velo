import { useState, useCallback, useRef, useEffect } from "react";
import { getAttachmentsForMessage, type DbAttachment } from "@/services/db/attachments";
import { Modal } from "@/components/ui/Modal";
import { AttachmentPreviewContent } from "@/components/ui/AttachmentPreviewContent";
import {
  fetchAttachmentBytes,
  saveAttachmentBytes,
  openAttachmentBytesWithDefaultApp,
  saveMultipleAttachmentsToDirectory,
} from "@/utils/attachmentDownload";
import { Download, ExternalLink, Loader2 } from "lucide-react";
import { formatFileSize, isPdf, isText, canPreview, getFileIcon } from "@/utils/fileTypeHelpers";
import { useTranslation } from "@/i18n";

/** Dedup attachments by filename+size (content-based) */
function dedup(attachments: DbAttachment[]): DbAttachment[] {
  const seen = new Set<string>();
  return attachments.filter((a) => {
    const key = `${a.filename}:${a.size}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

interface AttachmentListProps {
  accountId: string;
  messageId: string;
  attachments: DbAttachment[];
  referencedCids?: Set<string>;
  previewAttachment?: DbAttachment | null;
  onPreviewChange?: (attachment: DbAttachment | null) => void;
}

export function AttachmentList({
  accountId,
  messageId,
  attachments,
  referencedCids,
  previewAttachment,
  onPreviewChange,
}: AttachmentListProps) {
  const { t } = useTranslation();
  const [internalPreview, setInternalPreview] = useState<DbAttachment | null>(null);
  const preview = previewAttachment !== undefined ? previewAttachment : internalPreview;
  const setPreview = onPreviewChange ?? setInternalPreview;
  const [downloadingAll, setDownloadingAll] = useState(false);

  // Filter out CID images rendered in the email body and true inline parts, then dedup
  const fileAttachments = dedup(attachments.filter((a) => {
    // Skip attachments whose CID is referenced in the email body (already rendered inline)
    if (a.content_id && referencedCids?.has(a.content_id)) return false;
    // True inline: marked inline with no filename
    if (a.is_inline && !a.filename) return false;
    return true;
  }));

  if (fileAttachments.length === 0) return null;

  const downloadableAttachments = fileAttachments
    .filter((a): a is DbAttachment & { gmail_attachment_id: string } => Boolean(a.gmail_attachment_id));

  const handleDownloadAll = async () => {
    if (downloadingAll || downloadableAttachments.length === 0) return;
    setDownloadingAll(true);
    try {
      await saveMultipleAttachmentsToDirectory(accountId, messageId, downloadableAttachments);
    } catch (err) {
      console.error("Failed to download all attachments:", err);
    } finally {
      setDownloadingAll(false);
    }
  };

  return (
    <>
      <div className="mt-3 pt-3 border-t border-border-secondary">
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="text-xs text-text-tertiary">
            {fileAttachments.length === 1
              ? t("attachment.countOne", { count: fileAttachments.length })
              : t("attachment.countMany", { count: fileAttachments.length })}
          </div>
          {fileAttachments.length > 1 && downloadableAttachments.length > 0 && (
            <button
              type="button"
              onClick={handleDownloadAll}
              disabled={downloadingAll}
              className="inline-flex items-center gap-1 text-xs text-accent hover:text-accent-hover transition-colors disabled:opacity-50"
            >
              {downloadingAll ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Download size={12} />
              )}
              <span>
                {downloadingAll ? t("attachment.downloadingAll") : t("attachment.downloadAll")}
              </span>
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {fileAttachments.map((att) => (
            <button
              key={att.id}
              type="button"
              onClick={() => setPreview(att)}
              className="flex items-center gap-2 px-3 py-1.5 text-xs rounded-md border border-border-primary hover:bg-bg-hover transition-colors"
            >
              <span className="text-text-tertiary">{getFileIcon(att.mime_type)}</span>
              <span className="text-text-secondary truncate max-w-[200px]">
                {att.filename ?? "Unnamed"}
              </span>
              {att.size != null && (
                <span className="text-text-tertiary whitespace-nowrap">
                  {formatFileSize(att.size)}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {preview && (
        <AttachmentPreview
          attachment={preview}
          accountId={accountId}
          messageId={messageId}
          onClose={() => setPreview(null)}
        />
      )}
    </>
  );
}

export function AttachmentPreview({
  attachment,
  accountId,
  messageId,
  onClose,
}: {
  attachment: DbAttachment;
  accountId: string;
  messageId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [openingDefault, setOpeningDefault] = useState(false);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bytesRef = useRef<Uint8Array | null>(null);

  const isPreviewable = canPreview(attachment.mime_type, attachment.filename);

  const fetchData = useCallback(async (): Promise<Uint8Array> => {
    if (bytesRef.current) return bytesRef.current;
    const bytes = await fetchAttachmentBytes(accountId, messageId, attachment.gmail_attachment_id!);
    bytesRef.current = bytes;
    return bytes;
  }, [accountId, messageId, attachment.gmail_attachment_id]);

  const handlePreviewLoad = useCallback(async () => {
    if (!attachment.gmail_attachment_id || !isPreviewable || blobUrl) return;

    setLoading(true);
    try {
      const bytes = await fetchData();
      const effectiveMime = isPdf(attachment.mime_type, attachment.filename)
        ? "application/pdf"
        : isText(attachment.mime_type, attachment.filename)
          ? (attachment.mime_type && attachment.mime_type !== "application/octet-stream"
              ? attachment.mime_type
              : "text/plain")
          : (attachment.mime_type ?? "application/octet-stream");
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: effectiveMime });
      setBlobUrl(URL.createObjectURL(blob));
    } catch (err) {
      console.error("Failed to load preview:", err);
      setError(t("attachment.failedPreview"));
    } finally {
      setLoading(false);
    }
  }, [attachment, isPreviewable, blobUrl, fetchData, t]);

  // Trigger preview load for previewable types
  useEffect(() => {
    if (isPreviewable && !blobUrl && !loading && !error) {
      handlePreviewLoad();
    }
  }, [isPreviewable, blobUrl, loading, error, handlePreviewLoad]);

  const handleDownload = async () => {
    if (!attachment.gmail_attachment_id || saving) return;

    setSaving(true);
    try {
      const bytes = await fetchData();
      await saveAttachmentBytes(bytes, attachment.filename ?? "attachment");
    } catch (err) {
      console.error("Failed to save attachment:", err);
    } finally {
      setSaving(false);
    }
  };

  const handleOpenDefault = async () => {
    if (!attachment.gmail_attachment_id || openingDefault) return;

    setOpeningDefault(true);
    setError(null);
    try {
      const bytes = await fetchData();
      await openAttachmentBytesWithDefaultApp(bytes, attachment.filename ?? "attachment");
    } catch (err) {
      console.error("Failed to open attachment with default app:", err);
      setError(t("attachment.openDefaultError"));
    } finally {
      setOpeningDefault(false);
    }
  };

  const handleClose = () => {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    onClose();
  };

  const header = (
    <div className="px-4 py-3 border-b border-border-primary flex items-center justify-between shrink-0">
      <div className="flex items-center gap-2 min-w-0">
        <span>{getFileIcon(attachment.mime_type)}</span>
        <span className="text-sm font-medium text-text-primary truncate">
          {attachment.filename ?? "Unnamed"}
        </span>
        {attachment.size != null && (
          <span className="text-xs text-text-tertiary whitespace-nowrap">
            ({formatFileSize(attachment.size)})
          </span>
        )}
      </div>
      <div className="flex items-center gap-2 shrink-0 ml-4">
        <button
          onClick={handleOpenDefault}
          disabled={openingDefault}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-text-primary bg-bg-tertiary hover:bg-bg-hover border border-border-primary rounded-md transition-colors disabled:opacity-50"
        >
          {openingDefault ? <Loader2 size={13} className="animate-spin" /> : <ExternalLink size={13} />}
          {openingDefault ? t("attachment.openingDefault") : t("attachment.openWithDefault")}
        </button>
        <button
          onClick={handleDownload}
          disabled={saving}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50"
        >
          <Download size={13} />
          {saving ? t("attachment.saving") : t("attachment.download")}
        </button>
        <button
          onClick={handleClose}
          className="text-text-tertiary hover:text-text-primary text-lg leading-none"
        >
          ×
        </button>
      </div>
    </div>
  );

  return (
    <Modal
      isOpen={true}
      onClose={handleClose}
      title={attachment.filename ?? "Attachment"}
      width="w-[800px]"
      panelClassName="max-w-[90vw] max-h-[85vh] flex flex-col"
      renderHeader={header}
    >
      {/* Allow native right-click in preview (save image, copy, etc.) */}
      <AttachmentPreviewContent
        blobUrl={blobUrl}
        mimeType={attachment.mime_type}
        filename={attachment.filename}
        isPreviewable={isPreviewable}
        loading={loading}
        error={error}
      />
    </Modal>
  );
}

export { getAttachmentsForMessage };
