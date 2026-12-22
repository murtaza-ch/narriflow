import type { ApiWorkerBindings } from "../worker-bindings";
import { withTimeout } from "./scheduler";

const SWEEP_DELAY_SECONDS = 60;
/** An accepted send covers its isolate for this time, for a first arm and a re-arm alike, so sweeps merge
 * and never multiply. Invocations that start while a send is in flight can each send one. */
const ARM_EVERY_MS = 30_000;
/** The longest one request or command waits for the Queue. */
const ARM_TIMEOUT_MS = 250;
/** How long requests and commands leave the Queue alone after a failed send. */
const ARM_RETRY_MS = 5_000;

type SweepBindings = Pick<ApiWorkerBindings, "DEV_CLOUD" | "WAKES">;

/** Keeps numbers only: an invocation cannot wait for another invocation's send. */
export function createSweepArm() {
  let confirmedAt = -Infinity, retryAt = -Infinity;
  const covered = (bindings: SweepBindings) => Boolean(bindings.DEV_CLOUD) || Date.now() < confirmedAt + ARM_EVERY_MS;
  async function send(bindings: SweepBindings, timeoutMs: number): Promise<void> {
    const now = Date.now();
    try {
      await withTimeout(bindings.WAKES.send({ type: "sweep" }, { delaySeconds: SWEEP_DELAY_SECONDS }), timeoutMs);
      confirmedAt = Math.max(confirmedAt, now);
      console.warn(JSON.stringify({ level: "info", message: "sweep_armed", armMs: Date.now() - now }));
    } catch (failure) {
      retryAt = now + ARM_RETRY_MS;
      console.warn(JSON.stringify({ level: "warn", message: "sweep_arm_failed", armMs: Date.now() - now }));
      throw failure;
    }
  }
  return {
    /** For a request or command: never fails it, and holds it for a moment at most. */
    async arm(bindings: SweepBindings): Promise<void> {
      if (covered(bindings) || Date.now() < retryAt) return;
      await send(bindings, ARM_TIMEOUT_MS).catch(() => {});
    },
    /** For a sweep that needs a successor: returns only once this isolate has one ahead, and throws
     * otherwise, so the sweep's own message is retried and the chain cannot end on a lost send. */
    async rearm(bindings: SweepBindings, timeoutMs: number): Promise<void> {
      if (!covered(bindings)) await send(bindings, timeoutMs);
    },
  };
}

const isolate = createSweepArm();
/** This isolate's guard. Called and awaited before anything commits, so a row whose invocation dies
 * before delivering it has a sweep at most a minute ahead. */
export const armSweep = isolate.arm;
export const rearmSweep = isolate.rearm;
