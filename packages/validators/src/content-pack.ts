import { z } from "zod";
import { BRAND_DEFAULT_CAPTION_PRESET_ID, captionPresetIdSchema } from "./caption-preset";
import { captionedVideoSettingsSchema } from "./captioned-video";
import { outputTypeSchema } from "./output-type";

export const clipGenerationModeSchema = z.enum(["best"]);

export const clipPlatformTargetSchema = z.enum([
  "tiktok",
  "youtube_shorts",
  "instagram_reels",
  "facebook_reels",
]);

export const generationModeSchema = z.enum(["clip", "caption_only"]);

/** The clip lengths a person can choose, shortest first. This order is the canonical one. */
export const EXPLICIT_CLIP_LENGTH_RANGES = ["under_30s", "30_to_59s", "60_to_89s", "90s_to_3m", "3_to_5m", "5_to_10m", "10_to_15m"] as const;
export type ExplicitClipLengthRange = (typeof EXPLICIT_CLIP_LENGTH_RANGES)[number];

/** The lengths on offer. 10 to 15 minutes is built but waits for its own quality test (ADR 0033). */
export const OFFERED_CLIP_LENGTH_RANGES = ["under_30s", "30_to_59s", "60_to_89s", "90s_to_3m", "3_to_5m", "5_to_10m"] as const satisfies readonly ExplicitClipLengthRange[];

export const clipLengthRangeSchema = z.enum(["auto", ...EXPLICIT_CLIP_LENGTH_RANGES]);
export type ClipLengthRange = z.infer<typeof clipLengthRangeSchema>;

const rangeOrder = (range: ClipLengthRange) => clipLengthRangeSchema.options.indexOf(range);

const distinct = (ranges: readonly ClipLengthRange[]) => new Set(ranges).size === ranges.length;
const autoAlone = (ranges: readonly ClipLengthRange[]) => ranges.length === 1 || !ranges.includes("auto");
const shortestFirst = <Range extends ClipLengthRange>(ranges: Range[]) => [...ranges].sort((left, right) => rangeOrder(left) - rangeOrder(right));
const DISTINCT = "Choose each clip length once", AUTO_ALONE = "auto can't be combined with other clip lengths";

/** Chosen clip lengths: `auto` alone, or explicit ranges, kept in canonical order so two ways of
 * writing one choice are stored and fingerprinted the same. */
export const clipLengthRangesSchema = z
  .array(clipLengthRangeSchema)
  .min(1)
  .max(EXPLICIT_CLIP_LENGTH_RANGES.length)
  .refine(distinct, DISTINCT)
  .refine(autoAlone, AUTO_ALONE)
  .overwrite(shortestFirst);

/** The same choice as a client may send it. */
export const offeredClipLengthRangesSchema = z
  .array(z.enum(["auto", ...OFFERED_CLIP_LENGTH_RANGES]))
  .min(1)
  .max(OFFERED_CLIP_LENGTH_RANGES.length)
  .refine(distinct, DISTINCT)
  .refine(autoAlone, AUTO_ALONE)
  .overwrite(shortestFirst);

/** The most clips a generation delivers. Null is Auto: every good clip found. */
export const MAX_CLIPS_LIMIT = 100;
export const maxClipsSchema = z.number().int().min(1).max(MAX_CLIPS_LIMIT).nullable();

/**
 * Default render aspect ratio chosen at import time. Values mirror
 * `clipAspectRatioSchema` in clip.ts — duplicated here because clip.ts
 * imports from this module and the enum must not create a cycle.
 */
export const defaultAspectRatioSchema = z.enum(["9:16", "1:1", "16:9", "4:5"]);

/** Single source of truth for the playbook version stamped on new packs. */
export const PLATFORM_PLAYBOOK_VERSION = "platform-playbook-v1";

