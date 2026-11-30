import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["share", "donut", "allocation", "budget"];
const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;

/** Three labelled shares drawn as sectors, nested arcs or budget bands. */
export const shareChart: MotionGraphicFamilyEntry = {
  family: {
    id: "share-chart",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 40, default: "Where effort goes" },
      { key: "share1Label", label: "Share label 1", kind: "text", maxChars: 20, default: "Create" },
      { key: "share1Value", label: "Share value 1", kind: "number", maxChars: 12, default: "50" },
      { key: "share2Label", label: "Share label 2", kind: "text", maxChars: 20, default: "Edit" },
      { key: "share2Value", label: "Share value 2", kind: "number", maxChars: 12, default: "30" },
      { key: "share3Label", label: "Share label 3", kind: "text", maxChars: 20, default: "Share" },
      { key: "share3Value", label: "Share value 3", kind: "number", maxChars: 12, default: "20" },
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
      id: "share-chart-open-donut-summary",
      family: "share-chart",
      variant: "share-chart-open-donut-summary",
      name: "Open donut summary",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "share-chart-pie-with-one-answer",
      family: "share-chart",
      variant: "share-chart-pie-with-one-answer",
      name: "Pie with one answer",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "share-chart-slice-pulled-out",
      family: "share-chart",
      variant: "share-chart-slice-pulled-out",
      name: "Slice pulled out",
      category: "data",
      keywords: KEYWORDS,
      defaults: { fields: { share1Value: "60", share2Value: "25", share3Value: "15" }, ...PLACEMENT },
    },
    {
      id: "share-chart-nested-share-tracks",
      family: "share-chart",
      variant: "share-chart-nested-share-tracks",
      name: "Nested share tracks",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "share-chart-circular-process",
      family: "share-chart",
      variant: "share-chart-circular-process",
      name: "Circular process",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "share-chart-two-shares-one-whole",
      family: "share-chart",
      variant: "share-chart-two-shares-one-whole",
      name: "Two shares, one whole",
      category: "data",
      keywords: KEYWORDS,
      defaults: { fields: { share1Label: "New viewers", share1Value: "64", share2Label: "Returning", share2Value: "36", share3Label: "", share3Value: "" }, ...PLACEMENT },
    },
    {
      id: "share-chart-where-the-budget-goes",
      family: "share-chart",
      variant: "share-chart-where-the-budget-goes",
      name: "Where the budget goes",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
