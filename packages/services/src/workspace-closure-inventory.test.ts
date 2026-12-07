import { describe, expect, test } from "bun:test";
import { Prisma, type ExecutionArtifact, type MediaCleanupObligation } from "@prisma/client";
import type { S3Client } from "@aws-sdk/client-s3";
import type { MaintenancePage } from "./execution-maintenance";
import { expireOutboundDeliveryPage, expireUploadSessionPage } from "./execution-ledger-retention";
import { createPrivateRetirementPage } from "./execution-private-retention";
import { mediaCleanupObjectRetainUntil } from "./media-cleanup-holds";
import { ownerNotDeleted } from "./retirement-owner-guard";
import { brandRowOwnerWorkspaceWhere } from "./brand-ownership";
import {
	advanceClosureListing,
	CLOSURE_LISTING_START,
	closureBrandRowsWhere,
	closureInventoryComplete,
	closureKeyOutcome,
	closureListingEmpty,
	closureOwnerPrefixes,
	closureStorageWorkDue,
	closureTemplateWhere,
	CLOSURE_INVENTORY_ROWS_PER_PAGE,
	CLOSURE_STORAGE_DELAY_MS,
	ensureClosureKeys,
	isClosureListingPrefix,
	rowsWithEveryKeyConfirmed,
	deletePlainRows,
	keyedSteps,
	runKeyedClosurePage,
	subscriptionWillNotRenew,
	type ClosureKey,
	type ClosureKeyHelperPorts,
	type ClosedWorkspace,
} from "./workspace-closure-inventory";
import { createClosureListingStorage } from "./workspace-closure-storage";

const USER = "11111111-1111-4111-8111-111111111111";
const PERSONAL = "22222222-2222-4222-8222-222222222222";
const TEAM = "33333333-3333-4333-8333-333333333333";
const now = new Date("2026-12-07T00:00:00.000Z");
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

describe("the key helper", () => {
	test("three outcomes: open, complete, none", () => {
		expect(closureKeyOutcome([])).toBe("none");
		expect(closureKeyOutcome([{ completedAt: now }])).toBe("complete");
		expect(closureKeyOutcome([{ completedAt: now }, { completedAt: null }])).toBe("open");
	});

	test("an open key is woken and nothing is admitted; a confirmed key is left; a missing key is admitted once", async () => {
		const calls: { wake: unknown[]; queue: string[][]; admit: unknown[] } = { wake: [], queue: [], admit: [] };
		const rows = [
			{ id: uuid(1), objectKey: "open", completedAt: null },
			{ id: uuid(2), objectKey: "open", completedAt: now },
			{ id: uuid(3), objectKey: "done", completedAt: now },
		];
		const tx = { $queryRaw: async () => rows } as never;
		const ports: ClosureKeyHelperPorts = {
			wake: (async (_tx: unknown, wakes: unknown[]) => { calls.wake.push(...wakes); return [uuid(1)]; }) as never,
			queue: (async (_tx: unknown, ids: string[]) => { calls.queue.push(ids); return []; }) as never,
			admit: (async (_tx: unknown, obligations: unknown[]) => { calls.admit.push(...obligations); return obligations.length; }) as never,
		};
		const drain = new Date(now.getTime() + 120_000);
		const outcomes = await ensureClosureKeys(tx, [
			{ objectKey: "open", cleanupClass: "owner_object", notBefore: drain },
			{ objectKey: "done", cleanupClass: "owner_object" },
			{ objectKey: "new", cleanupClass: "upload_source", notBefore: drain },
			{ objectKey: "new", cleanupClass: "owner_object" },
		], ports);
		expect([...outcomes]).toEqual([["open", "open"], ["done", "complete"], ["new", "none"]]);
		expect(calls.wake).toEqual([{ id: uuid(1), notBefore: drain }]);
		expect(calls.queue).toEqual([[uuid(1)]]);
		expect(calls.admit).toEqual([{ origin: "workspace_closure", cleanupClass: "upload_source", objectKey: "new", notBefore: drain }]);
	});
});

