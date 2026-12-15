import { afterEach, expect, spyOn, test } from "bun:test";
import { executionDispatchReferenceSchema, type ExecutionDispatchReference } from "@narriflow/validators/execution";
import * as admission from "./execution-admission";
import * as dispatches from "./execution-dispatch";
import * as receipts from "./execution-page-receipt";
import * as locks from "./execution-recovery-locks";
import * as dispatchRuntime from "./execution-dispatch-runtime";
import { appendProjectPurgeWake, beginUserProjectPurge, createProjectRetentionExecution } from "./project-retention-execution";

const PROJECT = "00000000-0000-4000-8000-000000000001", CLEANUP = "00000000-0000-4000-8000-000000000002";
const now = new Date("2026-12-15T10:00:00.000Z");

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

type Row = { reference: ExecutionDispatchReference; wakeKind: string | null };
type Where = { subjectKind: string; wakeKind: null; subjectId: { startsWith: string; endsWith: string } };

/** A Project with nothing pending for cleanup, and the purge's own dispatch rows. */
function purge() {
  const rows: Row[] = [], project: Record<string, unknown> = { id: PROJECT, workspaceId: "w", purgeStartedAt: null, purgeStorageVerifiedAt: null };
  let deleted = false;
  const proofs: unknown[] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes("COUNT(*)")) return [{ count: 1, bytes: 0n }];
      return sql.includes("AS now") ? [{ now }] : [];
    },
    project: {
      findUnique: async () => (deleted ? null : project),
      update: async ({ data }: { data: Record<string, unknown> }) => Object.assign(project, data),
      delete: async () => { deleted = true; },
    },
    executionDispatch: {
      findFirst: async ({ where }: { where: Where }) => rows.find(({ reference: { subject }, wakeKind }) => subject.kind === where.subjectKind
        && wakeKind === where.wakeKind && subject.id.startsWith(where.subjectId.startsWith) && subject.id.endsWith(where.subjectId.endsWith)) ?? null,
    },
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
  return { tx: tx as never, rows, proofs, run: (row: Row) => execution.run(row.reference), deleted: () => deleted };
}

/** The wait the last inventory page commits, as that page names it. */
function inventoryDone(value: ReturnType<typeof purge>, startedAt = now) {
  const id = `pr1.${PROJECT}.${startedAt.getTime()}.${now.getTime()}.await`;
  value.rows.push({ wakeKind: null, reference: { ...value.rows[0]!.reference, dispatchId: "00000000-0000-4000-8000-000000000200", subject: { kind: "maintenance", id } } });
}

test("a cleanup that finishes before the purge has listed the Project's files does not delete the Project", async () => {
  const value = purge();
  await beginUserProjectPurge(value.tx, PROJECT, 1);
  await appendProjectPurgeWake(value.tx, PROJECT, CLEANUP, now);
  const wake = value.rows[1]!;
  expect(await value.run(wake)).toEqual({ kind: "complete" });
  expect(value.proofs).toEqual([]);
  expect(value.deleted()).toBe(false);

  // An inventory of an earlier purge of the same Project proves nothing about this one.
  inventoryDone(value, new Date(now.getTime() - 1000));
  await value.run(wake);
  expect(value.deleted()).toBe(false);

  inventoryDone(value);
  await value.run(wake);
  expect(value.proofs).toHaveLength(1);
  expect(value.deleted()).toBe(true);
});