export const contentPackSchema = z.object({
  outputTypes: z.array(outputTypeSchema).min(1),
  clipGenerationMode: clipGenerationModeSchema.default("best"),
  /** Null is Auto. */
  maxClips: maxClipsSchema.default(null),
  clipLengthRanges: clipLengthRangesSchema.default(["auto"]),
  platformTargets: z
    .array(clipPlatformTargetSchema)
    .min(1)
    .default(["tiktok", "youtube_shorts", "instagram_reels"]),
  toneConstraints: z.array(z.string()).default([]),
  captionPreset: captionPresetIdSchema.default(BRAND_DEFAULT_CAPTION_PRESET_ID),
  platformPlaybookVersion: z.string().min(1),
  mode: generationModeSchema.default("clip"),
  autoHook: z.boolean().default(true),
  removeSilences: z.boolean().default(false),
  removeFillerWords: z.boolean().default(false),
  /** AI places emojis on each new clip's captions; at import it alone decides the clip preset's `emojis`. */
  addEmojis: z.boolean().default(false),
  specificMoments: z.string().max(500).default(""),
  processingStartSec: z.number().int().min(0).nullable().default(null),
  processingEndSec: z.number().int().min(0).nullable().default(null),
  defaultAspectRatio: defaultAspectRatioSchema.default("9:16"),
  /** Set for a captioned video; stored null reads as absent. */
  captionedVideo: z.preprocess((value) => value ?? undefined, captionedVideoSettingsSchema.optional()),
}).superRefine((data, ctx) => {
  if (data.captionedVideo && data.mode !== "caption_only") {
    ctx.addIssue({
      code: "custom",
      path: ["captionedVideo"],
      message: "captionedVideo requires mode caption_only",
    });
  }

  if (
    data.processingStartSec !== null &&
    data.processingEndSec !== null &&
    data.processingStartSec >= data.processingEndSec
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["processingEndSec"],
      message: "processingEndSec must be greater than processingStartSec",
    });
  }
});

export type ContentPack = z.infer<typeof contentPackSchema>;

/** Settings a client sends. An unknown field is refused, so a client older than a renamed
 * setting gets an error instead of silently saving that setting's default. Stored rows carry
 * database columns too, so they are read with `contentPackSchema`. */
export const contentPackInputSchema = contentPackSchema.strict().refine(
  (pack) => offeredClipLengthRangesSchema.safeParse(pack.clipLengthRanges).success,
  { path: ["clipLengthRanges"], message: "Choose a clip length that is on offer" },
);

/** Validates stored settings and projects exactly the canonical Content Pack
 * fields. Database identity, draft state, and timestamps stay with storage. */
export function parseStoredContentPack(row: unknown): ContentPack {
  return contentPackSchema.parse(row);
}

export type ClipGenerationMode = z.infer<typeof clipGenerationModeSchema>;
export type ClipPlatformTarget = z.infer<typeof clipPlatformTargetSchema>;
export type GenerationMode = z.infer<typeof generationModeSchema>;

/** A clip duration interval in integer milliseconds. The end is exclusive unless `endInclusive`. */
export interface ClipLengthInterval {
  startMs: number;
  endMs: number;
  endInclusive: boolean;
}

/** Each explicit range's own interval, before adjacent choices merge. */
export const CLIP_LENGTH_INTERVALS: Record<ExplicitClipLengthRange, ClipLengthInterval> = {
  under_30s: { startMs: 10_000, endMs: 30_000, endInclusive: false },
  "30_to_59s": { startMs: 30_000, endMs: 60_000, endInclusive: false },
  "60_to_89s": { startMs: 60_000, endMs: 90_000, endInclusive: false },
  "90s_to_3m": { startMs: 90_000, endMs: 180_000, endInclusive: true },
  "3_to_5m": { startMs: 180_000, endMs: 300_000, endInclusive: false },
  "5_to_10m": { startMs: 300_000, endMs: 600_000, endInclusive: false },
  "10_to_15m": { startMs: 600_000, endMs: 900_000, endInclusive: true },
};

