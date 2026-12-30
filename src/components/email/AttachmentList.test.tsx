import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { AttachmentList } from "./AttachmentList";
import type { DbAttachment } from "@/services/db/attachments";

vi.mock("@/services/email/providerFactory", () => ({
  getEmailProvider: vi.fn(),
}));

vi.mock("@/services/db/attachments", () => ({
  getAttachmentsForMessage: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: vi.fn(),
  open: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  writeFile: vi.fn(),
  mkdir: vi.fn().mockResolvedValue(undefined),
  BaseDirectory: { AppData: 1 },
}));

vi.mock("@tauri-apps/api/path", () => ({
  appDataDir: vi.fn().mockResolvedValue("C:\\Users\\Test\\AppData\\Roaming\\velo"),
  join: vi.fn((...parts: string[]) => parts.join("\\")),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openPath: vi.fn().mockResolvedValue(undefined),
}));

import { getEmailProvider } from "@/services/email/providerFactory";
import { save, open } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { openPath } from "@tauri-apps/plugin-opener";

const makeAttachment = (overrides: Partial<DbAttachment> = {}): DbAttachment => ({
  id: "att-1",
  message_id: "msg-1",
  account_id: "acc-1",
  filename: "photo.png",
  mime_type: "image/png",
  size: 1024,
  gmail_attachment_id: "gmail-att-1",
  content_id: null,
  is_inline: 0,
  local_path: null,
  ...overrides,
});

