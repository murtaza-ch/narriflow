import type { Prisma } from "@prisma/client";
import {
  lowestTier,
  PLAN_CATALOG,
  planLimits,
  processingPeriodEnd,
  processingPeriodStart,
  resolvePricingTier,
  type PricingTier,
} from "@narriflow/validators";
import { GeneratedMediaJobError, type GenerationUsageLedger } from "./generated-media";
import { generatedImagePolicy, type GenerationUsagePolicy } from "./generation-usage";
import { hasFeature, PlanRequirementError } from "./plan-features";
import type { MaintenancePhaseHandler } from "./execution-maintenance";
import { requirePrisma } from "./require-prisma";

/**
 * Generated image counts: one Workspace-owned reservation per accepted AI image
 * request, keyed by the job id. Images count per UTC month on paid plans, or for
 * the Workspace's lifetime under Free's `trial_metered` sample. A reservation
 * keeps its admission period. Dubs cost credits instead: `dub-credits.ts`.
 */

type Tx = Prisma.TransactionClient;

const COUNTED = ["reserved", "finalized"] as const;

/** Serializes every count admission for one Workspace. Re-entrant within a transaction. */
export async function lockGenerationUsage(tx: Tx, workspaceId: string) {
  const key = `generation_usage:${workspaceId}`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0)) IS NULL AS "locked"`;
}

function tierName(tier: PricingTier) {
  return PLAN_CATALOG[tier].name;
}

function countWhere(input: {
  workspaceId: string;
  policy: GenerationUsagePolicy;
  periodStart: Date;
  excludeJobId?: string;
}): Prisma.GeneratedMediaUsageReservationWhereInput {
  return {
    workspaceId: input.workspaceId,
    kind: "image",
    status: { in: [...COUNTED] },
    // The Free sample counts only sample-policy requests, ever. Monthly
    // allowances count every request admitted in the period.
    ...(input.policy === "trial_metered"
      ? { policy: "trial_metered" }
      : { periodStart: input.periodStart }),
    ...(input.excludeJobId ? { jobId: { not: input.excludeJobId } } : {}),
  };
}

async function requireAllowance(
  tx: Tx,
  input: {
    workspaceId: string;
    tier: PricingTier;
    policy: GenerationUsagePolicy;
    periodStart: Date;
    excludeJobId?: string;
  },
) {
  const used = await tx.generatedMediaUsageReservation.count({ where: countWhere(input) });
  const allowance = planLimits(input.tier).generatedImages;
  if (used >= allowance.count) {
    // A monthly plan counts every image this month, not only the Free sample.
    const monthUsed =
      input.policy === "trial_metered"
        ? await tx.generatedMediaUsageReservation.count({ where: countWhere({ ...input, policy: "metered" }) })
        : used;
    const requiredTier = lowestTier(
      (plan) => plan.limits.generatedImages.period === "month" && plan.limits.generatedImages.count > monthUsed,
    );
    throw new PlanRequirementError({
      code: "plan_limit_reached",
      message:
        (allowance.period === "lifetime"
          ? "The free AI image sample has been used."
          : `This plan includes ${allowance.count} AI images a month.`) +
        (requiredTier && requiredTier !== input.tier
          ? ` ${tierName(requiredTier)} includes ${planLimits(requiredTier).generatedImages.count} a month.`
          : ""),
      currentTier: input.tier,
      requiredTier: requiredTier === input.tier ? null : requiredTier,
      limit: "generatedImages",
      used,
      max: allowance.count,
    });
  }
  // Concurrency is an operational bound across every period.
  const active = await tx.generatedMediaUsageReservation.count({
    where: { workspaceId: input.workspaceId, kind: "image", status: "reserved" },
  });
  if (active >= allowance.concurrency) {
    throw new GeneratedMediaJobError("generated_media_concurrency_limit_reached");
  }
}

/**
 * Reserves one count for `jobId` inside the caller's transaction, after taking
 * the Workspace generation lock. A replay of a live or finalized reservation
 * returns it unchanged. A deliberately repeated known failed request receives
 * a new subject ID, preserving the prior reservation's period and outcome.
 */
export async function reserveGenerationUsage(
  tx: Tx,
  input: {
    jobId: string;
    workspaceId: string;
    actorUserId: string;
    pricingTier: string;
    now: Date;
    attached: boolean;
  },
): Promise<{ reservationId: string }> {
  await lockGenerationUsage(tx, input.workspaceId);
  const tier = resolvePricingTier(input.pricingTier);
  const policy = generatedImagePolicy(tier);
  const periodStart = processingPeriodStart(input.now);
  const existing = await tx.generatedMediaUsageReservation.findUnique({
    where: { jobId: input.jobId },
    select: { id: true, workspaceId: true, status: true },
  });
  if (existing && existing.workspaceId !== input.workspaceId) {
    throw new GeneratedMediaJobError("generated_media_usage_reconciliation_required");
  }
  if (existing) {
    if (existing.status === "released") {
      throw new GeneratedMediaJobError("generated_media_usage_reconciliation_required");
    }
    return { reservationId: existing.id };
  }
  await requireAllowance(tx, {
    workspaceId: input.workspaceId,
    tier,
    policy,
    periodStart,
  });
  const data = {
    actorUserId: input.actorUserId,
    policy,
    periodStart,
    status: "reserved" as const,
    actualUnits: null,
    reason: null,
    settledAt: null,
    attachedAt: input.attached ? input.now : null,
  };
  const reservation = await tx.generatedMediaUsageReservation.create({
        data: { ...data, jobId: input.jobId, kind: "image", workspaceId: input.workspaceId },
        select: { id: true },
      });
  return { reservationId: reservation.id };
}

/** Counts a reservation as one delivered request. Idempotent; refuses a released or missing one. */
export async function finalizeGenerationUsage(
  tx: Tx,
  input: { jobId: string; reservationId?: string; units: number; reason?: string },
) {
  const where = { jobId: input.jobId, ...(input.reservationId ? { id: input.reservationId } : {}) };
  const result = await tx.generatedMediaUsageReservation.updateMany({
    where: { ...where, status: "reserved" },
    data: { status: "finalized", actualUnits: input.units, settledAt: new Date(), reason: input.reason ?? null },
  });
  if (result.count === 1) return;
  const existing = await tx.generatedMediaUsageReservation.findFirst({ where, select: { status: true } });
  if (existing?.status === "finalized") return;
  throw new GeneratedMediaJobError("generated_media_usage_reconciliation_required");
}

/** Returns reservations after a known failure before delivery. Finalized counts never return. */
export async function releaseGenerationUsage(
  tx: Tx,
  input: { jobIds: string[]; reason: string },
) {
  if (input.jobIds.length === 0) return 0;
  const result = await tx.generatedMediaUsageReservation.updateMany({
    where: { jobId: { in: input.jobIds }, status: "reserved" },
    data: { status: "released", reason: input.reason, settledAt: new Date() },
  });
  return result.count;
}

export function createPrismaGenerationUsageLedger(): GenerationUsageLedger {
  return {
    async reserve(input) {
      return requirePrisma().$transaction((tx) =>
        reserveGenerationUsage(tx, {
          jobId: input.jobId,
          workspaceId: input.workspaceId,
          actorUserId: input.actorUserId,
          pricingTier: input.pricingTier,
          now: new Date(),
          attached: false,
        }),
      );
    },

    async finalize(input) {
      await requirePrisma().$transaction((tx) =>
        finalizeGenerationUsage(tx, {
          jobId: input.jobId,
          reservationId: input.reservationId,
          units: input.images,
        }),
      );
    },

    async release(input) {
      const prisma = requirePrisma();
      const result = await prisma.generatedMediaUsageReservation.updateMany({
        where: { id: input.reservationId, jobId: input.jobId, status: "reserved" },
        data: { status: "released", reason: input.reason, settledAt: new Date() },
      });
      if (result.count === 1) return;
      const existing = await prisma.generatedMediaUsageReservation.findUnique({
        where: { id: input.reservationId },
        select: { jobId: true, status: true },
      });
      if (existing?.jobId === input.jobId && existing.status === "released") return;
      throw new GeneratedMediaJobError("generated_media_usage_reconciliation_required");
    },
  };
}

export interface GeneratedImageUsageSummary {
  /** `lifetime` is the Free sample; `month` renews at `renewsAt` (00:00 UTC on the 1st). */
  period: "lifetime" | "month";
  periodStart: string | null;
  renewsAt: string | null;
  limit: number;
  used: number;
  reserved: number;
  finalized: number;
  remaining: number;
  /** Images admitted this UTC month under any policy. A monthly plan counts these,
   *  so upgrade offers use it even while Free's `used` is the lifetime sample. */
  monthUsed: number;
  entitled: boolean;
  policy: GenerationUsagePolicy;
  concurrency: { limit: number; active: number };
}

/** The Workspace's image allowance for its current plan and UTC period. */
export async function summarizeGeneratedImageUsage(
  workspaceId: string,
  now = new Date(),
): Promise<GeneratedImageUsageSummary> {
  const prisma = requirePrisma();
  const workspace = await prisma.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
    select: { pricingTier: true },
  });
  const tier = resolvePricingTier(workspace.pricingTier);
  const { count: limit, period, concurrency } = planLimits(tier).generatedImages;
  const periodStart = processingPeriodStart(now);
  const policy = generatedImagePolicy(tier);
  const statusCounts = async (countedPolicy: GenerationUsagePolicy) => {
    const groups = await prisma.generatedMediaUsageReservation.groupBy({
      by: ["status"],
      where: countWhere({ workspaceId, policy: countedPolicy, periodStart }),
      _count: { _all: true },
    });
    const of = (status: string) => groups.find((group) => group.status === status)?._count._all ?? 0;
    return { reserved: of("reserved"), finalized: of("finalized") };
  };
  const [images, monthImages, active] = await Promise.all([
    statusCounts(policy),
    statusCounts("metered"),
    prisma.generatedMediaUsageReservation.count({ where: { workspaceId, kind: "image", status: "reserved" } }),
  ]);
  const used = images.reserved + images.finalized;
  const lifetime = period === "lifetime";
  return {
    period,
    periodStart: lifetime ? null : periodStart.toISOString(),
    renewsAt: lifetime ? null : processingPeriodEnd(periodStart).toISOString(),
    limit,
    used,
    reserved: images.reserved,
    finalized: images.finalized,
    remaining: Math.max(0, limit - used),
    monthUsed: monthImages.reserved + monthImages.finalized,
    entitled: hasFeature(tier, "generated.images"),
    policy,
    concurrency: { limit: concurrency, active },
  };
}

type SweepOutcome = { action: "released" | "finalized"; reason: string } | null;

async function settleCandidate(
  tx: Tx,
  candidate: { jobId: string; attachedAt: Date | null },
): Promise<SweepOutcome> {
  const job = await tx.generatedMediaJob.findUnique({ where: { id: candidate.jobId }, select: { id: true } });
  // A live job owns its reservation, including unknown provider outcomes
  // waiting for operator reconciliation.
  if (job) return null;
  return candidate.attachedAt
    ? { action: "finalized", reason: "generation_subject_deleted" }
    : { action: "released", reason: "generated_media_admission_orphan_reconciled" };
}

/** Admission writes the subject just after the reservation; this covers the gap. */
const SWEEP_GRACE_MS = 10 * 60_000;

/**
 * One hourly maintenance page of reservations the request paths could not
 * settle: image admissions that crashed before their job existed, and jobs
 * deleted while counted (kept as used), which also frees their concurrency
 * slot. Queued, running, and waiting requests are never touched, however old.
 */
export const reconcileGenerationUsagePage: MaintenancePhaseHandler = async (tx, page) => {
  const rows = await tx.generatedMediaUsageReservation.findMany({
    where: {
      kind: "image",
      status: "reserved",
      createdAt: { lt: new Date(page.cutoff.getTime() - SWEEP_GRACE_MS) },
      ...(page.after
        ? { OR: [{ createdAt: { gt: page.after.at } }, { createdAt: page.after.at, id: { gt: page.after.id } }] }
        : {}),
    },
    select: { id: true, jobId: true, workspaceId: true, attachedAt: true, createdAt: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: page.limit + 1,
  });
  const selected = rows.slice(0, page.limit);
  for (const workspaceId of [...new Set(selected.map((row) => row.workspaceId))].sort()) {
    await lockGenerationUsage(tx, workspaceId);
  }
  for (const candidate of selected) {
    const decision = await settleCandidate(tx, candidate);
    if (!decision) continue;
    const result = await tx.generatedMediaUsageReservation.updateMany({
      where: { id: candidate.id, status: "reserved" },
      data: {
        status: decision.action,
        reason: decision.reason,
        settledAt: page.cutoff,
      },
    });
    if (result.count !== 1) continue;
    console.warn(JSON.stringify({
      level: "info",
      message: "generation_usage_reconciled",
      reservationId: candidate.id,
      jobId: candidate.jobId,
      workspaceId: candidate.workspaceId,
      action: decision.action,
      reason: decision.reason,
    }));
  }
  const last = selected.at(-1);
  return {
    processed: selected.length,
    next: rows.length > page.limit && last ? { at: last.createdAt, id: last.id } : null,
  };
};
