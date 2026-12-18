import { describe, it, expect, beforeEach, vi } from "vitest";
import { useLabelStore, isSystemLabel } from "./labelStore";
import { useAccountStore } from "./accountStore";

vi.mock("@/services/db/labels", () => ({
  getLabelsForAccount: vi.fn(),
  deleteLabel: vi.fn(),
  updateLabelSortOrder: vi.fn(),
  upsertLabel: vi.fn(),
  renameImapLabel: vi.fn(),
}));

vi.mock("@/services/gmail/tokenManager", () => ({
  getGmailClient: vi.fn(),
}));

const mockImapCreateFolder = vi.fn();
const mockImapRenameFolder = vi.fn();
const mockImapDeleteFolder = vi.fn();
const mockGetAccount = vi.fn();

vi.mock("@/services/imap/tauriCommands", () => ({
  imapCreateFolder: (...args: unknown[]) => mockImapCreateFolder(...args),
  imapRenameFolder: (...args: unknown[]) => mockImapRenameFolder(...args),
  imapDeleteFolder: (...args: unknown[]) => mockImapDeleteFolder(...args),
}));

vi.mock("@/services/db/accounts", () => ({
  getAccount: (...args: unknown[]) => mockGetAccount(...args),
}));

vi.mock("@/services/oauth/oauthTokenManager", () => ({
  ensureFreshToken: vi.fn().mockResolvedValue("oauth-token"),
}));

vi.mock("@/services/imap/imapConfigBuilder", () => ({
  buildImapConfig: vi.fn(() => ({
    host: "imap.example.com",
    port: 993,
    security: "tls",
    username: "me@example.com",
    password: "pw",
    auth_method: "password",
  })),
}));

import { getLabelsForAccount, deleteLabel as dbDeleteLabel, updateLabelSortOrder, upsertLabel, renameImapLabel } from "@/services/db/labels";
import { getGmailClient } from "@/services/gmail/tokenManager";

const mockGetLabels = vi.mocked(getLabelsForAccount);
const mockDbDeleteLabel = vi.mocked(dbDeleteLabel);
const mockUpdateSortOrder = vi.mocked(updateLabelSortOrder);
const mockUpsertLabel = vi.mocked(upsertLabel);
const mockGetGmailClient = vi.mocked(getGmailClient);
import { createMockGmailClient } from "@/test/mocks";

