import { describe, it, expect, beforeEach, vi } from "vitest";
import { useActionToastStore } from "./actionToastStore";

describe("actionToastStore", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useActionToastStore.getState().dismiss();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("batches consecutive undoable actions of the same kind and runs all undo callbacks", async () => {
    const undo1 = vi.fn().mockResolvedValue(undefined);
    const undo2 = vi.fn().mockResolvedValue(undefined);

    useActionToastStore.getState().pushUndoable("archive", undo1);
    expect(useActionToastStore.getState().current?.count).toBe(1);

    useActionToastStore.getState().pushUndoable("archive", undo2);
    expect(useActionToastStore.getState().current?.count).toBe(2);

    await useActionToastStore.getState().triggerUndo();
    expect(undo1).toHaveBeenCalledTimes(1);
    expect(undo2).toHaveBeenCalledTimes(1);
    expect(useActionToastStore.getState().current).toBeNull();
  });

  it("replaces toast when a different action kind occurs", () => {
    useActionToastStore.getState().pushUndoable("archive", vi.fn().mockResolvedValue(undefined));
    useActionToastStore.getState().pushUndoable("trash", vi.fn().mockResolvedValue(undefined));

    const current = useActionToastStore.getState().current;
    expect(current?.kind).toBe("trash");
    expect(current?.count).toBe(1);
  });

  it("auto-dismisses notice after timeout", () => {
    useActionToastStore.getState().showNotice("Please add recipient", 3000);
    expect(useActionToastStore.getState().current?.message).toBe("Please add recipient");

    vi.advanceTimersByTime(3100);
    expect(useActionToastStore.getState().current).toBeNull();
  });
});
