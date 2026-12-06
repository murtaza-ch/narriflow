import { planUpgradeHighlight, type BrandTemplateSummary, type PricingTier } from "@narriflow/validators";
import type { UpgradePrompt } from "../../_components/upgrade";

/**
 * Why this plan can't add new uploads (logos, fonts, images, video): the server's refusal copy and the upgrade that lifts it.
 * Null where uploads are allowed. Existing uploads keep showing and rendering either way.
 */
export interface UploadLock {
  message: string;
  upgrade: UpgradePrompt | null;
}

/** `requirement` is the read's `plan.customFonts` (the upload entitlement); `headline` names what the upgrade unlocks. */
export function uploadLockOf(
  requirement: { message: string; requiredTier: PricingTier | null } | null,
  headline: string,
  canManageBilling: boolean,
): UploadLock | null {
  if (!requirement) return null;
  const tier = requirement.requiredTier;
  return {
    message: requirement.message,
    upgrade: tier ? { tier, headline, highlight: planUpgradeHighlight(tier, "brand.customFonts"), canManageBilling } : null,
  };
}

/** The custom fonts a look holds, in its captions and its title. Every custom font is an upload. */
export function styleFontIds(template: Pick<BrandTemplateSummary, "captionPreset" | "title">): string[] {
  return [template.captionPreset.fontAsset?.id, template.title?.style.fontAsset?.id].filter((id): id is string => Boolean(id));
}
