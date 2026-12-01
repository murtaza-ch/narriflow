import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["exercise", "workout", "sets", "reps", "fitness", "gym"];

const template = (id: string, name: string, palette: MotionGraphicPaletteId): GraphicTemplateSpec => ({
  id,
  family: "exercise-set",
  variant: id,
  name,
  category: "steps",
  palette,
  keywords: KEYWORDS,
  defaults: { centerX: 50, centerY: 20, scale: 1 },
});

/** An exercise with its sets, reps and a form cue. */
export const exerciseSet: MotionGraphicFamilyEntry = {
  family: {
    id: "exercise-set",
    fields: [
      { key: "exercise", label: "Exercise", kind: "text", maxChars: 28, default: "Goblet squat" },
      { key: "sets", label: "Sets", kind: "text", maxChars: 4, default: "3" },
      { key: "reps", label: "Reps", kind: "text", maxChars: 6, default: "12" },
      { key: "load", label: "Load or unit", kind: "text", maxChars: 16, default: "per side" },
      { key: "cue", label: "Form cue", kind: "text", maxChars: 48, default: "Chest up, knees out" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#0F172A" },
      { key: "text", label: "Text", default: "#FFFFFF" },
      { key: "accent", label: "Accent", default: "#84CC16" },
    ],
    defaultDurationSec: 5,
  },
  templates: [
    template("exercise-set-sets-badge", "Sets badge", "midnight-pool"),
    template("exercise-set-coach-board", "Coach board", "sunflower"),
    template("exercise-set-cue-strip", "Cue strip", "peach-punch"),
  ],
};
