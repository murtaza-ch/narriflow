import type { MotionGraphicFamilyEntry } from "../motion-graphic";

/** Single or paired progress values on rings, wedges or discrete dial marks. */
export const radialScore: MotionGraphicFamilyEntry = {
  family: {
    id: "radial-score",
    fields: [
      { key: "value", label: "Score", kind: "number", maxChars: 16, default: "72" },
      { key: "label", label: "Label", kind: "text", maxChars: 32, default: "Progress" },
      { key: "comparisonValue", label: "Comparison score", kind: "number", maxChars: 12, default: "" },
      { key: "comparisonLabel", label: "Comparison label", kind: "text", maxChars: 24, default: "" },
      { key: "detail", label: "Context", kind: "text", maxChars: 40, default: "Your weekly goal" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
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
      id: "radial-score-goal-checkpoint",
      family: "radial-score",
      variant: "radial-score-goal-checkpoint",
      name: "Goal checkpoint",
      category: "data",
      palette: "mint-studio",
      keywords: ["ring", "score", "dial", "goal"],
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "radial-score-halo-percentage",
      family: "radial-score",
      variant: "radial-score-halo-percentage",
      name: "Halo percentage",
      category: "data",
      palette: "plum-electric",
      keywords: ["ring", "score", "dial", "goal"],
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "radial-score-nested-targets",
      family: "radial-score",
      variant: "radial-score-nested-targets",
      name: "Nested targets",
      category: "data",
      palette: "peach-punch",
      keywords: ["ring", "score", "dial", "goal"],
      defaults: { fields: { value: "72", label: "Weekly goal", comparisonValue: "48", comparisonLabel: "Last week" }, centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "radial-score-twin-arc-comparison",
      family: "radial-score",
      variant: "radial-score-twin-arc-comparison",
      name: "Twin arc comparison",
      category: "data",
      palette: "sunflower",
      keywords: ["ring", "score", "dial", "goal"],
      defaults: { fields: { value: "64", label: "Version A", comparisonValue: "36", comparisonLabel: "Version B" }, centerX: 50, centerY: 50, scale: 1 },
    },
  ],
};
