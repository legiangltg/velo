import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ContactSidebar } from "./ContactSidebar";
import type { DbContact, ContactAttachment, SameDomainContact } from "@/services/db/contacts";

const mockContact: DbContact = {
  id: "c-1",
  email: "alice@company.com",
  display_name: "Alice Smith",
  avatar_url: null,
  frequency: 10,
  last_contacted_at: Date.now(),
  notes: "Important client",
};

vi.mock("@/services/db/contacts", () => ({
  getContactByEmail: vi.fn(() => Promise.resolve(null)),
  getContactStats: vi.fn(() =>
    Promise.resolve({ emailCount: 5, firstEmail: 1700000000000, lastEmail: 1700100000000 }),
  ),
  getRecentThreadsWithContact: vi.fn(() => Promise.resolve([])),
  upsertContact: vi.fn(() => Promise.resolve()),
  updateContact: vi.fn(() => Promise.resolve()),
  updateContactNotes: vi.fn(() => Promise.resolve()),
  getAttachmentsFromContact: vi.fn(() => Promise.resolve([])),
  getContactsFromSameDomain: vi.fn(() => Promise.resolve([])),
  getLatestAuthResult: vi.fn(() => Promise.resolve(null)),
}));

vi.mock("@/services/db/notificationVips", () => ({
  isVipSender: vi.fn(() => Promise.resolve(false)),
  addVipSender: vi.fn(() => Promise.resolve()),
  removeVipSender: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/services/contacts/gravatar", () => ({
  fetchAndCacheGravatarUrl: vi.fn(() => Promise.resolve(null)),
}));

vi.mock("@/services/db/threads", () => ({
  getThreadById: vi.fn(),
  getThreadLabelIds: vi.fn(),
}));

vi.mock("@/router/navigate", () => ({
  navigateToThread: vi.fn(),
}));

const mockFetchAttachment = vi.fn();
const mockSave = vi.fn();
const mockWriteFile = vi.fn();
const mockMkdir = vi.fn().mockResolvedValue(undefined);
const mockOpenPath = vi.fn().mockResolvedValue(undefined);

vi.mock("@/services/email/providerFactory", () => ({
  getEmailProvider: vi.fn().mockResolvedValue({
    fetchAttachment: (...args: unknown[]) => mockFetchAttachment(...args),
  }),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: (...args: unknown[]) => mockSave(...args),
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  writeFile: (...args: unknown[]) => mockWriteFile(...args),
  mkdir: (...args: unknown[]) => mockMkdir(...args),
  BaseDirectory: { AppData: 1 },
}));

vi.mock("@tauri-apps/api/path", () => ({
  appDataDir: vi.fn().mockResolvedValue("C:\\Users\\Test\\AppData\\Roaming\\velo"),
  join: vi.fn((...parts: string[]) => parts.join("\\")),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openPath: (...args: unknown[]) => mockOpenPath(...args),
}));

vi.mock("@/utils/fileTypeHelpers", () => ({
  formatFileSize: vi.fn((bytes: number) => `${bytes} B`),
  getFileIcon: vi.fn(() => "\u{1F4CE}"),
  isPdf: vi.fn((mime: string | null, name?: string | null) => mime === "application/pdf" || Boolean(name?.toLowerCase().endsWith(".pdf"))),
  isText: vi.fn((mime: string | null, name?: string | null) => Boolean(mime?.startsWith("text/")) || Boolean(name?.toLowerCase().endsWith(".txt"))),
  isImage: vi.fn((mime: string | null) => Boolean(mime?.startsWith("image/"))),
}));

// Import mocked modules to configure per-test
import {
  getContactByEmail,
  getAttachmentsFromContact,
  getContactsFromSameDomain,
  getLatestAuthResult,
} from "@/services/db/contacts";
import { isVipSender } from "@/services/db/notificationVips";

const defaultProps = {
  email: "alice@company.com",
  name: "Alice Smith",
  accountId: "acc-1",
  onClose: vi.fn(),
};

