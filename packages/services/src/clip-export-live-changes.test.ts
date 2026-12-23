import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import { syncClipExportAggregate } from "./clip-export-aggregates";
import { clipExportService } from "./clip-export.service";
import { withExecutionDispatches } from "./execution-dispatch-runtime";
import * as renderGroups from "./render-group-lifecycle";
import { isExportRun, isPackageRun } from "./render-run-kind";
import * as watermarks from "./watermark-clearance";
import { WorkflowRunLifecycle } from "./workflow-run-lifecycle";
import { workspaceService } from "./workspace.service";

/**
 * An export that changes outside a render attempt (cancelled, queued again) must
 * reach the Project's live channel, and the command that changed it must deliver
 * that event itself. The services are real over a fake at the Prisma boundary.
 */

const SCOPE = { actorUserId: "00000000-0000-4000-8000-000000000001", workspaceId: "00000000-0000-4000-8000-0000000000aa" };
const PROJECT = "00000000-0000-4000-8000-0000000000b1";
const CLIP = "00000000-0000-4000-8000-0000000000c1";
const EXPORT = "00000000-0000-4000-8000-0000000000e1";
const RUN = "00000000-0000-4000-8000-0000000000f1";
const NOW = new Date("2026-12-23T12:00:00.000Z");

const restores: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of restores.splice(0)) spy.mockRestore();
});

type Handler = (args: never) => unknown;
interface EventRow { id: string; seq: number; dedupeKey: string; payload: Record<string, unknown> }

/** Every unlisted read finds nothing; `rows` gives the few that matter. Events and outbox rows are recorded. */
function fakeDatabase(rows: Record<string, Record<string, Handler>>) {
  const events: EventRow[] = [];
  const statements: string[] = [];
  /** The idempotency keys of the runs that were admitted. */
  const runKeys: string[] = [];
  const dispatches = new Map<string, Record<string, unknown>>();
  const defaults: Record<string, Handler> = {
    findUnique: () => null, findFirst: () => null, findMany: () => [], count: () => 0,
    create: (args: { data: unknown }) => args.data, update: (args: { data: unknown }) => args.data, updateMany: () => ({ count: 1 }),
  };
  const builtin: Record<string, Record<string, Handler>> = {
    executionEpoch: { findUniqueOrThrow: () => ({ epoch: 1 }) },
    executionDispatch: { findMany: ({ where }: { where: { id: { in: string[] } } }) => where.id.in.filter((id) => dispatches.has(id)).map((id) => ({ id })) },
    workflowEvent: {
      create: ({ data }: { data: Omit<EventRow, "id"> }) => {
        const row = { ...data, id: crypto.randomUUID() };
        events.push(row);
        return row;
      },
    },
  };
  const queryRaw = async (first: TemplateStringsArray | { text: string }, ...values: unknown[]) => {
    const sql = Array.isArray(first) ? first.join("?") : (first as { text: string }).text;
    statements.push(sql.replace(/\s+/g, " ").trim());
    if (sql.includes('INSERT INTO "ExecutionDispatch"')) {
      const [id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt] = values;
      const row = { id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt, deliveryAttempts: 0 };
      dispatches.set(String(id), row);
      return [row];
    }
    if (sql.includes('INSERT INTO "WorkflowRun"')) {
      runKeys.push(String(values[2]));
      return [{ id: values[0] }];
    }
    if (sql.includes('UPDATE "Project"')) return [{ workflowEventSeq: events.length + 1 }];
    if (sql.includes('AS "first"')) return [{ first: events[0]?.seq ?? null, last: events.at(-1)?.seq ?? null }];
    if (sql.includes('"ExecutionEpoch"')) return [{ epoch: 1, admissionOpen: true }];
    if (sql.includes("clock_timestamp()")) return [{ databaseNow: NOW }];
    if (sql.includes('FROM "ClipRender" r')) return [{ id: "render-0" }];
    return [];
  };
  const client: object = new Proxy({}, {
    get(_target, model: string) {
      if (model === "then") return undefined;
      if (model === "$queryRaw") return queryRaw;
      if (model === "$transaction") return (work: (tx: unknown) => Promise<unknown>) => work(client);
      return new Proxy({}, {
        get: (_inner, method: string) => async (args: never) => {
          const handler = rows[model]?.[method] ?? builtin[model]?.[method] ?? defaults[method];
          if (!handler) throw new Error(`unexpected ${model}.${method}`);
          return handler(args);
        },
      });
    },
  });
  /** Runs one request; `drained` are the progress ranges it delivered itself after its commit. */
  const request = async <T>(work: () => Promise<T>) => {
    const drained: string[] = [];
    const database = createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) });
    const value = await withDatabaseScope(database, () => withExecutionDispatches(work, {
      deliver: async (ids) => {
        for (const id of ids) {
          const row = dispatches.get(id)!;
          if (row.kind === "project_progress" && String(row.subjectId).startsWith("pe1.")) drained.push(String(row.subjectId));
        }
      },
    }));
    return { value, drained };
  };
  return { client, events, statements, runKeys, request };
}

