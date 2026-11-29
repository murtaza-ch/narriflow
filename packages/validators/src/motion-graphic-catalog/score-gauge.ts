import type { MotionGraphicFamilyEntry } from "../motion-graphic";

/** A single score on a swept dial with a readable verdict. */
export const scoreGauge: MotionGraphicFamilyEntry = {
  family: {
    id: "score-gauge",
    fields: [
      { key: "value", label: "Score", kind: "number", maxChars: 16, default: "86" },
      { key: "maximum", label: "Maximum", kind: "number", maxChars: 16, default: "100" },
      { key: "label", label: "Label", kind: "text", maxChars: 32, default: "Hook score" },
      { key: "detail", label: "Verdict", kind: "text", maxChars: 48, default: "Top 5% this week" },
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
      id: "gauge-needle",
      family: "score-gauge",
      variant: "gauge-needle",
      name: "Gauge",
      category: "data",
      keywords: ["score", "needle", "dial", "hook"],
      defaults: { colours: { accent: "#FACC15" }, centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "score-gauge-half-wheel-score",
      family: "score-gauge",
      variant: "score-gauge-half-wheel-score",
      name: "Half-wheel score",
      category: "data",
      keywords: ["score", "needle", "dial", "hook"],
      defaults: { fields: { value: "86", maximum: "100", label: "Hook score", detail: "A strong start" }, centerX: 50, centerY: 50, scale: 1 },
    },
  ],
};
