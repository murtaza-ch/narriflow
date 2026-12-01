import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["funnel", "stages", "conversion", "narrowing", "pipeline", "diagram"];
const PLACEMENT = { centerX: 50, centerY: 45, scale: 1 } as const;

/** Three narrowing stages with optional values (families-2.md §64). */
export const funnelStages: MotionGraphicFamilyEntry = {
  family: {
    id: "funnel-stages",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 40, default: "" },
      { key: "stage1", label: "Stage 1", kind: "text", maxChars: 20, default: "Views" },
      { key: "value1", label: "Value 1", kind: "text", maxChars: 12, default: "10,000" },
      { key: "stage2", label: "Stage 2", kind: "text", maxChars: 20, default: "Profile visits" },
      { key: "value2", label: "Value 2", kind: "text", maxChars: 12, default: "800" },
      { key: "stage3", label: "Stage 3", kind: "text", maxChars: 20, default: "Followers" },
      { key: "value3", label: "Value 3", kind: "text", maxChars: 12, default: "120" },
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
      id: "funnel-stages-stacked-bands",
      family: "funnel-stages",
      variant: "funnel-stages-stacked-bands",
      name: "Stacked bands",
      category: "diagrams",
      palette: "lemon-ink",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "funnel-stages-side-values",
      family: "funnel-stages",
      variant: "funnel-stages-side-values",
      name: "Side values",
      category: "diagrams",
      palette: "lilac-pop",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "funnel-stages-step-bars",
      family: "funnel-stages",
      variant: "funnel-stages-step-bars",
      name: "Step bars",
      category: "diagrams",
      palette: "midnight-pool",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
