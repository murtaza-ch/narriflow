/** Credit grants and limit overrides, against a ledger held in memory. */
import { describe, expect, test } from "bun:test";
import type { PrismaClient } from "@prisma/client";
import { ProcessingUsage } from "./processing-usage";

const OCTOBER = new Date("2026-10-01T00:00:00.000Z");
const NOVEMBER = new Date("2026-11-01T00:00:00.000Z");

interface Reservation {
  projectId: string;
  workspaceId: string;
  intakeKind: string;
  state: string;
  periodStart: Date;
  reservedSeconds: number;
  settledSeconds: number | null;
}

function ledger(input: { tier?: string; now?: string } = {}) {
  const state = {
    tier: input.tier ?? "free",
    now: new Date(input.now ?? "2026-10-15T12:00:00.000Z"),
    overrides: [] as Array<{ limitKey: string; value: bigint; expiresAt: Date | null }>,
    grants: [] as Array<{ periodStart: Date; credits: number; revoked?: boolean }>,
    rows: new Map<string, Reservation>(),
    /** Measured length of each Project's source, in minutes. */
    minutes: new Map<string, number>(),
    /** When each Project was accepted. */
    accepted: new Map<string, Date>(),
  };
  const spend = (periodStart: Date, status: string, field: "reservedSeconds" | "settledSeconds") =>
    [...state.rows.values()]
      .filter((row) => row.state === status && row.periodStart.getTime() === periodStart.getTime())
      .reduce((sum, row) => sum + (row[field] ?? 0), 0);
  const db = {
    $queryRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const sql = parts.join("?");
      if (sql.includes("ExecutionEpoch")) return [{ epoch: 1, admissionOpen: true }];
      if (sql.includes("\"inFlight\"")) {
        // An Editor Package's run takes no capacity.
        expect(sql).toContain('run."idempotencyKey" NOT LIKE ?');
        expect(values).toContain("export-package:%");
        return [{ inFlight: 0 }];
      }
      if (sql.includes("WorkspaceCreditGrant")) {
        const periodStart = values[1] as Date;
        return [{
          settled: spend(periodStart, "settled", "settledSeconds"),
          reserved: spend(periodStart, "reserved", "reservedSeconds"),
          granted: state.grants
            .filter((grant) => !grant.revoked && grant.periodStart.getTime() === periodStart.getTime())
            .reduce((sum, grant) => sum + grant.credits, 0),
        }];
      }
      return [{ locked: true }];
    },
    workspace: { findUnique: async () => ({ pricingTier: state.tier, status: "active", limitOverrides: state.overrides }) },
    workspaceLimitOverride: { findMany: async () => state.overrides },
    project: {
      findUnique: async ({ where }: { where: { id: string } }) => ({ workspaceId: "workspace", createdAt: state.accepted.get(where.id) }),
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => {
        const minutes = state.minutes.get(where.id);
        return {
          ingestStatus: minutes === undefined ? "uploading" : "ready",
          sourceRevision: 1,
          sourceProbe: minutes === undefined ? null : { durationSec: minutes * 60, video: null, audio: null },
        };
      },
    },
    sourceAudio: { findUnique: async () => null },
    processingUsageReservation: {
      findUnique: async ({ where }: { where: { projectId: string } }) => state.rows.get(where.projectId) ?? null,
      findUniqueOrThrow: async ({ where }: { where: { projectId: string } }) => state.rows.get(where.projectId)!,
      create: async ({ data }: { data: Reservation }) => { state.accepted.set(data.projectId, state.now); state.rows.set(data.projectId, { ...data }); return data; },
      update: async ({ where, data }: { where: { projectId: string }; data: object }) => Object.assign(state.rows.get(where.projectId)!, data),
      updateMany: async ({ where, data }: { where: { projectId: string }; data: object }) => {
        Object.assign(state.rows.get(where.projectId)!, data);
        return { count: 1 };
      },
    },
  };
  const usage = new ProcessingUsage({ prisma: db as unknown as PrismaClient, now: () => state.now, log: () => {} });
  const tx = db as unknown as PrismaClient;
  return {
    state,
    usage,
    tx,
    reserve: (projectId: string, minutes?: number) =>
      usage.reserve(tx, { workspaceId: "workspace", projectId, actorUserId: null, intakeKind: "link", declaredSeconds: minutes === undefined ? null : minutes * 60 }),
    /** Admits and settles a source of `minutes`. */
    async spend(projectId: string, minutes: number) {
      state.minutes.set(projectId, minutes);
      await this.reserve(projectId, minutes);
      return usage.settle(tx, projectId);
    },
    summary: () => usage.summarize("workspace"),
  };
}