const liveRun = { id: RUN, projectId: PROJECT, stage: "clip_rendering", attemptId: null, status: "waiting", progress: 40, generation: 1, deploymentEpoch: 1,
  createdAt: NOW, nextAttemptAt: null, project: { sourceRevision: 1 } };

describe("cancelling an export", () => {
  const cancel = () => clipExportService.cancelQueuedOperation(SCOPE, EXPORT);
  const database = (pending: number) => fakeDatabase({
    clipExport: { findFirst: () => ({ projectId: PROJECT, clipId: CLIP, workflowRunId: RUN }) },
    clipExportVariant: { updateMany: () => ({ count: pending }), findMany: () => [{ id: "variant-0", status: "failed", errorCode: "MCP_CANCELLED" }] },
    // Another render run of the Project is live beside the export's own.
    workflowRun: { findMany: () => [{ ...liveRun, id: "00000000-0000-4000-8000-0000000000f2", progress: 70 }, liveRun] },
  });
  const authorize = () => restores.push(spyOn(workspaceService, "requireActor").mockImplementation((async () => ({ ...SCOPE })) as never));

  test("tells open pages which export failed, and delivers it with the request", async () => {
    authorize();
    const db = database(1);
    const { value, drained } = await db.request(cancel);
    expect(value).toBe(true);
    expect(db.events).toHaveLength(1);
    // The run itself goes on: other clips may still be rendering in it.
    expect(db.events[0]!.payload).toMatchObject({ projectId: PROJECT, workflowRunId: RUN, stage: "clip_rendering", status: "waiting", progress: 40,
      changes: [{ kind: "export", id: EXPORT, clipId: CLIP, status: "failed" }] });
    expect(drained).toHaveLength(1);
  });

  test("holds the Project admission lock before it locks the export's renders", async () => {
    authorize();
    const db = database(1);
    await db.request(cancel);
    const project = db.statements.findIndex((sql) => sql.startsWith('SELECT "id" FROM "Project"') && sql.endsWith("FOR UPDATE"));
    const renders = db.statements.findIndex((sql) => sql.includes('FROM "ClipRender" r'));
    expect(project).toBeGreaterThanOrEqual(0);
    expect(renders).toBeGreaterThan(project);
  });

  test("says nothing when there was nothing left to cancel", async () => {
    authorize();
    const db = database(0);
    const { value, drained } = await db.request(cancel);
    expect(value).toBe(false);
    expect(db.events).toEqual([]);
    expect(drained).toEqual([]);
  });
});

describe("queueing a failed export again", () => {
  const retry = (db: Pick<ReturnType<typeof fakeDatabase>, "client" | "request">) => db.request(() => new WorkflowRunLifecycle({ prisma: db.client as never })
    .retryFailedClipExport({ projectId: PROJECT, exportId: EXPORT, expectedRetryCount: 0, variantIds: ["variant-0"] }));
  const database = (active: object | null) => {
    const assigned: unknown[] = [];
    return { assigned, ...fakeDatabase({
    clipExport: { update: () => ({ retryCount: 1, clipId: CLIP }) },
    clipRender: { updateMany: ({ data }: { data: { workflowRunId: string | null } }) => { if (data.workflowRunId) assigned.push(data.workflowRunId); return { count: 1 }; } },
    clipExportVariant: { findMany: () => [{ id: "variant-0", exportId: EXPORT, status: "failed" }] },
    workflowRun: { findFirst: () => active, findUniqueOrThrow: () => liveRun },
    }) };
  };

  test("gets a run of its own that starts at once, whatever else the Project renders", async () => {
    const db = database(liveRun);
    const { value, drained } = await retry(db);
    expect(value).toBe(true);
    // `waiting` from the start: the live index keeps the one queued render run for the clips.
    expect(db.events.map((event) => event.payload)).toEqual([expect.objectContaining({ stage: "clip_rendering", status: "waiting", progress: 0, changes: [{ kind: "project" }] })]);
    expect(db.assigned).toEqual([db.events[0]!.payload.workflowRunId]);
    expect(drained).toHaveLength(1);
  });

  test("on a new run adds nothing to its admission event, which already re-reads the Project's exports", async () => {
    const db = database(null);
    const { drained } = await retry(db);
    expect(db.events.map((event) => event.payload.changes)).toEqual([[{ kind: "project" }]]);
    expect(drained).toHaveLength(1);
  });
});

