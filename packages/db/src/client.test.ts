import { expect, spyOn, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { Debug, getLogs } from "@prisma/debug";
import {
  countingAdapterFactory,
  createDatabaseScope,
  DatabaseBusyError,
  databaseBusy,
  IsolateSlots,
  type DatabaseSlotPriority,
  databaseIsolateId,
  databaseStatementCount,
  getPrismaClient,
  releaseDatabaseClient,
  withDatabaseScope,
} from "./client";
import { emptyPgAdapter, recordingPgAdapter } from "./testing";

type Logged = { message?: string; isolate?: string; live?: number; priority?: string; waitedMs?: number; heldMs?: number; borrowed?: boolean; overdraft?: string; reason?: string; queued?: number };
function logged(calls: unknown[][], message: string): Logged[] {
  return calls.flatMap(([line]) => {
    if (typeof line !== "string") return [];
    try {
      const parsed = JSON.parse(line) as Logged;
      return parsed.message === message ? [parsed] : [];
    } catch { return []; }
  });
}

test("a request that does not use the database creates no client", async () => {
  let created = false;
  const scope = createDatabaseScope({
    createClient() {
      created = true;
      throw new Error("Static requests must not create a database client");
    },
  });
  const response = await withDatabaseScope(scope, () => Response.json({ ok: true }));
  expect(response.status).toBe(200);
  expect(created).toBe(false);
  expect(getPrismaClient()).toBeNull();
});

test("overlapping requests retain their own client across awaits and each releases it", async () => {
  const first = { identity: "first" } as unknown as import("@prisma/client").PrismaClient;
  const second = { identity: "second" } as unknown as import("@prisma/client").PrismaClient;
  const released: string[] = [];
  let releaseFirst!: () => void;
  const firstMayResume = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const requestOne = withDatabaseScope(createDatabaseScope({
    createClient: () => ({ client: first, dispose: async () => { released.push("first"); } }),
  }), async () => {
    expect(getPrismaClient()).toBe(first);
    await firstMayResume;
    expect(getPrismaClient()).toBe(first);
  });
  await withDatabaseScope(createDatabaseScope({
    createClient: () => ({ client: second, dispose: async () => { released.push("second"); } }),
  }), async () => {
    await Promise.resolve();
    expect(getPrismaClient()).toBe(second);
  });
  expect(getPrismaClient()).toBeNull();
  expect(released).toEqual(["second"]);
  releaseFirst();
  await requestOne;
  expect(released).toEqual(["second", "first"]);
});

test("failure closes its client and work retained after the handler cannot reuse it", async () => {
  let disposed = false;
  const failure = new Error("request failed");
  let delayedRead!: () => import("@prisma/client").PrismaClient | null;
  const scope = createDatabaseScope({
    createClient: () => ({
      client: {} as import("@prisma/client").PrismaClient,
      dispose: async () => { disposed = true; },
    }),
  });
  await expect(withDatabaseScope(scope, async () => {
    getPrismaClient();
    const { AsyncLocalStorage } = await import("node:async_hooks");
    delayedRead = AsyncLocalStorage.bind(getPrismaClient);
    throw failure;
  })).rejects.toBe(failure);
  expect(disposed).toBe(true);
  expect(delayedRead).toThrow("Database scope is closed");
  await expect(withDatabaseScope(scope, () => undefined)).rejects.toThrow("only run once");
  expect(getPrismaClient()).toBeNull();
});

test("a failing disposal neither replaces a successful result nor hides the original error", async () => {
  const failingScope = () => createDatabaseScope({
    createClient: () => ({ client: {} as unknown as import("@prisma/client").PrismaClient, dispose: async () => { throw new Error("pool already closed"); } }),
  });
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(await withDatabaseScope(failingScope(), async () => { getPrismaClient(); return "committed"; })).toBe("committed");
    await expect(withDatabaseScope(failingScope(), async () => { getPrismaClient(); throw new Error("the real failure"); })).rejects.toThrow("the real failure");
    expect(logged(warn.mock.calls, "database_scope_dispose_failed").length).toBe(2);
  } finally { warn.mockRestore(); }
});

test("releasing disposes the current client once, and the next read opens a fresh one", async () => {
  const events: string[] = [];
  let made = 0;
  const scope = createDatabaseScope({
    createClient: () => {
      const name = `client-${++made}`;
      events.push(`open ${name}`);
      return { client: { name } as unknown as import("@prisma/client").PrismaClient, dispose: async () => { events.push(`dispose ${name}`); } };
    },
  });
  await withDatabaseScope(scope, async () => {
    // Nothing open yet: releasing opens nothing.
    await releaseDatabaseClient();
    const first = getPrismaClient();
    await releaseDatabaseClient();
    await releaseDatabaseClient();
    const second = getPrismaClient();
    expect(second).not.toBe(first);
    expect(getPrismaClient()).toBe(second);
  });
  expect(events).toEqual(["open client-1", "dispose client-1", "open client-2", "dispose client-2"]);
  // Outside any scope it does nothing.
  await releaseDatabaseClient();
});

