import { invoke } from "@tauri-apps/api/core";
import { getSetting, setSetting } from "../db/settings";

export const SETTING_APP_LOCK_ENABLED = "app_lock_enabled";
export const SETTING_APP_LOCK_PIN_HASH = "app_lock_pin_hash";
export const SETTING_APP_LOCK_WINDOWS_HELLO = "app_lock_windows_hello";
export const SETTING_APP_LOCK_TIMEOUT_MINUTES = "app_lock_timeout_minutes";

export const DEFAULT_APP_LOCK_TIMEOUT_MINUTES = 5;
const PBKDF2_ITERATIONS = 100_000;

export interface AppLockConfig {
  enabled: boolean;
  hasPin: boolean;
  windowsHelloEnabled: boolean;
  /**
   * Minutes after minimizing/hiding to tray before locking:
   * -1 = startup/manual only, 0 = immediately, >0 = delay in minutes.
   */
  timeoutMinutes: number;
}

export function isValidPinFormat(pin: string): boolean {
  return /^\d{4,12}$/.test(pin);
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.trim();
  const buffer = new ArrayBuffer(clean.length / 2);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Derive a salted PBKDF2-SHA256 hash for a PIN.
 */
export async function hashPin(
  pin: string,
  saltHex?: string,
): Promise<{ hash: string; salt: string }> {
  const saltBytes: Uint8Array<ArrayBuffer> = saltHex
    ? hexToBytes(saltHex)
    : crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
  const salt = bytesToHex(saltBytes);

  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto SubtleCrypto is unavailable");
  }

  const encoder = new TextEncoder();
  const keyMaterial = await subtle.importKey(
    "raw",
    encoder.encode(pin),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derivedBits = await subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: saltBytes,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    256,
  );

  return {
    salt,
    hash: bytesToHex(new Uint8Array(derivedBits)),
  };
}

export async function verifyPinHash(pin: string, storedCombined: string): Promise<boolean> {
  const parts = storedCombined.split(":");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return false;
  }
  const [salt, expectedHash] = parts;
  const { hash } = await hashPin(pin, salt);
  return constantTimeEqual(hash, expectedHash);
}

export async function getAppLockConfig(): Promise<AppLockConfig> {
  const [enabledRaw, pinHashRaw, helloRaw, timeoutRaw] = await Promise.all([
    getSetting(SETTING_APP_LOCK_ENABLED),
    getSetting(SETTING_APP_LOCK_PIN_HASH),
    getSetting(SETTING_APP_LOCK_WINDOWS_HELLO),
    getSetting(SETTING_APP_LOCK_TIMEOUT_MINUTES),
  ]);

  const parsedTimeout = timeoutRaw !== null ? Number(timeoutRaw) : DEFAULT_APP_LOCK_TIMEOUT_MINUTES;
  const timeoutMinutes = Number.isFinite(parsedTimeout)
    ? parsedTimeout
    : DEFAULT_APP_LOCK_TIMEOUT_MINUTES;

  const hasPin = Boolean(pinHashRaw && pinHashRaw.includes(":"));
  const enabled = enabledRaw === "true" && hasPin;

  return {
    enabled,
    hasPin,
    windowsHelloEnabled: helloRaw === "true",
    timeoutMinutes,
  };
}

export async function setupAppLockPin(pin: string): Promise<void> {
  if (!isValidPinFormat(pin)) {
    throw new Error("PIN must be 4 to 12 digits");
  }
  const { salt, hash } = await hashPin(pin);
  await setSetting(SETTING_APP_LOCK_PIN_HASH, `${salt}:${hash}`);
  await setSetting(SETTING_APP_LOCK_ENABLED, "true");
}

export async function verifyAppLockPin(pin: string): Promise<boolean> {
  const stored = await getSetting(SETTING_APP_LOCK_PIN_HASH);
  if (!stored) return false;
  return verifyPinHash(pin, stored);
}

export async function setAppLockEnabled(enabled: boolean): Promise<void> {
  await setSetting(SETTING_APP_LOCK_ENABLED, enabled ? "true" : "false");
}

export async function setAppLockWindowsHello(enabled: boolean): Promise<void> {
  await setSetting(SETTING_APP_LOCK_WINDOWS_HELLO, enabled ? "true" : "false");
}

export async function setAppLockTimeoutMinutes(minutes: number): Promise<void> {
  await setSetting(SETTING_APP_LOCK_TIMEOUT_MINUTES, String(minutes));
}

export async function disableAndClearAppLock(): Promise<void> {
  await Promise.all([
    setSetting(SETTING_APP_LOCK_ENABLED, "false"),
    setSetting(SETTING_APP_LOCK_PIN_HASH, ""),
    setSetting(SETTING_APP_LOCK_WINDOWS_HELLO, "false"),
  ]);
}

export async function checkWindowsHelloAvailable(): Promise<boolean> {
  try {
    return await invoke<boolean>("check_windows_hello_available");
  } catch {
    return false;
  }
}

export async function verifyWindowsHello(reason = "Unlock Velo Mail"): Promise<boolean> {
  try {
    return await invoke<boolean>("verify_windows_hello", { reason });
  } catch {
    return false;
  }
}

/**
 * Determine if the app should lock when returning from minimized/hidden state.
 */
export function shouldLockAfterHidden(
  hiddenAtMs: number | null,
  nowMs: number,
  config: AppLockConfig,
): boolean {
  if (!config.enabled || !config.hasPin) return false;
  if (config.timeoutMinutes < 0) return false;
  if (hiddenAtMs === null) return false;
  if (config.timeoutMinutes === 0) return true;
  return nowMs - hiddenAtMs >= config.timeoutMinutes * 60_000;
}
