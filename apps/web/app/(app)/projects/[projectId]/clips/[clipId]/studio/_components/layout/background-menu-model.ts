import type { LayoutKind, StudioBackground } from "@narriflow/validators";

export type BackgroundStyle = StudioBackground["style"];
export type TileStyle = { readonly cornerPct: number; readonly paddingPct: number };

export const BACKGROUND_STYLE_LABELS: Record<BackgroundStyle, string> = {
  blur: "Blur",
  none: "None",
  color: "Color",
  image: "Image",
};

/** Slider ranges, matching `studioBackgroundSchema`. */
export const CORNER_MAX_PCT = 50;
export const PADDING_MAX_PCT = 20;

/** "None" draws black, and a Color background with no colour picked yet draws black too. */
export const DEFAULT_BACKGROUND_COLOR = "#000000";

export function tileStyleOf(background: StudioBackground, kind: LayoutKind): TileStyle {
  const style = background.tiles[kind];
  return { cornerPct: style?.cornerPct ?? 0, paddingPct: style?.paddingPct ?? 0 };
}

/**
 * Sets corner and/or padding for every scene of one layout kind. A kind back at 0 / 0 is dropped, so
 * `tiles` only holds kinds that differ from the default.
 */
export function setTileStyle(
  background: StudioBackground,
  kind: LayoutKind,
  patch: Partial<TileStyle>,
): StudioBackground {
  const next = { ...tileStyleOf(background, kind), ...patch };
  const tiles = { ...background.tiles };
  if (next.cornerPct === 0 && next.paddingPct === 0) delete tiles[kind];
  else tiles[kind] = next;
  return { ...background, tiles };
}

export function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}