test("a failing release disposal is logged and leaves the scope usable", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  let made = 0;
  try {
    const scope = createDatabaseScope({ createClient: () => ({ client: { n: ++made } as unknown as import("@prisma/client").PrismaClient,
      dispose: async () => { throw new Error("pool already closed"); } }) });
    await withDatabaseScope(scope, async () => {
      getPrismaClient();
      await releaseDatabaseClient();
      expect(getPrismaClient()).toEqual({ n: 2 } as never);
    });
    expect(logged(warn.mock.calls, "database_scope_dispose_failed").length).toBe(2);
  } finally { warn.mockRestore(); }
});

test("scope end, mid-scope release and a failing disposal all clear Prisma's debug history", async () => {
  const debug = Debug("narriflow:test");
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    debug("x", { a: 1 });
    expect(getLogs()).not.toBe("");
    const fake = (dispose: () => Promise<void>) => createDatabaseScope({ createClient: () => ({ client: {} as never, dispose }) });
    expect(await withDatabaseScope(fake(async () => {}), async () => { getPrismaClient(); debug("during"); return "ran"; })).toBe("ran");
    expect(getLogs()).toBe("");

    await withDatabaseScope(fake(async () => {}), async () => {
      getPrismaClient();
      debug("before release");
      await releaseDatabaseClient();
      expect(getLogs()).toBe("");
    });

    debug("y");
    expect(await withDatabaseScope(fake(async () => { throw new Error("pool already closed"); }), async () => { getPrismaClient(); return "kept"; })).toBe("kept");
    expect(getLogs()).toBe("");
  } finally { warn.mockRestore(); }
});

test("a refused query's adapter error stays in the adapter's debug history until the scope ends", async () => {
  // Port 1 refuses at once; no server is involved. `getLogs` is imported exactly as client.ts imports `clearLogs`.
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    let during = "";
    await withDatabaseScope(createDatabaseScope({ connectionString: "postgresql://u:p@127.0.0.1:1/db?sslmode=disable", pool: { connectionTimeoutMillis: 2_000 } }), async () => {
      await expect(Promise.resolve().then(() => getPrismaClient()!.$queryRaw`SELECT 1`)).rejects.toThrow();
      during = getLogs();
    });
    expect(during).toContain("performIO");
    expect(getLogs()).toBe("");
  } finally { warn.mockRestore(); }
});

function gated(slots: IsolateSlots, priority?: DatabaseSlotPriority, adapter = emptyPgAdapter()) {
  return createDatabaseScope({ adapter, slots, ...(priority ? { priority } : {}) });
}
const query = () => getPrismaClient()!.$queryRaw`SELECT 1`;
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** Logs are captured; Prisma's own `prisma:error` lines are silenced. */
async function quietly<T>(run: (lines: () => unknown[][]) => Promise<T>): Promise<T> {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const error = spyOn(console, "error").mockImplementation(() => {});
  try { return await run(() => warn.mock.calls); } finally { warn.mockRestore(); error.mockRestore(); }
}

/** A fake clock whose sleeps resolve only when time advances, in the order they were made. Sleeps and
 * clock reads inside `as(name, …)` belong to that waiter: `kill` drops its sleeps, as an ended
 * invocation's timers never fire; `stall` delays its pending poll, as a busy invocation resumes late;
 * `lag` makes its clock read behind, as Workers clocks differ between invocations. */
function fakeTime() {
  let now = 0;
  const owner = new AsyncLocalStorage<string>();
  const pending = new Set<{ at: number; who: string | undefined; resolve: () => void }>();
  const lags = new Map<string, number>();
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  return {
    clock: () => now - (lags.get(owner.getStore() ?? "") ?? 0),
    lag(who: string, ms: number) { lags.set(who, ms); },
    sleep: (ms: number) => new Promise<void>((resolve) => { pending.add({ at: now + ms, who: owner.getStore(), resolve }); }),
    as: <T>(who: string, run: () => T) => owner.run(who, run),
    kill(who?: string) { for (const sleeper of [...pending]) if (who === undefined || sleeper.who === who) pending.delete(sleeper); },
    stall(who: string, until: number) { for (const sleeper of pending) if (sleeper.who === who) sleeper.at = until; },
    /** Advances in steps of at most 25 ms, letting woken waiters run between steps. */
    async advance(ms: number) {
      const end = now + ms;
      await flush();
      while (now < end) {
        // With nobody sleeping, nothing can happen until the end.
        now = pending.size ? Math.min(end, now + 25) : end;
        for (const sleeper of [...pending]) if (sleeper.at <= now) { pending.delete(sleeper); sleeper.resolve(); }
        await flush();
      }
    },
  };
}
const fakeSlots = (time: ReturnType<typeof fakeTime>, capacity = 1) => new IsolateSlots({ capacity, clock: time.clock, sleep: time.sleep });
const outcome = (promise: Promise<unknown>) => promise.then(() => "granted", (error: unknown) => error);

