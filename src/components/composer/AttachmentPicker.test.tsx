import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { AttachmentPicker } from "./AttachmentPicker";
import { useComposerStore, type ComposerAttachment } from "@/stores/composerStore";

vi.mock("@/utils/fileUtils", () => ({
  readFileAsBase64: vi.fn().mockResolvedValue("JVBERi0xLjQK"),
}));

describe("AttachmentPicker", () => {
  beforeEach(() => {
    useComposerStore.setState({ attachments: [] });
  });

  it("opens PDF preview modal when a previewable PDF attachment is clicked", () => {
    const pdfFile = new File(["%PDF-1.4"], "quote.pdf", { type: "application/pdf" });
    const att: ComposerAttachment = {
      id: "att-pdf-1",
      file: pdfFile,
      filename: "quote.pdf",
      mimeType: "application/pdf",
      size: 8,
      content: "JVBERi0xLjQK",
    };
    useComposerStore.setState({ attachments: [att] });

    render(<AttachmentPicker />);

    const previewBtn = screen.getByTitle("Preview quote.pdf");
    fireEvent.click(previewBtn);

    const iframe = screen.getByTitle("quote.pdf");
    expect(iframe.tagName).toBe("IFRAME");
    expect(iframe.getAttribute("src")).toMatch(/^blob:/);

    fireEvent.click(screen.getByLabelText("Close preview"));
    expect(screen.queryByTitle("quote.pdf", { selector: "iframe" })).toBeNull();
  });

  it("does not render preview button for non-previewable files", () => {
    const zipFile = new File(["PK"], "archive.zip", { type: "application/zip" });
    const att: ComposerAttachment = {
      id: "att-zip-1",
      file: zipFile,
      filename: "archive.zip",
      mimeType: "application/zip",
      size: 2,
      content: "UEs=",
    };
    useComposerStore.setState({ attachments: [att] });

    render(<AttachmentPicker />);

    expect(screen.getByText("archive.zip")).toBeInTheDocument();
    expect(screen.queryByTitle("Preview archive.zip")).toBeNull();
  });
});
