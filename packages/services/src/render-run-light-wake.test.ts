import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { PrismaClient } from "@prisma/client";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { executionDispatchIdentity } from "./execution-dispatch";
import * as progressOutbox from "./progress-outbox";
import { renderGroupExportIdentity } from "./render-group-contract";
import { bindServiceTestEnvironment } from "./runtime-test-support";
import { appendWorkflowEvent } from "./workflow-event-append";
import { WorkflowRunLifecycle, type RenderRunSettlement } from "./workflow-run-lifecycle";

const NOW = new Date("2026-12-20T12:00:00.000Z");
const PROJECT = "00000000-0000-4000-8000-000000000001";
const CLIP = "00000000-0000-4000-8000-000000000002";
const RUN = "00000000-0000-4000-8000-0000000000a1";
const WORK_SET = "00000000-0000-4000-8000-0000000000a2";
const WORKSPACE = "00000000-0000-4000-8000-000000000003";
const PARENT_DISPATCH = "00000000-0000-4000-8000-0000000000a3";
const ADMITTED = "00000000-0000-4000-8000-0000000000b1";
const WAITING = "00000000-0000-4000-8000-0000000000b2";
const HASH = "a".repeat(64);
const reference: ExecutionDispatchReference = { dispatchId: PARENT_DISPATCH, deploymentEpoch: 1, kind: "render_run",
  subject: { kind: "workflow_run", id: RUN }, generation: 1, inputHash: HASH };
const exportIdentity = renderGroupExportIdentity({ clipId: CLIP, exportId: null, editorRevision: 1, resolution: "1080p", watermark: false });
const render = (index: number) => `00000000-0000-4000-8000-0000000000c${index}`;

type Group = { id: string; status: string; generation: number; deploymentEpoch: number; operationDeadlineAt: Date | null; chargedAttemptCount: number };
type Dispatch = { id: string; deliveryKey: string; deploymentEpoch: number; kind: string; subjectKind: string; subjectId: string; generation: number; inputHash: string; acknowledgedAt: Date | null };
type Event = { seq: number; workflowRunId: string; stage: string; status: string; progress: number; dedupeKey: string; payload: Record<string, unknown> };

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });
/** Stands in for the progress outbox and counts what reaches it. */
function quietOutbox() {
  const spy = spyOn(progressOutbox, "appendProgressEventDispatch").mockImplementation((async () => ({})) as never);
  spies.push(spy);
  return () => spy.mock.calls.length;
}

async function driver(group: Group, acknowledged = true): Promise<Dispatch> {
  const identity = { deploymentEpoch: group.deploymentEpoch, kind: "operation_driver" as const, subject: { kind: "render_group" as const, id: group.id }, generation: group.generation };
  return { id: crypto.randomUUID(), deliveryKey: (await executionDispatchIdentity(identity)).deliveryKey, deploymentEpoch: group.deploymentEpoch, kind: "operation_driver",
    subjectKind: "render_group", subjectId: group.id, generation: group.generation, inputHash: HASH, acknowledgedAt: acknowledged ? NOW : null };
}
async function watchdog(group: Group, acknowledged = true): Promise<Dispatch> {
  const identity = { deploymentEpoch: group.deploymentEpoch, kind: "operation_driver" as const, subject: { kind: "render_group" as const, id: group.id }, generation: group.generation,
    deadlineKind: "operation" as const, observedDeadlineAt: group.operationDeadlineAt! };
  return { ...(await driver(group, acknowledged)), deliveryKey: (await executionDispatchIdentity(identity)).deliveryKey };
}

/** A render run with one group admitted to a slot and one still waiting for one.
 * Every statement and write is recorded; nothing here takes a lock it does not name. */
