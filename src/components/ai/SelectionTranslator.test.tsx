import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const mockIsAiAvailable = vi.fn(() => Promise.resolve(true));
const mockTranslateSelectedText = vi.fn();

vi.mock("@/services/ai/providerManager", () => ({
  isAiAvailable: () => mockIsAiAvailable(),
}));

vi.mock("@/services/ai/aiService", () => ({
  translateSelectedText: (text: string, target: "en" | "vi") =>
    mockTranslateSelectedText(text, target),
}));

import {
  SelectionTranslator,
  detectDefaultTranslateTarget,
  dispatchTextSelection,
} from "./SelectionTranslator";
import { setI18nLanguage } from "@/i18n";

describe("SelectionTranslator", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsAiAvailable.mockResolvedValue(true);
    setI18nLanguage("vi");
  });

  it("auto-detects Vietnamese vs English translation direction", () => {
    expect(detectDefaultTranslateTarget("Please confirm the meeting time")).toBe("vi");
    expect(detectDefaultTranslateTarget("Vui lòng xác nhận lịch họp")).toBe("en");
  });

  it("shows floating translator on selection event and translates to Vietnamese or English", async () => {
    mockTranslateSelectedText
      .mockResolvedValueOnce("Vui lòng xác nhận lịch họp")
      .mockResolvedValueOnce("Please confirm the meeting");

    render(<SelectionTranslator />);

    dispatchTextSelection({
      text: "Please confirm the meeting",
      x: 200,
      y: 150,
    });

    const viBtn = await screen.findByTitle("Dịch sang Tiếng Việt");
    expect(viBtn).toBeInTheDocument();
    fireEvent.click(viBtn);

    await waitFor(() => {
      expect(mockTranslateSelectedText).toHaveBeenCalledWith(
        "Please confirm the meeting",
        "vi",
      );
      expect(screen.getByText("Vui lòng xác nhận lịch họp")).toBeInTheDocument();
    });

    // Switch target to English inside the open panel
    fireEvent.click(screen.getByTitle("Dịch sang Tiếng Anh"));
    await waitFor(() => {
      expect(mockTranslateSelectedText).toHaveBeenCalledWith(
        "Please confirm the meeting",
        "en",
      );
      expect(screen.getByText("Please confirm the meeting")).toBeInTheDocument();
    });
  });

  it("does not open when AI provider is unavailable", async () => {
    mockIsAiAvailable.mockResolvedValueOnce(false);
    render(<SelectionTranslator />);

    dispatchTextSelection({
      text: "Hello world",
      x: 100,
      y: 100,
    });

    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTitle("Dịch sang Tiếng Việt")).toBeNull();
  });
});
