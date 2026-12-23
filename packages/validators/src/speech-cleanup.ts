import { z } from "zod";
import type { ClipWindow } from "./edit-ranges";
import { joinTranscriptWords } from "./text-script";
import type { TranscriptUtterance, TranscriptWord } from "./transcript";

// Speech cleanup v2 (plan `.scratch/cleanup-vs-opus/plan.md`): one setting
// with two modes. Rule-based cleanup is free and deterministic; AI cleanup
// sends the clip's words to a model once and filters its tagged removals by
// level in code. Both end as ordinary `deletedRanges`.

/** Bump when the AI prompt, schema or guards change: it is part of the
 *  analysis subject hash, so a cached result never outlives its contract. */
export const SPEECH_CLEANUP_CONTRACT_VERSION = 2;

export const SPEECH_CLEANUP_PAUSE_LEVELS = ["light", "balanced", "aggressive"] as const;
export type SpeechCleanupPauseLevel = (typeof SPEECH_CLEANUP_PAUSE_LEVELS)[number];
export const speechCleanupPausesSchema = z.enum(["off", ...SPEECH_CLEANUP_PAUSE_LEVELS]);
export type SpeechCleanupPauses = z.infer<typeof speechCleanupPausesSchema>;

/** The Rule-based pause slider's range, in seconds of transcript gap. */
export const SPEECH_CLEANUP_MIN_PAUSE_SEC = 0.3;
export const SPEECH_CLEANUP_MAX_PAUSE_SEC = 3.0;

export const ruleSpeechCleanupPausesSchema = z.union([
  speechCleanupPausesSchema,
  z.strictObject({ minPauseSec: z.number().min(SPEECH_CLEANUP_MIN_PAUSE_SEC).max(SPEECH_CLEANUP_MAX_PAUSE_SEC) }),
]);
export type RuleSpeechCleanupPauses = z.infer<typeof ruleSpeechCleanupPausesSchema>;

/** Rule-based word categories. `stutter` is English function-word stutters;
 *  every other repeat is `stutter_content`. The phrases are English only. */
export const RULE_FILLER_CATEGORIES = [
  "hesitation",
  "stutter",
  "stutter_content",
  "you_know",
  "i_mean",
  "kind_of_sort_of",
  "like",
  "yeah",
] as const;
export type RuleFillerCategory = (typeof RULE_FILLER_CATEGORIES)[number];
export const ruleFillerCategorySchema = z.enum(RULE_FILLER_CATEGORIES);
export const DEFAULT_RULE_FILLER_CATEGORIES: readonly RuleFillerCategory[] = ["hesitation", "stutter"];

export const aiSpeechCleanupFillersSchema = z.enum(["off", "light", "balanced"]);
export type AiSpeechCleanupFillers = z.infer<typeof aiSpeechCleanupFillersSchema>;

/** What an AI cleanup applies; none of it changes what the model is asked. */
export const aiSpeechCleanupOptionsSchema = z.strictObject({
  pauses: speechCleanupPausesSchema,
  fillers: aiSpeechCleanupFillersSchema,
  badTakes: z.boolean(),
});
export type AiSpeechCleanupOptions = z.infer<typeof aiSpeechCleanupOptionsSchema>;

const offSpeechCleanupSchema = z.strictObject({ mode: z.literal("off") });
const ruleSpeechCleanupSchema = z.strictObject({
  mode: z.literal("rule"),
  pauses: ruleSpeechCleanupPausesSchema,
  fillers: z
    .array(ruleFillerCategorySchema)
    .max(RULE_FILLER_CATEGORIES.length)
    .refine((values) => new Set(values).size === values.length, "Each filler category appears once"),
});
const aiSpeechCleanupSchema = z.strictObject({
  mode: z.literal("ai"),
  pauses: speechCleanupPausesSchema,
  fillers: aiSpeechCleanupFillersSchema,
  badTakes: z.boolean(),
});

/** The speech cleanup setting. Omitted means off: nothing spends credits
 *  unless a caller names the mode. */
export const speechCleanupSettingsSchema = z
  .discriminatedUnion("mode", [offSpeechCleanupSchema, ruleSpeechCleanupSchema, aiSpeechCleanupSchema])
  .default({ mode: "off" });
export type SpeechCleanupSettings = z.output<typeof speechCleanupSettingsSchema>;
export type RuleSpeechCleanupSettings = Extract<SpeechCleanupSettings, { mode: "rule" }>;
export type AiSpeechCleanupSettings = Extract<SpeechCleanupSettings, { mode: "ai" }>;

