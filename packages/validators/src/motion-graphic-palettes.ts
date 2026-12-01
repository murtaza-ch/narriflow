/**
 * Default colour palettes for Motion Graphic templates. A template row names one (`palette`); the
 * catalogue expands its roles into that template's `defaults.colours` for the slots its family declares,
 * then the row's own `defaults.colours` (OpusClip fidelity overrides) win. Nothing stores a palette: a
 * saved graphic keeps plain hex colours, and resolution is family default → template default → saved.
 *
 * Every palette's text, accent and secondary reach 4.5:1 on its panel. Muted copy, tracks and ink on an
 * accent plate are derived by the programs (`@narriflow/motion-graphics` kit/colour.ts), which hold the
 * same floors.
 */
export interface MotionGraphicPalette {
  readonly panel: `#${string}`;
  readonly text: `#${string}`;
  readonly accent: `#${string}`;
  readonly secondary: `#${string}`;
}

export const MOTION_GRAPHIC_PALETTES = {
  /** Editorial white, black ink, restrained ochre. */
  "paper-noir": { panel: "#FFFFFF", text: "#111111", accent: "#111111", secondary: "#725000" },
  /** Warm white with a clear red action cue. */
  "signal-red": { panel: "#FFF7F2", text: "#191117", accent: "#B91C1C", secondary: "#154E75" },
  /** Charcoal and white with a small yellow counterpoint. */
  chalk: { panel: "#303036", text: "#FFFFFF", accent: "#FFFFFF", secondary: "#FFD84D" },
  /** Cream paper, ochre marks and violet comparisons. */
  "lemon-ink": { panel: "#FFF9E6", text: "#191511", accent: "#765400", secondary: "#523AA8" },
  /** Lilac paper with purple and burnt coral marks. */
  "lilac-pop": { panel: "#F2EAFF", text: "#201433", accent: "#6425A0", secondary: "#9D291C" },
  /** Mint paper, deep green and raspberry. */
  "mint-studio": { panel: "#E9FFF4", text: "#102A24", accent: "#00644C", secondary: "#A22453" },
  /** Peach paper with berry and petrol accents. */
  "peach-punch": { panel: "#FFE8DA", text: "#291719", accent: "#9C2348", secondary: "#075A65" },
  /** Forest-black, acid lime and soft violet. */
  "night-lime": { panel: "#17221B", text: "#FFFFFF", accent: "#C7F549", secondary: "#C7ACFF" },
  /** Navy, pool cyan and warm apricot. */
  "midnight-pool": { panel: "#122332", text: "#FFFFFF", accent: "#63E4EF", secondary: "#FFAE86" },
  /** Deep plum, pink and lemon highlights. */
  "plum-electric": { panel: "#2D1734", text: "#FFFFFF", accent: "#FF9AC5", secondary: "#F5E779" },
  /** A full yellow panel with violet and rust ink. */
  sunflower: { panel: "#FFD84D", text: "#17140B", accent: "#39216E", secondary: "#773017" },
  /** A full coral panel with plum and deep teal ink. */
  "coral-club": { panel: "#FF927F", text: "#27131C", accent: "#4D174C", secondary: "#133F52" },
} as const satisfies Record<string, MotionGraphicPalette>;

export type MotionGraphicPaletteId = keyof typeof MOTION_GRAPHIC_PALETTES;

/**
 * A template's default colours: the palette's roles for the slot keys its family declares, then the
 * row's explicit colours on top (kept whole, so the catalogue test still sees an undeclared key).
 */
export function paletteColours(
  palette: MotionGraphicPaletteId | undefined,
  slotKeys: readonly string[],
  explicit: Readonly<Record<string, `#${string}`>> = {},
): Readonly<Record<string, `#${string}`>> {
  if (palette === undefined) return explicit;
  const roles: Readonly<Record<string, `#${string}`>> = MOTION_GRAPHIC_PALETTES[palette];
  const colours: Record<string, `#${string}`> = {};
  for (const key of slotKeys) if (Object.hasOwn(roles, key)) colours[key] = roles[key]!;
  return { ...colours, ...explicit };
}
