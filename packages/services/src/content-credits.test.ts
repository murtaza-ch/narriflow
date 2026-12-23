import { describe, expect, test } from "bun:test";
import { CONTENT_CREDIT_HOLD_MS, releaseExpiredContentCredits } from "./content-credits";
import { writeOnCredits } from "./content-suite.service";
import { ProcessingUsage } from "./processing-usage";

// Deterministic fakes, no Postgres: an in-memory ContentCreditDebit table that
// interprets the `where` shapes the ledger uses, and the real ProcessingUsage
// over a fake `$queryRaw` that checks the balance SQL and follows what it binds.

const WORKSPACE = "10000000-0000-4000-8000-000000000001";
const PROJECT = "10000000-0000-4000-8000-000000000002";
const OTHER_PROJECT = "10000000-0000-4000-8000-000000000003";
const ACTOR = "10000000-0000-4000-8000-000000000004";

type Row = { id: string; workspaceId: string; projectId: string; debitSeconds: number; periodStart: Date; expiresAt: Date; state: string; reason?: string };

function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, condition]) => {
    const value = row[key as keyof Row] as never;
    if (!condition || typeof condition !== "object") return value === condition;
    const { gt, lt, gte } = condition as { gt?: Date; lt?: Date; gte?: number };
    return (gt === undefined || value > gt) && (lt === undefined || value < lt) && (gte === undefined || value >= gte);
  });
}

function world(importCredits: number) {
  let now = Date.parse("2026-12-24T12:00:00.000Z");
  const rows: Row[] = [];
  const saved: string[] = [];
  const workspace = { pricingTier: "creator", status: "active", limitOverrides: [] };
  /** What each transaction did to the ledger, in order: the lock has to come first. */
  const order: string[] = [];
  let connected = true;
  const clock = () => new Date(now);
  const contentCreditDebit = {
    findFirst: async ({ where }: { where: Record<string, unknown> }) => {
      order.push("read");
      return rows.find((row) => matches(row, where)) ?? null;
    },
    create: async ({ data }: { data: Omit<Row, "id" | "state"> }) => {
      const row = { ...data, id: `debit-${rows.length + 1}`, state: "reserved" };
      rows.push(row);
      return row;
    },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Partial<Row> }) => {
      order.push(`${data.state}`);
      const found = rows.filter((row) => matches(row, where));
      for (const row of found) Object.assign(row, data);
      return { count: found.length };
    },
  };
  const tx = {
    contentCreditDebit,
    workspace: { findUnique: async () => workspace },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes("ExecutionEpoch")) return [{ epoch: 1, admissionOpen: true }];
      if (sql.includes("pg_advisory_xact_lock(") && values[0] === `processing_usage:${WORKSPACE}`) order.push("lock");
      if (!sql.includes("ContentCreditDebit")) return [{ locked: false }];
      // The balance: imports, cleanups, dubs, then this table with the time, Workspace and month bound to its part.
      expect(sql).toContain(`+ content."settled")::int AS "settled"`);
      expect(sql).toContain(`+ content."reserved")::int AS "reserved"`);
      const part = sql.slice(sql.indexOf(") dubs, ("), sql.indexOf(") content, ("));
      expect(part).toContain(`WHERE "workspaceId" = ?::uuid AND "periodStart" = ?`);
      const [now, workspaceId, month] = values.slice(7, 10) as [Date, string, Date];
      const expires = part.includes(`FILTER (WHERE "state" = 'reserved' AND "expiresAt" > (?::timestamp))`);
      const sum = (counts: (row: Row) => boolean) => rows
        .filter((row) => row.workspaceId === workspaceId && row.periodStart.getTime() === month.getTime() && counts(row))
        .reduce((total, row) => total + row.debitSeconds, 0);
      return [{
        settled: importCredits * 60 + sum((row) => row.state === "settled"),
        reserved: sum((row) => row.state === "reserved" && (!expires || row.expiresAt > now)),
        granted: 0,
      }];
    },
  };
  /** A transaction that throws leaves the table as it was. */
  const $transaction = async <T>(run: (client: typeof tx) => Promise<T>): Promise<T> => {
    const before = rows.map((row) => ({ ...row }));
    const kept = saved.length;
    try {
      return await run(tx);
    } catch (error) {
      rows.splice(0, rows.length, ...before);
      saved.length = kept;
      throw error;
    }
  };
  const prisma = { ...tx, $transaction } as never;
  const deps = {
    database: () => { connected = true; return prisma; },
    usage: () => new ProcessingUsage({ prisma, now: clock, log: () => {} }),
    releaseDatabase: async () => { connected = false; },
    now: clock,
  };
  return {
    rows,
    saved,
    order,
    workspace,
    connected: () => connected,
    tx: tx as never,
    clock,
    wait: (ms: number) => { now += ms; },
    /** One request for `asked` formats, of which `failed` fail. `during` runs while the model is writing. */
    write: (asked: number, failed = 0, during: () => unknown = () => {}, { projectId = PROJECT, admit = async () => {}, save = () => {} } = {}) =>
      writeOnCredits(deps, { workspaceId: WORKSPACE, projectId, actorUserId: ACTOR, asked, subject: "Writing all six formats" }, {
        admit,
        write: async () => {
          await during();
          return { failed: Array.from({ length: failed }) };
        },
        save: async () => {
          saved.push(projectId);
          save();
        },
      }),
  };
}