test("a real Prisma client waits for a Database Slot inside its first query, and one permit covers its transactions and reconnects", async () => {
  await quietly(async (calls) => {
    const slots = new IsolateSlots({ capacity: 1, waitMs: { request: 1_000, background: 1_000 } });
    const events: string[] = [];
    const firstMayEnd = deferred();
    const first = withDatabaseScope(gated(slots), async () => {
      await query();
      events.push("first queried");
      await firstMayEnd.promise;
    });
    await settled();
    expect(slots.live).toBe(1);
    const second = withDatabaseScope(gated(slots), async () => {
      await query();
      events.push("second queried");
      expect(slots.live).toBe(1);
      await getPrismaClient()!.$transaction(async (tx) => { await tx.$queryRaw`SELECT 2`; });
      await getPrismaClient()!.$transaction([getPrismaClient()!.$queryRaw`SELECT 3`]);
      await query();
      expect(slots.live).toBe(1);
    });
    await settled();
    expect(events).toEqual(["first queried"]);
    expect(slots.queued).toBe(1);
    firstMayEnd.resolve();
    await first;
    events.push("first ended");
    await second;
    expect(events).toEqual(["first queried", "first ended", "second queried"]);
    expect(slots.live).toBe(0);
    expect(logged(calls(), "db_client_open").length).toBe(2);
    expect(logged(calls(), "db_client_close").length).toBe(2);
  });
});

test("a timed-out wait reaches the caller as a busy error through Prisma, and the same client reconnects once a slot frees", async () => {
  await quietly(async (calls) => {
    const slots = new IsolateSlots({ capacity: 1, waitMs: { request: 20, background: 20 } });
    const holderMayEnd = deferred();
    const holder = withDatabaseScope(gated(slots), async () => { await query(); await holderMayEnd.promise; });
    await settled();
    await withDatabaseScope(gated(slots, "request"), async () => {
      const failure = await query().then(() => undefined, (error: unknown) => error);
      expect(failure).toBeInstanceOf(DatabaseBusyError);
      expect(databaseBusy(failure)).toBe(true);
      expect(slots.live).toBe(1);
      holderMayEnd.resolve();
      await holder;
      await query();
      expect(slots.live).toBe(1);
    });
    expect(slots.live).toBe(0);
    expect(logged(calls(), "db_slot_timeout")).toMatchObject([{ priority: "request", queued: 0, live: 1 }]);
    expect(logged(calls(), "db_client_open").map((line) => line.live)).toEqual([1, 1]);
  });
});

test("slots serve the request class first, then arrival order", async () => {
  const time = fakeTime();
  const slots = fakeSlots(time);
  const order: string[] = [];
  const held = await slots.acquire("background");
  const waiting = (["background-1", "background-2", "request-1", "request-2"] as const).map((name) =>
    slots.acquire(name.startsWith("request") ? "request" : "background").then((permit) => { order.push(name); slots.release(permit); }));
  expect(slots.queued).toBe(4);
  slots.release(held);
  await time.advance(200);
  await Promise.all(waiting);
  expect(order).toEqual(["request-1", "request-2", "background-1", "background-2"]);
  expect(slots.live).toBe(0);
});

test("a waiter refuses itself when its wait runs out, leaves the queue, and release is idempotent", async () => {
  await quietly(async (calls) => {
    const time = fakeTime();
    const slots = fakeSlots(time);
    const held = await slots.acquire("background");
    const request = outcome(slots.acquire("request"));
    const background = outcome(slots.acquire("background"));
    await time.advance(4_000);
    expect(await request).toMatchObject({ name: "DatabaseBusyError", priority: "request", waitedMs: 4_000 });
    expect(slots.queued).toBe(1);
    await time.advance(4_000);
    expect(await background).toMatchObject({ priority: "background", waitedMs: 8_000 });
    expect(logged(calls(), "db_slot_timeout")).toMatchObject([{ priority: "request", waitedMs: 4_000, queued: 1 }, { priority: "background", waitedMs: 8_000, queued: 0 }]);
    slots.release(held);
    slots.release(held);
    expect(slots.live).toBe(0);
    expect(slots.queued).toBe(0);
    const next = await slots.acquire("background");
    expect(slots.live).toBe(1);
    slots.release(next);
  });
});

test("a waiter whose invocation ended is pruned and never takes a slot; the live waiter behind it does", async () => {
  await quietly(async () => {
    const time = fakeTime();
    const slots = fakeSlots(time);
    const held = await slots.acquire("background");
    void outcome(slots.acquire("request"));
    await time.advance(25);
    time.kill();
    const live = slots.acquire("background");
    expect(slots.queued).toBe(2);
    await time.advance(1_100);
    expect(slots.queued).toBe(1);
    slots.release(held);
    await time.advance(50);
    const permit = await live;
    expect(slots.live).toBe(1);
    slots.release(permit);
    expect(slots.live).toBe(0);
  });
});

test("ended waiters do not pile up while every slot stays held", async () => {
  await quietly(async () => {
    const time = fakeTime();
    const slots = fakeSlots(time);
    const held = await slots.acquire("background");
    for (let index = 0; index < 50; index++) void outcome(slots.acquire("request"));
    time.kill();
    expect(slots.queued).toBe(50);
    const live = outcome(slots.acquire("background"));
    await time.advance(1_100);
    expect(slots.queued).toBe(1);
    await time.advance(8_000);
    expect(await live).toMatchObject({ name: "DatabaseBusyError" });
    expect(slots.queued).toBe(0);
    slots.release(held);
  });
});

test("a waiter never takes a slot after its deadline, even one that frees at its last poll", async () => {
  await quietly(async () => {
    const time = fakeTime();
    const slots = fakeSlots(time);
    const held = await slots.acquire("background");
    const request = outcome(slots.acquire("request"));
    await time.advance(3_990);
    slots.release(held);
    await time.advance(10);
    expect(await request).toMatchObject({ name: "DatabaseBusyError", waitedMs: 4_000 });
    expect(slots.live).toBe(0);
  });
});

