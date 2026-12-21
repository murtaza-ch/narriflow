import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import * as executionDispatch from "./execution-dispatch";
import { renderGroupExportIdentity } from "./render-group-contract";
import { RENDER_OPERATION_MS } from "./render-capacity";
import { RenderGroupLifecycle, type RenderGroupExecutionReference } from "./render-group-lifecycle";
import { bindServiceTestEnvironment } from "./runtime-test-support";
import * as workflowDispatch from "./workflow-dispatch";

/**
 * The parent's wake no longer re-appends each admitted group's operation
 * watchdog. That is safe because every command that gives a live group an
 * operation deadline, or a new generation under one, commits the watchdog for
 * exactly that (generation, deadline) in the same transaction:
 * slot admission, acquisition and a retry. These tests pin all three; the
 * restore redispatch is pinned in `execution-redispatch-render-group.test.ts`.
 */

const NOW = new Date("2026-12-20T12:00:00.000Z");
const DEADLINE = new Date(NOW.getTime() + 45 * 60_000);
const PROJECT = "00000000-0000-4000-8000-000000000001";
const CLIP = "00000000-0000-4000-8000-000000000002";
const WORKSPACE = "00000000-0000-4000-8000-000000000003";
const RUN = "00000000-0000-4000-8000-0000000000a1";
const WORK_SET = "00000000-0000-4000-8000-0000000000a2";
const GROUP = "00000000-0000-4000-8000-0000000000a3";
const TOKEN = "00000000-0000-4000-8000-0000000000a4";
const RENDER = "00000000-0000-4000-8000-0000000000a5";
const PREPARATION = "00000000-0000-4000-8000-0000000000a6";
const DRIVER = "00000000-0000-4000-8000-0000000000a7";
const HASH = "d".repeat(64);
const exportIdentity = renderGroupExportIdentity({ clipId: CLIP, exportId: null, editorRevision: 1, resolution: "1080p", watermark: false });
const driverReference: ExecutionDispatchReference = { dispatchId: DRIVER, deploymentEpoch: 1, kind: "operation_driver", subject: { kind: "render_group", id: GROUP }, generation: 2, inputHash: HASH };
const input = { inputStorageKey: "projects/p/render-groups/g/i.json", inputEtag: '"e"', inputByteLength: BigInt(10), inputChecksumSha256: "f".repeat(64) };

type Appended = executionDispatch.AppendExecutionDispatchInput;
const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

/** Records every obligation a command appends. */
function recordDispatches() {
  const appended: Appended[] = [];
  const record = async (_tx: unknown, value: Appended) => { appended.push(value); return { reference: { ...value, dispatchId: crypto.randomUUID() } }; };
  spies.push(spyOn(executionDispatch, "appendExecutionDispatch").mockImplementation(record as never));
  spies.push(spyOn(workflowDispatch, "appendWorkflowRunDispatch").mockImplementation((async () => ({ reference: { dispatchId: crypto.randomUUID(), deploymentEpoch: 1, kind: "render_run",
    subject: { kind: "workflow_run", id: RUN }, generation: 1, inputHash: HASH } })) as never));
  return appended;
}
const watchdogs = (appended: Appended[]) => appended.filter(value => value.deadlineKind === "operation");

/** One render group with one pending member, in the state the caller names.
 * Writes to the group persist, so a test can read what a command stored. */
