import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const mockGetSetting = vi.fn();

vi.mock("./services/db/migrations", () => ({
  runMigrations: vi.fn(() => Promise.resolve()),
}));

vi.mock("./services/db/settings", () => ({
  getSetting: (key: string) => mockGetSetting(key),
  setSetting: vi.fn(() => Promise.resolve()),
}));

vi.mock("./services/db/accounts", () => ({
  getAllAccounts: vi.fn(() =>
    Promise.resolve([
      {
        id: "acc-1",
        email: "user@example.com",
        display_name: "User",
        avatar_url: null,
        is_active: 1,
        provider: "gmail_api",
      },
    ]),
  ),
}));

vi.mock("./services/gmail/tokenManager", () => ({
  initializeClients: vi.fn(() => Promise.resolve()),
}));

vi.mock("./services/db/threads", () => ({
  getThreadById: vi.fn(() =>
    Promise.resolve({
      id: "t-1",
      account_id: "acc-1",
      subject: "Hello",
      snippet: "Snippet",
      last_message_at: 1000,
      message_count: 1,
      is_read: 1,
      is_starred: 0,
      is_pinned: 0,
      is_muted: 0,
      has_attachments: 0,
      from_name: "Alice",
      from_address: "alice@example.com",
    }),
  ),
  getThreadLabelIds: vi.fn(() => Promise.resolve(["INBOX"])),
}));

let renderedLangInsideThreadView = "";
vi.mock("./components/email/ThreadView", () => ({
  ThreadView: () => {
    renderedLangInsideThreadView = getI18nLanguage();
    return <div data-testid="thread-view" />;
  },
}));

vi.mock("./components/composer/Composer", () => ({
  Composer: () => null,
}));

vi.mock("./components/composer/UndoSendToast", () => ({
  UndoSendToast: () => null,
}));

vi.mock("./components/ai/SelectionTranslator", () => ({
  SelectionTranslator: () => <div data-testid="selection-translator" />,
}));

import ThreadWindow from "./ThreadWindow";
import { getI18nLanguage, setI18nLanguage } from "./i18n";
import { useUIStore } from "./stores/uiStore";

describe("ThreadWindow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    renderedLangInsideThreadView = "";
    setI18nLanguage("en");
    useUIStore.setState({ language: "en" });
    window.history.replaceState({}, "", "/?thread=t-1&account=acc-1");
    mockGetSetting.mockImplementation(async (key: string) => {
      if (key === "language") return "vi";
      return null;
    });
  });

  it("restores saved language before rendering ThreadView and mounts SelectionTranslator", async () => {
    render(<ThreadWindow />);

    await waitFor(() => {
      expect(screen.getByTestId("thread-view")).toBeInTheDocument();
    });

    expect(renderedLangInsideThreadView).toBe("vi");
    expect(getI18nLanguage()).toBe("vi");
    expect(useUIStore.getState().language).toBe("vi");
    expect(screen.getByTestId("selection-translator")).toBeInTheDocument();
  });
});
