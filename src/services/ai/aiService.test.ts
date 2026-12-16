import { describe, it, expect, beforeEach, vi } from "vitest";

const mockComplete = vi.fn();

vi.mock("./providerManager", () => ({
  getActiveProvider: vi.fn(() => ({
    complete: mockComplete,
    testConnection: vi.fn(() => Promise.resolve(true)),
  })),
}));

vi.mock("@/services/db/aiCache", () => ({
  getAiCache: vi.fn(() => Promise.resolve(null)),
  setAiCache: vi.fn(),
}));

import { getAiCache, setAiCache } from "@/services/db/aiCache";
import { setI18nLanguage } from "@/i18n";
import {
  classifyThreadsBySmartLabels,
  summarizeThread,
  translateSelectedText,
} from "./aiService";

describe("classifyThreadsBySmartLabels", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const threads = [
    { id: "t1", subject: "Software Engineer Position", snippet: "We're hiring...", fromAddress: "recruiter@company.com" },
    { id: "t2", subject: "Your order shipped", snippet: "Package tracking...", fromAddress: "orders@shop.com" },
    { id: "t3", subject: "Team standup notes", snippet: "Meeting recap...", fromAddress: "pm@work.com" },
  ];

  const labelRules = [
    { labelId: "label-jobs", description: "Job applications and career opportunities" },
    { labelId: "label-orders", description: "Shopping orders and delivery updates" },
  ];

  it("parses valid AI response into assignments map", async () => {
    mockComplete.mockResolvedValueOnce("t1:label-jobs\nt2:label-orders");

    const result = await classifyThreadsBySmartLabels(threads, labelRules);

    expect(result.get("t1")).toEqual(["label-jobs"]);
    expect(result.get("t2")).toEqual(["label-orders"]);
    expect(result.has("t3")).toBe(false);
  });

  it("supports multi-label assignments", async () => {
    mockComplete.mockResolvedValueOnce("t1:label-jobs,label-orders");

    const result = await classifyThreadsBySmartLabels(threads, labelRules);

    expect(result.get("t1")).toEqual(["label-jobs", "label-orders"]);
  });

  it("ignores invalid thread IDs", async () => {
    mockComplete.mockResolvedValueOnce("invalid-id:label-jobs\nt1:label-jobs");

    const result = await classifyThreadsBySmartLabels(threads, labelRules);

    expect(result.size).toBe(1);
    expect(result.has("invalid-id")).toBe(false);
    expect(result.get("t1")).toEqual(["label-jobs"]);
  });

  it("ignores invalid label IDs", async () => {
    mockComplete.mockResolvedValueOnce("t1:label-jobs,fake-label");

    const result = await classifyThreadsBySmartLabels(threads, labelRules);

    expect(result.get("t1")).toEqual(["label-jobs"]);
  });

  it("skips threads where all labels are invalid", async () => {
    mockComplete.mockResolvedValueOnce("t1:fake-label");

    const result = await classifyThreadsBySmartLabels(threads, labelRules);

    expect(result.size).toBe(0);
  });

  it("handles empty AI response", async () => {
    mockComplete.mockResolvedValueOnce("");

    const result = await classifyThreadsBySmartLabels(threads, labelRules);

    expect(result.size).toBe(0);
  });

  it("handles blank lines and whitespace in response", async () => {
    mockComplete.mockResolvedValueOnce("\n  t1:label-jobs  \n\n  t2:label-orders\n");

    const result = await classifyThreadsBySmartLabels(threads, labelRules);

    expect(result.size).toBe(2);
    expect(result.get("t1")).toEqual(["label-jobs"]);
    expect(result.get("t2")).toEqual(["label-orders"]);
  });

  it("passes label definitions and thread data to AI", async () => {
    mockComplete.mockResolvedValueOnce("");

    await classifyThreadsBySmartLabels(threads, labelRules);

    expect(mockComplete).toHaveBeenCalledTimes(1);
    const callArgs = mockComplete.mock.calls[0]![0] as { userContent: string };
    expect(callArgs.userContent).toContain("label-jobs");
    expect(callArgs.userContent).toContain("Job applications");
    expect(callArgs.userContent).toContain("t1");
    expect(callArgs.userContent).toContain("recruiter@company.com");
  });
});

describe("language-aware AI & translation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setI18nLanguage("en");
  });

  const sampleMessages = [
    {
      id: "m1",
      account_id: "acc-1",
      thread_id: "t1",
      from_address: "alice@example.com",
      from_name: "Alice",
      to_addresses: null,
      cc_addresses: null,
      bcc_addresses: null,
      reply_to: null,
      subject: "Quarterly Review",
      snippet: "Please review Q4 numbers.",
      date: Date.UTC(2026, 9, 10),
      is_read: 1,
      is_starred: 0,
      body_html: null,
      body_text: "Please review Q4 numbers before Friday.",
      body_cached: 1,
      raw_size: null,
      internal_date: null,
      list_unsubscribe: null,
      list_unsubscribe_post: null,
      auth_results: null,
      message_id_header: null,
      references_header: null,
      in_reply_to_header: null,
      imap_uid: null,
      imap_folder: null,
    },
  ];

  it("instructs AI to respond in Vietnamese and keys summary cache by language", async () => {
    setI18nLanguage("vi");
    mockComplete.mockResolvedValueOnce("Alice yêu cầu xem lại số liệu quý 4 trước thứ Sáu.");

    const result = await summarizeThread("t1", "acc-1", sampleMessages);

    expect(result).toContain("Alice yêu cầu");
    expect(getAiCache).toHaveBeenCalledWith("acc-1", "t1", "summary_vi");
    expect(setAiCache).toHaveBeenCalledWith("acc-1", "t1", "summary_vi", result);
    const callArgs = mockComplete.mock.calls[0]![0] as { systemPrompt: string };
    expect(callArgs.systemPrompt).toContain("Vietnamese (Tiếng Việt)");
    setI18nLanguage("en");
  });

  it("translates selected text to Vietnamese and English", async () => {
    mockComplete.mockResolvedValueOnce("Xin chào mọi người");
    const viText = await translateSelectedText("Hello everyone", "vi");
    expect(viText).toBe("Xin chào mọi người");
    const viCall = mockComplete.mock.calls[0]![0] as { systemPrompt: string; userContent: string };
    expect(viCall.systemPrompt).toContain("Vietnamese (Tiếng Việt)");
    expect(viCall.userContent).toContain("<selected_text>Hello everyone</selected_text>");

    mockComplete.mockResolvedValueOnce("Good morning");
    const enText = await translateSelectedText("Chào buổi sáng", "en");
    expect(enText).toBe("Good morning");
    const enCall = mockComplete.mock.calls[1]![0] as { systemPrompt: string };
    expect(enCall.systemPrompt).toContain("English");
  });
});
