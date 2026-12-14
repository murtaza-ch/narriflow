import { expect, spyOn, test } from "bun:test";
import { lockWorkspaceUsage } from "./processing-usage";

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
    expect(lock.statements[0]).toContain("pg_advisory_xact_lock_shared");
  } finally { warn.mockRestore(); }
});

test("a short usage-lock wait logs nothing", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const lock = fakeLock(100);
    await lockWorkspaceUsage(lock.tx, "workspace-1", "exclusive", lock.clock);
    expect(waitLines(warn.mock.calls)).toHaveLength(0);
    expect(lock.statements[0]).toContain("pg_advisory_xact_lock(");
    expect(lock.statements[0]).not.toContain("_shared");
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
