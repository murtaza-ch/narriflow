import { lowestTierWithFeature, PLAN_CATALOG, type PlanFeature } from "@narriflow/validators";

/*
 * Plan names for the Editor. Server only: it reads the catalog directly, so it covers gates the
 * shared `planTags` prop does not carry (`export.timelines`, `review.rooms`).
 */

export type PlanBadgeInfo = { tier: string; name: string } | null;

/** The lowest plan with `feature`, or null when every plan (or none) has it. */
export function planBadgeFor(feature: PlanFeature): PlanBadgeInfo {
  const tier = lowestTierWithFeature(feature);
  if (!tier || tier === "free") return null;
  return { tier, name: PLAN_CATALOG[tier].name };
}
