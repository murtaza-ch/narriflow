import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;
const KEYWORDS = ["trend", "area", "growth", "series"];

/** Five-point trends drawn as paired lines, an area, peaks or a sparkline. */
export const areaTrend: MotionGraphicFamilyEntry = {
  family: {
    id: "area-trend",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 40, default: "Growth over time" },
      { key: "unit", label: "Unit", kind: "text", maxChars: 6, default: "K" },
      { key: "summary", label: "Summary", kind: "text", maxChars: 24, default: "+32%" },
      { key: "point1Label", label: "Point label 1", kind: "text", maxChars: 12, default: "W1" },
      { key: "point1Value", label: "Primary value 1", kind: "number", maxChars: 12, default: "12" },
      { key: "point1Compare", label: "Comparison value 1", kind: "number", maxChars: 12, default: "" },
      { key: "point2Label", label: "Point label 2", kind: "text", maxChars: 12, default: "W2" },
      { key: "point2Value", label: "Primary value 2", kind: "number", maxChars: 12, default: "20" },
      { key: "point2Compare", label: "Comparison value 2", kind: "number", maxChars: 12, default: "" },
      { key: "point3Label", label: "Point label 3", kind: "text", maxChars: 12, default: "W3" },
      { key: "point3Value", label: "Primary value 3", kind: "number", maxChars: 12, default: "18" },
      { key: "point3Compare", label: "Comparison value 3", kind: "number", maxChars: 12, default: "" },
      { key: "point4Label", label: "Point label 4", kind: "text", maxChars: 12, default: "W4" },
      { key: "point4Value", label: "Primary value 4", kind: "number", maxChars: 12, default: "32" },
      { key: "point4Compare", label: "Comparison value 4", kind: "number", maxChars: 12, default: "" },
      { key: "point5Label", label: "Point label 5", kind: "text", maxChars: 12, default: "W5" },
      { key: "point5Value", label: "Primary value 5", kind: "number", maxChars: 12, default: "48" },
      { key: "point5Compare", label: "Comparison value 5", kind: "number", maxChars: 12, default: "" },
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
      id: "area-trend-crossing-trends",
      family: "area-trend",
      variant: "area-trend-crossing-trends",
      name: "Crossing trends",
      category: "data",
      keywords: KEYWORDS,
      defaults: { fields: { point1Compare: "38", point2Compare: "32", point3Compare: "30", point4Compare: "27", point5Compare: "20" }, ...PLACEMENT },
    },
    {
      id: "area-trend-area-under-the-story",
      family: "area-trend",
      variant: "area-trend-area-under-the-story",
      name: "Area under the story",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "area-trend-peak-sequence",
      family: "area-trend",
      variant: "area-trend-peak-sequence",
      name: "Peak sequence",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "area-trend-sparkline-result",
      family: "area-trend",
      variant: "area-trend-sparkline-result",
      name: "Sparkline result",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
