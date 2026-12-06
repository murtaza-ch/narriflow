import { PAID_ACCESS_ENDED_GRACE_DAYS } from "@narriflow/validators";

/** The three Workspace warnings after paid access ended, oldest first. Each
 * counts back from the Projects' shared deadline, never from purge admission. */
export const RETENTION_NOTICE_MILESTONES = ["start", "days_7", "days_1"] as const;
export type RetentionNoticeMilestone = (typeof RETENTION_NOTICE_MILESTONES)[number];

const DAY_MS = 86_400_000;
const LEAD_MS: Record<RetentionNoticeMilestone, number> = {
	start: PAID_ACCESS_ENDED_GRACE_DAYS * DAY_MS,
	days_7: 7 * DAY_MS,
	days_1: DAY_MS,
};

export function isRetentionNoticeMilestone(value: string): value is RetentionNoticeMilestone {
	return (RETENTION_NOTICE_MILESTONES as readonly string[]).includes(value);
}

/** The first moment the milestone may be planned. */
export function retentionNoticeDueAt(deadline: Date, milestone: RetentionNoticeMilestone): Date {
	return new Date(deadline.getTime() - LEAD_MS[milestone]);
}

/** A deadline at or before `cutoff + lead` has reached that milestone. */
export function retentionNoticeThresholds(cutoff: Date): Record<RetentionNoticeMilestone, Date> {
	return {
		start: new Date(cutoff.getTime() + LEAD_MS.start),
		days_7: new Date(cutoff.getTime() + LEAD_MS.days_7),
		days_1: new Date(cutoff.getTime() + LEAD_MS.days_1),
	};
}

/**
 * Decide what one hourly pass records for a cohort. The latest due milestone
 * that is not in the ledger becomes the one email; every earlier missing one is
 * recorded as skipped, so a plan that ended long before we saw it sends one
 * email, not three. A milestone older than one the ledger already holds is
 * skipped too: the order never runs backwards. A deadline at or before the
 * cutoff has nothing to warn about.
 */
export function selectRetentionNotices(input: {
	deadline: Date;
	cutoff: Date;
	existing: ReadonlySet<string> | readonly string[];
}): { pending: RetentionNoticeMilestone | null; skipped: RetentionNoticeMilestone[] } {
	const existing = new Set(input.existing);
	if (input.deadline.getTime() <= input.cutoff.getTime()) return { pending: null, skipped: [] };
	const due = RETENTION_NOTICE_MILESTONES.filter(
		(milestone) => retentionNoticeDueAt(input.deadline, milestone).getTime() <= input.cutoff.getTime(),
	);
	const missing = due.filter((milestone) => !existing.has(milestone));
	if (!missing.length) return { pending: null, skipped: [] };
	const latest = missing[missing.length - 1]!;
	const newestExisting = Math.max(-1, ...RETENTION_NOTICE_MILESTONES.flatMap((milestone, index) => (existing.has(milestone) ? [index] : [])));
	if (RETENTION_NOTICE_MILESTONES.indexOf(latest) < newestExisting) return { pending: null, skipped: missing };
	return { pending: latest, skipped: missing.slice(0, -1) };
}

/** Stable across retries and generations: one provider send per notice. */
export function retentionNoticeProviderKey(input: { workspaceId: string; deadline: Date; milestone: string }): string {
	return `retention-notice:${input.workspaceId}:${input.deadline.toISOString()}:${input.milestone}`;
}

/** A notice is stale once a later milestone is due by the database clock: that
 * milestone's own notice replaces it, so both must never reach the owner. */
export function retentionNoticeSuperseded(input: { deadline: Date; milestone: RetentionNoticeMilestone; now: Date }): boolean {
	const later = RETENTION_NOTICE_MILESTONES.slice(RETENTION_NOTICE_MILESTONES.indexOf(input.milestone) + 1);
	return later.some((milestone) => retentionNoticeDueAt(input.deadline, milestone).getTime() <= input.now.getTime());
}

/** The per-Project expiry email is the Free plan's. A paid-ended cohort is
 * warned once per Workspace, so an accepted per-Project intent whose policy is
 * not Free is skipped at preparation and again at send admission. */
export function projectExpiringMailAllowed(retentionPolicyKey: string | null | undefined): boolean {
	return retentionPolicyKey === "free_project_v1";
}
