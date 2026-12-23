import { describe, expect, test } from "bun:test";
import type { PrismaClient, WorkspaceBillingAccount } from "@prisma/client";
import {
  BILLING_LEASE_MAX_MS,
  BILLING_LEASE_MIN_MS,
  commandClaimId,
  createBillingReconciliation,
  queueBillingReconciliation,
  recoverBillingReconciliation,
} from "./billing-reconciliation";
import { recoverBillingPage } from "./execution-account-recovery-pages";

const NOW = new Date("2026-12-24T10:00:00.000Z");
const DAY_MS = 86_400_000;

type Account = Pick<
  WorkspaceBillingAccount,
  | "id" | "workspaceId" | "reconciliationEpoch" | "reconciliationGeneration" | "nextReconcileAt" | "providerCustomerId"
  | "canonicalSubscriptionId" | "seatRevision" | "reconcileAttemptId" | "leaseExpiresAt" | "attemptCount"
>;

/**
 * The three tables this module reads, answered by the shape of each statement.
 * Locks are not modelled: the PostgreSQL suite covers those. Dispatch rows keep
 * the real unique delivery key, so a conflicting append fails as it does live.
 */
function billingDatabase(workspaceIds: string[]) {
  const accounts = new Map<string, Account>(workspaceIds.map((workspaceId) => [workspaceId, {
    id: crypto.randomUUID(), workspaceId, reconciliationEpoch: 1, reconciliationGeneration: 0,
    nextReconcileAt: new Date(NOW.getTime() + DAY_MS), providerCustomerId: `cus_${workspaceId}`,
    canonicalSubscriptionId: null, seatRevision: 0, reconcileAttemptId: null, leaseExpiresAt: null, attemptCount: 0,
  }]));
  const dispatches = new Map<string, Record<string, unknown>>();
  const change = (workspaceId: string, data: Record<string, unknown>) => {
    const row = { ...accounts.get(workspaceId)! } as Record<string, unknown>;
    for (const [key, value] of Object.entries(data)) {
      const step = value as { increment?: number; decrement?: number } | null;
      row[key] = typeof step?.increment === "number" ? (row[key] as number) + step.increment
        : typeof step?.decrement === "number" ? (row[key] as number) - step.decrement : value;
    }
    accounts.set(workspaceId, row as unknown as Account);
    return row;
  };
  const tx = {
    executionEpoch: { findUniqueOrThrow: async () => ({ epoch: 1 }) },
    workspaceBillingAccount: {
      findUnique: async ({ where }: { where: { workspaceId: string } }) => accounts.get(where.workspaceId) ?? null,
      findUniqueOrThrow: async ({ where }: { where: { workspaceId: string } }) => accounts.get(where.workspaceId)!,
      update: async ({ where, data }: { where: { workspaceId: string }; data: Record<string, unknown> }) => change(where.workspaceId, data),
      updateMany: async ({ where, data }: { where: Record<string, unknown> & { workspaceId: string }; data: Record<string, unknown> }) => {
        const row = accounts.get(where.workspaceId) as unknown as Record<string, unknown>;
        if (Object.entries(where).some(([key, value]) => row[key] !== value)) return { count: 0 };
        change(where.workspaceId, data);
        return { count: 1 };
      },
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes(`INSERT INTO "ExecutionDispatch"`)) {
        const [id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt] = values;
        if (dispatches.has(deliveryKey as string)) return [];
        const row = { id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt,
          nextDeliveryAt: NOW, deliveryAttempts: 0, acknowledgedAt: null, destinationId: null, deadLetteredAt: null, errorCode: null };
        dispatches.set(deliveryKey as string, row);
        return [row];
      }
      if (sql.includes(`"ExecutionDispatch" WHERE "deliveryKey"`)) return dispatches.has(values[0] as string) ? [dispatches.get(values[0] as string)] : [];
      if (sql.includes(`"ExecutionDispatch" WHERE "id"`)) return [...dispatches.values()].filter((row) => row.id === values[0]);
      if (sql.includes(`"ExecutionEpoch"`)) return [{ epoch: 1, admissionOpen: true }];
      if (sql.includes(`"nextReconcileAt" AS at`)) {
        return [...accounts.values()].filter((row) => row.reconciliationGeneration > 0 && row.nextReconcileAt <= NOW)
          .map((row) => ({ id: row.id, at: row.nextReconcileAt, workspaceId: row.workspaceId }));
      }
      if (sql.includes(`AS "now"`)) return [{ now: NOW }];
      return [];
    },
  };
  const client = { ...tx, $transaction: async (run: (value: typeof tx) => Promise<unknown>) => run(tx) } as unknown as PrismaClient;
  return {
    client,
    tx: tx as never,
    account: (workspaceId: string) => accounts.get(workspaceId)!,
    /** What the identity package does: it changes a due fact and queues nothing. */
    changeWithoutQueueing: (workspaceId: string, data: Partial<Account>) => { change(workspaceId, data); },
    registrations: (workspaceId: string) => [...dispatches.values()].filter((row) => row.subjectId === workspaceId && row.deadlineKind === null),
  };
}

const TEAM = "018f5f6a-4c31-7c75-9a4f-8f74f977bc10";
const OTHER = "018f5f6a-4c31-7c75-9a4f-8f74f977bc11";

