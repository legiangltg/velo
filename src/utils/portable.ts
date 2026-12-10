import { invoke } from "@tauri-apps/api/core";

export interface PortableConfig {
  is_portable: boolean;
  data_dir: string | null;
  db_url: string;
}

const DEFAULT_CONFIG: PortableConfig = {
  is_portable: false,
  data_dir: null,
  db_url: "sqlite:velo.db",
};

let configPromise: Promise<PortableConfig> | null = null;

/**
 * Fetch portable mode configuration from the Rust backend (cached per session).
 * Falls back to standard AppData defaults when running outside Tauri (e.g. unit tests).
 */
export async function getPortableConfig(): Promise<PortableConfig> {
  if (!configPromise) {
    configPromise = invoke<PortableConfig>("get_portable_config").catch(
      () => DEFAULT_CONFIG,
    );
  }
  return configPromise;
}

export function resetPortableConfigCache(): void {
  configPromise = null;
}

export async function portableReadKey(): Promise<string | null> {
  return invoke<string | null>("portable_read_key");
}

export async function portableWriteKey(content: string): Promise<void> {
  return invoke<void>("portable_write_key", { content });
}

export async function portableCacheWrite(
  path: string,
  data: Uint8Array,
): Promise<void> {
  return invoke<void>("portable_cache_write", {
    path,
    data: Array.from(data),
  });
}

export async function portableCacheRead(
  path: string,
): Promise<Uint8Array | null> {
  const bytes = await invoke<number[] | null>("portable_cache_read", { path });
  return bytes ? new Uint8Array(bytes) : null;
}

export async function portableCacheRemove(path: string): Promise<void> {
  return invoke<void>("portable_cache_remove", { path });
}

export async function portableCacheClear(): Promise<void> {
  return invoke<void>("portable_cache_clear");
}