describe("ContactSidebar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders quick action buttons (compose, copy, VIP)", async () => {
    render(<ContactSidebar {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByTitle("Send email")).toBeInTheDocument();
      expect(screen.getByTitle("Copy email")).toBeInTheDocument();
      expect(screen.getByTitle("Mark as VIP")).toBeInTheDocument();
    });
  });

  it("shows 'Add to Contacts' when contact does not exist", async () => {
    vi.mocked(getContactByEmail).mockResolvedValueOnce(null);

    render(<ContactSidebar {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByText("Add to Contacts")).toBeInTheDocument();
    });
  });

  it("shows 'Edit name' when contact exists", async () => {
    vi.mocked(getContactByEmail).mockResolvedValueOnce(mockContact);

    render(<ContactSidebar {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByText("Edit name")).toBeInTheDocument();
    });
  });

  it("renders Notes section toggle when contact exists", async () => {
    vi.mocked(getContactByEmail).mockResolvedValueOnce(mockContact);

    render(<ContactSidebar {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByText("Notes")).toBeInTheDocument();
    });

    // Notes textarea should not be visible initially
    expect(screen.queryByPlaceholderText("Add a note...")).not.toBeInTheDocument();

    // Click to expand
    fireEvent.click(screen.getByText("Notes"));

    expect(screen.getByPlaceholderText("Add a note...")).toBeInTheDocument();
  });

  it("renders attachments section when data present", async () => {
    const mockAttachments: ContactAttachment[] = [
      { filename: "report.pdf", mime_type: "application/pdf", size: 1024, date: 1700000000000 },
    ];
    vi.mocked(getAttachmentsFromContact).mockResolvedValueOnce(mockAttachments);

    render(<ContactSidebar {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByText("Shared Files")).toBeInTheDocument();
      expect(screen.getByText("report.pdf")).toBeInTheDocument();
    });
  });

  it("renders same-domain contacts section when data present", async () => {
    const mockDomainContacts: SameDomainContact[] = [
      { email: "bob@company.com", display_name: "Bob Jones", avatar_url: null },
    ];
    vi.mocked(getContactsFromSameDomain).mockResolvedValueOnce(mockDomainContacts);

    render(<ContactSidebar {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByText("Bob Jones")).toBeInTheDocument();
      expect(screen.getByText("bob@company.com")).toBeInTheDocument();
    });
  });

  it("renders AuthBadge next to name when auth results present", async () => {
    const authJson = JSON.stringify({
      spf: { result: "pass", detail: null },
      dkim: { result: "pass", detail: null },
      dmarc: { result: "pass", detail: null },
      aggregate: "pass",
    });
    vi.mocked(getLatestAuthResult).mockResolvedValueOnce(authJson);

    const { container } = render(<ContactSidebar {...defaultProps} />);

    await waitFor(() => {
      const badge = container.querySelector("[aria-label='Authentication passed']");
      expect(badge).toBeInTheDocument();
    });
  });

  it("shows VIP star as filled when sender is VIP", async () => {
    vi.mocked(isVipSender).mockResolvedValueOnce(true);

    render(<ContactSidebar {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByTitle("Remove VIP")).toBeInTheDocument();
    });
  });

  it("does not show Notes section when contact does not exist", async () => {
    vi.mocked(getContactByEmail).mockResolvedValueOnce(null);

    render(<ContactSidebar {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByText("Add to Contacts")).toBeInTheDocument();
    });

    expect(screen.queryByText("Notes")).not.toBeInTheDocument();
  });

  it("downloads a shared file when clicked in Shared Files", async () => {
    const mockAttachments: ContactAttachment[] = [
      {
        id: "att-shared-1",
        account_id: "acc-1",
        message_id: "msg-99",
        gmail_attachment_id: "part-2",
        filename: "invoice.pdf",
        mime_type: "application/pdf",
        size: 2048,
        date: 1700000000000,
      },
    ];
    vi.mocked(getAttachmentsFromContact).mockResolvedValueOnce(mockAttachments);
    mockFetchAttachment.mockResolvedValueOnce({ data: btoa("%PDF-1.4"), size: 8 });
    mockSave.mockResolvedValueOnce("C:\\Downloads\\invoice.pdf");
    mockWriteFile.mockResolvedValueOnce(undefined);

    render(<ContactSidebar {...defaultProps} />);

    const downloadBtn = await screen.findByTitle("Download: invoice.pdf");
    fireEvent.click(downloadBtn);

    await waitFor(() => {
      expect(mockFetchAttachment).toHaveBeenCalledWith("msg-99", "part-2");
      expect(mockSave).toHaveBeenCalledWith(
        expect.objectContaining({ defaultPath: "invoice.pdf" }),
      );
      expect(mockWriteFile).toHaveBeenCalled();
    });
  });

  it("copies email address when a colleague in Others at domain is clicked", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const mockDomainContacts: SameDomainContact[] = [
      { email: "bob@company.com", display_name: "Bob Jones", avatar_url: null },
    ];
    vi.mocked(getContactsFromSameDomain).mockResolvedValueOnce(mockDomainContacts);

    render(<ContactSidebar {...defaultProps} />);

    const copyBtn = await screen.findByTitle("Copy bob@company.com");
    fireEvent.click(copyBtn);

    expect(writeText).toHaveBeenCalledWith("bob@company.com");
  });

  it("previews PDF shared files in a modal when clicked", async () => {
    const createObjectURL = vi.fn(() => "blob:pdf-preview");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });

    const mockAttachments: ContactAttachment[] = [
      {
        id: "att-pdf-1",
        account_id: "acc-1",
        message_id: "msg-10",
        gmail_attachment_id: "part-1",
        filename: "contract.pdf",
        mime_type: "application/pdf",
        size: 4096,
        date: 1700000000000,
      },
    ];
    vi.mocked(getAttachmentsFromContact).mockResolvedValueOnce(mockAttachments);
    mockFetchAttachment.mockResolvedValueOnce({ data: btoa("%PDF-1.4"), size: 8 });

    render(<ContactSidebar {...defaultProps} />);

    const previewBtn = await screen.findByTitle("Preview contract.pdf");
    fireEvent.click(previewBtn);

    await waitFor(() => {
      expect(mockFetchAttachment).toHaveBeenCalledWith("msg-10", "part-1");
      expect(screen.getByTitle("contract.pdf")).toBeInTheDocument();
    });

    vi.unstubAllGlobals();
  });

  it("prompts to open non-previewable shared files with Windows default application", async () => {
    const mockAttachments: ContactAttachment[] = [
      {
        id: "att-doc-1",
        account_id: "acc-1",
        message_id: "msg-20",
        gmail_attachment_id: "part-3",
        filename: "report.docx",
        mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        size: 8192,
        date: 1700000000000,
      },
    ];
    vi.mocked(getAttachmentsFromContact).mockResolvedValueOnce(mockAttachments);
    mockFetchAttachment.mockResolvedValueOnce({ data: btoa("PK..."), size: 5 });
    mockWriteFile.mockResolvedValueOnce(undefined);

    render(<ContactSidebar {...defaultProps} />);

    const fileBtn = await screen.findByTitle("Open with default app");
    fireEvent.click(fileBtn);

    expect(await screen.findByText("Open file with Windows")).toBeInTheDocument();
    expect(
      screen.getByText(/Do you want to open it with the default Windows application/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Open with default app" }));

    await waitFor(() => {
      expect(mockFetchAttachment).toHaveBeenCalledWith("msg-20", "part-3");
      expect(mockWriteFile).toHaveBeenCalled();
      expect(mockOpenPath).toHaveBeenCalledWith(
        "C:\\Users\\Test\\AppData\\Roaming\\velo\\shared_preview\\report.docx",
      );
    });
  });
});
