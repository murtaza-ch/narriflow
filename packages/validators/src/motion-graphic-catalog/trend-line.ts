import type { MotionGraphicFamilyEntry } from "../motion-graphic";

/** Five connected values reveal a trend with an endpoint summary. */
export const trendLine: MotionGraphicFamilyEntry = {
  family: {
    id: "trend-line",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 40, default: "Views this week" },
      { key: "unit", label: "Unit", kind: "text", maxChars: 6, default: "K" },
      { key: "summary", label: "Summary", kind: "text", maxChars: 32, default: "+48% this week" },
      { key: "point1Label", label: "Point label 1", kind: "text", maxChars: 12, default: "Mon" },
      { key: "point1Value", label: "Point value 1", kind: "number", maxChars: 12, default: "12" },
      { key: "point2Label", label: "Point label 2", kind: "text", maxChars: 12, default: "Tue" },
      { key: "point2Value", label: "Point value 2", kind: "number", maxChars: 12, default: "18" },
      { key: "point3Label", label: "Point label 3", kind: "text", maxChars: 12, default: "Wed" },
      { key: "point3Value", label: "Point value 3", kind: "number", maxChars: 12, default: "16" },
      { key: "point4Label", label: "Point label 4", kind: "text", maxChars: 12, default: "Thu" },
      { key: "point4Value", label: "Point value 4", kind: "number", maxChars: 12, default: "27" },
      { key: "point5Label", label: "Point label 5", kind: "text", maxChars: 12, default: "Fri" },
      { key: "point5Value", label: "Point value 5", kind: "number", maxChars: 12, default: "32" },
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
      id: "trend-line-classic",
      family: "trend-line",
      variant: "trend-line-classic",
      name: "Trend line",
      category: "data",
      keywords: ["trend", "growth", "line", "history"],
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "trend-line-point-by-point",
      family: "trend-line",
      variant: "trend-line-point-by-point",
      name: "Point by point",
      category: "data",
      keywords: ["trend", "growth", "line", "history"],
      defaults: {
        fields: { title: "Five useful steps", summary: "Keep improving", unit: "", point1Label: "Start", point2Label: "Try", point3Label: "Edit", point4Label: "Share", point5Label: "Learn" },
        centerX: 50,
        centerY: 50,
        scale: 1,
      },
    },
  ],
};
