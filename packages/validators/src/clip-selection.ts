import { z } from "zod";
import { captionPresetSchema } from "./caption-preset";
import { encodedPauseRangesSchema } from "./clip-cleanup";
import { captionEmojiPicksSchema } from "./emoji-tagging";
import { clipCategorySchema, clipDetectionLlmResponseSchema } from "./clip";
import { clipLengthRangesSchema, contentPackSchema, EXPLICIT_CLIP_LENGTH_RANGES } from "./content-pack";
import { studioEditsSchema } from "./studio-edits";
import { brandTitleSchema } from "./text-layer";
import { sceneBlockSchema } from "./timed-edits";
import { speechCleanupSettingsSchema } from "./speech-cleanup";
import { audioEventsSchema, transcriptUtteranceSchema } from "./transcript";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const positive = z.number().finite().positive();
export const clipSelectionParentSchema = z.strictObject({ id: z.uuid(), projectId: z.uuid(), generation: z.number().int().positive(), deploymentEpoch: z.number().int().positive(), inputHash: hash });
const familyPromptsSchema = z.strictObject({ proposer: z.string().min(1), editor: z.string().min(1) });
export const clipSelectionInputSchema = z.strictObject({
  version: z.literal(8),
  parent: clipSelectionParentSchema,
  transcript: z.strictObject({ id: z.uuid(), generation: z.number().int().positive(), attemptId: z.uuid().nullable(), contentHash: hash,
    sourceRevision: z.number().int().positive(), sourceAudioId: z.uuid().nullable(), sourceAudioBindingHash: hash.nullable() })
    .refine(value => (value.sourceAudioId === null) === (value.sourceAudioBindingHash === null)),
  planning: z.strictObject({ projectTitle: z.string(), contentPack: contentPackSchema, sourceDurationSec: positive.nullable(), sourceProbeDurationSec: positive.nullable(),
    utterances: z.array(transcriptUtteranceSchema), fullText: z.string(), speakerCount: z.number().int().nonnegative().nullable(), sourceLanguageCode: z.string().nullable(), audienceDataLine: z.string().nullable() }),
  editor: z.strictObject({ captionPreset: captionPresetSchema, studioEdits: studioEditsSchema, sourceDurationSec: positive.nullable(), wholeSource: z.boolean(),
    /** Speech cleanup for every clip of the run, with the source's measurements: encoded Pause Ranges and tagged
     * audio events, each null when not measured. */
    cleanup: z.strictObject({ settings: speechCleanupSettingsSchema, pauseRanges: encodedPauseRangesSchema.nullable(), audioEvents: audioEventsSchema.nullable(),
      languageCode: z.string().nullable() }),
    /** AI emoji picks over the whole source, frozen at preparation when the pack adds emojis; null when tagging did not run or did not fit. */
    emojiPicks: captionEmojiPicksSchema.nullable().default(null),
    /** The project's brand title settings, frozen at preparation; null is the built-in default. */
    title: brandTitleSchema.nullable().default(null),
    /** The Brand Profile's default intro and outro, frozen at preparation when the Workspace has `brand.defaultScenes`; anchors are set per clip. */
    defaultScenes: z.strictObject({ intro: sceneBlockSchema.nullable(), outro: sceneBlockSchema.nullable() }) }),
  provider: z.strictObject({ model: z.string().min(1).max(100), reasoningEffort: z.string().min(1).max(40), maxOutputTokens: z.number().int().positive() }),
  /** One prompt set for each family the chosen clip lengths use. */
  systemPrompts: z.strictObject({ short: familyPromptsSchema.optional(), long: familyPromptsSchema.optional(), chapter: familyPromptsSchema.optional() })
    .refine(value => value.short || value.long || value.chapter, "A selection needs a prompt set"),
  responseSchemaHash: hash,
  /** The editor pass's settings and user template, frozen like the proposer's. Its output ceiling depends on the pool, so it is not frozen here. */
  editorPass: z.strictObject({ provider: z.strictObject({ model: z.string().min(1).max(100), reasoningEffort: z.string().min(1).max(40) }),
    userTemplate: z.string().min(1), responseSchemaHash: hash, requestVersion: z.number().int().positive() }),
});
/** The most independent proposer-plus-editor samples of the whole source one run makes, merged at finalization (ADR 0033).
 * A run's own count is its plan's `passes`. */
