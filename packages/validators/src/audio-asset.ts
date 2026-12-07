import { z } from "zod";

/**
 * Music/SFX library (docs/plans/vizard-parity.md "Music/SFX library"): the
 * list and favourite contracts for `AudioAsset`, and the audio types an
 * upload may carry. Uploads themselves are Asset Uploads (`asset-library.ts`).
 */

export const AUDIO_UPLOAD_MAX_BYTES = 50 * 1024 * 1024;

export const audioUploadContentTypeSchema = z.enum([
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
  "audio/mp4",
  "audio/x-m4a",
]);

export type AudioUploadContentType = z.infer<
  typeof audioUploadContentTypeSchema
>;

export const audioAssetKindSchema = z.enum(["music", "sfx"]);
export type AudioAssetKindInput = z.infer<typeof audioAssetKindSchema>;

/** Licence of a curated library row (user uploads have none). */
export const audioAssetLicenseSchema = z.enum(["cc0", "cc_by_4"]);
export type AudioAssetLicenseInput = z.infer<typeof audioAssetLicenseSchema>;

export const listAudioAssetsQuerySchema = z.object({
  kind: audioAssetKindSchema,
  mood: z.string().trim().max(40).optional(),
  search: z.string().trim().max(120).optional(),
  scope: z.enum(["all", "user", "curated"]).default("all"),
  favorited: z.preprocess(
    (value) => value === "true" ? true : value === "false" ? false : value,
    z.boolean().optional(),
  ),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
}).strict();

export type ListAudioAssetsQuery = z.infer<typeof listAudioAssetsQuerySchema>;

/**
 * L3 (vizard-parity.md "Music/SFX library"): every `/audio-assets/:id...`
 * route validates the path param against this BEFORE calling into
 * `audioAssetService` — `AudioAsset.id` is a Postgres `uuid` column, and
 * handing Prisma a malformed id throws a raw `PrismaClientValidationError`
 * whose message leaks internal query shape instead of a clean 400.
 */
export const audioAssetIdParamSchema = z.string().uuid();
