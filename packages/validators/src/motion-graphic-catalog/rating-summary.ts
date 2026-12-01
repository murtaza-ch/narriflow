import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["rating", "stars", "score", "feedback"];
const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;

/** A single score, review count and source with stars or a stamp. */
export const ratingSummary: MotionGraphicFamilyEntry = {
  family: {
    id: "rating-summary",
    fields: [
      { key: "rating", label: "Rating", kind: "number", maxChars: 5, default: "4.8", outOf: { field: "maximum" } },
      { key: "maximum", label: "Out of", kind: "number", maxChars: 3, default: "5" },
      { key: "count", label: "Review count", kind: "text", maxChars: 24, default: "128 reviews" },
      { key: "source", label: "Source", kind: "text", maxChars: 32, default: "Creator feedback" },
    ],
    fonts: {
      title: { label: "Title font", default: "Space Grotesk" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#171717" },
      { key: "accent", label: "Accent", default: "#3B82F6" },
    ],
    defaultDurationSec: 4,
  },
  templates: [
    {
      id: "rating-summary-five-star-score",
      family: "rating-summary",
      variant: "rating-summary-five-star-score",
      name: "Five-star score",
      category: "proof",
      palette: "midnight-pool",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "rating-summary-score-stamp",
      family: "rating-summary",
      variant: "rating-summary-score-stamp",
      name: "Score stamp",
      category: "proof",
      palette: "peach-punch",
      keywords: KEYWORDS,
      defaults: { fields: { rating: "8", maximum: "10", count: "Creator score", source: "Our review" }, ...PLACEMENT },
    },
    {
      id: "rating-summary-five-star-emphasis",
      family: "rating-summary",
      variant: "rating-summary-five-star-emphasis",
      name: "Five-star emphasis",
      category: "proof",
      palette: "plum-electric",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
