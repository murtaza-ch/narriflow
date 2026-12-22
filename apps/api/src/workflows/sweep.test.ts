import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import type { ApiWorkerBindings } from "../worker-bindings";
import { createSweepArm } from "./sweep";

type Bindings = Pick<ApiWorkerBindings, "DEV_CLOUD" | "WAKES">;
const start = Date.parse("2026-12-22T10:00:00.000Z");
let warn: ReturnType<typeof spyOn>;
beforeEach(() => { setSystemTime(start); warn = spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { setSystemTime(); warn.mockRestore(); });
const logged = () => warn.mock.calls.map((call: unknown[]) => JSON.parse(String(call[0])).message);

function queue(send: () => Promise<unknown> = async () => ({})) {
  const sent: unknown[][] = [];
  return { sent, bindings: { WAKES: { send: (...input: unknown[]) => { sent.push(input); return send(); } } } as unknown as Bindings };
}

test("an accepted sweep is a minute ahead, and nothing more is sent for 30 seconds", async () => {
  const { sent, bindings } = queue(), { arm } = createSweepArm();
  await arm(bindings);
  expect(sent).toEqual([[{ type: "sweep" }, { delaySeconds: 60 }]]);
  setSystemTime(start + 29_999);
  await arm(bindings);
  expect(sent).toHaveLength(1);
  setSystemTime(start + 30_000);
  await arm(bindings);
  expect(sent).toHaveLength(2);
});

test("a refused send never fails its caller and is not repeated for five seconds", async () => {
  let refuse = true;
  const { sent, bindings } = queue(async () => { if (refuse) throw new Error("Queue unavailable"); }), { arm } = createSweepArm();
  await expect(arm(bindings)).resolves.toBeUndefined();
  setSystemTime(start + 4_999);
  await arm(bindings);
  expect(sent).toHaveLength(1);
  refuse = false;
  setSystemTime(start + 5_000);
  await arm(bindings);
  expect(sent).toHaveLength(2);
  expect(logged()).toEqual(["sweep_arm_failed", "sweep_armed"]);
});

test("a missing binding is only a failed arm", async () => {
  await expect(createSweepArm().arm({} as Bindings)).resolves.toBeUndefined();
  expect(logged()).toEqual(["sweep_arm_failed"]);
});

test("a send that hangs releases the caller within its budget and counts as failed", async () => {
  const { sent, bindings } = queue(() => new Promise(() => {})), { arm } = createSweepArm();
  const startedAt = performance.now();
  await arm(bindings);
  const waited = performance.now() - startedAt;
  expect(waited).toBeGreaterThanOrEqual(200);
  expect(waited).toBeLessThan(2_000);
  await arm(bindings);
  expect(sent).toHaveLength(1);
  expect(logged()).toEqual(["sweep_arm_failed"]);
});

test("a local Worker never arms: the deployed one owns the Queue", async () => {
  const { sent, bindings } = queue();
  await createSweepArm().arm({ ...bindings, DEV_CLOUD: {} } as Bindings);
  expect(sent).toEqual([]);
});

test("a sweep that needs a successor sends through the cooldown and fails when the Queue refuses", async () => {
  let refuse = true;
  const { sent, bindings } = queue(async () => { if (refuse) throw new Error("Queue unavailable"); }), { arm, rearm } = createSweepArm();
  await arm(bindings);
  setSystemTime(start + 1_000);
  await expect(rearm(bindings, 1_000)).rejects.toThrow("Queue unavailable");
  expect(sent).toHaveLength(2);
  refuse = false;
  await rearm(bindings, 1_000);
  expect(sent).toHaveLength(3);
  // Its accepted send is ahead of the next request and the next sweep alike.
  setSystemTime(start + 30_999);
  await arm(bindings);
  await rearm(bindings, 1_000);
  expect(sent).toHaveLength(3);
});

test("a sweep waits for a send slower than a request would", async () => {
  const { bindings } = queue(() => new Promise(resolve => { setTimeout(resolve, 400); }));
  await expect(createSweepArm().rearm(bindings, 5_000)).resolves.toBeUndefined();
  expect(logged()).toEqual(["sweep_armed"]);
  await expect(createSweepArm().rearm(bindings, 50)).rejects.toThrow();
});