/** What turning cleanup on selects first, per mode. */
export function defaultAiSpeechCleanup(): AiSpeechCleanupSettings {
  return { mode: "ai", pauses: "balanced", fillers: "balanced", badTakes: true };
}
export function defaultRuleSpeechCleanup(): RuleSpeechCleanupSettings {
  return { mode: "rule", pauses: "balanced", fillers: [...DEFAULT_RULE_FILLER_CATEGORIES] };
}

/** Whether these settings ask the model anything, and so can cost credits: AI pauses alone never do. */
export function speechCleanupAsksModel(settings: SpeechCleanupSettings): settings is AiSpeechCleanupSettings {
  return settings.mode === "ai" && (settings.fillers !== "off" || settings.badTakes);
}

/** The Rule-based cleanup a clip gets when its AI cleanup fails, times out or
 *  is rejected by the guards: same pauses, default word categories when the
 *  AI was asked for fillers. */
export function ruleFallbackForAi(settings: Pick<AiSpeechCleanupSettings, "pauses" | "fillers">): RuleSpeechCleanupSettings {
  return { mode: "rule", pauses: settings.pauses, fillers: settings.fillers === "off" ? [] : [...DEFAULT_RULE_FILLER_CATEGORIES] };
}

/** Seconds debited for an AI cleanup of a clip window: whole started minutes,
 *  from integer milliseconds so 60.000 s is one minute and 60.001 s two. */
export function speechCleanupDebitSeconds(windowMs: number): number {
  if (!Number.isInteger(windowMs) || windowMs < 0) throw new RangeError("windowMs must be a non-negative integer");
  return Math.ceil(windowMs / 60_000) * 60;
}

// ---------- words ----------

/** One transcript word inside a clip window. `id` is its ordinal among the
 *  window's words in utterance order: the id the AI sees and every item
 *  names. `turn` counts contiguous same-speaker runs. */
export interface CleanupWord {
  id: number;
  text: string;
  startSec: number;
  endSec: number;
  speaker: number;
  turn: number;
  /** The transcript word itself, for identity-keyed helpers. */
  source: TranscriptWord;
}

/** Words count as inside the window within this margin (clip edges are cut
 *  between words, and word times are rounded). */
const WINDOW_WORD_SLACK_SEC = 0.05;

/**
 * The clip's source word list: the one list every AI item's word ids and
 * texts refer to. The server asks the model with it, generation applies with
 * it, and the Studio must build it from the same source utterances and clip
 * window (never from edited captions or the editor's clamped slice). Items
 * are applied through `resolveAiCleanupItems`, which also catches any list
 * that differs anyway.
 */
export function speechCleanupWords(utterances: readonly TranscriptUtterance[], window: ClipWindow): CleanupWord[] {
  const out: CleanupWord[] = [];
  let turn = -1;
  let lastSpeaker: number | undefined;
  for (const utterance of utterances) {
    for (const word of utterance.words) {
      if (word.startSec < window.startSec - WINDOW_WORD_SLACK_SEC || word.endSec > window.endSec + WINDOW_WORD_SLACK_SEC) continue;
      const speaker = utterance.speaker ?? 0;
      if (speaker !== lastSpeaker) {
        turn += 1;
        lastSpeaker = speaker;
      }
      out.push({ id: out.length, text: word.word, startSec: word.startSec, endSec: word.endSec, speaker, turn, source: word });
    }
  }
  return out;
}

export function cleanupWordsText(words: readonly CleanupWord[]): string {
  return joinTranscriptWords(words.map((word) => ({ word: word.text, ...(word.source.spaceBefore === undefined ? {} : { spaceBefore: word.source.spaceBefore }) })));
}

/** Letters and digits only, NFKC, lower case: how cleanup compares tokens. */
export function cleanupTokenKey(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}]/gu, "").trim();
}

// ---------- AI wire contract (Studio analyze route) ----------

export const AI_CLEANUP_KINDS = ["hesitation", "discourse_filler", "repeat", "false_start", "bad_take"] as const;
export type AiCleanupKind = (typeof AI_CLEANUP_KINDS)[number];
export const aiCleanupKindSchema = z.enum(AI_CLEANUP_KINDS);

/** An AI removal that passed every guard, on the window's word ids.
 *  `startSec`/`endSec` span its words (not the cut, which depends on the
 *  pause level and on which neighbouring items are kept). */
