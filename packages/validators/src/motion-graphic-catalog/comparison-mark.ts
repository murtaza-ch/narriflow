import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["myth fact", "correction", "before after", "focus"];
const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;

/** Two short statements compared through checks, crosses, strikes or focus corners. */
export const comparisonMark: MotionGraphicFamilyEntry = {
  family: {
    id: "comparison-mark",
    fields: [
      { key: "before", label: "First statement", kind: "text", maxChars: 56, default: "A long introduction" },
      { key: "after", label: "Second statement", kind: "text", maxChars: 56, default: "One clear promise" },
      { key: "detail", label: "Verdict", kind: "text", maxChars: 48, default: "Lead with the useful part" },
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
      id: "comparison-mark-yes-no-marker-verdict",
      family: "comparison-mark",
      variant: "comparison-mark-yes-no-marker-verdict",
      name: "Yes-no marker verdict",
      category: "callouts",
      palette: "lilac-pop",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "comparison-mark-cross-out-replacement",
      family: "comparison-mark",
      variant: "comparison-mark-cross-out-replacement",
      name: "Cross-out replacement",
      category: "callouts",
      palette: "night-lime",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "comparison-mark-four-corner-focus",
      family: "comparison-mark",
      variant: "comparison-mark-four-corner-focus",
      name: "Four-corner focus",
      category: "callouts",
      palette: "coral-club",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
