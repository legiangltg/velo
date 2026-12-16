import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const mockIsAiAvailable = vi.fn(() => Promise.resolve(true));
const mockGetSetting = vi.fn();
const mockSummarizeThread = vi.fn(() => Promise.resolve("Tóm tắt nội dung email"));

vi.mock("@/services/ai/providerManager", () => ({
  isAiAvailable: () => mockIsAiAvailable(),
}));

vi.mock("@/services/db/settings", () => ({
  getSetting: (key: string) => mockGetSetting(key),
}));

vi.mock("@/services/ai/aiService", () => ({
  summarizeThread: (...args: unknown[]) => mockSummarizeThread(...args),
  getSummaryCacheType: (lang = "en") => `summary_${lang}`,
}));

vi.mock("@/services/db/aiCache", () => ({
  deleteAiCache: vi.fn(),
}));

import { ThreadSummary } from "./ThreadSummary";
import { setI18nLanguage } from "@/i18n";

const twoMessages = [
  { id: "m1", account_id: "acc-1", thread_id: "t1", date: 1000 } as never,
  { id: "m2", account_id: "acc-1", thread_id: "t1", date: 2000 } as never,
];

describe("ThreadSummary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setI18nLanguage("vi");
    mockIsAiAvailable.mockResolvedValue(true);
  });

  it("does not summarize or render when ai_auto_summarize is false", async () => {
    mockGetSetting.mockImplementation(async (key: string) =>
      key === "ai_auto_summarize" ? "false" : "true",
    );

    const { container } = render(
      <ThreadSummary threadId="t1" accountId="acc-1" messages={twoMessages} />,
    );

    await new Promise((r) => setTimeout(r, 30));
    expect(mockSummarizeThread).not.toHaveBeenCalled();
    expect(container.firstChild).toBeNull();
  });

  it("summarizes in active language when enabled", async () => {
    mockGetSetting.mockResolvedValue("true");

    render(<ThreadSummary threadId="t1" accountId="acc-1" messages={twoMessages} />);

    await waitFor(() => {
      expect(mockSummarizeThread).toHaveBeenCalledWith("t1", "acc-1", twoMessages);
      expect(screen.getByText("Tóm tắt nội dung email")).toBeInTheDocument();
    });
    expect(screen.getByText("Tóm tắt AI")).toBeInTheDocument();
    setI18nLanguage("en");
  });
});
