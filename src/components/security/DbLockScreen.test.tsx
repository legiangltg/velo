import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { DbLockScreen } from "./DbLockScreen";

const mockUnlockDatabase = vi.fn();

vi.mock("@/services/security/dbLock", () => ({
  unlockDatabase: (...args: unknown[]) => mockUnlockDatabase(...args),
}));

describe("DbLockScreen", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("unlocks database when valid password is submitted", async () => {
    mockUnlockDatabase.mockResolvedValue({ exists: true, isEncrypted: true, isUnlocked: true });
    const onUnlocked = vi.fn();

    render(<DbLockScreen onUnlocked={onUnlocked} />);

    const input = screen.getByLabelText("Database password");
    fireEvent.change(input, { target: { value: "my-secret-pw" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock Database" }));

    await waitFor(() => {
      expect(mockUnlockDatabase).toHaveBeenCalledWith("my-secret-pw");
      expect(onUnlocked).toHaveBeenCalled();
    });
  });

  it("shows error alert and clears input when password is wrong", async () => {
    mockUnlockDatabase.mockRejectedValue(new Error("Incorrect database password"));
    const onUnlocked = vi.fn();

    render(<DbLockScreen onUnlocked={onUnlocked} />);

    const input = screen.getByLabelText("Database password") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock Database" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Incorrect database password. Please try again.",
    );
    expect(onUnlocked).not.toHaveBeenCalled();
    expect(input.value).toBe("");
  });
});
