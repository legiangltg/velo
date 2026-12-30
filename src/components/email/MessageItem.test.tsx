import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { createRef } from "react";
import { MessageItem } from "./MessageItem";
import type { DbMessage } from "@/services/db/messages";
import type { DbAttachment } from "@/services/db/attachments";
import { getAttachmentsForMessage } from "./AttachmentList";

vi.mock("./EmailRenderer", () => ({
  EmailRenderer: () => <div data-testid="email-renderer" />,
}));

vi.mock("./InlineAttachmentPreview", () => ({
  InlineAttachmentPreview: ({
    attachments,
    onAttachmentClick,
  }: {
    attachments: DbAttachment[];
    onAttachmentClick: (att: DbAttachment) => void;
  }) =>
    attachments.length > 0 ? (
      <button
        type="button"
        data-testid="inline-attachment-trigger"
        onClick={() => onAttachmentClick(attachments[0])}
      >
        inline
      </button>
    ) : null,
}));

vi.mock("./AttachmentList", () => ({
  AttachmentList: ({
    previewAttachment,
  }: {
    previewAttachment?: DbAttachment | null;
  }) => (
    <div data-testid="attachment-list-preview">
      {previewAttachment?.filename ?? "none"}
    </div>
  ),
  getAttachmentsForMessage: vi.fn().mockResolvedValue([]),
}));

vi.mock("./AuthBadge", () => ({
  AuthBadge: () => null,
}));

vi.mock("./AuthWarningBanner", () => ({
  AuthWarningBanner: () => null,
}));

function makeMessage(overrides: Partial<DbMessage> = {}): DbMessage {
  return {
    id: "m1",
    account_id: "a1",
    thread_id: "t1",
    from_address: "bob@example.com",
    from_name: "Bob",
    to_addresses: "alice@example.com",
    cc_addresses: null,
    bcc_addresses: null,
    reply_to: null,
    subject: "Test subject",
    snippet: "Test snippet",
    date: Date.now(),
    is_read: 0,
    is_starred: 0,
    body_html: "<p>Hello</p>",
    body_text: "Hello",
    body_cached: 1,
    raw_size: 100,
    internal_date: null,
    list_unsubscribe: null,
    list_unsubscribe_post: null,
    auth_results: null,
    message_id_header: null,
    references_header: null,
    in_reply_to_header: null,
    ...overrides,
  };
}

