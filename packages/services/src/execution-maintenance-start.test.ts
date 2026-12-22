import { expect, test } from "bun:test";
import type { PrismaClient } from "@prisma/client";
import { ExecutionDispatchPendingError } from "./execution-dispatch";
import { ExecutionMaintenanceService } from "./execution-maintenance";

/** One epoch and one inserted dispatch row: all `start` reads. */
function database() {
  const tx = { $queryRaw: async (query: TemplateStringsArray, ...values: unknown[]) => {
    const sql = query.join("?");
    if (!sql.includes('INSERT INTO "ExecutionDispatch"')) return [{ epoch: 1, admissionOpen: true }];
    const [id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt] = values;
    return [{ id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind: null, deadlineKind: null,
      observedDeadlineAt: null, acknowledgedAt: null, deadLetteredAt: null, destinationId: null, deliveryAttempts: 0 }];
  } };
  return { $transaction: async (run: (value: typeof tx) => unknown) => run(tx) } as unknown as PrismaClient;
}

test("a start waits out a sweep that is delivering its row, and still fails when nothing is", async () => {
  const seen: string[] = [];
  const service = new ExecutionMaintenanceService({ database: database(), phases: {}, register: async ids => {
    seen.push(...ids);
    if (seen.length === 1) throw new ExecutionDispatchPendingError(new Date());
  } });
  const reference = await service.start({ cadence: "hourly", scheduledAt: new Date("2026-12-22T20:00:00.000Z") });
  expect(seen).toEqual([reference.dispatchId, reference.dispatchId]);

  const refused = new ExecutionMaintenanceService({ database: database(), phases: {}, register: async () => { throw new Error("queue refused"); } });
  await expect(refused.start({ cadence: "hourly", scheduledAt: new Date("2026-12-22T20:00:00.000Z") })).rejects.toThrow("queue refused");
});
