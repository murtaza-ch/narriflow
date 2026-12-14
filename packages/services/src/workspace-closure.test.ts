import { describe, expect, test } from "bun:test";
import type { MediaCleanupObligation, Prisma } from "@prisma/client";
import { workspaceAllowsCapability, type WorkspaceCapability } from "./workspace.service";
import {
	bodyCleanupMoves,
	NOTIFICATION_BODY_WRITE_DRAIN_MS,
	notificationBodyCleanupDueAt,
	notificationBodyRetainUntil,
	wakeDeliveryBodyCleanups,
} from "./delivery-body-cleanup";
import { assertMaintenanceNext, DAILY_MAINTENANCE_PHASES, HOURLY_MAINTENANCE_PHASES } from "./execution-maintenance";
import { mediaCleanupObjectRetainUntil } from "./media-cleanup-holds";
import { OutboundDeliveryService } from "./outbound-delivery";
import { isClosedWorkspaceHandoff, UPLOAD_WORKSPACE_CLOSED_FAILURE_CODE } from "./upload-session.service";
import { createZoomTokenCipher } from "./zoom";
import { requireActiveCredentialActor } from "./credential-write-guard";
import { collectPostCommitTask, runPostCommitTasks, takePostCommitTasks } from "./post-commit";
import { SocialOAuthService } from "./social-oauth.service";
import { uploadSessionExecutionInputHash } from "./upload-session-dispatch";
import { saveZoomConnectionWithin, ZoomService } from "./zoom.service";
import {
	closedWorkspaceProjectSelection,
	CLOSURE_PROJECTS_PER_PAGE,
	CLOSURE_WORKSPACES_PER_PAGE,
	closeOwnerlessWorkspacesPage,
	CLOSURE_UPLOAD_DRAIN_MS,
	closeWorkspace,
	createClosedWorkspacePurgePage,
	expireOpenUploads,
	lockWorkspaceForClosure,
	ownerlessWorkspaceSelection,
	zoomErasureSelection,
} from "./workspace-closure";

const SEC = 1000;
const DAY = 86_400_000;
const expiresAt = new Date("2026-12-06T12:00:00.000Z");
const at = (offsetMs: number) => new Date(expiresAt.getTime() + offsetMs);
const WORKSPACE = "22222222-2222-4222-8222-222222222222";

/** The hold evaluator checks library rows first; a delivery body is in none of them. */
function holdFake(delivery: { expiresAt: Date } | null) {
	return {
		visualAsset: { findUnique: async () => null },
		audioAsset: { findUnique: async () => null }, brandFont: { findUnique: async () => null },
		executionArtifact: { findUnique: async () => null },
		outboundDelivery: { findFirst: async () => delivery },
	} as never;
}

describe("body hold through the write drain", () => {
	test("the drain is 120 seconds", () => {
		expect(NOTIFICATION_BODY_WRITE_DRAIN_MS).toBe(120 * SEC);
	});

	test("held at expiry minus 1 second, with the drain still ahead", () => {
		expect(notificationBodyRetainUntil(expiresAt, at(-SEC))).toEqual(at(120 * SEC));
	});

	test("held at expiry plus 119 seconds, after the expiry has passed", () => {
		expect(notificationBodyRetainUntil(expiresAt, at(119 * SEC))).toEqual(at(120 * SEC));
	});

	test("released at expiry plus 120 and 121 seconds", () => {
		expect(notificationBodyRetainUntil(expiresAt, at(120 * SEC))).toBeNull();
		expect(notificationBodyRetainUntil(expiresAt, at(121 * SEC))).toBeNull();
	});

	test("the hold evaluator reads the delivery's expiry and applies the same rule", async () => {
		const tx = holdFake({ expiresAt });
		const intent = { objectKey: "notifications/w/d/body.json", cleanupClass: "notification_body" } as MediaCleanupObligation;
		expect(await mediaCleanupObjectRetainUntil(tx, intent, at(119 * SEC))).toEqual(at(120 * SEC));
		expect(await mediaCleanupObjectRetainUntil(tx, intent, at(121 * SEC))).toBeNull();
		const missing = holdFake(null);
		expect(await mediaCleanupObjectRetainUntil(missing, intent, at(-SEC))).toBeNull();
	});
});

