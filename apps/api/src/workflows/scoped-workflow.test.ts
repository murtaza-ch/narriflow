import { expect, mock, test } from "bun:test";
import { DatabaseScope } from "@narriflow/db/client";
import { executionDispatchIdentity, ExecutionDispatchPendingError } from "@narriflow/services/execution-dispatch";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import type { PrismaClient } from "@prisma/client";
import { dispatchContinuationInstanceId, WORKFLOW_COMMAND_STEP, WORKFLOW_SELECTION_COMMAND_STEP, type WorkflowHandlerRegistry, type WorkflowKind } from "./protocol";

mock.module("cloudflare:workers", () => ({ WorkflowEntrypoint: class { constructor(_context: unknown, readonly env: unknown) {} }, DurableObject: class {}, WorkerEntrypoint: class {} }));
mock.module("cloudflare:workflows", () => ({ NonRetryableError: class NonRetryableError extends Error {} }));
const { ScopedDomainWorkflow } = await import("./scoped-workflow");

const reference: ExecutionDispatchReference = { dispatchId: crypto.randomUUID(), kind: "operation_driver", subject: { kind: "render_group", id: crypto.randomUUID() }, deploymentEpoch: 1, generation: 1, inputHash: "a".repeat(64) };

/** Runs one instance whose every command completes, and reports the step options it chose. */
async function start(workflowKind: WorkflowKind, payload: ExecutionDispatchReference, instanceId: string, env: unknown = {}) {
  const commands: { instanceId: string; options: unknown }[] = [];
  let options: unknown;
  const complete = async (command: { instanceId: string }) => { commands.push({ instanceId: command.instanceId, options }); return { type: "complete" as const, disposition: "terminal" as const }; };
  class Probe extends ScopedDomainWorkflow {
    protected readonly workflowKind = workflowKind;
    protected override registry(): WorkflowHandlerRegistry { return { [payload.kind]: { [payload.subject.kind]: complete } }; }
    protected override scope() { return new DatabaseScope({ createClient: () => ({ client: {} as PrismaClient, dispose: async () => {} }) }); }
  }
  const step = { do: (_name: string, given: unknown, work: () => unknown) => { options = given; return work(); } };
  const workflow = new (Probe as unknown as new (context: unknown, env: unknown) => { run(event: unknown, step: unknown): Promise<unknown> })({}, env);
  await workflow.run({ instanceId, payload }, step);
  return commands;
}
const windowReference: ExecutionDispatchReference = { ...reference, subject: { kind: "clip_selection_window", id: crypto.randomUUID() } };
const restorePage: ExecutionDispatchReference = { ...reference, kind: "maintenance", deploymentEpoch: 4, subject: { kind: "maintenance", id: "rs2.3.3.4.1793440800000.attempts" } };

test("a selection window's continuation runs on the Operation Driver with the nine-minute step", async () => {
  const instanceId = dispatchContinuationInstanceId(windowReference);
  expect(await start("operation_driver", windowReference, instanceId)).toEqual([{ instanceId, options: WORKFLOW_SELECTION_COMMAND_STEP }]);
});

test("no other subject and no other class accepts a continuation id", async () => {
  await expect(start("operation_driver", reference, dispatchContinuationInstanceId(reference))).rejects.toThrow("wrong_workflow_instance");
  await expect(start("operation_driver", restorePage, dispatchContinuationInstanceId(restorePage))).rejects.toThrow("wrong_workflow_instance");
  await expect(start("render_run", { ...windowReference, kind: "render_run" }, dispatchContinuationInstanceId(windowReference))).rejects.toThrow("wrong_workflow_instance");
  await expect(start("operation_driver", windowReference, dispatchContinuationInstanceId({ dispatchId: crypto.randomUUID() } as ExecutionDispatchReference))).rejects.toThrow("wrong_workflow_instance");
});

test("a restore page runs on the Operation Driver under its own id, even while fenced", async () => {
  const { instanceId } = await executionDispatchIdentity(restorePage);
  expect(await start("operation_driver", restorePage, instanceId, { ADMISSION_STATE: "fenced" })).toEqual([{ instanceId, options: WORKFLOW_COMMAND_STEP }]);
  const redispatch = { ...restorePage, subject: { kind: "maintenance" as const, id: "rs2.3.3.4.1793440800000.redispatch_grants" } };
  await expect(start("operation_driver", redispatch, (await executionDispatchIdentity(redispatch)).instanceId, { ADMISSION_STATE: "fenced" })).rejects.toThrow("execution_fenced");
  for (const kind of ["render_run", "import_pipeline"] as const) await expect(start(kind, restorePage, instanceId)).rejects.toThrow("wrong_workflow_entrypoint");
});

