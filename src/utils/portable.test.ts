import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";
import {
  getPortableConfig,
  resetPortableConfigCache,
  portableReadKey,
  portableWriteKey,
  portableCacheWrite,
  portableCacheRead,
  portableCacheRemove,
  portableCacheClear,
} from "./portable";

describe("portable utils", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPortableConfigCache();
  });

  it("returns portable config from Rust backend and caches it", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      is_portable: true,
      data_dir: "D:\\Velo\\data",
      db_url: "sqlite:D:\\Velo\\data\\velo.db",
    });

    const first = await getPortableConfig();
    const second = await getPortableConfig();

    expect(first).toEqual({
      is_portable: true,
      data_dir: "D:\\Velo\\data",
      db_url: "sqlite:D:\\Velo\\data\\velo.db",
    });
    expect(second).toEqual(first);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("get_portable_config");
  });

  it("falls back to standard AppData config when invoke fails", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("no tauri runtime"));

    const config = await getPortableConfig();

    expect(config).toEqual({
      is_portable: false,
      data_dir: null,
      db_url: "sqlite:velo.db",
    });
  });

  it("invokes portable key and cache commands", async () => {
    vi.mocked(invoke)
      .mockResolvedValueOnce("base64-key")
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([1, 2, 3])
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined);

    expect(await portableReadKey()).toBe("base64-key");
    await portableWriteKey("new-key");
    await portableCacheWrite("attachment_cache/abc", new Uint8Array([1, 2, 3]));
    expect(await portableCacheRead("attachment_cache/abc")).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    await portableCacheRemove("attachment_cache/abc");
    await portableCacheClear();

    expect(invoke).toHaveBeenCalledWith("portable_write_key", {
      content: "new-key",
    });
    expect(invoke).toHaveBeenCalledWith("portable_cache_write", {
      path: "attachment_cache/abc",
      data: [1, 2, 3],
    });
    expect(invoke).toHaveBeenCalledWith("portable_cache_clear");
  });
});
