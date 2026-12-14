import { expect, test } from "bun:test";
import { ExecutionDispatchPendingError } from "@narriflow/services/execution-dispatch";
import { collectExecutionDispatch, withExecutionDispatches } from "@narriflow/services/execution-dispatch-runtime";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import type { Prisma, PrismaClient } from "@prisma/client";
import { handOffImport, nativeStepPhases, withNativeStepPhases } from "./native-step-phases";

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
const collect = (id: string) => collectExecutionDispatch({} as Prisma.TransactionClient, id);
function recorder() {
  const lines: Array<Record<string, unknown>> = [];
  return { lines, log: (line: string) => lines.push(JSON.parse(line)), trail: () => lines.map(line => line.phase ?? line.message) };
}

test("the handoff marker precedes its own delivery", async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const { log, trail } = recorder();
  const phases = nativeStepPhases("dispatch-h", () => 0, log);
  const handoff = handOffImport(phases, async () => ({ kind: "ready", dispatchIds: ["dispatch-x"] }), () => held);
  await Bun.sleep(0);
  // Killed while the handoff delivers, the step's last line is handoff_deliver.
  expect(trail()).toEqual(["handoff", "handoff_deliver"]);
  release();
  expect(await handoff).toEqual({ kind: "ready", dispatchIds: ["dispatch-x"] });
});

test("an import step marks the command's flush and logs its summary only after the flush settles", async () => {
  let now = 0, release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const delivered: string[][] = [];
  const { lines, log, trail } = recorder();
  const command = withExecutionDispatches(() => withNativeStepPhases(importReference, async phases => {
    phases!.mark("prepare");
    collect("dispatch-a");
    now = 9;
    return "directive";
  }, { now: () => now, log }), { database: committedDatabase, deliver: async ids => { delivered.push([...ids]); await held; } });
  await Bun.sleep(0);
  // Killed in the flush, the last line is the flush marker and no summary exists.
  expect(trail()).toEqual(["prepare", "flush"]);
  expect(delivered).toEqual([["dispatch-a"]]);
  now = 30;
  release();
  expect(await command).toBe("directive");
  expect(lines.at(-1)).toMatchObject({ message: "native_step_phases", phases: { prepare: 0, flush: 9 }, elapsedMs: 30 });
});

test("the command boundary sees a handler failure before the flush can replace it", async () => {
  const boom = Error("boom"), pending = new ExecutionDispatchPendingError(new Date(Date.now() + 1_000));
  const seen: unknown[] = [];
  const { trail, log } = recorder();
  await expect(withExecutionDispatches(async () => {
    try {
      return await withNativeStepPhases(importReference, async () => { collect("dispatch-c"); throw boom; }, { log });
    } catch (failure) { seen.push(failure); throw failure; }
  }, { database: committedDatabase, deliver: async () => { throw pending; } })).rejects.toBe(pending);
  expect(seen).toEqual([boom]);
  expect(trail()).toEqual(["flush", "native_step_phases"]);
});

test("a pending dispatch skips the flush but still logs the summary", async () => {
  const { trail, log } = recorder();
  const pending = new ExecutionDispatchPendingError(new Date(Date.now() + 1_000));
  await expect(withExecutionDispatches(() => withNativeStepPhases(importReference, async () => { collect("dispatch-b"); throw pending; }, { log }),
    { database: committedDatabase, deliver: async () => { throw Error("must not flush"); } })).rejects.toBe(pending);
  expect(trail()).toEqual(["native_step_phases"]);
});

test("without a collector the summary follows the step; other steps log nothing", async () => {
  const imported = recorder(), other = recorder();
  expect(await withNativeStepPhases(importReference, async () => "done", { log: imported.log })).toBe("done");
  expect(imported.trail()).toEqual(["native_step_phases"]);
  expect(await withNativeStepPhases({ ...importReference, kind: "operation_driver" }, async phases => phases, { log: other.log })).toBeNull();
  expect(other.lines).toEqual([]);
});

test("a throwing observer never changes the command's result or its delivery", async () => {
  const delivered: string[][] = [];
  const result = await withExecutionDispatches(() => withNativeStepPhases(importReference, async () => { collect("dispatch-d"); return "directive"; },
    { log: () => { throw Error("log sink down"); } }), { database: committedDatabase, deliver: async ids => { delivered.push([...ids]); } });
  expect(result).toBe("directive");
  expect(delivered).toEqual([["dispatch-d"]]);
});

test("the collector reads its database lazily, only when it flushes", async () => {
  let reads = 0;
  const options = { deliver: async () => {}, get database() { reads++; throw Error("no database"); } };
  expect(await withExecutionDispatches(async () => "nothing collected", options)).toBe("nothing collected");
  expect(reads).toBe(0);
});