describe("completion only when every key is confirmed", () => {
	const confirmed = new Map([["a", "complete"], ["b", "complete"], ["c", "open"], ["d", "none"]] as const);
	const k = (objectKey: string): ClosureKey => ({ objectKey, cleanupClass: "owner_object" });

	test("a row leaves only when every key it names is confirmed", () => {
		const rows = [{ id: "all", keys: [k("a"), k("b")] }, { id: "open", keys: [k("a"), k("c")] }, { id: "missing", keys: [k("d")] }];
		expect(rowsWithEveryKeyConfirmed(rows, confirmed).map((row) => row.id)).toEqual(["all"]);
	});

	test("a keyed page deletes the confirmed rows only and moves its cursor past the whole page", async () => {
		const rows = Array.from({ length: CLOSURE_INVENTORY_ROWS_PER_PAGE + 1 }, (_, index) => ({ id: uuid(index + 1), at: new Date(index), keys: [k(index === 0 ? "c" : "a")] }));
		const removed: string[][] = [];
		const step = { select: async () => rows, remove: async (_tx: unknown, ids: string[]) => { removed.push(ids); } };
		const tx = { $queryRaw: async () => [{ id: uuid(99), objectKey: "a", completedAt: now }, { id: uuid(98), objectKey: "c", completedAt: null }] } as never;
		const ports: ClosureKeyHelperPorts = { wake: (async () => []) as never, queue: (async () => []) as never, admit: (async () => 0) as never };
		const workspace: ClosedWorkspace = { id: TEAM, personalOwnerUserId: null, avatarStorageKey: null, closedAt: now };
		const result = await runKeyedClosurePage(tx, step as never, workspace, null, ports);
		expect(removed).toEqual([rows.slice(1, CLOSURE_INVENTORY_ROWS_PER_PAGE).map((row) => row.id)]);
		expect(result.next).toEqual({ at: rows[CLOSURE_INVENTORY_ROWS_PER_PAGE - 1]!.at, id: rows[CLOSURE_INVENTORY_ROWS_PER_PAGE - 1]!.id });
	});

	test("every Done-when cell and the subscription must hold in the same run", () => {
		const done = { remaining: [], avatarStorageKey: null, prefixesEmpty: true, subscription: { cancelAtPeriodEnd: true, providerStatus: "active" } };
		expect(closureInventoryComplete(done)).toBe(true);
		expect(closureInventoryComplete({ ...done, remaining: ["validation_jobs"] })).toBe(false);
		expect(closureInventoryComplete({ ...done, avatarStorageKey: `workspaces/${TEAM}/avatar/a.png` })).toBe(false);
		expect(closureInventoryComplete({ ...done, prefixesEmpty: false })).toBe(false);
		expect(closureInventoryComplete({ ...done, subscription: { cancelAtPeriodEnd: false, providerStatus: "active" } })).toBe(false);
	});

	test("the subscription will not renew: flag set, no live subscription, or no billing account", () => {
		for (const status of ["active", "trialing", "past_due"]) expect(subscriptionWillNotRenew({ cancelAtPeriodEnd: false, providerStatus: status })).toBe(false);
		expect(subscriptionWillNotRenew({ cancelAtPeriodEnd: true, providerStatus: "past_due" })).toBe(true);
		expect(subscriptionWillNotRenew({ cancelAtPeriodEnd: false, providerStatus: "canceled" })).toBe(true);
		expect(subscriptionWillNotRenew({ cancelAtPeriodEnd: false, providerStatus: null })).toBe(true);
		expect(subscriptionWillNotRenew(null)).toBe(true);
	});

	test("storage work waits two hours after closure", () => {
		const cutoff = new Date(now.getTime() + CLOSURE_STORAGE_DELAY_MS);
		expect(CLOSURE_STORAGE_DELAY_MS).toBe(2 * 60 * 60 * 1000);
		expect(closureStorageWorkDue(now, cutoff)).toBe(true);
		expect(closureStorageWorkDue(new Date(now.getTime() + 1), cutoff)).toBe(false);
		expect(closureStorageWorkDue(null, cutoff)).toBe(false);
	});
});

/** Matches a row against a flat Prisma `where` of equalities, as the selections use them. */
const matches = (where: Record<string, unknown>, row: Record<string, unknown>) => Object.entries(where).every(([key, value]) => row[key] === value);

