import { expect, test } from "bun:test";
import type { PrismaClient } from "@prisma/client";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { createNotificationExecution, retryNotificationDeliveryWithinTransaction } from "./notification-execution";

const NOW = new Date("2026-12-22T20:00:00.000Z");
const LEDGER = "00000000-0000-4000-8000-000000000001";
const PROJECT = "00000000-0000-4000-8000-000000000002";
const WORKSPACE = "00000000-0000-4000-8000-000000000003";
const reference: ExecutionDispatchReference = { dispatchId: "00000000-0000-4000-8000-000000000004", deploymentEpoch: 1, kind: "operation_driver",
  subject: { kind: "notification", id: `em1.p.${LEDGER}` }, generation: 1, inputHash: "a".repeat(64) };

/** One delivered project notice. Records the mode of every Workspace usage lock. */
function world() {
  const usage: string[] = [];
  const row = { id: LEDGER, projectId: PROJECT, sourceId: "run", outcome: "clips_ready", status: "sent", deploymentEpoch: 1, generation: 1, operationDeadlineAt: NOW, project: { workspaceId: WORKSPACE } };
  const db = {
    $transaction: (operation: (tx: unknown) => Promise<unknown>) => operation(db),
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join("?");
      if (text.includes("pg_advisory")) { expect(values[0]).toBe(`processing_usage:${WORKSPACE}`); usage.push(text.includes("_shared") ? "shared" : "exclusive"); }
      if (text.includes("\"ExecutionEpoch\"")) return [{ epoch: 1, admissionOpen: true }];
      if (text.includes("clock_timestamp")) return [{ now: NOW }];
      if (text.includes("\"ExecutionDispatch\"")) return [{ id: reference.dispatchId, deploymentEpoch: 1, kind: reference.kind, subjectKind: "notification", subjectId: reference.subject.id, generation: 1,
        inputHash: reference.inputHash, deliveryKey: "ed_notice", dueAt: NOW, nextDeliveryAt: NOW, deliveryAttempts: 1, acknowledgedAt: NOW, destinationId: "d", wakeKind: null, deadlineKind: null,
        observedDeadlineAt: null, deadLetteredAt: null, errorCode: null }];
      return [];
    },
    notificationLedger: { findUnique: async () => row },
  };
  return { db: db as unknown as PrismaClient, usage };
}

test("a delivery shares the Workspace usage lock, so mail never holds up that Workspace's renders", async () => {
  const f = world();
  const execution = createNotificationExecution({ database: f.db, register: async () => {}, prepare: async () => { throw new Error("not reached"); }, send: async () => { throw new Error("not reached"); } });
  expect(await execution.run(reference)).toEqual({ kind: "superseded" });
  expect(f.usage).toEqual(["shared"]);
});

test("a retry joins its caller's transaction, so it keeps the exclusive lock", async () => {
  const f = world();
  expect(await retryNotificationDeliveryWithinTransaction(f.db as never, { kind: "project", id: LEDGER }, { workspaceId: WORKSPACE, projectId: PROJECT })).toBe(false);
  expect(f.usage).toEqual(["exclusive"]);
});