describe("what a Repurpose request costs", () => {
  test("a set costs 5 credits, less one per failed format, and one format costs 1", async () => {
    const ledger = world(0);
    expect((await ledger.write(6)).credits).toBe(5);
    expect((await ledger.write(6, 1)).credits).toBe(4);
    expect((await ledger.write(1)).credits).toBe(1);
    expect((await ledger.write(3, 1)).credits).toBe(2);
    expect((await ledger.write(6, 5)).credits).toBe(0);
    expect(ledger.rows.map((row) => [row.state, row.debitSeconds / 60])).toEqual([["settled", 5], ["settled", 4], ["settled", 1], ["settled", 2], ["settled", 0]]);
    expect(ledger.rows[0]!.periodStart.toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });

  test("a set is refused when the full price is not left, and a rewrite still goes through", async () => {
    const ledger = world(296);
    const refusal = await ledger.write(6).catch((error) => error);
    expect(refusal).toMatchObject({ code: "credits_exhausted", kind: "payment_required", details: { requestedCredits: 5, remainingCredits: 4 } });
    expect(refusal.message).toStartWith("Writing all six formats needs 5 credits");
    expect(ledger.rows).toEqual([]);
    expect((await ledger.write(1)).credits).toBe(1);
  });

  test("nothing is charged when nothing is written, and nothing stays when saving fails halfway", async () => {
    const ledger = world(0);
    await expect(ledger.write(6, 0, () => { throw new Error("model down"); })).rejects.toThrow("model down");
    await expect(ledger.write(6, 0, undefined, { save: () => { throw new Error("connection lost"); } })).rejects.toThrow("connection lost");
    expect(ledger.rows.map((row) => row.state)).toEqual(["released", "released"]);
    expect(ledger.saved).toEqual([]);
  });

  test("a set begun in December and saved in January is December's, and leaves January whole", async () => {
    const ledger = world(295);
    ledger.wait(Date.parse("2026-12-31T23:59:30.000Z") - ledger.clock().getTime());
    await ledger.write(6, 0, () => ledger.wait(60_000));
    expect(ledger.rows[0]).toMatchObject({ state: "settled", periodStart: new Date("2026-12-01T00:00:00.000Z") });
    // The fake's 295 imported credits count in every month, so January has 5 left, and all 5 can be spent.
    expect((await ledger.write(6)).credits).toBe(5);
    expect(ledger.rows[1]).toMatchObject({ periodStart: new Date("2027-01-01T00:00:00.000Z") });
    await expect(ledger.write(1)).rejects.toMatchObject({ code: "credits_exhausted" });
  });
});

describe("one request at a time", () => {
  test("a second request for the same Project is refused while the first writes, and costs nothing", async () => {
    const ledger = world(0);
    let second: unknown;
    await ledger.write(6, 0, async () => { second = await ledger.write(6).catch((error) => error); });
    expect(second).toMatchObject({ code: "content_generation_in_progress", kind: "conflict" });
    expect(ledger.rows).toHaveLength(1);
  });

  test("credits held for one Project can't be spent by another", async () => {
    const ledger = world(293);
    let second: unknown;
    await ledger.write(6, 0, async () => { second = await ledger.write(6, 0, undefined, { projectId: OTHER_PROJECT }).catch((error) => error); });
    expect(second).toMatchObject({ code: "credits_exhausted", details: { remainingCredits: 2 } });
  });
});

describe("what may not be charged", () => {
  test("a Workspace suspended while the models write gets its credits back and no pieces", async () => {
    const ledger = world(0);
    await expect(ledger.write(6, 0, () => { ledger.workspace.status = "suspended"; })).rejects.toMatchObject({ kind: "missing" });
    expect(ledger.rows.map((row) => row.state)).toEqual(["released"]);
    expect(ledger.saved).toEqual([]);
  });

  test("a request refused under the lock holds nothing", async () => {
    const ledger = world(0);
    await expect(ledger.write(6, 0, undefined, { admit: async () => { throw new Error("plan changed"); } })).rejects.toThrow("plan changed");
    expect(ledger.rows).toEqual([]);
  });

  test("both transactions take the Workspace usage lock before they touch the ledger, and no connection is held between them", async () => {
    const ledger = world(0);
    let connectedWhileWriting = true;
    await ledger.write(6, 0, () => { connectedWhileWriting = ledger.connected(); });
    expect(ledger.order).toEqual(["lock", "read", "lock", "settled"]);
    expect(connectedWhileWriting).toBe(false);
  });
});

describe("a request that dies or runs late", () => {
  test("its hold stops counting and stops blocking when it expires, and the sweep releases it", async () => {
    const ledger = world(295);
    void ledger.write(6, 0, () => new Promise(() => {}));
    await Bun.sleep(1);
    await expect(ledger.write(6)).rejects.toMatchObject({ code: "content_generation_in_progress" });
    ledger.wait(CONTENT_CREDIT_HOLD_MS + 1);
    expect((await ledger.write(6)).credits).toBe(5);
    expect(await releaseExpiredContentCredits(ledger.tx, { before: ledger.clock(), now: ledger.clock() })).toBe(1);
    expect(ledger.rows.map((row) => row.state)).toEqual(["released", "settled"]);
  });

  test("a late answer is neither saved nor charged", async () => {
    const ledger = world(0);
    await expect(ledger.write(6, 0, () => ledger.wait(CONTENT_CREDIT_HOLD_MS + 1))).rejects.toMatchObject({ code: "content_generation_expired" });
    expect(ledger.saved).toEqual([]);
    expect(ledger.rows.map((row) => row.state)).toEqual(["released"]);
  });
});
