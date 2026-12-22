import type { ApiWorkerBindings } from "../worker-bindings";
import { withTimeout } from "./scheduler";

const SWEEP_DELAY_SECONDS = 60;
/** One accepted send per isolate in this time, for a first arm and a re-arm alike, so sweeps merge and never multiply. */
const ARM_EVERY_MS = 30_000;
/** The longest one invocation waits for the Queue. */
const ARM_TIMEOUT_MS = 250;
/** After a failed send. Until one is accepted the hourly run is the cover. */
const ARM_RETRY_MS = 5_000;

/** Keeps numbers only: an invocation cannot wait for another invocation's send. */
export function createSweepArm() {
  let confirmedAt = -Infinity, retryAt = -Infinity;
  return async (bindings: Pick<ApiWorkerBindings, "DEV_CLOUD" | "WAKES">): Promise<void> => {
    const now = Date.now();
    if (bindings.DEV_CLOUD || now < confirmedAt + ARM_EVERY_MS || now < retryAt) return;
    try {
      await withTimeout(bindings.WAKES.send({ type: "sweep" }, { delaySeconds: SWEEP_DELAY_SECONDS }), ARM_TIMEOUT_MS);
      confirmedAt = Math.max(confirmedAt, now);
      console.warn(JSON.stringify({ level: "info", message: "sweep_armed", armMs: Date.now() - now }));
    } catch {
      retryAt = now + ARM_RETRY_MS;
      console.warn(JSON.stringify({ level: "warn", message: "sweep_arm_failed", armMs: Date.now() - now }));
    }
  };
}

/** This isolate's guard. Called and awaited before anything commits, so a row whose invocation dies
 * before delivering it has a sweep at most a minute ahead. It never fails its caller. */
export const armSweep = createSweepArm();
