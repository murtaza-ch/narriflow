import { expect, test } from "bun:test";
import { createDatabaseScope, getPrismaClient, releaseDatabaseClient, withDatabaseScope } from "@narriflow/db/client";
import type { ModalBridgeCommand } from "@narriflow/validators/execution";
import type { PrismaClient } from "@prisma/client";
import { getExecutionDispatch } from "./execution-dispatch-runtime";
import { createModalDispatch } from "./modal-dispatch";

const now = new Date("2026-12-22T15:00:00.000Z"), id = crypto.randomUUID(), groupId = crypto.randomUUID(), attemptToken = crypto.randomUUID();
const row = { id, kind: "modal_execution", subjectKind: "render_group", subjectId: groupId, generation: 1, deploymentEpoch: 1, inputHash: "a".repeat(64), deliveryKey: "key",
  dueAt: now, nextDeliveryAt: now, deliveryToken: null as string | null, deliveryLeaseExpiresAt: null as Date | null, deliveryAttempts: 0, acknowledgedAt: null, destinationId: null,
  wakeKind: null, deadlineKind: null, observedDeadlineAt: null, deadLetteredAt: null, errorCode: null };

/** One delivery of a spawn over the real scope, ledger and Modal dispatch; each client logs what it does. */
async function deliverSpawn(release: boolean, answer: () => { disposition: "spawned"; callId: string }) {
  const events: string[] = [];
  let made = 0, leased = row;
  const scope = createDatabaseScope({ createClient: () => {
    const name = `client-${++made}`;
    let open = true;
    const use = (what: string) => { if (!open) throw new Error(`${name} is closed`); events.push(`${name} ${what}`); };
    // Claim: epoch, row, clock, claimed row. Settle: epoch, row, clock, then a failed delivery's own update.
    const client = {
      $transaction: async (work: (tx: unknown) => unknown) => {
        const settling = leased !== row;
        use(settling ? "settle" : "claim");
        const answers: unknown[] = settling ? [[{ epoch: 1 }], [leased], [{ now }], [{ ...leased, nextDeliveryAt: new Date(now.getTime() + 1_000) }]] : [[{ epoch: 1 }], [row], [{ now }]];
        return work({ $queryRaw: async (_sql: unknown, ...values: unknown[]) => {
          if (answers.length) return answers.shift();
          leased = { ...row, deliveryToken: String(values[0]), deliveryAttempts: 1, deliveryLeaseExpiresAt: new Date(now.getTime() + 30_000) };
          return [leased];
        }, $executeRaw: async () => 1 });
      },
      executionAttempt: { findMany: async () => { use("read attempt"); return [{ attemptToken, functionName: "render_group" }]; } },
    } as unknown as PrismaClient;
    return { client, dispose: async () => { open = false; events.push(`${name} closed`); } };
  } });
  const bridge = { command: async (command: ModalBridgeCommand) => { events.push(`modal ${command.action}`); return answer(); } };
  const result = await withDatabaseScope(scope, () => getExecutionDispatch({
    deliver: ({ reference }) => createModalDispatch(getPrismaClient()!, bridge, release ? { releaseDatabase: releaseDatabaseClient } : {}).spawn(reference),
  }).deliver(id));
  return { events, result };
}
const spawned = () => ({ disposition: "spawned" as const, callId: "fc-test" });

test("a spawn returns its client before Modal answers and settles on a fresh one", async () => {
  const { events, result } = await deliverSpawn(true, spawned);
  expect(events).toEqual(["client-1 claim", "client-1 read attempt", "client-1 closed", "modal spawn", "client-2 settle", "client-2 closed"]);
  expect(result).toEqual({ status: "acknowledged", dispatchId: id, destinationId: "fc-test" });
});

test("a spawn Modal refuses is still deferred on a fresh client", async () => {
  const { events, result } = await deliverSpawn(true, () => { throw new Error("bridge unavailable"); });
  expect(events).toEqual(["client-1 claim", "client-1 read attempt", "client-1 closed", "modal spawn", "client-2 settle", "client-2 closed"]);
  expect(result).toMatchObject({ status: "pending", reason: "delivery_failed" });
});

test("a caller that shares its client keeps it through the spawn", async () => {
  const { events, result } = await deliverSpawn(false, spawned);
  expect(events).toEqual(["client-1 claim", "client-1 read attempt", "modal spawn", "client-1 settle", "client-1 closed"]);
  expect(result.status).toBe("acknowledged");
});
