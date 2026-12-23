import { describe, expect, spyOn, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { Prisma } from "@prisma/client";
import { appendCurrentExecutionDispatch, appendExecutionDispatch, appendStableExecutionDispatch, executionDispatchDelivery, executionDispatchIdentity, createExecutionDispatch, ExecutionDispatchError, type ExecutionDispatchDatabase, type ExecutionDispatchRecord } from "./execution-dispatch";
import { recoverPendingDispatchPage } from "./execution-maintenance-pages";

const registration = {
  deploymentEpoch: 1, kind: "import_pipeline" as const,
  subject: { kind: "ingest_job" as const, id: "477b7dc3-0584-44db-8ae7-e9269e8d37af" }, generation: 1,
};

describe("Execution Dispatch identity", () => {
  test("separates wake/deadline delivery identities from their stable Workflow instance", async () => {
    const initial = await executionDispatchIdentity(registration);
    const audio = await executionDispatchIdentity({ ...registration, wakeKind: "audio_ready" });
    const video = await executionDispatchIdentity({ ...registration, wakeKind: "video_ready" });
    const deadline = await executionDispatchIdentity({ ...registration, deadlineKind: "lease", observedDeadlineAt: new Date("2026-10-31T00:02:00.000Z") });
    expect(new Set([initial.deliveryKey, audio.deliveryKey, video.deliveryKey, deadline.deliveryKey]).size).toBe(4);
    expect([audio.instanceId, video.instanceId, deadline.instanceId]).toEqual([initial.instanceId, initial.instanceId, initial.instanceId]);
    expect(initial.deliveryKey.length).toBeLessThanOrEqual(100);
    expect(initial.instanceId.length).toBeLessThanOrEqual(100);
    expect(await executionDispatchIdentity(registration)).toEqual(initial);
    expect((await executionDispatchIdentity({ ...registration, deploymentEpoch: 2 })).instanceId).not.toBe(initial.instanceId);
  });
});


describe("Execution Dispatch append", () => {
  const dueAt = new Date("2026-12-23T12:00:00.000Z"), later = new Date("2026-12-23T12:05:00.000Z"), inputHash = "a".repeat(64);
  /** The epoch row and the dispatch table, unique by delivery key. */
  function ledger(epoch = 1) {
    const rows = new Map<string, Record<string, unknown>>(), sql: string[] = [];
    const $queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join("?").replace(/\s+/g, " ").trim();
      sql.push(text.split(" ").slice(0, 3).join(" "));
      if (text.includes('FROM "ExecutionEpoch"')) return [{ epoch }];
      if (text.startsWith("SELECT * FROM \"ExecutionDispatch\"")) return [rows.get(String(values[0]))];
      const [id, kind, subjectKind, subjectId, generation, deploymentEpoch, hash, deliveryKey, due, wakeKind, deadlineKind, observedDeadlineAt] = values;
      if (rows.has(String(deliveryKey))) return [];
      const row = { id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash: hash, deliveryKey, dueAt: due, nextDeliveryAt: due, wakeKind, deadlineKind, observedDeadlineAt,
        deliveryAttempts: 0, acknowledgedAt: null, destinationId: null, deadLetteredAt: null, errorCode: null };
      rows.set(String(deliveryKey), row);
      return [row];
    };
    return { tx: { $queryRaw } as unknown as Prisma.TransactionClient, sql };
  }

  test("a stable append keeps the first due time and still refuses any other difference", async () => {
    const { tx, sql } = ledger();
    const first = await appendStableExecutionDispatch(tx, { ...registration, inputHash, dueAt });
    expect(sql).toEqual(['SELECT "epoch" FROM', 'INSERT INTO "ExecutionDispatch"']);
    const again = await appendStableExecutionDispatch(tx, { ...registration, inputHash, dueAt: later });
    expect(again).toEqual(first);
    expect(again.dueAt).toEqual(dueAt);
    await expect(appendStableExecutionDispatch(tx, { ...registration, inputHash: "b".repeat(64), dueAt })).rejects.toMatchObject({ code: "dispatch_conflict" });
    await expect(appendExecutionDispatch(tx, { ...registration, inputHash, dueAt: later })).rejects.toMatchObject({ code: "dispatch_conflict" });
    await expect(appendStableExecutionDispatch(ledger(2).tx, { ...registration, inputHash, dueAt })).rejects.toMatchObject({ code: "epoch_superseded" });
  });

  test("an append for the current epoch reads the epoch once and stores it", async () => {
    const { tx, sql } = ledger(7);
    const { deploymentEpoch: _epoch, ...obligation } = registration;
    expect((await appendCurrentExecutionDispatch(tx, { ...obligation, inputHash, dueAt })).reference.deploymentEpoch).toBe(7);
    expect(sql).toEqual(['SELECT "epoch" FROM', 'INSERT INTO "ExecutionDispatch"']);
  });
});

