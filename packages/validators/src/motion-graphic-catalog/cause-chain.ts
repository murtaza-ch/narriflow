import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["cause", "effect", "because", "chain", "result", "diagram"];
const PLACEMENT = { centerX: 50, centerY: 45, scale: 1 } as const;

/** Cause → mechanism → outcome (families-2.md §63). */
export const causeChain: MotionGraphicFamilyEntry = {
  family: {
    id: "cause-chain",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 40, default: "" },
      { key: "cause", label: "Cause", kind: "text", maxChars: 24, default: "Clear hook" },
      { key: "mechanism", label: "Because", kind: "text", maxChars: 24, default: "People stay" },
      { key: "outcome", label: "Result", kind: "text", maxChars: 24, default: "More reach" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#111827" },
      { key: "accent", label: "Accent", default: "#3B82F6" },
      { key: "secondary", label: "Secondary", default: "#F472B6" },
    ],
    defaultDurationSec: 6,
  },
  templates: [
    {
      id: "cause-chain-arrow-row",
      family: "cause-chain",
      variant: "cause-chain-arrow-row",
      name: "Arrow row",
      category: "diagrams",
      palette: "paper-noir",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "cause-chain-vertical-steps",
      family: "cause-chain",
      variant: "cause-chain-vertical-steps",
      name: "Vertical chain",
      category: "diagrams",
      palette: "night-lime",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "cause-chain-chevrons",
      family: "cause-chain",
      variant: "cause-chain-chevrons",
      name: "Chevron chain",
      category: "diagrams",
      palette: "peach-punch",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
