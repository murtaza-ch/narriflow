/**
 * The one reading of a Workspace's limits: the higher of its plan and a live
 * staff override. Credit grants are added per month on top of `monthlyCredits`.
 */
import { planLimits, type PricingTier } from "@narriflow/validators";
import { OVERRIDABLE_LIMIT_KEYS, type OverridableLimitKey } from "@narriflow/validators/admin/credits";
import type { Prisma } from "@prisma/client";

export type WorkspaceLimits = Record<OverridableLimitKey, number>;

export interface WorkspaceLimitOverrideRow {
  limitKey: string;
  value: bigint | number;
  expiresAt: Date | null;
}

export const WORKSPACE_LIMIT_OVERRIDE_SELECT = { limitKey: true, value: true, expiresAt: true } as const;

/** An override only raises a limit, and never one the plan does not have at all. */
export function effectiveLimit(planLimit: number, override: number | null): number {
  return planLimit > 0 && override !== null ? Math.max(planLimit, override) : planLimit;
}

/** The value of the override in force for `key`, or null. */
export function liveOverride(
  overrides: readonly WorkspaceLimitOverrideRow[],
  key: OverridableLimitKey,
  now: Date,
): number | null {
  const row = overrides.find(
    (candidate) => candidate.limitKey === key && (candidate.expiresAt === null || candidate.expiresAt > now),
  );
  return row ? Number(row.value) : null;
}

/**
 * `now` is when the work was accepted, for work already under way: an override
 * that runs out must not fail a video it admitted.
 */
export function workspaceLimits(
  tier: PricingTier,
  overrides: readonly WorkspaceLimitOverrideRow[] = [],
  now: Date = new Date(),
): WorkspaceLimits {
  const plan = planLimits(tier);
  return Object.fromEntries(
    OVERRIDABLE_LIMIT_KEYS.map((key) => [key, effectiveLimit(plan[key], liveOverride(overrides, key, now))]),
  ) as WorkspaceLimits;
}

/** For a caller that did not select `limitOverrides` with its Workspace. */
export async function readWorkspaceLimits(
  db: Pick<Prisma.TransactionClient, "workspaceLimitOverride">,
  workspaceId: string,
  tier: PricingTier,
  now: Date = new Date(),
): Promise<WorkspaceLimits> {
  const overrides = await db.workspaceLimitOverride.findMany({
    where: { workspaceId },
    select: WORKSPACE_LIMIT_OVERRIDE_SELECT,
  });
  return workspaceLimits(tier, overrides, now);
}
