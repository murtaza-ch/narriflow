import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;
const KEYWORDS = ["chart", "columns", "comparison", "data"];

/** Four labelled results drawn as columns, rows, ranges or contribution steps. */
export const columnChart: MotionGraphicFamilyEntry = {
  family: {
    id: "column-chart",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 40, default: "Weekly results" },
      { key: "unit", label: "Unit", kind: "text", maxChars: 6, default: "%" },
      { key: "bar1Label", label: "Label 1", kind: "text", maxChars: 14, default: "A" },
      { key: "bar1Value", label: "Value 1", kind: "number", maxChars: 12, default: "25" },
      { key: "bar1Compare", label: "Comparison 1", kind: "number", maxChars: 12, default: "" },
      { key: "bar1Extra", label: "Third series 1", kind: "number", maxChars: 12, default: "" },
      { key: "bar2Label", label: "Label 2", kind: "text", maxChars: 14, default: "B" },
      { key: "bar2Value", label: "Value 2", kind: "number", maxChars: 12, default: "45" },
      { key: "bar2Compare", label: "Comparison 2", kind: "number", maxChars: 12, default: "" },
      { key: "bar2Extra", label: "Third series 2", kind: "number", maxChars: 12, default: "" },
      { key: "bar3Label", label: "Label 3", kind: "text", maxChars: 14, default: "C" },
      { key: "bar3Value", label: "Value 3", kind: "number", maxChars: 12, default: "60" },
      { key: "bar3Compare", label: "Comparison 3", kind: "number", maxChars: 12, default: "" },
      { key: "bar3Extra", label: "Third series 3", kind: "number", maxChars: 12, default: "" },
      { key: "bar4Label", label: "Label 4", kind: "text", maxChars: 14, default: "D" },
      { key: "bar4Value", label: "Value 4", kind: "number", maxChars: 12, default: "80" },
      { key: "bar4Compare", label: "Comparison 4", kind: "number", maxChars: 12, default: "" },
      { key: "bar4Extra", label: "Third series 4", kind: "number", maxChars: 12, default: "" },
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
      id: "column-chart-soft-column-chart",
      family: "column-chart",
      variant: "column-chart-soft-column-chart",
      name: "Soft column chart",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "column-chart-stacked-totals",
      family: "column-chart",
      variant: "column-chart-stacked-totals",
      name: "Stacked totals",
      category: "data",
      keywords: KEYWORDS,
      defaults: {
        fields: { bar1Compare: "15", bar2Compare: "20", bar3Compare: "25", bar4Compare: "30", bar1Extra: "10", bar2Extra: "12", bar3Extra: "15", bar4Extra: "18" },
        ...PLACEMENT,
      },
    },
    {
      id: "column-chart-funnel-steps",
      family: "column-chart",
      variant: "column-chart-funnel-steps",
      name: "Funnel steps",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "column-chart-contribution-staircase",
      family: "column-chart",
      variant: "column-chart-contribution-staircase",
      name: "Contribution staircase",
      category: "data",
      keywords: KEYWORDS,
      defaults: {
        fields: { unit: "$", bar1Value: "100", bar2Value: "25", bar3Value: "-15", bar4Value: "110", bar1Label: "Start", bar2Label: "Gain", bar3Label: "Cost", bar4Label: "Total" },
        ...PLACEMENT,
      },
    },
    {
      id: "column-chart-capsule-score-rows",
      family: "column-chart",
      variant: "column-chart-capsule-score-rows",
      name: "Capsule score rows",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "column-chart-growth-sweep",
      family: "column-chart",
      variant: "column-chart-growth-sweep",
      name: "Growth sweep",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "column-chart-left-versus-right",
      family: "column-chart",
      variant: "column-chart-left-versus-right",
      name: "Left versus right",
      category: "data",
      keywords: KEYWORDS,
      defaults: { fields: { bar1Compare: "20", bar2Compare: "30", bar3Compare: "55", bar4Compare: "65" }, ...PLACEMENT },
    },
  ],
};
