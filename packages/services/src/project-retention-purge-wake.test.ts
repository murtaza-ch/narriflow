import { createHash } from "node:crypto";
import { afterEach, expect, spyOn, test } from "bun:test";
import { executionDispatchReferenceSchema, type ExecutionDispatchReference } from "@narriflow/validators/execution";
import * as admission from "./execution-admission";
import * as dispatches from "./execution-dispatch";
import * as receipts from "./execution-page-receipt";
import * as locks from "./execution-recovery-locks";
import * as dispatchRuntime from "./execution-dispatch-runtime";
import * as cleanupAdmission from "./media-cleanup-admission";
import * as cleanupControl from "./media-cleanup-control";
import { appendProjectPurgeWake, beginUserProjectPurge, createProjectRetentionExecution } from "./project-retention-execution";

const PROJECT = "00000000-0000-4000-8000-000000000001", CLEANUP = "00000000-0000-4000-8000-000000000002";
const now = new Date("2026-12-15T10:00:00.000Z");

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

const pageHash = (id: string) => createHash("sha256").update(JSON.stringify(["project-retention-page-v1", 1, id])).digest("hex");
type Row = { reference: ExecutionDispatchReference; wakeKind: string | null };

/** A Project with nothing pending for cleanup (or the open obligations in `plans`), and the purge's own dispatch rows. */
function purge(plans: Array<{ id: string; at: Date }> = []) {
  const rows: Row[] = [], project: Record<string, unknown> = { id: PROJECT, workspaceId: "w", purgeStartedAt: null, purgeInventoryCompletedAt: null, purgeStorageVerifiedAt: null };
  let deleted = false;
  const proofs: unknown[] = [];
  const tx = {
    $queryRaw: async (query: TemplateStringsArray | { strings: string[] }) => {
      const sql = ("strings" in query ? query.strings : query).join("?");
      if (sql.includes("COUNT(*)")) return [{ count: 1, bytes: 0n }];
      if (sql.includes('FROM "MediaCleanupObligation" m WHERE m."projectId"') && sql.includes('ORDER BY m."createdAt"')) return plans;
      return /AS "?now/.test(sql) ? [{ now }] : [];
    },
    project: {
      findUnique: async () => (deleted ? null : project),
      update: async ({ data }: { data: Record<string, unknown> }) => Object.assign(project, data),
      delete: async () => { deleted = true; },
    },
    $executeRaw: async () => 0,
    socialPost: { findFirst: async () => null },
    projectDeletionReceipt: { upsert: async () => {} },
  };
  const spy = (target: object, name: string, call: (...args: never[]) => unknown) => spies.push(spyOn(target as never, name as never).mockImplementation(call as never));
  spy(admission, "readExecutionAdmission", async () => ({ epoch: 1, admissionOpen: true }));
  spy(locks, "lockExecutionRecoveryParents", async () => {});
  spy(dispatchRuntime, "collectExecutionDispatch", () => {});
  spy(receipts, "readExecutionPageReceipt", async () => null);
  spy(receipts, "executeExecutionPage", async (_tx: never, _ref: never, _audience: never, work: () => unknown) => work());
  spy(dispatches, "readExecutionDispatch", async (_tx: never, id: string) => rows.find((row) => row.reference.dispatchId === id) ?? null);
  spy(dispatches, "appendExecutionDispatch", async (_tx: never, { kind, subject, generation, deploymentEpoch, inputHash, wakeKind }: ExecutionDispatchReference & { wakeKind?: string }) => {
    const row = { wakeKind: wakeKind ?? null, reference: executionDispatchReferenceSchema.parse({ dispatchId: `00000000-0000-4000-8000-00000000010${rows.length}`, deploymentEpoch, generation, kind, subject, inputHash }) };
    rows.push(row);
    return row;
  });
  const execution = createProjectRetentionExecution({
    database: { $transaction: async (work: (value: typeof tx) => unknown) => work(tx) } as never,
    register: async () => {}, releaseUsage: async () => {}, writeDeletionReceipt: async (_key, proof) => { proofs.push(proof); },
  });
  return { tx: tx as never, rows, project, proofs, run: (row: Row) => execution.run(row.reference), deleted: () => deleted };
}

test("a cleanup that finishes before the purge has listed the Project's files does not delete the Project", async () => {
  const value = purge();
  await beginUserProjectPurge(value.tx, PROJECT, 1);
  await appendProjectPurgeWake(value.tx, PROJECT, CLEANUP, now);
  const [first, wake] = value.rows as [Row, Row];
  expect(await value.run(wake)).toEqual({ kind: "complete" });
  expect(value.proofs).toEqual([]);
  expect(value.deleted()).toBe(false);

  // The last inventory page commits the wait, which finishes the purge.
  const id = first.reference.subject.id.replace("permissions", "references");
  const last = { wakeKind: null, reference: { ...first.reference, dispatchId: CLEANUP, subject: { kind: "maintenance" as const, id }, inputHash: pageHash(id) } };
  value.rows.push(last);
  await value.run(last);
  expect(value.deleted()).toBe(false);
  expect(value.rows.filter((row) => row.wakeKind === null && row.reference.subject.id.endsWith(".await"))).toHaveLength(1);
  // A later wake needs only the Project row: the ledger may have dropped the old wait by then.
  value.rows.splice(0, value.rows.length, wake);
  await value.run(wake);
  expect(value.proofs).toHaveLength(1);
  expect(value.deleted()).toBe(true);
});

test("a new purge lists the files again", async () => {
  const value = purge();
  value.project.purgeInventoryCompletedAt = now;
  await beginUserProjectPurge(value.tx, PROJECT, 1);
  expect(value.project.purgeInventoryCompletedAt).toBeNull();
});

test("the purge's plans pass asks a row in a superseded render's grace now, not after the grace", async () => {
  const OBLIGATION = "00000000-0000-4000-8000-000000000003", PLANS = "00000000-0000-4000-8000-000000000004";
  const value = purge([{ id: OBLIGATION, at: now }]);
  const woken: unknown[] = [];
  spies.push(spyOn(cleanupAdmission, "wakeParkedMediaCleanup").mockImplementation(async (_tx, wakes, options) => { woken.push([wakes, options]); return []; }));
  spies.push(spyOn(cleanupControl, "queueMediaCleanupBatchWithinTransaction").mockImplementation(async () => []));
  await beginUserProjectPurge(value.tx, PROJECT, 1);
  const [first] = value.rows as [Row];
  const id = first.reference.subject.id.replace("permissions", "plans");
  const plans = { wakeKind: null, reference: { ...first.reference, dispatchId: PLANS, subject: { kind: "maintenance" as const, id }, inputHash: pageHash(id) } };
  value.rows.push(plans);
  expect(await value.run(plans)).toEqual({ kind: "complete" });
  expect(woken).toEqual([[[{ id: OBLIGATION }], { purge: true }]]);
});
