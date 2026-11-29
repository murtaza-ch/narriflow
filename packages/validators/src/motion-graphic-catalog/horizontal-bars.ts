import type { MotionGraphicFamilyEntry } from "../motion-graphic";

/** Three labelled horizontal value bars on a common scale. */
export const horizontalBars: MotionGraphicFamilyEntry = {
  family: {
    id: "horizontal-bars",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 40, default: "Average watch time" },
      { key: "unit", label: "Unit", kind: "text", maxChars: 6, default: "s" },
      { key: "bar1Label", label: "Bar label 1", kind: "text", maxChars: 18, default: "Hook A" },
      { key: "bar1Value", label: "Bar value 1", kind: "number", maxChars: 12, default: "3.1" },
      { key: "bar2Label", label: "Bar label 2", kind: "text", maxChars: 18, default: "Hook B" },
      { key: "bar2Value", label: "Bar value 2", kind: "number", maxChars: 12, default: "7.8" },
      { key: "bar3Label", label: "Bar label 3", kind: "text", maxChars: 18, default: "Hook C" },
      { key: "bar3Value", label: "Bar value 3", kind: "number", maxChars: 12, default: "12.4" },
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
      id: "bar-chart-classic",
      family: "horizontal-bars",
      variant: "bar-chart-classic",
      name: "Bar chart",
      category: "data",
      keywords: ["bars", "compare", "chart", "watch time"],
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "horizontal-bars-label-first-bars",
      family: "horizontal-bars",
      variant: "horizontal-bars-label-first-bars",
      name: "Label-first bars",
      category: "data",
      keywords: ["bars", "compare", "chart", "watch time"],
      defaults: {
        fields: { title: "Average watch time", unit: "s", bar1Label: "Hook A", bar1Value: "3.1", bar2Label: "Hook B", bar2Value: "7.8", bar3Label: "Hook C", bar3Value: "12.4" },
        centerX: 50,
        centerY: 50,
        scale: 1,
      },
    },
  ],
};
