import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["doodle", "cozy", "cute", "icon", "hand drawn"];

type Hex = `#${string}`;

const row = (id: string, name: string, fill: Hex, accent: Hex, ink: Hex, keywords: readonly string[], decorative = false) => ({
  id,
  family: "doodle-cozy",
  variant: id,
  name,
  category: "doodles" as const,
  keywords: [...KEYWORDS, ...keywords],
  ...(decorative ? { holdMotion: "decorative" as const } : {}),
  defaults: { centerX: 70, centerY: 28, scale: 1, colours: { fill, accent, ink } },
});

/**
 * Cozy and seasonal icons (doodles catalogue §5): soft, slightly imperfect filled silhouettes with flat colours and an ink
 * contour of uneven width, no paper rim, landing softly about one shared pivot and shrinking away. No text. Every motif shows
 * a visible accent detail. Everyday motifs come first, seasonal ones after. The rows that rock (or, the drop, bob) during the
 * hold declare decorative hold motion; the others hold still. Default colours come from `palettes.md`.
 */
export const doodleCozy: MotionGraphicFamilyEntry = {
  family: {
    id: "doodle-cozy",
    fields: [],
    fonts: {},
    colours: [
      { key: "fill", label: "Fill", default: "#EFBF77" },
      { key: "accent", label: "Accent", default: "#DC785F" },
      { key: "ink", label: "Ink", default: "#302821" },
    ],
    defaultDurationSec: 4,
  },
  templates: [
    row("doodle-cozy-warm-mug", "Warm mug", "#C7ACFF", "#773017", "#201433", ["mug", "coffee", "tea", "morning", "warm"], true),
    row("doodle-cozy-sun", "Small sunshine", "#FFD84D", "#FF927F", "#302821", ["sun", "sunny", "happy", "summer", "morning"]),
    row("doodle-cozy-sprout", "Fresh sprout", "#C7F549", "#FFAE86", "#17221B", ["plant", "sprout", "grow", "spring", "wellness"], true),
    row("doodle-cozy-raindrop", "Happy drop", "#63E4EF", "#FFFFFF", "#122332", ["rain", "drop", "water", "cute", "weather"], true),
    row("doodle-cozy-mushroom", "Little mushroom", "#FF927F", "#FFF9E6", "#291719", ["mushroom", "forest", "cute", "nature"]),
    row("doodle-cozy-pie", "Pie slice", "#FFD84D", "#9C2348", "#291719", ["pie", "food", "baking", "cooking", "dessert"]),
    row("doodle-cozy-leaf", "Turning leaf", "#FFAE86", "#FFD84D", "#291719", ["leaf", "autumn", "fall", "nature", "seasonal"], true),
    row("doodle-cozy-acorn", "Pocket acorn", "#FFAE86", "#C7F549", "#302821", ["acorn", "autumn", "fall", "nature", "seasonal"], true),
    row("doodle-cozy-pumpkin", "Round pumpkin", "#FF927F", "#C7F549", "#27131C", ["pumpkin", "autumn", "halloween", "fall", "seasonal"], true),
    row("doodle-cozy-scarf", "Soft scarf", "#63E4EF", "#FF9AC5", "#122332", ["scarf", "winter", "cozy", "cold", "seasonal"], true),
  ],
};