export const CLIP_SELECTION_MAX_PASSES = 5;
/** Plan windows of at most 30 minutes: a source of up to 3 hours. */
export const CLIP_SELECTION_MAX_WINDOWS = 6;
/** The most proposer rows one run has. A row's `windowCount` is its run's own count, passes × plan windows. */
export const CLIP_SELECTION_MAX_PROPOSER_ROWS = CLIP_SELECTION_MAX_PASSES * CLIP_SELECTION_MAX_WINDOWS;
/** A proposer result binds its row's slot, `pass × plan windows + plan window`. */
export const clipSelectionResultBindingSchema = z.strictObject({ parentId: z.uuid(), parentGeneration: z.number().int().positive(), selectionHash: hash,
  windowIndex: z.number().int().min(0).max(CLIP_SELECTION_MAX_PROPOSER_ROWS - 1) });
export const clipSelectionResultSchema = clipSelectionResultBindingSchema.extend({ version: z.literal(1), clips: clipDetectionLlmResponseSchema.shape.clips,
  tokensUsed: z.number().int().nonnegative(), providerRequestId: z.string().max(160).nullable() }).strict();
/* The editor pass reads the proposer pool and picks, re-cuts, scores, ranks and titles the clips. */

/** One `candidates` item of the editor's answer, as the provider returns it. */
export const clipEditorVerdictSchema = z.strictObject({
  candidate_id: z.number().int().min(1),
  point: z.string().min(1),
  flaw: z.enum(["none", "opening_needs_context", "payoff_missing", "runs_past_payoff", "corrected_later", "housekeeping", "weak_moment", "wrong_length"]),
  duplicate_of: z.number().int().min(0),
  score: z.number().int().min(1).max(100),
});

export const clipEditorRejectReasonSchema = z.enum(["invalid_item", "invalid_span", "invalid_rank_or_payoff", "crosses_unseen_transcript", "same_candidate",
  "duration_out_of_bounds", "empty_title", "invalid_scores", "outside_source_window", "stored_window_invalid"]);

/** Array limits that keep the encoded editor result under its 1 MiB cap. Free text is clamped by the builder.
 * A row delivers at most one clip per candidate, so the candidate limit bounds its clips too. */
export const CLIP_EDITOR_MAX_CANDIDATES = 200;
export const CLIP_EDITOR_AUDIT_REJECTED_MAX = 100;

const count = z.number().int().nonnegative();
const score = z.number().int().min(1).max(100);
const seconds = z.number().finite().nonnegative();

/** What one editor row was shown and what it answered: the one stored form of its answer. The rows'
 * accepted clips are merged at finalization; the merge is not stored. */
export const clipSelectionAuditSchema = z.strictObject({
  version: z.literal(2),
  promptVersion: z.string().min(1).max(20),
  editor: z.strictObject({ model: z.string().min(1).max(100), reasoningEffort: z.string().min(1).max(40) }),
  proposer: z.strictObject({ model: z.string().min(1).max(100), tokensUsed: count }),
  clipLengthRanges: clipLengthRangesSchema, contextSec: seconds,
  delivered: z.number().int().min(0).max(CLIP_EDITOR_MAX_CANDIDATES),
  outcome: z.enum(["delivered", "no_valid_cuts"]),
  candidates: z.array(z.strictObject({ id: z.number().int().min(1), windowIndex: z.number().int().min(0).max(CLIP_SELECTION_MAX_WINDOWS - 1), rawStartSec: seconds, rawEndSec: seconds,
    startSentence: count, endSentence: count, title: z.string(), category: clipCategorySchema, hookStrength: score, emotionalIntensity: score,
    storyCompleteness: score, reasoning: z.string() })).max(CLIP_EDITOR_MAX_CANDIDATES),
  droppedCandidates: z.array(z.strictObject({ rawStartSec: seconds, rawEndSec: seconds, reason: z.literal("invalid_span") })).max(CLIP_EDITOR_MAX_CANDIDATES),
  verdicts: z.array(z.strictObject({ candidateId: z.number().int().min(1), point: z.string(), flaw: clipEditorVerdictSchema.shape.flaw,
    duplicateOf: count, score })).max(CLIP_EDITOR_MAX_CANDIDATES),
  clips: z.array(z.strictObject({ rank: z.number().int().min(1), editorRank: z.number().int().min(1), candidateId: z.number().int().min(1),
    startSentence: count, endSentence: count, payoffSentence: count, startSec: seconds, endSec: seconds, title: z.string().min(1), why: z.string(),
    hookScore: score, completenessScore: score, momentScore: score, overallScore: score, hookMatchesOpening: z.boolean(), scoreInversion: z.boolean() })).max(CLIP_EDITOR_MAX_CANDIDATES),
  rejected: z.array(z.strictObject({ position: z.number().int().min(1), editorRank: z.number().int().min(1).nullable(), candidateId: z.number().int().min(1).nullable(),
    reason: clipEditorRejectReasonSchema, durationSec: z.number().finite().nullable() })).max(CLIP_EDITOR_AUDIT_REJECTED_MAX),
  /** Every rejected pick, including those past the stored list. */
  rejectedTotal: count,
}).refine(value => value.candidates.length + value.droppedCandidates.length <= CLIP_EDITOR_MAX_CANDIDATES, "Too many editor candidates")
  .refine(value => value.clips.length <= value.candidates.length && value.delivered === value.clips.length &&
    (value.outcome === "no_valid_cuts") === (value.clips.length === 0), "Editor clips disagree with the candidates or the outcome");