describe("template and brand selection (drill check 7)", () => {
	// The deleted person owned a personal Workspace and a team that passed to a second admin. Create and duplicate wrote
	// the person as `userId` in the team too, and the transfer did not rewrite it.
	const templates = [
		{ id: "personal", userId: USER, workspaceId: PERSONAL, isBuiltIn: false },
		{ id: "team-1", userId: USER, workspaceId: TEAM, isBuiltIn: false },
		{ id: "team-2", userId: USER, workspaceId: TEAM, isBuiltIn: false },
		{ id: "built-in", userId: null, workspaceId: null, isBuiltIn: true },
	];

	test("closing the personal Workspace selects its own custom templates and every template of the team survives", () => {
		expect(templates.filter((row) => matches(closureTemplateWhere(PERSONAL), row)).map((row) => row.id)).toEqual(["personal"]);
	});

	test("user-owned library rows require no Workspace, so a team row never matches the person", () => {
		const where = closureBrandRowsWhere({ id: PERSONAL, personalOwnerUserId: USER });
		expect(where).toEqual({ userId: USER, workspaceId: null });
		expect(matches(where, { userId: USER, workspaceId: TEAM })).toBe(false);
		expect(closureBrandRowsWhere({ id: TEAM, personalOwnerUserId: null })).toEqual({ workspaceId: TEAM });
	});

	test("a row's owner Workspace is its workspaceId, or its user's personal Workspace", () => {
		expect(brandRowOwnerWorkspaceWhere({ userId: USER, workspaceId: null })).toEqual({ personalOwnerUserId: USER });
		expect(brandRowOwnerWorkspaceWhere({ userId: USER, workspaceId: TEAM })).toEqual({ id: TEAM });
		expect(brandRowOwnerWorkspaceWhere({ userId: null, workspaceId: null })).toBeNull();
	});
});

