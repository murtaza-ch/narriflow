import { Prisma } from "@prisma/client";

/** Run candidates one detached round locks. A round that finds all of them ended searches again. */
export const DETACHED_RUN_PAGE = 100;
/** Rounds before the detached path gives up. Each round only repeats when every locked run ended while it waited. */
export const DETACHED_RUN_ROUNDS = 5;

/**
 * The runs that can still keep a preparation wanted: linked to it at its epoch, in its project, and neither
 * `cancelled` nor `failed`. The status filter is in the same statement as the page limit, so ended runs never spend
 * the page, and the order is the lock order (id). This is a snapshot: the caller locks the rows, then rereads their
 * status in a separate statement (READ COMMITTED), because a cancellation can commit while the lock waits.
 */
export function eligibleAdmittingRunsSql(job: { id: string; projectId: string; deploymentEpoch: number }): Prisma.Sql {
  return Prisma.sql`
      SELECT DISTINCT run.id FROM "RenderGroup" g JOIN "WorkflowRun" run ON run.id = g."workflowRunId"
      WHERE g."preparationId" = ${job.id}::uuid AND g."deploymentEpoch" = ${job.deploymentEpoch} AND run."projectId" = ${job.projectId}::uuid
        AND run.status NOT IN ('cancelled', 'failed')
      ORDER BY run.id LIMIT ${DETACHED_RUN_PAGE}`;
}
