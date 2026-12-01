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
    row("doodle-line-heart-loop", "Heart loop", "#FF9AC5", ["heart", "love", "loop"], 70, 28),
    row("doodle-line-bounce-arrow", "Bounce arrow", "#C7F549", ["arrow", "pointer", "bounce", "hop"], 50, 45),
    row("doodle-line-u-turn", "U-turn arrow", "#FFD84D", ["arrow", "u-turn", "back", "return"], 50, 45),
    row("doodle-line-wavy-under", "Wavy underline", "#63E4EF", ["underline", "wave", "emphasis"], 50, 56),
    row("doodle-line-speed-lines", "Speed lines", "#FFFFFF", ["speed", "motion", "fast", "whoosh"], 30, 50),
    row("doodle-line-double-ring", "Double ring", "#FFAE86", ["circle", "ring", "highlight", "focus"], 50, 50),
    row("doodle-line-cloud-frame", "Cloud frame", "#C7ACFF", ["cloud", "frame", "focus", "highlight"], 50, 50),
    row("doodle-line-arrow-pair", "Twin arrows", "#FF927F", ["arrows", "pointer", "focus", "look"], 50, 50),
    row("doodle-line-sound-waves", "Sound waves", "#C7F549", ["sound", "audio", "loud", "waves"], 70, 28),
    row("doodle-line-dashed-route", "Dashed route", "#FFD84D", ["route", "path", "map", "dashed", "x"], 50, 50),
    row("doodle-line-corner-marks", "Corner marks", "#63E4EF", ["corners", "frame", "viewfinder", "focus"], 50, 50),
    row("doodle-line-curly-arrow", "Curly arrow", "#FF9AC5", ["arrow", "pointer", "loop", "curly"], 50, 45),
    row("doodle-line-asterisk", "Asterisk", "#F5E779", ["asterisk", "star", "footnote", "note"], 70, 28),
    row("doodle-line-swash", "Swash underline", "#C7F549", ["underline", "swash", "flourish", "emphasis"], 50, 56),
    row("doodle-line-circle-callout", "Circle callout", "#FFAE86", ["circle", "callout", "arrow", "highlight"], 50, 45),
  ],
};