async function world(change: { deadline?: Date; groups?: (groups: Group[]) => Group[]; dispatches?: (dispatches: Dispatch[], groups: Group[]) => Promise<Dispatch[]>;
  runStatusAtLock?: string; events?: Event[]; epochAtLock?: number; accessLostAtLock?: boolean; lockedPath?: "real"; run?: Record<string, unknown>;
  /** Runs as the wake takes the Project row: what committed while it waited for it. */
  onProjectLock?: (events: Event[]) => void } = {}) {
  const admitted: Group = { id: ADMITTED, status: "running", generation: 2, deploymentEpoch: 1, operationDeadlineAt: change.deadline ?? new Date(NOW.getTime() + 30 * 60_000), chargedAttemptCount: 1 };
  const waiting: Group = { id: WAITING, status: "queued", generation: 1, deploymentEpoch: 1, operationDeadlineAt: null, chargedAttemptCount: 0 };
  const groups = change.groups ? change.groups([admitted, waiting]) : [admitted, waiting];
  const standard = [await driver(admitted), await watchdog(admitted), await driver(waiting)];
  const dispatches = change.dispatches ? await change.dispatches(standard, groups) : standard;
  const members = [{ groupId: ADMITTED, clipRenderId: render(1), invalidatedAt: null }, { groupId: ADMITTED, clipRenderId: render(2), invalidatedAt: null },
    { groupId: WAITING, clipRenderId: render(3), invalidatedAt: null }];
  const variants = [{ id: render(1), status: "completed" }, { id: render(2), status: "rendering" }, { id: render(3), status: "pending" }].map(variant => ({ ...variant,
    clipId: CLIP, workflowRunId: RUN, resolution: "1080p", editorRevision: null, failureDisposition: null, clip: { editorRevision: 1 }, exportVariant: null, exportVariantId: null }));
  const run = { id: RUN, projectId: PROJECT, stage: "clip_rendering", status: "waiting", generation: 1, deploymentEpoch: 1, requestedCount: 3, progress: 0,
    renderWorkSetGeneration: WORK_SET, renderWorkSetFrozenAt: NOW, attemptId: null, project: { ingestStatus: "ready", sourceStorageKey: "sources/a.mp4", workspaceId: WORKSPACE }, ...change.run };
  const events: Event[] = [...(change.events ?? [])];
  const sql: string[] = [];
  const writes: string[] = [];
  let locked = false;
  const rows: Record<string, Record<string, (args: never) => unknown>> = {
    workflowRun: { findUnique: () => locked && change.runStatusAtLock ? { ...run, status: change.runStatusAtLock } : run, findUniqueOrThrow: () => run,
      update: ({ data }: { data: Record<string, unknown> }) => Object.assign(run, data) },
    renderGroup: { findMany: ({ where }: { where: { status?: { in: string[] }; id?: { in: string[] } } }) => groups
      .filter(group => (!where.status || where.status.in.includes(group.status)) && (!where.id || where.id.in.includes(group.id)))
      .map(group => ({ leaseExpiresAt: null, nextAttemptAt: null, settledAt: null, attemptToken: null, attemptProgress: null, workSetGeneration: WORK_SET, ...group, workflowRunId: RUN, clipId: CLIP, exportIdentity })) },
    renderGroupMember: { findMany: ({ where }: { where: { groupId: { in: string[] } } }) => members.filter(member => where.groupId.in.includes(member.groupId)) },
    clipRender: { findMany: ({ where }: { where: { id?: { in: string[] } } }) => variants.filter(variant => !where.id || where.id.in.includes(variant.id)) },
    executionDispatch: { findMany: ({ where }: { where: { deliveryKey: { in: string[] } } }) => dispatches.filter(row => where.deliveryKey.in.includes(row.deliveryKey)),
      findFirstOrThrow: () => ({ id: PARENT_DISPATCH }) },
    // An expiry or Workspace closure that commits while the counts are read is seen once the row is locked.
    project: { findFirst: () => locked && change.accessLostAtLock ? null : { id: PROJECT } },
    workflowEvent: {
      findUnique: ({ where }: { where: { dedupeKey: string } }) => events.find(event => event.dedupeKey === where.dedupeKey) ?? null,
      findFirst: ({ where }: { where: { workflowRunId: string; stage: string } }) => events.filter(event => event.workflowRunId === where.workflowRunId && event.stage === where.stage)
        .sort((left, right) => right.seq - left.seq)[0] ?? null,
      create: ({ data }: { data: Event }) => { events.push(data); return { ...data, id: crypto.randomUUID() }; },
    },
  };
  const query = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    sql.push(text);
    if (text.includes("FROM \"Project\"") && text.includes("FOR UPDATE")) { locked = true; change.onProjectLock?.(events); }
    // The fence the operator advances: the locked read sees its current value.
    if (text.includes("SELECT \"epoch\" FROM \"ExecutionEpoch\"")) return [{ epoch: text.includes("FOR SHARE") ? change.epochAtLock ?? 1 : 1 }];
    if (text.includes("INSERT INTO \"ExecutionDispatch\"")) {
      const [id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt] = values as [string, string, string, string, number, number, string, string, Date, string | null, string | null, Date | null];
      const row = { id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, nextDeliveryAt: NOW, deliveryAttempts: 0, acknowledgedAt: null,
        destinationId: null, wakeKind, deadlineKind, observedDeadlineAt, deadLetteredAt: null, errorCode: null };
      dispatches.push(row);
      writes.push("executionDispatch.insert");
      return [row];
    }
    if (text.includes("SELECT kind, id FROM (")) return [{ kind: "workflow_run", id: RUN }];
    if (text.includes("clock_timestamp")) return [{ databaseNow: NOW, now: NOW }];
    if (text.includes("SELECT * FROM \"ExecutionDispatch\" WHERE \"id\"")) return [{ id: PARENT_DISPATCH, deploymentEpoch: 1, kind: "render_run", subjectKind: "workflow_run",
      subjectId: RUN, generation: 1, inputHash: HASH, deliveryKey: "ed_parent", dueAt: NOW, nextDeliveryAt: NOW, deliveryAttempts: 1, acknowledgedAt: NOW, destinationId: "d",
      wakeKind: null, deadlineKind: null, observedDeadlineAt: null, deadLetteredAt: null, errorCode: null }];
    if (text.includes("UPDATE \"Project\"")) return [{ workflowEventSeq: Math.max(0, ...events.map(event => event.seq)) + 1 }];
    return [];
  };
  const db: Record<string, unknown> = new Proxy({}, {
    get(_target, model: string) {
      if (model === "then") return undefined;
      if (model === "$queryRaw") return query;
      if (model === "$transaction") return (operation: (tx: unknown) => Promise<unknown>) => operation(db);
      return new Proxy({}, {
        get(_inner, method: string) {
          return async (args: never) => {
            if (/^(create|update|upsert|delete)/.test(method)) writes.push(`${model}.${method}`);
            const handler = rows[model]?.[method];
            if (!handler) throw new Error(`unexpected ${model}.${method}`);
            return handler(args);
          };
        },
      });
    },
  });
  const lifecycle = new WorkflowRunLifecycle({ prisma: db as unknown as PrismaClient });
  const lockedSettlement: RenderRunSettlement = { kind: "settled", dispatchIds: [], outcome: { status: "completed", requested: 3, succeeded: 3, failed: 0, superseded: 0, followUpWorkflowRunId: null } };
  const locked_ = spyOn(lifecycle as never, "settleRenderRunLocked");
  if (change.lockedPath !== "real") locked_.mockImplementation((async () => lockedSettlement) as never);
  spies.push(locked_);
  return { lifecycle, db, sql, writes, events, lockedCalls: () => locked_.mock.calls.length, lockedSettlement, dispatches, run };
}

