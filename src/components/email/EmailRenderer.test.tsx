import { render, waitFor } from "@testing-library/react";
import { EmailRenderer } from "./EmailRenderer";
import type { DbAttachment } from "@/services/db/attachments";

// Mock dependencies
vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
}));

vi.mock("@/utils/sanitize", () => ({
  sanitizeHtml: (html: string) => html,
  escapeHtml: (text: string) => text,
}));

vi.mock("@/services/db/imageAllowlist", () => ({
  addToAllowlist: vi.fn(),
}));

vi.mock("@/stores/uiStore", () => ({
  useUIStore: (selector: (s: { theme: string }) => string) =>
    selector({ theme: "light" }),
}));

const mockFetchAttachment = vi.fn();

vi.mock("@/services/email/providerFactory", () => ({
  getEmailProvider: vi.fn().mockResolvedValue({
    fetchAttachment: (...args: unknown[]) => mockFetchAttachment(...args),
  }),
}));

// Mock ResizeObserver for jsdom
class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

function makeAttachment(overrides: Partial<DbAttachment> = {}): DbAttachment {
  return {
    id: "att-1",
    message_id: "msg-1",
    account_id: "acc-1",
    filename: "icon.png",
    mime_type: "image/png",
    size: 1024,
    gmail_attachment_id: "gmail-att-1",
    content_id: "icon@example.com",
    is_inline: 1,
    local_path: null,
    ...overrides,
  };
}

