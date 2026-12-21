import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { PrismaClient } from "@prisma/client";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { sha256Hex } from "./execution-hash";
import { type ProgressDeliveryPort, withProgressDelivery } from "./progress-delivery";
import { appendProgressRevocation, deliverProgressDispatch } from "./progress-outbox";

const WORKSPACE = "10000000-0000-4000-8000-000000000001";
const PROJECT = "20000000-0000-4000-8000-000000000001";
const OTHER = "20000000-0000-4000-8000-000000000002";
const EVENT = "30000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-12-22T12:00:00.000Z");

/** Just enough Prisma for one delivery: the event read and checkpoint, the Project page, and dispatch appends through raw SQL. */
function fakeDatabase(options: { accessible?: boolean } = {}) {
  const calls: string[] = [];
  const dispatches: Array<{ subjectId: string; id: string }> = [];
  const queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join("?").replace(/\s+/g, " ").trim();
    if (/FROM "ExecutionEpoch"/.test(sql)) return [{ epoch: 1 }];
    if (/^SELECT clock_timestamp\(\)/.test(sql)) return [{ now: NOW }];
    if (/^INSERT INTO "ExecutionDispatch"/.test(sql)) {
      const [id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt] = values;
      calls.push(`append:${String(subjectId).split(".")[0]}`);
      dispatches.push({ subjectId: String(subjectId), id: String(id) });
      return [{ id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt }];
    }
    throw new Error(`unexpected SQL: ${sql}`);
  };
  const tx = { $queryRaw: queryRaw, executionEpoch: { findUniqueOrThrow: async () => ({ epoch: 1 }) } };
  const row = { id: EVENT, projectId: PROJECT, workflowRunId: "40000000-0000-4000-8000-000000000001", ingestJobId: null, seq: 7, stage: "clip_rendering", status: "completed",
    progress: 100, errorCode: null, emittedAt: NOW, payload: null, progressPublishedAt: null, project: { workspaceId: WORKSPACE } };
  const database = {
    $transaction: async (operation: (client: unknown) => Promise<unknown>) => operation(tx),
    workflowEvent: {
      findFirst: async (query: { where: { project?: unknown } }) => {
        calls.push("read");
        // The read must carry the Project access predicate; an inaccessible Project matches nothing.
        expect(query.where.project).toMatchObject({ purgeStartedAt: null });
        return options.accessible === false ? null : row;
      },
      updateMany: async () => { calls.push("checkpoint"); return { count: 1 }; },
    },
    project: { findMany: async () => [{ id: PROJECT }, { id: OTHER }] },
  } as unknown as PrismaClient;
  return { database, tx, calls, dispatches };
}

async function reference(kind: ExecutionDispatchReference["subject"]["kind"], id: string): Promise<ExecutionDispatchReference> {
  return { dispatchId: "50000000-0000-4000-8000-000000000001", deploymentEpoch: 1, kind: "project_progress", subject: { kind, id }, generation: 1, inputHash: await sha256Hex(JSON.stringify(["project_progress", kind, id])) } as ExecutionDispatchReference;
}

function port(over: Partial<ProgressDeliveryPort> = {}, calls: string[] = []) {
  const value: ProgressDeliveryPort = {
    publish: async (scope) => { calls.push(scope.projectId ? "publish:project" : "publish:workspace"); },
    revoke: async (input) => { calls.push(`revoke:${input.projectId ?? "workspace"}`); },
    resync: async (workspaceId) => { calls.push(`resync:${workspaceId}`); },
    registerContinuations: async (ids) => { calls.push(`continue:${ids.length}`); },
    ...over,
  };
  return value;
}

const warn = spyOn(console, "warn").mockImplementation(() => {});
afterEach(() => warn.mockClear());

describe("progress delivery to both channels", () => {
  test("publishes to the Project, checkpoints, then patches the Workspace", async () => {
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
    expect(db.calls).toEqual(["read", "publish:project", "publish:workspace", "append:ws1", "checkpoint", "continue:1"]);
    expect(outcome.continuationDispatchIds).toEqual([db.dispatches[0]!.id]);
    expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([{ level: "warn", message: "workspace_progress_publish_failed", workspaceId: WORKSPACE }]);
    // The resync dispatch tells every open Workspace socket to re-read.
    const resync = await reference("maintenance", db.dispatches[0]!.subjectId);
    const calls: string[] = [];
    await withProgressDelivery(port({}, calls), () => deliverProgressDispatch(db.database, resync));
    expect(calls).toEqual([`resync:${WORKSPACE}`]);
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
});
