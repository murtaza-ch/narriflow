import { planLimits } from "@narriflow/validators";
import { Prisma, type PrismaClient } from "@prisma/client";
import { databaseNow } from "./execution-clock";
import { appendExecutionDispatches, executionDispatchIdentity } from "./execution-dispatch";
import { accessibleProjectSql } from "./project-access";

type Tx = Prisma.TransactionClient;

/** Each ten minutes in line moves a waiter up one place, so no Workspace starves. */
const AGE_MS_PER_PLACE = 10 * 60_000;
/** A group's absolute deadline is this long after its grant, so the grant is derivable from it. */
export const RENDER_OPERATION_MS = 45 * 60_000;
/** The most permits one call binds. A release runs it inside the executor's own command. */
export const MAX_GRANTS_PER_CALL = 8;
/** A round repeats only for what a fresh read can fix: a permit or a waiter lost to another grant. */
const MAX_GRANT_ROUNDS = 3;
/** Grant calls in one sweep, each its own transaction. */
const MAX_SWEEP_CALLS = 8;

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

/** The one reader of `RENDER_MAX_ADMITTED_GROUPS`. Required, with no default: it must stay below the
 * Modal plan's container limit. */
export function maxAdmittedRenderGroups(settings: Readonly<Record<string, string | undefined>>): number {
  const max = Number(settings.RENDER_MAX_ADMITTED_GROUPS);
  if (!Number.isSafeInteger(max) || max <= 0) throw new Error("render_configuration_invalid");
  return max;
}

/** A permit `p` whose group `g` (left joined) no longer holds it. No epoch term, so a restored group keeps its permit. */
const permitFree = (now: Date) => Prisma.sql`(g."id" IS NULL OR g."status" NOT IN ('queued', 'running')
  OR g."operationDeadlineAt" IS NULL OR g."operationDeadlineAt" <= (${now}::timestamp))`;
/** A group `g` in line. These are the terms of the partial index `RenderGroup_capacity_waiters_idx`. */
const waiting = Prisma.sql`g."status" = 'queued' AND g."operationDeadlineAt" IS NULL AND g."capacityWaitSince" IS NOT NULL`;
/** A waiter that may be granted: a restricted Workspace or an inaccessible Project holds no place in line. */
const grantable = (now: Prisma.Sql) => Prisma.sql`workspace."status" = 'active' AND ${accessibleProjectSql("project", now)}`;

export interface RenderPermitRequest {
  /** Slots above this are never bound. */
  max: number;
  deploymentEpoch: number;
  /** The arriving group, already locked by the caller. It competes with everyone in line, and gets no wake. */
  self?: Omit<RenderWaiter, "waitingSince"> & { capacityWaitSince: Date | null };
}
export interface RenderPermitGrant {
  /** The database time every deadline of this call counts from. */
  now: Date;
  /** Set when `self` was granted: its deadline, already written. */
  selfDeadlineAt: Date | null;
  /** The watchdog and the wake of every other granted group. The caller delivers them after it commits. */
  dispatchIds: string[];
  /** A permit this call counted as free was still unbound when it ended. */
  sawFree: boolean;
}

/** Hands free permits to the next waiters, at most `MAX_GRANTS_PER_CALL`. Every arrival, release and sweep
 * runs it. A grant binds the permit and writes the deadline together, so a group is live only with a permit.
 *
 * It takes other groups' rows and permit rows with SKIP LOCKED only, so it never waits. The caller holds the
 * epoch `FOR SHARE`, and on a release has already written the terminal status that frees its own permit.
 * READ COMMITTED only: G2 and W1 need a fresh snapshot, and no caller sets a stronger isolation level. */
