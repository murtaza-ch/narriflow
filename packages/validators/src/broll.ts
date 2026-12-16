import { z } from "zod";
import type { ClipAspectRatio } from "./clip";

/**
 * Browser-safe B-roll logic. A render shows only the B-roll a person picked; the
 * AI's cues are search and prompt suggestions in the Studio. The placement of a
 * stock pick is shared by the Studio preview and the renderer.
 */

/**
 * One B-roll suggestion from clip detection, shown in the Studio's B-roll panel
 * and never placed on its own.
 */
export const brollCueSchema = z.object({
  atSec: z.number().min(0),
  query: z.string().trim().min(1).max(80),
  reason: z.string().trim().max(240).optional(),
});
export type BrollCue = z.infer<typeof brollCueSchema>;

export const brollCuesArraySchema = z.array(brollCueSchema).max(6);
export type BrollCues = z.infer<typeof brollCuesArraySchema>;

// --- Pexels orientation -----------------------------------------------------

export const pexelsOrientationSchema = z.enum([
  "portrait",
  "landscape",
  "square",
]);
export type PexelsOrientation = z.infer<typeof pexelsOrientationSchema>;

const ORIENTATION_BY_ASPECT_RATIO: Record<ClipAspectRatio, PexelsOrientation> = {
  "9:16": "portrait",
  "4:5": "portrait",
  "1:1": "square",
  "16:9": "landscape",
};

/** Correct aspect-ratio -> Pexels orientation mapping (fixes 1:1 resolving to landscape). */
export function pexelsOrientationForAspectRatio(
  aspectRatio: ClipAspectRatio,
): PexelsOrientation {
  return ORIENTATION_BY_ASPECT_RATIO[aspectRatio] ?? "portrait";
}

// --- Query derivation --------------------------------------------------------

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "but", "to", "of", "for", "in", "on", "at",
  "with", "from", "by", "as", "is", "are", "was", "were", "be", "been", "being",
  "this", "that", "these", "those", "i", "you", "he", "she", "it", "we", "they",
  "my", "your", "our", "their", "how", "why", "what", "when", "where", "who",
  "do", "does", "did", "can", "could", "should", "would", "will", "just", "so",
  "not", "no", "yes", "if", "then", "than", "about", "into", "out", "up", "down",
  "get", "got", "very", "really", "like", "one", "more", "most", "some", "all",
]);

/**
 * Hyperbolic/abstract "hook framing" words common in clickbait titles.
 * Stripped before building a visual search query because they either carry no
 * concrete visual meaning ("mistakes", "secrets", "hacks") or map to literally
 * unsafe stock footage when taken at face value — e.g. "5 Mistakes That Are
 * Killing Your Ads" naively reduces to "mistakes killing ads", which matches
 * real violence footage on Pexels.
 */
const HOOK_FRAMING_WORDS = new Set([
  "mistake", "mistakes", "secret", "secrets", "hack", "hacks", "trick", "tricks",
  "tip", "tips", "way", "ways", "reason", "reasons", "thing", "things",
  "kill", "kills", "killing", "killed",
  "crush", "crushes", "crushing", "crushed",
  "destroy", "destroys", "destroying", "destroyed",
  "wreck", "wrecks", "wrecking", "wrecked",
  "ruin", "ruins", "ruining", "ruined",
  "explode", "explodes", "exploding", "exploded",
  "break", "breaks", "breaking", "broke", "broken",
  "dominate", "dominates", "dominating", "dominated",
  "murder", "murders", "murdering", "murdered",
  "slaughter", "slaughters", "slaughtering", "slaughtered",
  "attack", "attacks", "attacking", "attacked",
  "war", "fight", "fights", "fighting", "fought",
  "blood", "bloody", "violent", "violence",
  "die", "dies", "dying", "died", "death", "deadly",
  "danger", "dangerous", "brutal", "savage",
  "nuke", "nukes", "nuking", "bomb", "bombs", "bombing",
  "weapon", "weapons", "gun", "guns", "shoot", "shoots", "shooting",
]);

/**
 * The Studio's suggested stock search for a clip without AI cues: its title
 * without stopwords, punctuation, numbers and hook-framing words, up to 4 words.
 * Null when nothing usable remains.
 */
export function brollQueryForClip(title: string | null | undefined): string | null {
  const words = (title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2)
    .filter((w) => !/^\d+$/.test(w))
    .filter((w) => !STOPWORDS.has(w))
    .filter((w) => !HOOK_FRAMING_WORDS.has(w));
  return words.length > 0 ? words.slice(0, 4).join(" ") : null;
}

// --- Placement: single window (manual/studio pick) --------------------------

/**
 * Plans a single B-roll cutaway window inside the clip: a short segment placed
 * after the hook, bounded by a *specific* asset's own duration. Used for the
 * studio's manual B-roll pick, which stays a single cutaway by design — a user
 * who explicitly chose one clip didn't ask to see it repeated 2-4 times.
 * Returns null if the clip is too short to be worth it.
 */
export function planBrollWindow(
  clipDurationSec: number,
  brollDurationSec: number,
  options: { minClipSec?: number; cutawaySec?: number } = {},
): { startSec: number; endSec: number } | null {
  const minClipSec = options.minClipSec ?? 12;
  const cutawaySec = options.cutawaySec ?? 3.5;
  if (clipDurationSec < minClipSec || brollDurationSec <= 0) return null;

  // Start ~28% in (after the hook), never in the first 4s or last 3s.
  const start = Math.max(4, Math.min(clipDurationSec * 0.28, clipDurationSec - 6));
  const maxLen = Math.min(cutawaySec, brollDurationSec, clipDurationSec - start - 3);
  if (maxLen < 1.2) return null;
  return { startSec: Number(start.toFixed(2)), endSec: Number((start + maxLen).toFixed(2)) };
}
