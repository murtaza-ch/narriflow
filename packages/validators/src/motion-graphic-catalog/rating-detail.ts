import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["rating", "criteria", "review", "feedback"];
const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;

/** Three named rating criteria with a total and a supporting source. */
export const ratingDetail: MotionGraphicFamilyEntry = {
  family: {
    id: "rating-detail",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 36, default: "Creator feedback" },
      { key: "total", label: "Overall rating", kind: "number", maxChars: 5, default: "4.8", outOf: 5 },
      { key: "criterion1Label", label: "Criterion 1", kind: "text", maxChars: 20, default: "Clarity" },
      { key: "criterion1Rating", label: "Score out of 5 1", kind: "number", maxChars: 5, default: "4.9", outOf: 5 },
      { key: "criterion2Label", label: "Criterion 2", kind: "text", maxChars: 20, default: "Value" },
      { key: "criterion2Rating", label: "Score out of 5 2", kind: "number", maxChars: 5, default: "4.8", outOf: 5 },
      { key: "criterion3Label", label: "Criterion 3", kind: "text", maxChars: 20, default: "Ease" },
      { key: "criterion3Rating", label: "Score out of 5 3", kind: "number", maxChars: 5, default: "4.7", outOf: 5 },
      { key: "source", label: "Source", kind: "text", maxChars: 32, default: "128 reviews" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#171717" },
      { key: "accent", label: "Accent", default: "#3B82F6" },
      { key: "secondary", label: "Comparison", default: "#F59E0B" },
    ],
    defaultDurationSec: 4,
  },
  templates: [
    {
      id: "rating-detail-two-score-glass-panel",
      family: "rating-detail",
      variant: "rating-detail-two-score-glass-panel",
      name: "Two score glass panel",
      category: "proof",
      keywords: KEYWORDS,
      defaults: { fields: { criterion1Label: "Value", criterion1Rating: "4.8", criterion2Label: "Clarity", criterion2Rating: "4.6", criterion3Label: "", criterion3Rating: "" }, ...PLACEMENT },
    },
    {
      id: "rating-detail-rating-tile-overlap",
      family: "rating-detail",
      variant: "rating-detail-rating-tile-overlap",
      name: "Rating tile overlap",
      category: "proof",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "rating-detail-rating-distribution",
      family: "rating-detail",
      variant: "rating-detail-rating-distribution",
      name: "Rating distribution",
      category: "proof",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "rating-detail-review-criterion-lanes",
      family: "rating-detail",
      variant: "rating-detail-review-criterion-lanes",
      name: "Review criterion lanes",
      category: "proof",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "rating-detail-trust-star-tiles",
      family: "rating-detail",
      variant: "rating-detail-trust-star-tiles",
      name: "Trust star tiles",
      category: "proof",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "rating-detail-rating-laurel-strip",
      family: "rating-detail",
      variant: "rating-detail-rating-laurel-strip",
      name: "Rating laurel strip",
      category: "proof",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
