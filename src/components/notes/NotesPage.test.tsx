import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { ThreadNoteWithContext } from "@/services/db/threadNotes";

const mockGetAllNotesForAccount = vi.fn();
const mockUpsertThreadNote = vi.fn();
const mockDeleteThreadNote = vi.fn();
const mockUpsertMessageNote = vi.fn();
const mockDeleteMessageNote = vi.fn();
const mockNavigateToLabel = vi.fn();
const mockSetTargetMessage = vi.fn();

vi.mock("@/services/db/threadNotes", () => ({
  getAllNotesForAccount: (...args: unknown[]) => mockGetAllNotesForAccount(...args),
  upsertThreadNote: (...args: unknown[]) => mockUpsertThreadNote(...args),
  deleteThreadNote: (...args: unknown[]) => mockDeleteThreadNote(...args),
  upsertMessageNote: (...args: unknown[]) => mockUpsertMessageNote(...args),
  deleteMessageNote: (...args: unknown[]) => mockDeleteMessageNote(...args),
}));

vi.mock("@/stores/threadStore", () => ({
  useThreadStore: {
    getState: () => ({
      setTargetMessage: mockSetTargetMessage,
    }),
  },
}));

vi.mock("@/router/navigate", () => ({
  navigateToLabel: (...args: unknown[]) => mockNavigateToLabel(...args),
}));

vi.mock("@/stores/accountStore", () => ({
  useAccountStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      activeAccountId: "acct-1",
      accounts: [{ id: "acct-1", email: "me@example.com", isActive: true }],
    }),
}));

import { NotesPage } from "./NotesPage";
import { useUIStore } from "@/stores/uiStore";

const sampleNotes: ThreadNoteWithContext[] = [
  {
    account_id: "acct-1",
    thread_id: "t-1",
    note: "Confirm contract pricing before Friday",
    created_at: 1000,
    updated_at: 2000,
    subject: "Vendor Agreement",
    from_name: "Alice",
    from_address: "alice@example.com",
    snippet: "Please review...",
    last_message_at: 2000,
  },
  {
    account_id: "acct-1",
    thread_id: "t-2",
    note: "Waiting on CFO signature",
    created_at: 500,
    updated_at: 1500,
    subject: "Q4 Budget",
    from_name: "Bob",
    from_address: "bob@example.com",
    snippet: "Attached...",
    last_message_at: 1500,
  },
];

