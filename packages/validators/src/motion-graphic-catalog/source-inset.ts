import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["source", "screenshot", "evidence", "image", "credit", "proof"];

const template = (id: string, name: string, palette: MotionGraphicPaletteId): GraphicTemplateSpec => ({
  id,
  family: "source-inset",
  variant: id,
  name,
  category: "proof",
  palette,
  keywords: KEYWORDS,
  defaults: { centerX: 50, centerY: 38, scale: 1 },
});

/** An uploaded still (screenshot, photo, chart) with its credit and a line saying what to notice. */
export const sourceInset: MotionGraphicFamilyEntry = {
  family: {
    id: "source-inset",
    fields: [
      { key: "image", label: "Image", kind: "image", default: "", imageShape: "landscape" },
      { key: "note", label: "What to notice", kind: "multiline", maxChars: 100, default: "Look at the drop after week two." },
      { key: "credit", label: "Credit", kind: "text", maxChars: 48, default: "Source: company report" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#171717" },
      { key: "accent", label: "Accent", default: "#0EA5E9" },
    ],
    defaultDurationSec: 5,
  },
  templates: [
    template("source-inset-captioned-still", "Captioned still", "night-lime"),
    template("source-inset-side-note", "Side note", "coral-club"),
    template("source-inset-exhibit-tag", "Exhibit tag", "lilac-pop"),
  ],
};