const LOCKS = [/pg_advisory_xact_lock/, /"WorkflowRun".*FOR (UPDATE|SHARE)/, /"RenderGroup".*FOR UPDATE/, /"RenderGroupMember".*FOR UPDATE/, /"ClipRender".*FOR UPDATE/];

describe("the light parent wake", () => {
  test("reports the counts without a Workspace, parent, group or member lock, and writes no WorkflowRun row", bindServiceTestEnvironment(async () => {
    quietOutbox();
    const f = await world();
    const settled = await f.lifecycle.settleRenderRun(reference);
    expect(f.lockedCalls()).toBe(0);
    for (const statement of f.sql) for (const lock of LOCKS) expect(statement).not.toMatch(lock);
    // The only row it writes is the event, ordered on the Project row.
    expect(f.writes).toEqual(["workflowEvent.create"]);
    expect(f.sql.filter(statement => statement.includes("FOR UPDATE"))).toEqual(["SELECT \"id\" FROM \"Project\" WHERE \"id\" = ?::uuid FOR UPDATE"]);
    // The epoch first, then the Project row, as the locked settlement orders them.
    const epoch = f.sql.findIndex(statement => statement.includes("\"ExecutionEpoch\"") && statement.includes("FOR SHARE"));
    const project = f.sql.findIndex(statement => statement.includes("FROM \"Project\"") && statement.includes("FOR UPDATE"));
    expect(epoch).toBeGreaterThan(-1);
    expect(epoch).toBeLessThan(project);
    expect(f.events).toMatchObject([{ dedupeKey: `${RUN}:${WORK_SET}:groups_progress:1:0:0:30`, stage: "clip_rendering", status: "waiting", progress: 30 }]);
    const watch = f.dispatches[1]!;
    expect(settled).toEqual({ kind: "settled", dispatchIds: [],
      outcome: { status: "pending", requested: 3, succeeded: 1, failed: 0, superseded: 0, followUpWorkflowRunId: null },
      wait: { dueAt: new Date(NOW.getTime() + 30 * 60_000), deliveryId: watch.id, deadlines: [{ observedDeadlineAt: new Date(NOW.getTime() + 30 * 60_000),
        reference: { dispatchId: watch.id, deploymentEpoch: 1, kind: "operation_driver", subject: { kind: "render_group", id: ADMITTED }, generation: 2, inputHash: HASH } }] } });
  }));

  test("a repeated wake with the same counts appends nothing", bindServiceTestEnvironment(async () => {
    quietOutbox();
    const f = await world();
    await f.lifecycle.settleRenderRun(reference);
    await f.lifecycle.settleRenderRun(reference);
    expect(f.events).toHaveLength(1);
    expect(f.writes).toEqual(["workflowEvent.create"]);
  }));

  test("a parent recheck appends only when it raises the public render percent", bindServiceTestEnvironment(async () => {
    const child = (seq: number, progress: number): Event => ({ seq, workflowRunId: RUN, stage: "clip_rendering", status: "waiting", progress,
      dedupeKey: `${RUN}:token:child_progress:${progress}`, payload: {} });
    // A child already published the wake's 30; the recheck sees the same counts and percent under another key.
    quietOutbox();
    let f = await world({ events: [child(1, 30)] });
    expect(await f.lifecycle.settleRenderRun(reference)).toMatchObject({ kind: "settled", outcome: { status: "pending", succeeded: 1 } });
    expect([f.writes, f.events.length]).toEqual([[], 1]);
    // The wake read 30, then waited for the Project row while a child report published 45.
    f = await world({ onProjectLock: events => { events.push(child(1, 45)); } });
    expect(await f.lifecycle.settleRenderRun(reference)).toMatchObject({ kind: "settled", outcome: { status: "pending" } });
    expect([f.writes, f.events.map(event => event.progress)]).toEqual([[], [45]]);
    // Below the wake's percent, the child sets no ceiling: the wake publishes 30.
    f = await world({ onProjectLock: events => { events.push(child(1, 20)); } });
    await f.lifecycle.settleRenderRun(reference);
    expect([f.writes, f.events.map(event => event.progress)]).toEqual([["workflowEvent.create"], [20, 30]]);
  }));

  test("keeps the 15-minute recheck while no group has been admitted to a slot", bindServiceTestEnvironment(async () => {
    quietOutbox();
    const f = await world({ groups: groups => groups.filter(group => group.id === WAITING), dispatches: async (_rows, groups) => [await driver(groups[0]!)] });
    const settled = await f.lifecycle.settleRenderRun(reference);
    expect(f.lockedCalls()).toBe(0);
    expect(settled).toMatchObject({ kind: "settled", wait: { dueAt: new Date(NOW.getTime() + 15 * 60_000), deliveryId: PARENT_DISPATCH, deadlines: [] } });
  }));

  test("hands the wake to the locked settlement when no group is live, so the final settlement still runs", bindServiceTestEnvironment(async () => {
    const f = await world({ groups: groups => groups.map(group => ({ ...group, status: "completed" })) });
    expect(await f.lifecycle.settleRenderRun(reference)).toBe(f.lockedSettlement);
    expect(f.lockedCalls()).toBe(1);
    expect(f.writes).toEqual([]);
  }));

  test("hands the wake to the locked settlement when a deadline is due", bindServiceTestEnvironment(async () => {
    const f = await world({ deadline: NOW });
    expect(await f.lifecycle.settleRenderRun(reference)).toBe(f.lockedSettlement);
    expect(f.writes).toEqual([]);
  }));

  test("hands the wake to the locked settlement when a watchdog or driver is missing or not yet delivered", bindServiceTestEnvironment(async () => {
    const cases: Array<(rows: Dispatch[]) => Dispatch[]> = [
      rows => rows.filter((_row, index) => index !== 1),
      rows => rows.map((row, index) => index === 1 ? { ...row, acknowledgedAt: null } : row),
      rows => rows.filter((_row, index) => index !== 2),
    ];
    for (const edit of cases) {
      const f = await world({ dispatches: async rows => edit(rows) });
      expect(await f.lifecycle.settleRenderRun(reference)).toBe(f.lockedSettlement);
      expect(f.writes).toEqual([]);
    }
  }));

  test("an epoch fence that advances after the counts are read stops the wake before any write", bindServiceTestEnvironment(async () => {
    const outbox = quietOutbox();
    const f = await world({ epochAtLock: 2 });
    expect(await f.lifecycle.settleRenderRun(reference)).toBe(f.lockedSettlement);
    expect(f.writes).toEqual([]);
    expect(f.events).toEqual([]);
    expect(outbox()).toBe(0);
    // The mismatch ends the wake before it takes any Project lock.
    expect(f.sql.some(statement => statement.includes("\"ExecutionEpoch\"") && statement.includes("FOR SHARE"))).toBe(true);
    expect(f.sql.some(statement => statement.includes("\"Project\"") && statement.includes("FOR UPDATE"))).toBe(false);
  }));

  test("a Project that expires or a Workspace that closes during the count read gets no event", bindServiceTestEnvironment(async () => {
    const outbox = quietOutbox();
    const f = await world({ accessLostAtLock: true });
    expect(await f.lifecycle.settleRenderRun(reference)).toBe(f.lockedSettlement);
    expect(f.lockedCalls()).toBe(1);
    expect(f.writes).toEqual([]);
    expect(f.events).toEqual([]);
    expect(outbox()).toBe(0);
  }));

  test("the locked settlement re-arms a missing watchdog at the group's exact epoch and generation", bindServiceTestEnvironment(async () => {
    quietOutbox();
    // The admitted group moved to a new generation under its deadline, and only
    // its driver exists there.
    const f = await world({ lockedPath: "real", groups: groups => groups.map(group => group.id === ADMITTED ? { ...group, status: "queued", generation: 3 } : group),
      dispatches: async (_rows, groups) => [await driver(groups[0]!), await driver(groups[1]!)] });
    const settled = await f.lifecycle.settleRenderRun(reference);
    expect(f.lockedCalls()).toBe(1);
    const deadline = new Date(NOW.getTime() + 30 * 60_000);
    const armed = f.dispatches.filter(row => (row as { deadlineKind?: string }).deadlineKind === "operation");
    expect(armed).toMatchObject([{ kind: "operation_driver", subjectKind: "render_group", subjectId: ADMITTED, deploymentEpoch: 1, generation: 3, inputHash: HASH,
      dueAt: deadline, observedDeadlineAt: deadline }]);
    expect(armed[0]?.deliveryKey).toBe((await watchdog({ id: ADMITTED, status: "queued", generation: 3, deploymentEpoch: 1, operationDeadlineAt: deadline, chargedAttemptCount: 1 })).deliveryKey);
    expect(settled).toMatchObject({ kind: "settled", outcome: { status: "pending" }, dispatchIds: [armed[0]!.id],
      wait: { dueAt: deadline, deliveryId: armed[0]!.id, deadlines: [{ observedDeadlineAt: deadline, reference: { dispatchId: armed[0]!.id, generation: 3 } }] } });
    // A second settlement finds the row it armed and appends nothing new.
    await f.lifecycle.settleRenderRun(reference);
    expect(f.dispatches.filter(row => (row as { deadlineKind?: string }).deadlineKind === "operation")).toHaveLength(1);
  }));

  test("the locked settlement shares the Workspace lock and holds the Project lock alone", bindServiceTestEnvironment(async () => {
    const f = await world({ lockedPath: "real", groups: groups => groups.map(group => group.id === ADMITTED ? { ...group, status: "queued", generation: 3 } : group),
      dispatches: async (_rows, groups) => [await driver(groups[0]!), await driver(groups[1]!)] });
    quietOutbox();
    await f.lifecycle.settleRenderRun(reference);
    expect(f.lockedCalls()).toBe(1);
    // Two locks only, Workspace first: a second Workspace request would be a lock upgrade.
    expect(f.sql.filter(statement => statement.includes("pg_advisory")).map(statement => statement.includes("_shared") ? "shared" : "exclusive")).toEqual(["shared", "exclusive"]);
  }));

  test("a run that settled while the wake read it reports nothing and defers to the locked settlement", bindServiceTestEnvironment(async () => {
    quietOutbox();
    const f = await world({ runStatusAtLock: "completed" });
    expect(await f.lifecycle.settleRenderRun(reference)).toBe(f.lockedSettlement);
    expect(f.events).toEqual([]);
  }));

  test("a missed group outcome is repaired: every wait is bounded, and the timer wake settles once groups end", bindServiceTestEnvironment(async () => {
    quietOutbox();
    const live = await world();
    const waited = await live.lifecycle.settleRenderRun(reference);
    // The parent never sleeps unbounded: the admitted group's deadline brings it back.
    expect(waited.kind === "settled" && waited.wait?.dueAt.getTime()).toBe(NOW.getTime() + 30 * 60_000);
    // The outcome wake was lost. The timer wakes the parent with its own reference.
    const ended = await world({ groups: groups => groups.map(group => ({ ...group, status: group.id === ADMITTED ? "completed" : "failed" })) });
    expect(await ended.lifecycle.settleRenderRun(reference)).toBe(ended.lockedSettlement);
    expect(ended.lockedCalls()).toBe(1);
  }));
});

