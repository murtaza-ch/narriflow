import {
  PRICING_TIER_ORDER,
  lowestTier,
  planFeatureRequirement,
  planLimits,
  planUpgradeHighlight,
  resolvePricingTier,
  type ClipExportResolution,
  type PlanFeature,
  type PricingTier,
  type clip4kRefusal,
} from "@narriflow/validators";
import type { UpgradePrompt } from "@/app/(app)/_components/upgrade";

/**
 * The upgrade dialog's content for each Studio tool the plan locks. A null
 * entry means the tool is available, or that no purchasable plan would unlock
 * it. Derived on the server from the catalog; the browser only opens it.
 */
export interface StudioUpgradePrompts {
  export1080p: UpgradePrompt | null;
  export4k: UpgradePrompt | null;
  watermark: UpgradePrompt | null;
  motionGraphics: UpgradePrompt | null;
  /** Transitions, animations and Auto transitions (`editor.transitions`). */
  transitions: UpgradePrompt | null;
  /** Turning Auto zoom on (`editor.autoZoom`). Retyping and removing its blocks need only `transitions`, and off is free. */
  autoZoom: UpgradePrompt | null;
  scenes: UpgradePrompt | null;
  censoring: UpgradePrompt | null;
  /**
   * Adding Asset library files (images, video, audio, fonts). The highlight is the catalog's Asset library line. What a
   * clip already uses keeps showing and exporting as far as the plan's other gates allow (Scenes need `brand.scenes`).
   */
  uploads: UpgradePrompt | null;
}

export const NO_STUDIO_UPGRADE_PROMPTS: StudioUpgradePrompts = {
  export1080p: null,
  export4k: null,
  watermark: null,
  motionGraphics: null,
  transitions: null,
  autoZoom: null,
  scenes: null,
  censoring: null,
  uploads: null,
};

function featurePrompt(
  requirement: { requiredTier: PricingTier | null } | null,
  feature: PlanFeature,
  headline: string,
): UpgradePrompt | null {
  if (!requirement?.requiredTier) return null;
  return {
    tier: requirement.requiredTier,
    headline,
    highlight: planUpgradeHighlight(requirement.requiredTier, feature),
  };
}

/**
 * The cheapest paid tier whose monthly image allowance has room for one more
 * after `used`, or null when none does. Mirrors the generation ledger's
 * refusal tier: only monthly allowances can be bought, so Free's lifetime
 * sample is never a candidate. `used` must be this month's images under any
 * policy (the summary's `monthUsed`), since that is what a monthly plan counts.
 */
export function generatedImagesUpgradePrompt(tier: string | null | undefined, used: number): UpgradePrompt | null {
  const current = resolvePricingTier(tier);
  const next = lowestTier((plan) => plan.limits.generatedImages.period === "month" && plan.limits.generatedImages.count > used);
  if (!next || PRICING_TIER_ORDER.indexOf(next) <= PRICING_TIER_ORDER.indexOf(current)) return null;
  const allowance = planLimits(next).generatedImages;
  return {
    tier: next,
    headline: "Upgrade to create more AI images",
    highlight: `${allowance.count} AI images / month`,
  };
}

/**
 * `scenesRequirement` and `uploadsRequirement` (the upload entitlement,
 * `brand.customFonts`) come from the brand scope policy (a shared Workspace
 * needs more than the feature alone), so the offered tier always unlocks them.
 */
export function studioUpgradePrompts(
  tier: string | null | undefined,
  scenesRequirement: { requiredTier: PricingTier | null } | null,
  uploadsRequirement: { requiredTier: PricingTier | null } | null = null,
): StudioUpgradePrompts {
  return {
    export1080p: featurePrompt(planFeatureRequirement(tier, "export.1080p"), "export.1080p", "Upgrade to export in 1080p"),
    export4k: featurePrompt(planFeatureRequirement(tier, "export.4k"), "export.4k", "Upgrade to export in 4K"),
    watermark: featurePrompt(planFeatureRequirement(tier, "export.noWatermark"), "export.noWatermark", "Upgrade to remove the watermark"),
    motionGraphics: featurePrompt(
      planFeatureRequirement(tier, "editor.motionGraphics"),
      "editor.motionGraphics",
      "Upgrade to use motion graphics",
    ),
    transitions: featurePrompt(
      planFeatureRequirement(tier, "editor.transitions"),
      "editor.transitions",
      "Upgrade to add transitions",
    ),
    autoZoom: featurePrompt(planFeatureRequirement(tier, "editor.autoZoom"), "editor.autoZoom", "Upgrade to use Auto zoom"),
    scenes: featurePrompt(scenesRequirement, "brand.scenes", "Upgrade to add scenes"),
    censoring: featurePrompt(planFeatureRequirement(tier, "editor.censoring"), "editor.censoring", "Upgrade to apply Auto Censor"),
    uploads: featurePrompt(uploadsRequirement, "brand.customFonts", "Upgrade to add your own uploads"),
  };
}

/**
 * What a click on a resolution choice does. A 4K this clip can't have on any
 * plan is unavailable before it is locked: an upgrade would not unlock it.
 */
export function resolutionAction(
  value: ClipExportResolution,
  plan: { can1080pExport: boolean; canExport4k: boolean },
  refusal4k: ReturnType<typeof clip4kRefusal>,
): "select" | "upgrade" | "unavailable" {
  if (value === "4k") return refusal4k ? "unavailable" : plan.canExport4k ? "select" : "upgrade";
  return value === "1080p" && !plan.can1080pExport ? "upgrade" : "select";
}

/**
 * Why Generate is disabled once the allowance is spent. Free's sample is
 * lifetime and never renews; a paid month renews at `renewsAt`. `upgrade` is
 * true only when a higher tier has more images to offer.
 */
export function generatedImagesExhaustedCopy(
  usage: { period: "lifetime" | "month"; renewsAt: string | null },
  prompt: UpgradePrompt | null,
): { message: string; upgrade: boolean } {
  const upgrade = Boolean(prompt?.tier);
  if (usage.period === "lifetime") {
    return { message: "You've used your free AI image sample.", upgrade };
  }
  const renews = usage.renewsAt
    ? new Date(usage.renewsAt).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })
    : null;
  return {
    message: renews ? `You've used this month's AI images. They renew on ${renews}.` : "You've used this month's AI images.",
    upgrade,
  };
}
