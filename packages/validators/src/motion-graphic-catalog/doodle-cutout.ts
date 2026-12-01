import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["doodle", "sticker", "die cut", "cutout", "icon"];

type Hex = `#${string}`;

const row = (id: string, name: string, fill: Hex, accent: Hex, ink: Hex, keywords: readonly string[], decorative = false) => ({
  id,
  family: "doodle-cutout",
  variant: id,
  name,
  category: "doodles" as const,
  keywords: [...KEYWORDS, ...keywords],
  ...(decorative ? { holdMotion: "decorative" as const } : {}),
  defaults: { centerX: 70, centerY: 28, scale: 1, colours: { fill, accent, ink } },
});

/**
 * Die-cut objects (doodles catalogue §3): one original object per row, its flat colours and dark contour on an opaque paper
 * border that follows the object's outside (`kit/sticker.ts`), slapped in about one shared pivot and shrunk away. No text.
 * Every row uses all four colours. The rows that rock gently during the hold declare decorative hold motion; the others hold
 * still. Default colours come from the bright accents and dark inks of `palettes.md`; paper stays white.
 */
export const doodleCutout: MotionGraphicFamilyEntry = {
  family: {
    id: "doodle-cutout",
    fields: [],
    fonts: {},
    colours: [
      { key: "fill", label: "Fill", default: "#BFA9FF" },
      { key: "accent", label: "Accent", default: "#C8F45A" },
      { key: "ink", label: "Ink", default: "#25213A" },
      { key: "paper", label: "Paper", default: "#FFFFFF" },
    ],
    defaultDurationSec: 4,
  },
  templates: [
    row("doodle-cutout-pocket-heart", "Pocket heart", "#FF9AC5", "#F5E779", "#2D1734", ["heart", "love", "like", "cute"], true),
    row("doodle-cutout-spark-flame", "Spark flame", "#FF927F", "#FFD84D", "#27131C", ["fire", "flame", "hot", "lit", "trending"], true),
    row("doodle-cutout-controller", "Play controller", "#C7ACFF", "#C7F549", "#25213A", ["gaming", "controller", "gamepad", "game", "play"], true),
    row("doodle-cutout-joystick", "Arcade stick", "#63E4EF", "#FF927F", "#122332", ["gaming", "arcade", "joystick", "retro", "game"], true),
    row("doodle-cutout-handheld", "Pocket game", "#FFD84D", "#FF9AC5", "#39216E", ["gaming", "handheld", "console", "retro", "game"]),
    row("doodle-cutout-skateboard", "Little deck", "#C7F549", "#FF9AC5", "#17221B", ["skate", "skateboard", "deck", "street"], true),
    row("doodle-cutout-peace", "Peace hand", "#F5E779", "#63E4EF", "#122332", ["peace", "hand", "victory", "hello", "vibes"]),
    row("doodle-cutout-football", "Match ball", "#FFFFFF", "#C7F549", "#17221B", ["sports", "football", "soccer", "ball", "goal"]),
    row("doodle-cutout-whistle", "Final whistle", "#FFAE86", "#63E4EF", "#291719", ["sports", "whistle", "referee", "coach", "match"]),
    row("doodle-cutout-finish-flag", "Finish flag", "#FFFFFF", "#FF927F", "#191117", ["sports", "flag", "finish", "race", "done"]),
    row("doodle-cutout-robot", "Friendly bot", "#C7ACFF", "#C7F549", "#201433", ["tech", "robot", "bot", "ai", "cute"], true),
    row("doodle-cutout-idea-bulb", "Idea bulb", "#FFD84D", "#C7ACFF", "#17140B", ["tech", "idea", "bulb", "tip", "light"]),
    row("doodle-cutout-microphone", "Creator mic", "#FF9AC5", "#63E4EF", "#2D1734", ["tech", "microphone", "mic", "podcast", "creator"], true),
    row("doodle-cutout-thinking", "Thinking blob", "#63E4EF", "#FFAE86", "#122332", ["thinking", "question", "hmm", "character", "wonder"]),
  ],
};
