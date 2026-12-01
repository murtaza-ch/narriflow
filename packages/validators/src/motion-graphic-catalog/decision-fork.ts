import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["decision", "fork", "branch", "flowchart", "if", "diagram"];
const PLACEMENT = { centerX: 50, centerY: 45, scale: 1 } as const;

/** One condition that branches into two outcomes (families-2.md §59). */
export const decisionFork: MotionGraphicFamilyEntry = {
  family: {
    id: "decision-fork",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 40, default: "" },
      { key: "question", label: "Condition", kind: "text", maxChars: 32, default: "Paid monthly?" },
      { key: "yesLabel", label: "Branch 1 label", kind: "text", maxChars: 12, default: "Yes" },
      { key: "yesOutcome", label: "Branch 1 outcome", kind: "text", maxChars: 32, default: "Budget weekly" },
      { key: "noLabel", label: "Branch 2 label", kind: "text", maxChars: 12, default: "No" },
      { key: "noOutcome", label: "Branch 2 outcome", kind: "text", maxChars: 32, default: "Budget per project" },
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
      id: "decision-fork-split-down",
      family: "decision-fork",
      variant: "decision-fork-split-down",
      name: "Split down",
      category: "diagrams",
      palette: "mint-studio",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "decision-fork-diamond-node",
      family: "decision-fork",
      variant: "decision-fork-diamond-node",
      name: "Diamond node",
      category: "diagrams",
      palette: "plum-electric",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "decision-fork-path-taken",
      family: "decision-fork",
      variant: "decision-fork-path-taken",
      name: "Path taken",
      category: "diagrams",
      palette: "peach-punch",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