describe("Execution Dispatch admission boundaries", () => {
  test("only a wake kind makes a delivery a wake: a bare deadline row is a registration", () => {
    const at = new Date("2026-10-31T00:02:00.000Z"), mode = (values: Partial<ExecutionDispatchRecord>) =>
      executionDispatchDelivery({ wakeKind: null, deadlineKind: null, observedDeadlineAt: null, ...values } as ExecutionDispatchRecord).mode;
    expect(mode({})).toBe("registration");
    expect(mode({ deadlineKind: "operation", observedDeadlineAt: at })).toBe("registration");
    expect(mode({ wakeKind: "execution_acquired", deadlineKind: "lease", observedDeadlineAt: at })).toBe("wake");
    expect(mode({ wakeKind: "execution_finished" })).toBe("wake");
  });

  test("rejects invalid authority and incomplete observed deadlines", async () => {
    for (const changes of [
      { deploymentEpoch: 0 }, { generation: 2147483648 }, { wakeKind: "private/unsafe" },
      { deadlineKind: "lease" as const }, { observedDeadlineAt: new Date() },
      { deadlineKind: "lease" as const, observedDeadlineAt: new Date(Number.NaN) },
    ]) {
      await expect(executionDispatchIdentity({ ...registration, ...changes })).rejects.toMatchObject({ code: "invalid_dispatch" });
    }
  });

  test("a dispatch another command is confirming is checked again within seconds, and never after its lease ends", async () => {
    const now = new Date("2026-12-17T12:00:00.000Z"), id = crypto.randomUUID();
    const recheck = async (leaseMs: number) => {
      const answers = [[{ epoch: 1 }], [{ id, deploymentEpoch: 1, deliveryLeaseExpiresAt: new Date(now.getTime() + leaseMs) }], [{ now }]];
      const database = { $transaction: async (work: (tx: unknown) => unknown) => work({ $queryRaw: async () => answers.shift() }) } as unknown as ExecutionDispatchDatabase;
      const result = await createExecutionDispatch({ database, scheduler: { deliver: async () => { throw new Error("scheduler must not be called"); } } }).deliver(id);
      if (result.status !== "pending") throw new Error(result.status);
      return { reason: result.reason, afterMs: result.retryAt.getTime() - now.getTime() };
    };
    expect(await recheck(29_000)).toEqual({ reason: "leased", afterMs: 2_000 });
    expect(await recheck(500)).toEqual({ reason: "leased", afterMs: 500 });
  });

  test("a destination's own error is logged with the dispatch and its secrets removed, while the row keeps a code", async () => {
    const now = new Date("2026-12-23T12:00:00.000Z"), id = crypto.randomUUID();
    const row = {
      id, kind: "import_pipeline", subjectKind: "ingest_job", subjectId: registration.subject.id, generation: 1, deploymentEpoch: 1,
      inputHash: "a".repeat(64), deliveryKey: "key", dueAt: now, nextDeliveryAt: now, deliveryToken: null as string | null, deliveryLeaseExpiresAt: null as Date | null,
      deliveryAttempts: 0, acknowledgedAt: null, destinationId: null, wakeKind: null, deadlineKind: null, observedDeadlineAt: null, deadLetteredAt: null, errorCode: null,
    };
    const deliver = async (failure: Error) => {
      const claimed = { ...row, deliveryToken: crypto.randomUUID(), deliveryAttempts: 2, deliveryLeaseExpiresAt: new Date(now.getTime() + 30_000) };
      const answers: unknown[] = [[{ epoch: 1 }], [row], [{ now }], [claimed], [{ epoch: 1 }], [claimed], [{ now }], [{ ...claimed, nextDeliveryAt: now }]];
      const database = { $transaction: async (work: (tx: unknown) => unknown) => work({ $queryRaw: async () => answers.shift() }) } as unknown as ExecutionDispatchDatabase;
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        await createExecutionDispatch({ database, scheduler: { deliver: async () => { throw failure; } } }).deliver(id);
        return warn.mock.calls.map(([line]) => JSON.parse(String(line))).filter(line => line.message === "dispatch_delivery_failed");
      } finally { warn.mockRestore(); }
    };
    const [line, ...more] = await deliver(new Error("workflows.api.error.internal_server token=PRIVATE_1"));
    expect(more).toEqual([]);
    expect(line).toMatchObject({ level: "warn", dispatchId: id, kind: "import_pipeline", subjectId: registration.subject.id, deliveryAttempts: 2,
      error: { name: "Error", message: "workflows.api.error.internal_server token=[redacted]" } });
    // The row already keeps a typed failure's code.
    expect(await deliver(new ExecutionDispatchError("scheduler_unavailable"))).toEqual([]);
  });

  test("a settle that finds its lease gone logs one line with the dispatch, never the delivery token", async () => {
    const now = new Date("2026-12-20T12:00:00.000Z"), id = crypto.randomUUID();
    const row = {
      id, kind: "import_pipeline", subjectKind: "ingest_job", subjectId: registration.subject.id, generation: 1, deploymentEpoch: 1,
      inputHash: "a".repeat(64), deliveryKey: "key", dueAt: now, nextDeliveryAt: now, deliveryToken: null, deliveryLeaseExpiresAt: null,
      deliveryAttempts: 0, acknowledgedAt: null, destinationId: null, wakeKind: null, deadlineKind: null, observedDeadlineAt: null,
      deadLetteredAt: null, errorCode: null,
    };
    let token = "";
    const claimed = () => { token = crypto.randomUUID(); return [{ ...row, deliveryToken: token, deliveryAttempts: 1, deliveryLeaseExpiresAt: new Date(now.getTime() + 30_000) }]; };
    // Claim: epoch, row, clock, claimed row. Settle: epoch, a row another delivery re-claimed, clock.
    const answers: Array<() => unknown> = [() => [{ epoch: 1 }], () => [row], () => [{ now }], claimed,
      () => [{ epoch: 1 }], () => [{ ...row, deliveryToken: crypto.randomUUID(), deliveryLeaseExpiresAt: new Date(now.getTime() + 30_000) }], () => [{ now }]];
    const database = { $transaction: async (work: (tx: unknown) => unknown) => work({ $queryRaw: async () => answers.shift()!() }) } as unknown as ExecutionDispatchDatabase;
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await createExecutionDispatch({ database, scheduler: { deliver: async (delivery) => ({ status: "confirmed_created", destinationId: delivery.instanceId }) } }).deliver(id);
      expect(result).toMatchObject({ status: "pending", reason: "lease_lost" });
      const lines = warn.mock.calls.map(([line]) => JSON.parse(String(line)));
      expect(lines).toEqual([{ level: "warn", message: "dispatch_lease_lost", dispatchId: id, kind: "import_pipeline", subjectKind: "ingest_job",
        subjectId: registration.subject.id, check: "lease_check", delivered: true, deliveryAttempts: 1 }]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(token);
    } finally { warn.mockRestore(); }
  });

  test("a lost lease on a maintenance continuation logs neither its cursor nor the attempt token in it", async () => {
    const now = new Date("2026-12-20T12:00:00.000Z"), id = crypto.randomUUID();
    const attemptToken = crypto.randomUUID(), compact = attemptToken.replaceAll("-", "");
    const row = {
      id, kind: "maintenance", subjectKind: "maintenance", subjectId: `mt1.h.1766232000000.deadlines.1766231000000.${compact}`, generation: 1, deploymentEpoch: 1,
      inputHash: "b".repeat(64), deliveryKey: "key", dueAt: now, nextDeliveryAt: now, deliveryToken: null, deliveryLeaseExpiresAt: null,
      deliveryAttempts: 0, acknowledgedAt: null, destinationId: null, wakeKind: null, deadlineKind: null, observedDeadlineAt: null,
      deadLetteredAt: null, errorCode: null,
    };
    const claimed = () => [{ ...row, deliveryToken: crypto.randomUUID(), deliveryAttempts: 1, deliveryLeaseExpiresAt: new Date(now.getTime() + 30_000) }];
    const answers: Array<() => unknown> = [() => [{ epoch: 1 }], () => [row], () => [{ now }], claimed,
      () => [{ epoch: 1 }], () => [{ ...row, deliveryToken: crypto.randomUUID(), deliveryLeaseExpiresAt: new Date(now.getTime() + 30_000) }], () => [{ now }]];
    const database = { $transaction: async (work: (tx: unknown) => unknown) => work({ $queryRaw: async () => answers.shift()!() }) } as unknown as ExecutionDispatchDatabase;
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await createExecutionDispatch({ database, scheduler: { deliver: async (delivery) => ({ status: "confirmed_created", destinationId: delivery.instanceId }) } }).deliver(id);
      const text = JSON.stringify(warn.mock.calls);
      expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toMatchObject({ message: "dispatch_lease_lost", dispatchId: id, subjectKind: "maintenance" });
      expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).not.toHaveProperty("subjectId");
      expect(text).not.toContain(attemptToken);
      expect(text).not.toContain(compact);
      expect(text).not.toMatch(/[0-9a-f]{32}/);
    } finally { warn.mockRestore(); }
  });

  test("keeps the exact committed receipt when registration cannot reach the database", async () => {
    const database = { $transaction: async () => { throw new Error("injected database unavailable"); } } as unknown as ExecutionDispatchDatabase;
    const dispatch = createExecutionDispatch({ database, scheduler: { deliver: async () => { throw new Error("scheduler must not be called"); } } });
    const receipt = { id: "existing-operation-receipt", projectId: registration.subject.id };
    const result = await dispatch.confirmAccepted(["d66ad223-9e95-4cbe-8838-43ec01aa6df0"], receipt);
    expect(result).toEqual({ accepted: false, receipt, retryable: true, code: "scheduler_registration_pending", retryAfterSeconds: 1 });
    expect(result.receipt).toBe(receipt);
  });
});

