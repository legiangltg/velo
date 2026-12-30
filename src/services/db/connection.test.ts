import { describe, it, expect, vi, beforeEach } from "vitest";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

const { withTransaction, getDb, resetDbConnectionCache } = await import("./connection");

describe("withTransaction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetDbConnectionCache();
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "db_status") {
        return { exists: true, isEncrypted: false, isUnlocked: false };
      }
      if (cmd === "db_init_unencrypted") {
        return { exists: true, isEncrypted: false, isUnlocked: true };
      }
      if (cmd === "db_execute") {
        return { rowsAffected: 1, lastInsertId: 1 };
      }
      if (cmd === "db_select") {
        return [];
      }
      return undefined;
    });
  });

  it("executes callback with database instance without cross-IPC BEGIN/COMMIT", async () => {
    const callOrder: string[] = [];
    mockInvoke.mockImplementation(async (cmd: string, args?: { query?: string }) => {
      if (cmd === "db_status") return { exists: true, isEncrypted: false, isUnlocked: true };
      if (cmd === "db_execute" && args?.query) {
        callOrder.push(args.query);
        return { rowsAffected: 1, lastInsertId: 1 };
      }
      return undefined;
    });

    await withTransaction(async (database) => {
      callOrder.push("callback");
      await database.execute("INSERT INTO test VALUES (1)", []);
    });

    expect(callOrder).not.toContain("BEGIN TRANSACTION");
    expect(callOrder).not.toContain("COMMIT");
    expect(callOrder).toContain("callback");
    expect(callOrder).toContain("INSERT INTO test VALUES (1)");
  });

  it("propagates callback error", async () => {
    await expect(
      withTransaction(async () => {
        throw new Error("callback failed");
      }),
    ).rejects.toThrow("callback failed");
  });

  it("serialises concurrent transactions via mutex", async () => {
    const executionLog: string[] = [];

    const tx1 = withTransaction(async () => {
      executionLog.push("tx1-work");
      await new Promise((r) => setTimeout(r, 10));
      executionLog.push("tx1-done");
    });

    const tx2 = withTransaction(async () => {
      executionLog.push("tx2-work");
    });

    await Promise.all([tx1, tx2]);

    expect(executionLog).toEqual(["tx1-work", "tx1-done", "tx2-work"]);
  });

  it("unblocks next transaction even if current one fails", async () => {
    const tx1 = withTransaction(async () => {
      throw new Error("tx1 failed");
    }).catch(() => {
      /* expected */
    });

    let tx2Ran = false;
    const tx2 = withTransaction(async () => {
      tx2Ran = true;
    });

    await Promise.all([tx1, tx2]);

    expect(tx2Ran).toBe(true);
  });
});

describe("getDb", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetDbConnectionCache();
  });

  it("auto-initializes unencrypted DB and returns the same instance on repeated calls", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "db_status") return { exists: false, isEncrypted: false, isUnlocked: false };
      if (cmd === "db_init_unencrypted") return { exists: true, isEncrypted: false, isUnlocked: true };
      return undefined;
    });

    const db1 = await getDb();
    const db2 = await getDb();
    expect(db1).toBe(db2);
    expect(mockInvoke).toHaveBeenCalledWith("db_init_unencrypted");
  });

  it("throws when database is encrypted and locked, then succeeds after unlock", async () => {
    let unlocked = false;
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "db_status") return { exists: true, isEncrypted: true, isUnlocked: unlocked };
      return undefined;
    });

    await expect(getDb()).rejects.toThrow(/locked/i);

    unlocked = true;
    const db = await getDb();
    expect(db).toBeDefined();
  });

  it("routes selectPriority queries with priority: true", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "db_status") return { exists: true, isEncrypted: false, isUnlocked: true };
      if (cmd === "db_select") return [{ id: "m1" }];
      return undefined;
    });

    const db = await getDb();
    const rows = await db.selectPriority!("SELECT * FROM messages WHERE id = $1", ["m1"]);
    expect(rows).toEqual([{ id: "m1" }]);
    expect(mockInvoke).toHaveBeenCalledWith("db_select", {
      query: "SELECT * FROM messages WHERE id = $1",
      params: ["m1"],
      priority: true,
    });
  });
});
