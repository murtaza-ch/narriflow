import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;
const KEYWORDS = ["photo", "carousel", "story", "sequence"];

/** Three uploaded photos sequenced through fixed rounded image windows. */
export const imageSequence: MotionGraphicFamilyEntry = {
  family: {
    id: "image-sequence",
    fields: [
      { key: "photo1", label: "Photo 1", kind: "image", default: "", imageShape: "landscape" },
      { key: "photo2", label: "Photo 2", kind: "image", default: "", imageShape: "landscape" },
      { key: "photo3", label: "Photo 3", kind: "image", default: "", imageShape: "landscape" },
      { key: "caption1", label: "Caption 1", kind: "text", maxChars: 36, default: "Start with the idea" },
      { key: "caption2", label: "Caption 2", kind: "text", maxChars: 36, default: "Make the first version" },
      { key: "caption3", label: "Caption 3", kind: "text", maxChars: 36, default: "Share what you learn" },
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
    defaultDurationSec: 5,
  },
  templates: [
    {
      id: "image-carousel-classic",
      family: "image-sequence",
      variant: "image-carousel-classic",
      name: "Image carousel",
      category: "promo",
      palette: "lemon-ink",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "card-swap-classic",
      family: "image-sequence",
      variant: "card-swap-classic",
      name: "Card swap",
      category: "promo",
      palette: "lilac-pop",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "image-story-classic",
      family: "image-sequence",
      variant: "image-story-classic",
      name: "Image story",
      category: "promo",
      palette: "midnight-pool",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "fast-cut-classic",
      family: "image-sequence",
      variant: "fast-cut-classic",
      name: "Fast cut",
      category: "promo",
      palette: "mint-studio",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