describe("NotesPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    useUIStore.getState().setLanguage("en");
    mockGetAllNotesForAccount.mockResolvedValue(sampleNotes);
    mockUpsertThreadNote.mockResolvedValue(undefined);
    mockDeleteThreadNote.mockResolvedValue(undefined);
    mockUpsertMessageNote.mockResolvedValue(undefined);
    mockDeleteMessageNote.mockResolvedValue(undefined);
  });

  it("renders empty state when account has no notes", async () => {
    mockGetAllNotesForAccount.mockResolvedValue([]);
    render(<NotesPage />);

    expect(await screen.findByText("No email notes yet")).toBeInTheDocument();
  });

  it("searches inside note contents and supports clearing search", async () => {
    render(<NotesPage />);

    expect(await screen.findByText("Vendor Agreement")).toBeInTheDocument();
    expect(screen.getByText("Q4 Budget")).toBeInTheDocument();

    const searchInput = screen.getByPlaceholderText("Search inside notes, subjects, senders...");
    fireEvent.change(searchInput, { target: { value: "CFO signature" } });

    expect(screen.queryByText("Vendor Agreement")).not.toBeInTheDocument();
    expect(screen.getByText("Q4 Budget")).toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: "nonexistent-keyword" } });
    expect(screen.getByText("No matching notes")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByText("Vendor Agreement")).toBeInTheDocument();
    expect(screen.getByText("Q4 Budget")).toBeInTheDocument();
  });

  it("allows inline editing, deleting, and jumping to the original email", async () => {
    render(<NotesPage />);

    expect(await screen.findByText("Vendor Agreement")).toBeInTheDocument();

    // Jump to email
    fireEvent.click(screen.getAllByTitle("Open email")[0]!);
    expect(mockNavigateToLabel).toHaveBeenCalledWith("all", { threadId: "t-1" });

    // Edit first note
    const editButtons = screen.getAllByRole("button", { name: "Edit note" });
    fireEvent.click(editButtons[0]!);

    const textarea = screen.getByLabelText("Private Note");
    fireEvent.change(textarea, { target: { value: "Updated pricing note" } });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));

    await waitFor(() => {
      expect(mockUpsertThreadNote).toHaveBeenCalledWith("acct-1", "t-1", "Updated pricing note");
    });

    // Delete second note
    const deleteButtons = screen.getAllByRole("button", { name: "Delete note" });
    fireEvent.click(deleteButtons[deleteButtons.length - 1]!);

    await waitFor(() => {
      expect(mockDeleteThreadNote).toHaveBeenCalledWith("acct-1", "t-2");
    });
  });

  it("supports Google Keep masonry view (max 4 columns) and toggling to List view", async () => {
    mockGetAllNotesForAccount.mockResolvedValue([
      ...sampleNotes,
      {
        ...sampleNotes[0]!,
        thread_id: "t-3",
        note: "Third note",
        subject: "Subject 3",
      },
      {
        ...sampleNotes[0]!,
        thread_id: "t-4",
        note: "Fourth note",
        subject: "Subject 4",
      },
      {
        ...sampleNotes[0]!,
        thread_id: "t-5",
        note: "Fifth note",
        subject: "Subject 5",
      },
    ]);

    render(<NotesPage />);

    const container = await screen.findByTestId("notes-container");
    expect(container).toHaveAttribute("data-view-mode", "keep");
    expect(container.className).toContain("xl:columns-4");
    expect(container.className).not.toContain("columns-5");

    fireEvent.click(screen.getByRole("button", { name: "List view" }));
    expect(screen.getByTestId("notes-container")).toHaveAttribute("data-view-mode", "list");
    expect(localStorage.getItem("velo_notes_view_mode")).toBe("list");

    fireEvent.click(screen.getByRole("button", { name: "Keep grid view (up to 4 columns)" }));
    expect(screen.getByTestId("notes-container")).toHaveAttribute("data-view-mode", "keep");
    expect(localStorage.getItem("velo_notes_view_mode")).toBe("keep");
  });

  it("edits, deletes, and jumps directly to specific earlier email for per-message notes", async () => {
    mockGetAllNotesForAccount.mockResolvedValue([
      {
        account_id: "acct-1",
        thread_id: "t-grouped",
        message_id: "m-earlier-1",
        note: "Note on earlier message",
        created_at: 1000,
        updated_at: 2500,
        subject: "Grouped Deal",
        from_name: "Partner",
        from_address: "partner@example.com",
        snippet: "Initial proposal",
        last_message_at: 2500,
      },
    ]);

    render(<NotesPage />);

    expect(await screen.findByText("Grouped Deal")).toBeInTheDocument();

    fireEvent.click(screen.getByTitle("Open email"));
    expect(mockSetTargetMessage).toHaveBeenCalledWith("t-grouped", "m-earlier-1");
    expect(mockNavigateToLabel).toHaveBeenCalledWith("all", { threadId: "t-grouped" });

    fireEvent.click(screen.getByRole("button", { name: "Edit note" }));
    fireEvent.change(screen.getByLabelText("Private Note"), {
      target: { value: "Updated earlier email note" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));

    await waitFor(() => {
      expect(mockUpsertMessageNote).toHaveBeenCalledWith(
        "acct-1",
        "m-earlier-1",
        "t-grouped",
        "Updated earlier email note",
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Delete note" }));
    await waitFor(() => {
      expect(mockDeleteMessageNote).toHaveBeenCalledWith("acct-1", "m-earlier-1");
    });
  });
});