describe("labelStore", () => {
  beforeEach(() => {
    useLabelStore.setState({ labels: [], isLoading: false });
    useAccountStore.setState({
      accounts: [{ id: "acc1", email: "user@gmail.com", displayName: "User", avatarUrl: null, isActive: true, provider: "gmail" }],
      activeAccountId: "acc1",
    });
    vi.clearAllMocks();
  });

  it("should have correct default state", () => {
    const state = useLabelStore.getState();
    expect(state.labels).toEqual([]);
    expect(state.isLoading).toBe(false);
  });

  it("should clear labels", () => {
    useLabelStore.setState({
      labels: [
        { id: "Label_1", accountId: "acc1", name: "Work", type: "user", colorBg: null, colorFg: null, sortOrder: 0 },
      ],
      isLoading: true,
    });
    useLabelStore.getState().clearLabels();
    const state = useLabelStore.getState();
    expect(state.labels).toEqual([]);
    expect(state.isLoading).toBe(false);
  });

  it("should load labels and filter out system labels", async () => {
    mockGetLabels.mockResolvedValue([
      { id: "INBOX", account_id: "acc1", name: "INBOX", type: "system", color_bg: null, color_fg: null, visible: 1, sort_order: 0 },
      { id: "SENT", account_id: "acc1", name: "SENT", type: "system", color_bg: null, color_fg: null, visible: 1, sort_order: 1 },
      { id: "CATEGORY_SOCIAL", account_id: "acc1", name: "Social", type: "system", color_bg: null, color_fg: null, visible: 1, sort_order: 2 },
      { id: "Label_1", account_id: "acc1", name: "Work", type: "user", color_bg: "#4285f4", color_fg: "#ffffff", visible: 1, sort_order: 3 },
      { id: "Label_2", account_id: "acc1", name: "Personal", type: "user", color_bg: null, color_fg: null, visible: 1, sort_order: 4 },
    ]);

    await useLabelStore.getState().loadLabels("acc1");

    const state = useLabelStore.getState();
    expect(state.labels).toHaveLength(2);
    expect(state.labels[0]).toEqual({
      id: "Label_1",
      accountId: "acc1",
      name: "Work",
      type: "user",
      colorBg: "#4285f4",
      colorFg: "#ffffff",
      sortOrder: 3,
    });
    expect(state.labels[1]).toEqual({
      id: "Label_2",
      accountId: "acc1",
      name: "Personal",
      type: "user",
      colorBg: null,
      colorFg: null,
      sortOrder: 4,
    });
    expect(state.isLoading).toBe(false);
  });

  it("should handle load error gracefully", async () => {
    mockGetLabels.mockRejectedValue(new Error("DB error"));
    await useLabelStore.getState().loadLabels("acc1");
    const state = useLabelStore.getState();
    expect(state.labels).toEqual([]);
    expect(state.isLoading).toBe(false);
  });

  it("should create a label via Gmail API and update DB", async () => {
    const mockClient = createMockGmailClient();
    mockClient.createLabel.mockResolvedValue({
      id: "Label_new",
      name: "New Label",
      type: "user",
      color: { backgroundColor: "#fb4c2f", textColor: "#ffffff" },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mockGetGmailClient.mockResolvedValue(mockClient as any);
    mockUpsertLabel.mockResolvedValue(undefined);
    mockGetLabels.mockResolvedValue([]);

    await useLabelStore.getState().createLabel("acc1", "New Label", { textColor: "#ffffff", backgroundColor: "#fb4c2f" });

    expect(mockClient.createLabel).toHaveBeenCalledWith("New Label", { textColor: "#ffffff", backgroundColor: "#fb4c2f" });
    expect(mockUpsertLabel).toHaveBeenCalledWith({
      id: "Label_new",
      accountId: "acc1",
      name: "New Label",
      type: "user",
      colorBg: "#fb4c2f",
      colorFg: "#ffffff",
    });
    expect(mockGetLabels).toHaveBeenCalledWith("acc1");
  });

  it("should update a label via Gmail API and update DB", async () => {
    const mockClient = createMockGmailClient();
    mockClient.updateLabel.mockResolvedValue({
      id: "Label_1",
      name: "Renamed",
      type: "user",
      color: { backgroundColor: "#16a765", textColor: "#ffffff" },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mockGetGmailClient.mockResolvedValue(mockClient as any);
    mockUpsertLabel.mockResolvedValue(undefined);
    mockGetLabels.mockResolvedValue([]);

    await useLabelStore.getState().updateLabel("acc1", "Label_1", {
      name: "Renamed",
      color: { textColor: "#ffffff", backgroundColor: "#16a765" },
    });

    expect(mockClient.updateLabel).toHaveBeenCalledWith("Label_1", {
      name: "Renamed",
      color: { textColor: "#ffffff", backgroundColor: "#16a765" },
    });
    expect(mockUpsertLabel).toHaveBeenCalled();
  });

  it("should delete a label via Gmail API and DB", async () => {
    const mockClient = createMockGmailClient();
    mockClient.deleteLabel.mockResolvedValue(undefined);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mockGetGmailClient.mockResolvedValue(mockClient as any);
    mockDbDeleteLabel.mockResolvedValue(undefined);
    mockGetLabels.mockResolvedValue([]);

    await useLabelStore.getState().deleteLabel("acc1", "Label_1");

    expect(mockClient.deleteLabel).toHaveBeenCalledWith("Label_1");
    expect(mockDbDeleteLabel).toHaveBeenCalledWith("acc1", "Label_1");
    expect(mockGetLabels).toHaveBeenCalledWith("acc1");
  });

  it("should reorder labels by updating sort order in DB", async () => {
    mockUpdateSortOrder.mockResolvedValue(undefined);
    mockGetLabels.mockResolvedValue([]);

    await useLabelStore.getState().reorderLabels("acc1", ["Label_2", "Label_1", "Label_3"]);

    expect(mockUpdateSortOrder).toHaveBeenCalledWith("acc1", [
      { id: "Label_2", sortOrder: 0 },
      { id: "Label_1", sortOrder: 1 },
      { id: "Label_3", sortOrder: 2 },
    ]);
    expect(mockGetLabels).toHaveBeenCalledWith("acc1");
  });
});

describe("isSystemLabel", () => {
  it("should identify system labels", () => {
    expect(isSystemLabel("INBOX")).toBe(true);
    expect(isSystemLabel("SENT")).toBe(true);
    expect(isSystemLabel("DRAFT")).toBe(true);
    expect(isSystemLabel("TRASH")).toBe(true);
    expect(isSystemLabel("SPAM")).toBe(true);
    expect(isSystemLabel("STARRED")).toBe(true);
    expect(isSystemLabel("UNREAD")).toBe(true);
    expect(isSystemLabel("IMPORTANT")).toBe(true);
    expect(isSystemLabel("SNOOZED")).toBe(true);
    expect(isSystemLabel("CHAT")).toBe(true);
  });

  it("should identify category labels as system labels", () => {
    expect(isSystemLabel("CATEGORY_SOCIAL")).toBe(true);
    expect(isSystemLabel("CATEGORY_UPDATES")).toBe(true);
    expect(isSystemLabel("CATEGORY_PROMOTIONS")).toBe(true);
  });

  it("should not flag user labels as system labels", () => {
    expect(isSystemLabel("Label_1")).toBe(false);
    expect(isSystemLabel("Label_2")).toBe(false);
    expect(isSystemLabel("Work")).toBe(false);
  });

  it("should treat any label with type='system' or extended system IDs as system labels", () => {
    expect(isSystemLabel("YELLOW_STAR", "system")).toBe(true);
    expect(isSystemLabel("SCHEDULED")).toBe(true);
    expect(isSystemLabel("CHATS")).toBe(true);
    expect(isSystemLabel("archive")).toBe(true);
    expect(isSystemLabel("all-mail")).toBe(true);
  });
});

describe("labelStore system and IMAP guards", () => {
  beforeEach(() => {
    useLabelStore.setState({ labels: [], isLoading: false });
    useAccountStore.setState({
      accounts: [{ id: "acc1", email: "user@gmail.com", displayName: "User", avatarUrl: null, isActive: true, provider: "gmail" }],
      activeAccountId: "acc1",
    });
    vi.clearAllMocks();
  });

  it("loadLabels filters out labels whose type is system", async () => {
    mockGetLabels.mockResolvedValue([
      { id: "YELLOW_STAR", account_id: "acc1", name: "YELLOW_STAR", type: "system", color_bg: null, color_fg: null, visible: 1, sort_order: 0, imap_folder_path: null, imap_special_use: null },
      { id: "archive", account_id: "acc1", name: "Archive", type: "system", color_bg: null, color_fg: null, visible: 1, sort_order: 1, imap_folder_path: "Archive", imap_special_use: "\\Archive" },
      { id: "Label_1", account_id: "acc1", name: "Work", type: "user", color_bg: null, color_fg: null, visible: 1, sort_order: 2, imap_folder_path: null, imap_special_use: null },
    ]);

    await useLabelStore.getState().loadLabels("acc1");

    const state = useLabelStore.getState();
    expect(state.labels).toHaveLength(1);
    expect(state.labels[0]?.id).toBe("Label_1");
  });

  it("rejects deleting or updating system labels without calling Gmail API", async () => {
    useLabelStore.setState({
      labels: [{ id: "CUSTOM_SYS", accountId: "acc1", name: "Sys", type: "system", colorBg: null, colorFg: null, sortOrder: 0 }],
    });
    await expect(useLabelStore.getState().deleteLabel("acc1", "CUSTOM_SYS")).rejects.toThrow("System labels cannot be deleted.");
    await expect(useLabelStore.getState().updateLabel("acc1", "INBOX", { name: "Renamed" })).rejects.toThrow("System labels cannot be edited.");
    expect(mockGetGmailClient).not.toHaveBeenCalled();
  });

  it("creates, renames, and deletes IMAP folder labels via IMAP commands without calling Gmail API", async () => {
    useAccountStore.setState({
      accounts: [{ id: "imap1", email: "me@example.com", displayName: "Me", avatarUrl: null, isActive: true, provider: "imap" }],
      activeAccountId: "imap1",
    });
    mockGetAccount.mockResolvedValue({
      id: "imap1",
      email: "me@example.com",
      provider: "imap",
      auth_method: "password",
    });
    mockGetLabels.mockResolvedValue([]);

    mockImapCreateFolder.mockResolvedValue({ path: "Projects", raw_path: "Projects", name: "Projects" });
    await useLabelStore.getState().createLabel("imap1", "Projects", { textColor: "#ffffff", backgroundColor: "#fb4c2f" });
    expect(mockImapCreateFolder).toHaveBeenCalledWith(expect.any(Object), "Projects");
    expect(mockUpsertLabel).toHaveBeenCalledWith({
      id: "folder-Projects",
      accountId: "imap1",
      name: "Projects",
      type: "user",
      colorBg: "#fb4c2f",
      colorFg: "#ffffff",
      imapFolderPath: "Projects",
    });

    useLabelStore.setState({
      labels: [
        {
          id: "folder-Projects",
          accountId: "imap1",
          name: "Projects",
          type: "user",
          colorBg: null,
          colorFg: null,
          sortOrder: 0,
          imapFolderPath: "Projects",
        },
      ],
    });
    mockImapRenameFolder.mockResolvedValue({ path: "Clients", raw_path: "Clients", name: "Clients" });
    await useLabelStore.getState().updateLabel("imap1", "folder-Projects", { name: "Clients", color: null });
    expect(mockImapRenameFolder).toHaveBeenCalledWith(expect.any(Object), "Projects", "Clients");
    expect(renameImapLabel).toHaveBeenCalledWith({
      accountId: "imap1",
      oldLabelId: "folder-Projects",
      newLabelId: "folder-Clients",
      newName: "Clients",
      oldRawPath: "Projects",
      newRawPath: "Clients",
      colorBg: null,
      colorFg: null,
    });

    useLabelStore.setState({
      labels: [
        {
          id: "folder-Clients",
          accountId: "imap1",
          name: "Clients",
          type: "user",
          colorBg: null,
          colorFg: null,
          sortOrder: 0,
          imapFolderPath: "Clients",
        },
      ],
    });
    await useLabelStore.getState().deleteLabel("imap1", "folder-Clients");
    expect(mockImapDeleteFolder).toHaveBeenCalledWith(expect.any(Object), "Clients");
    expect(mockDbDeleteLabel).toHaveBeenCalledWith("imap1", "folder-Clients", "Clients");
    expect(mockGetGmailClient).not.toHaveBeenCalled();
  });

  it("cleans up local DB automatically when server returns not-found on deleteLabel", async () => {
    const client = createMockGmailClient();
    client.deleteLabel = vi.fn().mockRejectedValue(new Error("Gmail API error: 404 Not Found"));
    mockGetGmailClient.mockResolvedValue(client as unknown as Awaited<ReturnType<typeof getGmailClient>>);
    mockGetLabels.mockResolvedValue([]);
    useLabelStore.setState({
      labels: [{ id: "Label_Orphan", accountId: "acc1", name: "Orphan", type: "user", colorBg: null, colorFg: null, sortOrder: 0 }],
    });

    await useLabelStore.getState().deleteLabel("acc1", "Label_Orphan");
    expect(mockDbDeleteLabel).toHaveBeenCalledWith("acc1", "Label_Orphan");
  });

  it("supports localOnly deletion without calling remote server", async () => {
    useAccountStore.setState({
      accounts: [{ id: "imap1", email: "me@example.com", displayName: "Me", avatarUrl: null, isActive: true, provider: "imap" }],
      activeAccountId: "imap1",
    });
    mockGetLabels.mockResolvedValue([]);
    useLabelStore.setState({
      labels: [
        {
          id: "folder-Stuck",
          accountId: "imap1",
          name: "Stuck",
          type: "user",
          colorBg: null,
          colorFg: null,
          sortOrder: 0,
          imapFolderPath: "Stuck",
        },
      ],
    });

    await useLabelStore.getState().deleteLabel("imap1", "folder-Stuck", { localOnly: true });
    expect(mockImapDeleteFolder).not.toHaveBeenCalled();
    expect(mockGetGmailClient).not.toHaveBeenCalled();
    expect(mockDbDeleteLabel).toHaveBeenCalledWith("imap1", "folder-Stuck", "Stuck");
  });
});