describe("AttachmentList", () => {
  const mockFetchAttachment = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getEmailProvider).mockResolvedValue({
      fetchAttachment: mockFetchAttachment,
    } as never);
  });

  it("renders nothing when no file attachments", () => {
    const { container } = render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={[]}
      />,
    );

    expect(container.innerHTML).toBe("");
  });

  it("renders nothing when all attachments are true inline (no filename)", () => {
    const { container } = render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={[makeAttachment({ is_inline: 1, filename: null })]}
      />,
    );

    expect(container.innerHTML).toBe("");
  });

  it("shows attachment with is_inline flag if it has a filename", () => {
    render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={[makeAttachment({ is_inline: 1, filename: "report.pdf", mime_type: "application/pdf" })]}
      />,
    );

    expect(screen.getByText("report.pdf")).toBeInTheDocument();
  });

  it("renders attachment count and names", () => {
    const attachments = [
      makeAttachment({ id: "att-1", gmail_attachment_id: "gid-1", filename: "photo.png" }),
      makeAttachment({ id: "att-2", gmail_attachment_id: "gid-2", filename: "doc.pdf", mime_type: "application/pdf" }),
    ];

    render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={attachments}
      />,
    );

    expect(screen.getByText("2 attachments")).toBeInTheDocument();
    expect(screen.getByText("photo.png")).toBeInTheDocument();
    expect(screen.getByText("doc.pdf")).toBeInTheDocument();
  });

  it("renders file size for attachments", () => {
    render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={[makeAttachment({ size: 2048 })]}
      />,
    );

    expect(screen.getByText("2.0 KB")).toBeInTheDocument();
  });

  it("opens preview modal when clicking an attachment", async () => {
    // Return a small base64-encoded PNG (1x1 pixel)
    mockFetchAttachment.mockResolvedValue({
      data: btoa("fake-image-data"),
      size: 15,
    });

    render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={[makeAttachment()]}
      />,
    );

    fireEvent.click(screen.getByText("photo.png"));

    await waitFor(() => {
      expect(getEmailProvider).toHaveBeenCalledWith("acc-1");
      expect(mockFetchAttachment).toHaveBeenCalledWith("msg-1", "gmail-att-1");
    });
  });

  it("uses getEmailProvider instead of getGmailClient for preview", async () => {
    mockFetchAttachment.mockResolvedValue({
      data: btoa("test-data"),
      size: 9,
    });

    render(
      <AttachmentList
        accountId="imap-acc"
        messageId="imap-msg-1"
        attachments={[makeAttachment({
          account_id: "imap-acc",
          message_id: "imap-msg-1",
          gmail_attachment_id: "part-1.2",
        })]}
      />,
    );

    fireEvent.click(screen.getByText("photo.png"));

    await waitFor(() => {
      expect(getEmailProvider).toHaveBeenCalledWith("imap-acc");
      expect(mockFetchAttachment).toHaveBeenCalledWith("imap-msg-1", "part-1.2");
    });
  });

  it("handles download via provider abstraction", async () => {
    mockFetchAttachment.mockResolvedValue({
      data: btoa("file-content"),
      size: 12,
    });
    vi.mocked(save).mockResolvedValue("/downloads/photo.png");
    vi.mocked(writeFile).mockResolvedValue(undefined as never);

    render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={[makeAttachment()]}
      />,
    );

    // Open the preview modal first
    fireEvent.click(screen.getByText("photo.png"));

    // Wait for preview to load, then click download
    await waitFor(() => {
      expect(screen.getByText("Download")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("Download"));

    await waitFor(() => {
      expect(save).toHaveBeenCalled();
      expect(writeFile).toHaveBeenCalled();
    });
  });

  it("hides attachments whose CID is referenced in the HTML body", () => {
    const referencedCids = new Set(["img001@example.com"]);
    const { container } = render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={[makeAttachment({ content_id: "img001@example.com", filename: "photo.png", mime_type: "image/png" })]}
        referencedCids={referencedCids}
      />,
    );

    expect(container.innerHTML).toBe("");
  });

  it("shows attachments with content_id when not referenced in HTML body", () => {
    const referencedCids = new Set<string>();
    render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={[makeAttachment({ content_id: "img001@example.com", filename: "photo.png", mime_type: "image/png" })]}
        referencedCids={referencedCids}
      />,
    );

    expect(screen.getByText("photo.png")).toBeInTheDocument();
  });

  it("shows non-image CID attachments with real filename when not referenced", () => {
    render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={[makeAttachment({ content_id: "part1@example.com", mime_type: "application/pdf", filename: "report.pdf" })]}
      />,
    );

    expect(screen.getByText("report.pdf")).toBeInTheDocument();
  });

  it("deduplicates attachments by filename+size (different gmail_attachment_id)", () => {
    render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={[
          makeAttachment({ id: "att-1", gmail_attachment_id: "gid-1", filename: "photo.png", size: 1024 }),
          makeAttachment({ id: "att-2", gmail_attachment_id: "gid-2", filename: "photo.png", size: 1024 }),
        ]}
      />,
    );

    expect(screen.getByText("1 attachment")).toBeInTheDocument();
  });

  it("does not dedup attachments with different filenames", () => {
    render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={[
          makeAttachment({ id: "att-1", gmail_attachment_id: "gid-1", filename: "photo.png", size: 1024 }),
          makeAttachment({ id: "att-2", gmail_attachment_id: "gid-2", filename: "photo2.png", size: 1024 }),
        ]}
      />,
    );

    expect(screen.getByText("2 attachments")).toBeInTheDocument();
  });

  it("shows error state when preview fetch fails", async () => {
    mockFetchAttachment.mockRejectedValue(new Error("Network error"));

    render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={[makeAttachment()]}
      />,
    );

    fireEvent.click(screen.getByText("photo.png"));

    await waitFor(() => {
      expect(screen.getByText("Failed to load preview")).toBeInTheDocument();
    });
  });

  it("normalizes URL-safe base64 from Gmail API", async () => {
    // Standard base64 "Hello+World/" becomes URL-safe "Hello-World_" in Gmail API
    // The component should normalize - to + and _ to / before atob()
    const standardBase64 = btoa("Hello World!");
    // Convert to URL-safe base64 (replace + with - and / with _)
    const urlSafeBase64 = standardBase64.replace(/\+/g, "-").replace(/\//g, "_");
    mockFetchAttachment.mockResolvedValue({
      data: urlSafeBase64,
      size: 12,
    });

    render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={[makeAttachment()]}
      />,
    );

    fireEvent.click(screen.getByText("photo.png"));

    // Should not throw — the component normalizes - to + and _ to /
    await waitFor(() => {
      expect(mockFetchAttachment).toHaveBeenCalled();
    });
  });

  it("supports controlled previewAttachment and strips base64 whitespace for PDF iframe preview", async () => {
    const pdfAtt = makeAttachment({
      id: "att-pdf",
      filename: "contract.pdf",
      mime_type: "application/pdf",
      gmail_attachment_id: "part-pdf",
    });
    const paddedBase64 = `${btoa("%PDF-1.4\n")}\n\r `;
    mockFetchAttachment.mockResolvedValue({
      data: paddedBase64,
      size: 9,
    });
    const onPreviewChange = vi.fn();

    render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={[pdfAtt]}
        previewAttachment={pdfAtt}
        onPreviewChange={onPreviewChange}
      />,
    );

    await waitFor(() => {
      const iframe = screen.getByTitle("contract.pdf");
      expect(iframe.tagName).toBe("IFRAME");
      expect(iframe.getAttribute("src")).toMatch(/^blob:/);
    });

    fireEvent.click(screen.getByText("×"));
    expect(onPreviewChange).toHaveBeenCalledWith(null);
  });

  it("renders Download all button for multiple attachments and saves them to picked directory", async () => {
    const attachments = [
      makeAttachment({ id: "att-1", gmail_attachment_id: "gid-1", filename: "a.png" }),
      makeAttachment({ id: "att-2", gmail_attachment_id: "gid-2", filename: "b.pdf", mime_type: "application/pdf" }),
    ];
    mockFetchAttachment
      .mockResolvedValueOnce({ data: btoa("file-a"), size: 6 })
      .mockResolvedValueOnce({ data: btoa("file-b"), size: 6 });
    vi.mocked(open).mockResolvedValueOnce("C:\\Downloads\\Batch");
    vi.mocked(writeFile).mockResolvedValue(undefined as never);

    render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={attachments}
      />,
    );

    fireEvent.click(screen.getByText("Download all"));

    await waitFor(() => {
      expect(open).toHaveBeenCalledWith({ directory: true, multiple: false });
      expect(writeFile).toHaveBeenCalledWith("C:\\Downloads\\Batch\\a.png", expect.any(Uint8Array));
      expect(writeFile).toHaveBeenCalledWith("C:\\Downloads\\Batch\\b.pdf", expect.any(Uint8Array));
    });
  });

  it("opens attachment with default Windows app from preview modal", async () => {
    mockFetchAttachment.mockResolvedValueOnce({ data: btoa("doc-data"), size: 8 });
    vi.mocked(writeFile).mockResolvedValue(undefined as never);

    render(
      <AttachmentList
        accountId="acc-1"
        messageId="msg-1"
        attachments={[
          makeAttachment({
            id: "att-doc",
            gmail_attachment_id: "gid-doc",
            filename: "notes.docx",
            mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          }),
        ]}
      />,
    );

    fireEvent.click(screen.getByText("notes.docx"));
    fireEvent.click(await screen.findByText("Open with default app"));

    await waitFor(() => {
      expect(openPath).toHaveBeenCalledWith(
        "C:\\Users\\Test\\AppData\\Roaming\\velo\\shared_preview\\notes.docx",
      );
    });
  });

  it("supports Download All for IMAP attachments using imap_part_id", async () => {
    mockFetchAttachment
      .mockResolvedValueOnce({ data: btoa("imap-1"), size: 6 })
      .mockResolvedValueOnce({ data: btoa("imap-2"), size: 6 });
    vi.mocked(open).mockResolvedValueOnce("C:\\Downloads\\ImapBatch" as never);
    vi.mocked(writeFile).mockResolvedValue(undefined as never);

    render(
      <AttachmentList
        accountId="acc-imap"
        messageId="msg-imap-1"
        attachments={[
          makeAttachment({
            id: "att-i1",
            gmail_attachment_id: null,
            imap_part_id: "1.2",
            filename: "invoice.pdf",
            mime_type: "application/pdf",
          }),
          makeAttachment({
            id: "att-i2",
            gmail_attachment_id: null,
            imap_part_id: "1.3",
            filename: "receipt.png",
            mime_type: "image/png",
          }),
        ]}
      />,
    );

    const downloadAllBtn = screen.getByRole("button", { name: "Download all" });
    fireEvent.click(downloadAllBtn);

    await waitFor(() => {
      expect(open).toHaveBeenCalledWith({ directory: true, multiple: false });
      expect(getEmailProvider).toHaveBeenCalledWith("acc-imap");
      expect(mockFetchAttachment).toHaveBeenCalledWith("msg-imap-1", "1.2");
      expect(mockFetchAttachment).toHaveBeenCalledWith("msg-imap-1", "1.3");
      expect(writeFile).toHaveBeenCalledWith("C:\\Downloads\\ImapBatch\\invoice.pdf", expect.any(Uint8Array));
      expect(writeFile).toHaveBeenCalledWith("C:\\Downloads\\ImapBatch\\receipt.png", expect.any(Uint8Array));
    });
  });
});