test("an expired head whose invocation ended does not keep a live waiter behind it from a free slot", async () => {
  await quietly(async () => {
    const time = fakeTime();
    const slots = fakeSlots(time);
    const held = await slots.acquire("background");
    void outcome(time.as("ended", () => slots.acquire("request")));
    await time.advance(25);
    const live = outcome(time.as("live", () => slots.acquire("request")));
    await time.advance(3_950);
    time.kill("ended");
    slots.release(held);
    await time.advance(25);
    expect(await live).toBe("granted");
  });
});

test("a live waiter pruned while slow to resume rejoins at its original place", async () => {
  await quietly(async () => {
    const time = fakeTime();
    const slots = fakeSlots(time);
    const held = await slots.acquire("background");
    const order: string[] = [];
    const first = time.as("first", () => slots.acquire("request")).then((permit) => { order.push("first"); return permit; });
    const second = time.as("second", () => slots.acquire("request")).then((permit) => { order.push("second"); return permit; });
    time.stall("first", 600);
    await time.advance(500);
    expect(slots.queued).toBe(1);
    await time.advance(100);
    expect(slots.queued).toBe(2);
    slots.release(held);
    await time.advance(25);
    expect(order).toEqual(["first"]);
    slots.release(await first);
    await time.advance(25);
    slots.release(await second);
    expect(order).toEqual(["first", "second"]);
  });
});

test("a stalled waiter keeps its own slot free but does not idle the others", async () => {
  const time = fakeTime();
  const slots = fakeSlots(time, 3);
  const holders = [await slots.acquire("background"), await slots.acquire("background"), await slots.acquire("background")];
  void time.as("stalled", () => slots.acquire("request"));
  const step = time.as("step", () => slots.acquire("background"));
  time.stall("stalled", 10_000);
  slots.release(holders[0]!);
  slots.release(holders[1]!);
  await time.advance(25);
  slots.release(await step);
  expect(slots.live).toBe(1);
  slots.release(holders[2]!);
});

test("a waiter whose clock lags behind a peer's refuses itself at the deadline the isolate has seen", async () => {
  await quietly(async () => {
    const time = fakeTime();
    const slots = fakeSlots(time);
    const held = await slots.acquire("background");
    const step = outcome(time.as("step", () => slots.acquire("background")));
    const lagging = outcome(time.as("lagging", () => slots.acquire("request")));
    time.lag("lagging", 40);
    await time.advance(4_000);
    slots.release(held);
    await time.advance(25);
    expect(await lagging).toBeInstanceOf(DatabaseBusyError);
    expect(await step).toBe("granted");
  });
});

test("a labelled set prefixes its own log lines", async () => {
  await quietly(async (calls) => {
    const time = fakeTime();
    const slots = new IsolateSlots({ label: "selection_decode", capacity: 1, reclaimMs: 9_000, clock: time.clock, sleep: time.sleep });
    await slots.acquire("background");
    const refused = outcome(slots.acquire("background"));
    await time.advance(8_000);
    expect(await refused).toBeInstanceOf(DatabaseBusyError);
    await time.advance(1_000);
    await slots.acquire("background");
    expect(logged(calls(), "selection_decode_timeout")).toHaveLength(1);
    expect(logged(calls(), "selection_decode_reclaimed")).toHaveLength(1);
    expect(logged(calls(), "db_slot_timeout")).toEqual([]);
    expect(logged(calls(), "db_slot_reclaimed")).toEqual([]);
  });
});

test("a permit held 150 s is reclaimed only when another scope would wait, and its late release changes nothing", async () => {
  await quietly(async (calls) => {
    const time = fakeTime();
    const slots = fakeSlots(time);
    const leaked = await slots.acquire("background");
    await time.advance(100_000);
    const early = outcome(slots.acquire("background"));
    await time.advance(8_000);
    expect(await early).toBeInstanceOf(DatabaseBusyError);
    expect(logged(calls(), "db_slot_reclaimed")).toEqual([]);
    await time.advance(42_000);
    const next = await slots.acquire("request");
    expect(logged(calls(), "db_slot_reclaimed")).toMatchObject([{ live: 0 }]);
    expect(slots.live).toBe(1);
    expect(slots.holds(leaked)).toBe(false);
    slots.release(leaked);
    expect(slots.live).toBe(1);
    slots.release(next);
    expect(slots.live).toBe(0);
  });
});

test("a connect failure after the grant keeps the one permit until scope end, and a disconnect and reconnect takes no second", async () => {
  await quietly(async (calls) => {
    const slots = new IsolateSlots({ capacity: 1, waitMs: { request: 1_000, background: 1_000 } });
    const base = emptyPgAdapter();
    let connects = 0;
    const flaky = { provider: base.provider, adapterName: base.adapterName, connect: async () => {
      connects += 1;
      if (connects === 1) throw new Error("connect refused");
      return base.connect();
    } };
    await withDatabaseScope(gated(slots, "background", flaky), async () => {
      const first = await query().then(() => "ok", (error: unknown) => error);
      expect(slots.live).toBe(1);
      if (first !== "ok") await query();
      await getPrismaClient()!.$disconnect();
      await query();
      expect(slots.live).toBe(1);
    });
    expect(connects).toBeGreaterThanOrEqual(3);
    expect(slots.live).toBe(0);
    expect(logged(calls(), "db_client_open").length).toBe(1);
    expect(logged(calls(), "db_client_close").length).toBe(1);
  });
});

