import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import { SmartReplySuggestions } from "./SmartReplySuggestions";
import { useAccountStore } from "@/stores/accountStore";
import type { DbMessage } from "@/services/db/messages";

const mockIsAiAvailable = vi.fn();
const mockGenerateSmartReplies = vi.fn();
const mockGetSetting = vi.fn();
const mockGetAliasesForAccount = vi.fn();

vi.mock("@/services/ai/providerManager", () => ({
  isAiAvailable: (...args: unknown[]) => mockIsAiAvailable(...args),
}));

vi.mock("@/services/ai/aiService", () => ({
  generateSmartReplies: (...args: unknown[]) => mockGenerateSmartReplies(...args),
  getSmartRepliesCacheType: () => "smart_replies_en",
}));

vi.mock("@/services/db/aiCache", () => ({
  deleteAiCache: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/services/db/settings", () => ({
  getSetting: (...args: unknown[]) => mockGetSetting(...args),
}));

vi.mock("@/services/db/sendAsAliases", () => ({
  getAliasesForAccount: (...args: unknown[]) => mockGetAliasesForAccount(...args),
}));

vi.mock("@/stores/composerStore", () => ({
  useComposerStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ openComposer: vi.fn() }),
}));

function makeMsg(overrides: Partial<DbMessage> = {}): DbMessage {
  return {
    id: "m-1",
    account_id: "acc-1",
    thread_id: "t-1",
    from_address: "sender@other.com",
    from_name: "Sender",
    to_addresses: "me@example.com",
    cc_addresses: null,
    bcc_addresses: null,
    reply_to: null,
    subject: "Hello",
    snippet: "Hi",
    date: 1000,
    is_read: 1,
    is_starred: 0,
    body_html: "<p>Hi</p>",
    body_text: "Hi",
    body_cached: 1,
    raw_size: 100,
    internal_date: 1000,
    list_unsubscribe: null,
    list_unsubscribe_post: null,
    auth_results: null,
    message_id_header: null,
    references_header: null,
    in_reply_to_header: null,
    imap_uid: null,
    imap_folder: null,
    ...overrides,
  };
}

describe("SmartReplySuggestions received vs sent settings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAccountStore.setState({
      accounts: [
        {
          id: "acc-1",
          email: "me@example.com",
          displayName: "Me",
          avatarUrl: null,
          provider: "imap",
          isActive: true,
        },
      ],
      activeAccountId: "acc-1",
    });
    mockIsAiAvailable.mockResolvedValue(true);
    mockGetAliasesForAccount.mockResolvedValue([]);
    mockGenerateSmartReplies.mockResolvedValue(["Sounds good!", "Thanks!", "Will do."]);
    mockGetSetting.mockResolvedValue(null);
  });

  it("shows quick replies for received emails by default", async () => {
    render(
      <SmartReplySuggestions
        threadId="t-recv"
        accountId="acc-1"
        messages={[makeMsg({ from_address: "alice@partner.com" })]}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Sounds good!")).toBeInTheDocument();
    });
    expect(mockGenerateSmartReplies).toHaveBeenCalledTimes(1);
  });

  it("hides quick replies for sent emails by default without calling AI", async () => {
    render(
      <SmartReplySuggestions
        threadId="t-sent"
        accountId="acc-1"
        messages={[makeMsg({ from_address: "Me@Example.com", to_addresses: "alice@partner.com" })]}
      />,
    );

    await waitFor(() => {
      expect(mockIsAiAvailable).toHaveBeenCalled();
    });
    expect(screen.queryByText("Quick Replies")).not.toBeInTheDocument();
    expect(mockGenerateSmartReplies).not.toHaveBeenCalled();
  });

  it("hides quick replies for sent alias emails by default, and shows when ai_quick_replies_sent is enabled", async () => {
    mockGetAliasesForAccount.mockResolvedValue([{ email: "alias@example.com" }]);
    let sentSetting: string | null = null;
    mockGetSetting.mockImplementation(async (key: string) =>
      key === "ai_quick_replies_sent" ? sentSetting : null,
    );

    render(
      <SmartReplySuggestions
        threadId="t-alias"
        accountId="acc-1"
        messages={[makeMsg({ from_address: "alias@example.com" })]}
      />,
    );

    await waitFor(() => {
      expect(mockGetAliasesForAccount).toHaveBeenCalledWith("acc-1");
    });
    expect(mockGenerateSmartReplies).not.toHaveBeenCalled();

    sentSetting = "true";
    act(() => {
      window.dispatchEvent(new Event("velo-ai-settings-changed"));
    });

    await waitFor(() => {
      expect(screen.getByText("Sounds good!")).toBeInTheDocument();
    });
    expect(mockGenerateSmartReplies).toHaveBeenCalledTimes(1);
  });

  it("hides quick replies for received emails when ai_quick_replies_received is false", async () => {
    mockGetSetting.mockImplementation(async (key: string) =>
      key === "ai_quick_replies_received" ? "false" : null,
    );

    render(
      <SmartReplySuggestions
        threadId="t-recv-off"
        accountId="acc-1"
        messages={[makeMsg({ from_address: "alice@partner.com" })]}
      />,
    );

    await waitFor(() => {
      expect(mockGetSetting).toHaveBeenCalledWith("ai_quick_replies_received");
    });
    expect(screen.queryByText("Quick Replies")).not.toBeInTheDocument();
    expect(mockGenerateSmartReplies).not.toHaveBeenCalled();
  });
});
