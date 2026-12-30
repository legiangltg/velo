import { invoke } from "@tauri-apps/api/core";

export interface DbStatus {
  exists: boolean;
  isEncrypted: boolean;
  isUnlocked: boolean;
}

export async function getDbStatus(): Promise<DbStatus> {
  return invoke<DbStatus>("db_status");
}

export async function initUnencryptedDatabase(): Promise<DbStatus> {
  return invoke<DbStatus>("db_init_unencrypted");
}

export async function unlockDatabase(password: string): Promise<DbStatus> {
  return invoke<DbStatus>("db_unlock", { password });
}

export async function setDatabasePassword(
  currentPassword: string | null,
  newPassword: string,
): Promise<DbStatus> {
  return invoke<DbStatus>("db_set_password", {
    currentPassword,
    newPassword,
  });
}

export interface DbStorageStats {
  dbBytes: number;
  walBytes: number;
  shmBytes: number;
  totalBytes: number;
}

export async function removeDatabasePassword(currentPassword: string): Promise<DbStatus> {
  return invoke<DbStatus>("db_remove_password", { currentPassword });
}

export async function getDbStorageStats(): Promise<DbStorageStats> {
  return invoke<DbStorageStats>("db_storage_stats");
}

export async function compactDatabase(): Promise<DbStorageStats> {
  return invoke<DbStorageStats>("db_compact");
}
