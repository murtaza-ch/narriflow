import { describe, expect, test } from "bun:test";
import type { Prisma } from "@prisma/client";
import { dubCreditsReserved, endDubsOfDeletedClips, releaseDubCredits, reserveDubCredits, settleDubCredits } from "./dub-credits";
import { ProcessingUsage, ProcessingUsageError } from "./processing-usage";

// An in-memory "DubCreditDebit" table under the real ProcessingUsage, whose period sum follows the SQL.
type Row = { dubId: string; workspaceId: string; periodStart: Date; debitSeconds: number; state: string; reason?: string };
const WORKSPACE = "10000000-0000-4000-8000-000000000001";
const admission = { epoch: 1, admissionOpen: true };

function world(options: { importSeconds?: number; start?: string } = {}) {
  let clock = new Date(options.start ?? "2026-12-24T12:00:00.000Z");
  const rows: Row[] = [];
  const own = (where: { dubId: string; state?: string }) => rows.filter((row) => row.dubId === where.dubId && (!where.state || row.state === where.state));
  const tx = {
    workspace: { findUnique: async () => ({ pricingTier: "pro", status: "active" }) },
    dubCreditDebit: {
      create: async ({ data }: { data: Omit<Row, "state"> }) => void rows.push({ ...data, state: "reserved" }),
      findUnique: async ({ where }: { where: { dubId: string } }) => own(where)[0] ?? null,
      updateMany: async ({ where, data }: { where: { dubId: string; state: string }; data: Partial<Row> }) => {
        const found = own(where);
        for (const row of found) Object.assign(row, data);
        return { count: found.length };
      },
    },
    $queryRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const sql = parts.join("?");
      if (sql.includes('"inFlight"')) return [{ inFlight: 0 }];
      if (!sql.includes('"DubCreditDebit"')) throw new Error(`unexpected query: ${sql}`);
      // Values: intake (workspace, period), cleanup (now, workspace, period), dubs (workspace, period), grants.
      const [workspaceId, period] = [values[5] as string, values[6] as Date];
      const sum = (state: string) => rows.filter((row) => row.state === state && row.workspaceId === workspaceId && row.periodStart.getTime() === period.getTime())
        .reduce((total, row) => total + row.debitSeconds, 0);
      return [{ settled: sum("settled") + (options.importSeconds ?? 0), reserved: sum("reserved"), granted: 0 }];
    },
  } as unknown as Prisma.TransactionClient;
  const usage = new ProcessingUsage({ prisma: tx as never, now: () => clock, log: () => {} });
  return {
    tx, rows, setNow: (value: string) => { clock = new Date(value); },
    reserve: (dubId: string, credits: number) => reserveDubCredits(tx, usage, { admission, workspaceId: WORKSPACE, actorUserId: "u", projectId: "p", clipId: "c", dubId, credits }),
    remaining: async () => (await usage.summarize(WORKSPACE)).remainingCredits,
  };
}

describe("dub credits", () => {
  test("a dub holds its credits when it is accepted and is charged when it completes", async () => {
    const w = world(), start = await w.remaining();
    await w.reserve("dub-1", 5);
    expect(await w.remaining()).toBe(start - 5);
    expect(await dubCreditsReserved(w.tx, "dub-1")).toBe(true);
    await settleDubCredits(w.tx, "dub-1");
    expect(await w.remaining()).toBe(start - 5);
    expect(await dubCreditsReserved(w.tx, "dub-1")).toBe(false);
  });

  test("a failed dub gives its credits back, once, and a charged one never does", async () => {
    const w = world(), start = await w.remaining();
    await w.reserve("dub-1", 10);
    await releaseDubCredits(w.tx, "dub-1", "dub_provider_outcome_unknown");
    expect(await w.remaining()).toBe(start);
    expect(w.rows[0]).toMatchObject({ state: "released", reason: "dub_provider_outcome_unknown" });
    await expect(settleDubCredits(w.tx, "dub-1")).rejects.toThrow("dub_credits_not_reserved");

    await w.reserve("dub-2", 5);
    await settleDubCredits(w.tx, "dub-2");
    await releaseDubCredits(w.tx, "dub-2", "late");
    expect(w.rows[1]!.state).toBe("settled");
    expect(await w.remaining()).toBe(start - 5);
  });

  test("deleting a clip ends the dub being made for it, so the Project can dub again, and gives its credits back", async () => {
    const w = world(), start = await w.remaining();
    await w.reserve("dub-1", 5);
    const ended: unknown[] = [], looked: unknown[] = [];
    const dubs = [{ id: "dub-1", workflowRunId: "run-1" }];
    const tx = Object.assign(w.tx, {
      clipDub: { findMany: async ({ where }: { where: unknown }) => { looked.push(where); return dubs.splice(0); } },
      workflowRun: { updateMany: async (args: unknown) => { ended.push(args); return { count: 1 }; } },
    });
    await endDubsOfDeletedClips(tx, { projectId: "p", clipId: "c" });
    expect(looked).toEqual([{ projectId: "p", clipId: "c", status: { in: ["queued", "processing"] } }]);
    expect(ended).toEqual([expect.objectContaining({ where: expect.objectContaining({ id: { in: ["run-1"] }, stage: "dubbing" }), data: expect.objectContaining({ status: "cancelled", leaseOwner: null }) })]);
    expect(w.rows[0]).toMatchObject({ state: "released", reason: "clip_deleted" });
    expect(await w.remaining()).toBe(start);
    // A finished dub is not touched: its clip had none being made.
    await endDubsOfDeletedClips(tx, { projectId: "p" });
    expect(ended).toHaveLength(1);
  });

  test("a dub that costs more than what is left is refused and holds nothing", async () => {
    const w = world();
    const left = await w.remaining();
    const short = world({ importSeconds: (left - 4) * 60 });
    expect(await short.remaining()).toBe(4);
    const error = await short.reserve("dub-1", 5).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ProcessingUsageError);
    expect(error).toMatchObject({ code: "credits_exhausted" });
    expect(short.rows).toEqual([]);
  });

  test("a dub accepted before midnight on the first is charged to its own month", async () => {
    const w = world({ start: "2026-12-31T23:59:30.000Z" }), full = await w.remaining();
    await w.reserve("dub-1", 5);
    w.setNow("2027-01-01T00:01:00.000Z");
    await settleDubCredits(w.tx, "dub-1");
    expect(w.rows[0]!.periodStart.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(await w.remaining()).toBe(full);
  });
});
