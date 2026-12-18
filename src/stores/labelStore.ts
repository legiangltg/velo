import { create } from "zustand";
import {
  getLabelsForAccount,
  deleteLabel as dbDeleteLabel,
  updateLabelSortOrder,
  upsertLabel,
  renameImapLabel,
} from "@/services/db/labels";
import { getGmailClient } from "@/services/gmail/tokenManager";
import { useAccountStore } from "./accountStore";

async function getImapConfigForAccount(accountId: string) {
  const [{ getAccount }, { ensureFreshToken }, { buildImapConfig }] = await Promise.all([
    import("@/services/db/accounts"),
    import("@/services/oauth/oauthTokenManager"),
    import("@/services/imap/imapConfigBuilder"),
  ]);
  const account = await getAccount(accountId);
  if (!account) throw new Error(`Account ${accountId} not found`);
  const accessToken =
    account.auth_method === "oauth2" ? await ensureFreshToken(account) : undefined;
  return buildImapConfig(account, accessToken);
}

export interface Label {
  id: string;
  accountId: string;
  name: string;
  type: string;
  colorBg: string | null;
  colorFg: string | null;
  sortOrder: number;
  imapFolderPath?: string | null;
}

// System labels that are built-in / managed by the mail provider and cannot be edited or deleted
const SYSTEM_LABEL_IDS = new Set([
  "INBOX",
  "SENT",
  "DRAFT",
  "TRASH",
  "SPAM",
  "STARRED",
  "UNREAD",
  "IMPORTANT",
  "SNOOZED",
  "SCHEDULED",
  "CHAT",
  "CHATS",
  "archive",
  "all-mail",
]);

const CATEGORY_PREFIX = "CATEGORY_";

export function isSystemLabel(id: string, type?: string): boolean {
  return type === "system" || SYSTEM_LABEL_IDS.has(id) || id.startsWith(CATEGORY_PREFIX);
}

export function isNotFoundServerError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("404") ||
    msg.includes("not found") ||
    msg.includes("nonexistent") ||
    msg.includes("does not exist") ||
    msg.includes("no such mailbox") ||
    msg.includes("mailbox doesn't exist")
  );
}

export function isImapFolderLabel(
  accountId: string,
  labelId?: string,
  imapFolderPath?: string | null,
): boolean {
  if (labelId?.startsWith("folder-") || Boolean(imapFolderPath)) return true;
  const account = useAccountStore.getState().accounts.find((a) => a.id === accountId);
  return account?.provider === "imap";
}

interface LabelState {
  labels: Label[];
  isLoading: boolean;
  loadLabels: (accountId: string) => Promise<void>;
  clearLabels: () => void;
  createLabel: (accountId: string, name: string, color?: { textColor: string; backgroundColor: string }) => Promise<void>;
  updateLabel: (accountId: string, labelId: string, updates: { name?: string; color?: { textColor: string; backgroundColor: string } | null }) => Promise<void>;
  deleteLabel: (accountId: string, labelId: string, options?: { localOnly?: boolean }) => Promise<void>;
  reorderLabels: (accountId: string, labelIds: string[]) => Promise<void>;
}

