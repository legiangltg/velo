import { useEffect, useRef, useState } from "react";
import { Eye, Paperclip, X } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { AttachmentPreviewContent } from "@/components/ui/AttachmentPreviewContent";
import { useComposerStore, type ComposerAttachment } from "@/stores/composerStore";
import { readFileAsBase64 } from "@/utils/fileUtils";
import { canPreview, formatFileSize, getFileIcon, isPdf } from "@/utils/fileTypeHelpers";
import { useTranslation } from "@/i18n";

function createComposerAttachmentUrl(att: ComposerAttachment): string {
  const effectiveMime = isPdf(att.mimeType, att.filename)
    ? "application/pdf"
    : att.mimeType;

  if (att.file && att.file.type === effectiveMime) {
    return URL.createObjectURL(att.file);
  }
  if (att.file) {
    return URL.createObjectURL(new Blob([att.file], { type: effectiveMime }));
  }

  const binaryStr = atob(att.content.replace(/\s+/g, ""));
  const bytes = new Uint8Array(binaryStr.length);
  for (let i = 0; i < binaryStr.length; i++) {
    bytes[i] = binaryStr.charCodeAt(i);
  }
  return URL.createObjectURL(new Blob([bytes.buffer], { type: effectiveMime }));
}

const MAX_TOTAL_SIZE = 24 * 1024 * 1024; // 24MB

export function AttachmentPicker() {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const attachments = useComposerStore((s) => s.attachments);
  const addAttachment = useComposerStore((s) => s.addAttachment);
  const removeAttachment = useComposerStore((s) => s.removeAttachment);
  const [previewAttachment, setPreviewAttachment] = useState<ComposerAttachment | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!previewAttachment) {
      setPreviewUrl(null);
      return;
    }
    const url = createComposerAttachmentUrl(previewAttachment);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [previewAttachment]);

  const totalSize = attachments.reduce((sum, a) => sum + a.size, 0);

  const handleFiles = async (files: FileList) => {
    for (const file of Array.from(files)) {
      if (totalSize + file.size > MAX_TOTAL_SIZE) {
        console.warn("Attachment size limit exceeded (24MB)");
        break;
      }
      const content = await readFileAsBase64(file);
      const attachment: ComposerAttachment = {
        id: crypto.randomUUID(),
        file,
        filename: file.name,
        mimeType: file.type || "application/octet-stream",
        size: file.size,
        content,
      };
      addAttachment(attachment);
    }
    // Reset input so re-selecting the same file works
    if (inputRef.current) inputRef.current.value = "";
  };

  return (
    <div className="px-4">
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files) handleFiles(e.target.files);
        }}
      />

      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="flex items-center gap-1 text-xs text-text-tertiary hover:text-text-primary transition-colors py-1"
          title={t("composer.attachFiles")}
        >
          <Paperclip size={14} />
          <span>{t("composer.attach")}</span>
        </button>

        {attachments.map((att) => {
          const previewable = canPreview(att.mimeType, att.filename);
          return (
            <div
              key={att.id}
              className="flex items-center gap-1.5 bg-bg-secondary border border-border-secondary rounded-md px-2 py-1 text-xs"
            >
              {previewable ? (
                <button
                  type="button"
                  onClick={() => setPreviewAttachment(att)}
                  className="flex items-center gap-1 text-text-primary hover:text-accent transition-colors"
                  title={t("attachment.previewFile", { filename: att.filename })}
                >
                  <Eye size={12} className="text-text-tertiary shrink-0" />
                  <span className="truncate max-w-[150px]">{att.filename}</span>
                </button>
              ) : (
                <span className="text-text-primary truncate max-w-[150px]">
                  {att.filename}
                </span>
              )}
              <span className="text-text-tertiary">
                {formatFileSize(att.size)}
              </span>
              <button
                type="button"
                onClick={() => removeAttachment(att.id)}
                className="text-text-tertiary hover:text-text-primary"
                aria-label={`${t("common.remove")} ${att.filename}`}
              >
                <X size={12} />
              </button>
            </div>
          );
        })}

        {attachments.length > 0 && (
          <span className="text-xs text-text-tertiary">
            {t("composer.totalSize", { size: formatFileSize(totalSize) })}
          </span>
        )}
      </div>
      {previewAttachment && (
        <Modal
          isOpen={true}
          onClose={() => setPreviewAttachment(null)}
          title={previewAttachment.filename}
          width="w-[800px]"
          panelClassName="max-w-[90vw] max-h-[85vh] flex flex-col"
          renderHeader={
            <div className="px-4 py-3 border-b border-border-primary flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span>{getFileIcon(previewAttachment.mimeType)}</span>
                <span className="text-sm font-medium text-text-primary truncate">
                  {previewAttachment.filename}
                </span>
                <span className="text-xs text-text-tertiary whitespace-nowrap">
                  ({formatFileSize(previewAttachment.size)})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPreviewAttachment(null)}
                className="text-text-tertiary hover:text-text-primary text-lg leading-none ml-4"
                aria-label={t("attachment.closePreview")}
              >
                ×
              </button>
            </div>
          }
        >
          <AttachmentPreviewContent
            blobUrl={previewUrl}
            mimeType={previewAttachment.mimeType}
            filename={previewAttachment.filename}
            isPreviewable={canPreview(previewAttachment.mimeType, previewAttachment.filename)}
          />
        </Modal>
      )}
    </div>
  );
}
