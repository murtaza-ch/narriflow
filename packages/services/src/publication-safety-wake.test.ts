import { describe, expect, test } from "bun:test";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import type { MaintenancePage } from "./execution-maintenance";
import {
	planPerformanceCaptureRecoveryPage,
	planPerformanceCaptureRedispatchPage,
	planPerformanceGuidancePage,
	planPublicationReceiptRecoveryPage,
	planPublicationReceiptRedispatchPage,
	planStandingGrantExpiryPage,
	planStandingGrantRedispatchPage,
} from "./publication-maintenance";
import { appendPerformanceGuidance, createPublicationObservations } from "./publication-observations";
import { createPublicationProducers } from "./publication-producers";

const HOUR = 3_600_000, DAY = 86_400_000;
const NOW = new Date("2026-12-22T10:00:30.000Z"), CUTOFF = new Date("2026-12-22T10:00:00.000Z");
const WORKSPACE = "10000000-0000-4000-8000-000000000001", VIDEO = "20000000-0000-4000-8000-000000000001";
const CAPTURE = "30000000-0000-4000-8000-000000000001", RECEIPT = "40000000-0000-4000-8000-000000000001", GRANT = "50000000-0000-4000-8000-000000000001";
type Row = Record<string, unknown>;

/** One ledger and one row of each observed kind, behind the exact statements the
 * planners and handlers issue. An unknown statement fails the test. */
