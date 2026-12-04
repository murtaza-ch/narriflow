import { z } from "zod";
import { clipLayoutEvidenceFailureSchema, clipLayoutEvidenceSchema } from "./layout-evidence";
import { sourceProbeSchema, mediaFactsSchema } from "./source-probe";
import { transcriptUtteranceSchema } from "./transcript";

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const clipPreparationObjectSchema = z.strictObject({
  storageKey: z.string().min(1).max(1024), etag: z.string().min(1).max(160).regex(/^"[^\r\n"]+"$/),
  byteLength: z.number().int().positive().safe().max(10 * 1024 ** 3), sha256,
});

/**
 * Sealed in R2. A preparation is bound to the source, the padded window, the
 * source speech inside it and the engine, never to a Clip Editor Document:
 * neither captions nor scoped URLs enter Workflow state. The audiogram colour
 * is the one document value the output bakes in, and only for audio-only sources.
 */
export const clipPreparationInputFields = z.strictObject({
  version: z.literal(2), kind: z.literal("prepare_clip"),
  preparationId: z.string().uuid(), projectId: z.string().uuid(), clipId: z.string().uuid(),
  sourceRevision: z.number().int().positive(),
  toolchainFingerprint: sha256, engineHash: sha256, bindingHash: sha256,
  source: clipPreparationObjectSchema,
  sourceProbe: sourceProbeSchema.extend({ facts: mediaFactsSchema }),
  /** The padded source window the proxy and the layout evidence are cut over, in whole milliseconds. */
  window: z.strictObject({ startMs: z.number().int().nonnegative().safe(), endMs: z.number().int().positive().safe() }),
  /** Source utterances overlapping the window (`clipPreparationSpeech`). Speech statistics only. */
  speech: z.array(transcriptUtteranceSchema).max(20_000),
  /** The caption highlight colour the audiogram proxy bakes in; null for a source with video. */
  audiogramColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullable(),
});
export const clipPreparationInputSchema = clipPreparationInputFields.superRefine((value, context) => {
  if (value.window.endMs <= value.window.startMs) context.addIssue({ code: "custom", path: ["window"], message: "Window must have a positive length" });
  if ((value.sourceProbe.video === null) !== (value.audiogramColor !== null))
    context.addIssue({ code: "custom", path: ["audiogramColor"], message: "Only an audio-only source carries an audiogram colour" });
});
export type ClipPreparationInput = z.infer<typeof clipPreparationInputSchema>;
export type ClipPreparationObject = z.infer<typeof clipPreparationObjectSchema>;

/** One sealed preparation outcome, read and validated before domain locks. */
export const clipPreparationResultSchema = z.strictObject({
  version: z.literal(1), preparationId: z.string().uuid(), bindingHash: sha256,
  preview: z.strictObject({ artifactId: z.string().uuid(), startSec: z.number().finite().nonnegative(), durationSec: z.number().finite().positive() }),
  peaks: z.discriminatedUnion("state", [
    z.strictObject({ state: z.literal("ready"), artifactId: z.string().uuid() }),
    z.strictObject({ state: z.literal("unavailable"), reason: z.enum(["no_audio", "peaks_unavailable"]) }),
  ]),
  /** `Clip.layoutEvidence`; null when the source has no video. */
  layout: z.union([clipLayoutEvidenceSchema, clipLayoutEvidenceFailureSchema]).nullable(),
}).refine(value => value.peaks.state !== "ready" || value.peaks.artifactId !== value.preview.artifactId, "Preview and peaks require distinct assigned artifacts");
export type ClipPreparationResult = z.infer<typeof clipPreparationResultSchema>;


/** Sealed once on normal completion or validated restore transformation. This
 * references verified outputs without inventing a native owner for reused work. */
export const clipPreparationReadyObjectsSchema = z.strictObject({
  preview: clipPreparationObjectSchema,
  peaks: clipPreparationObjectSchema.nullable(),
  manifest: clipPreparationObjectSchema,
}).refine(value => value.preview.byteLength <= 512 * 1024 ** 2 && value.manifest.byteLength <= 1024 ** 2 &&
  (value.peaks === null || value.peaks.byteLength <= 256 * 1024), "Preparation output bounds");
export type ClipPreparationReadyObjects = z.infer<typeof clipPreparationReadyObjectsSchema>;
