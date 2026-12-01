import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["before", "after", "comparison", "result", "evidence", "image"];

const template = (id: string, name: string, palette: MotionGraphicPaletteId): GraphicTemplateSpec => ({
  id,
  family: "before-after-exhibit",
  variant: id,
  name,
  category: "proof",
  palette,
  keywords: KEYWORDS,
  defaults: { centerX: 50, centerY: 40, scale: 1 },
});

/** Two uploaded stills side by side with labels and a one-line verdict. */
export const beforeAfterExhibit: MotionGraphicFamilyEntry = {
  family: {
    id: "before-after-exhibit",
    fields: [
      { key: "beforeImage", label: "Before image", kind: "image", default: "", imageShape: "rounded" },
      { key: "afterImage", label: "After image", kind: "image", default: "", imageShape: "rounded" },
      { key: "beforeLabel", label: "Before label", kind: "text", maxChars: 20, default: "Before" },
      { key: "afterLabel", label: "After label", kind: "text", maxChars: 20, default: "After" },
      { key: "verdict", label: "Verdict", kind: "text", maxChars: 60, default: "Same budget, twice the views" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#171717" },
      { key: "accent", label: "Accent", default: "#22C55E" },
    ],
    defaultDurationSec: 5,
  },
  templates: [
    template("before-after-exhibit-side-by-side", "Side by side", "midnight-pool"),
    template("before-after-exhibit-stacked", "Stacked pair", "sunflower"),
    template("before-after-exhibit-versus-split", "Versus split", "peach-punch"),
  ],
};
