import { z } from "zod";
import { audioAssetKindSchema, audioUploadContentTypeSchema } from "./audio-asset";
import { brandFontFinalizeSchema, visualAssetContentTypeSchema, visualAssetFinalizeSchema } from "./brand-profile";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const metric = z.number().finite().min(0).max(10);
export const validatedFontFaceSchema = z.strictObject({
  name: z.string().min(1).max(120), file: z.literal(""),
  assName: z.string().min(1).max(256).regex(/^[^,\\{}\r\n]+$/),
  weight: z.number().int().min(100).max(900), style: z.enum(["normal", "italic"]),
  ascent: metric, descent: metric, capHeight: metric,
}).refine(value => value.ascent + value.descent > 0);

/** The types the stored file of a validation job may have. The first entry is the work package's descriptor type.
 * An SVG is stored as the PNG it renders to; a GIF stays a GIF when animated and becomes a PNG when it has one frame. */
export function storedContentTypesFor(inputContentType: string): readonly string[] {
  if (inputContentType === "image/svg+xml") return ["image/png"];
  if (inputContentType === "image/gif") return ["image/gif", "image/png"];
  return [inputContentType];
}

const GIB = 1024 ** 3;
export const nativeValidationVisualContentTypeSchema = z.enum([...visualAssetContentTypeSchema.options, "image/svg+xml", "image/gif"]);
export const nativeValidationInputSchema = z.discriminatedUnion("kind", [
  brandFontFinalizeSchema.extend({ kind: z.literal("font") }),
  visualAssetFinalizeSchema.extend({ kind: z.literal("visual"), contentType: nativeValidationVisualContentTypeSchema }),
  z.strictObject({
    kind: z.literal("audio"), key: z.string().min(1).max(1024), contentType: audioUploadContentTypeSchema,
    sizeBytes: z.number().int().positive().max(2 * GIB), fingerprint: digest,
    title: z.string().trim().min(1).max(120), audioKind: audioAssetKindSchema,
  }),
]);

/** The library tile picture the validation executor writes beside every still image and video. */
export const VALIDATION_THUMBNAIL_MAX_SIDE = 480;
export const VALIDATION_THUMBNAIL_MAX_BYTES = 262_144;
const thumbnailFacts = z.strictObject({
  sha256: digest, byteLength: z.number().int().positive().max(VALIDATION_THUMBNAIL_MAX_BYTES),
  width: z.number().int().positive().max(VALIDATION_THUMBNAIL_MAX_SIDE), height: z.number().int().positive().max(VALIDATION_THUMBNAIL_MAX_SIDE),
});

const binary = { sha256: digest, byteLength: z.number().int().positive().max(2 * GIB) };
const pictureSize = { width: z.number().int().positive().max(16384), height: z.number().int().positive().max(16384) };
const stillTypes = ["image/png", "image/jpeg", "image/webp"];
export const nativeValidationEvidenceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("font"), ...binary, format: z.enum(["ttf", "otf", "woff2"]),
    family: z.string().min(1).max(120), style: z.string().min(1).max(80), weight: z.number().int().min(100).max(900), face: validatedFontFaceSchema }),
  // `converted` is true when the stored bytes are not the uploaded bytes (an SVG or a one-frame GIF stored as PNG).
  // An animated GIF is an image with one loop's `durationSec` and its `frameCount`. `thumbnail` is absent only
  // when the caller asked for none (generated images).
  z.strictObject({ kind: z.literal("visual"), ...binary,
    contentType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif", "video/mp4", "video/quicktime"]),
    mediaKind: z.enum(["image", "video"]), ...pictureSize,
    durationSec: z.number().finite().positive().max(86400).nullable(),
    frameCount: z.number().int().min(2).max(1000).optional(),
    converted: z.boolean(), thumbnail: thumbnailFacts.optional(),
  }).refine(value => value.width * value.height <= 40_000_000 && (
    value.contentType === "image/gif"
      ? value.mediaKind === "image" && value.durationSec !== null && value.durationSec >= 0.1 && value.durationSec <= 60 && value.frameCount !== undefined
      : value.frameCount === undefined && (value.mediaKind === "image"
        ? value.durationSec === null && stillTypes.includes(value.contentType)
        : value.durationSec !== null && value.contentType.startsWith("video/")))),
  // A frame extracted from a project video (thumbnail-frame operations), not a library thumbnail.
  z.strictObject({ kind: z.literal("thumbnail"), ...binary,
    contentType: z.enum(["image/png", "image/jpeg", "image/webp"]), mediaKind: z.literal("image"), ...pictureSize, durationSec: z.null(),
  }).refine(value => value.width * value.height <= 40_000_000),
  z.strictObject({ kind: z.literal("audio"), ...binary, contentType: audioUploadContentTypeSchema,
    durationSec: z.number().finite().positive().max(86400) }),
]);

export type NativeValidationInput = z.infer<typeof nativeValidationInputSchema>;
export type NativeValidationEvidence = z.infer<typeof nativeValidationEvidenceSchema>;
