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

export const clipLengthPresetSchema = z.enum([
  "auto",
  "under_30s",
  "30_to_60s",
  "60_to_120s",
  "120_to_180s",
]);

/**
 * Default render aspect ratio chosen at import time. Values mirror
 * `clipAspectRatioSchema` in clip.ts — duplicated here because clip.ts
 * imports from this module and the enum must not create a cycle.
 */
export const defaultAspectRatioSchema = z.enum(["9:16", "1:1", "16:9", "4:5"]);

/** Single source of truth for the playbook version stamped on new packs. */
export const PLATFORM_PLAYBOOK_VERSION = "platform-playbook-v1";

/** The Auto clip length: the one default duration policy, for the preset and
 * for a Content Pack that names no duration fields. */
const AUTO_CLIP_LENGTH = {
  clipDurationSecTarget: 45,
  minDurationSec: 25,
  preferredMinDurationSec: 30,
  preferredMaxDurationSec: 180,
  maxDurationSec: 180,
};

const contentPackFieldsSchema = z.object({
  outputTypes: z.array(outputTypeSchema).min(1),
  clipGenerationMode: clipGenerationModeSchema.default("best"),
  clipCountTarget: z.number().int().min(3).max(30),
  clipDurationSecTarget: z.number().int().min(15).max(180),
  minDurationSec: z.number().int().min(5).max(120).default(AUTO_CLIP_LENGTH.minDurationSec),
  preferredMinDurationSec: z.number().int().min(5).max(120).default(AUTO_CLIP_LENGTH.preferredMinDurationSec),
  preferredMaxDurationSec: z.number().int().min(5).max(180).default(AUTO_CLIP_LENGTH.preferredMaxDurationSec),
  maxDurationSec: z.number().int().min(10).max(180).default(AUTO_CLIP_LENGTH.maxDurationSec),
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
  clipLengthPreset: clipLengthPresetSchema.default("auto"),
  defaultAspectRatio: defaultAspectRatioSchema.default("9:16"),
  /** Set for a captioned video; stored null reads as absent. */
  captionedVideo: z.preprocess((value) => value ?? undefined, captionedVideoSettingsSchema.optional()),
});

function refineContentPack(data: Omit<z.infer<typeof contentPackFieldsSchema>, "clipCountTarget">, ctx: z.RefinementCtx) {
  if (data.captionedVideo && data.mode !== "caption_only") {
    ctx.addIssue({
      code: "custom",
      path: ["captionedVideo"],
      message: "captionedVideo requires mode caption_only",
    });
  }

  if (data.minDurationSec > data.preferredMinDurationSec) {
    ctx.addIssue({
      code: "custom",
      path: ["minDurationSec"],
      message: "minDurationSec must be less than or equal to preferredMinDurationSec",
    });
  }

  if (data.preferredMinDurationSec > data.preferredMaxDurationSec) {
    ctx.addIssue({
      code: "custom",
      path: ["preferredMinDurationSec"],
      message: "preferredMinDurationSec must be less than or equal to preferredMaxDurationSec",
    });
  }

  if (data.preferredMaxDurationSec > data.maxDurationSec) {
    ctx.addIssue({
      code: "custom",
      path: ["preferredMaxDurationSec"],
      message: "preferredMaxDurationSec must be less than or equal to maxDurationSec",
    });
  }

  if (data.clipDurationSecTarget < data.minDurationSec || data.clipDurationSecTarget > data.maxDurationSec) {
    ctx.addIssue({
      code: "custom",
      path: ["clipDurationSecTarget"],
      message: "clipDurationSecTarget must be inside the hard duration range",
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
}

export const contentPackSchema = contentPackFieldsSchema.superRefine(refineContentPack);

export type ContentPack = z.infer<typeof contentPackSchema>;

/** The Content Pack as clip selection freezes it into its input. Selection never reads a clip count,
 * so the frozen input neither requires nor hashes one. */
export const selectionContentPackSchema = contentPackFieldsSchema.omit({ clipCountTarget: true }).superRefine(refineContentPack);

export type SelectionContentPack = z.infer<typeof selectionContentPackSchema>;

/** Projects stored settings onto the fields selection freezes; anything else is dropped. */
export function parseSelectionContentPack(row: unknown): SelectionContentPack {
  return selectionContentPackSchema.parse(row);
}

/** Validates stored settings and projects exactly the canonical Content Pack
 * fields. Database identity, draft state, and timestamps stay with storage. */
export function parseStoredContentPack(row: unknown): ContentPack {
  return contentPackSchema.parse(row);
}

export type ClipGenerationMode = z.infer<typeof clipGenerationModeSchema>;
export type ClipPlatformTarget = z.infer<typeof clipPlatformTargetSchema>;
export type GenerationMode = z.infer<typeof generationModeSchema>;
export type ClipLengthPreset = z.infer<typeof clipLengthPresetSchema>;

export const clipLengthPresetRanges: Record<
  ClipLengthPreset,
  {
    clipDurationSecTarget: number;
    minDurationSec: number;
    preferredMinDurationSec: number;
    preferredMaxDurationSec: number;
    maxDurationSec: number;
  }
> = {
  auto: AUTO_CLIP_LENGTH,
  under_30s: {
    clipDurationSecTarget: 25,
    minDurationSec: 10,
    preferredMinDurationSec: 15,
    preferredMaxDurationSec: 30,
    maxDurationSec: 35,
  },
  "30_to_60s": {
    clipDurationSecTarget: 45,
    minDurationSec: 25,
    preferredMinDurationSec: 30,
    preferredMaxDurationSec: 60,
    maxDurationSec: 70,
  },
  "60_to_120s": {
    clipDurationSecTarget: 90,
    minDurationSec: 55,
    preferredMinDurationSec: 60,
    preferredMaxDurationSec: 120,
    maxDurationSec: 130,
  },
  "120_to_180s": {
    clipDurationSecTarget: 150,
    minDurationSec: 115,
    preferredMinDurationSec: 120,
    preferredMaxDurationSec: 180,
    maxDurationSec: 180,
  },
};
