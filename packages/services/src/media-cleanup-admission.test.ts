import { describe, expect, test } from "bun:test";
import { admitMediaCleanupObligations, wakeParkedMediaCleanup } from "./media-cleanup-admission";

const ID_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ID_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const sqlText = (query: unknown, strings?: unknown) =>
  Array.isArray(strings) ? (strings as string[]).join("?") : ((query as { strings?: string[] }).strings ?? [String(query)]).join("?");
const sqlValues = (query: unknown, values: unknown[]) => Array.isArray(query) ? values : ((query as { values?: unknown[] }).values ?? []);

/** A fake transaction that runs the real queue. Row A is parked; the queue
 * reads the earliest time any admitted row can be claimed (`first`). */
function recorded(options: { woken?: string[]; first?: Date | null } = {}) {
  const log: string[] = [];
  const raw: Array<{ sql: string; values: unknown[] }> = [];
  const inserted: Array<Record<string, unknown>> = [];
  const moved = new Date("2026-12-06T10:00:00.000Z");
  const woken = options.woken ?? [ID_A], first = options.first === undefined ? moved : options.first;
  const tx = {
    executionEpoch: { findUnique: async () => ({ epoch: 1 }) },
    mediaCleanupObligation: {
      createMany: async () => { log.push("create"); return { count: 0 }; },
      findMany: async () => {
        log.push("read ids");
        return [
          { id: ID_A, origin: "assigned_execution_artifact", cleanupClass: "assigned_artifact", objectKey: "a" },
          { id: ID_B, origin: "assigned_execution_artifact", cleanupClass: "assigned_artifact", objectKey: "b" },
        ];
      },
    },
    $queryRaw: async (query: unknown, ...values: unknown[]) => {
      const sql = sqlText(query, query), all = sqlValues(query, values);
      if (sql.startsWith('SELECT id FROM "MediaCleanupObligation"')) { log.push("lock"); raw.push({ sql, values: all }); return []; }
      if (sql.includes('UPDATE "MediaCleanupObligation"')) { log.push("wake"); raw.push({ sql, values: all }); return woken.map(id => ({ id })); }
      if (sql.includes("SELECT MIN(CASE WHEN")) { log.push("queue"); raw.push({ sql, values: all }); return [{ at: first }]; }
      if (sql.includes('SELECT "epoch" FROM "ExecutionEpoch"')) return [{ epoch: 1 }];
      if (sql.includes('INSERT INTO "ExecutionDispatch"')) {
        const [id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt] = all;
        const row = { id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt };
        inserted.push(row);
        return [row];
      }
      throw new Error(`unexpected query: ${sql}`);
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
  test("wakes each row to its own notBefore (or now) before one page is queued", async () => {
    const { tx, log, raw } = recorded();
    const notBefore = new Date("2026-12-06T10:00:00.000Z");
    await admitMediaCleanupObligations(tx, rows(notBefore));
    expect(log).toEqual(["create", "read ids", "lock", "wake", "queue"]);
    expect(update(raw).values).toEqual([[ID_A, ID_B], ["2026-12-06T10:00:00.000Z", ""], ["object_retained"]]);
  });

  test("the page is due when the first admitted row, woken or not, can be claimed", async () => {
    const { tx, inserted, moved, raw } = recorded();
    await admitMediaCleanupObligations(tx, rows());
    expect(raw.find(entry => entry.sql.includes("SELECT MIN(CASE WHEN"))!.values).toEqual([[ID_A, ID_B]]);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ kind: "maintenance", subjectKind: "maintenance", generation: 1, deploymentEpoch: 1, wakeKind: null, deadlineKind: null });
    expect(inserted[0]!.subjectId as string).toMatch(new RegExp(`^mc1\\.${moved.getTime()}\\.[a-f0-9]{32}$`));
    expect((inserted[0]!.dueAt as Date).getTime()).toBe(moved.getTime());
  });

  test("nothing woken still queues one page for the admitted rows", async () => {
    const { tx, log, inserted } = recorded({ woken: [] });
    await admitMediaCleanupObligations(tx, rows());
    expect(log).toEqual(["create", "read ids", "lock", "wake", "queue"]);
    expect(inserted).toHaveLength(1);
  });

  test("admitted rows that are all complete queue nothing", async () => {
    const { tx, inserted } = recorded({ first: null });
    await admitMediaCleanupObligations(tx, rows());
    expect(inserted).toHaveLength(0);
  });

  test("only an open, unclaimed, parked row moves, and never later", async () => {
    const { tx, raw } = recorded();
    await admitMediaCleanupObligations(tx, rows());
    const sql = update(raw).sql;
    expect(sql).toContain('m."completedAt" IS NULL');
    expect(sql).toContain('m."claimId" IS NULL');
    expect(sql).toContain(`m."failureCode" = ANY(?::text[])`);
    expect(update(raw).values[2]).toEqual(["object_retained"]);
    expect(sql).toContain('LEAST(m."nextAttemptAt", wake.due)');
    expect(sql).toContain('m."nextAttemptAt" > wake.due');
    expect(sql).toContain("clock_timestamp() AT TIME ZONE 'UTC'");
    expect(sql).toContain("RETURNING m.id");
  });

  test("a held-claim admission (clip duplication) does not wake anything", async () => {
    const { tx, log } = recorded();
    await admitMediaCleanupObligations(tx, rows(), { heldClaim: { claimId: ID_A, claimExpiresAt: new Date() } });
    expect(log).toEqual(["create", "read ids", "queue"]);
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
    await wakeParkedMediaCleanup(tx, [{ id: ID_A }, { id: ID_B, notBefore: null }], { purge: true });
    expect(update(raw).values).toEqual([[ID_A, ID_B], ["", ""], ["object_retained", "object_superseded"]]);
  });
});

