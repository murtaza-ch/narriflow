import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["source", "citation", "claim", "news", "reference", "publisher", "commentary"];

const template = (id: string, name: string, palette: MotionGraphicPaletteId): GraphicTemplateSpec => ({
  id,
  family: "source-citation",
  variant: id,
  name,
  category: "proof",
  palette,
  keywords: KEYWORDS,
  defaults: { centerX: 50, centerY: 70, scale: 1 },
});

/** A claim with its publisher and date, for commentary and news clips (families-2.md §53). */
export const sourceCitation: MotionGraphicFamilyEntry = {
  family: {
    id: "source-citation",
    fields: [
      { key: "claim", label: "Claim", kind: "multiline", maxChars: 140, default: "Short videos under 30 seconds get finished more often." },
      { key: "publisher", label: "Source", kind: "text", maxChars: 40, default: "Creator Report" },
      { key: "date", label: "Date", kind: "text", maxChars: 20, default: "Mar 2026" },
      { key: "detail", label: "Detail", kind: "text", maxChars: 32, default: "" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#171717" },
      { key: "accent", label: "Accent", default: "#DC2626" },
    ],
    defaultDurationSec: 5,
  },
  templates: [
    template("source-citation-footnote-card", "Footnote card", "mint-studio"),
    template("source-citation-headline-clip", "Headline clip", "peach-punch"),
    template("source-citation-source-chip", "Source chip", "plum-electric"),
    template("source-citation-quote-rail", "Cited quote rail", "sunflower"),
  ],
};
