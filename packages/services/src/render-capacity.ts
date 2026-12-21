import { planLimits } from "@narriflow/validators";
import { Prisma } from "@prisma/client";
import { databaseNow } from "./execution-clock";
import { appendExecutionDispatch, executionDispatchIdentity } from "./execution-dispatch";
import { accessibleProjectSql } from "./project-access";

type Tx = Prisma.TransactionClient;

const CAPACITY_LOCK = "render-capacity-admission";
/** Waiters recheck on this timer. A release wake is only a faster hint. */
const RETRY_MS = 5 * 60_000;
const RETRY_JITTER_MS = 60_000;
/** A waiter whose timer lapsed this long ago has lost its Workflow, so it holds no place in line. */
const STALE_WAITER_MS = 15 * 60_000;
/** Each ten minutes in line moves a waiter up one place, so no Workspace starves. */
const AGE_MS_PER_PLACE = 10 * 60_000;
const MAX_RANKED_WAITERS = 2_000;
/** Delivered inside the executor's own command, so a release stays cheap. */
const MAX_WAKES_PER_RELEASE = 8;
/** A group's absolute deadline is this long after its grant, so the grant is derivable from it. */
export const RENDER_OPERATION_MS = 45 * 60_000;

export interface RenderWaiter {
  id: string;
  workspaceId: string;
  runId: string;
  tier: string;
  waitingSince: Date;
}

function byWaitThenId(left: RenderWaiter, right: RenderWaiter) {
  return left.waitingSince.getTime() - right.waitingSince.getTime() || left.id.localeCompare(right.id);
}

/** Fair queuing: a waiter's place is how much of the Workspace's work is ahead of
 * it, scaled by plan weight and reduced by time waited. That decides which Workspace
 * gets each place. Inside a Workspace, runs take turns: the place goes to the run
 * served longest ago, so a large batch cannot hold a later run behind it. */
export function orderRenderWaiters(waiters: readonly RenderWaiter[], active: ReadonlyMap<string, number>, now: Date,
  lastGranted: ReadonlyMap<string, Date> = new Map()): RenderWaiter[] {
  const arrivals = [...waiters].sort(byWaitThenId);
  const seen = new Map<string, number>();
  const placed = arrivals.map(waiter => {
    const ahead = (active.get(waiter.workspaceId) ?? 0) + (seen.get(waiter.workspaceId) ?? 0);
    seen.set(waiter.workspaceId, (seen.get(waiter.workspaceId) ?? 0) + 1);
    const waitedMs = Math.max(0, now.getTime() - waiter.waitingSince.getTime());
    return { waiter, place: (ahead + 1) / planLimits(waiter.tier).renderQueueWeight - waitedMs / AGE_MS_PER_PLACE };
  });
  const workspaces = placed.sort((left, right) => left.place - right.place || byWaitThenId(left.waiter, right.waiter)).map(entry => entry.waiter.workspaceId);
  const turns = new Map([...groupInOrder(arrivals, waiter => waiter.workspaceId)].map(([workspaceId, queue]) => [workspaceId, takeTurns(queue, lastGranted)]));
  const taken = new Map<string, number>();
  return workspaces.map(workspaceId => {
    const index = taken.get(workspaceId) ?? 0;
    taken.set(workspaceId, index + 1);
    return turns.get(workspaceId)![index]!;
  });
}

/** One Workspace's waiters, in arrival order, as a round-robin over its runs. A run's
 * turn comes by its last grant, or its first arrival if it has none yet. */
function takeTurns(arrivals: readonly RenderWaiter[], lastGranted: ReadonlyMap<string, Date>): RenderWaiter[] {
  const runs = groupInOrder(arrivals, waiter => waiter.runId);
  const servedAt = (run: RenderWaiter[]) => (lastGranted.get(run[0]!.runId) ?? run[0]!.waitingSince).getTime();
  const order = [...runs.values()].sort((left, right) => servedAt(left) - servedAt(right) || byWaitThenId(left[0]!, right[0]!));
  const turns: RenderWaiter[] = [];
  for (let round = 0, live = order; live.length; round++, live = live.filter(run => run.length > round))
    for (const run of live) turns.push(run[round]!);
  return turns;
}

