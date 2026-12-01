import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["venn", "overlap", "diagram", "intersection", "both"];
const PLACEMENT = { centerX: 50, centerY: 45, scale: 1 } as const;

/** Two groups and what they share (families-2.md §58). */
export const overlapVenn: MotionGraphicFamilyEntry = {
  family: {
    id: "overlap-venn",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 40, default: "" },
      { key: "left", label: "Left group", kind: "text", maxChars: 24, default: "Good at it" },
      { key: "right", label: "Right group", kind: "text", maxChars: 24, default: "Enjoy it" },
      { key: "both", label: "Overlap", kind: "text", maxChars: 24, default: "Your niche" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#111827" },
      { key: "accent", label: "Accent", default: "#3B82F6" },
      { key: "secondary", label: "Secondary", default: "#F472B6" },
    ],
    defaultDurationSec: 6,
  },
  templates: [
    {
      id: "overlap-venn-outline-rings",
      family: "overlap-venn",
      variant: "overlap-venn-outline-rings",
      name: "Outline rings",
      category: "diagrams",
      palette: "lemon-ink",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "overlap-venn-lens-highlight",
      family: "overlap-venn",
      variant: "overlap-venn-lens-highlight",
      name: "Lens highlight",
      category: "diagrams",
      palette: "lilac-pop",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "overlap-venn-callout-lens",
      family: "overlap-venn",
      variant: "overlap-venn-callout-lens",
      name: "Callout lens",
      category: "diagrams",
      palette: "midnight-pool",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
