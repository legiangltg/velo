import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const mockInvoke = vi.fn();
const mockGetSetting = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

vi.mock("@tauri-apps/plugin-notification", () => ({
  sendNotification: vi.fn(),
  registerActionTypes: vi.fn(),
  onAction: vi.fn(),
}));

vi.mock("@tauri-apps/api/webviewWindow", () => ({
  WebviewWindow: {
    getByLabel: vi.fn(() => Promise.resolve(null)),
  },
}));

vi.mock("../db/settings", () => ({
  getSetting: (key: string) => mockGetSetting(key),
}));

import {
  initNotifications,
  queueNewEmailNotification,
  setNotificationsEnabled,
  sendTestNotification,
  shouldNotifyForMessage,
  notifyFollowUpDue,
} from "./notificationManager";
import { setI18nLanguage } from "@/i18n";

describe("notificationManager", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockInvoke.mockResolvedValue(undefined);
    mockGetSetting.mockResolvedValue("true");
    setNotificationsEnabled(true);
    setI18nLanguage("en");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("initializes via native Tauri notification plugin permission check", async () => {
    mockInvoke.mockResolvedValueOnce(true);
    await initNotifications();
    expect(mockInvoke).toHaveBeenCalledWith("plugin:notification|is_permission_granted");
  });

  it("dispatches single and batched email notifications via show_desktop_notification", async () => {
    queueNewEmailNotification("Alice", "Quarterly Budget", "t1", "acc1", "alice@example.com");
    await vi.advanceTimersByTimeAsync(2050);

    expect(mockInvoke).toHaveBeenCalledWith("show_desktop_notification", {
      title: "Alice",
      body: "Quarterly Budget",
      silent: false,
    });

    mockInvoke.mockClear();
    setI18nLanguage("vi");
    queueNewEmailNotification("Bob", "One", "t2", "acc1");
    queueNewEmailNotification("Carol", "Two", "t3", "acc1");
    await vi.advanceTimersByTimeAsync(2050);

    expect(mockInvoke).toHaveBeenCalledWith("show_desktop_notification", {
      title: "Velo",
      body: "2 email mới",
      silent: false,
    });
    setI18nLanguage("en");
  });

  it("respects live setNotificationsEnabled toggle and DB notifications_enabled setting", async () => {
    setNotificationsEnabled(false);
    queueNewEmailNotification("Alice", "Should not fire", "t1", "acc1");
    await vi.advanceTimersByTimeAsync(2050);
    expect(mockInvoke).not.toHaveBeenCalled();

    setNotificationsEnabled(true);
    mockGetSetting.mockResolvedValueOnce("false");
    notifyFollowUpDue("Follow up subject", "t2", "acc1");
    await vi.advanceTimersByTimeAsync(10);
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("sends localized test notification via Tauri IPC", async () => {
    setI18nLanguage("vi");
    await sendTestNotification();
    expect(mockInvoke).toHaveBeenCalledWith("show_desktop_notification", {
      title: "Thông báo Velo",
      body: "Thông báo desktop đang hoạt động bình thường.",
      silent: false,
    });
    setI18nLanguage("en");
  });

  it("filters smart notifications by allowed category and VIP senders", () => {
    const allowed = new Set(["Primary"]);
    const vips = new Set(["boss@company.com"]);
    expect(shouldNotifyForMessage(true, allowed, vips, "Promotions", "promo@shop.com")).toBe(false);
    expect(shouldNotifyForMessage(true, allowed, vips, "Promotions", "  BOSS@Company.com ")).toBe(true);
    expect(shouldNotifyForMessage(false, allowed, vips, "Promotions", "promo@shop.com")).toBe(true);
  });
});
