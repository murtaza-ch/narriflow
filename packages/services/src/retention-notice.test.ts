import { describe, expect, test } from "bun:test";
import type { Prisma } from "@prisma/client";
import { PAID_ACCESS_ENDED_GRACE_DAYS } from "@narriflow/validators";
import { assertMaintenanceNext, DAILY_MAINTENANCE_PHASES, HOURLY_MAINTENANCE_PHASES, type MaintenancePosition } from "./execution-maintenance";
import { EXECUTION_RESTORE_PHASES } from "./execution-restore";
import { createRetentionNoticePage, planProjectExpiryWarningPage, planRetentionNoticePage } from "./execution-retention-pages";
import { notificationTarget } from "./notification-execution";
import {
	projectExpiringMailAllowed,
	RETENTION_NOTICE_MILESTONES,
	retentionNoticeDueAt,
	retentionNoticeProviderKey,
	retentionNoticeSuperseded,
	selectRetentionNotices,
} from "./retention-notice";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const deadline = new Date("2027-02-01T10:00:00.000Z");
const at = (offsetMs: number) => new Date(deadline.getTime() + offsetMs);

describe("retention notice milestones", () => {
	test("the 28 days come from the plan catalog and each milestone counts back from the deadline", () => {
		expect(PAID_ACCESS_ENDED_GRACE_DAYS).toBe(28);
		expect(retentionNoticeDueAt(deadline, "start").getTime()).toBe(deadline.getTime() - 28 * DAY);
		expect(retentionNoticeDueAt(deadline, "days_7").getTime()).toBe(deadline.getTime() - 7 * DAY);
		expect(retentionNoticeDueAt(deadline, "days_1").getTime()).toBe(deadline.getTime() - DAY);
	});

	test("nothing is due before the 28 days start", () => {
		expect(selectRetentionNotices({ deadline, cutoff: at(-28 * DAY - 1), existing: [] })).toEqual({ pending: null, skipped: [] });
	});

	test("a milestone is due at exactly its time", () => {
		expect(selectRetentionNotices({ deadline, cutoff: at(-28 * DAY), existing: [] })).toEqual({ pending: "start", skipped: [] });
		expect(selectRetentionNotices({ deadline, cutoff: at(-7 * DAY), existing: ["start"] })).toEqual({ pending: "days_7", skipped: [] });
		expect(selectRetentionNotices({ deadline, cutoff: at(-DAY), existing: ["start", "days_7"] })).toEqual({ pending: "days_1", skipped: [] });
		expect(selectRetentionNotices({ deadline, cutoff: at(-DAY - 1), existing: ["start", "days_7"] })).toEqual({ pending: null, skipped: [] });
	});

	test("the latest due milestone wins and the earlier missing ones are skipped", () => {
		expect(selectRetentionNotices({ deadline, cutoff: at(-5 * DAY), existing: [] })).toEqual({ pending: "days_7", skipped: ["start"] });
	});

	test("a plan that ended long before we saw it sends one email, not three", () => {
		expect(selectRetentionNotices({ deadline, cutoff: at(-12 * HOUR), existing: [] })).toEqual({ pending: "days_1", skipped: ["start", "days_7"] });
	});

	test("a present milestone is never planned again", () => {
		expect(selectRetentionNotices({ deadline, cutoff: at(-HOUR), existing: ["start", "days_7", "days_1"] })).toEqual({ pending: null, skipped: [] });
		expect(selectRetentionNotices({ deadline, cutoff: at(-8 * DAY), existing: ["start"] })).toEqual({ pending: null, skipped: [] });
		expect(selectRetentionNotices({ deadline, cutoff: at(-2 * DAY), existing: new Set(["start", "days_7"]) })).toEqual({ pending: null, skipped: [] });
	});

	test("with only the 1-day notice recorded, the earlier missing ones are skipped and nothing is re-sent", () => {
		expect(selectRetentionNotices({ deadline, cutoff: at(-HOUR), existing: ["days_1"] })).toEqual({ pending: null, skipped: ["start", "days_7"] });
	});

	test("the order never runs backwards: nothing earlier than a recorded milestone is sent", () => {
		expect(selectRetentionNotices({ deadline, cutoff: at(-3 * DAY), existing: ["days_7"] })).toEqual({ pending: null, skipped: ["start"] });
		expect(selectRetentionNotices({ deadline, cutoff: at(-HOUR), existing: ["days_7"] })).toEqual({ pending: "days_1", skipped: ["start"] });
	});

	test("a deadline at or before the cutoff has nothing to warn about", () => {
		expect(selectRetentionNotices({ deadline, cutoff: deadline, existing: [] })).toEqual({ pending: null, skipped: [] });
		expect(selectRetentionNotices({ deadline, cutoff: at(HOUR), existing: [] })).toEqual({ pending: null, skipped: [] });
	});

	test("the provider key is stable per Workspace, deadline and milestone", () => {
		const key = retentionNoticeProviderKey({ workspaceId: "11111111-1111-4111-8111-111111111111", deadline, milestone: "days_7" });
		expect(key).toBe("retention-notice:11111111-1111-4111-8111-111111111111:2027-02-01T10:00:00.000Z:days_7");
		expect(retentionNoticeProviderKey({ workspaceId: "11111111-1111-4111-8111-111111111111", deadline: new Date(deadline), milestone: "days_7" })).toBe(key);
		expect(retentionNoticeProviderKey({ workspaceId: "11111111-1111-4111-8111-111111111111", deadline, milestone: "days_1" })).not.toBe(key);
	});
});

