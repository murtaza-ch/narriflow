import type { MotionGraphicFamilyEntry } from "../motion-graphic";

/** Two vertical values compared from the same baseline. */
export const duoColumns: MotionGraphicFamilyEntry = {
  family: {
    id: "duo-columns",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 40, default: "Your audience" },
      { key: "unit", label: "Unit", kind: "text", maxChars: 6, default: "%" },
      { key: "bar1Label", label: "Bar label 1", kind: "text", maxChars: 24, default: "New viewers" },
      { key: "bar1Value", label: "Bar value 1", kind: "number", maxChars: 12, default: "64" },
      { key: "bar2Label", label: "Bar label 2", kind: "text", maxChars: 24, default: "Returning" },
      { key: "bar2Value", label: "Bar value 2", kind: "number", maxChars: 12, default: "36" },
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
      id: "duo-bar-chart-classic",
      family: "duo-columns",
      variant: "duo-bar-chart-classic",
      name: "Duo bar chart",
      category: "data",
      keywords: ["audience", "compare", "columns", "split"],
      defaults: { colours: { panel: "#404040", text: "#FFFFFF", accent: "#FFFFFF" }, centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "duo-columns-two-bars-one-answer",
      family: "duo-columns",
      variant: "duo-columns-two-bars-one-answer",
      name: "Two bars, one answer",
      category: "data",
      keywords: ["audience", "compare", "columns", "split"],
      defaults: {
        fields: { title: "One test, two results", unit: "%", bar1Label: "Before", bar1Value: "36", bar2Label: "After", bar2Value: "64" },
        centerX: 50,
        centerY: 50,
        scale: 1,
      },
    },
  ],
};