export const clipSelectionEditorResultSchema = z.strictObject({
  version: z.literal(1),
  parentId: z.uuid(), parentGeneration: z.number().int().positive(), selectionHash: hash,
  /** The editor row's slot, `windowCount + s` for proposer slot `s`. */
  windowIndex: z.number().int().min(1).max(2 * CLIP_SELECTION_MAX_PROPOSER_ROWS - 1),
  /** The `resultHash` of the proposer row this editor row reads. */
  proposerResultHash: hash,
  requestVersion: z.number().int().positive(),
  inputTokens: count, outputTokens: count, tokensUsed: count, providerRequestId: z.string().max(160).nullable(),
  audit: clipSelectionAuditSchema,
});

/** The score a clip ships at, fitted to the editor prompt (ADR 0033). */
export const CLIP_SCORE_FLOOR = 60;
/** E's delivery screen: the lowest hook and completeness scores that ship. */
const CLIP_MIN_HOOK_SCORE = 40, CLIP_MIN_COMPLETENESS_SCORE = 60;

type ClipScores = { viralityScore: number; hookStrengthScore: number; storyCompletenessScore: number };
/** Whether a clip's opening and arc pass the delivery screen. */
export const clipPassesScreen = ({ hookStrengthScore, storyCompletenessScore }: Omit<ClipScores, "viralityScore">) =>
  hookStrengthScore >= CLIP_MIN_HOOK_SCORE && storyCompletenessScore >= CLIP_MIN_COMPLETENESS_SCORE;
/** A clip under the floor or failing the screen. It ships only as the best a chosen length (or an Auto run) has, marked as weaker. */
export const clipIsWeak = (scores: ClipScores) => scores.viralityScore < CLIP_SCORE_FLOOR || !clipPassesScreen(scores);

/** Why a chosen length the video has room for delivered no clip: the finished search found no valid cut, part of its search
 * failed, or the Clip Limit had no place left for it. */
const emptyClipLengthSchema = z.strictObject({ range: z.enum(EXPLICIT_CLIP_LENGTH_RANGES), reason: z.enum(["no_cut", "search_failed", "over_limit"]) });

/** What a finished detection run delivered, stored on its `WorkflowRun` with the clips. A run that failed for any
 * reason but `no_clips_detected` has no summary. */
export const clipSelectionSummarySchema = z.strictObject({
  /** The clips this run created, in `Clip.index` order. Fixed: later edits, deletions and added clips do not change it. */
  deliveredClipIds: z.array(z.uuid()),
  clipsDelivered: count,
  /** Good clips found past the Clip Limit. */
  spareMoments: count,
  /** At least one delivered clip is weak (`clipIsWeak`). */
  belowFloor: z.boolean(),
  /** Plan windows the run could not vouch for: no editor read them, and not because they were empty. */
  uncheckedWindows: count,
  /** Chosen lengths with no delivered clip, shortest first. Runs that finished before this was recorded read as none. */
  emptyLengths: z.array(emptyClipLengthSchema).default([]),
});

export type EmptyClipLength = z.infer<typeof emptyClipLengthSchema>;
export type ClipSelectionSummary = z.infer<typeof clipSelectionSummarySchema>;
export type ClipEditorVerdict = z.infer<typeof clipEditorVerdictSchema>;
export type ClipEditorRejectReason = z.infer<typeof clipEditorRejectReasonSchema>;
export type ClipSelectionAudit = z.infer<typeof clipSelectionAuditSchema>;
export type ClipSelectionEditorResult = z.infer<typeof clipSelectionEditorResultSchema>;
export type ClipSelectionInput = z.infer<typeof clipSelectionInputSchema>;
export type ClipSelectionParent = z.infer<typeof clipSelectionParentSchema>;
export type ClipSelectionResultBinding = z.infer<typeof clipSelectionResultBindingSchema>;
export type ClipSelectionResult = z.infer<typeof clipSelectionResultSchema>;
