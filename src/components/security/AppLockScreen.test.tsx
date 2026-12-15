import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const mockVerifyPin = vi.fn();
const mockCheckHello = vi.fn();
const mockVerifyHello = vi.fn();

vi.mock("@/services/security/appLock", () => ({
  verifyAppLockPin: (...args: unknown[]) => mockVerifyPin(...args),
  checkWindowsHelloAvailable: (...args: unknown[]) => mockCheckHello(...args),
  verifyWindowsHello: (...args: unknown[]) => mockVerifyHello(...args),
}));

vi.mock("@/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    language: "en",
  }),
}));

import { AppLockScreen } from "./AppLockScreen";

describe("AppLockScreen", () => {
  beforeEach(() => {
    mockVerifyPin.mockReset();
    mockCheckHello.mockReset().mockResolvedValue(false);
    mockVerifyHello.mockReset().mockResolvedValue(false);
  });

  it("unlocks when a valid PIN is submitted", async () => {
    mockVerifyPin.mockResolvedValueOnce(true);
    const onUnlock = vi.fn();

    render(<AppLockScreen windowsHelloEnabled={false} onUnlock={onUnlock} />);

    const input = screen.getByPlaceholderText("appLock.pinPlaceholder");
    fireEvent.change(input, { target: { value: "2580" } });
    fireEvent.click(screen.getByRole("button", { name: "appLock.unlock" }));

    await waitFor(() => {
      expect(mockVerifyPin).toHaveBeenCalledWith("2580");
      expect(onUnlock).toHaveBeenCalledTimes(1);
    });
  });

  it("shows error when an incorrect PIN is entered", async () => {
    mockVerifyPin.mockResolvedValueOnce(false);
    const onUnlock = vi.fn();

    render(<AppLockScreen windowsHelloEnabled={false} onUnlock={onUnlock} />);

    const input = screen.getByPlaceholderText("appLock.pinPlaceholder");
    fireEvent.change(input, { target: { value: "9999" } });
    fireEvent.click(screen.getByRole("button", { name: "appLock.unlock" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("appLock.wrongPin");
      expect(onUnlock).not.toHaveBeenCalled();
    });
  });

  it("supports unlocking with Windows Hello when available", async () => {
    mockCheckHello.mockResolvedValue(true);
    // First auto-prompt returns false, manual click succeeds
    mockVerifyHello.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const onUnlock = vi.fn();

    render(<AppLockScreen windowsHelloEnabled={true} onUnlock={onUnlock} />);

    const helloBtn = await screen.findByRole("button", { name: /appLock\.unlockWithHello/ });
    fireEvent.click(helloBtn);

    await waitFor(() => {
      expect(onUnlock).toHaveBeenCalledTimes(1);
    });
  });
});