/** The longest clip of the short family, 180 s. A longer clip needs its own search, prompts and repeat rule. */
export const SHORT_CLIP_MAX_MS = CLIP_LENGTH_INTERVALS["90s_to_3m"].endMs;

/** Whether a stored clip follows the short family's rules: its repeat rule, platform scores and timing. Auto's 180 s limit is
 *  checked before both edges are rounded to a millisecond, so a short clip may be stored one longer. */
export function isShortClipMs(lengthMs: number): boolean {
  return lengthMs <= SHORT_CLIP_MAX_MS + 1;
}

/** Where a chapter starts: ranges from here on are the `chapter` family, so moving this moves a range between `long` and `chapter`. */
const CHAPTER_MIN_MS = CLIP_LENGTH_INTERVALS["5_to_10m"].startMs;

/** Lengths one search can look for together, in search order. A `short` clip is one moment: Auto and the ranges up to 3 minutes.
 *  A `long` one is one subject. A `chapter` is one theme, worked through in several questions, stories or steps. */
const CLIP_LENGTH_FAMILIES = ["short", "long", "chapter"] as const;
export type ClipLengthFamily = (typeof CLIP_LENGTH_FAMILIES)[number];

export function clipLengthFamily(range: ClipLengthRange): ClipLengthFamily {
  if (range === "auto") return "short";
  const { startMs } = CLIP_LENGTH_INTERVALS[range];
  if (startMs >= CHAPTER_MIN_MS) return "chapter";
  return startMs >= SHORT_CLIP_MAX_MS ? "long" : "short";
}

/** A range list split into the families it uses, in search order. No family is ever empty. */
export function clipLengthFamilies(ranges: readonly ClipLengthRange[]): { family: ClipLengthFamily; ranges: ClipLengthRange[] }[] {
  return CLIP_LENGTH_FAMILIES.map((family) => ({ family, ranges: ranges.filter((range) => clipLengthFamily(range) === family) }))
    .filter((entry) => entry.ranges.length > 0);
}

/** Whether a clip of this whole-millisecond length is in the interval. */
export function clipLengthInInterval(lengthMs: number, { startMs, endMs, endInclusive }: ClipLengthInterval): boolean {
  return lengthMs >= startMs && (endInclusive ? lengthMs <= endMs : lengthMs < endMs);
}

/** Auto's one duration policy, in seconds: 25-180 allowed at both ends, 30-180 preferred. */
const AUTO_CLIP_LENGTH = { kind: "auto", targetSec: 45, minSec: 25, preferredMinSec: 30, preferredMaxSec: 180, maxSec: 180 } as const;

export type ClipLengthPolicy =
  | typeof AUTO_CLIP_LENGTH
  /** The chosen ranges, ascending, with adjacent ones merged into one interval. */
  | { kind: "explicit"; intervals: ClipLengthInterval[] };

/** The durations a clip of one family may have. The range list is the only stored length setting; this is derived from it. */
export function clipLengthPolicy(ranges: readonly ClipLengthRange[]): ClipLengthPolicy {
  if (clipLengthFamilies(ranges).length > 1) throw new Error("A clip length policy covers one family of lengths");
  const chosen = new Set(ranges);
  if (chosen.has("auto")) return AUTO_CLIP_LENGTH;
  const intervals: ClipLengthInterval[] = [];
  for (const range of EXPLICIT_CLIP_LENGTH_RANGES) {
    if (!chosen.has(range)) continue;
    const next = CLIP_LENGTH_INTERVALS[range];
    const previous = intervals.at(-1);
    if (previous?.endMs === next.startMs) intervals[intervals.length - 1] = { ...next, startMs: previous.startMs };
    else intervals.push({ ...next });
  }
  if (!intervals.length) throw new Error("A clip length policy needs at least one range");
  return { kind: "explicit", intervals };
}
