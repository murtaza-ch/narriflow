import type { MotionGraphicFamilyEntry } from "../motion-graphic";

/** A big numeric result with a label and a compact change tag. */
export const metricCard: MotionGraphicFamilyEntry = {
  family: {
    id: "metric-card",
    fields: [
      { key: "value", label: "Value", kind: "number", maxChars: 16, default: "2.4" },
      { key: "prefix", label: "Prefix", kind: "text", maxChars: 4, default: "" },
      { key: "suffix", label: "Suffix", kind: "text", maxChars: 6, default: "M" },
      { key: "label", label: "Label", kind: "text", maxChars: 48, default: "views in 30 days" },
      { key: "change", label: "Change", kind: "text", maxChars: 16, default: "+128%" },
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
      id: "big-number-classic",
      family: "metric-card",
      variant: "big-number-classic",
      name: "Big number",
      category: "data",
      palette: "paper-noir",
      keywords: ["number", "stat", "count", "result"],
      defaults: {
        fields: { value: "2.4", suffix: "M", label: "views in 30 days", change: "+128%" },
        fonts: { title: "DM Serif Display", body: "Inter" },
        // OpusClip's Big number: a black change badge on the white card.
        colours: { panel: "#FFFFFF", text: "#111111", accent: "#111111" },
        centerX: 50,
        centerY: 50,
        scale: 1,
      },
    },
    {
      id: "number-pill-outline",
      family: "metric-card",
      variant: "number-pill-outline",
      name: "Number pill",
      category: "data",
      palette: "signal-red",
      keywords: ["number", "stat", "count", "result"],
      defaults: {
        fields: { value: "87", prefix: "$", suffix: "M", label: "Annual revenue", change: "+24%" },
        colours: { accent: "#B91C1C" },
        centerX: 50,
        centerY: 50,
        scale: 1,
      },
    },
    {
      id: "metric-card-rolling-digit-ticket",
      family: "metric-card",
      variant: "metric-card-rolling-digit-ticket",
      name: "Rolling digit ticket",
      category: "data",
      palette: "peach-punch",
      keywords: ["number", "stat", "count", "result"],
      defaults: {
        fields: { value: "128", suffix: "", label: "Clips published", change: "+28" },
        centerX: 50,
        centerY: 50,
        scale: 1,
      },
    },
  ],
};
