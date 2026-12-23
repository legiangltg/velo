import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const mockSetContent = vi.fn();
const mockFocus = vi.fn();
const mockEditor = {
  isEmpty: true,
  getHTML: () => "<p></p>",
  commands: { setContent: mockSetContent, focus: mockFocus },
  on: vi.fn(),
  off: vi.fn(),
  isActive: () => false,
  can: () => ({ undo: () => false, redo: () => false }),
};

const mockIsAutoDraftEnabled = vi.fn();
const mockGenerateAutoDraft = vi.fn();
const mockRegenerateAutoDraft = vi.fn();
const mockIsAiAvailable = vi.fn();
const mockSendEmail = vi.fn().mockResolvedValue({ success: true });
const mockResolveCidImagesInHtml = vi.fn((_a: string, _m: string, html: string) =>
  Promise.resolve(html),
);
const mockLoadForwardAttachments = vi.fn().mockResolvedValue([]);

vi.mock("@tiptap/react", () => ({
  useEditor: () => mockEditor,
  EditorContent: () => <div data-testid="inline-editor" />,
}));

vi.mock("@/components/composer/EditorToolbar", () => ({
  EditorToolbar: () => null,
}));

vi.mock("@/services/ai/writingStyleService", () => ({
  isAutoDraftEnabled: (...args: unknown[]) => mockIsAutoDraftEnabled(...args),
  generateAutoDraft: (...args: unknown[]) => mockGenerateAutoDraft(...args),
  regenerateAutoDraft: (...args: unknown[]) => mockRegenerateAutoDraft(...args),
}));

vi.mock("@/services/ai/providerManager", () => ({
  isAiAvailable: (...args: unknown[]) => mockIsAiAvailable(...args),
}));

vi.mock("@/services/db/signatures", () => ({
  getDefaultSignature: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/services/emailActions", () => ({
  sendEmail: (...args: unknown[]) => mockSendEmail(...args),
  archiveThread: vi.fn(),
}));

vi.mock("@/utils/quoteHydration", () => ({
  resolveCidImagesInHtml: (...args: unknown[]) => mockResolveCidImagesInHtml(...args),
  loadForwardAttachments: (...args: unknown[]) => mockLoadForwardAttachments(...args),
}));

vi.mock("@/services/db/settings", () => ({
  getSetting: vi.fn().mockResolvedValue("0"),
  setSetting: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/stores/accountStore", () => ({
  useAccountStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      accounts: [{ id: "acct-1", email: "me@example.com", displayName: "Me" }],
    }),
}));

vi.mock("@/stores/composerStore", () => ({
  useComposerStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) =>
      selector({ openComposer: vi.fn() }),
    {
      getState: () => ({
        openComposer: vi.fn(),
        setUndoSendVisible: vi.fn(),
        setUndoSendTimer: vi.fn(),
      }),
    },
  ),
}));

vi.mock("@/stores/uiStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/stores/uiStore")>();
  return actual;
});

import { InlineReply } from "./InlineReply";
import { useUIStore } from "@/stores/uiStore";
import type { Thread } from "@/stores/threadStore";
import type { DbMessage } from "@/services/db/messages";

const sampleThread: Thread = {
  id: "t-1",
  accountId: "acct-1",
  subject: "Project status",
  snippet: "Any update?",
  lastMessageAt: 1700000000,
  messageCount: 1,
  isRead: true,
  isStarred: false,
  isPinned: false,
  hasAttachments: false,
  labelIds: ["INBOX"],
  category: "Primary",
  snoozedUntil: null,
  fromName: "Alice",
  fromAddress: "alice@example.com",
};

const sampleMessages: DbMessage[] = [
  {
    id: "m-1",
    account_id: "acct-1",
    thread_id: "t-1",
    from_address: "alice@example.com",
    from_name: "Alice",
    to_addresses: "me@example.com",
    cc_addresses: null,
    bcc_addresses: null,
    reply_to: null,
    subject: "Project status",
    snippet: "Any update?",
    date: 1700000000000,
    is_read: 1,
    is_starred: 0,
    body_html: "<p>Any update?</p>",
    body_text: "Any update?",
    body_cached: 1,
    raw_size: null,
    internal_date: null,
    list_unsubscribe: null,
    list_unsubscribe_post: null,
    auth_results: null,
    message_id_header: null,
    references_header: null,
    in_reply_to_header: null,
    imap_uid: null,
    imap_folder: null,
  },
];

