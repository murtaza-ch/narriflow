import { describe, expect, mock, test } from "bun:test";
import { PAID_ACCESS_ENDED_GRACE_DAYS } from "@narriflow/validators";
import { endedPlanName, paidAccessEndedAt, readRetentionPlanEnded, toRetentionPlanEnded } from "./retention-plan-ended";

const deadline = new Date("2026-12-06T10:00:00.000Z");
const endedAt = new Date("2026-11-08T10:00:00.000Z");

function fakeDb(input: { deadline: Date | null; previousTier?: "pro" | null }) {
	const aggregate = mock(async (_args: unknown) => ({ _max: { expiresAt: input.deadline } }));
	const findFirst = mock(async (_args: unknown) => (input.previousTier ? { previousTier: input.previousTier } : null));
	return { aggregate, findFirst, db: { project: { aggregate }, workspaceBillingTransition: { findFirst } } as never };
}

describe("retention plan ended", () => {
	test("paid access ended exactly the grace days before the shared deadline", () => {
		expect(PAID_ACCESS_ENDED_GRACE_DAYS).toBe(28);
		expect(paidAccessEndedAt(deadline)).toEqual(endedAt);
	});

	test("the view names the plan, or says paid when it cannot be found", () => {
		expect(toRetentionPlanEnded(deadline, "Pro")).toEqual({
			plan: "Pro",
			endedAt: endedAt.toISOString(),
			deadline: deadline.toISOString(),
		});
		expect(toRetentionPlanEnded(deadline, null).plan).toBe("paid");
	});

	test("reads the newest live cohort of the Workspace and finds the plan by the Free transition at the end", async () => {
		const now = new Date("2026-11-20T00:00:00.000Z");
		const { db, aggregate, findFirst } = fakeDb({ deadline, previousTier: "pro" });
		expect(await readRetentionPlanEnded("workspace-1", now, db)).toEqual({
			plan: "Pro",
			endedAt: endedAt.toISOString(),
			deadline: deadline.toISOString(),
		});
		expect(aggregate).toHaveBeenCalledWith({
			where: {
				workspaceId: "workspace-1",
				retentionPolicyKey: "downgrade_to_free_v1",
				purgeStartedAt: null,
				expiresAt: { gt: now },
			},
			_max: { expiresAt: true },
		});
		expect(findFirst.mock.calls[0]![0]).toMatchObject({
			where: { billingAccount: { workspaceId: "workspace-1" }, nextTier: "free", effectiveAt: endedAt },
		});
	});

	test("no live cohort is no banner data, and costs no transition lookup", async () => {
		const { db, findFirst } = fakeDb({ deadline: null });
		expect(await readRetentionPlanEnded("workspace-1", new Date(), db)).toBeNull();
		expect(findFirst).not.toHaveBeenCalled();
	});

	test("an unrecorded transition falls back to paid", async () => {
		const { db } = fakeDb({ deadline, previousTier: null });
		expect((await readRetentionPlanEnded("workspace-1", new Date(), db))?.plan).toBe("paid");
		expect(await endedPlanName(db, "workspace-1", deadline)).toBeNull();
	});
});
