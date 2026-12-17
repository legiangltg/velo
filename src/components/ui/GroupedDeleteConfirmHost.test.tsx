import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { GroupedDeleteConfirmHost } from "./GroupedDeleteConfirmHost";
import {
  confirmGroupedThreadDelete,
  hasGroupedThreads,
  useConfirmDialogStore,
} from "@/stores/confirmDialogStore";

describe("GroupedDeleteConfirmHost & confirmGroupedThreadDelete", () => {
  beforeEach(() => {
    useConfirmDialogStore.setState({ groupedDeleteRequest: null });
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
});
