import { getDb } from "./connection";

export interface DbLabel {
  id: string;
  account_id: string;
  name: string;
  type: string;
  color_bg: string | null;
  color_fg: string | null;
  visible: number;
  sort_order: number;
  imap_folder_path: string | null;
  imap_special_use: string | null;
}

export async function getLabelsForAccount(
  accountId: string,
): Promise<DbLabel[]> {
  const db = await getDb();
  return db.select<DbLabel[]>(
    "SELECT * FROM labels WHERE account_id = $1 ORDER BY sort_order ASC, name ASC",
    [accountId],
  );
}

export async function upsertLabel(label: {
  id: string;
  accountId: string;
  name: string;
  type: string;
  colorBg?: string | null;
  colorFg?: string | null;
  imapFolderPath?: string | null;
  imapSpecialUse?: string | null;
}): Promise<void> {
  const db = await getDb();
  await db.execute(
    `INSERT INTO labels (id, account_id, name, type, color_bg, color_fg, imap_folder_path, imap_special_use)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT(account_id, id) DO UPDATE SET
       name = $3, type = $4, color_bg = $5, color_fg = $6,
       imap_folder_path = COALESCE($7, imap_folder_path),
       imap_special_use = COALESCE($8, imap_special_use)`,
    [
      label.id,
      label.accountId,
      label.name,
      label.type,
      label.colorBg ?? null,
      label.colorFg ?? null,
      label.imapFolderPath ?? null,
      label.imapSpecialUse ?? null,
    ],
  );
}

export async function deleteLabelsForAccount(
  accountId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute("DELETE FROM labels WHERE account_id = $1", [accountId]);
}

export async function deleteLabel(
  accountId: string,
  labelId: string,
  imapFolderPath?: string | null,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "DELETE FROM thread_labels WHERE account_id = $1 AND label_id = $2",
    [accountId, labelId],
  );
  if (imapFolderPath) {
    await db.execute(
      "DELETE FROM folder_sync_state WHERE account_id = $1 AND folder_path = $2",
      [accountId, imapFolderPath],
    );
  }
  await db.execute(
    "DELETE FROM labels WHERE account_id = $1 AND id = $2",
    [accountId, labelId],
  );
}

export async function renameImapLabel(params: {
  accountId: string;
  oldLabelId: string;
  newLabelId: string;
  newName: string;
  oldRawPath: string | null;
  newRawPath: string;
  colorBg?: string | null;
  colorFg?: string | null;
}): Promise<void> {
  const db = await getDb();
  const existingRows = await db.select<DbLabel[]>(
    "SELECT * FROM labels WHERE account_id = $1 AND id = $2 LIMIT 1",
    [params.accountId, params.oldLabelId],
  );
  const existing = existingRows[0];

  await db.execute(
    `INSERT INTO labels (id, account_id, name, type, color_bg, color_fg, visible, sort_order, imap_folder_path, imap_special_use)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT(account_id, id) DO UPDATE SET
       name = $3,
       type = $4,
       color_bg = $5,
       color_fg = $6,
       imap_folder_path = $9`,
    [
      params.newLabelId,
      params.accountId,
      params.newName,
      existing?.type ?? "user",
      params.colorBg !== undefined ? params.colorBg : (existing?.color_bg ?? null),
      params.colorFg !== undefined ? params.colorFg : (existing?.color_fg ?? null),
      existing?.visible ?? 1,
      existing?.sort_order ?? 0,
      params.newRawPath,
      existing?.imap_special_use ?? null,
    ],
  );

  if (params.oldLabelId !== params.newLabelId) {
    await db.execute(
      `INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id)
       SELECT account_id, thread_id, $1 FROM thread_labels WHERE account_id = $2 AND label_id = $3`,
      [params.newLabelId, params.accountId, params.oldLabelId],
    );
    await db.execute(
      "DELETE FROM thread_labels WHERE account_id = $1 AND label_id = $2",
      [params.accountId, params.oldLabelId],
    );
    await db.execute(
      "DELETE FROM labels WHERE account_id = $1 AND id = $2",
      [params.accountId, params.oldLabelId],
    );
  }

  if (params.oldRawPath && params.oldRawPath !== params.newRawPath) {
    await db.execute(
      "UPDATE messages SET imap_folder = $1 WHERE account_id = $2 AND imap_folder = $3",
      [params.newRawPath, params.accountId, params.oldRawPath],
    );
    await db.execute(
      "UPDATE folder_sync_state SET folder_path = $1 WHERE account_id = $2 AND folder_path = $3",
      [params.newRawPath, params.accountId, params.oldRawPath],
    );
  }
}

export async function updateLabelSortOrder(
  accountId: string,
  labelOrders: { id: string; sortOrder: number }[],
): Promise<void> {
  const db = await getDb();
  await Promise.all(
    labelOrders.map(({ id, sortOrder }) =>
      db.execute(
        "UPDATE labels SET sort_order = $1 WHERE account_id = $2 AND id = $3",
        [sortOrder, accountId, id],
      ),
    ),
  );
}
