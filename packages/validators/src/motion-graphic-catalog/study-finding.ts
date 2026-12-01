import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["study", "finding", "research", "result", "statistic", "sample", "source"];

const template = (id: string, name: string, palette: MotionGraphicPaletteId): GraphicTemplateSpec => ({
  id,
  family: "study-finding",
  variant: id,
  name,
  category: "proof",
  palette,
  keywords: KEYWORDS,
  defaults: { centerX: 50, centerY: 50, scale: 1 },
});

/** One authored result with its sample and source (families-2.md §57). */
export const studyFinding: MotionGraphicFamilyEntry = {
  family: {
    id: "study-finding",
    fields: [
      { key: "result", label: "Result", kind: "text", maxChars: 12, default: "62%" },
      { key: "finding", label: "Finding", kind: "multiline", maxChars: 120, default: "of viewers watched to the end when the hook named the payoff" },
      { key: "sample", label: "Sample", kind: "text", maxChars: 40, default: "1,200 short clips" },
      { key: "source", label: "Source", kind: "text", maxChars: 48, default: "Narrative test, 2026" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#171717" },
      { key: "accent", label: "Accent", default: "#7C3AED" },
    ],
    defaultDurationSec: 5,
  },
  templates: [
    template("study-finding-big-result", "Big result", "paper-noir"),
    template("study-finding-lab-card", "Lab card", "night-lime"),
    template("study-finding-bracket-stat", "Bracket stat", "peach-punch"),
  ],
};
