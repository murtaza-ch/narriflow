import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import * as outbox from "./progress-outbox";
import { bindServiceTestEnvironment } from "./runtime-test-support";
import { WorkflowRunLifecycle } from "./workflow-run-lifecycle";

const NOW = new Date("2026-12-21T12:00:00.000Z");
const PROJECT = "00000000-0000-4000-8000-000000000001";
const WORKSPACE = "00000000-0000-4000-8000-000000000002";
const CLIP = "00000000-0000-4000-8000-000000000003";
const ACTIVE = "00000000-0000-4000-8000-0000000000a1";
const EXPORT = "00000000-0000-4000-8000-0000000000e1";
const activeRun = { id: ACTIVE, projectId: PROJECT, stage: "clip_rendering", status: "running", progress: 40, deploymentEpoch: 1, renderWorkSetFrozenAt: null };

type Write = { model: string; method: string; args: { where?: unknown; data?: Record<string, unknown> } };

/** A transaction that answers every read with an empty default unless a test supplies the row, and records its writes. */
function proxyTransaction(rows: Record<string, Record<string, (args: never) => unknown>>) {
  const writes: Write[] = [];
  const defaults: Record<string, (args: never) => unknown> = {
    findUnique: () => null, findFirst: () => null, findMany: () => [], count: () => 0, findUniqueOrThrow: () => ({ id: 1, epoch: 1, changedAt: new Date(0) }),
    create: (args: { data: Record<string, unknown> }) => ({ id: "00000000-0000-4000-8000-0000000000f1", ...args.data }),
    createMany: () => ({ count: 0 }), update: (args: { data: unknown }) => args.data, updateMany: () => ({ count: 1 }),
  };
  const tx = new Proxy({}, {
    get(_target, model: string) {
      if (model === "then") return undefined;
      if (model === "$queryRaw") return async () => [{ now: NOW, databaseNow: NOW, epoch: 1, admissionOpen: true, workflowEventSeq: 7, locked: false }];
      return new Proxy({}, {
        get(_inner, method: string) {
          return async (args: never) => {
            if (["create", "createMany", "update", "updateMany", "upsert"].includes(method)) writes.push({ model, method, args });
            const handler = rows[model]?.[method] ?? defaults[method];
            if (!handler) throw new Error(`unexpected ${model}.${method}`);
            return handler(args);
          };
        },
      });
    },
  });
  return { tx: tx as Prisma.TransactionClient, writes };
}

const events = (writes: Write[]) => writes.filter((write) => write.model === "workflowEvent" && write.method === "create")
  .map((write) => write.args.data as { workflowRunId: string; stage: string; status: string; progress: number; payload: Record<string, unknown> });
const lifecycle = (tx: Prisma.TransactionClient) =>
  new WorkflowRunLifecycle({ prisma: { $transaction: async (operation: (tx: Prisma.TransactionClient) => Promise<unknown>) => operation(tx) } as unknown as PrismaClient });

describe("work an active render run absorbs is announced like a new run", () => {
  // Run dispatch and the event's delivery obligation are not under test.
  const spies: Array<{ mockRestore(): void }> = [];
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });
  const quietDispatch = () => {
    spies.push(spyOn(WorkflowRunLifecycle.prototype, "dispatchRunWithinTransaction").mockImplementation(async () => ({}) as never));
    spies.push(spyOn(outbox, "appendProgressEventDispatch").mockImplementation(async () => ({}) as never));
  };

  test("a clip render reset into the active run names the Project once, with the run's own state", bindServiceTestEnvironment(async () => {
    quietDispatch();
    const { tx, writes } = proxyTransaction({
      clip: { count: () => 1 },
      clipRender: { findMany: () => [{ id: "r1", clipId: CLIP, aspectRatio: "ratio_9_16", status: "failed" }] },
      workflowRun: { findUnique: () => null, findFirst: () => activeRun },
    });
    const admitted = await lifecycle(tx).admitClipRendering({ projectId: PROJECT, idempotencyKey: "render:1",
      variants: [{ clipId: CLIP, aspectRatio: "ratio_9_16", resolution: "1080p" }] }, { tx, admission: { epoch: 1, admissionOpen: true } });
    expect(admitted).toEqual({ id: ACTIVE, created: false });
    const [event, ...rest] = events(writes);
    expect(rest).toEqual([]);
    expect(event).toMatchObject({ workflowRunId: ACTIVE, stage: "clip_rendering", status: "running", progress: 40 });
    expect(event?.payload.changes).toEqual([{ kind: "project" }]);
  }));

  test("a render already queued or running in the active run changes nothing and names nothing", bindServiceTestEnvironment(async () => {
    quietDispatch();
    const { tx, writes } = proxyTransaction({
      clip: { count: () => 1 },
      clipRender: { findMany: () => [{ id: "r1", clipId: CLIP, aspectRatio: "ratio_9_16", status: "rendering" }] },
      workflowRun: { findUnique: () => null, findFirst: () => activeRun },
    });
    await lifecycle(tx).admitClipRendering({ projectId: PROJECT, idempotencyKey: "render:2",
      variants: [{ clipId: CLIP, aspectRatio: "ratio_9_16", resolution: "1080p" }] }, { tx, admission: { epoch: 1, admissionOpen: true } });
    expect(events(writes)).toEqual([]);
  }));

  test("a failed export retried into the active run names the Project once", bindServiceTestEnvironment(async () => {
    quietDispatch();
    const { tx, writes } = proxyTransaction({
      clipExportVariant: { findMany: () => [{ id: "v1" }] },
      clipExport: { update: (args: { data: Record<string, unknown> }) => ("retryCount" in args.data ? { retryCount: 1 } : args.data) },
      workflowRun: { findFirst: () => activeRun },
    });
    expect(await lifecycle(tx).retryFailedClipExport({ projectId: PROJECT, exportId: EXPORT, expectedRetryCount: 0, variantIds: ["v1"] })).toBe(true);
    const [event, ...rest] = events(writes);
    expect(rest).toEqual([]);
    expect(event).toMatchObject({ workflowRunId: ACTIVE, status: "running", progress: 40 });
    expect(event?.payload.changes).toEqual([{ kind: "project" }]);
  }));

  test("a new export handed to the active run names the Project once; handing it over again names nothing", bindServiceTestEnvironment(async () => {
    quietDispatch();
    for (const [assignedTo, expected] of [[null, 1], [ACTIVE, 0]] as const) {
      const exported = { id: EXPORT, projectId: PROJECT, workspaceId: WORKSPACE, retryCount: 0, createdAt: NOW, workflowRunId: assignedTo,
        variants: [{ render: { id: "r1", status: "pending", workflowRunId: null, exportVariantId: "v1" } }] };
      const { tx, writes } = proxyTransaction({
        clipExport: { findFirst: () => exported },
        workflowRun: { findMany: () => [], findFirst: () => activeRun },
        executionEpoch: { findUniqueOrThrow: () => ({ id: 1, epoch: 1, changedAt: new Date(0) }) },
      });
      await lifecycle(tx).handoffClipExportWithinTransaction(tx, EXPORT, WORKSPACE);
      expect(events(writes)).toHaveLength(expected);
      if (expected) expect(events(writes)[0]?.payload.changes).toEqual([{ kind: "project" }]);
    }
  }));
});