describe("Restore pages", () => {
  test("no recovery read selects or counts them: they belong to their operator", async () => {
    const statements: string[] = [];
    const database = { $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const { sql } = Prisma.sql(strings, ...values);
      if (sql.includes('"acknowledgedAt" IS NULL')) { statements.push(sql.replace(/\s+/g, " ")); return []; }
      return [{ epoch: 4, now: new Date() }];
    } };
    const dispatch = createExecutionDispatch({ database: database as unknown as ExecutionDispatchDatabase, scheduler: { deliver: async () => { throw new Error("scheduler must not be called"); } } });
    await dispatch.reconcile();
    await dispatch.owesDelivery();
    await recoverPendingDispatchPage(database as unknown as Prisma.TransactionClient, { deploymentEpoch: 4, cutoff: new Date(), after: null, limit: 32 });
    expect(statements).toHaveLength(3);
    for (const sql of statements) expect(sql).toContain(`AND NOT ("kind" = 'maintenance' AND "subjectId" LIKE 'rs2.%')`);
  });
});

describe("Raw SQL timestamps", () => {
  // The Prisma pg adapter binds a Date as UTC wall-clock text without an offset,
  // and `::timestamptz` would read that text in the session time zone.
  test("bind timestamp columns with ::timestamp, never ::timestamptz", () => {
    const offenders = readdirSync(import.meta.dir).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .filter((file) => readFileSync(`${import.meta.dir}/${file}`, "utf8").includes("::timestamptz"));
    expect(offenders).toEqual([]);
  });
});
