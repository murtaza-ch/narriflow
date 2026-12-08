import { z } from "zod";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const metric = z.number().finite().min(0).max(10);
/** A font face the Worker's parser read from the stored file (`worker-font-parser.ts`). */
export const validatedFontFaceSchema = z.strictObject({
  name: z.string().min(1).max(120), file: z.literal(""),
  assName: z.string().min(1).max(256).regex(/^[^,\\{}\r\n]+$/),
  weight: z.number().int().min(100).max(900), style: z.enum(["normal", "italic"]),
  ascent: metric, descent: metric, capHeight: metric,
}).refine(value => value.ascent + value.descent > 0);

/** The largest Asset Library tile: the browser draws it, the upload's `complete` stores it. */

const binary = { sha256: digest, byteLength: z.number().int().positive().max(2 * 1024 ** 3) };
const pictureSize = { width: z.number().int().positive().max(16384), height: z.number().int().positive().max(16384) };
/** What the media worker's `asset_validation` function proves about a still image it wrote or was given. */
export const nativeValidationEvidenceSchema = z.discriminatedUnion("kind", [
  // A generated image, stored as the provider returned it.
  z.strictObject({ kind: z.literal("visual"), ...binary,
    contentType: z.enum(["image/png", "image/jpeg", "image/webp"]), mediaKind: z.literal("image"), ...pictureSize,
    durationSec: z.null(), converted: z.literal(false),
  }).refine(value => value.width * value.height <= 40_000_000),
  // A frame extracted from a project video (thumbnail-frame operations).
  z.strictObject({ kind: z.literal("thumbnail"), ...binary,
    contentType: z.enum(["image/png", "image/jpeg", "image/webp"]), mediaKind: z.literal("image"), ...pictureSize, durationSec: z.null(),
  }).refine(value => value.width * value.height <= 40_000_000),
]);

export type NativeValidationEvidence = z.infer<typeof nativeValidationEvidenceSchema>;