describe("retention notice delivery identity", () => {
	const id = "0f8a2b6c-1d3e-4f50-9a7b-2c4d6e8f1a3b";
	const reference = (subjectId: string) => ({ kind: "operation_driver", subject: { kind: "notification", id: subjectId } }) as never;

	test("a retention target round-trips through the t identity letter", () => {
		expect(notificationTarget(reference(`em1.t.${id}`))).toEqual({ kind: "retention", id });
	});

	test("the other kinds keep their letters and unknown letters stay refused", () => {
		expect(notificationTarget(reference(`em1.g.${id}`))).toEqual({ kind: "grant", id });
		expect(notificationTarget(reference(`em1.w.${id}`))).toEqual({ kind: "webhook", id });
		expect(notificationTarget(reference(`em1.p.${id}`))).toEqual({ kind: "project", id });
		expect(notificationTarget(reference(`em1.x.${id}`))).toBeNull();
		expect(notificationTarget(reference(`em1.t.not-a-uuid`))).toBeNull();
	});
});

describe("maintenance phases", () => {
	test("project warnings run hourly, not daily, beside the retention notice planner", () => {
		expect(HOURLY_MAINTENANCE_PHASES).toContain("project_warnings");
		expect(HOURLY_MAINTENANCE_PHASES).toContain("retention_notice_plans");
		expect(HOURLY_MAINTENANCE_PHASES).toContain("retention_notice_wakes");
		expect(DAILY_MAINTENANCE_PHASES as readonly string[]).not.toContain("project_warnings");
		expect(DAILY_MAINTENANCE_PHASES).toContain("retention_notice_rows");
		for (const phase of [...HOURLY_MAINTENANCE_PHASES, ...DAILY_MAINTENANCE_PHASES]) {
			expect([...HOURLY_MAINTENANCE_PHASES, ...DAILY_MAINTENANCE_PHASES].filter((other) => other === phase)).toHaveLength(1);
		}
	});

	test("restore replays retention mail like the other notices", () => {
		expect(EXECUTION_RESTORE_PHASES).toContain("retention_notices");
		expect(EXECUTION_RESTORE_PHASES).toContain("redispatch_retention_mail");
	});
});

/** The SQL text of a tagged template, with nested Prisma.Sql fragments inlined and plain values as `?`. */
function inline(strings: TemplateStringsArray, values: unknown[]): string {
	return strings.reduce((text, part, index) => {
		const value = values[index - 1];
		const piece = value && typeof value === "object" && "sql" in value ? (value as Prisma.Sql).sql.replace(/\$\d+/g, "?") : "?";
		return text + (index === 0 ? "" : piece) + part;
	}, "");
}