describe("the listing", () => {
	test("success with zero keys is empty; an error, a key or a further page is not", () => {
		expect(closureListingEmpty({ ok: true, keys: [], next: null })).toBe(true);
		expect(closureListingEmpty({ ok: false })).toBe(false);
		expect(closureListingEmpty({ ok: true, keys: [`workspaces/${TEAM}/a`], next: null })).toBe(false);
		expect(closureListingEmpty({ ok: true, keys: [], next: "token" })).toBe(false);
	});

	test("owner prefixes: every Workspace lists its own and its notifications; a personal one adds the owner's library", () => {
		expect(closureOwnerPrefixes({ id: TEAM, personalOwnerUserId: null })).toEqual([
			`workspaces/${TEAM}/`, `notifications/${TEAM}/`, `pending-uploads/brand-logos/workspaces/${TEAM}/`,
		]);
		expect(closureOwnerPrefixes({ id: PERSONAL, personalOwnerUserId: USER })).toEqual([
			`workspaces/${PERSONAL}/`, `notifications/${PERSONAL}/`, `pending-uploads/brand-logos/users/${USER}/`,
			`visual-assets/${USER}/`, `brand-fonts/${USER}/`, `brand-logos/${USER}/`,
		]);
		for (const prefix of closureOwnerPrefixes({ id: PERSONAL, personalOwnerUserId: USER })) expect(isClosureListingPrefix(prefix)).toBe(true);
		for (const prefix of ["workspaces/", `workspaces/${TEAM}`, `execution/${TEAM}/`, `workspaces/${TEAM}/avatar/`, `pending-uploads/brand-logos/`]) expect(isClosureListingPrefix(prefix)).toBe(false);
	});

	test("one listed page per step: the walk pages every prefix, then each prefix gets a fresh check", () => {
		const page = (keys: string[], next: string | null = null) => ({ ok: true as const, keys, next });
		// A truncated page stays on its prefix with the token; the last page moves to the next prefix.
		let advance = advanceClosureListing(CLOSURE_LISTING_START, page(["a"], "t1"), 2);
		expect(advance).toEqual({ kind: "next", progress: { checking: false, prefixIndex: 0, continuationToken: "t1", clean: true } });
		advance = advanceClosureListing({ ...CLOSURE_LISTING_START, continuationToken: "t1" }, page(["b"]), 2);
		expect(advance).toEqual({ kind: "next", progress: { checking: false, prefixIndex: 1, continuationToken: null, clean: true } });
		// The end of a clean walk starts the separate check from the first prefix.
		advance = advanceClosureListing({ ...CLOSURE_LISTING_START, prefixIndex: 1 }, page([]), 2);
		expect(advance).toEqual({ kind: "next", progress: { checking: true, prefixIndex: 0, continuationToken: null, clean: true } });
		const checking = { checking: true, prefixIndex: 0, continuationToken: null, clean: true };
		expect(advanceClosureListing(checking, page([]), 2)).toEqual({ kind: "next", progress: { ...checking, prefixIndex: 1 } });
		expect(advanceClosureListing({ ...checking, prefixIndex: 1 }, page([]), 2)).toEqual({ kind: "checked" });
	});

	test("a failed or truncated listing never reads as empty, and a key already deleted stops the run before the check", () => {
		const checking = { checking: true, prefixIndex: 1, continuationToken: null, clean: true };
		expect(advanceClosureListing(CLOSURE_LISTING_START, { ok: false }, 2)).toEqual({ kind: "stop", reason: "listing_failed" });
		expect(advanceClosureListing(checking, { ok: false }, 2)).toEqual({ kind: "stop", reason: "listing_failed" });
		expect(advanceClosureListing(checking, { ok: true, keys: [], next: "t" }, 2)).toEqual({ kind: "stop", reason: "prefix_not_empty" });
		expect(advanceClosureListing(checking, { ok: true, keys: ["k"], next: null }, 2)).toEqual({ kind: "stop", reason: "prefix_not_empty" });
		// The walk goes on admitting keys after one already deleted, then stops instead of checking.
		const dirty = advanceClosureListing(CLOSURE_LISTING_START, { ok: true, keys: ["k"], next: null }, 2, true);
		expect(dirty).toEqual({ kind: "next", progress: { checking: false, prefixIndex: 1, continuationToken: null, clean: false } });
		expect(advanceClosureListing({ ...CLOSURE_LISTING_START, prefixIndex: 1, clean: false }, { ok: true, keys: [], next: null }, 2)).toEqual({ kind: "stop", reason: "listed_key_already_deleted" });
	});

	const config = { accountId: "a".repeat(32), bucket: "narriflow-dev", accessKeyId: "id", secretAccessKey: "secret" };
	const client = (respond: () => Promise<unknown>) => ({ send: respond }) as unknown as S3Client;

	test("the port returns a confirmed page and refuses anything else", async () => {
		const empty = createClosureListingStorage(config, { client: client(async () => ({ $metadata: { httpStatusCode: 200 }, IsTruncated: false, KeyCount: 0 })) });
		expect(await empty.listPage(`workspaces/${TEAM}/`, { limit: 1 })).toEqual({ keys: [], next: null });
		const paged = createClosureListingStorage(config, { client: client(async () => ({ $metadata: { httpStatusCode: 200 }, IsTruncated: true, KeyCount: 1, NextContinuationToken: "t", Contents: [{ Key: `workspaces/${TEAM}/a` }] })) });
		expect(await paged.listPage(`workspaces/${TEAM}/`, { limit: 1000 })).toEqual({ keys: [`workspaces/${TEAM}/a`], next: "t" });
		const failing = createClosureListingStorage(config, { client: client(async () => { throw new Error("timeout"); }) });
		await expect(failing.listPage(`workspaces/${TEAM}/`, { limit: 1 })).rejects.toThrow("timeout");
		const unconfirmed = createClosureListingStorage(config, { client: client(async () => ({ $metadata: { httpStatusCode: 500 } })) });
		await expect(unconfirmed.listPage(`workspaces/${TEAM}/`, { limit: 1 })).rejects.toThrow("closure_listing_unconfirmed");
		await expect(empty.listPage(`execution/${TEAM}/`, { limit: 1 })).rejects.toThrow("closure_listing_prefix_invalid");
	});
});

