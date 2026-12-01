import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["doodle", "chalk", "hand drawn", "accent", "mark"];

type Hex = `#${string}`;

const row = (id: string, name: string, ink: Hex, accent: Hex, keywords: readonly string[], centerX: number, centerY: number, decorative = false) => ({
  id,
  family: "doodle-chalk",
  variant: id,
  name,
  category: "doodles" as const,
  keywords: [...KEYWORDS, ...keywords],
  ...(decorative ? { holdMotion: "decorative" as const } : {}),
  defaults: { centerX, centerY, scale: 1, colours: { ink, accent } },
});

/**
 * Chalk marks and accents (doodles catalogue §2): small chalk-style marks of irregular opaque strokes (authored uneven
 * widths, broken ends and a few gaps) with one small accent in every variant, staggered on stroke by stroke and taken off in
 * reverse. No text. Only the sparkle trio, floating hearts and dizzy swirl (twinkle), the thought cloud and tiny halo (bob) and the
 * doodle flower (rock) declare decorative hold motion; the other marks point at, annotate or react to something, so they hold still. Default colours come from the bright accents of `palettes.md`.
 */
export const doodleChalk: MotionGraphicFamilyEntry = {
  family: {
    id: "doodle-chalk",
    fields: [],
    fonts: {},
    colours: [
      { key: "ink", label: "Ink", default: "#FFFFFF" },
      { key: "accent", label: "Accent", default: "#F8DA52" },
    ],
    defaultDurationSec: 4,
  },
  templates: [
    row("doodle-chalk-tiny-crown", "Tiny crown", "#FFD84D", "#FF9AC5", ["crown", "king", "queen", "winner"], 50, 25),
    row("doodle-chalk-sparkle-trio", "Sparkle trio", "#FFFFFF", "#FFD84D", ["sparkle", "stars", "shine", "magic"], 70, 28, true),
    row("doodle-chalk-bolt", "Chalk bolt", "#F5E779", "#63E4EF", ["lightning", "bolt", "energy", "shock"], 70, 28),
    row("doodle-chalk-impact-rays", "Impact rays", "#FFFFFF", "#FF927F", ["rays", "impact", "surprise", "pop"], 50, 28),
    row("doodle-chalk-cloud", "Thought cloud", "#FFFFFF", "#63E4EF", ["cloud", "thought", "thinking", "idea"], 70, 28, true),
    row("doodle-chalk-heart", "Chalk heart", "#FF9AC5", "#FFFFFF", ["heart", "love", "like"], 70, 28),
    row("doodle-chalk-check", "Good check", "#C7F549", "#FFFFFF", ["check", "tick", "yes", "correct"], 70, 28),
    row("doodle-chalk-cross", "Scratch cross", "#FF927F", "#FFD84D", ["cross", "x", "no", "wrong"], 70, 28),
    row("doodle-chalk-star", "Wonky star", "#FFD84D", "#C7ACFF", ["star", "favourite", "best"], 70, 28),
    row("doodle-chalk-burst-ring", "Sunburst ring", "#FFAE86", "#FFFFFF", ["sun", "burst", "ring", "shine"], 70, 28),
    row("doodle-chalk-smiley", "Chalk smiley", "#FFD84D", "#FF9AC5", ["smiley", "smile", "happy", "face"], 70, 28),
    row("doodle-chalk-exclaim", "Double bang", "#FFFFFF", "#FF927F", ["exclamation", "wow", "alert", "surprise"], 70, 28),
    row("doodle-chalk-question", "Chalk question", "#63E4EF", "#FFD84D", ["question", "what", "confused", "why"], 70, 28),
    row("doodle-chalk-halo", "Tiny halo", "#FFD84D", "#FFFFFF", ["halo", "angel", "innocent"], 50, 22, true),
    row("doodle-chalk-wide-eyes", "Wide eyes", "#FFFFFF", "#C7ACFF", ["eyes", "look", "shocked", "watch"], 50, 30),
    row("doodle-chalk-sweat-drops", "Sweat drops", "#63E4EF", "#FFFFFF", ["sweat", "nervous", "drops", "awkward"], 70, 28),
    row("doodle-chalk-anger-mark", "Pop vein", "#FF927F", "#FFD84D", ["angry", "annoyed", "mad", "vein"], 70, 28),
    row("doodle-chalk-heart-trio", "Floating hearts", "#FFFFFF", "#FF927F", ["hearts", "love", "crush", "like"], 70, 28, true),
    row("doodle-chalk-flower", "Doodle flower", "#FF9AC5", "#FFD84D", ["flower", "daisy", "cute", "spring"], 70, 28, true),
    row("doodle-chalk-dizzy", "Dizzy swirl", "#C7ACFF", "#F5E779", ["dizzy", "spiral", "confused", "stars"], 50, 22, true),
    row("doodle-chalk-zzz", "Sleepy Zzz", "#FFFFFF", "#63E4EF", ["sleep", "zzz", "tired", "bored", "snore"], 70, 28, true),
    row("doodle-chalk-music-notes", "Chalk notes", "#FFD84D", "#FF9AC5", ["music", "notes", "song", "sing", "melody"], 70, 28, true),
    row("doodle-chalk-flame", "Chalk flame", "#FF927F", "#FFD84D", ["fire", "flame", "hot", "lit"], 70, 28, true),
    row("doodle-chalk-bullseye", "Bullseye", "#C7F549", "#FF9AC5", ["target", "bullseye", "dart", "goal", "aim"], 70, 28),
    row("doodle-chalk-speech-dots", "Typing bubble", "#C7ACFF", "#FFFFFF", ["typing", "speech", "bubble", "chat", "dots"], 70, 28),
  ],
};
