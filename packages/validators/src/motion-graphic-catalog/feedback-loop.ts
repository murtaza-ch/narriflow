import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["loop", "cycle", "flywheel", "process", "feedback", "diagram"];
const PLACEMENT = { centerX: 50, centerY: 45, scale: 1 } as const;

/** Three stages where the last feeds back into the first (families-2.md §60). */
export const feedbackLoop: MotionGraphicFamilyEntry = {
  family: {
    id: "feedback-loop",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 40, default: "" },
      { key: "step1", label: "Stage 1", kind: "text", maxChars: 24, default: "Post" },
      { key: "step2", label: "Stage 2", kind: "text", maxChars: 24, default: "Learn" },
      { key: "step3", label: "Stage 3", kind: "text", maxChars: 24, default: "Improve" },
      { key: "center", label: "Centre", kind: "text", maxChars: 20, default: "" },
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
      id: "feedback-loop-circle-arrows",
      family: "feedback-loop",
      variant: "feedback-loop-circle-arrows",
      name: "Circle arrows",
      category: "diagrams",
      palette: "midnight-pool",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "feedback-loop-triangle-cycle",
      family: "feedback-loop",
      variant: "feedback-loop-triangle-cycle",
      name: "Triangle cycle",
      category: "diagrams",
      palette: "lilac-pop",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "feedback-loop-flywheel",
      family: "feedback-loop",
      variant: "feedback-loop-flywheel",
      name: "Flywheel",
      category: "diagrams",
      palette: "peach-punch",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