type CleanupRow = { id: string; objectKey: string; completedAt: Date | null; claimId: string | null; failureCode: string | null; nextAttemptAt: Date };

function wakeHarness(rows: CleanupRow[]) {
	const updates: Array<{ id: string; nextAttemptAt: Date }> = [];
	const queued: string[][] = [];
	const tx = {
		$queryRaw: async () => rows,
		// The one bulk update: ids and their new due times, in order.
		$executeRaw: async (_strings: TemplateStringsArray, ids: string[], dues: string[]) => {
			ids.forEach((id, index) => {
				const nextAttemptAt = new Date(dues[index]!);
				rows.find((candidate) => candidate.id === id)!.nextAttemptAt = nextAttemptAt;
				updates.push({ id, nextAttemptAt });
			});
			return ids.length;
		},
	} as unknown as Prisma.TransactionClient;
	const queue = async (_tx: unknown, ids: readonly string[]) => {
		queued.push([...ids]);
		return ids.map((id) => ({ dispatchId: `dispatch-${id}` })) as never;
	};
	return { tx, queue, updates, queued };
}

describe("body wake", () => {
	const closeAt = at(0);
	const due = notificationBodyCleanupDueAt(closeAt);
	const row = (id: string, over: Partial<CleanupRow> = {}): CleanupRow => ({
		id,
		objectKey: `notifications/${WORKSPACE}/${id}/body.json`,
		completedAt: null,
		claimId: null,
		failureCode: null,
		nextAttemptAt: new Date(closeAt.getTime() + 31 * DAY),
		...over,
	});

	test("the due time is the new expiry plus the drain", () => {
		expect(due).toEqual(at(120 * SEC));
	});

	test("a never-attempted obligation 31 days ahead moves to expiry plus 120 seconds and is queued", async () => {
		const rows = [row("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")];
		const { tx, queue, updates, queued } = wakeHarness(rows);
		const ids = await wakeDeliveryBodyCleanups(tx, [{ bodyStorageKey: rows[0]!.objectKey, expiresAt: closeAt }], queue);
		expect(updates).toEqual([{ id: rows[0]!.id, nextAttemptAt: due }]);
		expect(queued).toEqual([[rows[0]!.id]]);
		expect(ids).toEqual([`dispatch-${rows[0]!.id}`]);
	});

	test("a claimed row and a row in storage backoff stay where they are", async () => {
		const fresh = row("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
		const claimed = row("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", { claimId: "claim-1" });
		const backoff = row("cccccccc-cccc-4ccc-8ccc-cccccccccccc", { failureCode: "storage_delete_unconfirmed" });
		const claimedAt = claimed.nextAttemptAt;
		const backoffAt = backoff.nextAttemptAt;
		const { tx, queue, updates, queued } = wakeHarness([fresh, claimed, backoff]);
		const ids = await wakeDeliveryBodyCleanups(
			tx,
			[fresh, claimed, backoff].map((r) => ({ bodyStorageKey: r.objectKey, expiresAt: closeAt })),
			queue,
		);
		expect(updates.map((update) => update.id)).toEqual([fresh.id]);
		expect(queued).toEqual([[fresh.id]]);
		expect(ids).toEqual([`dispatch-${fresh.id}`]);
		expect(claimed.nextAttemptAt).toEqual(claimedAt);
		expect(backoff.nextAttemptAt).toEqual(backoffAt);
	});

	test("a parked row (object_retained) moves; a completed row and a row already due sooner do not", () => {
		expect(bodyCleanupMoves(row("a", { failureCode: "object_retained" }), due)).toBe(true);
		expect(bodyCleanupMoves(row("a", { completedAt: closeAt }), due)).toBe(false);
		expect(bodyCleanupMoves(row("a", { nextAttemptAt: at(60 * SEC) }), due)).toBe(false);
		expect(bodyCleanupMoves(row("a", { nextAttemptAt: due }), due)).toBe(false);
	});

	test("nothing is queued when no row moves", async () => {
		const { tx, queue, queued } = wakeHarness([row("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", { claimId: "x" })]);
		expect(await wakeDeliveryBodyCleanups(tx, [{ bodyStorageKey: `notifications/${WORKSPACE}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/body.json`, expiresAt: closeAt }], queue)).toEqual([]);
		expect(queued).toEqual([]);
		expect(await wakeDeliveryBodyCleanups(tx, [], queue)).toEqual([]);
	});
});

describe("seal order (Sol R3-4)", () => {
	test("a PUT that lands after closure expired the row is deleted by cleanup, never left behind", async () => {
		const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
		const key = `notifications/${WORKSPACE}/${id}/body.json`;
		const store = new Map<string, string>();
		const delivery = { expiresAt: new Date(expiresAt.getTime() + 10 * 60 * SEC) };
		const obligation: CleanupRow = { id, objectKey: key, completedAt: null, claimId: null, failureCode: null, nextAttemptAt: new Date(delivery.expiresAt.getTime() + DAY) };
		const holdTx = holdFake(delivery);
		const hold = (now: Date) => mediaCleanupObjectRetainUntil(holdTx, { objectKey: key, cleanupClass: "notification_body" } as MediaCleanupObligation, now);
		/** What the cleanup control does at `now`: nothing before the row is due, nothing while held, else delete and complete. */
		const cleanupRuns = async (now: Date) => {
			if (obligation.completedAt || obligation.nextAttemptAt > now) return "not_due";
			if (await hold(now)) return "held";
			store.delete(key);
			obligation.completedAt = now;
			return "deleted";
		};

		// 1. seal's first check passes: the expiry is ahead. Nothing is written yet.
		const sealChecked = at(0);
		expect(delivery.expiresAt > sealChecked).toBe(true);

		// 2. closure expires the row one second later and moves the cleanup row in the same transaction.
		const closure = at(SEC);
		delivery.expiresAt = closure;
		const { tx, queue } = wakeHarness([obligation]);
		await wakeDeliveryBodyCleanups(tx, [{ bodyStorageKey: key, expiresAt: delivery.expiresAt }], queue);
		expect(obligation.nextAttemptAt).toEqual(at(SEC + 120 * SEC));

		// 3. cleanup is not yet due, so it cannot run before the writer is done.
		expect(await cleanupRuns(at(SEC + 5 * SEC))).toBe("not_due");

		// 4. the PUT lands inside the drain, after the row expired.
		store.set(key, "body");

		// 5. cleanup runs when due, after the drain, and deletes what the late writer left.
		expect(await cleanupRuns(at(SEC + 120 * SEC - 1))).toBe("not_due");
		expect(await cleanupRuns(at(SEC + 121 * SEC))).toBe("deleted");
		expect(store.has(key)).toBe(false);
		expect(obligation.completedAt).not.toBeNull();
	});

	test("without the changed hold, a due row would be released the moment the expiry passes", async () => {
		// Pins the reason for the 120 seconds: a wake alone is not enough, the hold must outlast the expiry.
		const holdTx = holdFake({ expiresAt });
		const intent = { objectKey: "k", cleanupClass: "notification_body" } as MediaCleanupObligation;
		expect(await mediaCleanupObjectRetainUntil(holdTx, intent, at(SEC))).not.toBeNull();
	});
});

describe("create refuses a closed Workspace", () => {
	function createTx(workspace: { status: string } | null) {
		return {
			$queryRaw: async (strings: TemplateStringsArray) => {
				const sql = strings.join("?");
				if (sql.includes('"ExecutionEpoch"')) return [{ epoch: 1 }];
				if (sql.includes('"Workspace"')) return workspace ? [workspace] : [];
				throw new Error(`unexpected query: ${sql}`);
			},
			outboundDelivery: {
				create: async () => {
					throw new Error("a closed Workspace must write no delivery");
				},
			},
		} as never;
	}
	const service = new OutboundDeliveryService({} as never, {} as never) as unknown as {
		create(tx: unknown, input: unknown): Promise<unknown>;
	};
	const input = {
		workspaceId: WORKSPACE,
		targetKind: "webhook_subscription",
		targetId: "33333333-3333-4333-8333-333333333333",
		eventId: "event-1",
		registration: { urlFingerprint: "f" },
		payload: { ok: true },
		at: expiresAt,
		maxAttempts: 3,
	};

	test("a closed Workspace gets no delivery", async () => {
		expect(await service.create(createTx({ status: "closed" }), input)).toBeNull();
	});

	test("a missing Workspace gets no delivery", async () => {
		expect(await service.create(createTx(null), input)).toBeNull();
	});
});

describe("admission refuses closed", () => {
	const capabilities = ["content.view", "content.download", "content.edit", "processing.consume", "workspace.manage", "billing.manage", "api.manage", "members.invite"] as WorkspaceCapability[];

	test("no role holds any capability in a closed Workspace", () => {
		for (const role of ["owner", "admin", "editor", "viewer"] as const) {
			for (const capability of capabilities) {
				expect(workspaceAllowsCapability({ role, status: "closed" }, capability)).toBe(false);
			}
		}
	});

	test("an active Workspace still admits its owner", () => {
		expect(workspaceAllowsCapability({ role: "owner", status: "active" }, "content.edit")).toBe(true);
	});
});

describe("upload hand-off refusal", () => {
	test("a closed Workspace is recognised and the failure code is stable", () => {
		expect(isClosedWorkspaceHandoff({ status: "closed" })).toBe(true);
		expect(isClosedWorkspaceHandoff({ status: "active" })).toBe(false);
		expect(isClosedWorkspaceHandoff({ status: "restricted" })).toBe(false);
		expect(UPLOAD_WORKSPACE_CLOSED_FAILURE_CODE).toBe("workspace_closed");
	});
});

function sqlText(query: Prisma.Sql) {
	return query.sql.replace(/\s+/g, " ");
}

describe("closure page selection", () => {
	const page = { cutoff: expiresAt, after: null, limit: 32 } as never;

	test("selects only Workspaces whose owner User is deleted", () => {
		const text = sqlText(ownerlessWorkspaceSelection(page));
		expect(text).toContain('JOIN "User" u ON u.id = w."ownerUserId"');
		expect(text).toContain('u."deletedAt" IS NOT NULL');
		// A closed Workspace is re-selected only while it still has social account rows.
		expect(text).toContain("w.status <> 'closed' OR EXISTS");
		expect(text).not.toContain('FROM "Project"');
	});

	test("the Zoom page selects a deleted person's connection or a closed Workspace's", () => {
		const text = sqlText(zoomErasureSelection(page));
		expect(text).toContain('u."deletedAt" IS NOT NULL');
		expect(text).toContain("w.status = 'closed'");
	});

	test("one closure page closes one Workspace and returns the next position", async () => {
		const rows = [1, 2, 3].map((n) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, at: new Date(expiresAt.getTime() - n * DAY) }));
		const statements: string[] = [];
		const noRows = new Proxy({}, { get: () => async () => [] });
		const tx = {
			$queryRaw: async (strings: TemplateStringsArray | Prisma.Sql) => {
				const sql = ("sql" in strings ? strings.sql : strings.join("?")).replace(/\s+/g, " ");
				statements.push(sql);
				if (sql.includes("LIMIT")) return rows.slice(0, 2);
				if (sql.includes('FROM "Workspace" w')) return [{ status: "closed", deletedAt: new Date(), now: new Date() }];
				return [];
			},
			socialAccount: noRows,
			socialOAuthState: noRows,
			project: { count: async () => 1 },
		} as unknown as Prisma.TransactionClient;
		const result = await closeOwnerlessWorkspacesPage(tx, { deploymentEpoch: 1, cutoff: expiresAt, after: null, limit: 100 });
		expect(CLOSURE_WORKSPACES_PER_PAGE).toBe(1);
		expect(result.processed).toBe(1);
		expect(result.next).toEqual(rows[0]!);
		expect(statements.filter((sql) => sql.includes("FOR UPDATE OF w"))).toHaveLength(1);
	});

	test("the cursor continues strictly after the last row", () => {
		const text = sqlText(ownerlessWorkspaceSelection({ cutoff: expiresAt, after: { at: expiresAt, id: WORKSPACE }, limit: 32 } as never));
		expect(text).toContain('(w."createdAt", w.id) >');
	});
});

