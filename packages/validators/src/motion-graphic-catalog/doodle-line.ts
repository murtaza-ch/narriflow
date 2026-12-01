import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["doodle", "scribble", "line", "hand drawn", "marker"];

const row = (id: string, name: string, ink: `#${string}`, keywords: readonly string[], centerX: number, centerY: number) => ({
  id,
  family: "doodle-line",
  variant: id,
  name,
  category: "doodles" as const,
  keywords: [...KEYWORDS, ...keywords],
  defaults: { centerX, centerY, scale: 1, colours: { ink } },
});

/**
 * Line scribbles (doodles catalogue §1): one hand-drawn line mark in a single editable ink, drawn on in
 * opaque chunks, held still (annotation marks never take decorative hold motion) and retracted. No text.
 * Default inks come from the bright accents of `palettes.md` so they read on footage.
 */
export const doodleLine: MotionGraphicFamilyEntry = {
  family: {
    id: "doodle-line",
    fields: [],
    fonts: {},
    colours: [{ key: "ink", label: "Ink", default: "#FFFFFF" }],
    defaultDurationSec: 4,
  },
  templates: [
    row("doodle-line-loop-pointer", "Loop pointer", "#C7F549", ["arrow", "pointer", "loop"], 50, 50),
    row("doodle-line-focus-oval", "Loose focus oval", "#FFD84D", ["circle", "oval", "highlight", "focus"], 50, 50),
    row("doodle-line-double-under", "Double underline", "#63E4EF", ["underline", "emphasis"], 50, 56),
    row("doodle-line-swoop-arrow", "Swoop arrow", "#FF9AC5", ["arrow", "pointer", "curve"], 50, 45),
    row("doodle-line-bracket-pair", "Sketch brackets", "#FFFFFF", ["brackets", "frame", "focus"], 50, 50),
    row("doodle-line-spiral", "Loose spiral", "#C7ACFF", ["spiral", "coil", "dizzy"], 70, 28),
    row("doodle-line-zigzag", "Quick zigzag", "#F5E779", ["zigzag", "energy"], 70, 28),
    row("doodle-line-squiggle", "Soft squiggle", "#FFAE86", ["squiggle", "wave"], 70, 28),
    row("doodle-line-loop-knot", "Ribbon loop", "#FF927F", ["loop", "ribbon", "curl"], 70, 28),
    row("doodle-line-open-box", "Wonky box", "#C7F549", ["box", "frame", "square", "focus"], 50, 50),
    row("doodle-line-scribble-bar", "Scribble stripe", "#FFD84D", ["scribble", "highlight", "strike"], 50, 56),
    row("doodle-line-half-moon", "Open moon arc", "#C7ACFF", ["moon", "arc", "curve"], 70, 28),
  ],
};
