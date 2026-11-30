import type { MotionGraphicFamilyEntry } from "../motion-graphic";

/** One proportion fills a vertical or horizontal track. */
export const singleProgress: MotionGraphicFamilyEntry = {
  family: {
    id: "single-progress",
    fields: [
      { key: "value", label: "Percent", kind: "number", maxChars: 16, default: "57" },
      { key: "label", label: "Label", kind: "text", maxChars: 48, default: "Watched to the end" },
      { key: "detail", label: "Detail", kind: "text", maxChars: 28, default: "of viewers" },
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
      id: "percent-bar-vertical",
      family: "single-progress",
      variant: "percent-bar-vertical",
      name: "Percent bar",
      category: "data",
      keywords: ["percent", "completion", "progress", "retention"],
      defaults: { colours: { panel: "#404040", text: "#FFFFFF", accent: "#FFFFFF" }, centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "single-progress-endpoint-tag",
      family: "single-progress",
      variant: "single-progress-endpoint-tag",
      name: "Endpoint tag",
      category: "data",
      keywords: ["percent", "completion", "progress", "retention"],
      defaults: { fields: { value: "70", label: "Your weekly goal", detail: "Keep going" }, centerX: 50, centerY: 50, scale: 1 },
    },
  ],
};
