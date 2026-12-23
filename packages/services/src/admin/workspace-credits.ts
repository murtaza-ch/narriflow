import { type PricingTier, planLimits } from "@narriflow/validators";
import { effectiveLimit } from "../workspace-limits";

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
 * unrevoked grants.
 * `used` includes credits held by running work.
 */
export function workspaceCredits(facts: WorkspaceCreditFacts) {
  const allowance = effectiveLimit(planLimits(facts.tier).monthlyCredits, facts.override);
  return {
    used: Math.floor((facts.settledSeconds + facts.reservedSeconds) / 60),
    reserved: Math.floor(facts.reservedSeconds / 60),
    limit: allowance + facts.granted,
    granted: facts.granted,
  };
}
