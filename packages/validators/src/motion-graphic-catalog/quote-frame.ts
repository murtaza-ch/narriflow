import type { MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["quote", "speech", "thought", "frame"];
const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;

const template = (id: string, name: string, palette: MotionGraphicPaletteId) => ({
  id,
  family: "quote-frame",
  variant: id,
  name,
  category: "text" as const,
  palette,
  keywords: KEYWORDS,
  defaults: { ...PLACEMENT },
});

/** One quote and its attribution inside a drawn frame or speech shape. */
export const quoteFrame: MotionGraphicFamilyEntry = {
  family: {
    id: "quote-frame",
    fields: [
      { key: "quote", label: "Quote", kind: "multiline", maxChars: 180, default: "Make the first version. Then make it better." },
      { key: "author", label: "Author", kind: "text", maxChars: 32, default: "Maya Chen" },
      { key: "role", label: "Role or source", kind: "text", maxChars: 40, default: "Creator notes" },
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
    template("quote-frame-wavy-margin-quote", "Wavy margin quote", "peach-punch"),
    template("quote-frame-offset-reply-paper", "Offset reply paper", "midnight-pool"),
    template("quote-frame-double-quote-frame", "Double quote frame", "lilac-pop"),
    template("quote-frame-quote-punctuation", "Quote punctuation", "night-lime"),
    template("quote-frame-margin-thought", "Margin thought", "peach-punch"),
    template("quote-frame-cloud-quote", "Cloud quote", "midnight-pool"),
    template("quote-frame-big-quote-burst", "Big quote burst", "lilac-pop"),
    template("quote-frame-quote-capsule", "Quote capsule", "night-lime"),
  ],
};
