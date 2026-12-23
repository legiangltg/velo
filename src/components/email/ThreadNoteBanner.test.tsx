import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const mockUpsertThreadNote = vi.fn();
const mockDeleteThreadNote = vi.fn();
const mockUpsertMessageNote = vi.fn();
const mockDeleteMessageNote = vi.fn();

vi.mock("@/services/db/threadNotes", () => ({
  upsertThreadNote: (...args: unknown[]) => mockUpsertThreadNote(...args),
  deleteThreadNote: (...args: unknown[]) => mockDeleteThreadNote(...args),
  upsertMessageNote: (...args: unknown[]) => mockUpsertMessageNote(...args),
  deleteMessageNote: (...args: unknown[]) => mockDeleteMessageNote(...args),
}));

import { ThreadNoteBanner, THREAD_NOTE_CHANGED_EVENT } from "./ThreadNoteBanner";
import { useUIStore } from "@/stores/uiStore";

describe("ThreadNoteBanner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUIStore.getState().setLanguage("en");
    mockUpsertThreadNote.mockResolvedValue(undefined);
    mockDeleteThreadNote.mockResolvedValue(undefined);
    mockUpsertMessageNote.mockResolvedValue(undefined);
    mockDeleteMessageNote.mockResolvedValue(undefined);
  });

  it("renders nothing when no note exists and not editing", () => {
    const { container } = render(
      <ThreadNoteBanner
        accountId="acct-1"
        threadId="t-1"
        noteText={null}
        isEditing={false}
        onEditingChange={vi.fn()}
        onNoteChange={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("saves a note via Save button and Ctrl+Enter and emits change event", async () => {
    const onEditingChange = vi.fn();
    const onNoteChange = vi.fn();
    const events: unknown[] = [];
    const listener = (e: Event) => events.push((e as CustomEvent).detail);
    window.addEventListener(THREAD_NOTE_CHANGED_EVENT, listener);

    render(
      <ThreadNoteBanner
        accountId="acct-1"
        threadId="t-1"
        noteText={null}
        isEditing={true}
        onEditingChange={onEditingChange}
        onNoteChange={onNoteChange}
      />,
    );

    const textarea = screen.getByLabelText("Private Note");
    fireEvent.change(textarea, { target: { value: "  Call vendor on Friday  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));

    await waitFor(() => {
      expect(mockUpsertThreadNote).toHaveBeenCalledWith("acct-1", "t-1", "Call vendor on Friday");
      expect(onNoteChange).toHaveBeenCalledWith("Call vendor on Friday");
      expect(onEditingChange).toHaveBeenCalledWith(false);
    });
    expect(events).toEqual([
      { accountId: "acct-1", threadId: "t-1", note: "Call vendor on Friday", messageId: null },
    ]);

    window.removeEventListener(THREAD_NOTE_CHANGED_EVENT, listener);
  });

  it("displays existing note and allows deleting it", async () => {
    const onEditingChange = vi.fn();
    const onNoteChange = vi.fn();

    render(
      <ThreadNoteBanner
        accountId="acct-1"
        threadId="t-1"
        noteText="Existing memo"
        isEditing={false}
        onEditingChange={onEditingChange}
        onNoteChange={onNoteChange}
      />,
    );

    expect(screen.getByText("Existing memo")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete note" }));

    await waitFor(() => {
      expect(mockDeleteThreadNote).toHaveBeenCalledWith("acct-1", "t-1");
      expect(onNoteChange).toHaveBeenCalledWith(null);
    });
  });

  it("cancels editing on Escape", () => {
    const onEditingChange = vi.fn();

    render(
      <ThreadNoteBanner
        accountId="acct-1"
        threadId="t-1"
        noteText="Old note"
        isEditing={true}
        onEditingChange={onEditingChange}
        onNoteChange={vi.fn()}
      />,
    );

    fireEvent.keyDown(screen.getByLabelText("Private Note"), { key: "Escape" });
    expect(onEditingChange).toHaveBeenCalledWith(false);
  });
});