test("a scope that never queries takes no slot", async () => {
  await quietly(async (calls) => {
    const slots = new IsolateSlots({ capacity: 1 });
    await withDatabaseScope(gated(slots), async () => { getPrismaClient(); await settled(); });
    expect(slots.live).toBe(0);
    expect(logged(calls(), "db_client_open")).toEqual([]);
  });
});

test("a scope nested in one that holds a slot borrows instead of waiting; a sibling still waits", async () => {
  await quietly(async (calls) => {
    const slots = new IsolateSlots({ capacity: 1, waitMs: { request: 1_000, background: 1_000 } });
    const outerMayEnd = deferred();
    let nestedDone = false;
    const outer = withDatabaseScope(gated(slots, "request"), async () => {
      await query();
      await withDatabaseScope(gated(slots, "request"), async () => { await query(); expect(slots.live).toBe(2); });
      nestedDone = true;
      await outerMayEnd.promise;
    });
    while (!nestedDone) await settled();
    let siblingDone = false;
    const sibling = withDatabaseScope(gated(slots, "request"), async () => { await query(); siblingDone = true; });
    await settled();
    expect(siblingDone).toBe(false);
    outerMayEnd.resolve();
    await Promise.all([outer, sibling]);
    expect(slots.live).toBe(0);
    expect(logged(calls(), "db_client_overdraft")).toMatchObject([{ reason: "nested", live: 2 }]);
    const opens = logged(calls(), "db_client_open");
    expect(opens).toMatchObject([{ live: 1 }, { live: 2, borrowed: true, overdraft: "nested" }, { live: 1 }]);
    expect(opens[2]!.borrowed).toBeUndefined();
  });
});

test("a scope opened from the context of a closed scope waits like a top-level scope", async () => {
  await quietly(async () => {
    const slots = new IsolateSlots({ capacity: 1, waitMs: { request: 20, background: 20 } });
    let later!: () => Promise<unknown>;
    await withDatabaseScope(gated(slots), async () => {
      await query();
      later = AsyncLocalStorage.bind(() => withDatabaseScope(gated(slots), query));
    });
    const holderMayEnd = deferred();
    const holder = withDatabaseScope(gated(slots), async () => { await query(); await holderMayEnd.promise; });
    await settled();
    const failure = await later().then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(DatabaseBusyError);
    holderMayEnd.resolve();
    await holder;
    expect(slots.live).toBe(0);
  });
});

test("reading the client again after release waits out its budget, then takes a slot over the cap", async () => {
  await quietly(async (calls) => {
    const slots = new IsolateSlots({ capacity: 1, waitMs: { request: 20, background: 20 } });
    const otherMayEnd = deferred();
    let other!: Promise<unknown>;
    await withDatabaseScope(gated(slots), async () => {
      await query();
      await releaseDatabaseClient();
      expect(slots.live).toBe(0);
      other = withDatabaseScope(createDatabaseScope({ adapter: emptyPgAdapter(), slots }), async () => { await query(); await otherMayEnd.promise; });
      await settled();
      expect(slots.live).toBe(1);
      await query();
      expect(slots.live).toBe(2);
    });
    otherMayEnd.resolve();
    await other;
    expect(slots.live).toBe(0);
    expect(logged(calls(), "db_client_overdraft")).toMatchObject([{ reason: "reopen", live: 2 }]);
    expect(logged(calls(), "db_client_close").length).toBe(3);
  });
});

test("a reopen that a slot frees for in time takes it with no overdraft", async () => {
  await quietly(async (calls) => {
    const slots = new IsolateSlots({ capacity: 1, waitMs: { request: 1_000, background: 1_000 } });
    const otherMayEnd = deferred();
    let other!: Promise<unknown>;
    await withDatabaseScope(gated(slots), async () => {
      await query();
      await releaseDatabaseClient();
      other = withDatabaseScope(gated(slots), async () => { await query(); await otherMayEnd.promise; });
      await settled();
      const reopened = query().then(() => undefined); // a Prisma query runs only once awaited
      for (let tries = 0; tries < 100 && slots.queued === 0 && slots.live === 1; tries++) await settled();
      expect(slots.queued).toBe(1);
      expect(slots.live).toBe(1);
      otherMayEnd.resolve();
      await other;
      await reopened;
      expect(slots.live).toBe(1);
    });
    expect(logged(calls(), "db_client_overdraft")).toEqual([]);
    expect(slots.live).toBe(0);
  });
});

test("a waiter pruned as stale and resuming on a lagging clock still refuses at the isolate's deadline", async () => {
  await quietly(async () => {
    const time = fakeTime();
    const slots = fakeSlots(time);
    const held = await slots.acquire("background");
    const request = outcome(time.as("request", () => slots.acquire("request")));
    const step = outcome(time.as("step", () => slots.acquire("background")));
    await time.advance(3_700);
    time.stall("request", 4_010);
    time.lag("request", 285);
    await time.advance(300);
    expect(slots.queued).toBe(1);
    slots.release(held);
    await time.advance(25);
    expect(await request).toBeInstanceOf(DatabaseBusyError);
    expect(await step).toBe("granted");
  });
});