export const aiCleanupItemSchema = z.strictObject({
  id: z.string().min(1).max(64),
  kind: aiCleanupKindSchema,
  fromWordId: z.number().int().nonnegative(),
  toWordId: z.number().int().nonnegative(),
  startSec: z.number().nonnegative(),
  endSec: z.number().nonnegative(),
  text: z.string().max(4_000),
});
export type AiCleanupItem = z.infer<typeof aiCleanupItemSchema>;

/** Why an AI cleanup gave no AI result. The clip then gets Rule-based cleanup
 *  and nothing is charged. */
export const SPEECH_CLEANUP_FALLBACK_REASONS = ["too_long", "over_limit", "invalid_response", "provider_failed", "timeout"] as const;
export type SpeechCleanupFallbackReason = (typeof SPEECH_CLEANUP_FALLBACK_REASONS)[number];
export const speechCleanupFallbackReasonSchema = z.enum(SPEECH_CLEANUP_FALLBACK_REASONS);

export const analyzeSpeechCleanupRequestSchema = z.strictObject({
  /** The editor revision the analysis is for; pending edits are flushed first. */
  editorRevision: z.number().int().nonnegative(),
  settings: aiSpeechCleanupOptionsSchema,
});
export type AnalyzeSpeechCleanupRequest = z.infer<typeof analyzeSpeechCleanupRequestSchema>;

export const analyzeSpeechCleanupResponseSchema = z.strictObject({
  analysisId: z.string().min(1),
  /** ok: items to review. nothing: a valid answer with nothing to remove
   *  (free). fallback: no AI result, see `fallbackReason`; not charged. */
  status: z.enum(["ok", "nothing", "fallback"]),
  fallbackReason: speechCleanupFallbackReasonSchema.optional(),
  charge: z.strictObject({ credits: z.number().int().nonnegative(), cached: z.boolean() }),
  items: z.array(aiCleanupItemSchema),
});
export type AnalyzeSpeechCleanupResponse = z.infer<typeof analyzeSpeechCleanupResponseSchema>;

// ---------- applying items to a word list ----------

/** Item times come from the same source floats; this only absorbs rounding. */
const ITEM_TIME_TOLERANCE_SEC = 0.0015;

export type AiCleanupItemRejection = "timing_mismatch" | "text_mismatch";

/**
 * Maps AI items onto `words` (from `speechCleanupWords`) by time, not by
 * ordinal: an item resolves to the words whose first one starts at its
 * `startSec`, whose last one ends at its `endSec`, with as many words as the
 * item names and exactly its `text`. Anything else is rejected and must not be
 * cut, so a shifted or edited list never cuts another occurrence:
 * `timing_mismatch` when no such span exists, `text_mismatch` when the span is
 * there but its words differ.
 */
export function resolveAiCleanupItems<T extends AiCleanupItem>(
  words: readonly CleanupWord[],
  items: readonly T[],
): { resolved: { item: T; wordIds: number[] }[]; rejected: { item: T; reason: AiCleanupItemRejection }[] } {
  const resolved: { item: T; wordIds: number[] }[] = [];
  const rejected: { item: T; reason: AiCleanupItemRejection }[] = [];
  const near = (a: number, b: number) => Math.abs(a - b) <= ITEM_TIME_TOLERANCE_SEC;
  for (const item of items) {
    const count = item.toWordId - item.fromWordId + 1;
    const spans: number[][] = [];
    if (count >= 1) {
      for (let first = 0; first + count <= words.length; first++) {
        if (near(words[first]!.startSec, item.startSec) && near(words[first + count - 1]!.endSec, item.endSec)) {
          spans.push(Array.from({ length: count }, (_, k) => first + k));
        }
      }
    }
    // The item's own ordinal first, when it still fits.
    spans.sort((a, b) => Number(b[0] === item.fromWordId) - Number(a[0] === item.fromWordId));
    const match = spans.find((ids) => cleanupWordsText(ids.map((id) => words[id]!)) === item.text);
    if (match) resolved.push({ item, wordIds: match });
    else rejected.push({ item, reason: spans.length > 0 ? "text_mismatch" : "timing_mismatch" });
  }
  return { resolved, rejected };
}

/** What a settled Speech Cleanup Analysis stores and replays: every accepted
 *  item, whatever the level (levels filter in the client, free). */
export const speechCleanupAnalysisResultSchema = z.strictObject({
  status: z.enum(["ok", "nothing"]),
  items: z.array(aiCleanupItemSchema).max(2_000),
});
export type SpeechCleanupAnalysisResult = z.infer<typeof speechCleanupAnalysisResultSchema>;
