import { databaseIsolateId } from "@narriflow/db/client";
import { observeExecutionDispatchFlush } from "@narriflow/services/execution-dispatch-runtime";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";

type NativeStepPhase = "handoff" | "handoff_deliver" | "prepare" | "deliver" | "watch" | "flush";
export type NativeStepPhases = ReturnType<typeof nativeStepPhases>;

/** Phase-start markers for an import step: a step killed mid-phase leaves its last phase in the logs.
 * At most one line per phase (six) plus one summary, with no payload content. */
export function nativeStepPhases(dispatchId: string, now: () => number = () => performance.now(), log: (line: string) => void = line => console.warn(line)) {
  const startedAt = now(), started = new Map<NativeStepPhase, number>();
  return {
    mark(phase: NativeStepPhase) {
      if (started.has(phase)) return;
      const elapsedMs = Math.round(now() - startedAt);
      started.set(phase, elapsedMs);
      log(JSON.stringify({ level: "info", message: "native_step_phase", isolate: databaseIsolateId(), dispatchId, phase, elapsedMs }));
    },
    end() {
      log(JSON.stringify({ level: "info", message: "native_step_phases", isolate: databaseIsolateId(), dispatchId, phases: Object.fromEntries(started), elapsedMs: Math.round(now() - startedAt) }));
    },
  };
}

/** Times an import step through the command's own dispatch flush: `flush` marks the flush's start, and the
 * summary follows the command's settlement, before database disposal. A step whose last line is `flush`
 * died in the flush; one with a summary but no `db_client_close` died in disposal. Other steps log nothing. */
export async function withNativeStepPhases<T>(reference: ExecutionDispatchReference, step: (phases: NativeStepPhases | null) => Promise<T>,
  options: { now?: () => number; log?: (line: string) => void } = {}): Promise<T> {
  if (reference.kind !== "import_pipeline") return step(null);
  const phases = nativeStepPhases(reference.dispatchId, options.now, options.log);
  if (observeExecutionDispatchFlush({ flush: () => phases.mark("flush"), settled: () => phases.end() })) return step(phases);
  try {
    return await step(phases);
  } finally {
    phases.end();
  }
}

/** The import handoff: `handoff_deliver` is logged before its own delivery starts. */
export async function handOffImport<T extends { dispatchIds: string[] }>(phases: NativeStepPhases | null, handoff: () => Promise<T>, deliver: (ids: string[]) => Promise<void>): Promise<T> {
  phases?.mark("handoff");
  const result = await handoff();
  phases?.mark("handoff_deliver");
  await deliver(result.dispatchIds);
  return result;
}