function store() {
	const state = {
		now: NOW, ledger: [] as Row[], receipts: new Map<string, Row>(), overdue: [] as Row[], sql: [] as string[], paged: [] as { sql: string; values: unknown[] }[], reads: 0, events: 0,
		capture: { id: CAPTURE, trackedVideoId: VIDEO, slot: 0, state: "scheduled", attempts: 0, dueAt: new Date(CUTOFF.getTime() - HOUR), leaseOwner: null, leaseExpiresAt: null, skipReason: null } as Row,
		receipt: { id: RECEIPT, attemptId: RECEIPT, platform: "youtube_shorts", platformPostId: "video", createdAt: new Date(CUTOFF.getTime() - HOUR), enrichedAt: null, providerProcessingStatus: "processing",
			enrichmentClaimId: null, enrichmentLeaseExpiresAt: null, enrichmentNextCheckAt: null, enrichmentCheckCount: 0 } as Row,
		grant: { id: GRANT, workspaceId: WORKSPACE, kind: "publish", autopilotRuleId: null, status: "active", revision: 1, expiresAt: new Date(CUTOFF.getTime() - HOUR) } as Row,
	};
	const video = { id: VIDEO, workspaceId: WORKSPACE, platform: "youtube_shorts", platformPostId: "video", socialAccountId: GRANT, socialPost: null };
	const attempt = { processingDeadline: new Date(NOW.getTime() + DAY), socialPostId: RECEIPT, socialPost: { deploymentEpoch: 1 }, frozenState: { socialAccountId: GRANT } };
	const write = (row: Row, data: Row) => {
		for (const [key, value] of Object.entries(data)) row[key] = value && typeof value === "object" && "increment" in value ? Number(row[key]) + Number(value.increment) : value;
		return row;
	};
	const tx = {
		async $queryRaw(query: TemplateStringsArray | Prisma.Sql, ...bound: unknown[]) {
			const [strings, values] = "values" in query && Array.isArray(query.values) ? [query.strings, query.values as unknown[]] : [query as TemplateStringsArray, bound];
			const sql = strings.join("?").replace(/\s+/g, " ").trim();
			state.sql.push(sql);
			if (sql.includes('FROM "ExecutionEpoch"')) return [{ epoch: 1, admissionOpen: true }];
			if (sql.includes("clock_timestamp() AT TIME ZONE 'UTC' AS") && sql.startsWith("SELECT clock")) return [{ now: state.now }];
			if (sql.startsWith('INSERT INTO "ExecutionDispatch"')) {
				const [id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt] = values;
				if (state.ledger.some(row => row.deliveryKey === deliveryKey)) return [];
				const row = { id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt,
					createdAt: state.now, nextDeliveryAt: state.now, deliveryAttempts: 0, acknowledgedAt: null, deadLetteredAt: null, destinationId: null, errorCode: null };
				state.ledger.push(row);
				return [row];
			}
			if (sql.startsWith('SELECT * FROM "ExecutionDispatch"')) return state.ledger.filter(row => row.id === values[0] || row.deliveryKey === values[0]);
			if (sql.startsWith('INSERT INTO "WorkspaceEventKey"')) return [];
			if (/LIMIT \?$/.test(sql)) {
				const statement = Prisma.sql(strings, ...values);
				state.paged.push({ sql: statement.sql.replace(/\s+/g, " ").trim(), values: statement.values });
				return state.overdue;
			}
			if (sql.includes("FOR UPDATE") || sql.includes("FOR SHARE") || sql.includes("advisory")) return [];
			throw Error(`Unexpected SQL: ${sql}`);
		},
		async $executeRaw() { return 0; },
		executionDispatch: {
			findMany: async ({ where }: { where: Row }) => state.ledger.filter(row => Object.entries(where).every(([key, value]) => row[key] === value)).slice(0, 2),
			findUniqueOrThrow: async ({ where }: { where: { id: string } }) => state.ledger.find(row => row.id === where.id),
		},
		executionInboxReceipt: {
			findUnique: async ({ where }: { where: { audience_deliveryId: { deliveryId: string } } }) => state.receipts.get(where.audience_deliveryId.deliveryId) ?? null,
			create: async ({ data }: { data: Row }) => { state.receipts.set(String(data.deliveryId), data); },
		},
		performanceCapture: {
			findUnique: async () => ({ ...state.capture, trackedVideo: video }), findUniqueOrThrow: async () => ({ ...state.capture, trackedVideo: video }), findFirst: async () => null,
			updateMany: async () => ({ count: 0 }), update: async ({ data }: { data: Row }) => write(state.capture, data),
		},
		providerReceipt: {
			findUnique: async () => ({ ...state.receipt, attempt }), findUniqueOrThrow: async () => ({ ...state.receipt, attempt }), update: async ({ data }: { data: Row }) => write(state.receipt, data),
		},
		standingGrant: { findUnique: async () => ({ ...state.grant }), update: async ({ data }: { data: Row }) => write(state.grant, data) },
		standingGrantEvent: { create: async () => { state.events++; }, findFirst: async () => ({ id: VIDEO }) },
		socialPublicationAttempt: { findUnique: async () => ({ socialPostId: RECEIPT }) },
		socialPost: { findUnique: async () => ({ id: RECEIPT, workspaceId: WORKSPACE, projectId: null, socialAccountId: null, status: "posted" }), updateMany: async () => ({ count: 0 }) },
	};
	const database = { ...tx, $transaction: (work: (value: typeof tx) => unknown) => work({ ...tx }) } as unknown as PrismaClient;
	return { state, tx: tx as unknown as Prisma.TransactionClient, database };
}
type Store = ReturnType<typeof store>;
const reference = (row: Row): ExecutionDispatchReference => ({ dispatchId: String(row.id), deploymentEpoch: 1, kind: "maintenance", subject: { kind: "maintenance", id: String(row.subjectId) }, generation: 1, inputHash: String(row.inputHash) });
const observations = ({ state, database }: Store) => createPublicationObservations({ database, register: async () => {}, fetch: (async () => { throw Error("no provider call expected"); }) as unknown as typeof fetch,
	accounts: { getPublishAccount: async () => { state.reads++; throw Object.assign(Error("gone"), { code: "social_account_missing" }); } } });
const page = (cutoff = CUTOFF): MaintenancePage => ({ deploymentEpoch: 1, cutoff, after: null, limit: 32 });
const overdue = (id: string) => [{ id, at: CUTOFF, workspaceId: WORKSPACE, projectId: null, socialAccountId: null, postId: RECEIPT, attemptId: RECEIPT }];

