import { describe, it, expect } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { ShortcutSequenceHint } from "./ShortcutSequenceHint";

describe("ShortcutSequenceHint", () => {
  it("shows pending g sequence hint and hides when cleared", () => {
    render(<ShortcutSequenceHint />);
    expect(screen.queryByRole("status")).toBeNull();

    act(() => {
      window.dispatchEvent(
        new CustomEvent("velo-shortcut-pending", { detail: { prefix: "g" } }),
      );
    });
    expect(screen.getByRole("status")).toHaveTextContent("g →");

    act(() => {
      window.dispatchEvent(
        new CustomEvent("velo-shortcut-pending", { detail: { prefix: null } }),
      );
    });
    expect(screen.queryByRole("status")).toBeNull();
  });
});