export async function grantRenderPermits(tx: Tx, request: RenderPermitRequest): Promise<RenderPermitGrant> {
  const { max, deploymentEpoch, self } = request, startedAt = Date.now();
  const now = await databaseNow(tx), deadline = new Date(now.getTime() + RENDER_OPERATION_MS);
  const result: RenderPermitGrant = { now, selfDeadlineAt: null, dispatchIds: [], sawFree: false };
  /** Waiters another transaction holds, or that nothing can wake. They leave this call. */
  const tried: string[] = [];
  /** Slots locked here and verified free, not yet bound. */
  let held: number[] = [], granted = 0;

  for (let round = 1; round <= MAX_GRANT_ROUNDS && granted < MAX_GRANTS_PER_CALL; round++) {
    // G0: free permits, without a lock. The full system stops here. After `max` was lowered, each group
    // still running above it takes up one place below. Grants at the same moment can each use that place, so
    // until those groups end the total can briefly pass `max`.
    const [count] = await tx.$queryRaw<Array<{ free: number }>>`
      SELECT GREATEST(0, count(*) FILTER (WHERE p."slot" <= ${max}::int AND ${permitFree(now)})
        - count(*) FILTER (WHERE p."slot" > ${max}::int AND NOT ${permitFree(now)}))::int AS "free"
      FROM "RenderPermit" p LEFT JOIN "RenderGroup" g ON g."id" = p."groupId"`;
    const free = count?.free ?? 0, places = Math.min(free, MAX_GRANTS_PER_CALL - granted);
    result.sawFree = free > 0;
    if (places === 0) break;

    // S1: the first `places` waiters of each run. Within a Workspace a place rises with arrival, so
    // nobody past them can win one of `places` places.
    const waiters = await tx.$queryRaw<RenderWaiter[]>`
      WITH line AS (
        SELECT g."id", g."workflowRunId", g."capacityWaitSince",
          row_number() OVER (PARTITION BY g."workflowRunId" ORDER BY g."capacityWaitSince", g."id") AS "position"
        FROM "RenderGroup" g
        WHERE ${waiting} AND g."deploymentEpoch" = ${deploymentEpoch} AND g."id" <> ALL(${[...tried]}::uuid[]))
      SELECT line."id", line."workflowRunId" AS "runId", line."capacityWaitSince" AS "waitingSince",
        project."workspaceId", workspace."pricingTier"::text AS "tier"
      FROM line
      JOIN "WorkflowRun" run ON run."id" = line."workflowRunId"
      JOIN "Project" project ON project."id" = run."projectId"
      JOIN "Workspace" workspace ON workspace."id" = project."workspaceId"
      WHERE line."position" <= ${places}::int AND ${grantable(Prisma.sql`(${now}::timestamp)`)}`;
    // Its own row can be missing: a first arrival is not in line yet, and a long run is cut short.
    if (self && !result.selfDeadlineAt && !tried.includes(self.id) && !waiters.some(waiter => waiter.id === self.id)) {
      waiters.push({ id: self.id, workspaceId: self.workspaceId, runId: self.runId, tier: self.tier, waitingSince: self.capacityWaitSince ?? now });
    }
    if (!waiters.length) break;

    // G1: lock permits, no more than can be used. A transaction's own locks are not skipped, so `held` is excluded.
    let dropped = false;
    const wanted = Math.min(waiters.length, places) - held.length;
    if (wanted > 0) {
      const locked = await tx.$queryRaw<Array<{ slot: number }>>`
        SELECT p."slot" FROM "RenderPermit" p LEFT JOIN "RenderGroup" g ON g."id" = p."groupId"
        WHERE p."slot" <= ${max}::int AND p."slot" <> ALL(${[...held]}::int[]) AND ${permitFree(now)}
        ORDER BY p."slot" LIMIT ${wanted} FOR UPDATE OF p SKIP LOCKED`;
      // G2: G1 can lock a permit that was bound after its snapshot, because Postgres rechecks the new permit
      // row against the old group row. This separate statement reads both again under the lock.
      if (locked.length) {
        const verified = await tx.$queryRaw<Array<{ slot: number }>>`
          SELECT p."slot" FROM "RenderPermit" p LEFT JOIN "RenderGroup" g ON g."id" = p."groupId"
          WHERE p."slot" = ANY(${locked.map(permit => permit.slot)}::int[]) AND ${permitFree(now)}`;
        dropped = verified.length < locked.length;
        held = [...held, ...verified.map(permit => permit.slot)].sort((left, right) => left - right);
      }
    }
    if (!held.length) {
      if (dropped) continue;
      break; // Every free permit is locked by another grant.
    }

    // A1 and the policy: who holds what, then who is next. One candidate needs neither.
    const chosen = (waiters.length === 1 ? waiters : await orderWithTurns(tx, waiters, await readActive(tx, now), now)).slice(0, held.length);

    // W1: lock the chosen waiters. One table, so the recheck of a changed row is sound.
    const lockedWaiters = new Map((await tx.$queryRaw<Array<{ id: string; generation: number }>>`
      SELECT g."id", g."generation" FROM "RenderGroup" g
      WHERE g."id" = ANY(${chosen.map(waiter => waiter.id)}::uuid[]) AND g."status" = 'queued' AND g."operationDeadlineAt" IS NULL
        AND g."deploymentEpoch" = ${deploymentEpoch}
      FOR UPDATE SKIP LOCKED`).map(row => [row.id, row.generation]));

    // R1: the driver registration a wake is addressed by, before anything is bound.
    const others = await Promise.all(chosen.filter(waiter => waiter.id !== self?.id && lockedWaiters.has(waiter.id)).map(async waiter => {
      const identity = { deploymentEpoch, kind: "operation_driver" as const, subject: { kind: "render_group" as const, id: waiter.id }, generation: lockedWaiters.get(waiter.id)! };
      return { identity, deliveryKey: (await executionDispatchIdentity(identity)).deliveryKey };
    }));
    const inputHashes = new Map(others.length ? (await tx.executionDispatch.findMany({ where: { deliveryKey: { in: others.map(other => other.deliveryKey) } },
      select: { subjectId: true, inputHash: true } })).map(row => [row.subjectId, row.inputHash]) : []);
    const unregistered = others.filter(other => !inputHashes.has(other.identity.subject.id)).map(other => other.identity);
    if (unregistered.length) {
      // Nothing could wake it, so it leaves the line. A driver registered later puts it back.
      await tx.$executeRaw`UPDATE "RenderGroup" SET "capacityWaitSince" = NULL, "updatedAt" = (${now}::timestamp) WHERE "id" = ANY(${unregistered.map(identity => identity.subject.id)}::uuid[])`;
      for (const { subject, generation } of unregistered) console.warn(JSON.stringify({ level: "error", message: "render_waiter_unregistered", groupId: subject.id, generation }));
    }
    const winners = chosen.filter(waiter => lockedWaiters.has(waiter.id) && (waiter.id === self?.id || inputHashes.has(waiter.id)));
    tried.push(...chosen.filter(waiter => !winners.includes(waiter)).map(waiter => waiter.id));

    if (winners.length) {
      const groupIds = winners.map(waiter => waiter.id), slots = held.slice(0, winners.length);
      held = held.slice(winners.length);
      await tx.$executeRaw`
        UPDATE "RenderPermit" p SET "groupId" = v."groupId"
        FROM unnest(${slots}::int[], ${groupIds}::uuid[]) AS v("slot", "groupId") WHERE p."slot" = v."slot"`;
      await tx.$executeRaw`
        UPDATE "RenderGroup" SET "operationDeadlineAt" = (${deadline}::timestamp), "capacityWaitSince" = NULL, "nextAttemptAt" = NULL, "updatedAt" = (${now}::timestamp)
        WHERE "id" = ANY(${groupIds}::uuid[])`;
      const appended = await appendExecutionDispatches(tx, others.flatMap(({ identity }) => {
        const inputHash = inputHashes.get(identity.subject.id);
        return inputHash === undefined ? [] : [
          // The same row the driver's own preparation appends, so that append changes nothing.
          { ...identity, inputHash, dueAt: deadline, deadlineKind: "operation" as const, observedDeadlineAt: deadline },
          // A generation is granted once, so the wake needs no suffix.
          { ...identity, inputHash, dueAt: now, wakeKind: "capacity_granted" },
        ];
      }));
      result.dispatchIds.push(...appended.map(record => record.reference.dispatchId));
      if (self && groupIds.includes(self.id)) result.selfDeadlineAt = deadline;
      granted += winners.length;
      for (const waiter of winners) console.warn(JSON.stringify({ level: "info", message: "render_capacity_granted", groupId: waiter.id,
        waitedMs: now.getTime() - waiter.waitingSince.getTime(), grantMs: Date.now() - startedAt, round }));
    }
    result.sawFree = free > winners.length;
    if (!dropped && winners.length === chosen.length) break;
  }
  return result;
}

