import { getDb } from "../db/connection";
import { getAccount } from "../db/accounts";
import { getAllFolderSyncStates } from "../db/folderSyncState";
import { buildImapConfig } from "../imap/imapConfigBuilder";
import { getSyncableFolders } from "../imap/folderMapper";
import { imapListFolders } from "../imap/tauriCommands";
import { ensureFreshToken } from "../oauth/oauthTokenManager";
import { getGmailClient } from "../gmail/tokenManager";

export interface FolderSyncComparison {
  key: string;
  name: string;
  serverMessages: number;
  localMessages: number;
  missingMessages: number;
  serverThreads?: number;
  localThreads?: number;
  lastSyncAt: number | null;
}

export interface AccountSyncAuditResult {
  accountId: string;
  email: string;
  provider: "imap" | "gmail_api";
  checkedAt: number;
  totalServerMessages: number;
  totalLocalMessages: number;
  totalMissingMessages: number;
  folders: FolderSyncComparison[];
}

const GMAIL_AUDIT_LABELS: readonly { id: string; name: string }[] = [
  { id: "INBOX", name: "Inbox" },
  { id: "SENT", name: "Sent" },
  { id: "DRAFT", name: "Drafts" },
  { id: "TRASH", name: "Trash" },
  { id: "SPAM", name: "Spam" },
];

/**
 * Compare server-side message counts against locally synced SQLite messages
 * for either an IMAP or Gmail API account.
 */
export async function auditAccountSync(
  accountId: string,
): Promise<AccountSyncAuditResult> {
  const account = await getAccount(accountId);
  if (!account) {
    throw new Error(`Account ${accountId} not found`);
  }

  const db = await getDb();
  const checkedAt = Math.floor(Date.now() / 1000);

  if (account.provider === "imap") {
    const accessToken =
      account.auth_method === "oauth2" ? await ensureFreshToken(account) : undefined;
    const config = buildImapConfig(account, accessToken);
    const allFolders = await imapListFolders(config);
    const syncable = getSyncableFolders(allFolders);

    const localFolderRows = await db.select<{ imap_folder: string; cnt: number }[]>(
      `SELECT imap_folder, COUNT(*) AS cnt
       FROM messages
       WHERE account_id = $1 AND imap_folder IS NOT NULL
       GROUP BY imap_folder`,
      [accountId],
    );
    const localCountByFolder = new Map(
      localFolderRows.map((r) => [r.imap_folder, Number(r.cnt) || 0]),
    );

    const syncStates = (await getAllFolderSyncStates(accountId)) ?? [];
    const syncStateByFolder = new Map(syncStates.map((s) => [s.folder_path, s]));

    const folders: FolderSyncComparison[] = syncable.map((f) => {
      const serverMessages = Number(f.exists) || 0;
      const localMessages = localCountByFolder.get(f.raw_path) ?? 0;
      const missingMessages = Math.max(0, serverMessages - localMessages);
      return {
        key: f.raw_path,
        name: f.path,
        serverMessages,
        localMessages,
        missingMessages,
        lastSyncAt: syncStateByFolder.get(f.raw_path)?.last_sync_at ?? null,
      };
    });

    const totalServerMessages = folders.reduce((sum, f) => sum + f.serverMessages, 0);
    const totalLocalMessages = folders.reduce((sum, f) => sum + f.localMessages, 0);
    const totalMissingMessages = folders.reduce((sum, f) => sum + f.missingMessages, 0);

    return {
      accountId,
      email: account.email,
      provider: "imap",
      checkedAt,
      totalServerMessages,
      totalLocalMessages,
      totalMissingMessages,
      folders,
    };
  }

  // Gmail API account
  const client = await getGmailClient(accountId);
  const profile = await client.getProfile();

  const totalLocalMsgRows = await db.select<{ cnt: number }[]>(
    "SELECT COUNT(*) AS cnt FROM messages WHERE account_id = $1",
    [accountId],
  );
  const totalLocalThreadRows = await db.select<{ cnt: number }[]>(
    `SELECT COUNT(*) AS cnt FROM threads t
     WHERE t.account_id = $1
       AND EXISTS (SELECT 1 FROM messages m WHERE m.account_id = $1 AND m.thread_id = t.id)`,
    [accountId],
  );

  const labelMsgRows = await db.select<{ label_id: string; msg_cnt: number; thread_cnt: number }[]>(
    `SELECT tl.label_id,
            COUNT(DISTINCT m.id) AS msg_cnt,
            COUNT(DISTINCT tl.thread_id) AS thread_cnt
     FROM thread_labels tl
     JOIN messages m ON m.account_id = tl.account_id AND m.thread_id = tl.thread_id
     WHERE tl.account_id = $1
     GROUP BY tl.label_id`,
    [accountId],
  );
  const localByLabel = new Map(
    labelMsgRows.map((r) => [
      r.label_id,
      { messages: Number(r.msg_cnt) || 0, threads: Number(r.thread_cnt) || 0 },
    ]),
  );

  const labelInfos = await Promise.all(
    GMAIL_AUDIT_LABELS.map(async (entry) => {
      try {
        const info = await client.getLabel(entry.id);
        return { ...entry, info };
      } catch {
        return { ...entry, info: null };
      }
    }),
  );

  const totalServerMessages = Number(profile.messagesTotal) || 0;
  const totalLocalMessages = Number(totalLocalMsgRows[0]?.cnt) || 0;
  const totalLocalThreads = Number(totalLocalThreadRows[0]?.cnt) || 0;

  const folders: FolderSyncComparison[] = [
    {
      key: "ALL",
      name: "All Mail (Profile Total)",
      serverMessages: totalServerMessages,
      localMessages: totalLocalMessages,
      missingMessages: Math.max(0, totalServerMessages - totalLocalMessages),
      serverThreads: Number(profile.threadsTotal) || 0,
      localThreads: totalLocalThreads,
      lastSyncAt: account.last_sync_at ?? null,
    },
    ...labelInfos.map(({ id, name, info }) => {
      const serverMessages = Number(info?.messagesTotal) || 0;
      const serverThreads = Number(info?.threadsTotal) || 0;
      const local = localByLabel.get(id) ?? { messages: 0, threads: 0 };
      return {
        key: id,
        name,
        serverMessages,
        localMessages: local.messages,
        missingMessages: Math.max(0, serverMessages - local.messages),
        serverThreads,
        localThreads: local.threads,
        lastSyncAt: account.last_sync_at ?? null,
      };
    }),
  ];

  return {
    accountId,
    email: account.email,
    provider: "gmail_api",
    checkedAt,
    totalServerMessages,
    totalLocalMessages,
    totalMissingMessages: Math.max(0, totalServerMessages - totalLocalMessages),
    folders,
  };
}