function transaction(group: Record<string, unknown>, member: { invalidatedAt: Date | null } = { invalidatedAt: null }) {
  const row = { id: GROUP, workflowRunId: RUN, workSetGeneration: WORK_SET, clipId: CLIP, exportIdentity, status: "queued", generation: 2, deploymentEpoch: 1,
    attemptToken: null, leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null, nextAttemptAt: null, operationDeadlineAt: null, chargedAttemptCount: 0,
    capacityWaitSince: null, preparationId: PREPARATION, createdAt: NOW, ...input, ...group };
  const parent = { id: RUN, projectId: PROJECT, stage: "clip_rendering", status: "waiting", renderWorkSetGeneration: WORK_SET, deploymentEpoch: 1, progress: 0 };
  const rows: Record<string, Record<string, (args: never) => unknown>> = {
    workflowRun: { findUnique: () => parent },
    renderGroup: {
      findUnique: () => ({ ...row, workflowRun: { ...parent, project: { workspaceId: WORKSPACE, sourceRevision: 1 } },
        preparation: { projectId: PROJECT, clipId: CLIP, deploymentEpoch: 1, sourceRevision: 1 } }),
      findUniqueOrThrow: () => ({ ...row }),
      findMany: () => [{ id: GROUP, clipId: CLIP, exportIdentity }],
      update: ({ data }: { data: Record<string, unknown> }) => {
        const generation = data.generation ? row.generation + 1 : row.generation;
        return { ...Object.assign(row, data, { generation }) };
      },
    },
    renderGroupMember: { findMany: () => [{ groupId: GROUP, clipRenderId: RENDER, ...member }] },
    clipRender: { findMany: () => [{ id: RENDER, clipId: CLIP, workflowRunId: RUN, resolution: "1080p", editorRevision: null, clip: { editorRevision: 1 }, exportVariant: null,
      exportVariantId: null, status: "pending", failureDisposition: null }] },
    project: { findUnique: () => ({ ingestStatus: "ready", sourceStorageKey: "sources/a.mp4", sourceRevision: 1 }),
      findFirst: () => ({ id: PROJECT, workspaceId: WORKSPACE, workspace: { pricingTier: "pro", status: "active" } }) },
    clipPreparation: { findUnique: () => ({ id: PREPARATION, status: "completed", projectId: PROJECT, clipId: CLIP, deploymentEpoch: 1, sourceRevision: 1 }) },
    executionAttempt: { findUnique: () => ({ attemptToken: TOKEN, ...input }) },
    renderGroupExecution: { create: ({ data }: { data: unknown }) => data },
  };
  const query = async (strings: TemplateStringsArray) => {
    const text = strings.join("?");
    if (text.includes("ExecutionEpoch")) return [{ epoch: 1 }];
    if (text.includes("clock_timestamp")) return [{ now: NOW }];
    if (text.includes("SELECT * FROM \"ExecutionDispatch\" WHERE \"id\"")) return [{ id: DRIVER, deploymentEpoch: 1, kind: "operation_driver", subjectKind: "render_group", subjectId: GROUP,
      generation: 2, inputHash: HASH, deliveryKey: "ed_driver", dueAt: NOW, nextDeliveryAt: NOW, deliveryAttempts: 1, acknowledgedAt: NOW, destinationId: "d", wakeKind: null,
      deadlineKind: null, observedDeadlineAt: null, deadLetteredAt: null, errorCode: null }];
    if (text.includes("FROM \"Clip\"")) return [{ id: CLIP, editorRevision: 1 }];
    return [];
  };
  const tx = new Proxy({}, {
    get(_target, model: string) {
      if (model === "then") return undefined;
      if (model === "$queryRaw") return query;
      if (model === "$transaction") return (operation: (inner: unknown) => Promise<unknown>) => operation(tx);
      return new Proxy({}, {
        get(_inner, method: string) {
          return async (args: never) => {
            const handler = rows[model]?.[method];
            if (!handler) throw new Error(`unexpected ${model}.${method}`);
            return handler(args);
          };
        },
      });
    },
  });
  return { tx: tx as Prisma.TransactionClient, row };
}

const executionRef: RenderGroupExecutionReference = { groupId: GROUP, workflowRunId: RUN, workSetGeneration: WORK_SET, projectId: PROJECT, generation: 2, deploymentEpoch: 1, attemptToken: TOKEN };