const families = [
	{ name: "capture", id: CAPTURE, recovery: planPerformanceCaptureRecoveryPage, redispatch: planPerformanceCaptureRedispatchPage, run: (all: Store, ref: ExecutionDispatchReference) => observations(all).dispatch(ref),
		row: (all: Store) => all.state.capture, dueKey: "dueAt", settled: (all: Store) => all.state.capture.state === "skipped", effects: (all: Store) => all.state.reads },
	{ name: "receipt", id: RECEIPT, recovery: planPublicationReceiptRecoveryPage, redispatch: planPublicationReceiptRedispatchPage, run: (all: Store, ref: ExecutionDispatchReference) => observations(all).dispatch(ref),
		row: (all: Store) => all.state.receipt, dueKey: "enrichmentNextCheckAt", settled: (all: Store) => all.state.receipt.enrichedAt !== null, effects: (all: Store) => all.state.reads },
	{ name: "grant", id: GRANT, recovery: planStandingGrantExpiryPage, redispatch: planStandingGrantRedispatchPage, run: (all: Store, ref: ExecutionDispatchReference) => createPublicationProducers({ database: all.database, register: async () => {} }).dispatch(ref),
		row: (all: Store) => all.state.grant, dueKey: "expiresAt", settled: (all: Store) => all.state.grant.status === "expired", effects: (all: Store) => all.state.events },
] as const;

for (const family of families) {
	describe(`${family.name} safety wake`, () => {
		async function lost() {
			const all = store();
			all.state.overdue = overdue(family.id);
			const planned = await family.recovery(all.tx, page());
			const [base, wake] = all.state.ledger as [Row, Row];
			return { all, planned, base, wake };
		}
		test("an overdue row whose base was acknowledged gets a new row for each cutoff", async () => {
			const { all, planned, base, wake } = await lost();
			expect(planned.dispatchIds).toEqual([String(base.id), String(wake.id)]);
			expect(base.wakeKind).toBeNull();
			expect(wake).toMatchObject({ subjectId: base.subjectId, inputHash: base.inputHash, dueAt: CUTOFF, wakeKind: `publication_safety_${CUTOFF.getTime()}`, deadlineKind: null });
			base.acknowledgedAt = NOW; wake.acknowledgedAt = NOW;
			expect((await family.recovery(all.tx, page())).dispatchIds).toEqual(planned.dispatchIds);
			const later = await family.recovery(all.tx, page(new Date(CUTOFF.getTime() + HOUR)));
			expect(all.state.ledger).toHaveLength(3);
			expect(later.dispatchIds).toEqual([String(base.id), String(all.state.ledger[2]!.id)]);
		});
		test("the wake settles the obligation once, and a second delivery changes nothing", async () => {
			const { all, base, wake } = await lost();
			expect((await family.run(all, reference(wake))).kind).toBe("complete");
			expect(family.settled(all)).toBe(true);
			expect(family.effects(all)).toBe(1);
			await family.run(all, reference(wake));
			await family.run(all, reference(base));
			expect(family.effects(all)).toBe(1);
		});
		test("a wake delivered before its cutoff only waits", async () => {
			const { all, wake } = await lost();
			all.state.now = new Date(CUTOFF.getTime() - 1);
			expect(await family.run(all, reference(wake))).toMatchObject({ kind: "sleep", dueAt: CUTOFF });
			expect(family.settled(all)).toBe(false);
		});
		test("a row that moved past the cutoff before the page locked it gets no wake", async () => {
			const all = store();
			all.state.overdue = overdue(family.id);
			family.row(all)[family.dueKey] = new Date(CUTOFF.getTime() + 1);
			await family.recovery(all.tx, page());
			expect(all.state.ledger.filter(row => row.wakeKind !== null)).toHaveLength(0);
		});
		test("the restore redispatch page appends the base row alone", async () => {
			const all = store();
			all.state.overdue = overdue(family.id);
			await family.redispatch(all.tx, page());
			expect(all.state.ledger.map(row => row.wakeKind)).toEqual([null]);
		});
	});
}

