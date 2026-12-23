import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { sha256Hex } from "./execution-hash";
import { type ProgressDeliveryPort, withProgressDelivery } from "./progress-delivery";
import { appendProgressRevocation, deliverProgressDispatch, flushProjectProgressDrains, queueProjectProgressCatchup } from "./progress-outbox";

const WORKSPACE = "10000000-0000-4000-8000-000000000001";
const PROJECT = "20000000-0000-4000-8000-000000000001";
const OTHER = "20000000-0000-4000-8000-000000000002";
const EVENT = "30000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-12-22T12:00:00.000Z");
const WORKSPACE_COMPACT = Buffer.from(WORKSPACE.replaceAll("-", ""), "hex").toString("base64url");

/** Just enough Prisma for one delivery: the event read and checkpoint, the Project page, and dispatch appends through raw SQL. */
function fakeDatabase(options: { accessible?: boolean; failAppend?: boolean } = {}) {
  const calls: string[] = [];
  const dispatches: Array<{ subjectId: string; id: string }> = [];
  const rows = new Map<string, Record<string, unknown>>();
  const queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join("?").replace(/\s+/g, " ").trim();
    if (/FROM "ExecutionEpoch"/.test(sql)) return [{ epoch: 1 }];
    if (/^SELECT clock_timestamp\(\)/.test(sql)) return [{ now: NOW }];
    if (/^INSERT INTO "ExecutionDispatch"/.test(sql)) {
      const [id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt] = values;
      calls.push(`append:${String(subjectId).split(".")[0]}`);
      if (options.failAppend) throw new Error("database unavailable");
      // ON CONFLICT ("deliveryKey") DO NOTHING
      if (rows.has(String(deliveryKey))) return [];
      const row: Record<string, unknown> = { id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt, deliveryAttempts: 0, acknowledgedAt: null, deadLetteredAt: null };
      rows.set(String(deliveryKey), row);
      dispatches.push({ subjectId: String(subjectId), id: String(id) });
      return [row];
    }
    if (/^SELECT \* FROM "ExecutionDispatch" WHERE "deliveryKey"/.test(sql)) return [rows.get(String(values[0]))].filter(Boolean);
    throw new Error(`unexpected SQL: ${sql}`);
  };
  const tx = { $queryRaw: queryRaw };
  const row = { id: EVENT, projectId: PROJECT, workflowRunId: "40000000-0000-4000-8000-000000000001", ingestJobId: null, seq: 7, stage: "clip_rendering", status: "completed",
    progress: 100, errorCode: null, emittedAt: NOW, payload: null, progressPublishedAt: null, project: { workspaceId: WORKSPACE } };
  const database = {
    $transaction: async (operation: (client: unknown) => Promise<unknown>) => operation(tx),
    workflowEvent: {
      findFirst: async (query: { where: { project?: unknown } }) => {
        calls.push("read");
        // The read must carry the Project access predicate; an inaccessible Project matches nothing.
        // A Project being purged (deleted or expired) publishes nothing. Expiry alone is enforced at ticket and replay.
        expect(query.where.project).toEqual({ purgeStartedAt: null });
        return options.accessible === false ? null : row;
      },
      updateMany: async () => { calls.push("checkpoint"); return { count: 1 }; },
    },
    executionDispatch: { findFirst: async (query: { where: { subjectId: { startsWith: string }; acknowledgedAt: null; deadLetteredAt: null } }) => {
      expect(query.where).toMatchObject({ acknowledgedAt: null, deadLetteredAt: null });
      return [...rows.values()].find((row) => String(row.subjectId).startsWith(query.where.subjectId.startsWith) && row.acknowledgedAt === null && !row.deadLetteredAt) ?? null;
    } },
    project: { findMany: async () => [{ id: PROJECT }, { id: OTHER }] },
  } as unknown as PrismaClient;
  return { database, tx, calls, dispatches, rows };
}

