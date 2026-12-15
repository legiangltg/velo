import { useEffect, useState } from "react";
import { Eye } from "lucide-react";
import { isImage, isPdf, isText } from "@/utils/fileTypeHelpers";
import { useTranslation } from "@/i18n";

interface AttachmentPreviewContentProps {
  blobUrl: string | null;
  mimeType: string | null;
  filename: string | null;
  isPreviewable: boolean;
  loading?: boolean;
  error?: string | null;
}

/**
 * Shared attachment preview renderer for images, PDFs (via iframe blob URL),
 * and plain text files across both received emails and the composer.
 */
export function AttachmentPreviewContent({
  blobUrl,
  mimeType,
  filename,
  isPreviewable,
  loading = false,
  error = null,
}: AttachmentPreviewContentProps) {
  const { t } = useTranslation();
  return (
    <div className="flex-1 overflow-auto min-h-[200px] flex items-center justify-center p-4" data-native-context-menu>
      {loading && (
        <p className="text-sm text-text-tertiary">{t("attachment.loadingPreview")}</p>
      )}
      {error && (
        <p className="text-sm text-text-tertiary">{error}</p>
      )}
      {!loading && !error && blobUrl && isImage(mimeType) && (
        <img
          src={blobUrl}
          alt={filename ?? "Attachment"}
          className="max-w-full max-h-[70vh] object-contain rounded"
        />
      )}
      {!loading && !error && blobUrl && isPdf(mimeType, filename) && (
        <iframe
          src={blobUrl}
          title={filename ?? t("attachment.pdfPreview")}
          className="w-full h-[70vh] border-0 rounded bg-white"
        />
      )}
      {!loading && !error && blobUrl && isText(mimeType, filename) && (
        <TextPreview url={blobUrl} />
      )}
      {!isPreviewable && !loading && (
        <div className="flex flex-col items-center gap-3 text-text-tertiary">
          <Eye size={40} strokeWidth={1} />
          <p className="text-sm">{t("attachment.previewUnavailable")}</p>
          <p className="text-xs">{mimeType ?? t("attachment.unknownType")}</p>
        </div>
      )}
    </div>
  );
}

function TextPreview({ url }: { url: string }) {
  const { t } = useTranslation();
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    fetch(url)
      .then((r) => r.text())
      .then(setText)
      .catch(() => setText(t("attachment.failedPreview")));
  }, [url, t]);

  return (
    <pre className="text-xs text-text-secondary whitespace-pre-wrap font-mono w-full max-h-[70vh] overflow-auto bg-bg-tertiary rounded p-4">
      {text ?? t("common.loading")}
    </pre>
  );
}
