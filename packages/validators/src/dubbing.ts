import { z } from "zod";
import { clipAspectRatioSchema } from "./clip";

export const dubStatusSchema = z.enum([
  "queued",
  "processing",
  "completed",
  "failed",
]);

/** The languages a dub can be made in, in the order the app lists them. What the
 *  translation and the voice are told about each one: `dubbing-policy.ts`. */
export const DUB_LANGUAGES = [
  { code: "es", label: "Spanish (Latin America)" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "pt", label: "Portuguese (Brazil)" },
  { code: "it", label: "Italian" },
  { code: "hi", label: "Hindi" },
  { code: "ur", label: "Urdu" },
  { code: "ar", label: "Arabic" },
  { code: "ja", label: "Japanese" },
  { code: "ko", label: "Korean" },
  { code: "id", label: "Indonesian" },
  { code: "tr", label: "Turkish" },
  { code: "ru", label: "Russian" },
  { code: "en", label: "English" },
] as const;
export type DubTargetLanguage = (typeof DUB_LANGUAGES)[number]["code"];
export const dubTargetLanguageSchema = z.enum(DUB_LANGUAGES.map((language) => language.code));

/** The voice's gender is shown and also decides the translation's grammar
 *  ("estoy cansada" / "estoy cansado"). */
export const DUB_VOICES = [
  { id: "marin", label: "Marin", gender: "female" },
  { id: "coral", label: "Coral", gender: "female" },
  { id: "shimmer", label: "Shimmer", gender: "female" },
  { id: "cedar", label: "Cedar", gender: "male" },
  { id: "ash", label: "Ash", gender: "male" },
  { id: "echo", label: "Echo", gender: "male" },
] as const;
export type DubVoice = (typeof DUB_VOICES)[number]["id"];
export const dubVoiceSchema = z.enum(DUB_VOICES.map((voice) => voice.id));

/** Any language a transcript can be in: what a dub is made from. */
export const dubLanguageCodeSchema = z
  .string()
  .trim()
  .min(2)
  .max(16)
  .regex(/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i)
  .transform((value) => value.toLowerCase());

/** The dub's video is its dub-bound export: `none` until one exists. */
export const dubVideoStatusSchema = z.enum(["none", "rendering", "ready", "failed"]);

export const dubVideoSchema = z.object({
  status: dubVideoStatusSchema,
  errorCode: z.string().nullable(),
});

export const requestClipDubSchema = z.object({
  clipId: z.string().uuid(),
  aspectRatio: clipAspectRatioSchema.default("9:16"),
  targetLanguageCode: dubTargetLanguageSchema,
  voice: dubVoiceSchema.default("marin"),
  /** The price the person was shown, 0 for a voice they already have. A dub that costs more now is refused. */
  quotedCredits: z.number().int().nonnegative(),
});

export const clipDubQuoteQuerySchema = z.object({ clipId: z.string().uuid() });

/** What dubbing a clip costs as it is now. A voice in `freeVoices` was already paid for: the same words in
 *  another format, or after an edit that leaves the words alone, cost nothing. */
export const clipDubQuoteSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("priced"),
    credits: z.number().int().positive(),
    freeVoices: z.array(z.object({ targetLanguageCode: dubTargetLanguageSchema, voice: dubVoiceSchema })),
  }),
  z.object({ kind: z.literal("refused"), message: z.string() }),
]);

/** The credits a dub of this language and voice costs under a quote. */
export function quotedDubCredits(
  quote: Extract<ClipDubQuote, { kind: "priced" }>,
  dub: { targetLanguageCode: DubTargetLanguage; voice: DubVoice },
): number {
  return quote.freeVoices.some((free) => free.targetLanguageCode === dub.targetLanguageCode && free.voice === dub.voice)
    ? 0
    : quote.credits;
}

export const clipDubSnapshotSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  clipId: z.string().uuid(),
  aspectRatio: clipAspectRatioSchema,
  targetLanguageCode: dubTargetLanguageSchema,
  voice: dubVoiceSchema,
  provider: z.string(),
  model: z.string(),
  status: dubStatusSchema,
  transcriptText: z.string().nullable(),
  translatedText: z.string().nullable(),
  hasAudioAsset: z.boolean(),
  hasVideoAsset: z.boolean(),
  video: dubVideoSchema,
  audioSizeBytes: z.number().nullable(),
  renderSizeBytes: z.number().nullable(),
  durationSec: z.number().nullable(),
  errorCode: z.string().nullable(),
  completedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});

export const dubDownloadQuerySchema = z.object({
  asset: z.enum(["video", "audio"]).default("video"),
});

export type DubStatus = z.infer<typeof dubStatusSchema>;
export type DubVideo = z.infer<typeof dubVideoSchema>;
export type RequestClipDubInput = z.infer<typeof requestClipDubSchema>;
export type ClipDubQuote = z.infer<typeof clipDubQuoteSchema>;
export type ClipDubSnapshot = z.infer<typeof clipDubSnapshotSchema>;
export type DubDownloadQuery = z.infer<typeof dubDownloadQuerySchema>;
