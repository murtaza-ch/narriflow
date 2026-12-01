import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["document", "excerpt", "passage", "highlight", "quote", "paper", "source"];

const template = (id: string, name: string, palette: MotionGraphicPaletteId): GraphicTemplateSpec => ({
  id,
  family: "document-excerpt",
  variant: id,
  name,
  category: "proof",
  palette,
  keywords: KEYWORDS,
  defaults: { centerX: 50, centerY: 50, scale: 1 },
});

/** A short typed passage with an optional highlighted phrase and its source (families-2.md §54). */
export const documentExcerpt: MotionGraphicFamilyEntry = {
  family: {
    id: "document-excerpt",
    fields: [
      {
        key: "excerpt",
        label: "Excerpt",
        kind: "multiline",
        maxChars: 240,
        default: "Viewers decided within the first three seconds whether to keep watching, and most of them left before the topic was named.",
      },
      { key: "highlight", label: "Highlight phrase", kind: "text", maxChars: 60, default: "first three seconds" },
      { key: "source", label: "Source", kind: "text", maxChars: 48, default: "Attention study, p. 14" },
      { key: "date", label: "Date", kind: "text", maxChars: 20, default: "" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFDF7" },
      { key: "text", label: "Text", default: "#1F2937" },
      { key: "accent", label: "Accent", default: "#FDE047" },
    ],
    defaultDurationSec: 6,
  },
  templates: [
    template("document-excerpt-marked-page", "Marked page", "peach-punch"),
    template("document-excerpt-bracket-passage", "Bracket passage", "midnight-pool"),
    template("document-excerpt-torn-note", "Torn note", "lilac-pop"),
  ],
};
