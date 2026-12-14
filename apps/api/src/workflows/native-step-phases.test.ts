import { expect, test } from "bun:test";
import { nativeStepPhases } from "./native-step-phases";

test("an import step logs each phase start once with its isolate, then one summary", () => {
  let now = 0;
  const lines: Array<Record<string, unknown>> = [];
  const phases = nativeStepPhases("dispatch-1", () => now, line => lines.push(JSON.parse(line)));
  phases.mark("handoff");
  now = 40;
  phases.mark("prepare");
  now = 37_000;
  phases.mark("deliver");
  phases.mark("deliver");
  now = 37_100;
  phases.end();
  expect(lines.map(line => line.message)).toEqual(["native_step_phase", "native_step_phase", "native_step_phase", "native_step_phases"]);
  expect(lines.slice(0, 3).map(line => [line.phase, line.elapsedMs])).toEqual([["handoff", 0], ["prepare", 40], ["deliver", 37_000]]);
  expect(lines[3]).toMatchObject({ dispatchId: "dispatch-1", phases: { handoff: 0, prepare: 40, deliver: 37_000 }, elapsedMs: 37_100 });
  expect(new Set(lines.map(line => line.isolate)).size).toBe(1);
  expect(typeof lines[0]!.isolate).toBe("string");
});

test("handoff delivery and the handler return have their own markers, so a stall is attributable", () => {
  let now = 0;
  const lines: Array<Record<string, unknown>> = [];
  const phases = nativeStepPhases("dispatch-2", () => now, line => lines.push(JSON.parse(line)));
  phases.mark("handoff");
  now = 5;
  phases.mark("handoff_deliver");
  // A step killed here ends on handoff_deliver, not handoff.
  expect(lines.at(-1)).toMatchObject({ phase: "handoff_deliver", elapsedMs: 5 });
  now = 9;
  phases.mark("returned");
  phases.end();
  expect(lines.map(line => line.phase ?? line.message)).toEqual(["handoff", "handoff_deliver", "returned", "native_step_phases"]);
});