describe("creating an export", () => {
  const create = async (active: object | null, workflowRunId: string | null = null, kind = "video") => (await handoff(active, workflowRunId, kind)).events.map((event) => event.payload.changes);
  const handoff = async (active: object | null, workflowRunId: string | null, kind: string) => {
    const db = fakeDatabase({
      clipExport: { findFirst: () => ({ id: EXPORT, projectId: PROJECT, clipId: CLIP, kind, retryCount: 0, createdAt: NOW, variants: [{ render: { id: "render-0", status: "pending", workflowRunId } }] }) },
      executionEpoch: { findUniqueOrThrow: () => ({ epoch: 1, changedAt: new Date(0) }) },
      workflowRun: { findFirst: () => active, findUniqueOrThrow: () => liveRun, update: () => liveRun },
    });
    await db.request(() => (db.client as { $transaction(work: (tx: never) => Promise<void>): Promise<void> }).$transaction((tx) =>
      new WorkflowRunLifecycle({ prisma: db.client as never }).handoffClipExportWithinTransaction(tx, EXPORT, SCOPE.workspaceId)));
    return db;
  };

  test("never joins a run it does not already belong to, so it never waits behind the clips", async () => {
    expect(await create(liveRun)).toEqual([[{ kind: "project" }]]);
  });

  test("on a new run, or when its work already has a run, adds nothing", async () => {
    expect(await create(null)).toEqual([[{ kind: "project" }]]);
    expect(await create(liveRun, RUN)).toEqual([]);
  });

  test("an Editor Package gets a run that says so for as long as it exists", async () => {
    const [video, pack] = [await handoff(null, null, "video"), await handoff(null, null, "editor_package")].map((db) => ({ idempotencyKey: db.runKeys[0]! }));
    expect(video!.idempotencyKey).toBe(`export:${EXPORT}:0`);
    expect([isExportRun(video!), isPackageRun(video!)]).toEqual([true, false]);
    expect([isExportRun(pack!), isPackageRun(pack!)]).toEqual([true, true]);
  });
});

describe("telling people that videos are ready", () => {
  /** Settles a run that finished one render, with `others` as the Project's other live runs. */
  const settle = async (idempotencyKey: string, others: string[] = []) => {
    const lifecycle = new WorkflowRunLifecycle({ prisma: {} as never });
    const told: unknown[] = [];
    const stub = (target: object, method: string, value: unknown) => restores.push(spyOn(target as never, method as never).mockImplementation((async () => value) as never));
    stub(renderGroups, "renderGroupParentSettlement", { eligible: true, notify: true, requested: 1, succeeded: 1, failed: 0, superseded: 0, progress: 100 });
    stub(watermarks, "clearProjectWatermarksWithinTransaction", undefined);
    stub(lifecycle, "settleTerminalRenderLineage", { status: "completed", errorCode: null, requested: 1, succeeded: 1, failed: 0, superseded: 0, notification: "clips_ready" });
    stub(lifecycle, "emitFinishedOperations", undefined);
    stub(lifecycle, "admitLateRenderFollowUp", null);
    restores.push(spyOn(lifecycle as never, "appendEvent" as never).mockImplementation((async (_tx: never, event: { notification?: string }) => { told.push(event.notification); }) as never));
    const db = fakeDatabase({ workflowRun: {
      findUniqueOrThrow: () => ({ ...liveRun, idempotencyKey }),
      count: ({ where }: { where: { NOT?: { idempotencyKey: { startsWith: string } } } }) => others.filter((key) => !where.NOT || !key.startsWith(where.NOT.idempotencyKey.startsWith)).length,
    } });
    // The rows a run rendered can be gone by now, as after a failed package was made again: every read here finds none.
    await (lifecycle as unknown as { settleRenderWorkSetWithinTransaction(tx: unknown, ref: object): Promise<unknown> })
      .settleRenderWorkSetWithinTransaction(db.client, { workflowRunId: RUN, projectId: PROJECT, eventId: RUN });
    return told;
  };

  test("an Editor Package's run tells nobody, and never keeps an export from telling", async () => {
    expect(await settle(`export-package:${EXPORT}`)).toEqual([undefined]);
    expect(await settle(`export:${EXPORT}:0`, [`export-package:${EXPORT}`])).toEqual(["clips_ready"]);
    expect(await settle(`export:${EXPORT}:0`, [`export:${CLIP}:0`])).toEqual([undefined]);
    expect(await settle("render-1", [`export:${CLIP}:0`])).toEqual(["clips_ready"]);
  });
});

