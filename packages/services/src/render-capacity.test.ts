import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { planLimits } from "@narriflow/validators";
import type { Prisma } from "@prisma/client";
import { admitRenderCapacityWithinTransaction, orderRenderWaiters, renderCapacityRetryAt, type RenderWaiter } from "./render-capacity";

const now = new Date("2026-11-06T12:00:00.000Z");
function waiter(id: string, workspaceId: string, tier: string, minutesWaiting = 0, runId = id): RenderWaiter {
  return { id, workspaceId, runId, tier, waitingSince: new Date(now.getTime() - minutesWaiting * 60_000) };
}
const ids = (waiters: readonly RenderWaiter[]) => waiters.map(entry => entry.id);

describe("orderRenderWaiters", () => {
  test("a Workspace with a long queue cannot hold everyone else behind it", () => {
    const large = Array.from({ length: 20 }, (_, index) => waiter(`large-${index}`, "large", "business", 1));
    const ordered = ids(orderRenderWaiters([...large, waiter("small", "small", "free")], new Map(), now));
    expect(ordered.indexOf("small")).toBeLessThan(5);
  });

  test("the same queue position favours the higher plan", () => {
    const ordered = ids(orderRenderWaiters([waiter("free", "a", "free"), waiter("business", "b", "business")], new Map(), now));
    expect(ordered).toEqual(["business", "free"]);
  });

  test("work already running counts against the Workspace", () => {
    const ordered = ids(orderRenderWaiters([waiter("busy", "a", "pro"), waiter("idle", "b", "pro")], new Map([["a", 10]]), now));
    expect(ordered).toEqual(["idle", "busy"]);
  });

  test("a long wait overtakes a higher plan, so nobody starves", () => {
    const ordered = ids(orderRenderWaiters([waiter("new-business", "a", "business"), waiter("old-free", "b", "free", 60)], new Map(), now));
    expect(ordered).toEqual(["old-free", "new-business"]);
  });

  test("the order inside one Workspace is first come, first served", () => {
    const ordered = ids(orderRenderWaiters([waiter("second", "a", "pro", 1), waiter("first", "a", "pro", 2)], new Map(), now));
    expect(ordered).toEqual(["first", "second"]);
  });

  test("an unknown tier falls back to the free weight instead of failing", () => {
    expect(ids(orderRenderWaiters([waiter("only", "a", "retired-plan")], new Map(), now))).toEqual(["only"]);
  });
});

/** The placement before runs took turns: the property tests hold the new order to it. */
function workspaceOnlyOrder(waiters: readonly RenderWaiter[], active: ReadonlyMap<string, number>, at: Date) {
  const byWait = (left: RenderWaiter, right: RenderWaiter) => left.waitingSince.getTime() - right.waitingSince.getTime() || left.id.localeCompare(right.id);
  const seen = new Map<string, number>();
  return [...waiters].sort(byWait).map(entry => {
    const ahead = (active.get(entry.workspaceId) ?? 0) + (seen.get(entry.workspaceId) ?? 0);
    seen.set(entry.workspaceId, (seen.get(entry.workspaceId) ?? 0) + 1);
    return { entry, place: (ahead + 1) / planLimits(entry.tier).renderQueueWeight - Math.max(0, at.getTime() - entry.waitingSince.getTime()) / 600_000 };
  }).sort((left, right) => left.place - right.place || byWait(left.entry, right.entry)).map(({ entry }) => entry);
}

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function scenario(seed: number) {
  const next = random(seed), pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
  const tiers = ["free", "creator", "pro", "business", "retired-plan"];
  const workspaces = Array.from({ length: 1 + Math.floor(next() * 5) }, (_, index) => ({ id: `w${index}`, tier: pick(tiers) }));
  const runs = Array.from({ length: 1 + Math.floor(next() * 8) }, (_, index) => ({ id: `r${index}`, workspace: pick(workspaces) }));
  const waiters = Array.from({ length: 1 + Math.floor(next() * 40) }, (_, index) => {
    const run = pick(runs);
    return waiter(`g${String(index).padStart(2, "0")}`, run.workspace.id, run.workspace.tier, Math.floor(next() * 90), run.id);
  });
  const active = new Map(workspaces.filter(() => next() < 0.5).map(workspace => [workspace.id, Math.floor(next() * 6)]));
  const lastGranted = new Map(runs.filter(() => next() < 0.6).map(run => [run.id, new Date(now.getTime() - Math.floor(next() * 120) * 60_000)]));
  return { waiters, active, lastGranted };
}

