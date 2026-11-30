import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;
const KEYWORDS = ["review", "receipt", "customer", "note"];

/** A compact review as a note, receipt or desktop window with a heading and metadata. */
export const reviewReceipt: MotionGraphicFamilyEntry = {
  family: {
    id: "review-receipt",
    fields: [
      { key: "heading", label: "Review title", kind: "text", maxChars: 36, default: "Worth the time" },
      { key: "quote", label: "Review", kind: "multiline", maxChars: 160, default: "Clear advice I could use straight away." },
      { key: "author", label: "Author", kind: "text", maxChars: 32, default: "Jordan Lee" },
      { key: "meta", label: "Metadata", kind: "text", maxChars: 40, default: "Verified customer · Today" },
      { key: "rating", label: "Rating out of 5", kind: "number", maxChars: 5, default: "5", outOf: 5 },
      { key: "avatar", label: "Reviewer avatar", kind: "image", default: "", imageShape: "rounded" },
    ],
    fonts: {
      title: { label: "Title font", default: "DM Serif Display" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#171717" },
      { key: "accent", label: "Accent", default: "#3B82F6" },
    ],
    defaultDurationSec: 6,
  },
  templates: [
    {
      id: "review-receipt-sunny-review-slab",
      family: "review-receipt",
      variant: "review-receipt-sunny-review-slab",
      name: "Sunny review slab",
      category: "proof",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "review-receipt-desktop-review-note",
      family: "review-receipt",
      variant: "review-receipt-desktop-review-note",
      name: "Desktop review note",
      category: "proof",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "review-receipt-local-business-review",
      family: "review-receipt",
      variant: "review-receipt-local-business-review",
      name: "Local business review",
      category: "proof",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "review-receipt-compact-review-receipt",
      family: "review-receipt",
      variant: "review-receipt-compact-review-receipt",
      name: "Compact review receipt",
      category: "proof",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
