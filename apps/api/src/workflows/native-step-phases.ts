import { databaseIsolateId } from "@narriflow/db/client";
import { type ExecutionDispatchScopeOptions, withExecutionDispatches } from "@narriflow/services/execution-dispatch-runtime";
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

/** Runs an import step in its own dispatch scope, so its flush happens between its markers:
 * `flush` marks the flush's start and the summary follows its settlement. A step whose last line is
 * `flush` died in the flush; one with a summary but no `db_client_close` died in database disposal.
 * Other steps run unchanged under the command's dispatch scope. */
export async function withNativeStepPhases<T>(reference: ExecutionDispatchReference, step: (phases: NativeStepPhases | null) => Promise<T>,
  options: { now?: () => number; log?: (line: string) => void; dispatches?: Partial<ExecutionDispatchScopeOptions> } = {}): Promise<T> {
  if (reference.kind !== "import_pipeline") return step(null);
  const phases = nativeStepPhases(reference.dispatchId, options.now, options.log);
  try {
    return await withExecutionDispatches(() => step(phases), { ...options.dispatches, independent: true, onFlush: () => phases.mark("flush") });
  } finally {
    phases.end();
  }
}
