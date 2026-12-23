import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { GroupedDeleteConfirmHost } from "./GroupedDeleteConfirmHost";
import {
  confirmGroupedThreadDelete,
  confirmPermanentThreadDelete,
  hasGroupedThreads,
  notifyLabelDeleteFailed,
  useConfirmDialogStore,
} from "@/stores/confirmDialogStore";
import { useLabelStore } from "@/stores/labelStore";

describe("GroupedDeleteConfirmHost & confirmGroupedThreadDelete", () => {
  beforeEach(() => {
    useConfirmDialogStore.setState({
      groupedDeleteRequest: null,
      labelDeleteErrorRequest: null,
    });
  });

  it("detects grouped threads when any thread has messageCount > 1", () => {
    expect(hasGroupedThreads([{ messageCount: 1 }])).toBe(false);
    expect(hasGroupedThreads([{ messageCount: 1 }, { messageCount: 4 }])).toBe(true);
  });

  it("resolves immediately without opening a dialog for single-message threads", async () => {
    render(<GroupedDeleteConfirmHost />);
    const confirmed = await confirmGroupedThreadDelete([{ messageCount: 1 }], false);
    expect(confirmed).toBe(true);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("prompts on Trash deletion of grouped thread and resolves false on Cancel, true on Confirm", async () => {
    render(<GroupedDeleteConfirmHost />);

    let resultPromise!: Promise<boolean>;
    act(() => {
      resultPromise = confirmGroupedThreadDelete([{ messageCount: 6 }], false);
    });

    expect(screen.getByText("Delete grouped emails?")).toBeInTheDocument();
    expect(screen.getByText("6 messages in this thread")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await resultPromise).toBe(false);
    expect(screen.queryByText("Delete grouped emails?")).not.toBeInTheDocument();

    act(() => {
      resultPromise = confirmGroupedThreadDelete([{ messageCount: 6 }], false);
    });
    fireEvent.click(screen.getByRole("button", { name: "Move all to Trash" }));
    expect(await resultPromise).toBe(true);
  });

  it("prompts with permanent deletion warning across multi-selected grouped threads", async () => {
    render(<GroupedDeleteConfirmHost />);

    let resultPromise!: Promise<boolean>;
    act(() => {
      resultPromise = confirmGroupedThreadDelete(
        [{ messageCount: 3 }, { messageCount: 1 }, { messageCount: 4 }],
        true,
      );
    });

    expect(screen.getByText("Permanently delete grouped emails?")).toBeInTheDocument();
    expect(screen.getByText("7 messages in this thread")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete Permanently" }));
    expect(await resultPromise).toBe(true);
  });

  it("shows server error notification when label deletion fails and supports Remove locally only", async () => {
    const mockDeleteLabel = vi.fn().mockResolvedValue(undefined);
    useLabelStore.setState({ deleteLabel: mockDeleteLabel });

    render(<GroupedDeleteConfirmHost />);

    act(() => {
      notifyLabelDeleteFailed({
        accountId: "acc-1",
        labelId: "folder-Work",
        labelName: "Work",
        errorMessage: "Folder not empty",
      });
    });

    expect(screen.getByText('Could not delete "Work" on server')).toBeInTheDocument();
    expect(screen.getByText(/Folder not empty/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Remove locally only" }));

    await waitFor(() => {
      expect(mockDeleteLabel).toHaveBeenCalledWith("acc-1", "folder-Work", { localOnly: true });
    });
  });

  it("prompts confirmation when permanently deleting ungrouped threads", async () => {
    render(<GroupedDeleteConfirmHost />);

    let singlePromise!: Promise<boolean>;
    act(() => {
      singlePromise = confirmPermanentThreadDelete([{ messageCount: 1 }], 1);
    });
    expect(screen.getByText("Delete permanently?")).toBeInTheDocument();
    expect(
      screen.getByText("This email will be permanently deleted and cannot be recovered. Are you sure?"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await singlePromise).toBe(false);

    let multiPromise!: Promise<boolean>;
    act(() => {
      multiPromise = confirmPermanentThreadDelete([{ messageCount: 1 }, { messageCount: 1 }], 2);
    });
    expect(
      screen.getByText("These 2 selected emails will be permanently deleted and cannot be recovered. Are you sure?"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete Permanently" }));
    expect(await multiPromise).toBe(true);
  });

  it("reassures that non-draft sibling messages are preserved when deleting grouped drafts", async () => {
    render(<GroupedDeleteConfirmHost />);

    let draftPromise!: Promise<boolean>;
    act(() => {
      draftPromise = confirmPermanentThreadDelete([{ messageCount: 5 }], 1, { draftsOnly: true });
    });

    expect(screen.getByText("Delete draft(s) in grouped conversation?")).toBeInTheDocument();
    expect(
      screen.getByText(
        "This conversation groups 5 messages together. Only the draft message(s) will be permanently deleted; other received/sent emails in the group will be preserved.",
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete draft" }));
    expect(await draftPromise).toBe(true);
  });
});