describe("every admitted render group has a live watchdog", () => {
  test("admission to a render slot sets the deadline and commits its watchdog together", bindServiceTestEnvironment(async () => {
    const appended = recordDispatches();
    const { tx, row } = transaction({});
    const lifecycle = new RenderGroupLifecycle({ prisma: tx as unknown as PrismaClient });
    const prepared = await lifecycle.prepareInputDeadline(driverReference);
    expect(prepared.kind).toBe("ready");
    const deadline = new Date(NOW.getTime() + 45 * 60_000);
    // The stored deadline and the watchdog's observed deadline are one value.
    expect(row.operationDeadlineAt).toEqual(deadline);
    expect(watchdogs(appended)).toEqual([{ deploymentEpoch: 1, generation: 2, kind: "operation_driver", subject: { kind: "render_group", id: GROUP }, inputHash: HASH,
      dueAt: deadline, deadlineKind: "operation", observedDeadlineAt: deadline }]);
  }));

  test("acquisition commits the watchdog for the deadline it records", bindServiceTestEnvironment(async () => {
    const appended = recordDispatches();
    const { tx } = transaction({ operationDeadlineAt: DEADLINE });
    const lifecycle = new RenderGroupLifecycle({ prisma: {} as PrismaClient });
    await lifecycle.acquireExecution(tx, executionRef, { reference: { ...driverReference, kind: "modal_execution" }, attemptToken: TOKEN, owner: "owner-1", functionName: "render_group",
      leaseExpiresAt: new Date(NOW.getTime() + 120_000), operationDeadlineAt: DEADLINE } as never);
    expect(watchdogs(appended)).toEqual([{ deploymentEpoch: 1, generation: 2, kind: "operation_driver", subject: { kind: "render_group", id: GROUP }, inputHash: HASH,
      dueAt: DEADLINE, deadlineKind: "operation", observedDeadlineAt: DEADLINE }]);
  }));

  test("a retry moves the group to a new generation and re-arms the same deadline at it", bindServiceTestEnvironment(async () => {
    const appended = recordDispatches();
    const { tx, row } = transaction({ operationDeadlineAt: DEADLINE, nextAttemptAt: new Date(NOW.getTime() + 60_000) });
    const lifecycle = new RenderGroupLifecycle({ prisma: {} as PrismaClient }) as unknown as { executionWakes(...args: unknown[]): Promise<{ dispatchIds: string[] }> };
    const wakes = await lifecycle.executionWakes(tx, executionRef, HASH, true);
    expect(row.generation).toBe(3);
    // The old generation's watchdog is fenced out by the generation check; the new one is armed here.
    expect(watchdogs(appended)).toEqual([{ deploymentEpoch: 1, generation: 3, kind: "operation_driver", subject: { kind: "render_group", id: GROUP }, inputHash: HASH,
      dueAt: DEADLINE, deadlineKind: "operation", observedDeadlineAt: DEADLINE }]);
    expect(wakes.dispatchIds).toHaveLength(4);
  }));

  test("a retry of a group never admitted to a slot has no deadline to arm", bindServiceTestEnvironment(async () => {
    const appended = recordDispatches();
    const { tx } = transaction({ nextAttemptAt: new Date(NOW.getTime() + 60_000) });
    const lifecycle = new RenderGroupLifecycle({ prisma: {} as PrismaClient }) as unknown as { executionWakes(...args: unknown[]): Promise<{ dispatchIds: string[] }> };
    await lifecycle.executionWakes(tx, executionRef, HASH, true);
    expect(watchdogs(appended)).toEqual([]);
  }));
});

describe("a group settled without a render slot", () => {
  test("settles no later than the grant its deadline implies, so render turns can tell it took no slot", bindServiceTestEnvironment(async () => {
    recordDispatches();
    // An editor save already superseded the group's only variant.
    const { tx, row } = transaction({}, { invalidatedAt: new Date(NOW.getTime() - 60_000) });
    const lifecycle = new RenderGroupLifecycle({ prisma: tx as unknown as PrismaClient, maxAdmittedGroups: 1 });
    expect((await lifecycle.prepareInputDeadline(driverReference)).kind).toBe("terminal");
    const settled = row as typeof row & { settledAt: Date; operationDeadlineAt: Date };
    expect(settled.status).toBe("superseded");
    expect(settled.operationDeadlineAt).toEqual(DEADLINE);
    expect(settled.settledAt.getTime()).toBeLessThanOrEqual(settled.operationDeadlineAt.getTime() - RENDER_OPERATION_MS);
  }));
});