describe("hold releases for a closed owner", () => {
	const past = new Date(now.getTime() - 86_400_000);
	const libraryTx = (row: { userId: string | null; workspaceId: string | null }, closed: boolean, seen: unknown[]) => ({
		visualAsset: { findUnique: async () => ({ deletedAt: null, ...row }) },
		audioAsset: { findUnique: async () => null }, brandFont: { findUnique: async () => null },
		workspace: { findFirst: async ({ where }: { where: unknown }) => { seen.push(where); return closed ? { id: PERSONAL } : null; } },
		executionArtifact: { findUnique: async () => null },
	}) as never;
	const intent = { objectKey: `visual-assets/${USER}/a.png`, cleanupClass: "owner_object", projectId: null, clipId: null } as MediaCleanupObligation;

	test("a live asset of a closed personal Workspace holds nothing; of a live one it holds a day", async () => {
		const seen: unknown[] = [];
		expect(await mediaCleanupObjectRetainUntil(libraryTx({ userId: USER, workspaceId: null }, true, seen), intent, now)).toBeNull();
		expect(seen).toEqual([{ personalOwnerUserId: USER, status: "closed" }]);
		expect(await mediaCleanupObjectRetainUntil(libraryTx({ userId: null, workspaceId: TEAM }, false, []), intent, now)).toEqual(new Date(now.getTime() + 86_400_000));
	});

	test("a validation job or probe of a closed Workspace no longer holds its outputs", async () => {
		const artifact = { id: "artifact", storageKey: "execution/v/out.ttf", role: "probe", attemptToken: "t", committedAt: past, grantExpiresAt: past, attempt: { operationDeadlineAt: past } } as unknown as ExecutionArtifact;
		const tx = (subjectKind: string, status: string) => ({
			visualAsset: { findUnique: async () => null }, audioAsset: { findUnique: async () => null }, brandFont: { findUnique: async () => null },
			executionArtifact: { findUnique: async () => artifact },
			executionAttempt: { findUniqueOrThrow: async () => ({ dispatch: { subjectKind, subjectId: uuid(7) } }) },
			nativeValidationJob: { findUnique: async () => ({ workspaceId: TEAM }) },
			outboundProbe: { findFirst: async () => ({ workspaceId: TEAM }) },
			workspace: { findUnique: async () => ({ status }) },
		}) as never;
		const output = { objectKey: artifact.storageKey, cleanupClass: "assigned_artifact", projectId: null, clipId: null } as MediaCleanupObligation;
		for (const kind of ["native_validation", "outbound_probe"]) {
			expect(await mediaCleanupObjectRetainUntil(tx(kind, "closed"), output, now)).toBeNull();
			expect(await mediaCleanupObjectRetainUntil(tx(kind, "active"), output, now)).toEqual(new Date(now.getTime() + 86_400_000));
		}
	});
});

