import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["topic", "context", "ribbon", "strip", "segment", "label", "now discussing"];

const template = (id: string, name: string, palette: MotionGraphicPaletteId): GraphicTemplateSpec => ({
  id,
  family: "context-ribbon",
  variant: id,
  name,
  category: "titles",
  palette,
  keywords: KEYWORDS,
  defaults: { centerX: 50, centerY: 12, scale: 1 },
});

/** A small topic strip that can stay on screen through a clip (families-2.md §52). */
export const contextRibbon: MotionGraphicFamilyEntry = {
  family: {
    id: "context-ribbon",
    fields: [
      { key: "label", label: "Label", kind: "text", maxChars: 16, default: "Topic" },
      { key: "topic", label: "Topic", kind: "text", maxChars: 48, default: "Pricing your first product" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#171717" },
      { key: "accent", label: "Accent", default: "#2563EB" },
    ],
    defaultDurationSec: 8,
  },
  templates: [
    template("context-ribbon-label-split", "Label split", "lemon-ink"),
    template("context-ribbon-dot-pill", "Live dot pill", "midnight-pool"),
    template("context-ribbon-folded-tab", "Folded tab", "lilac-pop"),
  ],
};