describe("InlineReply manual AI Draft Reply button", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUIStore.getState().setLanguage("en");
    mockIsAiAvailable.mockResolvedValue(true);
    mockIsAutoDraftEnabled.mockResolvedValue(false);
    mockGenerateAutoDraft.mockResolvedValue("<p>Hi Alice, things are on track.</p>");
    mockRegenerateAutoDraft.mockResolvedValue("<p>Hi Alice, we are finishing today.</p>");
    HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  it("allows manual AI draft generation even when automatic auto-draft is turned off", async () => {
    render(
      <InlineReply
        thread={sampleThread}
        messages={sampleMessages}
        accountId="acct-1"
        onSent={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Reply" }));

    const manualBtn = await screen.findByRole("button", { name: "AI Draft Reply" });
    expect(mockGenerateAutoDraft).not.toHaveBeenCalled();

    fireEvent.click(manualBtn);

    await vi.waitFor(() => {
      expect(mockGenerateAutoDraft).toHaveBeenCalledWith("t-1", "acct-1", sampleMessages, "reply");
      expect(mockSetContent).toHaveBeenCalledWith("<p>Hi Alice, things are on track.</p>");
    });

    const regenBtn = await screen.findByRole("button", { name: "Regenerate AI Draft" });
    fireEvent.click(regenBtn);

    await vi.waitFor(() => {
      expect(mockRegenerateAutoDraft).toHaveBeenCalledWith("t-1", "acct-1", sampleMessages, "reply");
      expect(mockSetContent).toHaveBeenCalledWith("<p>Hi Alice, we are finishing today.</p>");
    });
  });

  it("excludes current account email from Reply All recipients regardless of case or display name", () => {
    const msgs: DbMessage[] = [
      {
        ...sampleMessages[0]!,
        from_address: "alice@example.com",
        to_addresses: '"Me" <ME@example.com>, bob@example.com',
        cc_addresses: "me@example.com, carol@example.com",
      },
    ];

    render(
      <InlineReply
        thread={sampleThread}
        messages={msgs}
        accountId="acct-1"
        onSent={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Reply All" }));
    expect(screen.getByText("to alice@example.com, bob@example.com")).toBeInTheDocument();
  });

  it("includes hydrated forward body and attachments when sending a forward from InlineReply", async () => {
    const fwdMsgs: DbMessage[] = [
      {
        ...sampleMessages[0]!,
        id: "m-fwd",
        body_html: '<p>Photo below</p><img src="cid:img1@mail">',
      },
    ];
    mockResolveCidImagesInHtml.mockImplementation((_a: string, _m: string, html: string) =>
      Promise.resolve(html.replace("cid:img1@mail", "data:image/png;base64,QUJD")),
    );
    mockLoadForwardAttachments.mockResolvedValue([
      {
        filename: "pic.jpg",
        mimeType: "image/jpeg",
        size: 3,
        content: "AQID",
        bytes: new Uint8Array([1, 2, 3]),
      },
    ]);

    render(
      <InlineReply
        thread={sampleThread}
        messages={fwdMsgs}
        accountId="acct-1"
        onSent={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    const forwardButtons = screen.getAllByRole("button", { name: "Forward" });
    fireEvent.click(forwardButtons[forwardButtons.length - 1]!);

    await vi.waitFor(() => {
      expect(mockResolveCidImagesInHtml).toHaveBeenCalled();
      expect(mockLoadForwardAttachments).toHaveBeenCalledWith(
        "acct-1",
        "m-fwd",
        '<p>Photo below</p><img src="cid:img1@mail">',
      );
      expect(mockSendEmail).toHaveBeenCalledTimes(1);
    });

    const rawBase64Url = mockSendEmail.mock.calls[0]![1] as string;
    let b64 = rawBase64Url.replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4 !== 0) b64 += "=";
    const rawEmail = atob(b64);
    expect(rawEmail).toContain("multipart/mixed");
    expect(rawEmail).toContain("multipart/related");
    expect(rawEmail).toContain("QUJD");
    expect(rawEmail).toContain("pic.jpg");
    expect(rawEmail).toContain("AQID");
  });

  it("includes RFC Message-ID In-Reply-To and References headers instead of internal DB id when replying", async () => {
    const replyMsgs: DbMessage[] = [
      {
        ...sampleMessages[0]!,
        id: "imap-acct-1-INBOX-42",
        message_id_header: "personA@example.com",
        references_header: "<root@example.com>",
      },
    ];

    render(
      <InlineReply
        thread={sampleThread}
        messages={replyMsgs}
        accountId="acct-1"
        onSent={vi.fn()}
      />,
    );

    const replyBtns = screen.getAllByRole("button", { name: "Reply" });
    fireEvent.click(replyBtns[0]!);
    const submitBtns = screen.getAllByRole("button", { name: "Reply" });
    fireEvent.click(submitBtns[submitBtns.length - 1]!);

    await vi.waitFor(() => {
      expect(mockSendEmail).toHaveBeenCalledTimes(1);
    });

    const rawBase64Url = mockSendEmail.mock.calls[0]![1] as string;
    let b64 = rawBase64Url.replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4 !== 0) b64 += "=";
    const rawEmail = atob(b64);
    expect(rawEmail).toContain("In-Reply-To: <personA@example.com>");
    expect(rawEmail).toContain("References: <root@example.com> <personA@example.com>");
    expect(rawEmail).not.toContain("In-Reply-To: imap-acct-1-INBOX-42");
  });

  it("allows attaching and removing files in quick reply and includes them when sending", async () => {
    const { container } = render(
      <InlineReply
        thread={sampleThread}
        messages={sampleMessages}
        accountId="acct-1"
        onSent={vi.fn()}
      />,
    );

    const replyBtns = screen.getAllByRole("button", { name: "Reply" });
    fireEvent.click(replyBtns[0]!);

    expect(container.querySelector("[data-native-context-menu]")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Attach" })).toBeInTheDocument();

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["hello attachment"], "notes.txt", { type: "text/plain" });
    fireEvent.change(fileInput, { target: { files: [file] } });

    expect(await screen.findByText("notes.txt")).toBeInTheDocument();

    const submitBtns = screen.getAllByRole("button", { name: "Reply" });
    fireEvent.click(submitBtns[submitBtns.length - 1]!);

    await vi.waitFor(() => {
      expect(mockSendEmail).toHaveBeenCalledTimes(1);
    });

    const rawBase64Url = mockSendEmail.mock.calls[0]![1] as string;
    let b64 = rawBase64Url.replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4 !== 0) b64 += "=";
    const rawEmail = atob(b64);
    expect(rawEmail).toContain("multipart/mixed");
    expect(rawEmail).toContain("notes.txt");
  });
});
