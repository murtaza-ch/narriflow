import { expect, test } from "bun:test";
import { ExecutionDispatchPendingError } from "@narriflow/services/execution-dispatch";
import { collectExecutionDispatch } from "@narriflow/services/execution-dispatch-runtime";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import type { Prisma, PrismaClient } from "@prisma/client";
import { nativeStepPhases, withNativeStepPhases } from "./native-step-phases";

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

const importReference = { kind: "import_pipeline", dispatchId: "dispatch-2" } as ExecutionDispatchReference;
const committedDatabase = { executionDispatch: { findMany: async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map(id => ({ id })) } } as unknown as PrismaClient;

test("an import step marks its flush start and logs the summary only after the flush settles", async () => {
  let now = 0, settle!: () => void;
  const lines: Array<Record<string, unknown>> = [], delivered: string[][] = [];
  const held = new Promise<void>(resolve => { settle = resolve; });
  const step = withNativeStepPhases(importReference, async phases => {
    phases!.mark("handoff");
    now = 5;
    phases!.mark("handoff_deliver");
    collectExecutionDispatch({} as Prisma.TransactionClient, "dispatch-a");
    now = 9;
    return "directive";
  }, { now: () => now, log: line => lines.push(JSON.parse(line)), dispatches: { database: committedDatabase, deliver: async ids => { delivered.push([...ids]); await held; } } });
  await Bun.sleep(0);
  // Killed here, the step's last line is the flush marker and no summary exists.
  expect(lines.map(line => line.phase ?? line.message)).toEqual(["handoff", "handoff_deliver", "flush"]);
  expect(lines.at(-1)).toMatchObject({ phase: "flush", elapsedMs: 9 });
  expect(delivered).toEqual([["dispatch-a"]]);
  now = 30;
  settle();
  expect(await step).toBe("directive");
  expect(lines.at(-1)).toMatchObject({ message: "native_step_phases", phases: { handoff: 0, handoff_deliver: 5, flush: 9 }, elapsedMs: 30 });
});

test("a pending dispatch skips the flush but still logs the summary", async () => {
  const lines: Array<Record<string, unknown>> = [];
  const pending = new ExecutionDispatchPendingError(new Date(Date.now() + 1_000));
  await expect(withNativeStepPhases(importReference, async () => {
    collectExecutionDispatch({} as Prisma.TransactionClient, "dispatch-b");
    throw pending;
  }, { log: line => lines.push(JSON.parse(line)), dispatches: { database: committedDatabase, deliver: async () => { throw Error("must not flush"); } } })).rejects.toBe(pending);
  expect(lines.map(line => line.phase ?? line.message)).toEqual(["native_step_phases"]);
});

test("other steps log nothing and keep the command's dispatch scope", async () => {
  const lines: string[] = [];
  const result = await withNativeStepPhases({ ...importReference, kind: "operation_driver" }, async phases => phases, { log: line => lines.push(line) });
  expect(result).toBeNull();
  expect(lines).toEqual([]);
});
