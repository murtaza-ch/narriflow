import { expect, mock, test } from "bun:test";
import { DatabaseScope } from "@narriflow/db/client";
import { executionDispatchIdentity, ExecutionDispatchPendingError } from "@narriflow/services/execution-dispatch";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import type { PrismaClient } from "@prisma/client";
import { dispatchBackupInstanceId, dispatchContinuationInstanceId, WAKE_BACKUP_DELAY_MS, type WorkflowHandlerRegistry } from "./protocol";

mock.module("cloudflare:workers", () => ({ WorkflowEntrypoint: class { constructor(_context: unknown, readonly env: unknown) {} }, DurableObject: class {}, WorkerEntrypoint: class {} }));
mock.module("cloudflare:workflows", () => ({ NonRetryableError: class NonRetryableError extends Error {} }));
const { ScopedDomainWorkflow } = await import("./scoped-workflow");

const reference: ExecutionDispatchReference = { dispatchId: crypto.randomUUID(), kind: "operation_driver", subject: { kind: "render_group", id: crypto.randomUUID() }, deploymentEpoch: 1, generation: 1, inputHash: "a".repeat(64) };

/** The order of durable sleeps and commands one Maintenance instance performs. */
async function steps(instanceId: string) {
  const order: string[] = [];
  class Probe extends ScopedDomainWorkflow {
    protected readonly workflowKind = "maintenance" as const;
    protected override registry(): WorkflowHandlerRegistry {
      return { operation_driver: { render_group: async command => { order.push(`command:${command.wake.type}`); return { type: "complete", disposition: "terminal" }; } } };
    }
    protected override scope() { return new DatabaseScope({ createClient: () => ({ client: {} as PrismaClient, dispose: async () => {} }) }); }
  }
  const step = { do: (_name: string, _options: unknown, work: () => unknown) => work(), sleep: async (name: string, delay: number) => { order.push(`sleep:${name}:${delay}`); } };
  const workflow = new (Probe as unknown as new (context: unknown, env: unknown) => { run(event: unknown, step: unknown): Promise<unknown> })({}, {});
  const output = await workflow.run({ instanceId, payload: reference }, step);
  return { order, output };
}

test("the backup of a delivered wake lets the waiter go first, then reads the ledger itself", async () => {
  const result = await steps(dispatchBackupInstanceId(reference));
  expect(result.order).toEqual([`sleep:waiter-first:${WAKE_BACKUP_DELAY_MS}`, "command:start"]);
  expect(result.output).toEqual({ reference, disposition: "terminal" });
});

test("a continuation that owns its wake runs at once", async () => {
  expect((await steps(dispatchContinuationInstanceId(reference))).order).toEqual(["command:start"]);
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
    protected readonly workflowKind = "maintenance" as const;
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
