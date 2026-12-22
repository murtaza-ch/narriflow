import { expect, test } from "bun:test";
import type { Prisma } from "@prisma/client";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { assertGenerationFinishingAuthority } from "./generation-finishing";

const WORKSPACE = "10000000-0000-4000-8000-000000000001", PROJECT = "20000000-0000-4000-8000-000000000001";
const FINISHING = "30000000-0000-4000-8000-000000000001", ACTOR = "40000000-0000-4000-8000-000000000001", DISPATCH = "50000000-0000-4000-8000-000000000001";
const reference: ExecutionDispatchReference = { dispatchId: DISPATCH, deploymentEpoch: 1, kind: "operation_driver", subject: { kind: "generation_finishing", id: FINISHING }, generation: 1, inputHash: "a".repeat(64) };

/** A finishing child export runs in the transaction this fence opens, and then takes the Project admission
 * lock itself. An export retry holds that lock while it waits for the Project row, so taking the row first deadlocks. */
test("the finishing fence takes the Project admission lock before the Project row", async () => {
	const locks: string[] = [];
	class Locked extends Error {}
	const tx = {
		$queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
			const sql = strings.join("?");
			if (sql.includes('"ExecutionEpoch"')) { locks.push("epoch"); return [{ epoch: 1, admissionOpen: true }]; }
			if (sql.includes('FROM "ExecutionDispatch"')) return [{ id: DISPATCH, kind: reference.kind, subjectKind: reference.subject.kind, subjectId: FINISHING, generation: 1, deploymentEpoch: 1, inputHash: reference.inputHash, wakeKind: null, deadlineKind: null }];
			if (sql.includes("pg_advisory_xact_lock")) { locks.push(values.includes(PROJECT) ? "project admission" : "workspace usage"); return []; }
			const row = /FROM "(\w+)"[\s\S]*FOR (?:UPDATE|SHARE)/.exec(sql)?.[1];
			if (row) locks.push(row);
			if (row === "GenerationFinishing") throw new Locked();
			return [];
		},
		generationFinishing: { findUnique: async () => ({ id: FINISHING, workspaceId: WORKSPACE, projectId: PROJECT, actorUserId: ACTOR }) },
	} as unknown as Prisma.TransactionClient;
	const fence = assertGenerationFinishingAuthority(tx, { reference, claimToken: DISPATCH }, { workspaceId: WORKSPACE, projectId: PROJECT });
	await expect(fence).rejects.toBeInstanceOf(Locked);
	expect([...new Set(locks)]).toEqual(["epoch", "User", "WorkspaceMember", "workspace usage", "Workspace", "project admission", "Project", "GenerationFinishing"]);
});
