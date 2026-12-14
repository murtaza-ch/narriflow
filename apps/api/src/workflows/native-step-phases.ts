import { databaseIsolateId } from "@narriflow/db/client";

type NativeStepPhase = "handoff" | "handoff_deliver" | "prepare" | "deliver" | "watch" | "returned";
/** Phase-start markers for an import step: a step killed mid-phase leaves its last phase in the logs.
 * `returned` marks the handler's return; a step killed after it died in the enclosing dispatch flush.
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
