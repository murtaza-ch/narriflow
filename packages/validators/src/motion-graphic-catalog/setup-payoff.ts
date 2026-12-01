import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["hook", "setup", "payoff", "reveal", "intro", "story", "title"];

const template = (id: string, name: string, palette: MotionGraphicPaletteId): GraphicTemplateSpec => ({
  id,
  family: "setup-payoff",
  variant: id,
  name,
  category: "titles",
  palette,
  keywords: KEYWORDS,
  defaults: { centerX: 50, centerY: 30, scale: 1 },
});

/** A two-beat hook: the setup line, then the payoff on a second beat (families-2.md §51). */
export const setupPayoff: MotionGraphicFamilyEntry = {
  family: {
    id: "setup-payoff",
    fields: [
      { key: "setup", label: "Setup", kind: "multiline", maxChars: 80, default: "I posted every day for a year" },
      { key: "payoff", label: "Payoff", kind: "multiline", maxChars: 80, default: "Here's what actually grew" },
      { key: "tag", label: "Tag", kind: "text", maxChars: 18, default: "" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#111827" },
      { key: "text", label: "Text", default: "#FFFFFF" },
      { key: "accent", label: "Accent", default: "#FACC15" },
    ],
    defaultDurationSec: 4,
  },
  templates: [
    template("setup-payoff-arrow-drop", "Arrow drop", "paper-noir"),
    template("setup-payoff-cover-wipe", "Cover wipe", "night-lime"),
    template("setup-payoff-strike-swap", "Strike swap", "peach-punch"),
    template("setup-payoff-split-pair", "Split pair", "lilac-pop"),
  ],
};
