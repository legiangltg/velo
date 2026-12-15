import { describe, it, expect, vi, beforeEach } from "vitest";

const settingsStore = new Map<string, string>();
const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

vi.mock("../db/settings", () => ({
  getSetting: vi.fn(async (key: string) => settingsStore.get(key) ?? null),
  setSetting: vi.fn(async (key: string, val: string) => {
    settingsStore.set(key, val);
  }),
}));

import {
  isValidPinFormat,
  hashPin,
  verifyPinHash,
  setupAppLockPin,
  verifyAppLockPin,
  getAppLockConfig,
  disableAndClearAppLock,
  setAppLockWindowsHello,
  setAppLockTimeoutMinutes,
  shouldLockAfterHidden,
  checkWindowsHelloAvailable,
  verifyWindowsHello,
} from "./appLock";

describe("appLock", () => {
  beforeEach(() => {
    settingsStore.clear();
    mockInvoke.mockReset();
  });

  it("validates 4-12 digit numeric PINs", () => {
    expect(isValidPinFormat("1234")).toBe(true);
    expect(isValidPinFormat("123456")).toBe(true);
    expect(isValidPinFormat("123456789012")).toBe(true);
    expect(isValidPinFormat("123")).toBe(false);
    expect(isValidPinFormat("12a4")).toBe(false);
    expect(isValidPinFormat("")).toBe(false);
  });

  it("hashes and verifies PINs with salted PBKDF2", async () => {
    const first = await hashPin("2580");
    const second = await hashPin("2580");
    expect(first.salt).not.toBe(second.salt);
    expect(first.hash).not.toBe(second.hash);

    expect(await verifyPinHash("2580", `${first.salt}:${first.hash}`)).toBe(true);
    expect(await verifyPinHash("9999", `${first.salt}:${first.hash}`)).toBe(false);
    expect(await verifyPinHash("2580", "malformed")).toBe(false);
  });

  it("sets up, verifies, updates options, and clears App Lock config", async () => {
    await expect(setupAppLockPin("12")).rejects.toThrow();

    await setupAppLockPin("4321");
    await setAppLockWindowsHello(true);
    await setAppLockTimeoutMinutes(15);

    const cfg = await getAppLockConfig();
    expect(cfg).toEqual({
      enabled: true,
      hasPin: true,
      windowsHelloEnabled: true,
      timeoutMinutes: 15,
    });

    expect(await verifyAppLockPin("4321")).toBe(true);
    expect(await verifyAppLockPin("0000")).toBe(false);

    await disableAndClearAppLock();
    const cleared = await getAppLockConfig();
    expect(cleared.enabled).toBe(false);
    expect(cleared.hasPin).toBe(false);
    expect(cleared.windowsHelloEnabled).toBe(false);
  });

  it("evaluates auto-lock minimize timeout correctly", () => {
    const baseCfg = {
      enabled: true,
      hasPin: true,
      windowsHelloEnabled: false,
      timeoutMinutes: 5,
    };

    expect(shouldLockAfterHidden(1_000, 1_000 + 4 * 60_000, baseCfg)).toBe(false);
    expect(shouldLockAfterHidden(1_000, 1_000 + 5 * 60_000, baseCfg)).toBe(true);
    expect(shouldLockAfterHidden(null, 999_999, baseCfg)).toBe(false);

    expect(shouldLockAfterHidden(1_000, 1_001, { ...baseCfg, timeoutMinutes: 0 })).toBe(true);
    expect(shouldLockAfterHidden(1_000, 999_999_999, { ...baseCfg, timeoutMinutes: -1 })).toBe(false);
    expect(shouldLockAfterHidden(1_000, 999_999_999, { ...baseCfg, enabled: false })).toBe(false);
  });

  it("delegates Windows Hello checks to Tauri invoke safely", async () => {
    mockInvoke.mockResolvedValueOnce(true);
    expect(await checkWindowsHelloAvailable()).toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith("check_windows_hello_available");

    mockInvoke.mockResolvedValueOnce(true);
    expect(await verifyWindowsHello("Unlock Velo Mail")).toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith("verify_windows_hello", { reason: "Unlock Velo Mail" });

    mockInvoke.mockRejectedValueOnce(new Error("no runtime"));
    expect(await checkWindowsHelloAvailable()).toBe(false);
  });
});
