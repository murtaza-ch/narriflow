import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["doodle", "pixel", "8-bit", "retro", "icon"];

type Hex = `#${string}`;

const row = (id: string, name: string, accent: Hex, keywords: readonly string[], centerX: number, centerY: number, decorative = false) => ({
  id,
  family: "doodle-pixel",
  variant: id,
  name,
  category: "doodles" as const,
  keywords: [...KEYWORDS, ...keywords],
  ...(decorative ? { holdMotion: "decorative" as const } : {}),
  defaults: { centerX, centerY, scale: 1, colours: { accent } },
});

/**
 * Pixel icons (doodles catalogue §4): small icons on an integer design grid (at most 24 × 24), one compound path per colour
 * and grid region (`kit/pixel.ts`). Ink draws the contour and details, accent the fill (with a lighter tint of it for shine
 * and pale bodies). Regions switch on in two or three opaque steps and off in reverse. No text. Only the pixel sparkle
 * declares decorative hold motion (its two glints twinkle); the other icons hold still.
 */
export const doodlePixel: MotionGraphicFamilyEntry = {
  family: {
    id: "doodle-pixel",
    fields: [],
    fonts: {},
    colours: [
      { key: "ink", label: "Ink", default: "#25213A" },
      { key: "accent", label: "Accent", default: "#F69AB6" },
    ],
    defaultDurationSec: 4,
  },
  templates: [
    row("doodle-pixel-heart", "Pixel heart", "#FF927F", ["heart", "love", "like", "life"], 70, 28),
    row("doodle-pixel-cat", "Pixel cat", "#D95C93", ["cat", "kitty", "pet", "cute"], 70, 28),
    row("doodle-pixel-mail", "Pixel mail", "#FFAE86", ["mail", "envelope", "message", "letter"], 70, 28),
    row("doodle-pixel-sparkle", "Pixel sparkle", "#F5E779", ["sparkle", "star", "shine", "magic"], 70, 28, true),
    row("doodle-pixel-coin", "Bonus coin", "#FFD84D", ["coin", "money", "bonus", "game"], 70, 28),
    row("doodle-pixel-bubble", "Pixel bubble", "#C7ACFF", ["speech", "bubble", "chat", "typing"], 70, 28),
    row("doodle-pixel-pointer", "Pixel pointer", "#1F9A54", ["arrow", "pointer", "right", "next"], 50, 45),
    row("doodle-pixel-save-disc", "Save disc", "#63E4EF", ["save", "floppy", "disk", "retro"], 70, 28),
  ],
};