test("cron queues for a full gate and takes a slot that frees in time, with no overdraft", async () => {
  await quietly(async (calls) => {
    const slots = new IsolateSlots({ capacity: 1, waitMs: { request: 1_000, background: 1_000 } });
    const holderMayEnd = deferred();
    const holder = withDatabaseScope(gated(slots), async () => { await query(); await holderMayEnd.promise; });
    await settled();
    const cron = withDatabaseScope(gated(slots, "cron"), query);
    for (let tries = 0; tries < 100 && slots.queued === 0 && slots.live === 1; tries++) await settled();
    expect(slots.queued).toBe(1);
    expect(slots.live).toBe(1);
    holderMayEnd.resolve();
    await holder;
    await cron;
    expect(logged(calls(), "db_client_overdraft")).toEqual([]);
    expect(slots.live).toBe(0);
  });
});

test("cron waits out its budget, then takes a slot over the cap instead of failing", async () => {
  await quietly(async (calls) => {
    const slots = new IsolateSlots({ capacity: 1, waitMs: { request: 20, background: 20 } });
    const holderMayEnd = deferred();
    const holder = withDatabaseScope(gated(slots), async () => { await query(); await holderMayEnd.promise; });
    await settled();
    await withDatabaseScope(gated(slots, "cron"), query);
    holderMayEnd.resolve();
    await holder;
    expect(logged(calls(), "db_client_overdraft")).toMatchObject([{ reason: "cron", live: 2, priority: "cron" }]);
    expect(slots.live).toBe(0);
  });
});

test("the slot comes back only after disposal settles, also when disposal fails", async () => {
  await quietly(async (calls) => {
    const slots = new IsolateSlots({ capacity: 1 });
    const real = emptyPgAdapter();
    let failDispose!: (error: Error) => void;
    const disposing = new Promise<void>((_resolve, reject) => { failDispose = reject; });
    const adapter = {
      provider: real.provider,
      adapterName: real.adapterName,
      connect: async () => Object.assign(await real.connect(), { dispose: () => disposing }),
    };
    const ended = withDatabaseScope(createDatabaseScope({ adapter, slots }), query);
    while (logged(calls(), "db_client_open").length === 0) await settled();
    await settled();
    expect(slots.live).toBe(1);
    failDispose(new Error("pool already closed"));
    await ended;
    expect(slots.live).toBe(0);
    expect(logged(calls(), "database_scope_dispose_failed").length).toBe(1);
    expect(logged(calls(), "db_client_close")).toMatchObject([{ live: 0 }]);
    expect(typeof logged(calls(), "db_client_close")[0]!.heldMs).toBe("number");
  });
});

test("every client open and close logs this isolate's id and live count", async () => {
  await quietly(async (calls) => {
    const slots = new IsolateSlots();
    await withDatabaseScope(gated(slots, "request"), query);
    const [open] = logged(calls(), "db_client_open");
    const [close] = logged(calls(), "db_client_close");
    expect(open).toMatchObject({ isolate: databaseIsolateId(), live: 1, priority: "request" });
    expect(typeof open!.waitedMs).toBe("number");
    expect(close).toMatchObject({ isolate: databaseIsolateId(), live: 0, priority: "request" });
    expect(databaseIsolateId()).toMatch(/^[0-9a-f]{8}$/);
  });
});

test("injected client resources take no slot and log nothing", async () => {
  await quietly(async (calls) => {
    const slots = new IsolateSlots({ capacity: 0 });
    await withDatabaseScope(createDatabaseScope({ createClient: () => ({ client: {} as never, dispose: async () => {} }) }), () => { getPrismaClient(); });
    expect(slots.live).toBe(0);
    expect(logged(calls(), "db_client_open")).toEqual([]);
  });
});

test("databaseBusy recognizes a slot timeout however it is wrapped, and nothing else", () => {
  expect(databaseBusy(new DatabaseBusyError("request", 4_000))).toBe(true);
  expect(databaseBusy(new Error("wrapped", { cause: new DatabaseBusyError("background", 8_000) }))).toBe(true);
  expect(databaseBusy({ code: "P2010", meta: { driverAdapterError: { cause: new DatabaseBusyError("request", 4_000) } } })).toBe(true);
  expect(databaseBusy({ code: "55P03" })).toBe(false);
  expect(databaseBusy({ code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "40001" } } } })).toBe(false);
  expect(databaseBusy(new Error("database_unavailable"))).toBe(false);
  expect(databaseBusy(null)).toBe(false);
});