function groupInOrder(waiters: readonly RenderWaiter[], key: (waiter: RenderWaiter) => string) {
  const groups = new Map<string, RenderWaiter[]>();
  for (const waiter of waiters) {
    const group = groups.get(key(waiter));
    if (group) group.push(waiter);
    else groups.set(key(waiter), [waiter]);
  }
  return groups;
}

/** Turns matter only where one Workspace has waiters from more than one run. */
function hasSharedWorkspace(waiters: readonly RenderWaiter[]) {
  const runs = new Map<string, string>();
  for (const waiter of waiters) {
    const run = runs.get(waiter.workspaceId);
    if (run === undefined) runs.set(waiter.workspaceId, waiter.runId);
    else if (run !== waiter.runId) return true;
  }
  return false;
}

/** Every grant writes the group's deadline once, so a run's last grant is its latest deadline less the operation time.
 * A group that the driver found already settled gets a deadline and settles in that same transaction, without a slot.
 * It settles at the transaction's first clock reading, no later than its grant, while an admitted group settles in a
 * later transaction, after its grant. So a group settled no later than its grant never took a slot, and does not count. */
async function readLastGranted(tx: Tx, runIds: readonly string[]): Promise<Map<string, Date>> {
  const rows = await tx.$queryRaw<Array<{ runId: string; deadline: Date }>>`
    SELECT "workflowRunId" AS "runId", MAX("operationDeadlineAt") AS "deadline"
    FROM "RenderGroup"
    WHERE "workflowRunId" = ANY(${[...runIds]}::uuid[]) AND "operationDeadlineAt" IS NOT NULL
      AND ("settledAt" IS NULL OR "settledAt" > "operationDeadlineAt" - ${RENDER_OPERATION_MS}::int * interval '1 millisecond')
    GROUP BY "workflowRunId"`;
  return new Map(rows.map(row => [row.runId, new Date(row.deadline.getTime() - RENDER_OPERATION_MS)]));
}

async function orderWithTurns(tx: Tx, waiters: readonly RenderWaiter[], active: ReadonlyMap<string, number>, now: Date) {
  const lastGranted = hasSharedWorkspace(waiters) ? await readLastGranted(tx, [...new Set(waiters.map(waiter => waiter.runId))]) : new Map<string, Date>();
  return orderRenderWaiters(waiters, active, now, lastGranted);
}

/** Spread by group so a burst of waiters does not recheck in one moment. */
export function renderCapacityRetryAt(groupId: string, now: Date): Date {
  const spread = Number.parseInt(groupId.replaceAll("-", "").slice(0, 8), 16) % RETRY_JITTER_MS;
  return new Date(now.getTime() + RETRY_MS + spread);
}

/** A group holds a slot from admission until it settles or its deadline passes. */
async function readActive(tx: Tx, deploymentEpoch: number, now: Date, excludeGroupId?: string) {
  const rows = await tx.$queryRaw<Array<{ workspaceId: string; active: number }>>`
    SELECT project."workspaceId", COUNT(*)::int AS "active"
    FROM "RenderGroup" render_group
    JOIN "WorkflowRun" run ON run.id = render_group."workflowRunId"
    JOIN "Project" project ON project.id = run."projectId"
    WHERE render_group."deploymentEpoch" = ${deploymentEpoch} AND render_group.status IN ('queued', 'running')
      AND render_group."operationDeadlineAt" > (${now}::timestamp)
      AND render_group.id <> ${excludeGroupId ?? "00000000-0000-0000-0000-000000000000"}::uuid
    GROUP BY project."workspaceId"`;
  const active = new Map(rows.map(row => [row.workspaceId, row.active]));
  return { active, total: rows.reduce((sum, row) => sum + row.active, 0) };
}

async function readWaiters(tx: Tx, deploymentEpoch: number, now: Date) {
  const liveAfter = new Date(now.getTime() - STALE_WAITER_MS);
  return tx.$queryRaw<Array<RenderWaiter & { generation: number }>>`
    SELECT render_group.id, render_group.generation, project."workspaceId", render_group."workflowRunId" AS "runId",
      workspace."pricingTier"::text AS "tier",
      render_group."capacityWaitSince" AS "waitingSince"
    FROM "RenderGroup" render_group
    JOIN "WorkflowRun" run ON run.id = render_group."workflowRunId"
    JOIN "Project" project ON project.id = run."projectId"
    JOIN "Workspace" workspace ON workspace.id = project."workspaceId"
    WHERE render_group."deploymentEpoch" = ${deploymentEpoch} AND render_group.status = 'queued'
      AND render_group."capacityWaitSince" IS NOT NULL AND render_group."nextAttemptAt" > (${liveAfter}::timestamp)
      AND workspace.status = 'active' AND ${accessibleProjectSql("project", Prisma.sql`(${now}::timestamp)`)}
    ORDER BY render_group."capacityWaitSince", render_group.id LIMIT ${MAX_RANKED_WAITERS}`;
}

