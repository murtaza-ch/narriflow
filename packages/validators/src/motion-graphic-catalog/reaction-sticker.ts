import type { MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["reaction", "sticker", "face", "emphasis"];
const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;

const row = (id: string, name: string, palette: MotionGraphicPaletteId, overrides: { fields?: Record<string, string> } = {}) => ({
  id,
  family: "reaction-sticker",
  variant: id,
  name,
  category: "callouts" as const,
  palette,
  keywords: KEYWORDS,
  defaults: { ...PLACEMENT, ...overrides },
});

/** A labelled reaction drawn as one vector sticker or a bounded icon stream (families.md §41). */
export const reactionSticker: MotionGraphicFamilyEntry = {
  family: {
    id: "reaction-sticker",
    fields: [
      { key: "label", label: "Reaction label", kind: "text", maxChars: 24, default: "Love this" },
      { key: "detail", label: "Context", kind: "text", maxChars: 40, default: "That is the idea" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#171717" },
      { key: "accent", label: "Accent", default: "#3B82F6" },
    ],
    defaultDurationSec: 4,
  },
  templates: [
    row("reaction-sticker-drawn-reaction-wink", "Drawn reaction wink", "mint-studio"),
    row("reaction-sticker-thumb-tap-pop", "Thumb tap pop", "plum-electric"),
    row("reaction-sticker-one-word-reaction", "One-word reaction", "peach-punch", { fields: { label: "Wow", detail: "That changes things" } }),
    row("reaction-sticker-drawn-applause-heart", "Drawn applause heart", "mint-studio"),
    row("reaction-sticker-lightbulb-moment-bolt", "Lightbulb moment bolt", "plum-electric"),
    row("reaction-sticker-raised-eyebrow-eyes", "Raised eyebrow eyes", "peach-punch"),
    row("reaction-sticker-surprise-face", "Surprise face", "mint-studio"),
    row("reaction-sticker-orbiting-idea-star", "Orbiting idea star", "plum-electric"),
    row("reaction-sticker-nudge-sticker", "Nudge sticker", "peach-punch"),
  ],
};
