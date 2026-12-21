import { Prisma } from "@prisma/client";

/** SQL ordering for the same relevant-run choice used above. */
export function projectProgressWorkflowOrderSql() {
	return Prisma.sql`CASE WHEN status IN ('queued', 'running', 'waiting') THEN 0 ELSE 1 END, "updatedAt" DESC, id DESC`;
}

/** SQL status expression for the same product progress status used above:
 * an active run of any stage shows, otherwise the newest clip-pipeline run's
 * outcome decides (see `deriveProjectListProgress`). */
export function projectProgressStatusSql(input: {
	ingestStatus: Prisma.Sql;
	/** The relevant run's status: an active run first, else the newest. */
	workflowStatus: Prisma.Sql;
	/** The newest clip-pipeline run's status. */
	outcomeStatus: Prisma.Sql;
	/** True when the outcome run failed at clip_rendering and the project has a completed render. */
	partlyRendered: Prisma.Sql;
}) {
	return Prisma.sql`
		CASE
			WHEN ${input.ingestStatus} = 'failed' THEN 'failed'
			WHEN ${input.ingestStatus} IN ('queued', 'pending') THEN 'queued'
			WHEN ${input.ingestStatus} <> 'ready' THEN 'processing'
			WHEN ${input.workflowStatus} = 'queued' THEN 'queued'
			WHEN ${input.workflowStatus} IN ('running', 'waiting') THEN 'processing'
			WHEN ${input.outcomeStatus} = 'failed' AND ${input.partlyRendered} THEN 'ready'
			WHEN ${input.outcomeStatus} = 'failed' THEN 'failed'
			ELSE 'ready'
		END
	`;
}