/** A transaction that answers the first query with `selection` and records every query's SQL. */
function recordingTx(selection: unknown[], project?: unknown, options: { now?: Date; live?: number; existing?: string[] } = {}) {
	const sql: string[] = [];
	const tx = {
		$queryRaw: async (strings: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => {
			const text = "sql" in strings ? (strings as Prisma.Sql).sql : inline(strings as TemplateStringsArray, values);
			sql.push(text);
			if (text.includes("clock_timestamp")) return [{ now: options.now ?? new Date() }];
			return sql.length === 1 ? selection : [];
		},
		project: { findUniqueOrThrow: async () => project, count: async () => options.live ?? 0 },
		retentionNoticeLedger: { findMany: async () => (options.existing ?? []).map((milestone) => ({ milestone })) },
	};
	return { tx: tx as unknown as Prisma.TransactionClient, sql };
}
const page = { deploymentEpoch: 1, cutoff: new Date("2027-01-30T10:00:00.000Z"), after: null, limit: 32 };

describe("the Free and paid-ended split", () => {
	test("the per-Project email selects only Free Projects", async () => {
		const { tx, sql } = recordingTx([]);
		await planProjectExpiryWarningPage(tx, page);
		expect(sql[0]).toContain("'free_project_v1'");
		expect(sql[0]).not.toContain("downgrade_to_free_v1");
	});

	test("a paid-ended Project the Free page selected is re-checked and gets no per-Project email", async () => {
		const { tx, sql } = recordingTx(
			[{ id: "0f8a2b6c-1d3e-4f50-9a7b-2c4d6e8f1a3b", projectId: "0f8a2b6c-1d3e-4f50-9a7b-2c4d6e8f1a3b", workspaceId: "1f8a2b6c-1d3e-4f50-9a7b-2c4d6e8f1a3b", at: new Date() }],
			{ expiresAt: new Date(page.cutoff.getTime() + HOUR), purgeStartedAt: null, retentionPolicyKey: "downgrade_to_free_v1" },
		);
		const result = await planProjectExpiryWarningPage(tx, page);
		expect(result.processed).toBe(1);
		expect(result.dispatchIds).toEqual([]);
		// The fake has no admission or ledger machinery, so an attempted intent would throw.
		expect(sql.length).toBeGreaterThan(1);
	});

	test("the Workspace page selects only paid-ended cohorts and skips ones whose latest due milestone exists", async () => {
		const { tx, sql } = recordingTx([]);
		const result = await planRetentionNoticePage(tx, page);
		expect(result).toMatchObject({ processed: 0, next: null, dispatchIds: [] });
		expect(sql[0]).toContain("'downgrade_to_free_v1'");
		expect(sql[0]).not.toContain("free_project_v1'");
		expect(sql[0]).toContain('"RetentionNoticeLedger"');
		expect(sql[0]).toContain('"purgeStartedAt" IS NULL');
	});

	test("a cohort emptied by a rescue between selection and planning records nothing", async () => {
		const row = { id: "1f8a2b6c-1d3e-4f50-9a7b-2c4d6e8f1a3b", workspaceId: "1f8a2b6c-1d3e-4f50-9a7b-2c4d6e8f1a3b", at: new Date(page.cutoff.getTime() + 20 * HOUR) };
		const { tx } = recordingTx([{ ...row, deadline: row.at }]);
		const result = await planRetentionNoticePage(tx, page);
		expect(result).toMatchObject({ processed: 1, next: null, dispatchIds: [] });
	});

	test("a full page continues from the last (deadline, Workspace) pair", async () => {
		const rows = [1, 2, 3].map((n) => ({ id: `${n}f8a2b6c-1d3e-4f50-9a7b-2c4d6e8f1a3b`, workspaceId: `${n}f8a2b6c-1d3e-4f50-9a7b-2c4d6e8f1a3b`, deadline: new Date(page.cutoff.getTime() + 20 * DAY + n * HOUR), at: new Date(page.cutoff.getTime() - 8 * DAY + n * HOUR) }));
		const { tx } = recordingTx(rows);
		const result = await planRetentionNoticePage(tx, { ...page, limit: 2 });
		expect(result.processed).toBe(2);
		expect(result.next).toMatchObject({ id: rows[1]!.id, at: rows[1]!.at });
	});
});

describe("full pages continue", () => {
	const ws = (n: number) => `${n}f8a2b6c-1d3e-4f50-9a7b-2c4d6e8f1a3b`;
	// Deadlines within 28 days of the cutoff, as the SQL selects them.
	const cohort = (n: number) => {
		const deadline = new Date(page.cutoff.getTime() + (20 + n) * DAY);
		return { id: ws(n), workspaceId: ws(n), deadline, at: new Date(deadline.getTime() - 28 * DAY) };
	};

	test("the cursor of a full page is accepted by the maintenance runner's validation and moves forward", async () => {
		const rows = [1, 2, 3].map(cohort);
		const { tx } = recordingTx(rows);
		const first = await planRetentionNoticePage(tx, { ...page, limit: 2 });
		expect(first.next).not.toBeNull();
		expect(() => assertMaintenanceNext(first.next as MaintenancePosition, null, page.cutoff)).not.toThrow();
		expect(() => assertMaintenanceNext({ at: rows[2]!.at, id: rows[2]!.id }, first.next as MaintenancePosition, page.cutoff)).not.toThrow();
		// Position at the start due time is never later than the cutoff.
		expect((first.next as MaintenancePosition).at.getTime()).toBeLessThanOrEqual(page.cutoff.getTime());
	});

	test("a deadline used as the position would be refused, which is why it is not", () => {
		const deadlinePosition = { at: cohort(1).deadline, id: ws(1) };
		expect(() => assertMaintenanceNext(deadlinePosition, null, page.cutoff)).toThrow("maintenance_page_invalid");
	});

	test("a cursor that does not advance is still refused", () => {
		const same = { at: cohort(1).at, id: ws(1) };
		expect(() => assertMaintenanceNext(same, same, page.cutoff)).toThrow("maintenance_page_invalid");
		expect(() => assertMaintenanceNext({ at: new Date(same.at.getTime() - 1), id: ws(1) }, same, page.cutoff)).toThrow("maintenance_page_invalid");
	});

	test("the selection orders and pages by the same start-due position", async () => {
		const { tx, sql } = recordingTx([]);
		await planRetentionNoticePage(tx, { ...page, after: { at: cohort(1).at, id: ws(1) } });
		expect(sql[0]).toContain(`ORDER BY p."expiresAt"-(?::int*INTERVAL '1 day'),p."workspaceId"`);
		expect(sql[0]).toContain(`(p."expiresAt"-(?::int*INTERVAL '1 day'),p."workspaceId")>((?::timestamp),?::uuid)`);
	});
});

describe("a delayed sweep", () => {
	const ws = "1f8a2b6c-1d3e-4f50-9a7b-2c4d6e8f1a3b";
	const planWith = async (now: Date, existing: string[]) => {
		const calls: Array<[string, string]> = [];
		const planner = createRetentionNoticePage({
			record: async (_tx, input) => { calls.push(["skipped", input.milestone]); },
			append: async (_tx, input) => { calls.push(["pending", input.milestone]); return undefined as never; },
		});
		const sweepCutoff = new Date(deadline.getTime() - 7 * DAY);
		const row = { id: ws, workspaceId: ws, deadline, at: new Date(deadline.getTime() - 28 * DAY) };
		const { tx } = recordingTx([row], undefined, { now, live: 1, existing });
		await planner(tx, { deploymentEpoch: 1, cutoff: sweepCutoff, after: null, limit: 32 });
		return calls;
	};

	test("a 7-day sweep that runs 6 days late plans the 1-day notice, not the 7-day one", async () => {
		const calls = await planWith(new Date(deadline.getTime() - DAY), ["start"]);
		expect(calls).toEqual([["skipped", "days_7"], ["pending", "days_1"]]);
	});

	test("on time it plans the 7-day notice", async () => {
		expect(await planWith(new Date(deadline.getTime() - 7 * DAY + 60_000), ["start"])).toEqual([["pending", "days_7"]]);
	});
});

describe("delivery-time supersede check", () => {
	const [start, days7, days1] = RETENTION_NOTICE_MILESTONES;
	test("start is superseded exactly when 7 days out, days_7 exactly when 1 day out, days_1 never", () => {
		const seven = retentionNoticeDueAt(deadline, "days_7").getTime();
		const one = retentionNoticeDueAt(deadline, "days_1").getTime();
		expect(retentionNoticeSuperseded({ deadline, milestone: start, now: new Date(seven - 1) })).toBe(false);
		expect(retentionNoticeSuperseded({ deadline, milestone: start, now: new Date(seven) })).toBe(true);
		expect(retentionNoticeSuperseded({ deadline, milestone: days7, now: new Date(one - 1) })).toBe(false);
		expect(retentionNoticeSuperseded({ deadline, milestone: days7, now: new Date(one) })).toBe(true);
		expect(retentionNoticeSuperseded({ deadline, milestone: days1, now: new Date(one) })).toBe(false);
		expect(retentionNoticeSuperseded({ deadline, milestone: days1, now: new Date(deadline.getTime() - 1) })).toBe(false);
	});

	test("a start notice is superseded once the 1-day milestone is due, even if 7 days was skipped", () => {
		expect(retentionNoticeSuperseded({ deadline, milestone: start, now: new Date(deadline.getTime() - HOUR) })).toBe(true);
	});
});

describe("the per-Project expiry email is Free only", () => {
	test("only free_project_v1 may send", () => {
		expect(projectExpiringMailAllowed("free_project_v1")).toBe(true);
		expect(projectExpiringMailAllowed("downgrade_to_free_v1")).toBe(false);
		expect(projectExpiringMailAllowed("user_deleted_v1")).toBe(false);
		expect(projectExpiringMailAllowed(null)).toBe(false);
		expect(projectExpiringMailAllowed(undefined)).toBe(false);
	});
});
