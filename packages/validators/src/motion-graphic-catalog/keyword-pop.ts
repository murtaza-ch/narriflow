import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["keyword", "emphasis", "headline", "correction"];
const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;

/** A short phrase and a replacement or context line with a drawn emphasis mark. */
export const keywordPop: MotionGraphicFamilyEntry = {
  family: {
    id: "keyword-pop",
    fields: [
      { key: "word", label: "Key phrase", kind: "text", maxChars: 32, default: "Start here" },
      { key: "replacement", label: "Replacement or context", kind: "text", maxChars: 48, default: "Make one useful thing" },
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
      id: "keyword-pop-sharp-rebuttal",
      family: "keyword-pop",
      variant: "keyword-pop-sharp-rebuttal",
      name: "Sharp rebuttal",
      category: "text",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT, fields: { word: "That is a myth", replacement: "Check the evidence" } },
    },
    {
      id: "keyword-pop-oops-correction",
      family: "keyword-pop",
      variant: "keyword-pop-oops-correction",
      name: "Oops correction",
      category: "text",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT, fields: { word: "Wait for perfect", replacement: "Publish the first draft" } },
    },
    {
      id: "keyword-pop-keyword-lightning",
      family: "keyword-pop",
      variant: "keyword-pop-keyword-lightning",
      name: "Keyword lightning",
      category: "text",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "keyword-pop-handwritten-command",
      family: "keyword-pop",
      variant: "keyword-pop-handwritten-command",
      name: "Handwritten command",
      category: "text",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT, fonts: { title: "Caveat Brush" }, fields: { word: "Go!", replacement: "Make one useful thing" } },
    },
    {
      id: "keyword-pop-marker-spotlight",
      family: "keyword-pop",
      variant: "keyword-pop-marker-spotlight",
      name: "Marker spotlight",
      category: "callouts",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "keyword-pop-double-underline-punch",
      family: "keyword-pop",
      variant: "keyword-pop-double-underline-punch",
      name: "Double underline punch",
      category: "callouts",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "keyword-pop-radiant-keyword",
      family: "keyword-pop",
      variant: "keyword-pop-radiant-keyword",
      name: "Radiant keyword",
      category: "text",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "keyword-pop-crowned-takeaway",
      family: "keyword-pop",
      variant: "keyword-pop-crowned-takeaway",
      name: "Crowned takeaway",
      category: "text",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "keyword-pop-margin-hashtag",
      family: "keyword-pop",
      variant: "keyword-pop-margin-hashtag",
      name: "Margin hashtag",
      category: "text",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
