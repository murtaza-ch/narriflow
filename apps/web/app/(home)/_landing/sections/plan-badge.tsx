import Link from "next/link";
import { lowestTierWithFeature, PLAN_CATALOG, type PlanFeature } from "@narriflow/validators";
import { ROUTES } from "../routes";
import type { PlanTagInfo } from "../types";

/*
 * Plan tags for the Editor, the feature grid and their neighbours. Server only: it reads the
 * catalog directly, so it also covers gates the shared `planTags` prop does not carry
 * (`export.timelines`, `editor.censoring`, `review.rooms`). Rendered at 14 px, the page's
 * smallest text size (the kit's `PlanTag` is 12 px).
 */

export type PlanBadgeInfo = { tier: string; name: string } | null;

/** The lowest plan with `feature`, or null when every plan (or none) has it. */
export function planBadgeFor(feature: PlanFeature): PlanBadgeInfo {
  const tier = lowestTierWithFeature(feature);
  if (!tier || tier === "free") return null;
  return { tier, name: PLAN_CATALOG[tier].name };
}

/** The same shape from a `planTags` entry resolved in `prepare.ts`. */
export function planBadgeFromTag(tag: PlanTagInfo | undefined): PlanBadgeInfo {
  if (!tag?.tier || tag.tier === "free" || !tag.name) return null;
  return { tier: tag.tier, name: tag.name };
}

/** A small tag linking to pricing: "Pro", "Business". Renders nothing for free features. */
export function PlanBadge({ plan, className }: { plan: PlanBadgeInfo; className?: string }) {
  if (!plan) return null;
  return (
    <Link href={ROUTES.pricing} className={className ? `sx-plan ${className}` : "sx-plan"} aria-label={`Included from the ${plan.name} plan`}>
      {plan.name}
    </Link>
  );
}