async function reference(kind: ExecutionDispatchReference["subject"]["kind"], id: string): Promise<ExecutionDispatchReference> {
  return { dispatchId: "50000000-0000-4000-8000-000000000001", deploymentEpoch: 1, kind: "project_progress", subject: { kind, id }, generation: 1, inputHash: await sha256Hex(JSON.stringify(["project_progress", kind, id])) } as ExecutionDispatchReference;
}

function port(over: Partial<ProgressDeliveryPort> = {}, calls: string[] = []) {
  const value: ProgressDeliveryPort = {
    publish: async (scope) => { calls.push(scope.projectId ? "publish:project" : "publish:workspace"); },
    revoke: async (input) => { calls.push(`revoke:${input.projectId ?? "workspace"}`); },
    resync: async (workspaceId) => { calls.push(`resync:${workspaceId}`); },
    notify: async (workspaceId, notices) => { calls.push(`notify:${workspaceId}:${notices.map((notice) => `${notice.kind}:${notice.id}`).join(",")}`); },
    registerContinuations: async (ids) => { calls.push(`continue:${ids.length}`); },
    ...over,
  };
  return value;
}

const warn = spyOn(console, "warn").mockImplementation(() => {});
afterEach(() => { warn.mockClear(); setSystemTime(); });

describe("one drain per Project and transaction", () => {
  /** The unpublished events' bounds as PostgreSQL returns them; every other statement is a dispatch append. */
  function owing(range: { first: number | null; last: number | null }) {
    const db = fakeDatabase(), reads: string[] = [];
    const tx = { $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const { sql } = Prisma.sql(strings, ...values);
      if (!sql.includes('"WorkflowEvent"')) return db.tx.$queryRaw(strings, ...values);
      reads.push(sql.replace(/\s+/g, " "));
      return [range];
    } } as unknown as Prisma.TransactionClient;
    queueProjectProgressCatchup(tx, PROJECT);
    return { db, tx, reads };
  }

  test("covers the first to the last unpublished event, both read by one statement", async () => {
    const { db, tx, reads } = owing({ first: 4, last: 9 });
    expect(await flushProjectProgressDrains(tx)).toEqual([db.dispatches[0]!.id]);
    expect(db.dispatches.map((dispatch) => dispatch.subjectId)).toEqual([expect.stringMatching(/^pe1\.[\w-]{22}\.3\.9$/)]);
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatch(/ORDER BY event\.seq ASC LIMIT 1\) AS "first".*ORDER BY event\.seq DESC LIMIT 1\) AS "last"$/);
    // The queue belongs to one flush.
    expect(await flushProjectProgressDrains(tx)).toEqual([]);
  });

  test("appends nothing when every event is published", async () => {
    const { db, tx } = owing({ first: null, last: null });
    expect(await flushProjectProgressDrains(tx)).toEqual([]);
    expect(db.dispatches).toEqual([]);
  });
});

