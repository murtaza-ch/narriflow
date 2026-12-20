import { describe, expect, test } from "bun:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import type { ExecutorMutationContext } from "./executor-domain-control";
import { IngestJobLifecycle, ingestDownloadPercent, type IngestJobLifecycleDependencies } from "./ingest-job-lifecycle";
import { renderGroupExportIdentity } from "./render-group-contract";
import { RenderGroupLifecycle, type RenderGroupExecutionReference } from "./render-group-lifecycle";
import { bindServiceTestEnvironment } from "./runtime-test-support";

const NOW = new Date("2026-12-21T12:00:00.000Z");
const PROJECT = "00000000-0000-4000-8000-000000000001";
const JOB = "00000000-0000-4000-8000-000000000002";
const TOKEN = "00000000-0000-4000-8000-000000000003";
const OWNER = "00000000-0000-4000-8000-000000000004";
const RUN = "00000000-0000-4000-8000-0000000000a1";
const GEN = "00000000-0000-4000-8000-0000000000a2";
const GROUP_A = "00000000-0000-4000-8000-0000000000a3";
const GROUP_B = "00000000-0000-4000-8000-0000000000a4";
const TOKEN_B = "00000000-0000-4000-8000-0000000000a5";
const CLIP_A = "00000000-0000-4000-8000-0000000000c1";
const CLIP_B = "00000000-0000-4000-8000-0000000000c2";

/** A recorded event ends the command at `STOP`; its outbox dispatch is not under test. */
const STOP = new Error("stop_after_event");
type Handlers = Record<string, Record<string, (args: never) => unknown>>;

function fakeTransaction(rows: Handlers) {
  const created: Array<Record<string, unknown>> = [];
  const writes: string[] = [];
  const defaults: Record<string, (args: never) => unknown> = {
    findUnique: () => null, findFirst: () => null, findMany: () => [], count: () => 0,
    update: (args: { data: unknown }) => args.data, updateMany: () => ({ count: 1 }),
  };
  const tx = new Proxy({}, {
    get(_target, model: string) {
      if (model === "then") return undefined;
      if (model === "$queryRaw") return async () => [{ now: NOW, workflowEventSeq: 9 }];
      return new Proxy({}, {
        get(_inner, method: string) {
          return async (args: never) => {
            if (["create", "update", "updateMany", "upsert", "delete"].includes(method)) writes.push(`${model}.${method}`);
            if (model === "workflowEvent" && method === "create") {
              created.push((args as { data: Record<string, unknown> }).data);
              throw STOP;
            }
            const handler = rows[model]?.[method] ?? defaults[method];
            if (!handler) throw new Error(`unexpected ${model}.${method}`);
            return handler(args);
          };
        },
      });
    },
  });
  return { tx: tx as Prisma.TransactionClient, created, writes };
}

/** Runs a command; a written event ends it at `STOP`, a silent one returns undefined. */
const settle = (run: Promise<unknown>) => run.then((result) => expect(result).toBeUndefined(), (error) => expect(error).toBe(STOP));