describe("MessageItem", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders sender name", () => {
    render(<MessageItem message={makeMessage()} isLast={true} blockImages={false} />);
    expect(screen.getByText("Bob")).toBeInTheDocument();
  });

  it("applies red background when isSpam is true", () => {
    const { container } = render(
      <MessageItem message={makeMessage()} isLast={true} blockImages={false} isSpam={true} />,
    );
    const wrapper = container.firstElementChild!;
    expect(wrapper.className).toContain("bg-red-500/8");
  });

  it("does not apply red background when isSpam is false", () => {
    const { container } = render(
      <MessageItem message={makeMessage()} isLast={true} blockImages={false} isSpam={false} />,
    );
    const wrapper = container.firstElementChild!;
    expect(wrapper.className).not.toContain("bg-red-500");
  });

  it("does not apply red background when isSpam is undefined", () => {
    const { container } = render(
      <MessageItem message={makeMessage()} isLast={true} blockImages={false} />,
    );
    const wrapper = container.firstElementChild!;
    expect(wrapper.className).not.toContain("bg-red-500");
  });

  it("applies focus ring when focused prop is true", () => {
    const { container } = render(
      <MessageItem message={makeMessage()} isLast={false} blockImages={false} focused={true} />,
    );
    const wrapper = container.firstElementChild!;
    expect(wrapper.className).toContain("ring-accent/50");
  });

  it("does not apply focus ring when focused is false", () => {
    const { container } = render(
      <MessageItem message={makeMessage()} isLast={false} blockImages={false} focused={false} />,
    );
    const wrapper = container.firstElementChild!;
    expect(wrapper.className).not.toContain("ring-accent/50");
  });

  it("auto-expands when focused becomes true", () => {
    // Render collapsed (isLast=false, not focused)
    const { container, rerender } = render(
      <MessageItem message={makeMessage()} isLast={false} blockImages={false} focused={false} />,
    );
    // Should be collapsed — no email renderer visible
    expect(container.querySelector("[data-testid='email-renderer']")).toBeNull();

    // Now set focused=true
    rerender(
      <MessageItem message={makeMessage()} isLast={false} blockImages={false} focused={true} />,
    );
    // Should now be expanded — email renderer visible
    expect(container.querySelector("[data-testid='email-renderer']")).toBeInTheDocument();
  });

  it("forwards ref to outer div", () => {
    const ref = createRef<HTMLDivElement>();
    render(
      <MessageItem ref={ref} message={makeMessage()} isLast={true} blockImages={false} />,
    );
    expect(ref.current).toBeInstanceOf(HTMLDivElement);
  });

  it("displays To, Cc, and Bcc recipients when expanded", () => {
    render(
      <MessageItem
        message={makeMessage({
          to_addresses: "alice@example.com",
          cc_addresses: "carol@example.com, dave@example.com",
          bcc_addresses: "secret@example.com",
        })}
        isLast={true}
        blockImages={false}
      />,
    );

    expect(screen.getByText(/alice@example\.com/)).toBeInTheDocument();
    expect(screen.getByText(/carol@example\.com, dave@example\.com/)).toBeInTheDocument();
    expect(screen.getByText(/secret@example\.com/)).toBeInTheDocument();
  });

  it("hides Cc and Bcc rows when null", () => {
    render(
      <MessageItem
        message={makeMessage({
          to_addresses: "alice@example.com",
          cc_addresses: null,
          bcc_addresses: null,
        })}
        isLast={true}
        blockImages={false}
      />,
    );

    expect(screen.getByText(/alice@example\.com/)).toBeInTheDocument();
    expect(screen.queryByText(/^Cc:$/)).toBeNull();
    expect(screen.queryByText(/^Bcc:$/)).toBeNull();
  });

  it("respects defaultExpanded override over isLast", () => {
    const { container, rerender } = render(
      <MessageItem message={makeMessage()} isLast={false} defaultExpanded={true} blockImages={false} />,
    );
    expect(container.querySelector("[data-testid='email-renderer']")).toBeInTheDocument();

    rerender(
      <MessageItem message={makeMessage()} isLast={true} defaultExpanded={false} blockImages={false} />,
    );
    expect(container.querySelector("[data-testid='email-renderer']")).toBeNull();
  });

  it("opens AttachmentList preview when an inline attachment card is clicked", async () => {
    const pdfAttachment: DbAttachment = {
      id: "att-pdf",
      account_id: "a1",
      message_id: "m1",
      gmail_attachment_id: "part-1",
      filename: "invoice.pdf",
      mime_type: "application/pdf",
      size: 2048,
      content_id: null,
      is_inline: 0,
      local_path: null,
    };
    vi.mocked(getAttachmentsForMessage).mockResolvedValueOnce([pdfAttachment]);

    render(
      <MessageItem
        message={makeMessage({ has_attachments: 1 })}
        isLast={true}
        blockImages={false}
      />,
    );

    const trigger = await screen.findByTestId("inline-attachment-trigger");
    expect(screen.getByTestId("attachment-list-preview")).toHaveTextContent("none");

    await act(async () => {
      trigger.click();
    });

    expect(screen.getByTestId("attachment-list-preview")).toHaveTextContent("invoice.pdf");
  });

  it("allows adding and viewing a private note on an earlier collapsed email in a grouped thread", async () => {
    const onToggleNote = vi.fn();
    const { rerender } = render(
      <MessageItem
        message={makeMessage({ id: "m-earlier", snippet: "Original quote" })}
        isLast={false}
        defaultExpanded={false}
        totalMessages={3}
        blockImages={false}
        noteText="Check price clause"
        onToggleNote={onToggleNote}
      />,
    );

    // Collapsed header shows note preview pill
    expect(screen.getByText("Check price clause")).toBeInTheDocument();

    const noteBtn = screen.getByRole("button", { name: "Edit note for this email" });
    await act(async () => {
      noteBtn.click();
    });
    expect(onToggleNote).toHaveBeenCalledWith("m-earlier");

    // Re-render in editing state (now expanded) to verify inline editor renders
    rerender(
      <MessageItem
        message={makeMessage({ id: "m-earlier", snippet: "Original quote" })}
        isLast={false}
        defaultExpanded={true}
        totalMessages={3}
        blockImages={false}
        noteText="Check price clause"
        isEditingNote={true}
        onToggleNote={onToggleNote}
      />,
    );

    expect(screen.getByLabelText("Email Note")).toHaveValue("Check price clause");
  });

  it("collapses long recipient lists beyond 3 addresses with a +N more toggle", async () => {
    render(
      <MessageItem
        message={makeMessage({
          to_addresses: "a@ex.com, b@ex.com, c@ex.com, d@ex.com, e@ex.com",
        })}
        isLast={true}
        blockImages={false}
      />,
    );

    expect(screen.getByText(/a@ex\.com, b@ex\.com, c@ex\.com/)).toBeInTheDocument();
    expect(screen.queryByText(/d@ex\.com/)).toBeNull();

    const moreBtn = screen.getByRole("button", { name: "+2 more" });
    await act(async () => {
      moreBtn.click();
    });

    expect(screen.getByText(/d@ex\.com, e@ex\.com/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show fewer" })).toBeInTheDocument();
  });

  it("responds to expandCommand version updates for Expand All / Collapse All", () => {
    const { container, rerender } = render(
      <MessageItem
        message={makeMessage()}
        isLast={false}
        defaultExpanded={false}
        expandCommand={null}
        blockImages={false}
      />,
    );
    expect(container.querySelector("[data-testid='email-renderer']")).toBeNull();

    rerender(
      <MessageItem
        message={makeMessage()}
        isLast={false}
        defaultExpanded={false}
        expandCommand={{ expanded: true, version: 1 }}
        blockImages={false}
      />,
    );
    expect(container.querySelector("[data-testid='email-renderer']")).toBeInTheDocument();

    rerender(
      <MessageItem
        message={makeMessage()}
        isLast={false}
        defaultExpanded={false}
        expandCommand={{ expanded: false, version: 2 }}
        blockImages={false}
      />,
    );
    expect(container.querySelector("[data-testid='email-renderer']")).toBeNull();
  });

  it("displays attachment badge with filename and count when message is collapsed", () => {
    render(
      <MessageItem
        message={makeMessage({
          attachment_count: 3,
          attachment_names: "hop_dong.pdf\x1fphu_luc.xlsx\x1fhop_dong.pdf",
        })}
        isLast={false}
        defaultExpanded={false}
        blockImages={false}
      />,
    );

    const badge = screen.getByTestId("collapsed-attachment-badge");
    expect(badge).toHaveTextContent("hop_dong.pdf (+2)");
    expect(badge).toHaveAttribute("title", "hop_dong.pdf, phu_luc.xlsx");
  });

  it("hides collapsed attachment badge when expanded or when message has zero attachments", () => {
    const { rerender } = render(
      <MessageItem
        message={makeMessage({ attachment_count: 0, attachment_names: null })}
        isLast={false}
        defaultExpanded={false}
        blockImages={false}
      />,
    );
    expect(screen.queryByTestId("collapsed-attachment-badge")).not.toBeInTheDocument();

    rerender(
      <MessageItem
        message={makeMessage({
          attachment_count: 1,
          attachment_names: "invoice.pdf",
        })}
        isLast={true}
        defaultExpanded={true}
        blockImages={false}
      />,
    );
    expect(screen.queryByTestId("collapsed-attachment-badge")).not.toBeInTheDocument();
  });
});
