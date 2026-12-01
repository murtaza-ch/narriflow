import type { MotionGraphicFamilyEntry } from "../motion-graphic";

/** One concise fact, tip or warning with a small source or context line. */
export const factTip: MotionGraphicFamilyEntry = {
  family: {
    id: "fact-tip",
    fields: [
      { key: "eyebrow", label: "Eyebrow", kind: "text", maxChars: 24, default: "Did you know?" },
      { key: "body", label: "Message", kind: "multiline", maxChars: 140, default: "A clear promise gives your hook a direction." },
      { key: "source", label: "Source or context", kind: "text", maxChars: 56, default: "Try it on your next clip" },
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
      id: "fact-tip-one-useful-fact",
      family: "fact-tip",
      variant: "fact-tip-one-useful-fact",
      name: "One useful fact",
      category: "callouts",
      palette: "peach-punch",
      keywords: ["fact", "tip", "warning", "lesson"],
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "fact-tip-did-you-know-note",
      family: "fact-tip",
      variant: "fact-tip-did-you-know-note",
      name: "Did you know note",
      category: "callouts",
      palette: "midnight-pool",
      keywords: ["fact", "tip", "warning", "lesson"],
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "fact-tip-pen-check-tip",
      family: "fact-tip",
      variant: "fact-tip-pen-check-tip",
      name: "Pen check tip",
      category: "callouts",
      palette: "lilac-pop",
      keywords: ["fact", "tip", "warning", "lesson"],
      defaults: {
        fields: { eyebrow: "Tip", body: "Lead with one useful promise.", source: "Try it in the first sentence" },
        centerX: 50,
        centerY: 50,
        scale: 1,
      },
    },
    {
      id: "fact-tip-caution-triangle",
      family: "fact-tip",
      variant: "fact-tip-caution-triangle",
      name: "Caution triangle",
      category: "callouts",
      palette: "night-lime",
      keywords: ["fact", "tip", "warning", "lesson"],
      defaults: {
        fields: { eyebrow: "Warning", body: "A long introduction can hide the useful part.", source: "Show the payoff early" },
        centerX: 50,
        centerY: 50,
        scale: 1,
      },
    },
  ],
};