describe("ingest download progress", () => {
  const reference = { dispatchId: "00000000-0000-4000-8000-000000000005", deploymentEpoch: 1, kind: "modal_execution",
    subject: { kind: "ingest_job", id: JOB }, generation: 1, inputHash: "a".repeat(64) } as unknown as ExecutionDispatchReference;
  const ref = { id: JOB, projectId: PROJECT, generation: 1, deploymentEpoch: 1, sourceRevision: 1, attemptToken: TOKEN };
  const context = { reference, attemptToken: TOKEN, owner: OWNER, now: NOW, leaseExpiresAt: NOW, operationDeadlineAt: NOW, functionName: "fetch_source" } as ExecutorMutationContext;
  const lifecycle = () => new IngestJobLifecycle({ now: () => NOW } as unknown as IngestJobLifecycleDependencies);
  function transaction(input: { jobType?: string; startedAt?: Date | null; latest?: { stage: string; progress: number } | null }) {
    return fakeTransaction({
      ingestJob: { findFirst: () => ({ id: JOB, projectId: PROJECT, jobType: input.jobType ?? "link_import", startedAt: input.startedAt ?? null }) },
      project: { update: () => ({ workflowEventSeq: 9 }) },
      workflowEvent: { findFirst: () => input.latest ?? null },
    });
  }

  test("maps the downloaded share into the downloading band", () => {
    expect([0, 10, 50, 100, 140, Number.NaN].map(ingestDownloadPercent)).toEqual([10, 16, 40, 70, 70, 10]);
  });

  test("a fetch starts downloading at 10 and an upload starts normalizing", bindServiceTestEnvironment(async () => {
    const fetch = transaction({});
    await settle(lifecycle().startExecution(fetch.tx, ref, context));
    expect(fetch.created).toMatchObject([{ stage: "ingest_downloading", status: "running", progress: 10, dedupeKey: `ingest:${JOB}:${TOKEN}:downloading` }]);
    const upload = transaction({ jobType: "upload_finalize" });
    await settle(lifecycle().startExecution(upload.tx, ref, context));
    expect(upload.created).toMatchObject([{ stage: "ingest_normalizing", progress: 75 }]);
  }));

  test("a started job emits no second phase event", bindServiceTestEnvironment(async () => {
    const started = transaction({ startedAt: NOW });
    await settle(lifecycle().startExecution(started.tx, ref, context));
    expect(started.created).toEqual([]);
  }));

  test("an advancing download percent writes one event", bindServiceTestEnvironment(async () => {
    const { tx, created } = transaction({ latest: { stage: "ingest_downloading", progress: 10 } });
    await settle(lifecycle().progressExecution(tx, ref, context, { phase: "downloading", progress: 50 }));
    expect(created).toMatchObject([{ stage: "ingest_downloading", status: "running", progress: 40, dedupeKey: `ingest:${JOB}:${TOKEN}:downloading:40` }]);
  }));

  test("a percent that does not advance, another phase, or a report after the download writes nothing", bindServiceTestEnvironment(async () => {
    for (const [latest, phase] of [[{ stage: "ingest_downloading", progress: 40 }, "downloading"], [{ stage: "ingest_downloading", progress: 10 }, "encoding"],
      [{ stage: "ingest_normalizing", progress: 75 }, "downloading"], [null, "downloading"]] as const) {
      const { tx, created, writes } = transaction({ latest });
      await settle(lifecycle().progressExecution(tx, ref, context, { phase, progress: 50 }));
      expect(created).toEqual([]);
      expect(writes).toEqual([]);
    }
  }));
});