describe("EmailRenderer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders plain text when no html provided", () => {
    const { container } = render(
      <EmailRenderer html={null} text="Hello world" />,
    );
    expect(container.querySelector("iframe")).toBeTruthy();
  });

  it("renders html content in iframe", () => {
    const { container } = render(
      <EmailRenderer html="<p>Hello</p>" text={null} />,
    );
    expect(container.querySelector("iframe")).toBeTruthy();
  });

  it("resolves cid: references by fetching inline attachment data", async () => {
    const base64Data = btoa("fake-image-data");
    mockFetchAttachment.mockResolvedValue({ data: base64Data, size: 100 });

    const inlineAttachments = [makeAttachment()];

    const { container } = render(
      <EmailRenderer
        html='<img src="cid:icon@example.com" />'
        text={null}
        accountId="acc-1"
        messageId="msg-1"
        inlineAttachments={inlineAttachments}
      />,
    );

    await waitFor(() => {
      expect(mockFetchAttachment).toHaveBeenCalledWith("msg-1", "gmail-att-1");
    });

    expect(container.querySelector("iframe")).toBeTruthy();
  });

  it("skips cid resolution when no inline attachments", () => {
    render(
      <EmailRenderer
        html='<img src="cid:missing@example.com" />'
        text={null}
        accountId="acc-1"
        messageId="msg-1"
        inlineAttachments={[]}
      />,
    );

    expect(mockFetchAttachment).not.toHaveBeenCalled();
  });

  it("skips cid resolution when accountId or messageId missing", () => {
    const inlineAttachments = [makeAttachment()];

    render(
      <EmailRenderer
        html='<img src="cid:icon@example.com" />'
        text={null}
        inlineAttachments={inlineAttachments}
      />,
    );

    expect(mockFetchAttachment).not.toHaveBeenCalled();
  });

  it("handles fetch failure gracefully", async () => {
    mockFetchAttachment.mockRejectedValue(new Error("Network error"));

    const inlineAttachments = [makeAttachment()];

    const { container } = render(
      <EmailRenderer
        html='<img src="cid:icon@example.com" />'
        text={null}
        accountId="acc-1"
        messageId="msg-1"
        inlineAttachments={inlineAttachments}
      />,
    );

    await waitFor(() => {
      expect(mockFetchAttachment).toHaveBeenCalled();
    });

    expect(container.querySelector("iframe")).toBeTruthy();
  });

  it("resolves multiple cid references", async () => {
    mockFetchAttachment
      .mockResolvedValueOnce({ data: btoa("img1"), size: 50 })
      .mockResolvedValueOnce({ data: btoa("img2"), size: 60 });

    const inlineAttachments = [
      makeAttachment({ id: "att-1", content_id: "img1@ex.com", gmail_attachment_id: "g1" }),
      makeAttachment({ id: "att-2", content_id: "img2@ex.com", gmail_attachment_id: "g2", mime_type: "image/jpeg" }),
    ];

    render(
      <EmailRenderer
        html='<img src="cid:img1@ex.com" /><img src="cid:img2@ex.com" />'
        text={null}
        accountId="acc-1"
        messageId="msg-1"
        inlineAttachments={inlineAttachments}
      />,
    );

    await waitFor(() => {
      expect(mockFetchAttachment).toHaveBeenCalledTimes(2);
      expect(mockFetchAttachment).toHaveBeenCalledWith("msg-1", "g1");
      expect(mockFetchAttachment).toHaveBeenCalledWith("msg-1", "g2");
    });
  });

  it("ignores attachments without content_id or gmail_attachment_id", () => {
    const inlineAttachments = [
      makeAttachment({ content_id: null }),
      makeAttachment({ id: "att-2", gmail_attachment_id: null }),
    ];

    render(
      <EmailRenderer
        html='<img src="cid:icon@example.com" />'
        text={null}
        accountId="acc-1"
        messageId="msg-1"
        inlineAttachments={inlineAttachments}
      />,
    );

    expect(mockFetchAttachment).not.toHaveBeenCalled();
  });

  it("collapses HTML quotes by default and expands when clicked", () => {
    const { container } = render(
      <EmailRenderer
        html='<p>Sounds good!</p><blockquote><p>On Mon, Alice wrote:</p><p>Earlier text</p></blockquote>'
        text={null}
      />,
    );

    const iframe = container.querySelector("iframe")!;
    const doc = iframe.contentDocument!;
    const toggle = doc.querySelector<HTMLButtonElement>(".velo-quote-toggle")!;
    const content = doc.querySelector<HTMLElement>(".velo-quote-content")!;

    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(content.hidden).toBe(true);

    toggle.click();

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(content.hidden).toBe(false);

    toggle.click();

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(content.hidden).toBe(true);
  });

  it("collapses plain-text > quotes by default and expands when clicked", () => {
    const { container } = render(
      <EmailRenderer
        html={null}
        text={"Got it.\n\nOn Mon, Alice wrote:\n> Original line 1\n> Original line 2"}
      />,
    );

    const iframe = container.querySelector("iframe")!;
    const doc = iframe.contentDocument!;
    const toggle = doc.querySelector<HTMLButtonElement>(".velo-quote-toggle")!;
    const content = doc.querySelector<HTMLElement>(".velo-quote-content")!;

    expect(toggle).toBeTruthy();
    expect(content.hidden).toBe(true);
    expect(content.textContent).toContain("> Original line 1");

    toggle.click();
    expect(content.hidden).toBe(false);
  });

  it("collapses and toggles multi-level plain-text quotes (>, >>) independently", () => {
    const { container } = render(
      <EmailRenderer
        html={null}
        text={"Newest\n\n> Level 1\n>> Level 2"}
      />,
    );

    const iframe = container.querySelector("iframe")!;
    const doc = iframe.contentDocument!;
    const toggles = doc.querySelectorAll<HTMLButtonElement>(".velo-quote-toggle");
    const contents = doc.querySelectorAll<HTMLElement>(".velo-quote-content");

    expect(toggles).toHaveLength(2);
    expect(contents[0]!.hidden).toBe(true);
    expect(contents[1]!.hidden).toBe(true);

    toggles[0]!.click();
    expect(contents[0]!.hidden).toBe(false);
    expect(contents[1]!.hidden).toBe(true);

    toggles[1]!.click();
    expect(contents[1]!.hidden).toBe(false);
  });

  it("hides HTML and plain-text signatures by default and shows when clicked", () => {
    const htmlView = render(
      <EmailRenderer
        html='<div>Hi Alice,</div>-- <br><div class="gmail_signature">Bob Smith</div><blockquote><p>Old</p></blockquote>'
        text={null}
      />,
    );

    const htmlDoc = htmlView.container.querySelector("iframe")!.contentDocument!;
    const sigToggle = htmlDoc.querySelector<HTMLButtonElement>(".velo-signature-toggle")!;
    const sigContent = htmlDoc.querySelector<HTMLElement>(".velo-signature-content")!;
    const quoteContent = htmlDoc.querySelector<HTMLElement>(".velo-quote-content")!;

    expect(sigToggle).toBeTruthy();
    expect(sigToggle.getAttribute("aria-expanded")).toBe("false");
    expect(sigContent.hidden).toBe(true);
    expect(quoteContent.hidden).toBe(true);

    sigToggle.click();
    expect(sigToggle.getAttribute("aria-expanded")).toBe("true");
    expect(sigContent.hidden).toBe(false);
    expect(sigContent.textContent).toContain("Bob Smith");
    expect(quoteContent.hidden).toBe(true);

    const plainView = render(
      <EmailRenderer
        html={null}
        text={"Thanks!\n\n-- \nBob\n\nOn Mon, Alice wrote:\n> Hello"}
      />,
    );

    const plainDoc = plainView.container.querySelector("iframe")!.contentDocument!;
    const plainSigToggle = plainDoc.querySelector<HTMLButtonElement>(".velo-signature-toggle")!;
    const plainSigContent = plainDoc.querySelector<HTMLElement>(".velo-signature-content")!;

    expect(plainSigToggle).toBeTruthy();
    expect(plainSigContent.hidden).toBe(true);
    plainSigToggle.click();
    expect(plainSigContent.hidden).toBe(false);
    expect(plainSigContent.textContent).toContain("Bob");
  });

  it("hides corporate signature without explicit class in EmailRenderer and reveals on click", () => {
    const { container } = render(
      <EmailRenderer
        html={`
          <div>
            <p>Em gửi anh báo giá ạ.</p>
            <p>Best Regards.</p>
            <p>NGUYỄN TRẦN NAM PHƯƠNG - Hành chính nhân sự HCM</p>
            <p>CÔNG TY CỔ PHẦN DỊCH VỤ T-VAN HILO</p>
            <p>Add: 5B Phổ Quang</p>
            <p>Email: phuongntn@hilo.com.vn</p>
            <p>Hotline: 1900 29 29 62</p>
          </div>
        `}
        text={null}
      />,
    );

    const doc = container.querySelector("iframe")!.contentDocument!;
    const sigToggle = doc.querySelector<HTMLButtonElement>(".velo-signature-toggle")!;
    const sigContent = doc.querySelector<HTMLElement>(".velo-signature-content")!;

    expect(sigToggle).toBeTruthy();
    expect(sigContent.hidden).toBe(true);
    expect(sigContent.textContent).toContain("NGUYỄN TRẦN NAM PHƯƠNG");

    sigToggle.click();
    expect(sigContent.hidden).toBe(false);
  });

  it("resolves cid: inline images for IMAP attachments using imap_part_id and normalized Content-ID", async () => {
    mockFetchAttachment.mockResolvedValueOnce({ data: btoa("pngbytes"), size: 8 });

    const { container } = render(
      <EmailRenderer
        html={'<p>Logo: <img src="cid:LOGO01@domain.com"></p>'}
        text={null}
        accountId="acc-imap"
        messageId="msg-imap-9"
        inlineAttachments={[
          {
            id: "att-inline-1",
            message_id: "msg-imap-9",
            account_id: "acc-imap",
            filename: "logo.png",
            mime_type: "image/png",
            size: 8,
            gmail_attachment_id: null,
            imap_part_id: "1.1.2",
            content_id: "<logo01@domain.com>",
            is_inline: 1,
            local_path: null,
          },
        ]}
      />,
    );

    await waitFor(() => {
      expect(mockFetchAttachment).toHaveBeenCalledWith("msg-imap-9", "1.1.2");
      const doc = container.querySelector("iframe")!.contentDocument!;
      const img = doc.querySelector("img")!;
      expect(img.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
    });
  });
});
