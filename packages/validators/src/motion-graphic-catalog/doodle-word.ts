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
 * Word stickers (doodles catalogue §6, catalogue-2 §6 and catalogue-3 §6): one short editable word fitted onto a drawn badge with small accent
 * marks. Sixteen badge geometries and reveals; the word appears once its backing is opaque and the hold is still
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
    row("doodle-word-arrow-sign", "Arrow sign", "Look!", { panel: "#FFD84D", ink: "#17140B", accent: "#FF9AC5" }, ["arrow", "sign", "look", "pointer", "this way"], 50, 35),
    row("doodle-word-ribbon", "Ribbon banner", "Best part", { panel: "#FF927F", ink: "#27131C", accent: "#F5E779" }, ["ribbon", "banner", "best", "award", "highlight"], 50, 30),
    row("doodle-word-heart-badge", "Heart badge", "Love it", { panel: "#FFFFFF", ink: "#2D1734", accent: "#FF9AC5" }, ["heart", "love", "like", "cute"], 70, 30),
    row("doodle-word-think-cloud", "Think cloud", "Hmm...", { panel: "#E9FFF4", ink: "#102A24", accent: "#C7ACFF" }, ["thinking", "thought", "cloud", "hmm", "idea"], 70, 30),
    row("doodle-word-sticky-note", "Sticky note", "Remember", { panel: "#F5E779", ink: "#191511", accent: "#63E4EF" }, ["note", "sticky", "reminder", "memo", "tip"], 70, 30),
    row("doodle-word-seal", "Wavy seal", "OMG", { panel: "#17221B", ink: "#FFFFFF", accent: "#C7F549" }, ["seal", "badge", "stamp", "omg", "wow"], 70, 30),
    row("doodle-word-speech", "Speech bubble", "Wait for it", { panel: "#FFFFFF", ink: "#122332", accent: "#63E4EF" }, ["speech", "bubble", "chat", "talk", "wait"], 50, 30),
    row("doodle-word-hang-tag", "Hang tag", "Must see", { panel: "#FFD84D", ink: "#17140B", accent: "#C7ACFF" }, ["tag", "label", "price", "sale", "must see"], 70, 30),
    row("doodle-word-star-badge", "Star badge", "Wow", { panel: "#2D1734", ink: "#FFFFFF", accent: "#F5E779" }, ["star", "badge", "wow", "best", "award"], 70, 30),
    row("doodle-word-ticket", "Ticket stub", "Part 2", { panel: "#FF927F", ink: "#27131C", accent: "#63E4EF" }, ["ticket", "stub", "part", "episode", "event"], 50, 30),
  ],
};
