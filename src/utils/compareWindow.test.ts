import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  parseCompareParams,
  normalizeCompareThreadIds,
  getCompareWindowSize,
  buildCompareWindowLabel,
  openCompareWindow,
} from "./compareWindow";

const mockGetByLabel = vi.fn();
const mockOnce = vi.fn();
const mockSetFocus = vi.fn();
const mockWebviewWindowCtor = vi.fn();

vi.mock("@tauri-apps/api/webviewWindow", () => ({
  WebviewWindow: Object.assign(
    function MockWebviewWindow(label: string, options: Record<string, unknown>) {
      mockWebviewWindowCtor(label, options);
      return { once: mockOnce };
    },
    {
      getByLabel: (...args: unknown[]) => mockGetByLabel(...args),
    },
  ),
}));

describe("compareWindow helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("normalizes, deduplicates, and caps thread IDs at 4", () => {
    expect(normalizeCompareThreadIds(["t1", " t2 ", "t1", "t3", "t4", "t5"])).toEqual([
      "t1",
      "t2",
      "t3",
      "t4",
    ]);
  });

  it("parses valid compare search parameters and rejects <2 threads", () => {
    expect(parseCompareParams("?compare=t1,t2,t3&account=acc-1")).toEqual({
      accountId: "acc-1",
      threadIds: ["t1", "t2", "t3"],
    });
    expect(parseCompareParams("?compare=t1&account=acc-1")).toBeNull();
    expect(parseCompareParams("?compare=t1,t2")).toBeNull();
  });

  it("picks proportional window sizes for 2, 3, and 4 columns", () => {
    expect(getCompareWindowSize(2)).toEqual({ width: 1200, height: 820 });
    expect(getCompareWindowSize(3)).toEqual({ width: 1440, height: 840 });
    expect(getCompareWindowSize(4)).toEqual({ width: 1600, height: 860 });
  });

  it("creates a WebviewWindow or focuses existing window", async () => {
    mockGetByLabel.mockResolvedValueOnce(null);
    const created = await openCompareWindow("acc-1", ["t1", "t2", "t3"], "Compare 3");
    expect(created).toBe(true);
    expect(mockWebviewWindowCtor).toHaveBeenCalledWith(
      buildCompareWindowLabel("acc-1", ["t1", "t2", "t3"]),
      expect.objectContaining({
        url: "index.html?compare=t1%2Ct2%2Ct3&account=acc-1",
        width: 1440,
        height: 840,
      }),
    );

    mockGetByLabel.mockResolvedValueOnce({ setFocus: mockSetFocus });
    const focused = await openCompareWindow("acc-1", ["t1", "t2"]);
    expect(focused).toBe(true);
    expect(mockSetFocus).toHaveBeenCalledTimes(1);
  });

  it("returns false when fewer than 2 threads are provided", async () => {
    expect(await openCompareWindow("acc-1", ["only-one"])).toBe(false);
    expect(mockWebviewWindowCtor).not.toHaveBeenCalled();
  });
});
