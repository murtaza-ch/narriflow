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
 * a visible accent detail. Set 1's everyday motifs come first, its seasonal ones after, then set 2's everyday objects. The
 * rows that rock (or, the drop, cloud, moon and balloon, bob) during the hold declare decorative hold motion; the others hold still.
 * Default colours come from `palettes.md`.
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
    row("doodle-cozy-cloud", "Fluffy cloud", "#FFF9E6", "#FF927F", "#201433", ["cloud", "sky", "dreamy", "calm", "weather"], true),
    row("doodle-cozy-rainbow", "Soft rainbow", "#FF927F", "#FFD84D", "#27131C", ["rainbow", "happy", "pride", "sky", "hope"], true),
    row("doodle-cozy-donut", "Sprinkle donut", "#FFD84D", "#FF9AC5", "#291719", ["donut", "sweet", "dessert", "food", "treat"], true),
    row("doodle-cozy-ice-cream", "Ice cream cone", "#FFAE86", "#C7ACFF", "#291719", ["ice cream", "summer", "sweet", "dessert", "treat"], true),
    row("doodle-cozy-cookie", "Choc cookie", "#FFD84D", "#773017", "#302821", ["cookie", "baking", "snack", "sweet", "food"]),
    row("doodle-cozy-cherries", "Cherry pair", "#FF927F", "#C7F549", "#27131C", ["cherry", "fruit", "sweet", "summer", "cute"], true),
    row("doodle-cozy-book", "Open book", "#C7ACFF", "#FFF9E6", "#201433", ["book", "study", "read", "learn", "school"]),
    row("doodle-cozy-candle", "Little candle", "#FF9AC5", "#FFD84D", "#2D1734", ["candle", "calm", "relax", "birthday", "night"]),
    row("doodle-cozy-moon", "Sleepy moon", "#F5E779", "#FF9AC5", "#122332", ["moon", "night", "sleep", "dream", "calm"], true),
    row("doodle-cozy-cactus", "Potted cactus", "#1F9A54", "#FFAE86", "#17221B", ["cactus", "plant", "desert", "home", "cute"], true),
    row("doodle-cozy-teapot", "Little teapot", "#63E4EF", "#FF927F", "#122332", ["teapot", "tea", "kitchen", "cozy", "morning"]),
    row("doodle-cozy-strawberry", "Strawberry", "#FF927F", "#C7F549", "#27131C", ["strawberry", "fruit", "sweet", "summer", "healthy"], true),
    row("doodle-cozy-cupcake", "Cupcake", "#FFF9E6", "#D95C93", "#2D1734", ["cupcake", "birthday", "sweet", "baking", "dessert"], true),
    row("doodle-cozy-envelope", "Love letter", "#C7ACFF", "#FF927F", "#201433", ["letter", "love", "mail", "valentine", "message"]),
    row("doodle-cozy-balloon", "Party balloon", "#FF9AC5", "#FFD84D", "#2D1734", ["balloon", "party", "birthday", "celebrate", "fun"], true),
  ],
};
