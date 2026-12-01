import type { MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["quote", "highlight", "author", "takeaway"];
const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;

const template = (id: string, name: string, palette: MotionGraphicPaletteId) => ({
  id,
  family: "quote-type",
  variant: id,
  name,
  category: "text" as const,
  palette,
  keywords: KEYWORDS,
  defaults: { ...PLACEMENT },
});

/** A quote, highlighted phrase and attribution arranged through typographic reveals. */
export const quoteType: MotionGraphicFamilyEntry = {
  family: {
    id: "quote-type",
    fields: [
      { key: "quote", label: "Quote", kind: "multiline", maxChars: 180, default: "Make the first version. Then make it better." },
      { key: "highlight", label: "Highlighted phrase", kind: "text", maxChars: 48, default: "first version" },
      { key: "author", label: "Author", kind: "text", maxChars: 32, default: "Maya Chen" },
      { key: "role", label: "Role or source", kind: "text", maxChars: 40, default: "Creator notes" },
      { key: "avatar", label: "Author portrait", kind: "image", default: "", imageShape: "circle" },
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
    template("quote-type-review-ticket", "Review ticket", "lilac-pop"),
    template("quote-type-quote-rail", "Quote rail", "night-lime"),
    template("quote-type-shadow-endorsement", "Shadow endorsement", "coral-club"),
    template("quote-type-quote-stack", "Quote stack", "mint-studio"),
    template("quote-type-serif-episode-quote", "Serif episode quote", "lilac-pop"),
    template("quote-type-big-word-pull-quote", "Big word pull quote", "night-lime"),
    template("quote-type-coral-marker-quote", "Coral marker quote", "coral-club"),
    template("quote-type-oversized-quote-mark", "Oversized quote mark", "mint-studio"),
    template("quote-type-underline-the-takeaway", "Underline the takeaway", "lilac-pop"),
  ],
};