describe("wakes leave a superseded render's grace alone; a purge asks it", () => {
  /** Two parked rows, one in a superseded render's grace and one held. The fake applies the statement's only
   * failure-code predicate, a list of codes passed as a parameter. */
  function parkedPair() {
    const due = new Date("2026-12-07T00:00:00.000Z");
    const parked = [
      { id: ID_A, completedAt: null, claimId: null, failureCode: "object_superseded", nextAttemptAt: due },
      { id: ID_B, completedAt: null, claimId: null, failureCode: "object_retained", nextAttemptAt: due },
    ];
    const tx = {
      $queryRaw: async (query: unknown, ...values: unknown[]) => {
        const sql = sqlText(query, query);
        if (sql.startsWith('SELECT id FROM "MediaCleanupObligation"')) return [];
        if (sql.includes('UPDATE "MediaCleanupObligation"')) {
          const codes = [...sql.matchAll(/"failureCode"\s*(=|IS|IN|<>|!=)\s*('[^']*'|NULL|\([^)]*\)|ANY\(\?::text\[\]\))/gi)];
          expect(codes.map(match => match[0])).toEqual([`"failureCode" = ANY(?::text[])`]);
          const [ids, , moving] = sqlValues(query, values) as [string[], string[], string[]];
          return parked.filter(row => ids.includes(row.id) && row.completedAt === null && row.claimId === null && moving.includes(row.failureCode)).map(row => ({ id: row.id }));
        }
        throw new Error(`unexpected query: ${sql}`);
      },
    };
    return tx as never;
  }

  test("an edit-time or body wake does not move an object_superseded row", async () => {
    expect(await wakeParkedMediaCleanup(parkedPair(), [{ id: ID_A }, { id: ID_B }])).toEqual([ID_B]);
  });

  test("a purge's wake moves an object_superseded row too", async () => {
    expect(await wakeParkedMediaCleanup(parkedPair(), [{ id: ID_A }, { id: ID_B }], { purge: true })).toEqual([ID_A, ID_B]);
  });
});