const override = (limitKey: string, value: number, expiresAt: string | null = null) => ({
  limitKey,
  value: BigInt(value),
  expiresAt: expiresAt ? new Date(expiresAt) : null,
});

describe("grants and overrides", () => {
  test("a month's allowance is the higher of plan and override, plus unrevoked grants", async () => {
    const env = ledger();
    env.state.overrides.push(override("monthlyCredits", 200), override("maxSourceSeconds", 4 * 3600));
    env.state.grants.push({ periodStart: OCTOBER, credits: 50 }, { periodStart: OCTOBER, credits: 30, revoked: true });

    expect(await env.summary()).toMatchObject({ limitCredits: 250, planCredits: 60, grantedCredits: 50, remainingCredits: 250, maxUploadSeconds: 4 * 3600 });
    expect(await env.spend("long", 220)).toMatchObject({ outcome: "settled", settledSeconds: 220 * 60 });
    await expect(env.reserve("next", 31)).rejects.toMatchObject({
      code: "credits_exhausted",
      message: expect.stringContaining("30 of 250 credits left"),
      details: { limitCredits: 250, remainingCredits: 30, spentCredits: 220, grantedCredits: 50 },
    });
    await expect(env.reserve("huge", 241)).rejects.toMatchObject({
      code: "upload_too_long",
      message: expect.stringContaining("240-min per-video limit for this workspace"),
    });
  });

  test("a feature debit spends grants too, and is refused above them", async () => {
    const env = ledger();
    await env.spend("video", 60);
    const debit = (credits: number) =>
      env.usage.admitFeatureDebit(env.tx, {
        workspaceId: "workspace", debitSeconds: credits * 60, subject: "AI cleanup of this clip",
        admission: { epoch: 1, admissionOpen: true },
      });
    await expect(debit(1)).rejects.toMatchObject({ code: "credits_exhausted" });
    env.state.grants.push({ periodStart: OCTOBER, credits: 2 });
    expect(await debit(2)).toEqual({ periodStart: OCTOBER, remainingSeconds: 120 });
    await expect(debit(3)).rejects.toMatchObject({
      message: expect.stringContaining("AI cleanup of this clip needs 3 credits, but the workspace has 2 of 62 credits left"),
      details: { grantedCredits: 2 },
    });
  });

  test("an override below the plan changes nothing", async () => {
    const env = ledger({ tier: "pro" });
    env.state.overrides.push(override("monthlyCredits", 100), override("processingCapacity", 1));
    expect(await env.summary()).toMatchObject({ limitCredits: 900, inFlightLimit: 10 });
  });

  test("revoking a grant below current spending leaves nothing, and keeps what was spent", async () => {
    const env = ledger();
    const grant = { periodStart: OCTOBER, credits: 100, revoked: false };
    env.state.grants.push(grant);
    env.state.overrides.push(override("maxSourceSeconds", 4 * 3600));
    await env.spend("first", 100);
    env.state.minutes.set("waiting", 40);
    await env.reserve("waiting", 40);

    grant.revoked = true;
    expect(await env.summary()).toMatchObject({ limitCredits: 60, usedCredits: 100, reservedCredits: 40, remainingCredits: 0 });
    // The work already admitted no longer fits the month.
    expect(await env.usage.settle(env.tx, "waiting")).toMatchObject({
      outcome: "refused",
      failure: { code: "credits_exhausted" },
    });
    await expect(env.reserve("more")).rejects.toMatchObject({ code: "credits_exhausted", details: { spentCredits: 100 } });
  });

  test("a grant belongs to one month", async () => {
    const env = ledger();
    env.state.grants.push({ periodStart: OCTOBER, credits: 500 });
    expect((await env.summary()).limitCredits).toBe(560);
    env.state.now = new Date("2026-11-01T00:00:00.000Z");
    expect(await env.summary()).toMatchObject({ limitCredits: 60, grantedCredits: 0, periodStart: NOVEMBER });
  });

  test("a reservation from the previous month settles against that month's grants", async () => {
    const env = ledger();
    env.state.overrides.push(override("maxSourceSeconds", 4 * 3600));
    env.state.grants.push({ periodStart: OCTOBER, credits: 100 });
    await env.reserve("late", 150);
    env.state.now = new Date("2026-11-02T00:00:00.000Z");
    env.state.grants.push({ periodStart: NOVEMBER, credits: 1 });
    env.state.minutes.set("late", 155);
    await env.usage.fitToSource(env.tx, "late");
    expect(env.state.rows.get("late")!.reservedSeconds).toBe(155 * 60);
    expect(await env.usage.settle(env.tx, "late")).toMatchObject({ outcome: "settled", settledSeconds: 155 * 60 });
    expect(await env.summary()).toMatchObject({ limitCredits: 61, usedCredits: 0 });
  });

  test("a plan that has no such feature ignores its override, and credits still add up", async () => {
    const env = ledger({ tier: "business" });
    env.state.overrides.push(override("socialDestinations", 40), override("libraryStorageBytes", 10 ** 12), override("monthlyCredits", 2500));
    expect(await env.summary()).toMatchObject({ socialDestinations: 40, libraryStorageBytes: 10 ** 12, limitCredits: 2500 });
    env.state.tier = "free";
    expect(await env.summary()).toMatchObject({ socialDestinations: 0, libraryStorageBytes: 0, limitCredits: 2500, planCredits: 60 });
  });

  test("an expired override gives the plan's limit back", async () => {
    const env = ledger();
    env.state.overrides.push(override("processingCapacity", 9, "2026-10-20T00:00:00.000Z"));
    expect((await env.summary()).inFlightLimit).toBe(9);
    env.state.now = new Date("2026-10-20T00:00:00.000Z");
    expect((await env.summary()).inFlightLimit).toBe(2);
    expect(await env.usage.summarizeForTier("workspace", "free")).toMatchObject({ inFlightLimit: 2 });
  });

  test("an override that runs out does not fail a video it admitted, only the next one", async () => {
    const env = ledger();
    env.state.overrides.push(
      override("monthlyCredits", 200, "2026-10-15T12:05:00.000Z"),
      override("maxSourceSeconds", 4 * 3600, "2026-10-15T12:05:00.000Z"),
    );
    await env.reserve("running", 100);
    await env.reserve("link");
    env.state.now = new Date("2026-10-15T12:06:00.000Z");
    env.state.minutes.set("running", 100).set("link", 90);
    await env.usage.fitToSource(env.tx, "link");
    expect(await env.usage.settle(env.tx, "running")).toMatchObject({ outcome: "settled", settledSeconds: 100 * 60 });
    expect(await env.usage.settle(env.tx, "link")).toMatchObject({ outcome: "settled", settledSeconds: 90 * 60 });
    await expect(env.reserve("next", 100)).rejects.toMatchObject({ code: "upload_too_long" });
  });

  test("a refund returns the credits once", async () => {
    const env = ledger();
    await env.spend("done", 45);
    const refund = () => env.usage.refundIn(env.tx, { projectId: "done", actorUserId: "staff", reason: "Broken transcript, ticket 42" });
    expect(await refund()).toMatchObject({ state: "refunded" });
    expect((await env.summary()).remainingCredits).toBe(60);
    await expect(refund()).rejects.toMatchObject({ code: "processing_usage_not_refundable" });
    expect((await env.summary()).remainingCredits).toBe(60);
  });
});
