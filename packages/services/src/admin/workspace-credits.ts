import { planLimits, type PricingTier } from "@narriflow/validators";

/** What one Workspace spent, holds and was given in one UTC month. */
export interface WorkspaceCreditFacts {
  tier: PricingTier;
  /** The live `monthlyCredits` override, or null. */
  override: number | null;
  /** Unrevoked grants of the month. */
  granted: number;
  settledSeconds: number;
  reservedSeconds: number;
}

/**
 * The month's allowance is the larger of the plan and a live override, plus
 * unrevoked grants. An override does nothing where the plan allows no credits.
 * `used` includes credits held by running work.
 */
export function workspaceCredits(facts: WorkspaceCreditFacts) {
  const plan = planLimits(facts.tier).monthlyCredits;
  const allowance = plan > 0 && facts.override !== null ? Math.max(plan, facts.override) : plan;
  return {
    used: Math.floor((facts.settledSeconds + facts.reservedSeconds) / 60),
    reserved: Math.floor(facts.reservedSeconds / 60),
    limit: allowance + facts.granted,
    granted: facts.granted,
  };
}