export const useLabelStore = create<LabelState>((set, get) => ({
  labels: [],
  isLoading: false,

  loadLabels: async (accountId: string) => {
    set({ isLoading: true });
    try {
      const dbLabels = await getLabelsForAccount(accountId);
      const labels: Label[] = dbLabels
        .filter((l) => !isSystemLabel(l.id, l.type))
        .map((l) => ({
          id: l.id,
          accountId: l.account_id,
          name: l.name,
          type: l.type,
          colorBg: l.color_bg,
          colorFg: l.color_fg,
          sortOrder: l.sort_order,
          ...(l.imap_folder_path ? { imapFolderPath: l.imap_folder_path } : {}),
        }));
      set({ labels, isLoading: false });
    } catch (err) {
      console.error("Failed to load labels:", err);
      set({ isLoading: false });
    }
  },

  clearLabels: () => set({ labels: [], isLoading: false }),

  createLabel: async (accountId: string, name: string, color?: { textColor: string; backgroundColor: string }) => {
    const trimmedName = name.trim();
    if (isImapFolderLabel(accountId)) {
      const [{ imapCreateFolder }, config] = await Promise.all([
        import("@/services/imap/tauriCommands"),
        getImapConfigForAccount(accountId),
      ]);
      const created = await imapCreateFolder(config, trimmedName);
      await upsertLabel({
        id: `folder-${created.path}`,
        accountId,
        name: created.name,
        type: "user",
        colorBg: color?.backgroundColor ?? null,
        colorFg: color?.textColor ?? null,
        imapFolderPath: created.raw_path,
      });
      await get().loadLabels(accountId);
      return;
    }
    const client = await getGmailClient(accountId);
    const gmailLabel = await client.createLabel(trimmedName, color);
    await upsertLabel({
      id: gmailLabel.id,
      accountId,
      name: gmailLabel.name,
      type: gmailLabel.type,
      colorBg: gmailLabel.color?.backgroundColor ?? null,
      colorFg: gmailLabel.color?.textColor ?? null,
    });
    await get().loadLabels(accountId);
  },

  updateLabel: async (accountId: string, labelId: string, updates: { name?: string; color?: { textColor: string; backgroundColor: string } | null }) => {
    const existing = get().labels.find((l) => l.id === labelId);
    if (isSystemLabel(labelId, existing?.type)) {
      throw new Error("System labels cannot be edited.");
    }
    if (isImapFolderLabel(accountId, labelId, existing?.imapFolderPath)) {
      const dbRow = existing
        ? null
        : (await getLabelsForAccount(accountId)).find((l) => l.id === labelId);
      const currentName = existing?.name ?? dbRow?.name ?? labelId.replace(/^folder-/, "");
      const oldRawPath =
        existing?.imapFolderPath ?? dbRow?.imap_folder_path ?? labelId.replace(/^folder-/, "");
      const nextName = updates.name?.trim() || currentName;
      const nextColorBg =
        updates.color === undefined
          ? (existing?.colorBg ?? dbRow?.color_bg ?? null)
          : (updates.color?.backgroundColor ?? null);
      const nextColorFg =
        updates.color === undefined
          ? (existing?.colorFg ?? dbRow?.color_fg ?? null)
          : (updates.color?.textColor ?? null);

      if (nextName !== currentName) {
        const [{ imapRenameFolder }, config] = await Promise.all([
          import("@/services/imap/tauriCommands"),
          getImapConfigForAccount(accountId),
        ]);
        const renamed = await imapRenameFolder(config, oldRawPath, nextName);
        await renameImapLabel({
          accountId,
          oldLabelId: labelId,
          newLabelId: `folder-${renamed.path}`,
          newName: renamed.name,
          oldRawPath,
          newRawPath: renamed.raw_path,
          colorBg: nextColorBg,
          colorFg: nextColorFg,
        });
      } else {
        await upsertLabel({
          id: labelId,
          accountId,
          name: currentName,
          type: existing?.type ?? dbRow?.type ?? "user",
          colorBg: nextColorBg,
          colorFg: nextColorFg,
          imapFolderPath: oldRawPath,
        });
      }
      await get().loadLabels(accountId);
      return;
    }
    const client = await getGmailClient(accountId);
    const gmailUpdates =
      updates.color === null && existing && !existing.colorBg
        ? { ...(updates.name !== undefined ? { name: updates.name } : {}) }
        : updates;
    const gmailLabel = await client.updateLabel(labelId, gmailUpdates);
    await upsertLabel({
      id: gmailLabel.id,
      accountId,
      name: gmailLabel.name,
      type: gmailLabel.type,
      colorBg: gmailLabel.color?.backgroundColor ?? null,
      colorFg: gmailLabel.color?.textColor ?? null,
    });
    await get().loadLabels(accountId);
  },

  deleteLabel: async (accountId: string, labelId: string, options?: { localOnly?: boolean }) => {
    const existing = get().labels.find((l) => l.id === labelId);
    if (isSystemLabel(labelId, existing?.type)) {
      throw new Error("System labels cannot be deleted.");
    }
    if (isImapFolderLabel(accountId, labelId, existing?.imapFolderPath)) {
      const dbRow = existing
        ? null
        : (await getLabelsForAccount(accountId)).find((l) => l.id === labelId);
      const rawPath =
        existing?.imapFolderPath ?? dbRow?.imap_folder_path ?? labelId.replace(/^folder-/, "");
      if (!options?.localOnly) {
        const [{ imapDeleteFolder }, config] = await Promise.all([
          import("@/services/imap/tauriCommands"),
          getImapConfigForAccount(accountId),
        ]);
        try {
          await imapDeleteFolder(config, rawPath);
        } catch (err) {
          if (!isNotFoundServerError(err)) throw err;
        }
      }
      await dbDeleteLabel(accountId, labelId, rawPath);
      await get().loadLabels(accountId);
      return;
    }
    if (!options?.localOnly) {
      const client = await getGmailClient(accountId);
      try {
        await client.deleteLabel(labelId);
      } catch (err) {
        if (!isNotFoundServerError(err)) throw err;
      }
    }
    await dbDeleteLabel(accountId, labelId);
    await get().loadLabels(accountId);
  },

  reorderLabels: async (accountId: string, labelIds: string[]) => {
    const labelOrders = labelIds.map((id, index) => ({ id, sortOrder: index }));
    await updateLabelSortOrder(accountId, labelOrders);
    await get().loadLabels(accountId);
  },
}));
