/**
 * The Studio Captions panel's Dynamic and Motion groups, in the catalog's order (`CAPTION_PRESETS` in
 * `packages/validators/src/caption-preset.ts`; client code may not import it). Re-copy when the catalog changes.
 *
 * Every one has a 9:16 recording of its Studio card sample for the landing's tiles, `public/landing/v6/caption-cards/
 * <id>.mp4` and `.webp` (400×712; the Studio's own 4:5 cards would cut their captions when cropped). After changing
 * this list or a preset, record the missing ones: `bun run --cwd apps/web cards:render -- --landing` (`--all` redoes
 * every one, or name the ids).
 */

export type PanelPreset = { id: string; name: string };

const DYNAMIC = ["headline", "editorial", "cutout", "marker", "stack", "groove", "arc"];

const MOTION = [
  "lyrics", "dialogue", "dossier", "hollow", "signal", "track", "bulletin", "ticker", "flap", "index", "punchline", "doodle",
  "velocity", "wordform", "chrome", "reveal", "spine", "boom", "aura", "wonky", "verified", "cursor", "premiere", "tape",
  "beat", "stretch", "hype", "wallpaper", "slice", "arthouse", "heft", "popup", "trail", "ransom", "ledge", "cascade",
  "orbit", "shuffle", "squash", "slab", "labels", "googly", "bubble", "strike", "seventies", "thermal", "slot", "inkup",
  "primer", "manifesto", "swipe", "match", "scribble", "barrel", "pills", "pixel", "diecut", "sticky", "brute", "mdrn",
  "crosstape", "gumdrop", "flowing", "trace", "snipsnap", "anime", "tunnel", "broadway", "ripple", "bento", "liquid",
  "blinds", "receipt", "chronicle", "combo", "rainbow", "tilt", "vibes", "pixelpop", "funky", "glint", "marquee", "horizon",
  "halftone", "swoosh", "keycap", "splat", "sketch", "handheld", "helium", "capsule", "pentool", "toon", "drip",
];

const NAMES: Record<string, string> = { snipsnap: "Snip Snap", pentool: "Pen Tool" };

const named = (id: string): PanelPreset => ({ id, name: NAMES[id] ?? id.charAt(0).toUpperCase() + id.slice(1) });

export const PRESET_GROUPS: readonly { group: "Dynamic" | "Motion"; presets: readonly PanelPreset[] }[] = [
  { group: "Dynamic", presets: DYNAMIC.map(named) },
  { group: "Motion", presets: MOTION.map(named) },
];

export const cardPoster = (id: string) => `/landing/v6/caption-cards/${id}.webp`;
export const cardVideo = (id: string) => `/landing/v6/caption-cards/${id}.mp4`;
