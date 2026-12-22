import { expect, mock, spyOn, test } from "bun:test";
import * as db from "@narriflow/db/client";
import { executionDispatchContinuationId } from "@narriflow/services/execution-dispatch";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import type { PrismaClient } from "@prisma/client";
import type { ApiWorkerBindings } from "./worker-bindings";

mock.module("cloudflare:workers", () => ({ WorkflowEntrypoint: class {}, DurableObject: class {}, WorkerEntrypoint: class {} }));
mock.module("cloudflare:workflows", () => ({ NonRetryableError: class NonRetryableError extends Error {} }));
const { DevelopmentBindings } = await import("./development-bindings");

test("a local deadline row is confirmed as a registration, by its own instance id", async () => {
  const reference: ExecutionDispatchReference = { dispatchId: crypto.randomUUID(), kind: "operation_driver", subject: { kind: "render_group", id: crypto.randomUUID() }, deploymentEpoch: 4, generation: 1, inputHash: "a".repeat(64) };
  const row = { id: reference.dispatchId, deploymentEpoch: 4, kind: reference.kind, subjectKind: "render_group", subjectId: reference.subject.id, generation: 1, inputHash: reference.inputHash, deliveryKey: "ed_x",
    wakeKind: null, deadlineKind: "operation", observedDeadlineAt: new Date() };
  const client = { $queryRaw: async () => [row], executionEpoch: { findUnique: async () => ({ epoch: 4 }) } } as unknown as PrismaClient;
  const scope = spyOn(db, "createDatabaseScope").mockImplementation(() => new db.DatabaseScope({ createClient: () => ({ client, dispose: async () => {} }) }));
  try {
    const sent: unknown[] = [];
    const env = { ADMISSION_STATE: "open", APP_ENV: "development", HYPERDRIVE_EXEC: { connectionString: "unused" }, OPERATION_DRIVER: {}, WAKES: { send: async (body: unknown) => { sent.push(body); } } } as unknown as ApiWorkerBindings;
    const rpc = Object.assign(new (DevelopmentBindings as unknown as new () => InstanceType<typeof DevelopmentBindings>)(), { env });
    // The ledger refuses `confirmed_notified` for a row without a wake kind, so the local Worker would never acknowledge it.
    expect(await rpc.dispatch(reference)).toEqual({ status: "confirmed_created", destinationId: executionDispatchContinuationId(reference) });
    expect(sent).toEqual([{ type: "run", reference }]);
  } finally { scope.mockRestore(); }
});