describe("phase registration", () => {
	test("the closure phases are daily, once, and after retention; purges follow the fence", () => {
		const daily = DAILY_MAINTENANCE_PHASES as readonly string[];
		expect(daily.indexOf("closed_workspace_purges")).toBe(daily.indexOf("workspace_closure") + 1);
		for (const phase of ["workspace_closure", "closed_workspace_purges", "deleted_user_zoom", "deleted_user_analytics"]) {
			expect(daily.filter((name) => name === phase)).toHaveLength(1);
			expect((HOURLY_MAINTENANCE_PHASES as readonly string[]).includes(phase)).toBe(false);
			expect(daily.indexOf(phase)).toBeGreaterThan(daily.indexOf("retention"));
		}
	});
});

const UPLOAD_ID = "55555555-5555-4555-8555-555555555555";

describe("closure never fails on upload state (P1)", () => {
	const now = at(0);
	const open = {
		id: UPLOAD_ID,
		immutableInputFingerprint: "fp",
		storageKey: "uploads/w/u/source",
		hardExpiresAt: new Date(now.getTime() + 3 * DAY),
	};

	function uploadTx(moved: Array<{ id: string }>) {
		const statements: string[] = [];
		const tx = {
			$queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
				statements.push(strings.join("?"));
				statements.push(JSON.stringify(values));
				return moved;
			},
			uploadSession: { findUniqueOrThrow: async ({ where }: { where: { id: string } }) => ({ ...open, id: where.id, status: "compensating", failureCode: "workspace_closed" }) },
		} as unknown as Prisma.TransactionClient;
		return { tx, statements };
	}

	test("an open session goes straight to compensating with the closure code, and no hashed field moves", async () => {
		const appended: Array<{ status: string; hardExpiresAt: Date }> = [];
		const { tx, statements } = uploadTx([{ id: UPLOAD_ID }]);
		const ids = await expireOpenUploads(tx, WORKSPACE, now, async (_tx, row) => {
			appended.push(row);
			return ["d1"];
		});
		const sql = statements[0]!;
		expect(sql).toContain("status = 'compensating'");
		expect(sql).toContain('"failureCode"');
		expect(sql).toContain("status IN ('initiating', 'uploading')");
		// A held reconciliation claim is invalidated in the same statement; the drain deadline is kept.
		expect(sql).toContain('"reconciliationAttemptId" = NULL');
		expect(sql).toContain('"reconciliationLeaseExpiresAt" = NULL');
		expect(sql).toContain('"reconcileAt"');
		// The execution input hash is over id, fingerprint, storage key, hardExpiresAt and epoch: none is written.
		for (const hashed of ["hardExpiresAt", '"storageKey"', '"immutableInputFingerprint"']) expect(sql).not.toContain(hashed);
		expect(statements[1]).toContain("workspace_closed");
		// The cleanup waits out the longest grant a presigned write can still be using.
		expect(statements[1]).toContain(new Date(now.getTime() + CLOSURE_UPLOAD_DRAIN_MS).toISOString());
		expect(appended).toHaveLength(1);
		expect(appended[0]!.status).toBe("compensating");
		expect(ids).toEqual(["d1"]);
	});

	test("the dispatch identity is the same before and after, so the append is never a dispatch_conflict", () => {
		const before = uploadSessionExecutionInputHash(open, 1);
		const after = uploadSessionExecutionInputHash({ ...open, status: "compensating", reconcileAt: new Date() } as never, 1);
		expect(after).toBe(before);
	});

	test("no open session, no append", async () => {
		const { tx } = uploadTx([]);
		const appended: unknown[] = [];
		expect(await expireOpenUploads(tx, WORKSPACE, now, async (_tx, row) => {
			appended.push(row);
			return [];
		})).toEqual([]);
		expect(appended).toEqual([]);
	});
});

