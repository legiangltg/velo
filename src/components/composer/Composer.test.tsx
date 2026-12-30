import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const mockDeleteDraftAction = vi.fn(() => Promise.resolve({ success: true }));
const mockPermanentDeleteThread = vi.fn(() => Promise.resolve({ success: true }));
const mockCloseComposer = vi.fn();
const mockGetMessagesForThread = vi.fn();
const mockGetAttachmentsForMessage = vi.fn();
const mockResolveCidImagesInHtml = vi.fn();
const mockLoadForwardAttachments = vi.fn();
const mockAddAttachment = vi.fn();
const mockIsAiAvailable = vi.fn();
const mockGenerateAutoDraft = vi.fn();
const mockRegenerateAutoDraft = vi.fn();

const mockEditorFocus = vi.fn();
const mockEditorSetContent = vi.fn();
let mockEditorHtml = "<p>Hello</p>";
const mockEditorObj = {
  getHTML: () => mockEditorHtml,
  commands: { setContent: mockEditorSetContent, focus: mockEditorFocus },
  view: { dom: { addEventListener: vi.fn(), removeEventListener: vi.fn() } },
};

let mockComposerState = {
  isOpen: true,
  mode: "new" as "new" | "reply" | "replyAll" | "forward",
  to: ["alice@example.com"],
  cc: [] as string[],
  bcc: [] as string[],
  subject: "Draft subject",
  bodyHtml: "<p>Hello</p>",
  threadId: "t-draft-1" as string | null,
  inReplyToMessageId: null as string | null,
  showCcBcc: false,
  draftId: "imap-acct-1-Drafts-42" as string | null,
  sessionNonce: 1,
  attachments: [] as unknown[],
  lastSavedAt: null as number | null,
  isSaving: false,
  fromEmail: null as string | null,
  viewMode: "modal" as "modal" | "fullpage",
  isMinimized: false,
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
  setIsMinimized: vi.fn(),
  addAttachment: mockAddAttachment,
  setBodyHtml: vi.fn(),
  setSignatureHtml: vi.fn(),
  setSignatureId: vi.fn(),
  setUndoSendVisible: vi.fn(),
  setUndoSendTimer: vi.fn(),
};

vi.mock("@tiptap/react", () => ({
  useEditor: () => mockEditorObj,
  EditorContent: () => <div data-testid="editor-content" />,
}));

vi.mock("./editorConfig", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./editorConfig")>();
  return {
    ...actual,
    PROSE_EDITOR_CLASS: "prose",
    createComposerExtensions: () => [],
    insertImageFilesIntoEditor: vi.fn(),
  };
});

