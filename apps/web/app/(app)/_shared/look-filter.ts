import { CAPTION_PRESET_GROUPS, type CaptionPresetGroup, type NamedCaptionPreset } from "@narriflow/validators";

/** The gallery's chips: every look, then the catalog's own categories in its order. */
export const LOOK_CATEGORIES = ["all", ...CAPTION_PRESET_GROUPS] as const;
export type LookCategory = (typeof LOOK_CATEGORIES)[number];

/**
 * The catalog looks a gallery shows: in `category` (any for "all"), passing the caller's `filter`, and matching every
 * word of `query` against the look's name, id or category. Catalog order is kept.
 */
export function filterLooks(
  looks: readonly NamedCaptionPreset[],
  { category, query, filter }: { category: LookCategory; query: string; filter?: (named: NamedCaptionPreset) => boolean },
): NamedCaptionPreset[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return looks.filter((named) => {
    if (category !== "all" && named.group !== category) return false;
    if (filter && !filter(named)) return false;
    const haystack = `${named.name} ${named.id} ${named.group}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** The categories that still have a look under the caller's filter; a chip with nothing behind it is not offered. */
export function lookCategoriesWithLooks(looks: readonly NamedCaptionPreset[], filter?: (named: NamedCaptionPreset) => boolean): LookCategory[] {
  const groups = new Set<CaptionPresetGroup>(looks.filter((named) => !filter || filter(named)).map((named) => named.group));
  return LOOK_CATEGORIES.filter((category) => category === "all" || groups.has(category));
}