describe("closure locks: the usage lock, then the Workspace row", () => {
	function lockTx(row: { status: string; deletedAt: Date | null; now: Date } | undefined) {
		const statements: string[] = [];
		const tx = {
			$queryRaw: async (strings: TemplateStringsArray) => {
				const sql = strings.join("?").replace(/\s+/g, " ");
				statements.push(sql);
				return sql.includes('FROM "Workspace" w') ? (row ? [row] : []) : [];
			},
		} as unknown as Prisma.TransactionClient;
		return { tx, statements };
	}
	const owner = { status: "closed", deletedAt: new Date("2026-12-01T00:00:00.000Z"), now: new Date("2026-12-06T00:00:00.000Z") };

	test("takes the usage lock, then the Workspace row FOR UPDATE, and no membership lock", async () => {
		const { tx, statements } = lockTx(owner);
		expect(await lockWorkspaceForClosure(tx, WORKSPACE)).toEqual(owner);
		expect(statements).toHaveLength(3);
		expect(statements[0]).toContain("set_config('lock_timeout'");
		expect(statements[1]).toContain("pg_advisory_xact_lock(");
		expect(statements[2]).toContain('FROM "Workspace" w');
		expect(statements[2]).toContain("FOR UPDATE OF w");
		expect(statements.some((sql) => sql.includes("WorkspaceMember"))).toBe(false);
	});

	test("closeWorkspace takes those two locks before anything else", async () => {
		const { tx, statements } = lockTx(owner);
		const noRows = new Proxy({}, { get: () => async () => [] });
		const full = Object.assign(tx, { socialAccount: noRows, socialOAuthState: noRows, project: { count: async () => 1 } });
		await closeWorkspace(full, WORKSPACE);
		const locks = statements.filter((sql) => !sql.includes("set_config"));
		expect(statements[0]).toContain("set_config('lock_timeout'");
		expect(locks.slice(0, 2).map((sql) => (sql.includes("advisory") ? "usage" : "workspace"))).toEqual(["usage", "workspace"]);
	});

	test("an owner who is not deleted closes nothing", async () => {
		const { tx } = lockTx({ ...owner, deletedAt: null });
		expect(await closeWorkspace(tx, WORKSPACE)).toEqual({ closed: false, newlyClosed: false, dispatchIds: [] });
	});
});