describe("progress delivery to both channels", () => {
  test("publishes to the Project, then patches the Workspace, then checkpoints", async () => {
    const db = fakeDatabase();
    const ref = await reference("workflow_event", EVENT);
    await withProgressDelivery(port({}, db.calls), () => deliverProgressDispatch(db.database, ref));
    expect(db.calls).toEqual(["read", "publish:project", "publish:workspace", "checkpoint"]);
  });

  test("a failed Workspace publish never fails the Project's: it logs no payload, checkpoints and appends one resync", async () => {
    const db = fakeDatabase();
    const ref = await reference("workflow_event", EVENT);
    const outcome = await withProgressDelivery(port({ publish: async (scope) => { db.calls.push(scope.projectId ? "publish:project" : "publish:workspace"); if (!scope.projectId) throw new Error("throttled"); } }, db.calls),
      () => deliverProgressDispatch(db.database, ref));
    expect(db.calls).toEqual(["read", "publish:project", "publish:workspace", "append:ws1", "continue:1", "checkpoint"]);
    // The resync registers itself; it is never a continuation the Project's delivery waits on.
    expect(outcome.continuationDispatchIds).toEqual([]);
    expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([{ level: "warn", message: "workspace_progress_publish_failed", workspaceId: WORKSPACE }]);
    // The resync dispatch tells every open Workspace socket to re-read.
    const resync = await reference("maintenance", db.dispatches[0]!.subjectId);
    const calls: string[] = [];
    await withProgressDelivery(port({}, calls), () => deliverProgressDispatch(db.database, resync));
    expect(calls).toEqual([`resync:${WORKSPACE}`]);
  });

  test("failed Workspace patches append one resync while it is pending; once it is settled, the next failure appends another", async () => {
    const db = fakeDatabase();
    const ref = await reference("workflow_event", EVENT);
    const failing = port({ publish: async (scope) => { if (!scope.projectId) throw new Error("throttled"); } }, db.calls);
    // Long past any time window: pending, not time, decides.
    for (let index = 0; index < 6; index += 1) {
      setSystemTime(new Date(NOW.getTime() + index * 60_000));
      await withProgressDelivery(failing, () => deliverProgressDispatch(db.database, ref));
    }
    expect(db.dispatches.map((dispatch) => dispatch.subjectId)).toEqual([`ws1.${WORKSPACE_COMPACT}.${NOW.getTime()}`]);
    expect(db.calls.filter((call) => call.startsWith("continue"))).toEqual(["continue:1"]);
    for (const settle of [{ acknowledgedAt: new Date() }, { deadLetteredAt: new Date() }]) {
      Object.assign([...db.rows.values()].at(-1)!, settle);
      setSystemTime(new Date(NOW.getTime() + 600_000 + db.dispatches.length));
      await withProgressDelivery(failing, () => deliverProgressDispatch(db.database, ref));
    }
    expect(db.dispatches).toHaveLength(3);
    expect(db.calls.filter((call) => call.startsWith("continue"))).toEqual(["continue:1", "continue:1", "continue:1"]);
    const resync = await reference("maintenance", db.dispatches[1]!.subjectId);
    const calls: string[] = [];
    await withProgressDelivery(port({}, calls), () => deliverProgressDispatch(db.database, resync));
    expect(calls).toEqual([`resync:${WORKSPACE}`]);
  });

  test("a resync that cannot be appended or registered still checkpoints and acknowledges the Project's delivery", async () => {
    for (const failure of ["append", "register"] as const) {
      const db = fakeDatabase({ failAppend: failure === "append" });
      const ref = await reference("workflow_event", EVENT);
      const outcome = await withProgressDelivery(port({
        publish: async (scope) => { if (!scope.projectId) throw new Error("throttled"); },
        registerContinuations: async () => { db.calls.push("continue"); throw new Error("workflows unavailable"); },
      }, db.calls), () => deliverProgressDispatch(db.database, ref));
      expect(outcome).toMatchObject({ status: "confirmed_notified", continuationDispatchIds: [] });
      expect(db.calls.at(-1)).toBe("checkpoint");
      expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)).message)).toContain("workspace_progress_resync_pending");
      warn.mockClear();
    }
  });

  test("a failed Project publish throws before any checkpoint or Workspace patch", async () => {
    const db = fakeDatabase();
    const ref = await reference("workflow_event", EVENT);
    await expect(withProgressDelivery(port({ publish: async (scope) => { db.calls.push(scope.projectId ? "publish:project" : "publish:workspace"); if (scope.projectId) throw new Error("down"); } }, db.calls),
      () => deliverProgressDispatch(db.database, ref))).rejects.toThrow("down");
    expect(db.calls).toEqual(["read", "publish:project"]);
  });

  test("an event whose Project is no longer accessible settles without reaching either channel", async () => {
    const db = fakeDatabase({ accessible: false });
    const ref = await reference("workflow_event", EVENT);
    await withProgressDelivery(port({}, db.calls), () => deliverProgressDispatch(db.database, ref));
    expect(db.calls).toEqual(["read", "checkpoint"]);
  });

  test("a failed Workspace revocation still revokes every Project, then fails the delivery for a retry", async () => {
    const db = fakeDatabase();
    const record = await appendProgressRevocation(db.tx as never, { workspaceId: WORKSPACE, error: "workspace_restricted" });
    const calls: string[] = [];
    await expect(withProgressDelivery(port({ revoke: async (input) => { calls.push(`revoke:${input.projectId ?? "workspace"}`); if (!input.projectId) throw new Error("throttled"); } }, calls),
      () => deliverProgressDispatch(db.database, record.reference))).rejects.toThrow();
    expect(calls.sort()).toEqual([`revoke:${PROJECT}`, `revoke:${OTHER}`, "revoke:workspace"].sort());
    // And a failed Project revocation does not stop the Workspace's.
    const others: string[] = [];
    await expect(withProgressDelivery(port({ revoke: async (input) => { others.push(`revoke:${input.projectId ?? "workspace"}`); if (input.projectId === PROJECT) throw new Error("down"); } }, others),
      () => deliverProgressDispatch(db.database, record.reference))).rejects.toThrow();
    expect(others.sort()).toEqual([`revoke:${PROJECT}`, `revoke:${OTHER}`, "revoke:workspace"].sort());
  });

  test("a revocation covers tickets authorized before its commit, and a late retry spares access granted since", async () => {
    const db = fakeDatabase();
    // Recorded at NOW, inside the transaction that removes the member.
    const record = await appendProgressRevocation(db.tx as never, { workspaceId: WORKSPACE, actorUserId: OTHER, error: "workspace_membership_required" });
    const cutoffs = async (deliveredAt: number) => {
      setSystemTime(new Date(deliveredAt));
      const seen = new Set<number>();
      await withProgressDelivery(port({ revoke: async (input) => { seen.add(input.authorizedBefore); } }), () => deliverProgressDispatch(db.database, record.reference));
      return [...seen];
    };
    // A ticket authorized 150 ms later still read the membership, because the removal committed at 200 ms.
    const [cutoff] = await cutoffs(NOW.getTime() + 200);
    expect(cutoff).toBeGreaterThanOrEqual(NOW.getTime() + 150);
    // The person was added back; a retry ten minutes on does not close what they opened since.
    expect(await cutoffs(NOW.getTime() + 600_000)).toEqual([NOW.getTime() + 30_000]);
  });

  test("a Workspace revocation that fails before the Project revocations finish is never an unhandled rejection", async () => {
    const db = fakeDatabase();
    const record = await appendProgressRevocation(db.tx as never, { workspaceId: WORKSPACE, error: "workspace_restricted" });
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", listener);
    try {
      await expect(withProgressDelivery(port({ revoke: async (input) => { if (!input.projectId) throw new Error("throttled"); await Bun.sleep(20); } }),
        () => deliverProgressDispatch(db.database, record.reference))).rejects.toThrow("Progress revocation unconfirmed");
      await Bun.sleep(5);
    } finally { process.off("unhandledRejection", listener); }
    expect(unhandled).toEqual([]);
  });

  test("a deleted Project's revocation tells the Workspace channel, so members' open lists drop its card", async () => {
    const db = fakeDatabase();
    const record = await appendProgressRevocation(db.tx as never, { workspaceId: WORKSPACE, projectId: PROJECT, error: "project_inaccessible" });
    const calls: string[] = [];
    await withProgressDelivery(port({}, calls), () => deliverProgressDispatch(db.database, record.reference));
    expect(calls).toEqual([`revoke:${PROJECT}`, `notify:${WORKSPACE}:project:${PROJECT}`]);
  });

  test("a deletion notice that fails becomes one durable Workspace resync and never fails the revocation", async () => {
    const db = fakeDatabase();
    const record = await appendProgressRevocation(db.tx as never, { workspaceId: WORKSPACE, projectId: PROJECT, error: "project_inaccessible" });
    const outcome = await withProgressDelivery(port({ notify: async () => { db.calls.push("notify"); throw new Error("throttled"); } }, db.calls),
      () => deliverProgressDispatch(db.database, record.reference));
    expect(outcome.status).toBe("confirmed_notified");
    expect(db.calls.filter((call) => call !== "append:pr1")).toEqual([`revoke:${PROJECT}`, "notify", "append:ws1", "continue:1"]);
  });
});
