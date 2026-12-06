import { describe, expect, test } from "bun:test";
import { admitMediaCleanupObligations, wakeParkedMediaCleanup } from "./media-cleanup-admission";

const ID_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ID_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const sqlText = (query: unknown, strings?: unknown) =>
  Array.isArray(strings) ? (strings as string[]).join("?") : ((query as { strings?: string[] }).strings ?? [String(query)]).join("?");
const sqlValues = (query: unknown, values: unknown[]) => Array.isArray(query) ? values : ((query as { values?: unknown[] }).values ?? []);

/** A fake transaction that runs the real batch queue. Row A is parked; the
 * range queue's own read finds nothing, as when a completed range receipt
 * replays and queues nothing. */
function recorded(options: { woken?: string[] } = {}) {
  const log: string[] = [];
  const raw: Array<{ sql: string; values: unknown[] }> = [];
  const inserted: Array<Record<string, unknown>> = [];
  const moved = new Date("2026-12-06T10:00:00.000Z");
  const woken = options.woken ?? [ID_A];
  let reads = 0;
  const rowA = { id: ID_A, origin: "assigned_execution_artifact", cleanupClass: "assigned_artifact", objectKey: "a", projectId: null, clipId: null,
    createdAt: new Date("2026-11-01T00:00:00.000Z"), nextAttemptAt: moved, completedAt: null, claimId: null, claimExpiresAt: null, failureCode: "object_retained", attemptCount: 3 };
  const tx = {
    executionEpoch: { findUniqueOrThrow: async () => ({ epoch: 1 }) },
    mediaCleanupObligation: {
      createMany: async () => { log.push("create"); return { count: 0 }; },
      findMany: async () => {
        log.push(reads++ === 0 ? "read ids" : "range");
        return reads === 1 ? [
          { id: ID_A, origin: "assigned_execution_artifact", cleanupClass: "assigned_artifact", objectKey: "a" },
          { id: ID_B, origin: "assigned_execution_artifact", cleanupClass: "assigned_artifact", objectKey: "b" },
        ] : [];
      },
    },
    $queryRaw: async (query: unknown, ...values: unknown[]) => {
      const sql = sqlText(query, query), all = sqlValues(query, values);
      if (sql.startsWith('SELECT id FROM "MediaCleanupObligation"')) { log.push("lock"); raw.push({ sql, values: all }); return []; }
      if (sql.includes('UPDATE "MediaCleanupObligation"')) { log.push("wake"); raw.push({ sql, values: all }); return woken.map(id => ({ id })); }
      if (sql.includes('FROM "MediaCleanupObligation" WHERE id = ANY')) { log.push("batch"); return (all[0] as string[]).includes(ID_A) ? [rowA] : []; }
      if (sql.includes("CROSS JOIN LATERAL")) return [];
      if (sql.includes('FROM "ExecutionEpoch"')) return [{ epoch: 1 }];
      if (sql.includes('FROM "ExecutionDispatch" WHERE "deliveryKey"')) return inserted;
      throw new Error(`unexpected query: ${sql}`);
    },
    $executeRaw: async (query: unknown) => {
      const sql = sqlText(query), all = sqlValues(query, []);
      if (!sql.includes('INSERT INTO "ExecutionDispatch"')) throw new Error(`unexpected statement: ${sql}`);
      for (let at = 0; at < all.length; at += 12) {
        const [id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt] = all.slice(at, at + 12);
        inserted.push({ id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt });
      }
      return all.length / 12;
    },
  };
  return { tx: tx as never, log, raw, inserted, moved };
}

const update = (raw: Array<{ sql: string; values: unknown[] }>) => raw.find(entry => entry.sql.includes('UPDATE "MediaCleanupObligation"'))!;

const rows = (notBefore?: Date) => [
  { origin: "assigned_execution_artifact" as const, cleanupClass: "assigned_artifact" as const, objectKey: "a", ...(notBefore ? { notBefore } : {}) },
  { origin: "assigned_execution_artifact" as const, cleanupClass: "assigned_artifact" as const, objectKey: "b" },
];

describe("admission wakes a parked row", () => {
  test("wakes each row to its own notBefore (or now) before the queue appends dispatches", async () => {
    const { tx, log, raw } = recorded();
    const notBefore = new Date("2026-12-06T10:00:00.000Z");
    await admitMediaCleanupObligations(tx, rows(notBefore));
    expect(log).toEqual(["create", "read ids", "lock", "wake", "batch", "range"]);
    expect(update(raw).values).toEqual([[ID_A, ID_B], ["2026-12-06T10:00:00.000Z", ""]]);
  });

  test("a woken row gets its own dispatch at the moved due time even when the range queues nothing", async () => {
    const { tx, inserted, moved } = recorded();
    await admitMediaCleanupObligations(tx, rows());
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ kind: "operation_driver", subjectKind: "media_cleanup", subjectId: ID_A, generation: 1, deploymentEpoch: 1, wakeKind: null, deadlineKind: null });
    expect((inserted[0]!.dueAt as Date).getTime()).toBe(moved.getTime());
  });

  test("nothing woken means no extra dispatch", async () => {
    const { tx, log, inserted } = recorded({ woken: [] });
    await admitMediaCleanupObligations(tx, rows());
    expect(log).toEqual(["create", "read ids", "lock", "wake", "range"]);
    expect(inserted).toHaveLength(0);
  });

  test("only an open, unclaimed, parked row moves, and never later", async () => {
    const { tx, raw } = recorded();
    await admitMediaCleanupObligations(tx, rows());
    const sql = update(raw).sql;
    expect(sql).toContain('m."completedAt" IS NULL');
    expect(sql).toContain('m."claimId" IS NULL');
    expect(sql).toContain(`m."failureCode" = 'object_retained'`);
    expect(sql).toContain('LEAST(m."nextAttemptAt", wake.due)');
    expect(sql).toContain('m."nextAttemptAt" > wake.due');
    expect(sql).toContain("clock_timestamp() AT TIME ZONE 'UTC'");
    expect(sql).toContain("RETURNING m.id");
  });

  test("a held-claim admission (clip duplication) does not wake anything", async () => {
    const { tx, log } = recorded();
    await admitMediaCleanupObligations(tx, rows(), { heldClaim: { claimId: ID_A, claimExpiresAt: new Date() } });
    expect(log).toEqual(["create", "read ids", "range"]);
  });

  test("every named row is locked in the batch's key order before any row is updated", async () => {
    const { tx, log, raw } = recorded();
    await wakeParkedMediaCleanup(tx, [{ id: ID_A }, { id: ID_B }]);
    expect(log).toEqual(["lock", "wake"]);
    expect(raw[0]!.sql).toContain('ORDER BY "objectKey" COLLATE "C", origin COLLATE "C", "cleanupClass" COLLATE "C", id FOR UPDATE');
    expect(raw[0]!.values).toEqual([[ID_A, ID_B]]);
  });

  test("the helper sends nothing for an empty list", async () => {
    const { tx, raw } = recorded();
    expect(await wakeParkedMediaCleanup(tx, [])).toEqual([]);
    expect(raw).toHaveLength(0);
  });

  test("the purge's wake has no notBefore, so its due time is database now", async () => {
    const { tx, raw } = recorded();
    await wakeParkedMediaCleanup(tx, [{ id: ID_A }, { id: ID_B, notBefore: null }]);
    expect(update(raw).values).toEqual([[ID_A, ID_B], ["", ""]]);
  });
});
