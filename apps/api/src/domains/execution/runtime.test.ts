import { expect, spyOn, test } from "bun:test";
import { createDatabaseScope, getPrismaClient, IsolateSlots, withDatabaseScope } from "@narriflow/db/client";
import { emptyPgAdapter } from "@narriflow/db/testing";
import type { ApiWorkerBindings } from "../../worker-bindings";
import { executorWakeDelivery } from "./runtime";

const query = () => getPrismaClient()!.$queryRaw`SELECT 1`;

test("background wakes go to waitUntil in detached scopes that never take the slot authoritative commands need", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    const slots = new IsolateSlots({ capacity: 3, waitMs: { request: 200, background: 200 } });
    const scope = (priority: "request" | "background", detached = false) => createDatabaseScope({ adapter: emptyPgAdapter(), slots, priority, detached });
    // A slow progress destination: each delivery holds its slot until released.
    let release!: () => void;
    const destination = new Promise<void>(resolve => { release = resolve; });
    const delivered: string[][] = [], submitted: Promise<unknown>[] = [];
    const deliver = async (ids: readonly string[]) => { await query(); delivered.push([...ids]); await destination; };
    const wakes = executorWakeDelivery({} as ApiWorkerBindings, work => { submitted.push(work); }, { deliver, scope: () => scope("background", true) });

    // Three executor requests on different Projects, each still holding its slot, each hand over a drain.
    const requestsMayEnd = Promise.withResolvers<void>();
    const requests = ["a", "b", "c"].map(id => withDatabaseScope(scope("request"), async () => {
      await query();
      await wakes([id], "background");
      await requestsMayEnd.promise;
    }));
    while (submitted.length < 3) await Bun.sleep(5);
    await Bun.sleep(20);
    // Every slot is held by a request, so no drain borrowed one or went over the cap.
    expect([slots.live, delivered.length]).toEqual([3, 0]);
    requestsMayEnd.resolve();
    await Promise.all(requests);
    // The refused drains were skipped, not queued; their obligations stay durable.
    await Promise.all(submitted);
    expect(slots.live).toBe(0);

    // Now drains fill what they may: never the last slot.
    for (const id of ["d", "e", "f"]) await wakes([id], "background");
    while (delivered.length < 2) await Bun.sleep(5);
    await Bun.sleep(20);
    expect([slots.live, delivered]).toEqual([2, [["d"], ["e"]]]);
    // A lease renewal or artifact commit still gets a slot at once.
    const startedAt = performance.now();
    await withDatabaseScope(scope("request"), query);
    expect(performance.now() - startedAt).toBeLessThan(100);
    release();
    await Promise.all(submitted);
    expect(slots.live).toBe(0);

    // A mandatory wake is delivered inline, never through waitUntil.
    const before = submitted.length;
    await withDatabaseScope(scope("request"), () => wakes(["g"]));
    expect(submitted.length).toBe(before);
    expect(delivered.at(-1)).toEqual(["g"]);
  } finally { warn.mockRestore(); error.mockRestore(); }
});

test("without waitUntil a background wake is skipped and leaves its obligation", async () => {
  const delivered: string[][] = [];
  const wakes = executorWakeDelivery({} as ApiWorkerBindings, null, { deliver: async ids => { delivered.push([...ids]); } });
  await wakes(["a"], "background");
  expect(delivered).toEqual([]);
});