describe("render progress from running groups", () => {
  const reference = { dispatchId: "00000000-0000-4000-8000-000000000006", deploymentEpoch: 1, kind: "modal_execution",
    subject: { kind: "render_group", id: GROUP_A }, generation: 1, inputHash: "b".repeat(64) } as unknown as ExecutionDispatchReference;
  const ref = { workflowRunId: RUN, workSetGeneration: GEN, groupId: GROUP_A, projectId: PROJECT, generation: 1, deploymentEpoch: 1, attemptToken: TOKEN } as RenderGroupExecutionReference;
  const context = { reference, attemptToken: TOKEN, owner: OWNER, now: NOW, leaseExpiresAt: NOW, operationDeadlineAt: NOW, functionName: "render_group" } as ExecutorMutationContext;
  const identity = (clipId: string) => renderGroupExportIdentity({ clipId, exportId: null, editorRevision: 3, resolution: "1080p", watermark: false });
  const render = (id: string, clipId: string, status: string) => ({ id, clipId, workflowRunId: RUN, resolution: "1080p", editorRevision: null, clip: { editorRevision: 3 },
    exportVariantId: null, exportVariant: null, status, failureDisposition: null, errorCode: null });
  /** Group A (this execution) and optionally group B, each with its members' render statuses. */
  function transaction(input: { a: string[]; b?: string[]; recorded?: string[]; latest?: number; rowProgress?: number }) {
    const groups = [{ id: GROUP_A, clipId: CLIP_A, token: TOKEN, statuses: input.a }, ...(input.b ? [{ id: GROUP_B, clipId: CLIP_B, token: TOKEN_B, statuses: input.b }] : [])];
    const renderId = (group: number, index: number) => `00000000-0000-4000-8000-0000000000${group}${index}`;
    const members = groups.flatMap((group, at) => group.statuses.map((_, index) => ({ groupId: group.id, clipRenderId: renderId(at + 1, index), invalidatedAt: null })));
    const renders = groups.flatMap((group, at) => group.statuses.map((status, index) => render(renderId(at + 1, index), group.clipId, status)));
    return fakeTransaction({
      workflowRun: { findUnique: () => ({ id: RUN, projectId: PROJECT, stage: "clip_rendering", status: "waiting", progress: input.rowProgress ?? 0, renderWorkSetGeneration: GEN }) },
      renderGroup: {
        findUnique: () => ({ id: GROUP_A, workflowRunId: RUN, workSetGeneration: GEN, status: "running", attemptToken: TOKEN, leaseOwner: OWNER,
          leaseExpiresAt: new Date(NOW.getTime() + 60_000), operationDeadlineAt: null }),
        findMany: () => groups.map(group => ({ id: group.id, workflowRunId: RUN, clipId: group.clipId, exportIdentity: identity(group.clipId), chargedAttemptCount: 1, attemptToken: group.token })),
      },
      renderGroupMember: { findMany: () => members },
      clipRender: { findMany: () => renders },
      workflowEvent: {
        findMany: () => (input.recorded ?? []).map(dedupeKey => ({ dedupeKey })),
        findFirst: () => input.latest === undefined ? null : { progress: input.latest },
      },
    });
  }
  const lifecycle = () => new RenderGroupLifecycle({ prisma: {} as PrismaClient });

  test("adds every running group's recorded share to the settled members", bindServiceTestEnvironment(async () => {
    const { tx, created } = transaction({ a: ["rendering"], b: ["rendering"], recorded: [`${RUN}:${TOKEN_B}:child_progress:30`] });
    await settle(lifecycle().progressExecution(tx, ref, context, { phase: "encoding", progress: 50 }));
    // 90 × (0 settled + 0.5 + 0.3) / 2 requested.
    expect(created).toMatchObject([{ stage: "clip_rendering", status: "waiting", progress: 36, dedupeKey: `${RUN}:${TOKEN}:child_progress:50` }]);
  }));

  test("a member the group already settled counts once", bindServiceTestEnvironment(async () => {
    const { tx, created } = transaction({ a: ["completed", "rendering"] });
    await settle(lifecycle().progressExecution(tx, ref, context, { phase: "encoding", progress: 75 }));
    // 90 × (1 settled + max(0, 0.75 × 2 − 1)) / 2.
    expect(created).toMatchObject([{ progress: 68 }]);
  }));

  test("a report that does not raise the run's render percent writes nothing", bindServiceTestEnvironment(async () => {
    for (const stored of [{ latest: 45 }, { rowProgress: 45 }, { latest: 44, recorded: [`${RUN}:${TOKEN}:child_progress:99`] }]) {
      const { tx, created, writes } = transaction({ a: ["rendering"], ...stored });
      await settle(lifecycle().progressExecution(tx, ref, context, { phase: "encoding", progress: 50 }));
      if ("recorded" in stored) {
        // A late, lower report keeps the group's higher recorded share: 90 × 0.99 = 89.
        expect(created).toMatchObject([{ progress: 89, dedupeKey: `${RUN}:${TOKEN}:child_progress:99` }]);
        continue;
      }
      expect(created).toEqual([]);
      expect(writes).toEqual([]);
    }
  }));

  test("a lost lease refuses the report as before", bindServiceTestEnvironment(async () => {
    const { tx, created } = transaction({ a: ["rendering"] });
    const stale = { ...context, owner: "00000000-0000-4000-8000-0000000000ff" };
    await expect(lifecycle().progressExecution(tx, ref, stale, { phase: "encoding", progress: 50 })).rejects.toMatchObject({ name: "RenderGroupAttemptLost" });
    expect(created).toEqual([]);
  }));
});