describe("render progress never goes backwards", () => {
  test("a light wake, then a child event that copies the stored percent, keeps the higher percent", bindServiceTestEnvironment(async () => {
    quietOutbox();
    const f = await world();
    await f.lifecycle.settleRenderRun(reference);
    const tx = (f.lifecycle as unknown as { prisma: Parameters<typeof appendWorkflowEvent>[0] }).prisma;
    // The run row still says 0: children copy it.
    await appendWorkflowEvent(tx, { projectId: PROJECT, workflowRunId: RUN, attemptId: "token", stage: "clip_rendering", status: "waiting", progress: 0,
      errorCode: null, transition: `child_completed:${render(2)}` });
    expect(f.events.map(event => event.progress)).toEqual([30, 30]);
    expect(f.events[1]?.payload.progress).toBe(30);
    // A higher percent passes, and a terminal event that carries a lower one is held at it too.
    await appendWorkflowEvent(tx, { projectId: PROJECT, workflowRunId: RUN, attemptId: WORK_SET, stage: "clip_rendering", status: "waiting", progress: 60,
      errorCode: null, transition: "groups_progress:2:0:0" });
    await appendWorkflowEvent(tx, { projectId: PROJECT, workflowRunId: RUN, attemptId: WORK_SET, stage: "clip_rendering", status: "failed", progress: 10,
      errorCode: "x", transition: "terminal:failed" });
    expect(f.events.map(event => event.progress)).toEqual([30, 30, 60, 60]);
  }));

  test("source cancellation after a light wake keeps the reported percent", bindServiceTestEnvironment(async () => {
    quietOutbox();
    const f = await world();
    await f.lifecycle.settleRenderRun(reference);
    // The source changed. The run row still holds the 0 the light wake left alone.
    Object.assign(f.run, { status: "cancelled", errorCode: "source_replaced" });
    const lifecycle = f.lifecycle as unknown as { sourceCancellationPage(...args: unknown[]): Promise<{ dispatchIds: string[] }> };
    spies.push(spyOn(lifecycle as never, "emitFinishedOperations").mockImplementation((async () => {}) as never));
    spies.push(spyOn(lifecycle as never, "appendStableExecutionWake").mockImplementation((async () => ({ reference: { dispatchId: crypto.randomUUID() } })) as never));
    await lifecycle.sourceCancellationPage(f.db, { projectId: PROJECT, deploymentEpoch: 1, errorCode: "source_replaced", cancelledAt: NOW });
    expect(f.events.map(event => [event.status, event.progress])).toEqual([["waiting", 30], ["failed", 30]]);
    expect(f.events[1]?.payload.progress).toBe(30);
  }));

  test("another run's events and other stages set no floor", bindServiceTestEnvironment(async () => {
    quietOutbox();
    const other = { seq: 1, workflowRunId: "00000000-0000-4000-8000-0000000000ff", stage: "clip_rendering", status: "waiting", progress: 90, dedupeKey: "x", payload: {} };
    const f = await world({ events: [other] });
    await f.lifecycle.settleRenderRun(reference);
    expect(f.events.at(-1)?.progress).toBe(30);
  }));
});