/** Caller holds this group's locks. Only this group is written under the capacity
 * lock, so no lock cycle can form. Not holding a slot leaves it unowned and uncharged. */
export async function admitRenderCapacityWithinTransaction(tx: Tx, input: {
  group: { id: string; workflowRunId: string; deploymentEpoch: number; capacityWaitSince: Date | null };
  workspaceId: string; tier: string; maxAdmittedGroups: number;
}): Promise<{ admitted: true; waitedMs: number } | { admitted: false; retryAt: Date }> {
  const { group } = input;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${CAPACITY_LOCK}, 0)) IS NULL AS "locked"`;
  const now = await databaseNow(tx);
  const { active, total } = await readActive(tx, group.deploymentEpoch, now);
  const free = input.maxAdmittedGroups - total;
  const self: RenderWaiter = { id: group.id, workspaceId: input.workspaceId, runId: group.workflowRunId, tier: input.tier, waitingSince: group.capacityWaitSince ?? now };
  let admitted = false;
  if (free > 0) {
    const waiters: RenderWaiter[] = (await readWaiters(tx, group.deploymentEpoch, now)).filter(waiter => waiter.id !== group.id);
    admitted = (await orderWithTurns(tx, [...waiters, self], active, now)).slice(0, free).some(waiter => waiter.id === group.id);
  }
  if (admitted) {
    if (group.capacityWaitSince) await tx.renderGroup.update({ where: { id: group.id }, data: { capacityWaitSince: null, nextAttemptAt: null } });
    return { admitted: true, waitedMs: now.getTime() - self.waitingSince.getTime() };
  }
  const retryAt = renderCapacityRetryAt(group.id, now);
  await tx.renderGroup.update({ where: { id: group.id }, data: { capacityWaitSince: self.waitingSince, nextAttemptAt: retryAt } });
  return { admitted: false, retryAt };
}

/** A hint only, so it takes no capacity lock. Every woken group still has to win
 * its place under the lock, and a missed hint costs at most one retry timer. */
export async function appendRenderCapacityWakesWithinTransaction(tx: Tx, input: {
  releasedGroupId: string; deploymentEpoch: number; maxAdmittedGroups: number;
}): Promise<string[]> {
  const now = await databaseNow(tx);
  const { active, total } = await readActive(tx, input.deploymentEpoch, now, input.releasedGroupId);
  const free = input.maxAdmittedGroups - total;
  if (free <= 0) return [];
  const waiters = await readWaiters(tx, input.deploymentEpoch, now);
  if (!waiters.length) return [];
  const generations = new Map(waiters.map(waiter => [waiter.id, waiter.generation]));
  const wakeKind = `cap_${input.releasedGroupId.replaceAll("-", "")}`;
  const dispatchIds: string[] = [];
  for (const waiter of (await orderWithTurns(tx, waiters, active, now)).slice(0, Math.min(free, MAX_WAKES_PER_RELEASE))) {
    const identity = { deploymentEpoch: input.deploymentEpoch, kind: "operation_driver" as const,
      subject: { kind: "render_group" as const, id: waiter.id }, generation: generations.get(waiter.id)! };
    const driver = await tx.executionDispatch.findUnique({ where: { deliveryKey: (await executionDispatchIdentity(identity)).deliveryKey }, select: { inputHash: true } });
    if (!driver) continue;
    const replayed = await tx.executionDispatch.findUnique({ where: { deliveryKey: (await executionDispatchIdentity({ ...identity, wakeKind })).deliveryKey }, select: { dueAt: true } });
    const wake = await appendExecutionDispatch(tx, { ...identity, inputHash: driver.inputHash, dueAt: replayed?.dueAt ?? now, wakeKind });
    dispatchIds.push(wake.reference.dispatchId);
  }
  return dispatchIds;
}
