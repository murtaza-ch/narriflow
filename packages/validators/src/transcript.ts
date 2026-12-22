import { z } from "zod";

export const transcriptStatusSchema = z.enum([
  "queued",
  "processing",
  "completed",
  "failed",
]);

export const transcriptExportFormatSchema = z.enum(["txt", "srt", "vtt"]);

export const transcriptWordSchema = z.object({
  word: z.string().min(1),
  startSec: z.number().nonnegative(),
  endSec: z.number().nonnegative(),
  confidence: z.number().min(0).max(1).nullable(),
  /**
   * Whether the provider put a space before this word. Absent when unknown
   * (older transcripts, hand-edited words); `joinTranscriptWords` then falls
   * back to the script rule. Scribe sends zh/ja per character and Thai with
   * spaces only between phrases, so joining cannot be inferred from the token.
   */
  spaceBefore: z.boolean().optional(),
});

export const transcriptUtteranceSchema = z.object({
  index: z.number().int().nonnegative(),
  speaker: z.number().int().nonnegative().nullable(),
  speakerLabel: z.string().min(1),
  startSec: z.number().nonnegative(),
  endSec: z.number().nonnegative(),
  text: z.string().min(1),
  confidence: z.number().min(0).max(1).nullable(),
  words: z.array(transcriptWordSchema).default([]),
});

/** Most audio events a transcript stores. A three-hour music-heavy source
 *  measured 117 (Spike 0, S0.3); the cap only bounds a pathological result. */
export const AUDIO_EVENTS_MAX = 5_000;
export const AUDIO_EVENT_LABEL_MAX = 80;

/** A tagged non-speech sound (laughter, applause, music) from Scribe's
 *  `audio_event` tokens, on the transcript clock. Never a word, caption or
 *  prompt input: speech cleanup only keeps its audio. */
export const audioEventSchema = z.strictObject({
  startSec: z.number().finite().nonnegative(),
  endSec: z.number().finite().nonnegative(),
  label: z.string().max(AUDIO_EVENT_LABEL_MAX),
}).refine((event) => event.endSec > event.startSec, "An audio event ends after it starts");

/** Ordered by start. Stored as `Transcript.audioEventsJson`: null when not
 *  measured, [] when measured none. */
export const audioEventsSchema = z.array(audioEventSchema).max(AUDIO_EVENTS_MAX)
  .refine((events) => events.every((event, index) => index === 0 || events[index - 1]!.startSec <= event.startSec), "Audio events are ordered by start");
export type AudioEvent = z.infer<typeof audioEventSchema>;

export const transcriptSnapshotSchema = z.object({
  projectId: z.string().uuid(),
  status: transcriptStatusSchema,
  provider: z.string().nullable(),
  providerModel: z.string().nullable(),
  providerJobId: z.string().nullable(),
  languageCode: z.string().nullable(),
  languageConfidence: z.number().min(0).max(1).nullable(),
  text: z.string().nullable(),
  utterances: z.array(transcriptUtteranceSchema),
  speakerCount: z.number().int().nullable(),
  durationSeconds: z.number().int().nullable(),
  errorCode: z.string().nullable(),
  completedAt: z.string().datetime().nullable(),
  updatedAt: z.string().datetime().nullable(),
});

export type TranscriptWord = z.infer<typeof transcriptWordSchema>;
export type TranscriptStatus = z.infer<typeof transcriptStatusSchema>;
export type TranscriptExportFormat = z.infer<
  typeof transcriptExportFormatSchema
>;
export type TranscriptUtterance = z.infer<typeof transcriptUtteranceSchema>;
export type TranscriptSnapshot = z.infer<typeof transcriptSnapshotSchema>;

function transcriptWordsEqual(
  left: TranscriptWord,
  right: TranscriptWord,
): boolean {
  return (
    left === right ||
    (left.word === right.word &&
      left.startSec === right.startSec &&
      left.endSec === right.endSec &&
      left.confidence === right.confidence &&
      left.spaceBefore === right.spaceBefore)
  );
}

function transcriptUtterancesEqual(
  left: TranscriptUtterance,
  right: TranscriptUtterance,
): boolean {
  if (left === right) return true;
  if (
    left.index !== right.index ||
    left.speaker !== right.speaker ||
    left.speakerLabel !== right.speakerLabel ||
    left.startSec !== right.startSec ||
    left.endSec !== right.endSec ||
    left.text !== right.text ||
    left.confidence !== right.confidence ||
    left.words.length !== right.words.length
  ) {
    return false;
  }
  return left.words.every((word, index) =>
    transcriptWordsEqual(word, right.words[index]!),
  );
}

/** Order-sensitive equality for canonical transcript slices. */
export function transcriptSlicesEqual(
  left: readonly TranscriptUtterance[],
  right: readonly TranscriptUtterance[],
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  return left.every((utterance, index) =>
    transcriptUtterancesEqual(utterance, right[index]!),
  );
}
