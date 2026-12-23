import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSelect = vi.fn();
const mockExecute = vi.fn();
const mockSelectFirstBy = vi.fn();

vi.mock("./connection", () => ({
  getDb: vi.fn(async () => ({
    select: mockSelect,
    execute: mockExecute,
  })),
  selectFirstBy: (...args: unknown[]) => mockSelectFirstBy(...args),
}));

import {
  getThreadNote,
  upsertThreadNote,
  deleteThreadNote,
  getThreadNotesForThreads,
  getAllNotesForAccount,
  getMessageNotesForThread,
  upsertMessageNote,
  deleteMessageNote,
} from "./threadNotes";

describe("threadNotes DB service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExecute.mockResolvedValue({ rowsAffected: 1 });
    mockSelect.mockResolvedValue([]);
    mockSelectFirstBy.mockResolvedValue(null);
  });

  it("queries single note by account and thread", async () => {
    mockSelectFirstBy.mockResolvedValue({
      account_id: "acct-1",
      thread_id: "t-1",
      note: "Follow up next week",
      created_at: 100,
      updated_at: 100,
    });

    const result = await getThreadNote("acct-1", "t-1");
    expect(result?.note).toBe("Follow up next week");
    expect(mockSelectFirstBy).toHaveBeenCalledWith(
      expect.stringContaining("FROM thread_notes"),
      ["acct-1", "t-1"],
    );
  });

  it("trims and upserts non-empty notes, and deletes when note is blank", async () => {
    await upsertThreadNote("acct-1", "t-1", "  Remember contract deadline  ");
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO thread_notes"),
      ["acct-1", "t-1", "Remember contract deadline", expect.any(Number)],
    );

    mockExecute.mockClear();
    await upsertThreadNote("acct-1", "t-1", "   ");
    expect(mockExecute).toHaveBeenCalledWith(
      "DELETE FROM thread_notes WHERE account_id = $1 AND thread_id = $2",
      ["acct-1", "t-1"],
    );
  });

  it("deletes a note and batches thread note lookups", async () => {
    await deleteThreadNote("acct-1", "t-2");
    expect(mockExecute).toHaveBeenCalledWith(
      "DELETE FROM thread_notes WHERE account_id = $1 AND thread_id = $2",
      ["acct-1", "t-2"],
    );

    expect(await getThreadNotesForThreads("acct-1", [])).toEqual(new Map());

    mockSelect.mockResolvedValue([
      { thread_id: "t-1", note: "Note A" },
      { thread_id: "t-3", note: "Note C" },
    ]);
    const map = await getThreadNotesForThreads("acct-1", ["t-1", "t-2", "t-3"]);
    expect(map.get("t-1")).toBe("Note A");
    expect(map.get("t-3")).toBe("Note C");
    expect(map.has("t-2")).toBe(false);
  });

  it("queries all notes with email context and filters safely with LIKE search", async () => {
    mockSelect.mockResolvedValue([
      {
        account_id: "acct-1",
        thread_id: "t-1",
        note: "100% approved_draft",
        created_at: 100,
        updated_at: 200,
        subject: "Budget",
        snippet: "See attached",
        last_message_at: 190,
        from_name: "Alice",
        from_address: "alice@example.com",
      },
    ]);

    const all = await getAllNotesForAccount("acct-1");
    expect(all).toHaveLength(1);
    expect(mockSelect).toHaveBeenCalledWith(
      expect.stringContaining("FROM thread_notes n"),
      ["acct-1"],
    );

    mockSelect.mockClear();
    await getAllNotesForAccount("acct-1", "100%_approved");
    expect(mockSelect).toHaveBeenCalledWith(
      expect.stringContaining("ESCAPE '\\'"),
      ["acct-1", "%100\\%\\_approved%"],
    );
  });

  it("reads, upserts, and deletes per-message notes in message_notes", async () => {
    mockSelect.mockResolvedValue([
      { message_id: "m-1", note: "Note for earlier email" },
    ]);
    const map = await getMessageNotesForThread("acct-1", "t-1");
    expect(map.get("m-1")).toBe("Note for earlier email");

    await upsertMessageNote("acct-1", "m-1", "t-1", "  Earlier email memo  ");
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO message_notes"),
      ["acct-1", "m-1", "t-1", "Earlier email memo", expect.any(Number)],
    );

    mockExecute.mockClear();
    await upsertMessageNote("acct-1", "m-1", "t-1", "   ");
    expect(mockExecute).toHaveBeenCalledWith(
      "DELETE FROM message_notes WHERE account_id = $1 AND message_id = $2",
      ["acct-1", "m-1"],
    );

    mockExecute.mockClear();
    await deleteMessageNote("acct-1", "m-2");
    expect(mockExecute).toHaveBeenCalledWith(
      "DELETE FROM message_notes WHERE account_id = $1 AND message_id = $2",
      ["acct-1", "m-2"],
    );
  });
});
