import {
  hasFeature,
  lowestTierWithFeature,
  planUpgradeHighlight,
  type PlanFeature,
} from "@narriflow/validators";
import type { UpgradePrompt } from "@/app/(app)/_components/upgrade";

/**
 * The upgrade dialog's prompt for the first of `features` that `tier` lacks,
 * or `null` when it has them all (or no plan carries the missing one). Derived
 * from the catalog, so the required plan and its lead benefit never drift from
 * what the service refuses with.
 */
export function featureUpgradePrompt(
  tier: string | null | undefined,
  features: PlanFeature | readonly PlanFeature[],
  headline: string,
): UpgradePrompt | null {
  const missing = ([] as readonly PlanFeature[]).concat(features).find((feature) => !hasFeature(tier, feature));
  if (!missing) return null;
  const required = lowestTierWithFeature(missing);
  if (!required) return null;
  return { tier: required, headline, highlight: planUpgradeHighlight(required, missing) };
}
