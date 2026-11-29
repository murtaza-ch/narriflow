import type { MotionGraphicFamilyEntry } from "../motion-graphic";

/** One headline number with a label and a change badge. */
export const bigNumber: MotionGraphicFamilyEntry = {
  family: {
    id: "big-number",
    fields: [
      { key: "value", label: "Number", kind: "number", maxChars: 12, default: "2.4M" },
      { key: "label", label: "Label", kind: "text", maxChars: 40, default: "views in 30 days" },
      { key: "change", label: "Change", kind: "text", maxChars: 12, default: "+128%" },
    ],
    fonts: {
      title: { label: "Title font", default: "DM Serif Display" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "background", label: "Background", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#111111" },
      { key: "badge", label: "Badge", default: "#111111" },
      { key: "badgeText", label: "Badge text", default: "#FFFFFF" },
    ],
    defaultDurationSec: 4,
  },
  templates: [
    {
      id: "big-number-classic",
      family: "big-number",
      variant: "classic",
      name: "Big number",
      category: "data",
      keywords: ["stat", "statistic", "metric", "counter", "views", "growth", "kpi"],
      defaults: { centerX: 50, centerY: 50 },
    },
  ],
};
