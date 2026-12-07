import { libraryFontRequirement, planLimits, type PricingTier } from "@narriflow/validators";
import { fontLimitMessage, type UploadMessage } from "@/lib/asset-upload/upload-messages";

/**
 * Two rules the Brand Kit and the Studio share, so no screen restates them. The catalog decides both:
 * `brand.customFonts` is the upload entitlement and `planLimits` holds the kit count and the font cap.
 */

/** A row of the Workspace's visual library; `provenance` is server-owned ("uploaded" is a person's own file). */
interface ProvenancedAsset {
  provenance?: string | null;
}

/**
 * Uploaded logos, fonts and media cannot be newly picked without the upload entitlement, so pickers
 * leave them out. A reference that already exists keeps showing and rendering: pass its id in `keep`
 * and it stays in the list. Generated and extracted images are never uploads.
 */
export function pickableAssets<T extends ProvenancedAsset & { id: string }>(
  assets: readonly T[],
  uploadsAllowed: boolean,
  keep: readonly string[] = [],
): T[] {
  if (uploadsAllowed) return [...assets];
  return assets.filter((asset) => asset.provenance !== "uploaded" || keep.includes(asset.id));
}

/** Every custom font is an upload. Without the entitlement a font stays in the list only when it is already in use (`keep`). */
export function pickableFonts<T extends { id: string }>(
  fonts: readonly T[],
  uploadsAllowed: boolean,
  keep: readonly string[] = [],
): T[] {
  if (uploadsAllowed) return [...fonts];
  return fonts.filter((font) => keep.includes(font.id));
}

/** True when `asset` is a person's own upload (the kind the entitlement gates). */
export function isUploadedAsset(asset: ProvenancedAsset): boolean {
  return asset.provenance === "uploaded";
}

/**
 * True when copying something that holds `held` references would add another use of an upload, which
 * the server refuses without the entitlement (a copy raises an upload's reference count; a move or an
 * edit of what is already held does not). Every custom font is an upload; an asset is one when its
 * library row says `uploaded`. An asset missing from the library is not counted, as the server only
 * looks up the owner's own rows.
 */
export function copyAddsUpload(
  held: { assetIds?: readonly string[]; fontIds?: readonly string[] },
  library: readonly (ProvenancedAsset & { id: string })[],
  uploadsAllowed: boolean,
): boolean {
  if (uploadsAllowed) return false;
  if ((held.fontIds?.length ?? 0) > 0) return true;
  const ids = new Set(held.assetIds ?? []);
  return library.some((asset) => ids.has(asset.id) && isUploadedAsset(asset));
}

/**
 * The one line a locked kit shows. A kit is locked when the plan lets fewer kits be edited than the
 * Workspace has; the default and the most recently edited stay editable. Applying and deleting stay open.
 */
export function kitLockedMessage(tier: PricingTier | string | null | undefined): string {
  const editable = planLimits(tier).brandProfiles;
  return `Your plan lets you edit ${editable} brand ${editable === 1 ? "kit" : "kits"}. Make this kit the default or delete another to edit it.`;
}

/**
 * A kit is shown locked only on a plan that has kits: below it (Free) the whole page already explains
 * the plan, and no kit can be edited, so a per-kit lock would only repeat it.
 */
export function kitIsLocked(kit: { editable: boolean }, planHasKits: boolean): boolean {
  return planHasKits && !kit.editable;
}

/** Where the font cap shows beside an upload: null when the plan has no cap to state (none, or unlimited). */
export function fontCapNote(tier: PricingTier | string | null | undefined): string | null {
  const cap = planLimits(tier).brandFonts;
  if (cap === null || cap === 0) return null;
  return `Your plan includes up to ${cap} custom ${cap === 1 ? "font" : "fonts"}.`;
}

/**
 * The limit message a font slot shows instead of starting an upload, when the Workspace already holds as many fonts
 * as its plan includes (plan 5.2): Pro "You've used all 3 fonts" / "Business includes 20 fonts." with Upgrade, Business
 * "You've reached 20 fonts" / "Delete a font to add another.". Null while there is room. The server checks again.
 */
export function fontLimitNotice(tier: PricingTier | string | null | undefined, used: number): UploadMessage | null {
  const requirement = libraryFontRequirement(tier, used);
  return requirement ? fontLimitMessage(requirement.limit, requirement.requiredTier) : null;
}

/** A font the menus can list: an upload with a file and a measured face. */
interface MenuFont {
  id: string;
  family: string;
  accessUrl: string | null;
  face: unknown;
  insertable?: boolean;
}

/** A library font's family as the menus name it: never with a file extension. */
export function fontMenuName(family: string): string {
  return family.replace(/\.(ttf|otf|woff2?)$/i, "").trim() || family;
}

/**
 * The "Custom fonts" group of the caption and text font menus (plan 5.5). With the upload entitlement it lists every
 * library font that can start a new selection (live, with a file and a face), by family name; with none, `empty` asks
 * for the "No custom fonts yet" line. Without the entitlement it lists only the fonts already in use (`inUse`), which
 * stay selectable, and never the empty line.
 */
export function customFontGroup<T extends MenuFont>(
  fonts: readonly T[],
  uploadsAllowed: boolean,
  inUse: readonly string[] = [],
): { fonts: T[]; empty: boolean } {
  const drawable = fonts.filter((font) => font.accessUrl !== null && font.face !== null);
  const listed = uploadsAllowed ? drawable.filter((font) => font.insertable !== false) : drawable.filter((font) => inUse.includes(font.id));
  const sorted = [...listed].sort((a, b) => fontMenuName(a.family).localeCompare(fontMenuName(b.family)));
  return { fonts: sorted, empty: uploadsAllowed && sorted.length === 0 };
}

/** Where the menus' last row, "Add fonts", sends the person: the Asset library in a new tab. */
export const ADD_FONTS_HREF = "/asset-library";
