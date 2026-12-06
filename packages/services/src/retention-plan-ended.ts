import { getPrismaClient } from "@narriflow/db/client";
import type { Prisma } from "@prisma/client";
import { PAID_ACCESS_ENDED_GRACE_DAYS, PLAN_CATALOG } from "@narriflow/validators";

const DAY_MS = 86_400_000;

/** When paid access ended, given the shared deadline of the Projects it started. */
export function paidAccessEndedAt(deadline: Date): Date {
	return new Date(deadline.getTime() - PAID_ACCESS_ENDED_GRACE_DAYS * DAY_MS);
}

/** The display name of the tier that ended: the Free transition that started this deadline's clock. Null when it cannot be found. */
export async function endedPlanName(
	db: Pick<Prisma.TransactionClient, "workspaceBillingTransition">,
	workspaceId: string,
	deadline: Date,
): Promise<string | null> {
	const transition = await db.workspaceBillingTransition.findFirst({
		where: {
			billingAccount: { workspaceId },
			nextTier: "free",
			previousTier: { not: "free" },
			effectiveAt: paidAccessEndedAt(deadline),
		},
		orderBy: { createdAt: "desc" },
		select: { previousTier: true },
	});
	return transition ? PLAN_CATALOG[transition.previousTier].name : null;
}

/** What the Projects banner needs when a paid plan ended and its Projects still stay. Dates are ISO strings. */
export interface RetentionPlanEnded {
	plan: string;
	endedAt: string;
	deadline: string;
}

export function toRetentionPlanEnded(deadline: Date, planName: string | null): RetentionPlanEnded {
	return {
		plan: planName ?? "paid",
		endedAt: paidAccessEndedAt(deadline).toISOString(),
		deadline: deadline.toISOString(),
	};
}

/**
 * The Workspace's latest live paid-access-ended cohort: the newest deadline among
 * its Projects that still have one from `downgrade_to_free_v1`, are not purging and
 * have not expired. One aggregate over the Workspace's own Projects, then one
 * transition lookup for the plan's name. Null when no such Project exists.
 */
export async function readRetentionPlanEnded(
	workspaceId: string,
	now: Date,
	db?: Pick<Prisma.TransactionClient, "project" | "workspaceBillingTransition">,
): Promise<RetentionPlanEnded | null> {
	db ??= getPrismaClient() ?? undefined;
	if (!db) throw new Error("DATABASE_URL is required to read a Workspace's retention");
	const cohort = await db.project.aggregate({
		where: {
			workspaceId,
			retentionPolicyKey: "downgrade_to_free_v1",
			purgeStartedAt: null,
			expiresAt: { gt: now },
		},
		_max: { expiresAt: true },
	});
	const deadline = cohort._max.expiresAt;
	if (!deadline) return null;
	return toRetentionPlanEnded(deadline, await endedPlanName(db, workspaceId, deadline));
}