describe("leased observations", () => {
	const lease = (all: Store, family: "capture" | "receipt", until: Date) => Object.assign(all.state[family], family === "capture"
		? { leaseOwner: VIDEO, leaseExpiresAt: until } : { enrichmentClaimId: VIDEO, enrichmentLeaseExpiresAt: until });
	for (const family of ["capture", "receipt"] as const) {
		const recovery = family === "capture" ? planPerformanceCaptureRecoveryPage : planPublicationReceiptRecoveryPage;
		const claim = family === "capture" ? "leaseOwner" : "enrichmentClaimId";
		test(`a ${family} lease that expired is released by its wake`, async () => {
			const all = store();
			all.state.overdue = overdue(family === "capture" ? CAPTURE : RECEIPT);
			lease(all, family, new Date(CUTOFF.getTime() - 1));
			await recovery(all.tx, page());
			const wake = all.state.ledger.find(row => row.wakeKind !== null)!;
			await observations(all).dispatch(reference(wake));
			expect(all.state[family][claim]).toBeNull();
		});
		test(`a ${family} claimed again before the page locked it keeps its live lease`, async () => {
			const all = store();
			all.state.overdue = overdue(family === "capture" ? CAPTURE : RECEIPT);
			lease(all, family, new Date(NOW.getTime() + 60_000));
			await recovery(all.tx, page());
			expect(all.state.ledger.map(row => row.wakeKind)).toEqual([null]);
			await observations(all).dispatch(reference(all.state.ledger[0]!));
			expect(all.state[family][claim]).toBe(VIDEO);
		});
		test(`a stale ${family} watch recovers the base row beside an open safety wake`, async () => {
			const all = store();
			all.state.overdue = overdue(family === "capture" ? CAPTURE : RECEIPT);
			lease(all, family, new Date(CUTOFF.getTime() - 1));
			await recovery(all.tx, page());
			const stale = all.state.ledger[0]!;
			lease(all, family, null as unknown as Date);
			Object.assign(all.state[family], { [claim]: null });
			await recovery(all.tx, page());
			const base = all.state.ledger.find(row => row.wakeKind === null && row !== stale)!;
			expect(all.state.ledger.filter(row => row.subjectId === base.subjectId)).toHaveLength(2);
			expect((await observations(all).dispatch(reference(stale))).dispatchIds).toEqual([String(base.id)]);
		});
	}
});

describe("guidance chain repair", () => {
	test("the daily page appends exactly the night the chain itself would append", async () => {
		const all = store();
		all.state.overdue = [{ id: WORKSPACE }];
		const planned = await planPerformanceGuidancePage(all.tx, page(new Date("2026-12-22T00:00:00.000Z")));
		const night = new Date("2026-12-23T00:00:00.000Z");
		expect(all.state.ledger).toHaveLength(1);
		expect(all.state.ledger[0]).toMatchObject({ subjectId: `po1.g.${WORKSPACE}.${night.getTime()}`, dueAt: night, wakeKind: null });
		expect(await appendPerformanceGuidance(all.tx, WORKSPACE, night)).toBe(planned.dispatchIds![0]!);
		expect(all.state.ledger).toHaveLength(1);
	});
	test("the page asks for the Workspaces with 30 posts in the last 180 days, past its cursor", async () => {
		const all = store(), since = new Date(NOW.getTime() - 180 * DAY);
		const posts = 'SELECT w."id" FROM "Workspace" w WHERE EXISTS (SELECT 1 FROM "TrackedVideo" v WHERE v."workspaceId"=w."id" AND v."publishedAt" >= (?::timestamp) OFFSET ?)';
		await planPerformanceGuidancePage(all.tx, page());
		await planPerformanceGuidancePage(all.tx, { ...page(), after: { at: new Date(0), id: WORKSPACE } });
		expect(all.state.paged).toEqual([
			{ sql: `${posts} ORDER BY w."id" LIMIT ?`, values: [since, 29, 33] },
			{ sql: `${posts} AND w."id" > ?::uuid ORDER BY w."id" LIMIT ?`, values: [since, 29, WORKSPACE, 33] },
		]);
	});
	test("pages move by Workspace id", async () => {
		const all = store(), second = WORKSPACE.replace(/1$/, "2");
		all.state.overdue = [{ id: WORKSPACE }, { id: second }];
		const first = await planPerformanceGuidancePage(all.tx, { ...page(), limit: 1 });
		expect(first).toMatchObject({ processed: 1, next: { at: new Date(0), id: WORKSPACE } });
		all.state.overdue = [{ id: second }];
		expect(await planPerformanceGuidancePage(all.tx, { ...page(), limit: 1, after: first.next })).toMatchObject({ processed: 1, next: null });
	});
});