test("importing the client module makes no isolate id; the first client does, and later clients reuse it", () => {
  // A fresh process: workerd's crypto.randomUUID() fails at module load, so the import must not call it.
  const script = `
    let calls = 0;
    const original = crypto.randomUUID.bind(crypto);
    crypto.randomUUID = () => { calls += 1; return original(); };
    const lines = [];
    console.warn = (line) => lines.push(JSON.parse(line));
    const client = await import(${JSON.stringify(new URL("./client.ts", import.meta.url).pathname)});
    const afterImport = calls;
    const { emptyPgAdapter } = await import(${JSON.stringify(new URL("./testing.ts", import.meta.url).pathname)});
    const scope = () => client.createDatabaseScope({ adapter: emptyPgAdapter() });
    await client.withDatabaseScope(scope(), () => client.getPrismaClient().$queryRaw\`SELECT 1\`);
    await client.withDatabaseScope(scope(), () => client.getPrismaClient().$queryRaw\`SELECT 1\`);
    const opens = lines.filter((line) => line.message === "db_client_open");
    process.stdout.write(JSON.stringify({ afterImport, calls, isolates: opens.map((line) => line.isolate) }));
  `;
  const result = Bun.spawnSync([process.execPath, "-e", script], { cwd: new URL("..", import.meta.url).pathname });
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
  const { afterImport, calls, isolates } = JSON.parse(result.stdout.toString()) as { afterImport: number; calls: number; isolates: string[] };
  expect(afterImport).toBe(0);
  expect(calls).toBe(1);
  expect(isolates.length).toBe(2);
  expect(isolates[0]).toBe(isolates[1]);
});

test("a scope counts exactly the statements its clients send to PostgreSQL", async () => {
  await quietly(async () => {
    const outer = recordingPgAdapter();
    const scope = createDatabaseScope({ adapter: outer.adapter, slots: new IsolateSlots({ capacity: 2 }) });
    let nestedCount = -1;
    const nested = recordingPgAdapter();
    const counted = await withDatabaseScope(scope, async () => {
      await query();
      await getPrismaClient()!.$transaction(async (tx) => { await tx.$queryRaw`SELECT 1`; await tx.$executeRaw`SELECT 2`; });
      await getPrismaClient()!.$transaction(async (tx) => { await tx.$queryRaw`SELECT 3`; }, { isolationLevel: "Serializable" });
      await expect(getPrismaClient()!.$transaction(async (tx) => { await tx.$queryRaw`SELECT 4`; throw new Error("roll back"); })).rejects.toThrow("roll back");
      // Releasing keeps the count; the reopened client adds to it.
      await releaseDatabaseClient();
      await query();
      await withDatabaseScope(createDatabaseScope({ adapter: nested.adapter, slots: new IsolateSlots({ capacity: 2 }) }), async () => {
        await query();
        nestedCount = databaseStatementCount()!;
      });
      return databaseStatementCount();
    });
    expect(outer.sent.some((sql) => sql === "BEGIN")).toBe(true);
    expect(outer.sent).toContain("COMMIT");
    expect(outer.sent).toContain("ROLLBACK");
    expect(outer.sent.some((sql) => sql.startsWith("SET TRANSACTION ISOLATION LEVEL"))).toBe(true);
    expect(nestedCount).toBe(nested.sent.length);
    expect(counted).toBe(outer.sent.length + nested.sent.length);
    expect(scope.statements).toBe(counted!);
  });
  expect(databaseStatementCount()).toBeUndefined();
});

test("scopes sharing one adapter factory each count only their own statements", async () => {
  await quietly(async () => {
    const shared = recordingPgAdapter();
    const first = createDatabaseScope({ adapter: shared.adapter, slots: new IsolateSlots({ capacity: 2 }) });
    await withDatabaseScope(first, async () => { await query(); await query(); });
    const firstSent = shared.sent.length;
    const second = createDatabaseScope({ adapter: shared.adapter, slots: new IsolateSlots({ capacity: 2 }) });
    await withDatabaseScope(second, async () => { await query(); });
    expect(first.statements).toBe(firstSent);
    expect(second.statements).toBe(shared.sent.length - firstSent);
    expect(second.statements).toBe(1);
  });
});

test("a transaction whose connection checkout fails counts nothing it did not send", async () => {
  await quietly(async () => {
    const refused = recordingPgAdapter({ refuseConnections: true });
    const scope = createDatabaseScope({ adapter: refused.adapter, slots: new IsolateSlots({ capacity: 2 }) });
    await withDatabaseScope(scope, async () => {
      await expect(getPrismaClient()!.$transaction(async (tx) => { await tx.$queryRaw`SELECT 1`; }, { isolationLevel: "Serializable" })).rejects.toThrow();
    });
    expect(refused.sent).toEqual([]);
    expect(scope.statements).toBe(0);
  });
});

test("savepoints are counted as the adapter sends them", async () => {
  const recorded = recordingPgAdapter();
  let statements = 0;
  const adapter = await countingAdapterFactory(recorded.adapter, () => { statements++; }).connect();
  const transaction = await adapter.startTransaction();
  await transaction.createSavepoint("one");
  await transaction.rollbackToSavepoint("one");
  await transaction.releaseSavepoint("one");
  await transaction.executeRaw({ sql: "COMMIT", args: [], argTypes: [] });
  await transaction.commit();
  expect(recorded.sent).toEqual(["BEGIN", "SAVEPOINT one", "ROLLBACK TO SAVEPOINT one", "RELEASE SAVEPOINT one", "COMMIT"]);
  expect(statements).toBe(recorded.sent.length);
  await adapter.dispose();
});