describe("runs take turns inside a Workspace", () => {
  test("with every waiter in its own run and nothing granted, the order is the Workspace placement", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const { waiters, active } = scenario(seed);
      const alone = waiters.map(entry => ({ ...entry, runId: entry.id }));
      const ordered = ids(orderRenderWaiters(alone, active, now, new Map()));
      expect(ordered).toEqual(ids(orderRenderWaiters(alone, active, now)));
      expect(ordered).toEqual(ids(workspaceOnlyOrder(alone, active, now)));
    }
  });

  test("turns never change which Workspace gets each place, and a run keeps its own arrival order", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const { waiters, active, lastGranted } = scenario(seed);
      const ordered = orderRenderWaiters(waiters, active, now, lastGranted);
      expect(ordered.map(entry => entry.workspaceId)).toEqual(workspaceOnlyOrder(waiters, active, now).map(entry => entry.workspaceId));
      expect([...ids(ordered)].sort()).toEqual([...ids(waiters)].sort());
      for (const runId of new Set(waiters.map(entry => entry.runId))) {
        const run = waiters.filter(entry => entry.runId === runId);
        expect(ids(ordered.filter(entry => entry.runId === runId))).toEqual(ids(workspaceOnlyOrder(run, new Map(), now)));
      }
    }
  });

  /** Grants one place per release, one minute apart, as each released slot would. */
  function release(queue: RenderWaiter[], releases: number, options: { lastGranted?: Map<string, Date>; arriving?: (release: number, at: Date) => RenderWaiter[] } = {}) {
    const lastGranted = new Map(options.lastGranted), granted: string[] = [];
    for (let index = 0; index < releases; index++) {
      const at = new Date(now.getTime() + index * 60_000);
      queue = [...queue, ...(options.arriving?.(index, at) ?? [])];
      const next = orderRenderWaiters(queue, new Map(), at, lastGranted)[0];
      if (!next) break;
      lastGranted.set(next.runId, at);
      queue = queue.filter(entry => entry !== next);
      granted.push(next.runId);
    }
    return granted;
  }
  const batch = (runId: string, size: number, minutesWaiting: number) =>
    Array.from({ length: size }, (_, index) => waiter(`${runId}-${String(index).padStart(3, "0")}`, "w", "pro", minutesWaiting, runId));

  test("a single clip queued behind a 108-clip batch gets one of the next two places", () => {
    for (const batchLastGrantedMinutesAgo of [20, 1]) {
      const granted = release([...batch("batch", 108, 30), waiter("single", "w", "pro", 5, "single")], 2,
        { lastGranted: new Map([["batch", new Date(now.getTime() - batchLastGrantedMinutesAgo * 60_000)]]) });
      expect(granted).toContain("single");
    }
  });

  test("two batches alternate one for one", () => {
    expect(release([...batch("a", 10, 30), ...batch("b", 10, 20)], 8)).toEqual(["a", "b", "a", "b", "a", "b", "a", "b"]);
  });

  test("new single runs arriving between grants never take every place from the batch", () => {
    const granted = release(batch("batch", 108, 30), 12, {
      arriving: (index, at) => index % 2 ? [] : [{ ...waiter(`single-${index}`, "w", "pro", 0, `single-${index}`), waitingSince: new Date(at.getTime() - 30_000) }],
    });
    expect(granted.map(runId => runId === "batch" ? "batch" : "single")).toEqual(Array.from({ length: 12 }, (_, index) => index % 2 ? "single" : "batch"));
  });

  test("three free places in one call go A, B, A", () => {
    const ordered = orderRenderWaiters([...batch("a", 5, 30), ...batch("b", 5, 20)], new Map(), now);
    expect(ordered.slice(0, 3).map(entry => entry.runId)).toEqual(["a", "b", "a"]);
  });
});

