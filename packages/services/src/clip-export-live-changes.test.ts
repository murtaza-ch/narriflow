import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import { syncClipExportAggregate } from "./clip-export-aggregates";
import { clipExportService } from "./clip-export.service";
import { withExecutionDispatches } from "./execution-dispatch-runtime";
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
    if (sql.includes('INSERT INTO "WorkflowRun"')) return [{ id: values[0] }];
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
  return { client, events, statements, request };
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
  const retry = (db: ReturnType<typeof fakeDatabase>) => db.request(() => new WorkflowRunLifecycle({ prisma: db.client as never })
    .retryFailedClipExport({ projectId: PROJECT, exportId: EXPORT, expectedRetryCount: 0, variantIds: ["variant-0"] }));
  const database = (active: object | null) => fakeDatabase({
    clipExport: { update: () => ({ retryCount: 1, clipId: CLIP }) },
    clipExportVariant: { findMany: () => [{ id: "variant-0", exportId: EXPORT, status: "failed" }] },
    workflowRun: { findFirst: () => active, findUniqueOrThrow: () => liveRun },
  });

  test("on a run that is already live tells open pages which export is queued", async () => {
    const db = database(liveRun);
    const { value, drained } = await retry(db);
    expect(value).toBe(true);
    expect(db.events.map((event) => event.payload)).toEqual([expect.objectContaining({ workflowRunId: RUN, stage: "clip_rendering", status: "waiting", progress: 40,
      changes: [{ kind: "export", id: EXPORT, clipId: CLIP, status: "pending" }] })]);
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
  const create = async (active: object | null, workflowRunId: string | null = null) => {
    const db = fakeDatabase({
      clipExport: { findFirst: () => ({ id: EXPORT, projectId: PROJECT, clipId: CLIP, retryCount: 0, createdAt: NOW, variants: [{ render: { id: "render-0", status: "pending", workflowRunId } }] }) },
      executionEpoch: { findUniqueOrThrow: () => ({ epoch: 1, changedAt: new Date(0) }) },
      workflowRun: { findFirst: () => active, findUniqueOrThrow: () => liveRun, update: () => liveRun },
    });
    await db.request(() => (db.client as { $transaction(work: (tx: never) => Promise<void>): Promise<void> }).$transaction((tx) =>
      new WorkflowRunLifecycle({ prisma: db.client as never }).handoffClipExportWithinTransaction(tx, EXPORT, SCOPE.workspaceId)));
    return db.events.map((event) => event.payload.changes);
  };

  test("on a run that is already live tells open pages about the new export", async () => {
    expect(await create(liveRun)).toEqual([[{ kind: "export", id: EXPORT, clipId: CLIP, status: "pending" }]]);
  });

  test("joins only a run that has not frozen its renders, so it never waits behind one that has", async () => {
    const asked: unknown[] = [];
    const db = fakeDatabase({
      clipExport: { findFirst: () => ({ id: EXPORT, projectId: PROJECT, clipId: CLIP, retryCount: 0, createdAt: NOW, variants: [{ render: { id: "render-0", status: "pending", workflowRunId: null } }] }) },
      executionEpoch: { findUniqueOrThrow: () => ({ epoch: 1, changedAt: new Date(0) }) },
      workflowRun: { findFirst: ({ where }: { where: { OR?: unknown } }) => { asked.push(where.OR); return null; }, findUniqueOrThrow: () => liveRun, update: () => liveRun },
    });
    await db.request(() => (db.client as { $transaction(work: (tx: never) => Promise<void>): Promise<void> }).$transaction((tx) =>
      new WorkflowRunLifecycle({ prisma: db.client as never }).handoffClipExportWithinTransaction(tx, EXPORT, SCOPE.workspaceId)));
    expect(asked).toEqual([[{ status: { in: ["queued", "running"] } }, { status: "waiting", renderWorkSetFrozenAt: null }]]);
    expect(db.statements.filter((sql) => sql.startsWith('INSERT INTO "WorkflowRun"'))).toHaveLength(1);
  });

  test("on a new run, or when its work already has a run, adds nothing", async () => {
    expect(await create(null)).toEqual([[{ kind: "project" }]]);
    expect(await create(liveRun, RUN)).toEqual([]);
  });
});

test("late renders join the run an export already queued, since a second queued run would break the live index", async () => {
  const db = fakeDatabase({
    clipRender: { findFirst: () => ({ id: "render-0" }) },
    workflowRun: { findFirst: () => ({ ...liveRun, status: "queued" }), findUniqueOrThrow: () => ({ ...liveRun, status: "queued" }) },
  });
  const settle = new WorkflowRunLifecycle({ prisma: db.client as never }) as unknown as { admitLateRenderFollowUp(tx: unknown, attempt: { workflowRunId: string; projectId: string }): Promise<string | null> };
  const { value } = await db.request(() => settle.admitLateRenderFollowUp(db.client, { workflowRunId: "00000000-0000-4000-8000-0000000000f2", projectId: PROJECT }));
  expect(value).toBe(RUN);
  expect(db.statements.filter((sql) => sql.startsWith('INSERT INTO "WorkflowRun"'))).toEqual([]);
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