describe("the ordinary-retirement guard", () => {
	const cutoff = new Date("2027-02-01T00:00:00.000Z");
	const page = (limit: number): MaintenancePage => ({ deploymentEpoch: 1, cutoff, after: null, limit });

	/** A fake transaction: the selection returns `ids`; the lock statement marks `marked` as owner-deleted, reports the
	 * rest as live, and leaves `orphan` out as a row with no Workspace. */
	function fake(ids: string[], marked: Set<string>, orphan: string) {
		const log: string[] = [], selections: string[] = [], deleted: string[] = [], admitted: string[] = [];
		const tx = {
			$queryRaw: async (sql: Prisma.Sql) => {
				if (sql.sql.includes("FOR SHARE OF u")) {
					log.push("lock");
					return ids.filter((id) => id !== orphan).map((id) => ({ id, ownerDeleted: marked.has(id) }));
				}
				log.push("select");
				selections.push(sql.sql);
				return ids.map((id, index) => ({ id, at: new Date(index) }));
			},
			$executeRaw: async (sql: Prisma.Sql) => { log.push("delete"); deleted.push(...(sql.values as string[])); return sql.values.length; },
			executionArtifact: { findMany: async ({ where }: { where: { attempt: { dispatch: { subjectId: { in: string[] } } } } }) => { log.push("artifacts"); return where.attempt.dispatch.subjectId.in.map((id) => ({ storageKey: `out/${id}`, grantExpiresAt: cutoff, attempt: { operationDeadlineAt: cutoff } })); } },
			nativeValidationJob: {
				findMany: async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map((id) => ({ inputStorageKey: `in/${id}`, operationDeadlineAt: cutoff })),
				deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => { log.push("delete"); deleted.push(...where.id.in); },
			},
			outboundProbe: { deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => { log.push("delete"); deleted.push(...where.id.in); } },
		};
		const admit = (async (_tx: unknown, rows: Array<{ objectKey: string }>) => { log.push("admit"); admitted.push(...rows.map((row) => row.objectKey)); return rows.length; }) as never;
		return { tx: tx as never, log, selections, deleted, admitted, admit };
	}

	const shared = (column: string) => ownerNotDeleted(Prisma.raw(column)).sql;

	for (const probe of [false, true]) {
		test(`${probe ? "probe_rows" : "validation_rows"}: shared condition, lock before any write, marked rows kept, orphan retired, cursor past the page`, async () => {
			const ids = [uuid(1), uuid(2), uuid(3), uuid(4)], marked = new Set([uuid(2), uuid(3)]), orphan = uuid(1);
			const run = fake(ids, marked, orphan);
			const result = await createPrivateRetirementPage(probe, run.admit)(run.tx, page(3));
			expect(run.selections[0]).toContain(shared('d."workspaceId"'));
			expect(run.log.slice(0, 2)).toEqual(["select", "lock"]);
			expect(run.deleted.sort()).toEqual([uuid(1)]);
			for (const id of marked) expect(run.admitted.some((key) => key.endsWith(id))).toBe(false);
			expect(run.admitted).toContain(`out/${orphan}`);
			expect(result).toMatchObject({ processed: 3, next: { at: new Date(2), id: uuid(3) } });
		});
	}

	for (const [name, handler, table] of [["retention_deliveries", expireOutboundDeliveryPage, "OutboundDelivery"], ["retention_uploads", expireUploadSessionPage, "UploadSession"]] as const) {
		test(`${name}: shared condition, lock before the delete, marked rows kept, orphan retired, cursor past the page`, async () => {
			// One page of 32 rows (limit 1) and one more, so the page continues; the last selected row is marked.
			const ids = Array.from({ length: 33 }, (_, index) => uuid(index + 1)), marked = new Set([uuid(5), uuid(32)]), orphan = uuid(7);
			const run = fake(ids, marked, orphan);
			const result = await handler(run.tx, page(1));
			expect(run.selections[0]).toContain(shared(`"${table}"."workspaceId"`));
			expect(run.log).toEqual(["select", "lock", "delete"]);
			expect(run.deleted).not.toContain(uuid(5));
			expect(run.deleted).not.toContain(uuid(32));
			expect(run.deleted).not.toContain(uuid(33));
			expect(run.deleted).toContain(orphan);
			expect(run.deleted.length).toBe(30);
			expect(result).toMatchObject({ processed: 1, next: { at: new Date(31), id: uuid(32) } });
		});
	}
});

describe("Asset Library rows (asset library ticket 05)", () => {
	const team: ClosedWorkspace = { id: TEAM, personalOwnerUserId: null } as ClosedWorkspace;

	test("the plain-row page deletes the closed Workspace's Asset Uploads", async () => {
		const deleted: Array<{ table: string; where: unknown }> = [];
		const tx = new Proxy({}, { get: (_target, table: string) => ({ deleteMany: async ({ where }: { where: unknown }) => { deleted.push({ table, where }); return { count: 0 }; } }) });
		await deletePlainRows(tx as never, team);
		expect(deleted).toContainEqual({ table: "assetUpload", where: { workspaceId: TEAM } });
	});

	test("a visual names its thumbnail key beside its file; one without a thumbnail names only the file", async () => {
		const rows = [
			{ id: uuid(1), createdAt: now, storageKey: "workspaces/t/visual-assets/a.png", thumbnailStorageKey: "execution/thumb-a.webp" },
			{ id: uuid(2), createdAt: now, storageKey: "workspaces/t/visual-assets/b.png", thumbnailStorageKey: null },
		];
		let selected: Record<string, unknown> | undefined;
		const tx = { visualAsset: { findMany: async (args: { select: Record<string, unknown> }) => { selected = args.select; return rows; } } };
		const found = await keyedSteps.assets.select(tx as never, team, null, 16);
		expect(selected).toMatchObject({ storageKey: true, thumbnailStorageKey: true });
		expect(found.map((row) => row.keys.map((key) => key.objectKey))).toEqual([
			["workspaces/t/visual-assets/a.png", "execution/thumb-a.webp"],
			["workspaces/t/visual-assets/b.png"],
		]);
	});
});