describe("renderCapacityRetryAt", () => {
  test("stays between five and six minutes, and differs by group", () => {
    const first = renderCapacityRetryAt("00000000-0000-4000-8000-000000000000", now).getTime() - now.getTime();
    const second = renderCapacityRetryAt("7fffffff-0000-4000-8000-000000000000", now).getTime() - now.getTime();
    for (const delay of [first, second]) {
      expect(delay).toBeGreaterThanOrEqual(300_000);
      expect(delay).toBeLessThan(360_000);
    }
    expect(first).not.toBe(second);
  });
});

describe("admitRenderCapacityWithinTransaction", () => {
  const groupId = "11111111-1111-4111-8111-111111111111";
  const runId = "33333333-3333-4333-8333-333333333333";
  function transaction(input: { active?: Array<{ workspaceId: string; active: number }>; waiters?: Array<RenderWaiter & { generation: number }>;
    lastGranted?: Array<{ runId: string; deadline: Date }> }) {
    const writes: Array<Record<string, unknown>> = [], statements: string[] = [];
    const tx = {
      $queryRaw: async (parts: TemplateStringsArray) => {
        const sql = parts.join("?");
        statements.push(sql);
        if (sql.includes("pg_advisory_xact_lock")) return [{ locked: false }];
        if (sql.includes("clock_timestamp")) return [{ now }];
        if (sql.includes("COUNT(*)")) return input.active ?? [];
        if (sql.includes('MAX("operationDeadlineAt")')) return input.lastGranted ?? [];
        return input.waiters ?? [];
      },
      renderGroup: { update: async (call: { data: Record<string, unknown> }) => { writes.push(call.data); return call.data; } },
    } as unknown as Prisma.TransactionClient;
    return { tx, writes, statements };
  }
  const request = (overrides: { capacityWaitSince?: Date | null; maxAdmittedGroups?: number } = {}) => ({
    group: { id: groupId, workflowRunId: runId, deploymentEpoch: 1, capacityWaitSince: overrides.capacityWaitSince ?? null },
    workspaceId: "w", tier: "pro", maxAdmittedGroups: overrides.maxAdmittedGroups ?? 2,
  });

  test("a free slot and an empty queue admit at once, with nothing to clear", async () => {
    const { tx, writes } = transaction({ active: [{ workspaceId: "other", active: 1 }] });
    expect(await admitRenderCapacityWithinTransaction(tx, request())).toEqual({ admitted: true, waitedMs: 0 });
    expect(writes).toEqual([]);
  });

  test("a full system never reads the queue, and parks the group with a timer", async () => {
    const { tx, writes, statements } = transaction({ active: [{ workspaceId: "a", active: 1 }, { workspaceId: "b", active: 1 }] });
    const outcome = await admitRenderCapacityWithinTransaction(tx, request());
    expect(outcome.admitted).toBe(false);
    expect(writes).toEqual([{ capacityWaitSince: now, nextAttemptAt: renderCapacityRetryAt(groupId, now) }]);
    expect(statements.some(sql => sql.includes('AS "waitingSince"'))).toBe(false);
  });

  test("the capacity lock is taken before anything is counted", async () => {
    const { tx, statements } = transaction({});
    await admitRenderCapacityWithinTransaction(tx, request());
    expect(statements[0]).toContain("pg_advisory_xact_lock");
  });

  test("a free slot goes to whoever is ahead in line, not to whoever woke first", async () => {
    const ahead = { ...waiter("22222222-2222-4222-8222-222222222222", "other", "business", 30), generation: 1 };
    const { tx, writes } = transaction({ active: [{ workspaceId: "w", active: 1 }], waiters: [ahead] });
    const outcome = await admitRenderCapacityWithinTransaction(tx, request());
    expect(outcome.admitted).toBe(false);
    expect(writes).toHaveLength(1);
  });

  test("waiting again keeps the original place in line", async () => {
    const since = new Date(now.getTime() - 20 * 60_000);
    const { tx, writes } = transaction({ active: [{ workspaceId: "a", active: 2 }] });
    await admitRenderCapacityWithinTransaction(tx, request({ capacityWaitSince: since }));
    expect(writes[0]?.capacityWaitSince).toEqual(since);
  });

  test("admission clears the wait, including the timer that would block acquisition", async () => {
    const since = new Date(now.getTime() - 20 * 60_000);
    const { tx, writes } = transaction({});
    expect(await admitRenderCapacityWithinTransaction(tx, request({ capacityWaitSince: since }))).toEqual({ admitted: true, waitedMs: 20 * 60_000 });
    expect(writes).toEqual([{ capacityWaitSince: null, nextAttemptAt: null }]);
  });

  test("a group already in the queue is not counted against itself", async () => {
    const since = new Date(now.getTime() - 20 * 60_000);
    const self = { id: groupId, workspaceId: "w", runId: runId, tier: "pro", waitingSince: since, generation: 1 };
    const { tx } = transaction({ waiters: [self] });
    const outcome = await admitRenderCapacityWithinTransaction(tx, request({ capacityWaitSince: since, maxAdmittedGroups: 1 }));
    expect(outcome.admitted).toBe(true);
  });

  const lastGrantedRead = (statements: string[]) => statements.find(sql => sql.includes('MAX("operationDeadlineAt")'));

  test("one run per Workspace in line costs no extra statement", async () => {
    const elsewhere = { ...waiter("22222222-2222-4222-8222-222222222222", "other", "pro", 30, "44444444-4444-4444-8444-444444444444"), generation: 1 };
    const sameRun = { ...waiter("55555555-5555-4555-8555-555555555555", "w", "pro", 30, runId), generation: 1 };
    const { tx, statements } = transaction({ waiters: [elsewhere, sameRun] });
    await admitRenderCapacityWithinTransaction(tx, request({ maxAdmittedGroups: 3 }));
    expect(lastGrantedRead(statements)).toBeUndefined();
  });

  test("two runs in one Workspace read when each was last served, and the run served longest ago goes first", async () => {
    const batchRun = "44444444-4444-4444-8444-444444444444";
    const batch = { ...waiter("22222222-2222-4222-8222-222222222222", "w", "pro", 30, batchRun), generation: 1 };
    const { tx, statements } = transaction({ waiters: [batch], lastGranted: [{ runId: batchRun, deadline: new Date(now.getTime() + 44 * 60_000) }] });
    const outcome = await admitRenderCapacityWithinTransaction(tx, request({ capacityWaitSince: new Date(now.getTime() - 5 * 60_000), maxAdmittedGroups: 1 }));
    expect(lastGrantedRead(statements)).toContain("= ANY(");
    expect(outcome.admitted).toBe(true);
  });

  test("a group settled without ever taking a slot does not count as a grant", async () => {
    const batch = { ...waiter("22222222-2222-4222-8222-222222222222", "w", "pro", 30, "44444444-4444-4444-8444-444444444444"), generation: 1 };
    const { tx, statements } = transaction({ waiters: [batch] });
    await admitRenderCapacityWithinTransaction(tx, request({ maxAdmittedGroups: 1 }));
    // The driver settles such a group at a clock reading taken before it writes the deadline.
    expect(lastGrantedRead(statements)?.replace(/\s+/g, " ")).toContain('AND ("settledAt" IS NULL OR "settledAt" > "operationDeadlineAt" - ?::int * interval \'1 millisecond\')');
  });
});

test("the immutability trigger lets a capacity wait change", () => {
  // A BEFORE UPDATE trigger compares the whole row, so a new mutable column must join its allowlist.
  const root = join(import.meta.dir, "../../db/prisma/migrations");
  const latest = readdirSync(root).sort().reverse().map(name => { try { return readFileSync(join(root, name, "migration.sql"), "utf8"); } catch { return ""; } })
    .find(sql => sql.includes("FUNCTION render_group_identity_immutable"));
  expect(latest?.match(/'capacityWaitSince'/g)).toHaveLength(2);
});