vi.mock("./AddressInput", () => ({
  AddressInput: ({
    label,
    fieldId,
    onDragAddressStart,
    onDragAddressEnd,
    onDropAddress,
  }: {
    label: string;
    fieldId?: string;
    onDragAddressStart?: (payload: { field: string; address: string; index: number }) => void;
    onDragAddressEnd?: () => void;
    onDropAddress?: (
      payload: { field: string; address: string; index: number },
      targetField: string,
      targetIndex?: number,
    ) => void;
  }) => (
    <div data-testid={`addr-${fieldId ?? label}`}>
      <span>{label}</span>
      {onDragAddressStart && (
        <button
          type="button"
          data-testid={`drag-start-${fieldId}`}
          onClick={() => onDragAddressStart({ field: fieldId ?? "to", address: "alice@example.com", index: 0 })}
        />
      )}
      {onDragAddressEnd && (
        <button type="button" data-testid={`drag-end-${fieldId}`} onClick={onDragAddressEnd} />
      )}
      {onDropAddress && (
        <button
          type="button"
          data-testid={`drop-from-to-${fieldId}`}
          onClick={() =>
            onDropAddress({ field: "to", address: "alice@example.com", index: 0 }, fieldId ?? "cc")
          }
        />
      )}
    </div>
  ),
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

vi.mock("@/services/db/settings", () => ({
  getSetting: vi.fn(() => Promise.resolve("5")),
}));

vi.mock("@/utils/replyHeaders", () => ({
  resolveReplyHeaders: vi.fn(() => Promise.resolve({ inReplyTo: undefined, references: undefined })),
}));

vi.mock("@/services/db/sendAsAliases", () => ({
  getAliasesForAccount: vi.fn(() => Promise.resolve([])),
  mapDbAlias: vi.fn(),
}));

vi.mock("@/services/db/templates", () => ({
  getTemplatesForAccount: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/services/db/messages", () => ({
  getMessagesForThread: (...args: unknown[]) => mockGetMessagesForThread(...args),
}));

vi.mock("@/services/db/attachments", () => ({
  getAttachmentsForMessage: (...args: unknown[]) => mockGetAttachmentsForMessage(...args),
}));

vi.mock("@/utils/quoteHydration", () => ({
  resolveCidImagesInHtml: (...args: unknown[]) => mockResolveCidImagesInHtml(...args),
  loadForwardAttachments: (...args: unknown[]) => mockLoadForwardAttachments(...args),
}));

vi.mock("@/services/ai/providerManager", () => ({
  isAiAvailable: (...args: unknown[]) => mockIsAiAvailable(...args),
}));

vi.mock("@/services/ai/writingStyleService", () => ({
  generateAutoDraft: (...args: unknown[]) => mockGenerateAutoDraft(...args),
  regenerateAutoDraft: (...args: unknown[]) => mockRegenerateAutoDraft(...args),
}));

import { Composer } from "./Composer";
import { mergeReplyDraftHtml } from "./editorConfig";

describe("Composer Delete draft permanently button", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEditorHtml = "<p>Hello</p>";
    mockIsAiAvailable.mockResolvedValue(false);
    mockGetMessagesForThread.mockResolvedValue([]);
    mockGetAttachmentsForMessage.mockResolvedValue([]);
    mockResolveCidImagesInHtml.mockImplementation((_acct: string, _msg: string, html: string) =>
      Promise.resolve(html),
    );
    mockLoadForwardAttachments.mockResolvedValue([]);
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

  it("does not steal focus or reset editor when auto-save sets draftId mid-session", async () => {
    mockComposerState = {
      ...mockComposerState,
      draftId: null,
      threadId: null,
      sessionNonce: 5,
    };

    const { rerender } = render(<Composer />);
    await new Promise((r) => setTimeout(r, 60));
    expect(mockEditorFocus).toHaveBeenCalledTimes(1);
    expect(mockEditorSetContent).toHaveBeenCalledTimes(1);

    mockEditorFocus.mockClear();
    mockEditorSetContent.mockClear();

    // Simulate auto-save assigning a draftId while user is typing a 2nd CC email
    mockComposerState = {
      ...mockComposerState,
      draftId: "server-draft-999",
      cc: ["first@example.com"],
      sessionNonce: 5,
    };
    rerender(<Composer />);
    await new Promise((r) => setTimeout(r, 60));

    expect(mockEditorFocus).not.toHaveBeenCalled();
    expect(mockEditorSetContent).not.toHaveBeenCalled();
  });
});

describe("Composer AI Draft Reply button", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEditorHtml = '<p></p><blockquote><p>On Mon, Alice wrote:</p><p>Hi?</p></blockquote>';
    mockIsAiAvailable.mockResolvedValue(true);
    mockGetMessagesForThread.mockResolvedValue([
      {
        id: "m-1",
        account_id: "acct-1",
        thread_id: "t-reply-1",
        from_address: "alice@example.com",
        from_name: "Alice",
        subject: "Question",
        body_text: "Hi, can we meet tomorrow?",
        date: 1700000000000,
      },
    ]);
    mockGenerateAutoDraft.mockResolvedValue("<p>Hi Alice, tomorrow works for me.</p>");
    mockRegenerateAutoDraft.mockResolvedValue("<p>Hi Alice, let us meet tomorrow at 10am.</p>");
    mockComposerState = {
      ...mockComposerState,
      isOpen: true,
      mode: "reply",
      threadId: "t-reply-1",
      inReplyToMessageId: "m-1",
      draftId: null,
      sessionNonce: 10,
    };
  });

  it("shows AI Draft Reply button in reply mode when AI is available, generates draft preserving quote, and supports regeneration", async () => {
    render(<Composer />);

    const draftBtn = await screen.findByRole("button", { name: "AI Draft Reply" });
    fireEvent.click(draftBtn);

    await vi.waitFor(() => {
      expect(mockGenerateAutoDraft).toHaveBeenCalledWith(
        "t-reply-1",
        "acct-1",
        expect.arrayContaining([expect.objectContaining({ id: "m-1" })]),
        "reply",
      );
      expect(mockEditorSetContent).toHaveBeenCalledWith(
        "<p>Hi Alice, tomorrow works for me.</p><blockquote><p>On Mon, Alice wrote:</p><p>Hi?</p></blockquote>",
      );
    });

    const regenBtn = await screen.findByRole("button", { name: "Regenerate AI Draft" });
    fireEvent.click(regenBtn);

    await vi.waitFor(() => {
      expect(mockRegenerateAutoDraft).toHaveBeenCalledWith(
        "t-reply-1",
        "acct-1",
        expect.arrayContaining([expect.objectContaining({ id: "m-1" })]),
        "reply",
      );
      expect(mockEditorSetContent).toHaveBeenLastCalledWith(
        "<p>Hi Alice, let us meet tomorrow at 10am.</p><blockquote><p>On Mon, Alice wrote:</p><p>Hi?</p></blockquote>",
      );
    });
  });

  it("hides AI Draft Reply button in new message mode", async () => {
    mockComposerState = {
      ...mockComposerState,
      mode: "new",
      threadId: null,
    };

    render(<Composer />);
    await new Promise((r) => setTimeout(r, 20));

    expect(screen.queryByRole("button", { name: "AI Draft Reply" })).not.toBeInTheDocument();
  });

  it("preserves quoted reply block in mergeReplyDraftHtml and wraps plain text", () => {
    const merged = mergeReplyDraftHtml(
      "<p></p><blockquote><p>Original</p></blockquote>",
      "Thanks!\n\nBest regards",
    );
    expect(merged).toBe("<p>Thanks!</p><p>Best regards</p><blockquote><p>Original</p></blockquote>");
  });

  it("hydrates cid: inline images and attaches original files when opening Composer in forward mode", async () => {
    mockEditorHtml = '<p></p><hr><img src="cid:pic1@example.com">';
    mockGetAttachmentsForMessage.mockResolvedValue([
      {
        id: "att-1",
        message_id: "m-orig",
        account_id: "acct-1",
        filename: "pic1.png",
        mime_type: "image/png",
        size: 3,
        gmail_attachment_id: "p-1",
        content_id: "pic1@example.com",
        is_inline: 1,
        local_path: null,
      },
      {
        id: "att-2",
        message_id: "m-orig",
        account_id: "acct-1",
        filename: "photo.jpg",
        mime_type: "image/jpeg",
        size: 4,
        gmail_attachment_id: "p-2",
        content_id: null,
        is_inline: 0,
        local_path: null,
      },
    ]);
    mockResolveCidImagesInHtml.mockResolvedValue(
      '<p></p><hr><img src="data:image/png;base64,AQID">',
    );
    mockLoadForwardAttachments.mockResolvedValue([
      {
        filename: "photo.jpg",
        mimeType: "image/jpeg",
        size: 4,
        content: "BAUGBw==",
        bytes: new Uint8Array([4, 5, 6, 7]),
      },
    ]);
    mockComposerState = {
      ...mockComposerState,
      isOpen: true,
      mode: "forward",
      threadId: "t-fwd-1",
      inReplyToMessageId: "m-orig",
      bodyHtml: '<p></p><hr><img src="cid:pic1@example.com">',
      attachments: [],
      sessionNonce: 99,
    };

    render(<Composer />);

    await vi.waitFor(() => {
      expect(mockResolveCidImagesInHtml).toHaveBeenCalled();
      expect(mockEditorSetContent).toHaveBeenCalledWith(
        '<p></p><hr><img src="data:image/png;base64,AQID">',
        { emitUpdate: false },
      );
      expect(mockAddAttachment).toHaveBeenCalledWith(
        expect.objectContaining({
          filename: "photo.jpg",
          mimeType: "image/jpeg",
          content: "BAUGBw==",
        }),
      );
    });
  });

  it("moves email chips between To, Cc, and Bcc and auto-reveals Cc/Bcc while dragging", () => {
    mockComposerState = {
      ...mockComposerState,
      isOpen: true,
      mode: "new",
      to: ["alice@example.com", "bob@example.com"],
      cc: [],
      bcc: [],
      showCcBcc: false,
      sessionNonce: 120,
    };

    render(<Composer />);

    // Dragging from To reveals Cc / Bcc automatically
    fireEvent.click(screen.getByTestId("drag-start-to"));
    expect(mockComposerState.setShowCcBcc).toHaveBeenCalledWith(true);

    // Simulate Cc/Bcc now visible and drop alice@example.com from To -> Cc
    mockComposerState = {
      ...mockComposerState,
      showCcBcc: true,
    };
    render(<Composer />);
    fireEvent.click(screen.getAllByTestId("drop-from-to-cc")[0]!);

    expect(mockComposerState.setTo).toHaveBeenCalledWith(["bob@example.com"]);
    expect(mockComposerState.setCc).toHaveBeenCalledWith(["alice@example.com"]);
  });

  it("does not close composer or block background clicks in modal mode, and never closes on fullpage backdrop click", () => {
    mockComposerState = {
      ...mockComposerState,
      isOpen: true,
      viewMode: "modal",
      isMinimized: false,
      sessionNonce: 130,
    };

    const { rerender } = render(<Composer />);

    const overlay = screen.getByTestId("composer-overlay");
    expect(overlay.className).toContain("pointer-events-none");
    expect(screen.queryByTestId("composer-backdrop")).not.toBeInTheDocument();

    fireEvent.click(overlay);
    expect(mockCloseComposer).not.toHaveBeenCalled();

    mockComposerState = {
      ...mockComposerState,
      viewMode: "fullpage",
    };
    rerender(<Composer />);

    const backdrop = screen.getByTestId("composer-backdrop");
    fireEvent.click(backdrop);
    expect(mockCloseComposer).not.toHaveBeenCalled();
  });

  it("supports minimizing to a docked bar and restoring without closing or unmounting editor state", () => {
    mockComposerState = {
      ...mockComposerState,
      isOpen: true,
      viewMode: "modal",
      isMinimized: false,
      subject: "Follow up",
      sessionNonce: 131,
    };

    const { rerender } = render(<Composer />);
    const minBtn = screen.getByRole("button", { name: "Minimize" });
    fireEvent.click(minBtn);
    expect(mockComposerState.setIsMinimized).toHaveBeenCalledWith(true);

    mockComposerState = {
      ...mockComposerState,
      isMinimized: true,
    };
    rerender(<Composer />);

    expect(screen.getByTestId("composer-body").className).toContain("hidden");
    expect(screen.getByText("Follow up")).toBeInTheDocument();

    const restoreBtn = screen.getByRole("button", { name: "Restore" });
    fireEvent.click(restoreBtn);
    expect(mockComposerState.setIsMinimized).toHaveBeenCalledWith(false);
    expect(mockCloseComposer).not.toHaveBeenCalled();
  });

  it("marks composer panel with data-native-context-menu so right-click Cut/Copy/Paste works", () => {
    mockComposerState = {
      ...mockComposerState,
      isOpen: true,
      sessionNonce: 132,
    };

    render(<Composer />);
    expect(screen.getByTestId("composer-panel")).toHaveAttribute("data-native-context-menu");
  });

  it("prompts confirmation when body mentions attachment without files and sends when confirmed", async () => {
    mockEditorHtml = "<p>Em gửi anh file đính kèm ạ.</p>";
    mockComposerState = {
      ...mockComposerState,
      isOpen: true,
      to: ["alice@example.com"],
      subject: "Báo giá",
      attachments: [],
      sessionNonce: 133,
    };

    render(<Composer />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const dialog = await screen.findByTestId("composer-send-confirm");
    expect(dialog.className).toContain("pointer-events-auto");
    expect(dialog).toHaveTextContent("Your message mentions an attachment, but no files are attached.");

    // Go back cancels sending
    fireEvent.click(screen.getByRole("button", { name: "Go back" }));
    expect(screen.queryByTestId("composer-send-confirm")).not.toBeInTheDocument();

    // Send anyway triggers send flow
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByTestId("composer-send-confirm");
    fireEvent.click(screen.getByRole("button", { name: "Send anyway" }));

    await vi.waitFor(() => {
      expect(mockComposerState.setUndoSendVisible).toHaveBeenCalledWith(true);
    });
    const timerArg = vi.mocked(mockComposerState.setUndoSendTimer).mock.calls[0]?.[0];
    if (timerArg) clearTimeout(timerArg);
  });

  it("ignores attachment keywords inside nested quoted blockquotes when sending", async () => {
    mockEditorHtml =
      '<p>Anh hỗ trợ tạo trên Production nhé.</p>' +
      '<blockquote><p>On Tue wrote:</p>' +
      '<blockquote><p>Inner reply</p></blockquote>' +
      '<p>The information contained in this communication and attachment is confidential.</p></blockquote>';
    mockComposerState = {
      ...mockComposerState,
      isOpen: true,
      to: ["alice@example.com"],
      subject: "Re: Deploy",
      attachments: [],
      sessionNonce: 135,
    };

    render(<Composer />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await vi.waitFor(() => {
      expect(mockComposerState.setUndoSendVisible).toHaveBeenCalledWith(true);
    });
    expect(screen.queryByTestId("composer-send-confirm")).not.toBeInTheDocument();
    const timerArg = vi.mocked(mockComposerState.setUndoSendTimer).mock.calls[0]?.[0];
    if (timerArg) clearTimeout(timerArg);
  });

  it("allows collapsing and expanding signature preview inside Composer", () => {
    mockComposerState = {
      ...mockComposerState,
      isOpen: true,
      signatureHtml: "<p>Best regards, Giang</p>",
      sessionNonce: 134,
    };

    render(<Composer />);
    expect(screen.getByTestId("composer-signature-preview")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Hide signature" }));
    expect(screen.queryByTestId("composer-signature-preview")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show signature" }));
    expect(screen.getByTestId("composer-signature-preview")).toBeInTheDocument();
  });
});
