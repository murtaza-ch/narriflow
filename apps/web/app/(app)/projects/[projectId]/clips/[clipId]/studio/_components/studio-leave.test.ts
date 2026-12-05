import { expect, test } from "bun:test";
import { checkpointBeforeLeaving, leaveNeedsConfirmation } from "./studio-leave";

type LeavingSession = Parameters<typeof checkpointBeforeLeaving>[0];

interface State {
  dirty: boolean;
  device: "durable" | "pending" | "degraded";
}

function sessionWith(perform: () => Promise<unknown>, state: State | (() => State) = { dirty: false, device: "durable" }) {
  return {
    perform,
    getSnapshot: () => {
      const now = typeof state === "function" ? state() : state;
      return { cloud: { dirty: now.dirty }, durability: { device: now.device } };
    },
  } as unknown as LeavingSession;
}

test("leaving waits for the cloud checkpoint", async () => {
  let release!: () => void;
  const performed: unknown[] = [];
  const session = {
    perform: (operation: unknown) => {
      performed.push(operation);
      return new Promise((resolve) => {
        release = () => resolve({ kind: "cloud-current", revision: 4 });
      });
    },
    getSnapshot: () => ({ cloud: { dirty: false }, durability: { device: "durable" } }),
  } as unknown as LeavingSession;
  let left = false;
  const leaving = checkpointBeforeLeaving(session, 1_000).then(() => {
    left = true;
  });
  await Promise.resolve();
  expect(left).toBe(false);
  expect(performed).toEqual([{ type: "checkpoint-cloud" }]);
  release();
  await leaving;
  expect(left).toBe(true);
});

test("leaving does not wait past the timeout for a stuck save", async () => {
  const started = Date.now();
  await checkpointBeforeLeaving(sessionWith(() => new Promise(() => undefined)), 20);
  expect(Date.now() - started).toBeLessThan(500);
});

test("leaving proceeds when the checkpoint is blocked", async () => {
  await checkpointBeforeLeaving(
    sessionWith(async () => ({ kind: "cloud-blocked", reason: "semantic-rejection" })),
    1_000,
  );
});

test("leaving offline does not wait for a save that cannot run", async () => {
  const performed: unknown[] = [];
  const session = sessionWith(async () => {
    performed.push("checkpoint");
    return new Promise(() => undefined);
  });
  await checkpointBeforeLeaving(session, 1_000, () => false);
  expect(performed).toEqual([]);
});

test("leaving with nothing held anywhere asks first: dirty, no Device Draft, and the cloud could not be reached", async () => {
  const stuckOffline = sessionWith(() => new Promise(() => undefined), { dirty: true, device: "degraded" });
  expect(await checkpointBeforeLeaving(stuckOffline, 1_000, () => false)).toBe("confirm");
  expect(await checkpointBeforeLeaving(stuckOffline, 20)).toBe("confirm");
});

test("leaving stays fast whenever a Device Draft holds the edits or the cloud is current", async () => {
  const blocked = async () => ({ kind: "cloud-blocked", reason: "transient" });
  expect(await checkpointBeforeLeaving(sessionWith(blocked, { dirty: true, device: "durable" }), 1_000)).toBe("leave");
  expect(await checkpointBeforeLeaving(sessionWith(blocked, { dirty: true, device: "pending" }), 1_000)).toBe("leave");
  expect(await checkpointBeforeLeaving(sessionWith(blocked, { dirty: false, device: "degraded" }), 1_000)).toBe("leave");
});

test("a save that lands while leaving settles the question", async () => {
  let state: State = { dirty: true, device: "degraded" };
  const session = sessionWith(async () => {
    state = { dirty: false, device: "degraded" };
    return { kind: "cloud-current", revision: 4 };
  }, () => state);
  expect(await checkpointBeforeLeaving(session, 1_000)).toBe("leave");
});

test("leaveNeedsConfirmation is true only for dirty edits with no Device Draft", () => {
  expect(leaveNeedsConfirmation({ cloud: { dirty: true }, durability: { device: "degraded" } })).toBe(true);
  expect(leaveNeedsConfirmation({ cloud: { dirty: true }, durability: { device: "durable" } })).toBe(false);
  expect(leaveNeedsConfirmation({ cloud: { dirty: false }, durability: { device: "degraded" } })).toBe(false);
});