/** Live groups by Workspace, read through their permits. */
async function readActive(tx: Tx, now: Date): Promise<Map<string, number>> {
  const rows = await tx.$queryRaw<Array<{ workspaceId: string; active: number }>>`
    SELECT project."workspaceId", count(*)::int AS "active"
    FROM "RenderPermit" p
    JOIN "RenderGroup" g ON g."id" = p."groupId"
    JOIN "WorkflowRun" run ON run."id" = g."workflowRunId"
    JOIN "Project" project ON project."id" = run."projectId"
    WHERE g."status" IN ('queued', 'running') AND g."operationDeadlineAt" > (${now}::timestamp)
    GROUP BY project."workspaceId"`;
  return new Map(rows.map(row => [row.workspaceId, row.active]));
}

type PermitDatabase = Pick<PrismaClient, "$transaction" | "$queryRaw" | "$executeRaw">;

/** Makes the rows match `max`. A slot above it goes once its group is done; until then no grant binds it. */
export async function resizeRenderPermits(database: PermitDatabase, max: number): Promise<void> {
  const [count] = await database.$queryRaw<Array<{ kept: number; extra: number }>>`
    SELECT (count(*) FILTER (WHERE "slot" <= ${max}::int))::int AS "kept", (count(*) FILTER (WHERE "slot" > ${max}::int))::int AS "extra" FROM "RenderPermit"`;
  if ((count?.kept ?? 0) < max) await database.$executeRaw`
    INSERT INTO "RenderPermit" ("slot") SELECT wanted."slot" FROM generate_series(1, ${max}::int) AS wanted("slot")
    WHERE NOT EXISTS (SELECT 1 FROM "RenderPermit" p WHERE p."slot" = wanted."slot") ON CONFLICT ("slot") DO NOTHING`;
  if (count?.extra) await database.$transaction(async tx => {
    const locked = await tx.$queryRaw<Array<{ slot: number }>>`SELECT "slot" FROM "RenderPermit" WHERE "slot" > ${max}::int FOR UPDATE SKIP LOCKED`;
    // A separate statement for the same reason as G2 in `grantRenderPermits`.
    if (locked.length) await tx.$executeRaw`
      DELETE FROM "RenderPermit" p WHERE p."slot" = ANY(${locked.map(permit => permit.slot)}::int[]) AND NOT EXISTS (
        SELECT 1 FROM "RenderGroup" g WHERE g."id" = p."groupId" AND g."status" IN ('queued', 'running')
          AND g."operationDeadlineAt" > (clock_timestamp() AT TIME ZONE 'UTC'))`;
  });
}

