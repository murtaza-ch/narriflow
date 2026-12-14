import { expect, spyOn, test } from "bun:test";
import { databaseBusy } from "@narriflow/db/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import pg from "pg";
import { lockWorkspaceUsage } from "./processing-usage";
import { transactionConflict } from "./transaction-conflict";

function fakeLock(waitMs: number) {
  let now = 1_000;
  const statements: string[] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      statements.push(strings.join("?"));
      now += waitMs;
      return [{ locked: false }];
    },
  };
  return { tx: tx as never, clock: () => now, statements };
}

function waitLines(calls: unknown[][]) {
  return calls.flatMap(([line]) => {
    const parsed = typeof line === "string" ? JSON.parse(line) as Record<string, unknown> : {};
    return parsed.message === "workspace_usage_lock_wait" ? [parsed] : [];
  });
}

test("a usage-lock wait of 500 ms or more logs its mode, wait and Workspace once", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const lock = fakeLock(600);
    await lockWorkspaceUsage(lock.tx, "workspace-1", "shared", lock.clock);
    const lines = waitLines(warn.mock.calls);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: "warn", mode: "shared", waitedMs: 600, workspaceId: "workspace-1" });
    expect(typeof lines[0]!.isolate).toBe("string");
    expect(lock.statements[1]).toContain("pg_advisory_xact_lock_shared");
  } finally { warn.mockRestore(); }
});

test("a short usage-lock wait logs nothing", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const lock = fakeLock(100);
    await lockWorkspaceUsage(lock.tx, "workspace-1", "exclusive", lock.clock);
    expect(waitLines(warn.mock.calls)).toHaveLength(0);
    expect(lock.statements[1]).toContain("pg_advisory_xact_lock(");
    expect(lock.statements[1]).not.toContain("_shared");
  } finally { warn.mockRestore(); }
});

test("the wait log compares the raw wait, so 499.9 ms is quiet and 500 ms logs", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const below = fakeLock(499.9);
    await lockWorkspaceUsage(below.tx, "workspace-1", "shared", below.clock);
    expect(waitLines(warn.mock.calls)).toHaveLength(0);
    const at = fakeLock(500);
    await lockWorkspaceUsage(at.tx, "workspace-1", "shared", at.clock);
    expect(waitLines(warn.mock.calls)).toMatchObject([{ waitedMs: 500 }]);
  } finally { warn.mockRestore(); }
});

test.each(["shared", "exclusive"] as const)("a %s usage lock bounds its lock waits with a transaction-local lock_timeout set first", async (mode) => {
  const lock = fakeLock(0);
  await lockWorkspaceUsage(lock.tx, "workspace-1", mode, lock.clock);
  expect(lock.statements).toHaveLength(2);
  expect(lock.statements[0]).toBe("SELECT set_config('lock_timeout', ?, true)");
  expect(lock.statements[1]).toContain("pg_advisory_xact_lock");
});

/** A pg pool with no server: the advisory lock fails as PostgreSQL reports a lock_timeout. */
class LockTimeoutPool extends pg.Pool {
  readonly statements: Array<{ text: string; values: unknown[] }> = [];
  constructor() { super({ connectionString: "postgresql://user:password@localhost:1/none" }); }
  private answer = async (query: string | { text: string; values?: unknown[] }) => {
    const text = typeof query === "string" ? query : query.text;
    this.statements.push({ text, values: typeof query === "string" ? [] : query.values ?? [] });
    if (text.includes("pg_advisory_xact_lock")) {
      throw Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03", severity: "ERROR" });
    }
    return { command: "SELECT", fields: [], rows: [], rowCount: 0 };
  };
  override connect = (async () => ({ query: this.answer, release() {}, on() {}, removeListener() {} })) as never;
  override query = this.answer as never;
}

test("a lock timeout through the real Prisma adapter is logged, rethrown as busy and never retried as a conflict", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    const pool = new LockTimeoutPool();
    const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    const failure = await prisma.$transaction((tx) => lockWorkspaceUsage(tx as never, "workspace-1", "exclusive")).then(() => undefined, (cause: unknown) => cause);
    expect(databaseBusy(failure)).toBe(true);
    expect(transactionConflict(failure)).toBe(false);
    const sql = pool.statements.map((statement) => statement.text);
    const timeout = sql.findIndex((text) => text.includes("set_config('lock_timeout'"));
    expect(timeout).toBeGreaterThanOrEqual(0);
    expect(pool.statements[timeout]!.values).toEqual(["5000"]);
    expect(sql.findIndex((text) => text.includes("pg_advisory_xact_lock"))).toBe(timeout + 1);
    expect(sql.filter((text) => text.includes("pg_advisory_xact_lock"))).toHaveLength(1);
    const lines = warn.mock.calls.flatMap(([line]) => {
      const parsed = typeof line === "string" ? JSON.parse(line) as Record<string, unknown> : {};
      return parsed.message === "workspace_usage_lock_timeout" ? [parsed] : [];
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: "warn", mode: "exclusive", workspaceId: "workspace-1" });
    expect(typeof lines[0]!.isolate).toBe("string");
    expect(waitLines(warn.mock.calls)).toHaveLength(0);
  } finally { warn.mockRestore(); error.mockRestore(); }
});