describe("Billing reconciliation recovery", () => {
  test("an account changed without queueing gets a new generation instead of a conflict", async () => {
    const db = billingDatabase([TEAM]);
    const first = await queueBillingReconciliation(db.tx, TEAM);
    db.changeWithoutQueueing(TEAM, { nextReconcileAt: NOW, seatRevision: 1, reconcileAttemptId: crypto.randomUUID(), leaseExpiresAt: new Date(NOW.getTime() + 60_000) });

    const healed = await recoverBillingReconciliation(db.tx, TEAM);

    expect(healed).toMatchObject({ generation: first.generation + 1, subject: { id: TEAM } });
    expect(healed!.dispatchId).not.toBe(first.dispatchId);
    // The reader that started before the change must not commit what it read.
    expect(db.account(TEAM)).toMatchObject({ reconciliationGeneration: 2, reconcileAttemptId: null, leaseExpiresAt: null });
    // The healed generation is registered, so asking again changes nothing.
    expect(await recoverBillingReconciliation(db.tx, TEAM)).toEqual(healed);
    expect(db.registrations(TEAM)).toHaveLength(2);
  });

  test("healing keeps the live claim of a command that is still changing the provider", async () => {
    const db = billingDatabase([TEAM]);
    await queueBillingReconciliation(db.tx, TEAM);
    const command = commandClaimId();
    db.changeWithoutQueueing(TEAM, { nextReconcileAt: NOW, reconcileAttemptId: command, leaseExpiresAt: new Date(NOW.getTime() + 60_000) });

    await recoverBillingReconciliation(db.tx, TEAM);

    expect(db.account(TEAM)).toMatchObject({ reconciliationGeneration: 2, reconcileAttemptId: command });
  });

  test("an unchanged or never registered generation is repaired without a new one", async () => {
    const db = billingDatabase([TEAM, OTHER]);
    const first = await queueBillingReconciliation(db.tx, TEAM);
    expect(await recoverBillingReconciliation(db.tx, TEAM)).toEqual(first);
    // Its registration never reached the table, so there is nothing to conflict with.
    db.changeWithoutQueueing(OTHER, { reconciliationGeneration: 3, nextReconcileAt: NOW });
    expect(await recoverBillingReconciliation(db.tx, OTHER)).toMatchObject({ generation: 3 });
  });

  test("one changed account does not stop the hourly page for the others", async () => {
    const db = billingDatabase([TEAM, OTHER]);
    await queueBillingReconciliation(db.tx, TEAM);
    db.changeWithoutQueueing(OTHER, { nextReconcileAt: NOW });
    const due = await queueBillingReconciliation(db.tx, OTHER);
    db.changeWithoutQueueing(TEAM, { nextReconcileAt: NOW, seatRevision: 1 });

    const page = await recoverBillingPage(db.tx, { deploymentEpoch: 1, cutoff: NOW, after: null, limit: 10 } as never);

    expect(page.processed).toBe(2);
    expect(page.dispatchIds).toHaveLength(2);
    expect(page.dispatchIds).toContain(due.dispatchId);
  });

  test("the exact command for a changed account registers its new generation", async () => {
    const db = billingDatabase([TEAM]);
    const reference = await queueBillingReconciliation(db.tx, TEAM);
    db.changeWithoutQueueing(TEAM, { nextReconcileAt: NOW, seatRevision: 1 });
    const registered: string[] = [];
    let providerCalls = 0;
    const driver = createBillingReconciliation({ database: db.client, leaseMs: 60_000,
      register: async (ids) => { registered.push(...ids); }, reconcile: async () => { providerCalls += 1; } });

    expect(await driver.run(reference)).toEqual({ kind: "superseded" });

    expect(providerCalls).toBe(0);
    expect(registered).toEqual([db.registrations(TEAM).at(-1)!.id as string]);
    expect(db.account(TEAM).reconciliationGeneration).toBe(2);
  });

  test("a change that lands during the provider call is registered when the command ends", async () => {
    const db = billingDatabase([TEAM]);
    db.changeWithoutQueueing(TEAM, { nextReconcileAt: NOW });
    const reference = await queueBillingReconciliation(db.tx, TEAM);
    const registered: string[] = [];
    const driver = createBillingReconciliation({ database: db.client, leaseMs: 60_000,
      register: async (ids) => { registered.push(...ids); },
      reconcile: async () => { db.changeWithoutQueueing(TEAM, { seatRevision: 1 }); } });

    expect(await driver.run(reference)).toEqual({ kind: "complete" });

    expect(db.account(TEAM).reconciliationGeneration).toBe(2);
    expect(registered.at(-1)).toBe(db.registrations(TEAM).at(-1)!.id as string);
  });
});

describe("Billing reconciliation lease", () => {
  test("the driver accepts only the shared lease range", () => {
    const driver = (leaseMs: number) => () => createBillingReconciliation({ database: billingDatabase([]).client, leaseMs, register: async () => {}, reconcile: async () => {} });
    expect(BILLING_LEASE_MIN_MS).toBe(30_000);
    expect(driver(BILLING_LEASE_MIN_MS)).not.toThrow();
    expect(driver(BILLING_LEASE_MAX_MS)).not.toThrow();
    expect(driver(BILLING_LEASE_MIN_MS - 1)).toThrow("billing_lease_invalid");
    expect(driver(BILLING_LEASE_MAX_MS + 1)).toThrow("billing_lease_invalid");
  });
});