describe("credential writes recheck under the Workspace lock (P1)", () => {
	const USER = "44444444-4444-4444-8444-444444444444";
	const guardTx = (rows: Array<{ status: string; role: string }>) => {
		const sql: string[] = [];
		return { sql, tx: { $queryRaw: async (strings: TemplateStringsArray) => {
					sql.push(strings.join("?"));
					return rows;
				},
			} as unknown as Prisma.TransactionClient };
	};
	const input = { workspaceId: WORKSPACE, actorUserId: USER, capability: "social.manage" as const };

	test("locks the Workspace row FOR KEY SHARE and checks the member's User is not deleted", async () => {
		const { tx, sql } = guardTx([{ status: "active", role: "owner" }]);
		await requireActiveCredentialActor(tx, input);
		const [first, second] = sql.map((statement) => statement.replace(/\s+/g, " "));
		expect(first).toContain("FOR KEY SHARE");
		expect(second).toContain('u."deletedAt" IS NULL');
	});

	test("locks the Workspace row first, then reads the membership with no lock, as separate statements", async () => {
		const { tx, sql } = guardTx([{ status: "active", role: "owner" }]);
		await requireActiveCredentialActor(tx, input);
		expect(sql).toHaveLength(2);
		const [first, second] = sql.map((statement) => statement.replace(/\s+/g, " "));
		expect(first).toContain('FROM "Workspace" WHERE');
		expect(first).toContain("FOR KEY SHARE");
		expect(first).not.toContain("WorkspaceMember");
		expect(second).toContain('FROM "WorkspaceMember" m');
		expect(second).not.toMatch(/FOR (KEY )?SHARE|FOR UPDATE/);
	});

	test("a closed Workspace is refused", async () => {
		await expect(requireActiveCredentialActor(guardTx([{ status: "closed", role: "owner" }]).tx, input)).rejects.toThrow("permission");
	});

	test("a removed or deleted member (no row) is refused", async () => {
		await expect(requireActiveCredentialActor(guardTx([]).tx, input)).rejects.toThrow("do not have access");
	});

	test("a member without the capability is refused", async () => {
		await expect(requireActiveCredentialActor(guardTx([{ status: "active", role: "viewer" }]).tx, input)).rejects.toThrow("permission");
	});

	test("the social save writes nothing when the guard refuses", async () => {
		const writes: string[] = [];
		const tx = {
			$queryRaw: async () => [],
			socialAccount: new Proxy({}, { get: (_target, name) => async () => {
					writes.push(String(name));
					return null;
				},
			}),
		} as unknown as Prisma.TransactionClient;
		const service = new SocialOAuthService() as unknown as { saveAccounts(...args: unknown[]): Promise<unknown> };
		const account = { providerAccountId: "p", displayName: "n", accessToken: "t", refreshToken: "r", scopes: [] };
		await expect(service.saveAccounts({ actorUserId: USER, workspaceId: WORKSPACE, credentialOwnerUserId: USER }, "tiktok", [account], tx)).rejects.toThrow();
		expect(writes).toEqual([]);
	});

	test("the Zoom connection write is refused the same way and writes nothing", async () => {
		const writes: string[] = [];
		const tx = {
			$queryRaw: async () => [{ status: "closed", role: "owner" }],
			zoomConnection: { upsert: async () => {
					writes.push("upsert");
					return null;
				},
			},
		} as unknown as Prisma.TransactionClient;
		await expect(saveZoomConnectionWithin(tx, { workspaceId: WORKSPACE, userId: USER, zoomUserId: "z", data: {} as never })).rejects.toThrow();
		expect(writes).toEqual([]);
	});

	test("an active member's Zoom connection is written", async () => {
		const upserts: unknown[] = [];
		const tx = {
			$queryRaw: async () => [{ status: "active", role: "editor" }],
			zoomConnection: { upsert: async (args: unknown) => {
					upserts.push(args);
					return {};
				},
			},
		} as unknown as Prisma.TransactionClient;
		await saveZoomConnectionWithin(tx, { workspaceId: WORKSPACE, userId: USER, zoomUserId: "z", data: {} as never });
		expect(upserts).toHaveLength(1);
	});
});

