/**
 * The font cap decision, made when a validated font is published (or resurrected) under the brand
 * owner's lock. The plan counts live validated fonts once per brand owner (`planLimits(tier).brandFonts`,
 * `null` is unlimited). A font whose bytes are already live in the library keeps its slot, so
 * uploading the same file again is never refused. Fonts above the cap after a downgrade stay
 * resolvable, selectable and deletable; only a new slot is refused.
 */
export function decideFontPublication(input: {
  /** `planLimits(tier).brandFonts`: null is unlimited. */
  cap: number | null;
  /** Live fonts with a validated face, in the owner's library. */
  liveValidated: number;
  /** The owner's row with this fingerprint, deleted or not; null when none. */
  existing: { deleted: boolean; hasFace: boolean } | null;
}): "publish" | "refused" {
  const keepsItsSlot = input.existing !== null && !input.existing.deleted && input.existing.hasFace;
  if (keepsItsSlot || input.cap === null) return "publish";
  return input.liveValidated < input.cap ? "publish" : "refused";
}
