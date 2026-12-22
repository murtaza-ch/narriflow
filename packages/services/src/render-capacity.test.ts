import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { planLimits } from "@narriflow/validators";
import { Prisma, type PrismaClient } from "@prisma/client";
import { executionDispatchIdentity } from "./execution-dispatch";
import { grantRenderPermits, MAX_GRANTS_PER_CALL, maxAdmittedRenderGroups, orderRenderWaiters, RENDER_OPERATION_MS, resizeRenderPermits, sweepRenderPermits, type RenderPermitRequest, type RenderWaiter } from "./render-capacity";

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

test("the head of each run is enough input: its first `n` waiters give the same first `n` places", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const { waiters, active, lastGranted } = scenario(seed);
    for (let free = 1; free <= MAX_GRANTS_PER_CALL; free++) {
      const line = [...waiters].sort((left, right) => left.waitingSince.getTime() - right.waitingSince.getTime() || left.id.localeCompare(right.id));
      const heads = line.filter(entry => line.filter(other => other.runId === entry.runId).indexOf(entry) < free);
      expect(ids(orderRenderWaiters(heads, active, now, lastGranted)).slice(0, free)).toEqual(ids(orderRenderWaiters(waiters, active, now, lastGranted)).slice(0, free));
    }
  }
});

const uuid = (index: number) => `${index.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
const deadline = new Date(now.getTime() + RENDER_OPERATION_MS);
type Waiting = RenderWaiter & { generation: number };
/** Waiter `index` has waited `index` minutes less than an hour, in a run and Workspace of its own unless told. */
const inLine = (index: number, over: Partial<Waiting> = {}): Waiting => ({ ...waiter(uuid(index), `w${index}`, "pro", 60 - index, uuid(0x1000 + index)), generation: 1, ...over });

interface World {
  /** Free slots, as one read finds them. */
  free: number[];
  waiters: Waiting[];
  /** Groups still running in slots above a lowered `max`. */
  runningAbove?: number;
  /** Slots another transaction holds: G1 skips them. */
  lockedSlots?: number[];
  /** Slots G1 locks and G2 finds bound, once each. */
  lostSlots?: number[];
  /** Waiters another transaction holds: W1 skips them. */
  lockedWaiters?: string[];
  /** The arriving group: not in the table's line, but locked by its own transaction. */
  self?: string;
  unregistered?: string[];
  active?: Array<{ workspaceId: string; active: number }>;
}
/** Answers each statement of a grant from one small world, and applies its writes to it. */
function permits(world: World) {
  const steps: string[] = [], bound = new Map<number, string>(), cleared: string[] = [], appended: Array<Record<string, unknown>> = [], sql: Prisma.Sql[] = [];
  const at = (step: string) => sql[steps.indexOf(step)]!;
  const lost = [...world.lostSlots ?? []];
  const free = () => world.free.filter(slot => !bound.has(slot));
  let rows: Array<Record<string, unknown>> = [];
  const run = (statement: Prisma.Sql) => {
    const text = statement.sql.replace(/\s+/g, " "), values = statement.values as unknown[];
    const step = (name: string) => { steps.push(name); sql.push(statement); };
    if (/SELECT clock_timestamp\(\)/.test(text)) { step("now"); return [{ now }]; }
    if (text.includes('AS "free"')) { step("G0"); expect(text).toContain('p."slot" > ?::int AND NOT'); return [{ free: Math.max(0, free().length - (world.runningAbove ?? 0)) }]; }
    if (text.includes("row_number()")) {
      step("S1");
      const tried = values.find(Array.isArray) as string[], places = values.filter(value => typeof value === "number")[1] as number;
      const left = world.waiters.filter(entry => !tried.includes(entry.id) && !cleared.includes(entry.id) && ![...bound.values()].includes(entry.id));
      return left.filter(entry => left.filter(other => other.runId === entry.runId).indexOf(entry) < places).map(({ generation: _generation, ...entry }) => entry);
    }
    if (text.includes("FOR UPDATE OF p SKIP LOCKED")) {
      step("G1");
      const held = values.find(Array.isArray) as number[], limit = values.at(-1) as number;
      return free().filter(slot => !held.includes(slot) && !world.lockedSlots?.includes(slot)).slice(0, limit).map(slot => ({ slot }));
    }
    if (text.includes('p."slot" = ANY(') && text.includes("SELECT")) {
      step("G2");
      return (values.find(Array.isArray) as number[]).filter(slot => {
        const index = lost.indexOf(slot);
        if (index < 0) return true;
        lost.splice(index, 1); bound.set(slot, "another-group");
        return false;
      }).map(slot => ({ slot }));
    }
    if (text.includes('AS "active"')) { step("A1"); return world.active ?? []; }
    if (text.includes('MAX("operationDeadlineAt")')) { step("turns"); return []; }
    if (text.includes("FOR UPDATE SKIP LOCKED")) {
      step("W1");
      return (values.find(Array.isArray) as string[]).filter(id => !world.lockedWaiters?.includes(id))
        .map(id => ({ id, generation: world.waiters.find(entry => entry.id === id)?.generation ?? 1 }));
    }
    if (text.includes('SET "capacityWaitSince" = NULL, "updatedAt"')) { step("unregister"); cleared.push(...values.find(Array.isArray) as string[]); return []; }
    if (text.includes('UPDATE "RenderPermit"')) {
      step("bind permits");
      const [slots, groups] = values.filter(Array.isArray) as [number[], string[]];
      slots.forEach((slot, index) => { expect(bound.has(slot)).toBe(false); bound.set(slot, groups[index]!); });
      return [];
    }
    if (text.includes('SET "operationDeadlineAt"')) { step("bind groups"); return []; }
    if (text.includes('"ExecutionEpoch"')) { step(text.includes("FOR SHARE") ? "epoch lock" : "epoch"); return [{ epoch: 1 }]; }
    if (text.includes('INSERT INTO "ExecutionDispatch"')) {
      step("append");
      rows = Array.from({ length: values.length / 12 }, (_, index) => {
        const [id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, ...rest] = values.slice(index * 12, index * 12 + 12);
        const [wakeKind, deadlineKind, observedDeadlineAt] = rest;
        return { id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, nextDeliveryAt: now, wakeKind, deadlineKind, observedDeadlineAt, deliveryAttempts: 0, acknowledgedAt: null, destinationId: null, deadLetteredAt: null, errorCode: null };
      });
      appended.push(...rows);
      return [];
    }
    if (text.includes('FROM "ExecutionDispatch"')) { step("read appended"); return rows; }
    throw new Error(`Unexpected statement: ${text}`);
  };
  const raw = async (first: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => run("raw" in first ? Prisma.sql(first, ...values) : first as Prisma.Sql);
  const tx = {
    $queryRaw: raw, $executeRaw: raw,
    executionDispatch: { findMany: async ({ where }: { where: { deliveryKey: { in: string[] } } }) => {
      steps.push("R1"); sql.push(Prisma.empty);
      const known = await Promise.all(world.waiters.filter(entry => !world.unregistered?.includes(entry.id)).map(async entry => ({ subjectId: entry.id, inputHash: "a".repeat(64),
        deliveryKey: (await executionDispatchIdentity({ deploymentEpoch: 1, kind: "operation_driver", subject: { kind: "render_group", id: entry.id }, generation: entry.generation })).deliveryKey })));
      return known.filter(row => where.deliveryKey.in.includes(row.deliveryKey));
    } },
  } as unknown as Prisma.TransactionClient;
  return { tx, steps, at, sql, bound, cleared, appended,
    grant: (over: Partial<RenderPermitRequest> = {}) => grantRenderPermits(tx, { max: 20, deploymentEpoch: 1, ...over }) };
}
const slots = (count: number) => Array.from({ length: count }, (_, index) => index + 1);
const arriving = (over: Partial<NonNullable<RenderPermitRequest["self"]>> = {}) => ({ id: uuid(0xff), workspaceId: "self", runId: uuid(0x10ff), tier: "pro", capacityWaitSince: null, ...over });

let warn: ReturnType<typeof spyOn>;
beforeEach(() => { warn = spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { warn.mockRestore(); });
const logs = (message: string) => warn.mock.calls.map((call: unknown[]) => JSON.parse(String(call[0]))).filter((line: { message: string }) => line.message === message);
const APPEND = ["epoch", "append", "read appended"];

describe("grantRenderPermits", () => {
  test("a full system costs the clock and one count", async () => {
    const world = permits({ free: [], waiters: [inLine(1)] });
    expect(await world.grant()).toEqual({ now, selfDeadlineAt: null, dispatchIds: [], sawFree: false });
    expect(world.steps).toEqual(["now", "G0"]);
  });

  test("a free permit nobody waits for is not locked", async () => {
    const world = permits({ free: slots(3), waiters: [] });
    expect(await world.grant()).toMatchObject({ dispatchIds: [], sawFree: true });
    expect(world.steps).toEqual(["now", "G0", "S1"]);
  });

  test("the statements run in the order the lock argument needs", async () => {
    const world = permits({ free: [4, 9], waiters: [inLine(1), inLine(2), inLine(3)] });
    const grant = await world.grant();
    expect(world.steps).toEqual(["now", "G0", "S1", "G1", "G2", "A1", "W1", "R1", "bind permits", "bind groups", ...APPEND]);
    expect([...world.bound]).toEqual([[4, uuid(1)], [9, uuid(2)]]);
    expect(grant.sawFree).toBe(false);
  });

  test("groups still running above a lowered limit count against it", async () => {
    const line = slots(4).map(index => inLine(index));
    const one = permits({ free: [1, 2, 3], waiters: line, runningAbove: 2 });
    expect((await one.grant({ max: 3 })).dispatchIds).toHaveLength(2);
    expect([...one.bound.keys()]).toEqual([1]);
    const full = permits({ free: [1, 2, 3], waiters: line, runningAbove: 5 });
    expect(await full.grant({ max: 3 })).toMatchObject({ dispatchIds: [], sawFree: false });
    expect(full.steps).toEqual(["now", "G0"]);
  });

  test("one arrival on an idle system locks one of 20 free permits, and wakes nobody", async () => {
    const world = permits({ free: slots(20), waiters: [] });
    expect(await world.grant({ self: arriving() })).toEqual({ now, selfDeadlineAt: deadline, dispatchIds: [], sawFree: true });
    expect(world.steps).toEqual(["now", "G0", "S1", "G1", "G2", "W1", "bind permits", "bind groups"]);
    expect(world.at("G1").values.at(-1)).toBe(1);
    // Each run is cut to the most places this call can fill.
    expect(world.at("S1").sql).toContain('line."position" <= ?::int');
    expect(world.at("S1").values.filter(value => typeof value === "number")).toEqual([1, MAX_GRANTS_PER_CALL]);
    expect([...world.bound]).toEqual([[1, uuid(0xff)]]);
    // One transaction writes the permit and the deadline that makes the group live.
    expect(world.at("bind groups").values).toEqual([deadline, now, [uuid(0xff)]]);
  });

  test("another waiter gets its watchdog and its wake, addressed by its driver's registration", async () => {
    const world = permits({ free: [1], waiters: [inLine(1, { generation: 3 })] });
    const { dispatchIds } = await world.grant();
    // `toMatchObject` accepts any date for a date, so each field is compared with `toEqual`.
    expect(world.appended.map(({ id, subjectId, generation, inputHash, dueAt, deadlineKind, observedDeadlineAt, wakeKind }) => {
      expect(dispatchIds).toContain(id as string);
      return { subjectId, generation, inputHash, dueAt, deadlineKind, observedDeadlineAt, wakeKind };
    })).toEqual([
      { subjectId: uuid(1), generation: 3, inputHash: "a".repeat(64), dueAt: deadline, deadlineKind: "operation", observedDeadlineAt: deadline, wakeKind: null },
      { subjectId: uuid(1), generation: 3, inputHash: "a".repeat(64), dueAt: now, deadlineKind: null, observedDeadlineAt: null, wakeKind: "capacity_granted" },
    ]);
    expect(dispatchIds).toHaveLength(2);
    expect(logs("render_capacity_granted")).toMatchObject([{ groupId: uuid(1), waitedMs: 59 * 60_000, round: 1 }]);
  });

  test("an arrival behind the line grants the waiters ahead of it and is refused", async () => {
    const world = permits({ free: [1], waiters: [inLine(1)] });
    const grant = await world.grant({ self: arriving() });
    expect(grant).toMatchObject({ selfDeadlineAt: null, sawFree: false });
    expect(grant.dispatchIds).toHaveLength(2);
    expect([...world.bound.values()]).toEqual([uuid(1)]);
  });

  test("an arrival its run's cut left out competes with its real age", async () => {
    // The table's line does not return it, as when its run has more waiters than there are free permits.
    const since = new Date(now.getTime() - 3 * 60 * 60_000);
    const world = permits({ free: [1], waiters: [inLine(1)] });
    expect((await world.grant({ self: arriving({ capacityWaitSince: since }) })).selfDeadlineAt).toEqual(deadline);
    expect(logs("render_capacity_granted")).toMatchObject([{ groupId: uuid(0xff), waitedMs: 3 * 60 * 60_000 }]);
  });

  test("a permit bound since the first read is not bound again, and the round repeats for another", async () => {
    const world = permits({ free: [1, 2], waiters: [], lostSlots: [1] });
    expect((await world.grant({ self: arriving() })).selfDeadlineAt).toEqual(deadline);
    expect(world.steps.filter(step => step === "G0")).toHaveLength(2);
    expect([...world.bound]).toEqual([[1, "another-group"], [2, uuid(0xff)]]);
  });

  test("a waiter another transaction holds is left out, and the next round reads past it", async () => {
    const world = permits({ free: [1], waiters: [inLine(1), inLine(2)], lockedWaiters: [uuid(1)] });
    expect((await world.grant()).sawFree).toBe(false);
    expect([...world.bound]).toEqual([[1, uuid(2)]]);
    const second = world.sql[world.steps.lastIndexOf("S1")]!;
    expect(second.values.find(Array.isArray)).toEqual([uuid(1)]);
    // The permit the first round verified is still held, so it is not locked twice.
    expect(world.steps.filter(step => step === "G1")).toHaveLength(1);
  });

  test("a waiter nothing could wake takes no permit and leaves the line", async () => {
    const world = permits({ free: [1], waiters: [inLine(1), inLine(2)], unregistered: [uuid(1)] });
    await world.grant();
    expect(world.cleared).toEqual([uuid(1)]);
    expect([...world.bound]).toEqual([[1, uuid(2)]]);
    expect(logs("render_waiter_unregistered")).toEqual([{ level: "error", message: "render_waiter_unregistered", groupId: uuid(1), generation: 1 }]);
    const alone = permits({ free: [1], waiters: [inLine(1)], unregistered: [uuid(1)] });
    expect(await alone.grant()).toMatchObject({ dispatchIds: [], sawFree: true });
    expect(alone.steps).not.toContain("bind permits");
  });

  test("three rounds at most", async () => {
    const line = slots(6).map(index => inLine(index));
    const world = permits({ free: [1], waiters: line, lockedWaiters: line.map(entry => entry.id) });
    expect(await world.grant()).toMatchObject({ dispatchIds: [], sawFree: true });
    expect(world.steps.filter(step => step === "G0")).toHaveLength(3);
    const losing = permits({ free: slots(5), waiters: [], lostSlots: slots(5) });
    expect(await losing.grant({ self: arriving() })).toMatchObject({ selfDeadlineAt: null, sawFree: true });
    expect(losing.steps.filter(step => step === "G0")).toHaveLength(3);
  });

  test("free permits that other grants hold are reported, not waited for", async () => {
    const world = permits({ free: [1, 2], waiters: [], lockedSlots: [1, 2] });
    expect(await world.grant({ self: arriving() })).toMatchObject({ selfDeadlineAt: null, sawFree: true });
    expect(world.steps).toEqual(["now", "G0", "S1", "G1"]);
  });

  test("eight grants cost the same statements as one, and a call stops at eight", async () => {
    const line = slots(12).map(index => inLine(index));
    const one = permits({ free: slots(1), waiters: line }), eight = permits({ free: slots(8), waiters: line }), more = permits({ free: slots(20), waiters: line });
    await one.grant();
    expect((await eight.grant()).dispatchIds).toHaveLength(16);
    expect(one.bound.size).toBe(1);
    expect(eight.bound.size).toBe(8);
    expect(eight.steps).toEqual(one.steps);
    expect((await more.grant()).sawFree).toBe(true);
    expect(more.bound.size).toBe(MAX_GRANTS_PER_CALL);
    expect(more.steps).toEqual(one.steps);
  });

  test("turns are read only when one Workspace waits in two runs, and the run served longest ago goes first", async () => {
    const shared = [inLine(1, { workspaceId: "w" }), inLine(2, { workspaceId: "w" })];
    const world = permits({ free: [1], waiters: shared });
    await world.grant();
    expect(world.steps).toEqual(["now", "G0", "S1", "G1", "G2", "A1", "turns", "W1", "R1", "bind permits", "bind groups", ...APPEND]);
    // The driver settles a group without a permit at a clock reading taken before it writes the deadline.
    expect(world.at("turns").sql.replace(/\s+/g, " ")).toContain('AND ("settledAt" IS NULL OR "settledAt" > "operationDeadlineAt" - ?::int * interval \'1 millisecond\')');
  });

  test("every lock a grant takes skips a locked row, and slots above the limit are out of reach", async () => {
    const world = permits({ free: [1], waiters: [inLine(1), inLine(2)] });
    await world.grant({ max: 7 });
    for (const statement of world.sql) if (/FOR (NO KEY )?UPDATE/.test(statement.sql)) expect(statement.sql).toContain("SKIP LOCKED");
    for (const step of ["G0", "G1"]) {
      expect(world.at(step).sql).toContain('p."slot" <= ?::int');
      expect(world.at(step).values).toContain(7);
    }
  });
});

describe("the sweep's permits", () => {
  /** A database whose permits hold `slots` rows, with the grant world behind `$transaction`. */
  function database(input: { kept: number; extra?: number; waiting: boolean[]; free?: number[]; waiters?: Waiting[] }) {
    const world = permits({ free: input.free ?? [], waiters: input.waiters ?? [] });
    const statements: Prisma.Sql[] = [], waiting = [...input.waiting];
    const raw = async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const statement = Prisma.sql(parts, ...values);
      statements.push(statement);
      if (statement.sql.includes('AS "kept"')) return [{ kept: input.kept, extra: input.extra ?? 0 }];
      if (statement.sql.includes("EXISTS (SELECT 1 FROM \"RenderGroup\"") && statement.sql.includes('AS "waiting"')) return [{ waiting: waiting.length > 1 ? waiting.shift() : waiting[0] }];
      if (statement.sql.includes('"slot" > ?::int FOR UPDATE')) return [{ slot: 21 }, { slot: 22 }];
      if (statement.sql.includes('INSERT INTO "RenderPermit"') || statement.sql.includes('DELETE FROM "RenderPermit"')) return 1;
      return (world.tx.$queryRaw as unknown as (...given: unknown[]) => Promise<unknown>)(parts, ...values);
    };
    const client = { ...world.tx, $queryRaw: raw, $executeRaw: raw } as unknown as PrismaClient;
    (client as unknown as { $transaction: unknown }).$transaction = (work: (tx: unknown) => unknown) => work({ ...client, $executeRaw: (first: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) =>
      "raw" in first ? raw(first, ...values) : (world.tx.$executeRaw as unknown as (statement: unknown) => unknown)(first),
      $queryRaw: (first: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => "raw" in first ? raw(first, ...values) : (world.tx.$queryRaw as unknown as (statement: unknown) => unknown)(first) });
    return { client, world, texts: () => statements.map(statement => statement.sql.replace(/\s+/g, " ").trim()) };
  }

  test("permits already the right number cost one read", async () => {
    const { client, texts } = database({ kept: 20, waiting: [false] });
    await resizeRenderPermits(client, 20);
    expect(texts()).toHaveLength(1);
  });

  test("a raised limit adds the missing slots, and a lowered one drops only slots whose group is done", async () => {
    const raised = database({ kept: 20, waiting: [false] });
    await resizeRenderPermits(raised.client, 40);
    expect(raised.texts()[1]).toStartWith('INSERT INTO "RenderPermit"');
    const lowered = database({ kept: 20, extra: 2, waiting: [false] });
    await resizeRenderPermits(lowered.client, 20);
    expect(lowered.texts()).toHaveLength(3);
    expect(lowered.texts()[1]).toEndWith("FOR UPDATE SKIP LOCKED");
    expect(lowered.texts()[2]).toContain("AND NOT EXISTS ( SELECT 1 FROM \"RenderGroup\" g WHERE g.\"id\" = p.\"groupId\"");
  });

  test("with nobody to grant it opens no transaction and asks for no successor", async () => {
    const { client, world } = database({ kept: 20, waiting: [false], free: slots(5) });
    expect(await sweepRenderPermits(client, { max: 20, deliver: async () => { throw new Error("nothing to deliver"); } })).toBe(false);
    expect(world.steps).toEqual([]);
  });

  test("it grants under the epoch lock until the line is empty, and delivers after each commit", async () => {
    const delivered: number[] = [];
    const { client, world } = database({ kept: 20, waiting: [true, true, false], free: slots(20), waiters: slots(10).map(index => inLine(index)) });
    expect(await sweepRenderPermits(client, { max: 20, deliver: async given => { delivered.push(given.length); } })).toBe(false);
    expect(delivered).toEqual([16, 4]);
    expect(world.bound.size).toBe(10);
    expect(world.steps.slice(0, 2)).toEqual(["epoch lock", "now"]);
  });

  test("a full system stops at one call and keeps the next sweep coming", async () => {
    const { client, world } = database({ kept: 20, waiting: [true], waiters: [inLine(1)] });
    expect(await sweepRenderPermits(client, { max: 20, deliver: async () => {} })).toBe(true);
    expect(world.steps).toEqual(["epoch lock", "now", "G0"]);
  });

  test("a waiter counts only under a grant's own conditions, so a restricted Workspace cannot keep sweeps alive", async () => {
    const { client, world, texts } = database({ kept: 20, waiting: [true, false], free: [1], waiters: [inLine(1)] });
    await sweepRenderPermits(client, { max: 20, deliver: async () => {} });
    const check = texts().find(text => text.includes('AS "waiting"'))!, line = world.at("S1").sql.replace(/\s+/g, " ");
    for (const condition of [`g."status" = 'queued' AND g."operationDeadlineAt" IS NULL AND g."capacityWaitSince" IS NOT NULL`,
      `workspace."status" = 'active' AND "project"."purgeStartedAt" IS NULL AND ("project"."expiresAt" IS NULL OR "project"."expiresAt" >`]) {
      expect(check).toContain(condition);
      expect(line).toContain(condition);
    }
  });
});

test("the permit limit is required, whole and positive", () => {
  expect(maxAdmittedRenderGroups({ RENDER_MAX_ADMITTED_GROUPS: "20" })).toBe(20);
  for (const value of [undefined, "", "0", "-1", "1.5", "many"]) expect(() => maxAdmittedRenderGroups({ RENDER_MAX_ADMITTED_GROUPS: value })).toThrow("render_configuration_invalid");
});

test("the immutability trigger lets a capacity wait change", () => {
  // A BEFORE UPDATE trigger compares the whole row, so a new mutable column must join its allowlist.
  const root = join(import.meta.dir, "../../db/prisma/migrations");
  const latest = readdirSync(root).sort().reverse().map(name => { try { return readFileSync(join(root, name, "migration.sql"), "utf8"); } catch { return ""; } })
    .find(sql => sql.includes("FUNCTION render_group_identity_immutable"));
  expect(latest?.match(/'capacityWaitSince'/g)).toHaveLength(2);
});