test("progress work never starts an instance", async () => {
  const progress: ExecutionDispatchReference = { ...reference, kind: "project_progress", subject: { kind: "workflow_event", id: "e" } };
  await expect(start("operation_driver", progress, (await executionDispatchIdentity(progress)).instanceId)).rejects.toThrow("wrong_workflow_entrypoint");
});

test("a wake interrupts a command that is waiting for a busy delivery", async () => {
  const commands: string[] = [];
  const until = new Date(Date.now() + 30_000);
  class Probe extends ScopedDomainWorkflow {
    protected readonly workflowKind = "operation_driver" as const;
    protected override registry(): WorkflowHandlerRegistry {
      return { operation_driver: { render_group: async command => {
        commands.push(command.wake.type);
        if (commands.length === 1) throw new ExecutionDispatchPendingError(until);
        return { type: "complete", disposition: "terminal" };
      } } };
    }
    protected override scope() { return new DatabaseScope({ createClient: () => ({ client: {} as PrismaClient, dispose: async () => {} }) }); }
  }
  const step = { do: (_name: string, _options: unknown, work: () => unknown) => work(),
    sleepUntil: async () => { throw new Error("A sleep cannot hear a wake"); },
    waitForEvent: async () => ({ payload: { reference, wakeKind: "execution_finished", deadlineKind: null, observedDeadlineAt: null } }) };
  const workflow = new (Probe as unknown as new (context: unknown, env: unknown) => { run(event: unknown, step: unknown): Promise<unknown> })({}, {});
  await workflow.run({ instanceId: (await executionDispatchIdentity(reference)).instanceId, payload: reference }, step);
  expect(commands).toEqual(["start", "dispatch"]);
});

test("a failed maintenance command reports its dispatch, never the cursor or the attempt token in it", async () => {
  const { installFailureReporter } = await import("@narriflow/services/log-failure");
  const { createFailureReporter } = await import("../failure-reporter");
  const attemptToken = crypto.randomUUID(), compact = attemptToken.replaceAll("-", "");
  const maintenance: ExecutionDispatchReference = { dispatchId: crypto.randomUUID(), kind: "maintenance", deploymentEpoch: 1, generation: 1, inputHash: "c".repeat(64),
    subject: { kind: "maintenance", id: `mt1.h.1766232000000.deadlines.1766231000000.${compact}` } };
  class Probe extends ScopedDomainWorkflow {
    protected readonly workflowKind = "operation_driver" as const;
    protected override registry(): WorkflowHandlerRegistry {
      return { maintenance: { maintenance: async () => { throw new TypeError("page failed"); } } };
    }
    protected override scope() { return new DatabaseScope({ createClient: () => ({ client: {} as PrismaClient, dispose: async () => {} }) }); }
  }
  const reported: unknown[] = [];
  installFailureReporter(createFailureReporter({ settings: () => ({ token: "phc_test" }), waitUntil: () => {},
    createClient: () => ({ captureExceptionImmediate: async (_error, _id, properties) => { reported.push(properties); }, shutdown: () => {} }) }));
  const lines: string[] = [];
  const warn = console.warn;
  console.warn = (line: unknown) => { lines.push(String(line)); };
  try {
    const step = { do: (_name: string, _options: unknown, work: () => unknown) => work() };
    const workflow = new (Probe as unknown as new (context: unknown, env: unknown) => { run(event: unknown, step: unknown): Promise<unknown> })({}, {});
    await expect(workflow.run({ instanceId: (await executionDispatchIdentity(maintenance)).instanceId, payload: maintenance }, step)).rejects.toThrow("page failed");
  } finally { console.warn = warn; installFailureReporter(undefined); }
  const logged = lines.map(line => JSON.parse(line)).find(line => line.message === "workflow_command_failed");
  expect(logged).toMatchObject({ dispatchId: maintenance.dispatchId, kind: "maintenance", subjectKind: "maintenance" });
  expect(reported[0]).toMatchObject({ dispatchId: maintenance.dispatchId, subjectKind: "maintenance" });
  for (const output of [JSON.stringify(logged), JSON.stringify(reported)]) {
    expect(output).not.toContain(attemptToken);
    expect(output).not.toContain(compact);
    expect(output).not.toMatch(/[0-9a-f]{32}/);
  }
});
