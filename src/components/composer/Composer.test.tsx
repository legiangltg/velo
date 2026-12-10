import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const mockDeleteDraftAction = vi.fn(() => Promise.resolve({ success: true }));
const mockPermanentDeleteThread = vi.fn(() => Promise.resolve({ success: true }));
const mockCloseComposer = vi.fn();

let mockComposerState = {
  isOpen: true,
  mode: "new" as const,
  to: ["alice@example.com"],
  cc: [] as string[],
  bcc: [] as string[],
  subject: "Draft subject",
  bodyHtml: "<p>Hello</p>",
  threadId: "t-draft-1" as string | null,
  inReplyToMessageId: null as string | null,
  showCcBcc: false,
  draftId: "imap-acct-1-Drafts-42" as string | null,
  attachments: [] as unknown[],
  lastSavedAt: null as number | null,
  isSaving: false,
  fromEmail: null as string | null,
  viewMode: "modal" as const,
  signatureHtml: "",
  signatureId: null as string | null,
  closeComposer: mockCloseComposer,
  setTo: vi.fn(),
  setCc: vi.fn(),
  setBcc: vi.fn(),
  setSubject: vi.fn(),
  setShowCcBcc: vi.fn(),
  setFromEmail: vi.fn(),
  setViewMode: vi.fn(),
  addAttachment: vi.fn(),
  setBodyHtml: vi.fn(),
  setSignatureHtml: vi.fn(),
  setSignatureId: vi.fn(),
  setUndoSendVisible: vi.fn(),
  setUndoSendTimer: vi.fn(),
};

vi.mock("@tiptap/react", () => ({
  useEditor: () => ({
    getHTML: () => "<p>Hello</p>",
    commands: { setContent: vi.fn() },
    view: { dom: { addEventListener: vi.fn(), removeEventListener: vi.fn() } },
  }),
  EditorContent: () => <div data-testid="editor-content" />,
}));

vi.mock("./editorConfig", () => ({
  PROSE_EDITOR_CLASS: "prose",
  createComposerExtensions: () => [],
  insertImageFilesIntoEditor: vi.fn(),
}));

vi.mock("./AddressInput", () => ({
  AddressInput: ({ label }: { label: string }) => <div>{label}</div>,
}));
vi.mock("./EditorToolbar", () => ({
  EditorToolbar: () => null,
}));
vi.mock("./AiAssistPanel", () => ({
  AiAssistPanel: () => null,
}));
vi.mock("./AttachmentPicker", () => ({
  AttachmentPicker: () => null,
}));
vi.mock("./ScheduleSendDialog", () => ({
  ScheduleSendDialog: () => null,
}));
vi.mock("./SignatureSelector", () => ({
  SignatureSelector: () => null,
}));
vi.mock("./TemplatePicker", () => ({
  TemplatePicker: () => null,
}));
vi.mock("./FromSelector", () => ({
  FromSelector: () => null,
}));

vi.mock("@/stores/composerStore", () => ({
  useComposerStore: Object.assign(
    (selector: (s: typeof mockComposerState) => unknown) => selector(mockComposerState),
    {
      getState: () => mockComposerState,
    },
  ),
}));

vi.mock("@/stores/accountStore", () => ({
  useAccountStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) =>
      selector({
        activeAccountId: "acct-1",
        accounts: [{ id: "acct-1", email: "me@example.com", displayName: "Me", provider: "imap" }],
      }),
    {
      getState: () => ({
        activeAccountId: "acct-1",
        accounts: [{ id: "acct-1", email: "me@example.com", displayName: "Me", provider: "imap" }],
      }),
    },
  ),
}));

vi.mock("@/stores/uiStore", () => ({
  useUIStore: { getState: () => ({ sendAndArchive: false }) },
}));

vi.mock("@/services/emailActions", () => ({
  sendEmail: vi.fn(),
  archiveThread: vi.fn(),
  deleteDraft: (...args: unknown[]) => mockDeleteDraftAction(...args),
  permanentDeleteThread: (...args: unknown[]) => mockPermanentDeleteThread(...args),
}));

vi.mock("@/services/composer/draftAutoSave", () => ({
  startAutoSave: vi.fn(),
  stopAutoSave: vi.fn(),
}));

vi.mock("@/services/db/signatures", () => ({
  getDefaultSignature: vi.fn(() => Promise.resolve(null)),
}));

vi.mock("@/services/db/sendAsAliases", () => ({
  getAliasesForAccount: vi.fn(() => Promise.resolve([])),
  mapDbAlias: vi.fn(),
}));

vi.mock("@/services/db/templates", () => ({
  getTemplatesForAccount: vi.fn(() => Promise.resolve([])),
}));

import { Composer } from "./Composer";

describe("Composer Delete draft permanently button", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockComposerState = {
      ...mockComposerState,
      isOpen: true,
      mode: "new",
      draftId: "imap-acct-1-Drafts-42",
      threadId: "t-draft-1",
    };
  });

  it("shows Delete draft permanently button when editing a draft and deletes draft + closes composer on click", async () => {
    render(<Composer />);

    const deleteDraftBtn = screen.getByRole("button", { name: "Delete draft permanently" });
    expect(deleteDraftBtn).toBeInTheDocument();

    fireEvent.click(deleteDraftBtn);

    await vi.waitFor(() => {
      expect(mockDeleteDraftAction).toHaveBeenCalledWith(
        "acct-1",
        "imap-acct-1-Drafts-42",
        "t-draft-1",
      );
      expect(mockCloseComposer).toHaveBeenCalled();
    });
  });

  it("falls back to permanentDeleteThread when draftId is a generated imap-draft placeholder with threadId", async () => {
    mockComposerState = {
      ...mockComposerState,
      draftId: "imap-draft-12345",
      threadId: "t-draft-1",
    };

    render(<Composer />);

    fireEvent.click(screen.getByRole("button", { name: "Delete draft permanently" }));

    await vi.waitFor(() => {
      expect(mockPermanentDeleteThread).toHaveBeenCalledWith("acct-1", "t-draft-1", []);
      expect(mockCloseComposer).toHaveBeenCalled();
    });
  });

  it("hides Delete draft permanently button for unsaved brand-new composition", () => {
    mockComposerState = {
      ...mockComposerState,
      draftId: null,
      threadId: null,
    };

    render(<Composer />);

    expect(screen.queryByRole("button", { name: "Delete draft permanently" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Discard" })).toBeInTheDocument();
  });
});