test("a settled run leaves late renders to the clips' live run, and drains them itself when there is none", async () => {
  const settle = async (clipsRun: object | null) => {
    const asked: unknown[] = [];
    const db = fakeDatabase({
      clipRender: { findFirst: () => ({ id: "render-0" }) },
      workflowRun: { findFirst: ({ where }: { where: { NOT?: unknown } }) => { asked.push(where.NOT); return clipsRun; }, findUniqueOrThrow: () => liveRun },
    });
    const lifecycle = new WorkflowRunLifecycle({ prisma: db.client as never }) as unknown as { admitLateRenderFollowUp(tx: unknown, attempt: { workflowRunId: string; projectId: string }): Promise<string | null> };
    const { value } = await db.request(() => lifecycle.admitLateRenderFollowUp(db.client, { workflowRunId: RUN, projectId: PROJECT }));
    // Another export's run takes no late work, so it does not count.
    expect(asked).toEqual([["export:", "export-retry:", "export-package:"].map((startsWith) => ({ idempotencyKey: { startsWith } }))]);
    return { followUp: value, events: db.events.map((event) => event.payload.status) };
  };
  expect(await settle(liveRun)).toEqual({ followUp: null, events: [] });
  expect(await settle(null)).toEqual({ followUp: expect.any(String), events: ["queued"] });
});

test("an export's run freezes only the renders it was admitted with; the clips' run adopts every unassigned one", async () => {
  const adopted = async (idempotencyKey: string) => {
    const db = fakeDatabase({ workflowRun: { findUniqueOrThrow: () => ({ idempotencyKey, renderWorkSetFrozenAt: null }) } });
    const lifecycle = new WorkflowRunLifecycle({ prisma: db.client as never }) as unknown as { beginRenderWorkSetWithinTransaction(tx: unknown, attempt: { workflowRunId: string; projectId: string }): Promise<unknown> };
    await lifecycle.beginRenderWorkSetWithinTransaction(db.client, { workflowRunId: RUN, projectId: PROJECT });
    return db.statements.some((sql) => sql.includes('render."workflowRunId" IS NULL'));
  };
  expect(await adopted(`export:${EXPORT}:0`)).toBe(false);
  expect(await adopted(`export-retry:${EXPORT}:1`)).toBe(false);
  expect(await adopted(`export-package:${EXPORT}`)).toBe(false);
  expect(await adopted(`drain-${RUN}`)).toBe(true);
});

test("a format that settles never lowers the percent the renderer reported, and an export asked for again starts over", async () => {
  const progressAfter = async (status: string, progress: number) => {
    let written: number | undefined;
    await syncClipExportAggregate({
      $queryRaw: async () => [{ status, progress }],
      clipExportVariant: { findMany: async () => [{ id: "variant-0", status: "rendering", errorCode: null }], findUnique: async () => null },
      clipExport: { update: async ({ data }: { data: { progress: number } }) => { written = data.progress; } },
    } as never, EXPORT);
    return written;
  };
  expect(await progressAfter("rendering", 54)).toBe(54);
  expect(await progressAfter("failed", 100)).toBe(5);
});
