import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["doodle", "sticker", "word", "hand drawn", "reaction"];

const row = (
  id: string,
  name: string,
  word: string,
  colours: { panel: `#${string}`; ink: `#${string}`; accent: `#${string}` },
  keywords: readonly string[],
  centerX: number,
  centerY: number,
) => ({
  id,
  family: "doodle-word",
  variant: id,
  name,
  category: "doodles" as const,
  keywords: [...KEYWORDS, ...keywords],
  defaults: { centerX, centerY, scale: 1, fields: { word }, colours },
});

/**
 * Word stickers (doodles catalogue §6): one short editable word fitted onto a drawn badge with small accent
 * marks. Six badge geometries and reveals; the word appears once its backing is opaque and the hold is still
 * (a word never takes decorative hold motion). A blank word leaves the badge and its accents. Default colours
 * come from `palettes.md` (panel and ink from a palette, a bright accent that reads on footage).
 */
export const doodleWord: MotionGraphicFamilyEntry = {
  family: {
    id: "doodle-word",
    fields: [{ key: "word", label: "Word", kind: "text", maxChars: 12, default: "Nice!" }],
    fonts: { title: { label: "Title font", default: "Caveat Brush" } },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "ink", label: "Ink", default: "#25213A" },
      { key: "accent", label: "Accent", default: "#C8F45A" },
    ],
    defaultDurationSec: 4,
  },
  templates: [
    row("doodle-word-question-puff", "Question puff", "Really?", { panel: "#F2EAFF", ink: "#201433", accent: "#FF9AC5" }, ["question", "bubble", "what"], 70, 30),
    row("doodle-word-burst", "Cheer burst", "Nice!", { panel: "#FFD84D", ink: "#17140B", accent: "#FF927F" }, ["burst", "cheer", "wow"], 70, 30),
    row("doodle-word-tape", "Quick tape", "Wait...", { panel: "#FFFFFF", ink: "#191117", accent: "#63E4EF" }, ["tape", "label", "pause"], 50, 35),
    row("doodle-word-win-pennant", "Win pennant", "Let's go!", { panel: "#C7F549", ink: "#17221B", accent: "#FF9AC5" }, ["pennant", "flag", "win", "sports"], 70, 30),
    row("doodle-word-level-tag", "Level tag", "Level up!", { panel: "#2D1734", ink: "#FFFFFF", accent: "#F5E779" }, ["level", "gaming", "pixel", "tag"], 70, 30),
    row("doodle-word-oval-stamp", "Scribble stamp", "Yep!", { panel: "#FFE8DA", ink: "#291719", accent: "#9C2348" }, ["stamp", "oval", "yes"], 70, 30),
  ],
};