describe("Project purges page over Projects (P2)", () => {
	const projectIds = Array.from({ length: 120 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
	const created = (index: number) => new Date(expiresAt.getTime() - (200 - index) * SEC);

	function purgeHarness(started = new Set<string>()) {
		const purged: string[] = [];
		const released: string[] = [];
		const tx = {
			$queryRaw: async (arg: unknown) => {
				const text = typeof (arg as Prisma.Sql).sql === "string" ? (arg as Prisma.Sql).sql : (arg as unknown as TemplateStringsArray).join("?");
				if (text.includes('FROM "Project" p')) {
					const sqlValues = (arg as Prisma.Sql).values;
					const after = text.includes("> ((") ? { at: sqlValues[1] as Date, id: sqlValues[2] as string } : null;
					const limit = sqlValues.at(-1) as number;
					return projectIds
						.map((id, index) => ({ id, at: created(index), workspaceId: WORKSPACE }))
						.filter((row) => !started.has(row.id))
						.filter((row) => !after || row.at > after.at || (row.at.getTime() === after.at.getTime() && row.id > after.id))
						.slice(0, limit);
				}
				if (text.includes('FROM "Workspace" WHERE status')) return [{ id: WORKSPACE }];
				return [];
			},
			project: { findUnique: async ({ where }: { where: { id: string } }) => ({ purgeStartedAt: started.has(where.id) ? new Date() : null }) },
		} as unknown as Prisma.TransactionClient;
		const handler = createClosedWorkspacePurgePage({
			releaseUsage: async (_tx, projectId) => {
				released.push(projectId);
			},
			beginPurge: async (_tx, projectId) => {
				started.add(projectId);
				purged.push(projectId);
			},
		});
		return { tx, handler, purged, released };
	}

	test("a page starts at most 50 purges and continues from the last Project", async () => {
		expect(CLOSURE_PROJECTS_PER_PAGE).toBe(50);
		const { tx, handler, purged } = purgeHarness();
		const page = { deploymentEpoch: 1, cutoff: expiresAt, after: null, limit: 100 };
		const first = await handler(tx, page);
		expect(first.processed).toBe(50);
		expect(purged).toHaveLength(50);
		expect(first.next).toEqual({ id: projectIds[49]!, at: created(49), workspaceId: WORKSPACE });
	});

	test("120 Projects of one Workspace start in three pages of one sweep, then the phase ends", async () => {
		const { tx, handler, purged, released } = purgeHarness();
		let after: { at: Date; id: string } | null = null;
		const sizes: number[] = [];
		for (let guard = 0; guard < 10; guard += 1) {
			const result = await handler(tx, { deploymentEpoch: 1, cutoff: expiresAt, after, limit: 100 });
			sizes.push(result.processed);
			if (!result.next) break;
			// A continuation always moves forward and never passes the sweep cutoff (`assertMaintenanceNext`).
			assertMaintenanceNext(result.next, after as never, expiresAt);
			after = result.next;
		}
		expect(sizes).toEqual([50, 50, 20]);
		expect(new Set(purged).size).toBe(120);
		expect(released).toEqual(purged);
	});

	test("an empty page is processed 0 with no continuation", async () => {
		const { tx, handler } = purgeHarness(new Set(projectIds));
		expect(await handler(tx, { deploymentEpoch: 1, cutoff: expiresAt, after: null, limit: 100 })).toMatchObject({ processed: 0, next: null });
	});

	test("selects only unstarted Projects of closed Workspaces, up to the cutoff", () => {
		const text = sqlText(closedWorkspaceProjectSelection({ cutoff: expiresAt, after: null, limit: 100 } as never, 50));
		expect(text).toContain("w.status = 'closed'");
		expect(text).toContain('p."purgeStartedAt" IS NULL');
		expect(text).toContain('p."createdAt" <=');
	});
});

describe("Zoom provider revoke on erasure (P2)", () => {
	const key = "test-key-for-zoom-erasure";
	const sealed = createZoomTokenCipher(key).seal("zoom-access-token");

	function eraseTx() {
		return {
			$queryRaw: async () => [{ epoch: 1, admissionOpen: true }],
			zoomConnection: {
				findUnique: async () => ({ id: "c1", revokedAt: null, accessTokenEncrypted: sealed, authorizedAt: at(-DAY), refreshOutcomeUnknown: false }),
				update: async () => ({}),
				deleteMany: async () => ({ count: 1 }),
			},
			autopilotRule: { findMany: async () => [], updateMany: async () => ({ count: 0 }) },
		} as unknown as Prisma.TransactionClient;
	}
	const service = (revoke: () => Promise<void> | void) =>
		new ZoomService({
			api: {
				revoke: async (token: string) => {
					await revoke();
					calls.push(token);
				},
			} as never,
			config: () => ({ clientId: "i", clientSecret: "s", webhookSecret: "w", encryptionKey: key }),
		});
	const calls: string[] = [];

	test("erasure queues the revoke after the commit and does not call Zoom inside the transaction", async () => {
		calls.length = 0;
		const tx = eraseTx();
		await service(() => {}).eraseWithin(tx, "c1");
		expect(calls).toEqual([]);
		const tasks = takePostCommitTasks(tx);
		expect(tasks).toHaveLength(1);
		await runPostCommitTasks(tasks);
		expect(calls).toEqual(["zoom-access-token"]);
	});

	test("a rolled-back transaction never revokes", async () => {
		calls.length = 0;
		await service(() => {}).eraseWithin(eraseTx(), "c1");
		expect(calls).toEqual([]);
	});

	test("a failing revoke is a warning, not an error, and the other tasks still run", async () => {
		const warnings: string[] = [];
		const original = console.warn;
		console.warn = (line: string) => void warnings.push(line);
		try {
			const tx = eraseTx();
			await service(() => {
				throw new Error("zoom_down");
			}).eraseWithin(tx, "c1");
			const other: string[] = [];
			collectPostCommitTask(tx, async () => {
				other.push("ran");
			});
			await runPostCommitTasks(takePostCommitTasks(tx));
			expect(other).toEqual(["ran"]);
			expect(warnings.some((line) => line.includes("zoom_provider_revoke_failed"))).toBe(true);
		} finally {
			console.warn = original;
		}
	});

	test("an already revoked connection has no token to revoke", async () => {
		const tx = eraseTx() as unknown as { zoomConnection: { findUnique: () => Promise<unknown> } };
		tx.zoomConnection.findUnique = async () => ({ id: "c1", revokedAt: at(-DAY), accessTokenEncrypted: null, authorizedAt: at(-DAY) });
		await service(() => {}).eraseWithin(tx as never, "c1");
		expect(takePostCommitTasks(tx as never)).toEqual([]);
	});
});