/** The same conditions as a grant's own read, so a sweep never repeats for a group it cannot grant. */
async function hasGrantableWaiter(database: PermitDatabase): Promise<boolean> {
  const [row] = await database.$queryRaw<Array<{ waiting: boolean }>>`
    SELECT EXISTS (SELECT 1 FROM "RenderGroup" g
      JOIN "WorkflowRun" run ON run."id" = g."workflowRunId"
      JOIN "Project" project ON project."id" = run."projectId"
      JOIN "Workspace" workspace ON workspace."id" = project."workspaceId"
      WHERE ${waiting} AND g."deploymentEpoch" = (SELECT "epoch" FROM "ExecutionEpoch" WHERE "id" = 1)
        AND ${grantable(Prisma.sql`(clock_timestamp() AT TIME ZONE 'UTC')`)}) AS "waiting"`;
  return row?.waiting === true;
}

/** The sweep's part: resizes the permits, then grants what no release or arrival could, such as a permit freed by a
 * cancelled run or a passed deadline. `deliver` runs after each commit and must not throw for a failed delivery.
 * Returns whether a waiter that could be granted is still in line, so another sweep must follow. */
export async function sweepRenderPermits(database: PermitDatabase, options: { max: number; deliver(ids: readonly string[]): Promise<unknown> }): Promise<boolean> {
  await resizeRenderPermits(database, options.max);
  let remaining = await hasGrantableWaiter(database);
  for (let call = 0; call < MAX_SWEEP_CALLS && remaining; call++) {
    const { dispatchIds } = await database.$transaction(async tx => {
      const [epoch] = await tx.$queryRaw<Array<{ epoch: number }>>`SELECT "epoch" FROM "ExecutionEpoch" WHERE "id" = 1 FOR SHARE`;
      if (!epoch) throw new Error("Execution epoch unavailable");
      return grantRenderPermits(tx, { max: options.max, deploymentEpoch: epoch.epoch });
    });
    if (!dispatchIds.length) break;
    await options.deliver(dispatchIds);
    remaining = await hasGrantableWaiter(database);
  }
  return remaining;
}