test("a transaction lasts from sending BEGIN to the answer to COMMIT or ROLLBACK; a savepoint does not end it", async () => {
  const recorded = recordingPgAdapter();
  let now = 0;
  const measured: number[] = [];
  const adapter = await countingAdapterFactory(recorded.adapter, () => {}, (ms) => { measured.push(ms); }, () => now).connect();
  const committed = await adapter.startTransaction();
  now = 5;
  await committed.createSavepoint("one");
  await committed.rollbackToSavepoint("one");
  now = 12;
  await committed.executeRaw({ sql: "COMMIT", args: [], argTypes: [] });
  await committed.commit();
  now = 20;
  const rolledBack = await adapter.startTransaction();
  now = 27;
  await rolledBack.executeRaw({ sql: "ROLLBACK", args: [], argTypes: [] });
  await rolledBack.rollback();
  expect(measured).toEqual([12, 7]);
  await adapter.dispose();
});

test("a scope measures its transactions and its wait for a slot, with those of scopes nested in it", async () => {
  await quietly(async () => {
    // Another holder keeps the only slot for 100 ms of the slots' clock.
    let now = 0;
    const slots: IsolateSlots = new IsolateSlots({ capacity: 1, clock: () => now,
      sleep: async (ms) => { now += ms; if (now >= 100) slots.release(holder); } });
    const holder = slots.take();
    const outer = createDatabaseScope({ adapter: recordingPgAdapter().adapter, slots });
    let nested: ReturnType<typeof createDatabaseScope> | undefined;
    await withDatabaseScope(outer, async () => {
      await getPrismaClient()!.$transaction(async (tx) => { await tx.$queryRaw`SELECT 1`; });
      await expect(getPrismaClient()!.$transaction(async (tx) => { await tx.$queryRaw`SELECT 2`; throw new Error("roll back"); })).rejects.toThrow("roll back");
      nested = createDatabaseScope({ adapter: recordingPgAdapter().adapter, slots });
      await withDatabaseScope(nested, () => getPrismaClient()!.$transaction(async (tx) => { await tx.$queryRaw`SELECT 3`; }));
    });
    expect(outer.timing.transactions).toBe(3);
    expect(outer.timing.transactionMs).toBeGreaterThanOrEqual(0);
    expect(outer.timing.slotWaitMs).toBe(100);
    // The nested scope borrowed its parent's slot without waiting.
    expect(nested!.timing).toMatchObject({ transactions: 1, slotWaitMs: 0 });
  });
});

test("a scope whose wait for a slot is refused still records that wait", async () => {
  await quietly(async () => {
    // Another holder keeps the only slot; the request's wait runs out.
    let now = 0;
    const slots: IsolateSlots = new IsolateSlots({ capacity: 1, clock: () => now, sleep: async (ms) => { now += ms; } });
    slots.take();
    const scope = createDatabaseScope({ adapter: recordingPgAdapter().adapter, slots });
    await expect(withDatabaseScope(scope, () => getPrismaClient()!.$queryRaw`SELECT 1`)).rejects.toMatchObject({ name: "DatabaseBusyError" });
    expect(scope.timing.slotWaitMs).toBeGreaterThan(0);
  });
});

test("optional work never reclaims a long-lived permit; only authoritative acquisition at capacity does", () => {
  let now = 0;
  const slots = new IsolateSlots({ capacity: 3, reclaimMs: 1_000, clock: () => now });
  const longLived = slots.take();
  now = 5_000;
  slots.take();
  expect(slots.spare()).toBeNull();
  expect(slots.holds(longLived)).toBe(true);
  expect(slots.live).toBe(2);
});

test("a detached scope never borrows from the scope that started it, never waits, and always leaves one slot free", async () => {
  await quietly(async (calls) => {
    const slots = new IsolateSlots({ capacity: 3, waitMs: { request: 1_000, background: 1_000 } });
    const detached = () => createDatabaseScope({ adapter: emptyPgAdapter(), slots, detached: true });
    const holdersMayEnd = deferred();
    const holders: Promise<unknown>[] = [];
    let refusedAt = 0;
    await withDatabaseScope(gated(slots, "request"), async () => {
      await query();
      // Opened inside a scope that holds a slot: it still takes its own, or none.
      holders.push(withDatabaseScope(detached(), async () => { await query(); await holdersMayEnd.promise; }));
      while (slots.live < 2) await settled();
      const startedAt = performance.now();
      const failure = await withDatabaseScope(detached(), query).then(() => undefined, (error: unknown) => error);
      refusedAt = performance.now() - startedAt;
      expect(failure).toSatisfy(databaseBusy);
      expect(slots.live).toBe(2);
    });
    expect(refusedAt).toBeLessThan(200);
    // With the request gone, one more fits, then the last slot stays for authoritative work.
    holders.push(withDatabaseScope(detached(), async () => { await query(); await holdersMayEnd.promise; }));
    while (slots.live < 2) await settled();
    expect(await withDatabaseScope(detached(), query).then(() => "admitted", () => "refused")).toBe("refused");
    await withDatabaseScope(gated(slots, "request"), async () => { await query(); expect(slots.live).toBe(3); });
    holdersMayEnd.resolve();
    await Promise.all(holders);
    expect(slots.live).toBe(0);
    expect(logged(calls(), "db_client_overdraft")).toEqual([]);
    expect(logged(calls(), "db_client_skipped")).toHaveLength(2);
  });
});
