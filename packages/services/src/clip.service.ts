import { createScheduledMediaCleanupAdmissionStore } from "./media-cleanup-admission";
import { projectHasLiveSource } from "./clip-preparation";
import { brandClipLayout, seedBrandMusic, runDefaultCaptionPreset } from "./clip-detection-persistence";
export { seedBrandMusic, resolveClipCaptionPresetForContentPack } from "./clip-detection-persistence";
import { readServiceEnvironment } from "./runtime-environment";
import { getOperationReceiptExecutor } from "./operation-receipt-runtime";
import { flushWorkspaceEvents } from "./workspace-event";
import { flushProjectProgressDrains } from "./progress-outbox";
import { collectExecutionDispatch } from "./execution-dispatch-runtime";
import { exportWithHistoryWhere } from "./clip-history";
import { clipLayoutInFlight } from "./clip-layout-in-flight";
import { assertExecutionAdmissionOpen, requireExecutionAdmissionOpen, type ExecutionAdmission } from "./execution-admission";

export { motionRenderAnalyticsMetadata, type MotionRenderAnalyticsMetadata } from "./motion-render-analytics";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { Clip, ClipRender } from "@prisma/client";
import { effectiveCaptionLanguage } from "./clip-export-subtitles";
import { projectService } from "./project.service";
import {
  CLIP_MAX_DURATION_SEC,
  clipSourceEdgeSec,
  CLIP_MIN_DURATION_SEC,
  CLIP_TITLE_MAX_LENGTH,
  CLIP_TITLE_SUGGESTION_COUNT,
  brollCuesArraySchema,
  buildTranscriptSliceForWindow,
  clampClipTitle,
  type ClipRenderCaptionDiagnostics,
  clipAspectRatioDbSchema,
  clipAspectRatioFromDb,
  clipAspectRatioOptions,
  clipAspectRatioToDb,
  clipExportDurationSec,
  clipRenderCaptionDiagnosticsSchema,
  clipRenderResolutionSchema,
  clipSelectionSummarySchema,
  captionWordComparable,
  captionWordKey,
  clipTitleSuggestionsLlmResponseSchema,
	contentPackSchema,
  DEFAULT_CAPTION_EMOJI_DENSITY,
  defaultAspectRatioSchema,
	EDITOR_DOCUMENT_VERSION,
  getEffectiveClipTiming,
  joinTranscriptWords,
  parseClipLayoutEvidence,
  platformsForLength,
  replaceCaptionEmojis,
  resolveCaptionEmojiAnchors,
  resolvePricingTier,
  splitUtterancesIntoSentences,
  studioEditsSchema,
  WHOLE_SOURCE_CLIP_MAX_DURATION_SEC,
} from "@narriflow/validators";
import type {
  CaptionEmojiDensity,
  CaptionEmojiRef,
  CaptionPreset,
  ClipAspectRatio,
  ClipLayoutEvidenceOutcome,
  ClipSelectionSummary,
  ClipPlatformTarget,
  ClipRenderResolution,
  ClipRenderVariant,
  ClipSnapshot,
  ContentPack,
  EditorDocument,
  PricingTier,
  StudioEdits,
  TranscriptUtterance,
  WorkspaceCapability,
} from "@narriflow/validators";
import { getLastWorkflowSeq } from "./workflow.service";
import {
  classifyR2StorageError,
  copyObject,
  deleteObject,
  getJsonObject,
  presignDownloadUrl,
} from "./r2-storage";
import {
  adoptDurableMediaCopies,
  runDurableMediaCopies,
  type DurableMediaCopyPlan,
} from "./media-cleanup";
import {
  isClipPreviewPeaks,
  type ClipPreviewPeaks,
} from "@narriflow/validators/clip-preview-peaks";
import {
  derivePeaksStorageKey,
  tryDerivePeaksStorageKey,
} from "./clip-preview-storage";
import { analyticsService } from "./analytics.service";
import { assertClipExportDocumentAllowed, resolvePlanRenderOutput } from "./clip-export.service";
import { accessibleProjectWhere } from "./project-access";
import { OpenAiResponsesError, requestOpenAiText } from "./openai-responses";
import { workspaceService } from "./workspace.service";
import type { ActorScope } from "./actor-scope";
import {
  ExpectedDomainFailureError,
  type ExpectedDomainFailureCatalog,
} from "./expected-domain-failure";
import {
  getWorkflowRunLifecycle,
} from "./workflow-run-lifecycle";
import {
  clipEditorDocumentPersistence,
  decodeClipEditorDocumentFromStorage,
  encodeClipEditorDocumentForStorage,
  type ClipEditorDocumentActorScope,
} from "./clip-editor-document-persistence";
import {
  computeDurationOptimality,
  computePacingScore,
  computePlatformScore,
  computeViralityScore,
} from "./clip-scoring";
import { requirePrisma } from "./require-prisma";
import { OPENAI_TEXT_MODEL, OPENAI_TEXT_REASONING } from "./openai-models";
import { tagCaptionEmojis } from "./clip-emoji-tagging";
import { clipEmojiSuggestionFailure, clipEmojiTranscriptFailure, suggestClipEmojis, type ClipEmojiTagger } from "./clip-emoji-suggestion";
import { applyCaptionPresetToProject, type CaptionPresetApplyResult } from "./clip-caption-preset-apply";
import { canonicalizeDocument } from "./clip-editor-document-codec";
import { resolveBrandOwner, type BrandOwner } from "./brand-ownership";
import { detectedClipLibraryPlan, libraryIdsOfDocuments, stripDetectedClipRows, stripMissingLibraryMedia, type LibraryWriteScope } from "./library-document-writers";
import { acquireLibraryLockShared } from "./library-reference-guard";
import { decodeSpareMoment, readSpareMomentFacts, type SpareMomentFacts } from "./spare-moment";
import { transactionConflict } from "./transaction-conflict";
import { endDubsOfDeletedClips } from "./dub-credits";

export {
  computeDurationOptimality,
  computePacingScore,
  computePlatformScore,
  computeViralityScore,
} from "./clip-scoring";

/** What a Clip render row contributes to a snapshot. */
const clipRenderVariantSelect = {
  aspectRatio: true, status: true, sizeBytes: true, durationSec: true, errorCode: true,
  completedAt: true, storageKey: true, resolution: true, captionDiagnostics: true, exportVariantId: true,
} satisfies Prisma.ClipRenderSelect;

/** Every Clip column a snapshot reads, and nothing the Studio alone needs. */
const clipSnapshotSelect = {
  id: true, projectId: true, editorRevision: true, editorDocumentVersion: true, index: true, status: true,
  startSec: true, endSec: true, wholeSource: true, title: true, hookText: true, payoffText: true,
  reasoning: true, category: true, platformFit: true, transcriptSlice: true, captionPreset: true,
  brollUrl: true, brollCues: true, studioEdits: true, deletedRanges: true, sceneBlocks: true,
  censorSegments: true, emphasisWords: true, viralityScore: true, hookStrengthScore: true,
  emotionalIntensityScore: true, storyCompletenessScore: true, pacingScore: true,
  durationOptimalityScore: true, tiktokScore: true, youtubeScore: true, instagramScore: true,
  previewStorageKey: true, createdAt: true,
} satisfies Prisma.ClipSelect;

/** A snapshot's whole read: its columns, the source facts and the clip's own renders (not export variants). */
const clipSnapshotReadSelect = {
  ...clipSnapshotSelect,
  project: { select: { sourceDurationSeconds: true, sourceProbe: true } },
  renders: { where: { exportVariantId: null }, select: clipRenderVariantSelect },
} satisfies Prisma.ClipSelect;

type ClipRenderVariantRow = Prisma.ClipRenderGetPayload<{ select: typeof clipRenderVariantSelect }>;
type ClipWithRenders = Prisma.ClipGetPayload<{ select: typeof clipSnapshotSelect }> & {
  renders: ClipRenderVariantRow[];
  project?: { sourceDurationSeconds: number | null; sourceProbe?: Prisma.JsonValue | null } | null;
};

const clipReviewSelect = {
  id: true, projectId: true, editorRevision: true, index: true, status: true,
  startSec: true, endSec: true, title: true, hookText: true, reasoning: true,
  category: true, platformFit: true, viralityScore: true, hookStrengthScore: true,
  emotionalIntensityScore: true, storyCompletenessScore: true, pacingScore: true,
  durationOptimalityScore: true, previewStorageKey: true, createdAt: true, deletedRanges: true, sceneBlocks: true,
} satisfies Prisma.ClipSelect;

function clipReviewFacts(row: Prisma.ClipGetPayload<{ select: typeof clipReviewSelect }> & { transcriptSlice?: unknown }) {
  const { previewStorageKey, createdAt, transcriptSlice, deletedRanges, sceneBlocks, ...facts } = row;
  const excerpt = Array.isArray(transcriptSlice) ? joinTranscriptWords(transcriptSlice.flatMap((item) => {
    if (!item || typeof item !== "object" || !("text" in item) || typeof item.text !== "string") return [];
    return [{ word: item.text }];
  })).slice(0, 2_000) : "";
  // The length it plays and exports: cuts removed, inserted scenes added.
  const durationSec = clipExportDurationSec({ startSec: facts.startSec, endSec: facts.endSec, deletedRanges, sceneBlocks });
  return { ...facts, platformFit: platformsForLength(facts.platformFit as ClipPlatformTarget[], durationSec), durationSec: Math.round(durationSec * 10) / 10,
    hasPreview: Boolean(previewStorageKey), createdAt: createdAt.toISOString(),
    ...(transcriptSlice !== undefined ? { transcriptExcerpt: excerpt } : {}) };
}

function clipReviewCursor(cursor: string | null | undefined, projectId: string) {
  if (!cursor) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (Array.isArray(value) && value.length === 3 && value[0] === projectId &&
      typeof value[1] === "number" && Number.isInteger(value[1]) && value[1] >= 0 && value[1] <= 100 &&
      typeof value[2] === "string" && /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(value[2])) {
      return { score: value[1], id: value[2] };
    }
  } catch { /* Invalid cursors are typed request errors. */ }
  throw new ExpectedDomainFailureError({ code: "clip_review_cursor_invalid", kind: "invalid", message: "This clip cursor is invalid for the selected project" });
}

const DEFAULT_RENDER_ASPECT_RATIOS: ClipAspectRatio[] = ["9:16"];
const aspectRatioOrder = new Map(
  clipAspectRatioOptions.map((option, index) => [option.value, index]),
);
const aspectRatioSlug = new Map(
  clipAspectRatioOptions.map((option) => [option.value, option.slug]),
);

function sortPendingClipRenders<
  T extends { clip: { index: number }; aspectRatio: string },
>(renders: T[]): T[] {
  return renders.sort((left, right) => {
    if (left.clip.index !== right.clip.index) {
      return left.clip.index - right.clip.index;
    }
    const leftAspectRatio =
      clipAspectRatioFromDb[clipAspectRatioDbSchema.parse(left.aspectRatio)];
    const rightAspectRatio =
      clipAspectRatioFromDb[clipAspectRatioDbSchema.parse(right.aspectRatio)];
    return (
      (aspectRatioOrder.get(leftAspectRatio) ?? Number.MAX_SAFE_INTEGER) -
      (aspectRatioOrder.get(rightAspectRatio) ?? Number.MAX_SAFE_INTEGER)
    );
  });
}


function normalizeAspectRatios(
  aspectRatios?: ClipAspectRatio[],
): ClipAspectRatio[] {
  const requested =
    aspectRatios && aspectRatios.length > 0
      ? aspectRatios
      : DEFAULT_RENDER_ASPECT_RATIOS;

  return [...new Set(requested)].sort(
    (left, right) =>
      (aspectRatioOrder.get(left) ?? Number.MAX_SAFE_INTEGER) -
      (aspectRatioOrder.get(right) ?? Number.MAX_SAFE_INTEGER),
  );
}

export function toClipRenderVariantSnapshot(render: ClipRenderVariantRow): ClipRenderVariant {
  const aspectRatioDb = clipAspectRatioDbSchema.parse(render.aspectRatio);
  const aspectRatio = clipAspectRatioFromDb[aspectRatioDb];
  const resolution = clipRenderResolutionSchema.parse(render.resolution);

  return {
    aspectRatio,
    status: render.status as ClipRenderVariant["status"],
    sizeBytes: render.sizeBytes ? Number(render.sizeBytes) : null,
    durationSec: render.durationSec ?? null,
    errorCode: render.errorCode ?? null,
    completedAt: render.completedAt?.toISOString() ?? null,
    hasAsset: render.status === "completed" && Boolean(render.storageKey),
    resolution,
    captionDiagnostics: parseCaptionDiagnostics(render.captionDiagnostics),
  };
}

/** Tolerant read: a malformed column degrades to "nothing to show", never a failed clip. */
function parseCaptionDiagnostics(value: Prisma.JsonValue | undefined): ClipRenderCaptionDiagnostics | null {
  const parsed = clipRenderCaptionDiagnosticsSchema.safeParse(value);
  if (!parsed.success) return null;
  return parsed.data.omittedCodePoints.length > 0 ? parsed.data : null;
}

export function toClipSnapshot(clip: ClipWithRenders): ClipSnapshot {
  const sourceEdgeSec = clip.project ? clipSourceEdgeSec(clip.project) : null;
  const editorDocument = decodeClipEditorDocumentFromStorage(clip, {
    durationSec: sourceEdgeSec,
    wholeSource: clip.wholeSource,
  });
  // tailPadSec 0: the stored bounds were already pad- and collision-
  // normalized against the FULL transcript when the clip was detected or
  // edited. The clip's own slice can't see the next word beyond its end, so
  // re-padding here would walk the end back INTO the next sentence —
  // exactly the mid-speech cut this pipeline just eliminated. Slice-only
  // re-derivations must treat stored timing as final.
  const effective = getEffectiveClipTiming({
    utterances: editorDocument.transcriptSlice,
    startSec: editorDocument.clipStartSec,
    endSec: editorDocument.clipEndSec,
    sourceDurationSec: sourceEdgeSec,
    tailPadSec: 0,
    ...(clip.wholeSource ? { maxDurationSec: WHOLE_SOURCE_CLIP_MAX_DURATION_SEC } : {}),
  });
  // The length it plays and exports: cuts removed, inserted scenes added.
  const durationSec = clipExportDurationSec({ startSec: effective.startSec, endSec: effective.endSec,
    deletedRanges: editorDocument.deletedRanges, sceneBlocks: editorDocument.sceneBlocks });

  return {
    id: clip.id,
    projectId: clip.projectId,
    editorRevision: clip.editorRevision,
    index: clip.index,
    status: clip.status as ClipSnapshot["status"],
    startSec: effective.startSec,
    endSec: effective.endSec,
    durationSec: Math.round(durationSec * 10) / 10,
    wholeSource: clip.wholeSource,
    title: clip.title,
    hookText: clip.hookText,
    payoffText: clip.payoffText,
    reasoning: clip.reasoning,
    category: clip.category as ClipSnapshot["category"],
    platformFit: platformsForLength(clip.platformFit as ClipPlatformTarget[], durationSec),
    viralityScore: clip.viralityScore,
    hookStrengthScore: clip.hookStrengthScore,
    emotionalIntensityScore: clip.emotionalIntensityScore,
    storyCompletenessScore: clip.storyCompletenessScore,
    pacingScore: clip.pacingScore,
    durationOptimalityScore: clip.durationOptimalityScore,
    tiktokScore: clip.tiktokScore,
    youtubeScore: clip.youtubeScore,
    instagramScore: clip.instagramScore,
    transcriptSlice: effective.transcriptSlice,
    renderVariants: clip.renders
      .filter((render) => render.exportVariantId === null)
      .map(toClipRenderVariantSnapshot)
      .sort(
        (left, right) =>
          (aspectRatioOrder.get(left.aspectRatio) ?? Number.MAX_SAFE_INTEGER) -
          (aspectRatioOrder.get(right.aspectRatio) ?? Number.MAX_SAFE_INTEGER),
      ),
    captionPreset: editorDocument.captionPreset,
    brollUrl: editorDocument.brollUrl,
    // Tolerant parse: cues are LLM-authored and purely advisory, so a malformed
    // payload should degrade to keyword-derived B-roll, never fail the clip.
    brollCues: brollCuesArraySchema.safeParse(clip.brollCues).data ?? [],
    studioEdits: editorDocument.studioEdits,
    deletedRanges: editorDocument.deletedRanges,
    // Presence-only signal — never the storage key itself. See the schema
    // doc comment in packages/validators/src/clip.ts for why this exists.
    hasPreview: Boolean(clip.previewStorageKey),
    createdAt: clip.createdAt.toISOString(),
  };
}

/**
 * A clip action that failed for a reason the user can act on, carrying the
 * `code` the API surfaces so `userErrorMessage` can render real copy instead of
 * the generic fallback. Thrown by rename/duplicate/delete/title-suggestion;
 * all expected clip mutation failures share this typed contract.
 */
const clipActionFailureCatalog = {
  clip_create_from_selection_failed: "unprocessable",
  clip_delete_failed: "unprocessable",
  clip_duplicate_failed: "unprocessable",
  clip_emoji_suggestion_failed: "unavailable",
  clip_has_publication_history: "conflict",
  clip_has_scheduled_posts: "conflict",
  clip_not_found: "missing",
	clip_render_not_found: "missing",
	clip_render_not_ready: "conflict",
  clip_selection_invalid: "unprocessable",
  clip_source_missing: "conflict",
  clip_storage_delete_incomplete: "unavailable",
  clip_title_suggestion_failed: "unavailable",
  editor_boundaries_invalid: "unprocessable",
  editor_document_empty_timeline: "unprocessable",
	no_clips_available: "unprocessable",
  openai_not_configured: "unavailable",
  openai_rate_limited: "rate_limited",
	project_not_found: "missing",
  source_unavailable: "unprocessable",
  spare_moment_conflict: "conflict",
  spare_moment_unavailable: "missing",
	transcript_not_ready: "conflict",
} as const satisfies ExpectedDomainFailureCatalog<string>;

export type ClipActionFailureCode = keyof typeof clipActionFailureCatalog;

const clipActionSafeMessages: Record<ClipActionFailureCode, string> = {
  clip_create_from_selection_failed: "The selected clip could not be created",
  clip_delete_failed: "The clip could not be deleted",
  clip_duplicate_failed: "The clip could not be duplicated",
  clip_emoji_suggestion_failed: "Emoji suggestions are temporarily unavailable",
  clip_has_publication_history: "This clip has review or publishing history",
  clip_has_scheduled_posts: "Cancel scheduled posts before deleting this clip",
  clip_not_found: "Clip not found",
	clip_render_not_found: "Clip render not found",
	clip_render_not_ready: "The clip has not been rendered for this aspect ratio",
  clip_selection_invalid: "Choose a valid transcript selection",
  clip_source_missing: "Generate clips for this project before creating one from its transcript",
  clip_storage_delete_incomplete: "Clip storage cleanup is temporarily unavailable",
  clip_title_suggestion_failed: "Title suggestions are temporarily unavailable",
  editor_boundaries_invalid: "Choose valid clip boundaries",
  editor_document_empty_timeline: "The clip timeline cannot be empty",
	no_clips_available: "No clips are available for rendering",
  openai_not_configured: "AI suggestions are temporarily unavailable",
  openai_rate_limited: "AI suggestions are busy. Try again in a minute",
	project_not_found: "Project not found",
  source_unavailable: "Import this video again to export it",
  spare_moment_conflict: "This project's clips changed while the moment was being added. Try again",
  spare_moment_unavailable: "This moment is no longer available",
	transcript_not_ready: "The transcript is not ready",
};

export class ClipActionError extends ExpectedDomainFailureError<ClipActionFailureCode> {
  constructor(code: ClipActionFailureCode) {
    super({ code, kind: clipActionFailureCatalog[code], message: clipActionSafeMessages[code] });
    this.name = "ClipActionError";
  }
}

// ─── Create clip from selection (vizard-parity.md Phase B step 14) ─────────

/** Selection range handed to {@link planCreateClipFromSelection}. */
export interface CreateClipFromSelectionPlanInput {
  /** Full RAW project transcript utterances, not just the source clip's own
   *  slice. Expanding to the minimum duration can reach words outside the
   *  source clip's current window. */
  rawUtterances: TranscriptUtterance[];
  sourceDurationSec: number | null;
  startSec: number;
  endSec: number;
}

export interface CreateClipFromSelectionPlan {
  startSec: number;
  endSec: number;
  durationSec: number;
  transcriptSlice: TranscriptUtterance[];
  title: string;
  hookText: string;
  hookStrengthScore: number;
  emotionalIntensityScore: number;
  storyCompletenessScore: number;
  pacingScore: number;
  durationOptimalityScore: number;
  viralityScore: number;
  tiktokScore: number;
  youtubeScore: number;
  instagramScore: number;
}

function roundSec(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Every word (or, for a word-timing-less utterance, the utterance itself)
 *  across the transcript, flattened and time-sorted — the unit
 *  `planCreateClipFromSelection` snaps/expands against. Mirrors
 *  `getSpeechTokens`'s utterance-level fallback in clip-timing.ts (not
 *  exported there), scoped per-utterance instead of all-or-nothing so a
 *  transcript mixing word-timed and un-timed utterances still snaps
 *  correctly. */
function collectSelectionTokens(
  utterances: TranscriptUtterance[],
): Array<{ startSec: number; endSec: number }> {
  return utterances
    .flatMap((u) =>
      u.words.length > 0
        ? u.words.map((w) => ({ startSec: w.startSec, endSec: w.endSec }))
        : [{ startSec: u.startSec, endSec: u.endSec }],
    )
    .filter((token) => token.endSec >= token.startSec)
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
}

const CREATE_FROM_SELECTION_TITLE_WORD_COUNT = 8;

/** Title/hook for a manually-created clip: no LLM call for this atomic op
 *  (plan constraint #7 — the whole point is avoiding the duplicate+retrim
 *  chain's asset-orphaning risk, not adding a new external call), so both
 *  are derived straight from the selected text itself. */
function deriveTitleAndHookFromSlice(
  transcriptSlice: TranscriptUtterance[]): { title: string; hookText: string;
} {
  const fullText = joinTranscriptWords(
    transcriptSlice.map((u) => ({ word: u.text })),
  );

  if (!fullText) {
    return {
      title: "New clip",
      hookText: "Clip created from a transcript selection.",
    };
  }

  const words = fullText.split(/\s+/).filter(Boolean);
  let title = words.slice(0, CREATE_FROM_SELECTION_TITLE_WORD_COUNT).join(" ");
  if (words.length > CREATE_FROM_SELECTION_TITLE_WORD_COUNT) {
    title += "…";
  }
  return { title: clampClipTitle(title), hookText: fullText };
}

/**
 * `studioEdits.textLayers`, `studioEdits.sfx`, `studioEdits.layout.scenes`,
 * `studioEdits.visualBroll` and `studioEdits.motionGraphics` carry
 * edited-timeline seconds relative to the source clip's window. Those
 * ranges have no meaning after this action creates a clip with a different
 * window, so the new clip starts without them. Music Blocks are timed the
 * same way, so the new clip keeps only the first block's track as one
 * full-length bed (its volume and fades, in-point 0). Caption Emojis are keyed
 * by the source clip's words, so they are carried separately
 * (`planCaptionEmojisForClipFromSelection`). Layout preferences come from the
 * Project's Brand Profile snapshot, as for every new clip (`brandClipLayout`).
 * Other window-independent styling is copied unchanged.
 *
 * Pulled out as its own pure step (mirrors `deriveTitleAndHookFromSlice`
 * above) so it's unit-testable without a database — `createClipFromSelection`
 * below just calls it with the raw `Clip.studioEdits` JSON column value.
 */
export function planStudioEditsForClipFromSelection(
  sourceStudioEdits: unknown,
  brandProfileSnapshot: unknown,
): StudioEdits {
  const { captionEmojis: _carriedSeparately, ...parsed } = studioEditsSchema.parse(sourceStudioEdits);
  const firstBlock = parsed.music.blocks[0];
  return {
    ...parsed,
    textLayers: [],
    layout: brandClipLayout(brandProfileSnapshot),
    sfx: [],
    visualBroll: [],
    // Overlays are timed against the source clip's window, like the layers above.
    mediaOverlays: [],
    motionGraphics: [],
    // Blocks are timed against the source window; seam records are keyed by source time and stay.
    animations: { autoZoom: { ...parsed.animations.autoZoom, enabled: false }, blocks: [] },
    music: {
      ...parsed.music,
      blocks: firstBlock
        ? [
            {
              ...firstBlock,
              id: randomUUID(),
              startSec: 0,
              endSec: null,
              sourceStartSec: 0,
            },
          ]
        : [],
    },
  };
}

/**
 * A new clip's background music when its Project's Brand Profile has music:
 * the profile's first track, with the Studio's own defaults for everything
 * else (the same fields the Music panel sets when a user picks a track).
 * The track is referenced by `assetId` alone; preview and render both
 * resolve a fresh URL from it. A clip that already has music keeps it.
 */
/** What a new clip starts with besides its window. */
/**
 * The source clip's Caption Emojis that a clip made from a transcript
 * selection keeps, by the new slice's Word Keys. Each entry first resolves to
 * the source clip's word the way the plan resolves it (nearest source start,
 * inside one utterance), so nearest-time resolution can never move it onto
 * the new slice's first word. It is kept only when that word is provably in
 * the new slice: a word with the same text (`captionWordComparable`) and the
 * same source timing once each is clamped to the other clip's window (each
 * slice clamps a word that crosses its window's edge). The new slice reads
 * the project transcript, so a word the source clip rewrote or re-timed is a
 * different word and its emoji stays behind. The new clip starts without cuts
 * or caption masks, so an entry on a word the source clip cut or censored is
 * kept too: that word shows again.
 */
export function planCaptionEmojisForClipFromSelection(
  source: { clipStartSec: number; clipEndSec: number; transcriptSlice: readonly TranscriptUtterance[]; studioEdits: StudioEdits },
  target: { startSec: number; endSec: number; transcriptSlice: readonly TranscriptUtterance[] },
): Record<string, CaptionEmojiRef> {
  const entries = source.studioEdits.captionEmojis ?? {};
  if (Object.keys(entries).length === 0) return {};
  const sourceWords = source.transcriptSlice.flatMap((utterance) => utterance.words.map((word) => ({
    key: captionWordKey(word.startSec), sourceStartSec: word.startSec, endSec: word.endSec, text: captionWordComparable(word.word),
    utteranceIndex: utterance.index, utteranceStartSec: utterance.startSec, utteranceEndSec: utterance.endSec,
  })));
  const ms = (sec: number) => Math.round(sec * 1000);
  const clamped = (startSec: number, endSec: number, window: { startSec: number; endSec: number }) =>
    `${ms(Math.max(startSec, window.startSec))}-${ms(Math.min(endSec, window.endSec))}`;
  const sourceWindow = { startSec: source.clipStartSec, endSec: source.clipEndSec };
  const sliceWords = target.transcriptSlice.flatMap((utterance) => utterance.words);
  const carried: Record<string, CaptionEmojiRef> = {};
  for (const [key, index] of resolveCaptionEmojiAnchors(entries, sourceWords)) {
    const word = sourceWords[index]!;
    const timing = clamped(word.sourceStartSec, word.endSec, target);
    const kept = sliceWords.find((candidate) => clamped(candidate.startSec, candidate.endSec, sourceWindow) === timing && captionWordComparable(candidate.word) === word.text);
    if (kept) carried[captionWordKey(kept.startSec)] = entries[key]!;
  }
  return carried;
}

interface NewClipLook {
  captionPreset: CaptionPreset;
  studioEdits: StudioEdits;
  brollUrl: string | null;
  /** The clip a selection was made from: its Caption Emojis carry onto the new slice's words. */
  captionEmojisFrom?: { clipStartSec: number; clipEndSec: number; transcriptSlice: readonly TranscriptUtterance[]; studioEdits: StudioEdits };
}

/**
 * Pure planning step for "Create clip" from a transcript selection
 * (vizard-parity.md Phase B step 14): the selection toolbar's alternative to
 * a duplicate+retrim chain, which this deliberately is NOT — chaining
 * `duplicateClip` (which copies render/proxy assets for the OLD window) with
 * a boundary update (which then deletes those assets once bounds move to the
 * selection's window) is a plan-forbidden pattern that can orphan copied
 * objects on partial failure (plan constraint #7). This computes a brand-new
 * clip's window and all of its duration-dependent state in one side-effect-
 * free step, so `createClipFromSelection` below only adds the guarded DB
 * write around a decision that's independently unit-testable.
 *
 * Snap/expand/clamp policy:
 * - The incoming [startSec, endSec) is snapped to the transcript words/
 *   tokens it overlaps (defensive: the client already sends word-exact
 *   bounds via transcript-selection.ts's `selectedWordsToSourceRange`, but
 *   this never trusts that blindly).
 * - Shorter than `CLIP_MIN_DURATION_SEC`: expanded a whole word at a time,
 *   alternating start/end, until it clears the floor — Vizard creates a clip
 *   from even a short selection instead of rejecting it outright.
 * - Longer than `CLIP_MAX_DURATION_SEC`: trimmed back from the end, one
 *   whole word at a time, down to the ceiling.
 * - Only rejected (`ClipActionError('clip_selection_invalid', …)`) when the
 *   transcript has no words/tokens at all, or the selection sits so close to
 *   the edge of the transcript that consuming every remaining word on both
 *   sides still can't reach the minimum duration.
 */
export function planCreateClipFromSelection(
  input: CreateClipFromSelectionPlanInput,
): CreateClipFromSelectionPlan {
  const sentenceUtterances = splitUtterancesIntoSentences(input.rawUtterances ?? [],
  );
  const tokens = collectSelectionTokens(sentenceUtterances);

  if (tokens.length === 0) {
    throw new ClipActionError(
      "clip_selection_invalid",
    );
  }

  const sourceDurationSec =
    typeof input.sourceDurationSec === "number" && input.sourceDurationSec > 0
      ? input.sourceDurationSec
      : Number.POSITIVE_INFINITY;

  const rawStart = Math.min(
    sourceDurationSec,
    Math.max(0, Math.min(input.startSec, input.endSec)),
  );
  const rawEnd = Math.min(
    sourceDurationSec,
    Math.max(rawStart, Math.max(input.startSec, input.endSec)),
  );

  const overlapping = tokens.filter(
    (token) => token.endSec > rawStart && token.startSec < rawEnd,
  );

  let startIndex: number;
  let endIndex: number;
  if (overlapping.length > 0) {
    startIndex = tokens.indexOf(overlapping[0]!);
    endIndex = tokens.indexOf(overlapping[overlapping.length - 1]!);
  } else {
    // The selection falls entirely inside a gap (no token overlaps it) —
    // anchor on the nearest token so the expansion below still has
    // something to grow from.
    let nearest = tokens.findIndex((token) => token.startSec >= rawStart);
    if (nearest === -1) nearest = tokens.length - 1;
    startIndex = nearest;
    endIndex = nearest;
  }

  let startSec = tokens[startIndex]!.startSec;
  let endSec = tokens[endIndex]!.endSec;

  // Expand symmetrically to the minimum duration, alternating sides so a
  // short selection grows evenly outward rather than eating only one edge.
  let growStart = true;
  while (
    endSec - startSec < CLIP_MIN_DURATION_SEC &&
    (startIndex > 0 || endIndex < tokens.length - 1)
  ) {
    if (growStart && startIndex > 0) {
      startIndex -= 1;
      startSec = tokens[startIndex]!.startSec;
    } else if (!growStart && endIndex < tokens.length - 1) {
      endIndex += 1;
      endSec = tokens[endIndex]!.endSec;
    } else if (startIndex > 0) {
      startIndex -= 1;
      startSec = tokens[startIndex]!.startSec;
    } else if (endIndex < tokens.length - 1) {
      endIndex += 1;
      endSec = tokens[endIndex]!.endSec;
    } else {
      break;
    }
    growStart = !growStart;
  }

  if (endSec - startSec < CLIP_MIN_DURATION_SEC) {
    throw new ClipActionError(
      "clip_selection_invalid",
    );
  }

  // Trim back from the end, one whole word at a time, if expansion (or an
  // already-long selection) overshot the ceiling.
  if (endSec - startSec > CLIP_MAX_DURATION_SEC) {
    const maxEnd = startSec + CLIP_MAX_DURATION_SEC;
    while (endIndex > startIndex && tokens[endIndex]!.endSec > maxEnd) {
      endIndex -= 1;
    }
    endSec = Math.max(tokens[endIndex]!.endSec, startSec + CLIP_MIN_DURATION_SEC,
    );
  }

  startSec = roundSec(Math.max(0, Math.min(startSec, sourceDurationSec)));
  endSec = roundSec(Math.max(startSec, Math.min(endSec, sourceDurationSec)));

  const transcriptSlice = buildTranscriptSliceForWindow(input.rawUtterances ?? [], {
    startSec,
    endSec,
  },
  );

  const durationSec = roundSec(endSec - startSec);
  const { title, hookText } = deriveTitleAndHookFromSlice(transcriptSlice);

  // No LLM call for this atomic op (see this function's doc comment) — hook
  // strength and emotional intensity have no signal to derive without one,
  // so both start at the schema's own neutral midpoint (matches
  // `storyCompletenessScore`'s Prisma column default). Pacing is the one
  // sub-score with real signal available for free: it's a pure function of
  // the actual selected words.
  const hookStrengthScore = 50;
  const emotionalIntensityScore = 50;
  const storyCompletenessScore = 50;
  const pacingScore = computePacingScore(transcriptSlice, durationSec);
  const durationOptimalityScore = computeDurationOptimality(durationSec);
  const viralityScore = computeViralityScore({
    hookStrength: hookStrengthScore,
    emotionalIntensity: emotionalIntensityScore,
    storyCompleteness: storyCompletenessScore,
    pacing: pacingScore,
    durationOptimality: durationOptimalityScore,
  });

  return {
    startSec,
    endSec,
    durationSec,
    transcriptSlice,
    title,
    hookText,
    hookStrengthScore,
    emotionalIntensityScore,
    storyCompletenessScore,
    pacingScore,
    durationOptimalityScore,
    viralityScore,
    tiktokScore: computePlatformScore(viralityScore, durationSec, "tiktok"),
    youtubeScore: computePlatformScore(viralityScore, durationSec, "youtube"),
    instagramScore: computePlatformScore(viralityScore, durationSec, "instagram",
    ),
  };
}

// Three short titles; the budget also covers the model's reasoning tokens.
const TITLE_MAX_OUTPUT_TOKENS = 4_000;
const TITLE_TIMEOUT_MS = 45_000;
// Emoji suggestions: a 10-minute clip is about three 500-word chunks tagged in
// parallel, measured at a few seconds each (ticket 05 Evidence).
const EMOJI_SUGGESTION_BUDGET_MS = 30_000;

/** The emoji tagger for a suggestion or an apply: null without an OpenAI key; throws while execution admission is closed. */
async function openClipEmojiTagger(prisma: ReturnType<typeof requirePrisma>): Promise<ClipEmojiTagger | null> {
  const apiKey = readServiceEnvironment().OPENAI_API_KEY;
  if (!apiKey) return null;
  await prisma.$transaction(requireExecutionAdmissionOpen);
  return (tagging) => tagCaptionEmojis(tagging, { apiKey });
}

/**
 * System prompt for AI title suggestions.
 *
 * The language rule is stated here AND with the concrete language code in the
 * user prompt, on purpose. "Write in the same language as the clip's spoken
 * text" alone was not enough: given a ~400-character slice of an English
 * interview the model returned Spanish titles, one of them splicing in a
 * Devanagari word. Naming the language and forbidding translation outright is
 * what holds it.
 */
export const CLIP_TITLE_SYSTEM_PROMPT = [
  `You write short, scroll-stopping titles for vertical short-form video clips.`,
  `Return exactly ${CLIP_TITLE_SUGGESTION_COUNT} distinct options.`,
  `Each title: at most ${CLIP_TITLE_MAX_LENGTH} characters, no surrounding quotes, no emoji, no hashtags, no trailing period.`,
  `Never translate. Write every option in the source language named below, in that language's own script, and use exactly one language across all options.`,
  `Base every title on what is actually said — never invent claims, numbers, or names that do not appear in the text.`,
  `Keep names, products, numbers, and quoted phrases exactly as they appear in the text.`,
  `Vary the angle across the options (e.g. one curiosity-led, one direct//informative, one specific-detail-led). Do not restate the existing title.`,
].join(" ");

/**
 * Builds the per-clip user prompt. Exported so the language line can be asserted
 * directly — the drift bug above was precisely a missing input, not bad wording,
 * and a test that the code reaches the prompt is what catches that class of
 * regression.
 */
export function buildClipTitleUserPrompt(input: {
  languageCode: string | null;
  category: string;
  title: string | null;
  hookText: string;
  payoffText: string | null;
  spokenText: string;
}): string {
  return [
    `Source language: ${
      input.languageCode
        ? `provider language code ${input.languageCode} — write all ${CLIP_TITLE_SUGGESTION_COUNT} titles in this language`
        : "unknown; infer it from the spoken text below and use that one language for every option"
    }`,
    `Clip category: ${input.category}`,
    input.title ? `Current title: ${input.title}` : null,
    `Hook: ${input.hookText}`,
    input.payoffText ? `Payoff: ${input.payoffText}` : null,
    `Spoken text: ${input.spokenText || input.hookText}`,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}

/** Every storage-key-bearing field hanging off one clip. Mirrors
 *  ProjectStorageSnapshot's role for whole-project deletion. */
export interface ClipStorageSnapshot {
  previewStorageKey: string | null;
  renderStorageKeys: Array<string | null>;
  dubStorageKeys: Array<string | null>;
}

/**
 * Collects every object a clip owns into one deduped delete list.
 *
 * Split out and exported so the set can be asserted directly: missing a field
 * here leaks paid storage forever, and duplicating one turns an ordinary delete
 * into a redundant round trip. Nulls are expected throughout — an unrendered
 * clip has no render key, an un-dubbed one no dub keys.
 */
export function planClipStorageDeletion(
  snapshot: ClipStorageSnapshot,
): string[] {
  return [
    ...new Set(
      [
        ...snapshot.renderStorageKeys,
        ...snapshot.dubStorageKeys,
        snapshot.previewStorageKey,
        // The peaks sidecar (see clip-preview-storage.ts) lives at a derived
        // key alongside the preview mp4 and isn't tracked by its own column —
        // without this it would leak forever whenever a clip/project is
        // deleted.
        tryDerivePeaksStorageKey(snapshot.previewStorageKey),
      ].filter((key): key is string => Boolean(key)),
    ),
  ];
}

export interface ClipDeletionRow {
  hasActivePublication: boolean;
  hasPublicationHistory: boolean;
  storage: ClipStorageSnapshot;
}

export interface ClipDeletionDeps {
  getClipRow(): Promise<ClipDeletionRow | null>;
  deleteObject(key: string): Promise<unknown>;
  isMissingObjectError(error: unknown): boolean;
  deleteClipRow(): Promise<{ count: number }>;
}

export type ClipDeletionOutcome =
  | { kind: "not_found" }
  | { kind: "active_publication" }
  | { kind: "publication_history" }
  | { kind: "storage_incomplete"; failedObjectCount: number }
  | { kind: "deleted" }
  | { kind: "already_deleted" };

export interface ClipDeletionAdapter {
  getClipRow(input: {
    actorUserId: string;
    workspaceId: string;
    projectId: string;
    clipId: string;
  }): Promise<ClipDeletionRow | null>;
  deleteObject(key: string): Promise<unknown>;
  isMissingObjectError(error: unknown): boolean;
  deleteClipRow(input: {
    actorUserId: string;
    workspaceId: string;
    projectId: string;
    clipId: string;
  }): Promise<{ count: number }>;
}

export async function runClipDeletion(
  deps: ClipDeletionDeps,
): Promise<ClipDeletionOutcome> {
  const row = await deps.getClipRow();
  if (!row) return { kind: "not_found" };
  if (row.hasActivePublication) return { kind: "active_publication" };
  if (row.hasPublicationHistory) return { kind: "publication_history" };

  const keys = planClipStorageDeletion(row.storage);
  const results = await Promise.allSettled(keys.map((key) => deps.deleteObject(key)));
  const failedObjectCount = results.filter(
    (result) =>
      result.status === "rejected" && !deps.isMissingObjectError(result.reason),
  ).length;
  if (failedObjectCount > 0) {
    return { kind: "storage_incomplete", failedObjectCount };
  }

  const deleted = await deps.deleteClipRow();
  return deleted.count === 1 ? { kind: "deleted" } : { kind: "already_deleted" };
}

/**
 * Destination key for a duplicated clip's render — the same
 * `projects/{projectId}/renders/{clipId}/{slug}.mp4` shape the worker writes,
 * with the NEW clip's id. Deterministic per (clip, aspect ratio), which is safe
 * precisely because the clip id differs from the source's.
 */
export function clipDuplicateRenderStorageKey(
  projectId: string,
  newClipId: string,
  aspectRatio: ClipAspectRatio,
): string {
  const slug =
    clipAspectRatioOptions.find((option) => option.value === aspectRatio)
      ?.slug ?? "9x16";
  return `projects/${projectId}/renders/${newClipId}/${slug}.mp4`;
}

/**
 * Destination key for a duplicated clip's preview proxy. Attempt-scoped like
 * the worker's own preview uploads (`clipPreviewAttemptStorageKey`): nothing
 * re-derives a preview key from (projectId, clipId), every reader uses the
 * persisted `previewStorageKey` column.
 */
export function clipDuplicatePreviewStorageKey(
  projectId: string,
  newClipId: string,
  attemptId: string,
): string {
  return `projects/${projectId}/previews/${newClipId}/${attemptId}.mp4`;
}

/**
 * Which copied objects a duplicate adopts. A render shows the document it was made from, and every edit of a clip
 * retires its renders, so a copy whose document lost layers (a library file was deleted) keeps none of the
 * source's renders: they are not adopted, and their keys are released for Media Cleanup. The preview proxy covers
 * the window only, which stripping does not change, so it is kept.
 */
export function planDuplicateCopyAdoption<T extends { objectKey: string; value: { kind: string } }>(
  copied: readonly T[],
  documentStripped: boolean,
): { kept: T[]; droppedRenderKeys: string[] } {
  if (!documentStripped) return { kept: [...copied], droppedRenderKeys: [] };
  return {
    kept: copied.filter((plan) => plan.value.kind !== "render"),
    droppedRenderKeys: copied.filter((plan) => plan.value.kind === "render").map((plan) => plan.objectKey),
  };
}

export interface ClipDuplicationStorageAdapter {
  copy(input: { sourceKey: string; destinationKey: string }): Promise<void>;
}

/** Commits a new clip's rows. A receipt-backed command supplies one so the rows
 * and the Operation Receipt become durable in the same transaction; without it
 * the rows commit alone. */
export interface ClipCreationAcceptance {
  accept(write: (tx: Prisma.TransactionClient) => Promise<ClipSnapshot>): Promise<ClipSnapshot>;
}

/** An acceptance throws this when another request already accepted the same
 * command while this one was preparing. Creation stops (copied media is
 * released) and the command returns the accepted snapshot. */
export class ClipCreationReplayed extends Error {
  constructor(readonly snapshot: ClipSnapshot) {
    super("clip creation was already accepted");
    this.name = "ClipCreationReplayed";
  }
}

export interface ProjectSpareMoments {
  spareMoments: SpareMomentFacts[];
  /** Null until a detection run has delivered clips. */
  selection: { /** The requested Clip Limit; null when the run had none. */ maxClips: number | null; clipsDelivered: number } & Pick<ClipSelectionSummary, "belowFloor" | "uncheckedWindows" | "emptyLengths"> | null;
  /** What the newest detection run missed, when it found no clip at all. */
  emptyRun: Pick<ClipSelectionSummary, "uncheckedWindows" | "emptyLengths"> | null;
}

type ClipInsert = (tx: Prisma.TransactionClient) => Promise<{ id: string }>;

export class ClipService {
  /** Compact review facts avoid loading editor documents and transcript bodies. */
  async listClipReviewFacts(scope: ActorScope, projectId: string, options: { limit?: number; cursor?: string | null; includeTranscriptExcerpt?: boolean } = {}) {
    await this.authorizeActor(scope, "content.view");
    const cursor = clipReviewCursor(options.cursor, projectId);
    const limit = Math.max(1, Math.min(50, options.limit ?? 20));
    const project = { workspaceId: scope.workspaceId, ...accessibleProjectWhere() };
    const [rows, moreMoments] = await Promise.all([requirePrisma().clip.findMany({
      where: { projectId, project,
        ...(cursor ? { OR: [{ viralityScore: { lt: cursor.score } }, { viralityScore: cursor.score, id: { gt: cursor.id } }] } : {}) },
      select: { ...clipReviewSelect, ...(options.includeTranscriptExcerpt ? { transcriptSlice: true } : {}) },
      orderBy: [{ viralityScore: "desc" }, { id: "asc" }], take: limit + 1,
    }), requirePrisma().spareMoment.count({ where: { projectId, project } })]);
    const boundary = rows[limit - 1];
    return { items: rows.slice(0, limit).map(clipReviewFacts), nextCursor: rows.length > limit && boundary ? Buffer.from(JSON.stringify([projectId, boundary.viralityScore, boundary.id])).toString("base64url") : null, moreMoments };
  }

  async getClipReviewFacts(scope: ActorScope, projectId: string, clipId: string, options: { includeTranscriptExcerpt?: boolean } = {}) {
    await this.authorizeActor(scope, "content.view");
    const row = await requirePrisma().clip.findFirst({
      where: { id: clipId, projectId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
      select: { ...clipReviewSelect, ...(options.includeTranscriptExcerpt ? { transcriptSlice: true } : {}) },
    });
    if (!row) throw new ClipActionError("clip_not_found");
    return clipReviewFacts(row);
  }
  constructor(
    private readonly options: {
      authorizeActor?: (scope: ActorScope, capability: WorkspaceCapability) => Promise<void>;
      /** Whose library a new clip's files must come from. Defaults to the acting Workspace's brand owner. */
      libraryOwner?: (scope: ActorScope) => Promise<BrandOwner>;
      clipDeletionAdapter?: ClipDeletionAdapter;
      clipDuplicationStorageAdapter?: ClipDuplicationStorageAdapter;
    } = {},
  ) {}

  private async authorizeActor(scope: ActorScope, capability: WorkspaceCapability) {
    if (this.options.authorizeActor) return this.options.authorizeActor(scope, capability);
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, capability);
  }

  /** The guard's scope for a write that names library files. Looked up only when a document names one. */
  private async libraryScope(scope: ActorScope): Promise<LibraryWriteScope> {
    if (this.options.libraryOwner) return { workspaceId: scope.workspaceId, owner: await this.options.libraryOwner(scope) };
    const actor = await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.edit");
    return { workspaceId: scope.workspaceId, owner: resolveBrandOwner(actor) };
  }

  async getClipSnapshot(
    scope: ActorScope,
    projectId: string,
    clipId: string,
  ): Promise<ClipSnapshot> {
    await this.authorizeActor(scope, "content.view");
    const clip = await requirePrisma().clip.findFirst({
      where: { id: clipId, projectId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
      select: clipSnapshotReadSelect,
    });
    if (!clip) throw new ClipActionError("clip_not_found");
    return toClipSnapshot(clip);
  }

  async listClips(scope: ActorScope, projectId: string): Promise<ClipSnapshot[]> {
    await this.authorizeActor(scope, "content.view");
    const prisma = requirePrisma();

    const clips = await prisma.clip.findMany({
      where: {
        projectId,
        project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
      },
      select: clipSnapshotReadSelect,
      orderBy: { viralityScore: "desc" },
    });

    return clips.map(toClipSnapshot);
  }

  /**
   * Renames a clip. Purely cosmetic: the title is display chrome (row header,
   * studio top bar, social caption seed) and is never burned into a render, so
   * unlike boundaries/studio-edits/transcript changes this does NOT invalidate
   * completed renders or move the clip to `edited`.
   */
  async updateClipTitle(
    scope: ActorScope,
    projectId: string,
    clipId: string,
    title: string,
  ): Promise<ClipSnapshot> {
    await this.authorizeActor(scope, "content.edit");
    const prisma = requirePrisma();

    const clip = await prisma.clip.findFirst({
      where: { id: clipId, projectId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
      select: { id: true },
    });

    if (!clip) {
      throw new ClipActionError("clip_not_found");
    }

    const updated = await prisma.clip.update({
      where: { id: clipId },
      data: { title },
      select: clipSnapshotReadSelect,
    });

    return toClipSnapshot(updated);
  }

  /**
   * Asks the LLM for alternative titles for one clip, and returns them without
   * writing anything — the caller picks one and PATCHes it back as an ordinary
   * rename. Kept read-only on purpose: a one-click "rewrite my title" that
   * silently replaces the current one has no undo, and the picker is what the
   * product actually wants.
   *
   * Prompted from the clip's own transcript slice (not the whole transcript),
   * which is what makes this cheap enough to run per-clip on demand.
   */
  async suggestClipTitles(
    scope: ActorScope,
    projectId: string,
    clipId: string,
  ): Promise<string[]> {
    await this.authorizeActor(scope, "content.edit");
    const prisma = requirePrisma();

    const clip = await prisma.clip.findFirst({
      where: { id: clipId, projectId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
      select: {
        title: true,
        hookText: true,
        payoffText: true,
        category: true,
        startSec: true,
        endSec: true,
        transcriptSlice: true,
        captionPreset: true,
        studioEdits: true,
        brollUrl: true,
        deletedRanges: true,
        editorDocumentVersion: true,
        sceneBlocks: true,
        censorSegments: true,
        wholeSource: true,
        // The transcript's detected language, stated verbatim in the prompt.
        // Without it the model infers a language from a ~400-character slice and
        // drifts: an English NVIDIA interview came back with Spanish titles, one
        // of them splicing in a Devanagari word. Same source of truth the
        // content suite already uses for exactly this reason.
        project: {
          select: {
            sourceDurationSeconds: true,
            sourceProbe: true,
            transcript: { select: { languageCode: true } },
          },
        },
      },
    });

    if (!clip) {
      throw new ClipActionError("clip_not_found");
    }

    const apiKey = readServiceEnvironment().OPENAI_API_KEY;
    if (!apiKey) {
      // Distinct from clip_title_suggestion_failed: nothing the user does will
      // fix a missing key, so the copy must not invite a retry.
      throw new ClipActionError(
        "openai_not_configured",
      );
    }

    const utterances = decodeClipEditorDocumentFromStorage(clip, {
      durationSec: clipSourceEdgeSec(clip.project),
      wholeSource: clip.wholeSource,
    }).transcriptSlice;
    // Bounded so a long clip can't blow up the prompt — the opening lines carry
    // the hook, which is what a title has to land.
    const spokenText = joinTranscriptWords(
      utterances.map((utterance) => ({ word: utterance.text })),
    ).slice(0, 4000);

    const languageCode = clip.project?.transcript?.languageCode ?? null;

    const model =
      readServiceEnvironment().OPENAI_CONTENT_MODEL ??
      readServiceEnvironment().OPENAI_CLIP_MODEL ??
      OPENAI_TEXT_MODEL;

    await prisma.$transaction(requireExecutionAdmissionOpen);
    let content: string;
    try {
      content = await requestOpenAiText({
        apiKey,
        maxOutputTokens: TITLE_MAX_OUTPUT_TOKENS,
        timeoutMs: TITLE_TIMEOUT_MS,
        body: {
          model,
          reasoning: OPENAI_TEXT_REASONING,
          input: [
            {
              role: "system",
              content: CLIP_TITLE_SYSTEM_PROMPT,
            },
            {
              role: "user",
              content: buildClipTitleUserPrompt({
                languageCode,
                category: clip.category,
                title: clip.title,
                hookText: clip.hookText,
                payoffText: clip.payoffText,
                spokenText,
              }),
            },
          ],
          text: {
            format: {
              type: "json_schema",
              name: "clip_titles",
              strict: true,
              schema: {
                type: "object",
                additionalProperties: false,
                properties: {
                  titles: {
                    type: "array",
                    minItems: CLIP_TITLE_SUGGESTION_COUNT,
                    maxItems: CLIP_TITLE_SUGGESTION_COUNT,
                    items: { type: "string", minLength: 1 },
                  },
                },
                required: ["titles"],
              },
            },
          },
        },
      });
    } catch (error) {
      if (!(error instanceof OpenAiResponsesError)) throw error;
      throw new ClipActionError(
        error.code === "openai_rate_limited"
          ? "openai_rate_limited"
          : "clip_title_suggestion_failed",
      );
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(content);
    } catch {
      throw new ClipActionError(
        "clip_title_suggestion_failed",
      );
    }

    const parsed = clipTitleSuggestionsLlmResponseSchema.safeParse(parsedJson);
    if (!parsed.success) {
      throw new ClipActionError(
        "clip_title_suggestion_failed",
      );
    }

    // De-duplicate case-insensitively: three options are only useful if they're
    // three actual choices, and the current title reappearing is noise.
    const seen = new Set<string>(
      clip.title ? [clip.title.trim().toLowerCase()] : [],
    );
    const titles: string[] = [];
    for (const title of parsed.data.titles) {
      const key = title.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      titles.push(title);
    }

    if (titles.length === 0) {
      throw new ClipActionError(
        "clip_title_suggestion_failed",
      );
    }

    return titles;
  }

  /**
   * AI Caption Emojis for one clip at `density`, by Word Key, from its current
   * Editor Document's kept, unmasked words. Read-only like title suggestions:
   * the Studio applies the result as one edit. A project without a finished
   * transcript is `transcript_not_ready`; a clip with no words returns an
   * empty map without calling the model. Partial tagging returns what was
   * tagged with `complete: false`, so the Studio does not let it replace a
   * full set; nothing tagged at all is `openai_rate_limited` or
   * `clip_emoji_suggestion_failed`.
   */
  async suggestEmojis(
    scope: ActorScope,
    projectId: string,
    clipId: string,
    input: { density: CaptionEmojiDensity },
    options: { signal?: AbortSignal } = {},
  ): Promise<{ emojis: Record<string, CaptionEmojiRef>; complete: boolean }> {
    await this.authorizeActor(scope, "content.edit");
    const prisma = requirePrisma();
    const clip = await prisma.clip.findFirst({
      where: { id: clipId, projectId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
      select: {
        title: true, startSec: true, endSec: true, transcriptSlice: true, captionPreset: true, studioEdits: true, brollUrl: true, deletedRanges: true,
        editorDocumentVersion: true, sceneBlocks: true, censorSegments: true, wholeSource: true,
        project: { select: { sourceDurationSeconds: true, sourceProbe: true, transcript: { select: { languageCode: true, status: true } } } },
      },
    });
    if (!clip) throw new ClipActionError("clip_not_found");
    const notReady = clipEmojiTranscriptFailure(clip.project?.transcript);
    if (notReady) throw new ClipActionError(notReady);
    const tag = await openClipEmojiTagger(prisma);
    if (!tag) throw new ClipActionError("openai_not_configured");
    const document = decodeClipEditorDocumentFromStorage(clip, { durationSec: clipSourceEdgeSec(clip.project), wholeSource: clip.wholeSource });
    const startedAt = Date.now();
    const { emojis, outcome, complete } = await suggestClipEmojis(
      { document, languageCode: clip.project?.transcript?.languageCode ?? null, title: clip.title, density: input.density,
        deadline: startedAt + EMOJI_SUGGESTION_BUDGET_MS, signal: options.signal },
      tag,
    );
    if (outcome) {
      const { picks, ...counts } = outcome;
      console.warn(JSON.stringify({ level: "info", message: "clip_emoji_suggestion", clipId, ...counts, pickCount: picks.length,
        emojiCount: Object.keys(emojis).length, complete, density: input.density, elapsedMs: Date.now() - startedAt }));
    }
    const failure = clipEmojiSuggestionFailure(outcome);
    if (failure) throw new ClipActionError(failure);
    return { emojis, complete };
  }

  /**
   * Apply to all: `captionPreset` on every project clip but `excludeClipId`,
   * through Clip Editor Document Persistence. With the preset's emojis on, a
   * clip that has none also gets AI emojis at the default density in the same
   * update; emojis never fail the apply.
   */
  async applyCaptionPresetToAll(
    scope: ActorScope,
    projectId: string,
    input: { captionPreset: CaptionPreset; excludeClipId?: string },
    options: { signal?: AbortSignal } = {},
  ): Promise<CaptionPresetApplyResult> {
    return applyCaptionPresetToProject(
      { actorUserId: scope.actorUserId, workspaceId: scope.workspaceId, projectId, captionPreset: input.captionPreset,
        excludeClipId: input.excludeClipId, signal: options.signal },
      {
        persistence: clipEditorDocumentPersistence,
        async prepareSuggester(clipIds) {
          const prisma = requirePrisma();
          const tag = await openClipEmojiTagger(prisma);
          if (!tag) return null;
          const project = await prisma.project.findFirst({
            where: { id: projectId, workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
            select: { transcript: { select: { languageCode: true } }, clips: { where: { id: { in: clipIds } }, select: { id: true, title: true } } },
          });
          if (!project) return null;
          const titles = new Map(project.clips.map((clip) => [clip.id, clip.title]));
          const languageCode = project.transcript?.languageCode ?? null;
          return (clip, { deadline, signal }) => suggestClipEmojis(
            { document: clip.document, languageCode, title: titles.get(clip.clipId) ?? null, density: DEFAULT_CAPTION_EMOJI_DENSITY, deadline, signal },
            tag,
          );
        },
      },
    );
  }

  /**
   * Duplicates one clip, including its finished video, without re-rendering.
   *
   * Every completed render and the preview proxy are copied server-side inside
   * R2 (`copyObject`) to keys derived from the NEW clip id, so the copy is
   * playable and downloadable as soon as this returns — no worker job, no render
   * capacity consumed. Two rows must never share a storage key: delete (below)
   * and the project deletion planner both delete objects by key, so a shared key
   * would leave the surviving clip pointing at nothing.
   *
   * Measured end-to-end at ~3s for a 7.7 MB render plus its proxy (~1.5s of that
   * is R2, the rest Postgres round trips) — fast enough to hold a spinner on the
   * menu item, not fast enough to feel instantaneous. Copying is concurrent, so
   * more aspect ratios cost roughly the largest one rather than their sum.
   *
   * `index` is taken as max+1 within the source clip's workflow run to satisfy
   * `@@unique([projectId, workflowRunId, index])`. Everything user-authored
   * comes across (title, boundaries, transcript slice, caption preset, studio
   * edits, B-roll); dubs and social posts do not — those are per-destination
   * artefacts, not part of the clip.
   *
   * A copy whose objects fail to copy is still returned, minus the affected
   * variants: the row is the thing being duplicated, and a missing render is a
   * state the UI already renders (the format pill falls back to "Render").
   */
  async duplicateClip(
    scope: ActorScope,
    projectId: string,
    clipId: string,
    acceptance?: ClipCreationAcceptance,
  ): Promise<ClipSnapshot> {
    await this.authorizeActor(scope, "content.edit");
    const prisma = requirePrisma();

    const source = await prisma.clip.findFirst({
      where: { id: clipId, projectId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
      include: {
        project: { select: { sourceDurationSeconds: true, sourceProbe: true } },
        renders: { where: { exportVariantId: null } },
      },
    });

    if (!source) {
      throw new ClipActionError("clip_not_found");
    }
    const sourceWindow = { durationSec: clipSourceEdgeSec(source.project), wholeSource: source.wholeSource };
    const sourceDocument = decodeClipEditorDocumentFromStorage(source, sourceWindow);
    const duplicateDocument = encodeClipEditorDocumentForStorage(sourceDocument, sourceWindow);
    // The guard runs inside the insert; only a document that names a library file needs the owner for it.
    const libraryIds = libraryIdsOfDocuments([sourceDocument]);
    const libraryScope = libraryIds.visualIds.length + libraryIds.audioIds.length > 0 ? await this.libraryScope(scope) : null;

    const newClipId = randomUUID();

    // Copy the bytes BEFORE inserting the row, so a copy failure can't leave a
    // row pointing at a key that was never written. Renders that fail to copy
    // are simply left out of the new clip.
    const completedRenders = source.renders.filter(
      (render) => render.status === "completed" && render.storageKey,
    );

    // All copies run concurrently. They target distinct keys, so R2's ~1
    // write/second/key limit doesn't apply across them, and copy latency is
    // dominated by object size rather than by this process — measured on a
    // 7.7 MB render plus a 1.0 MB proxy, serialising them cost 2.5s against
    // 1.5s in parallel, and a clip rendered in all four aspect ratios would
    // have serialised five copies deep.
    const renderCopies = completedRenders.map((render) => {
      const aspectRatio =
        clipAspectRatioFromDb[clipAspectRatioDbSchema.parse(render.aspectRatio)];
      return {
        render,
        aspectRatio,
        destinationKey: clipDuplicateRenderStorageKey(
          projectId,
          newClipId,
          aspectRatio,
        ),
      };
    });
    const previewDestinationKey = source.previewStorageKey
      ? clipDuplicatePreviewStorageKey(projectId, newClipId, randomUUID())
      : null;
    const compensationClaimId = randomUUID();
    const duplicationStorage = this.options.clipDuplicationStorageAdapter;
    type DuplicateCopyValue =
      | { kind: "render"; render: ClipRender; aspectRatio: ClipAspectRatio }
      | { kind: "preview" };
    const copyPlans: DurableMediaCopyPlan<DuplicateCopyValue>[] = [
      ...renderCopies.map((copy) => ({
        origin: "clip_duplicate_compensation" as const,
        cleanupClass: "mutable_render" as const,
        projectId,
        clipId: newClipId,
        objectKey: copy.destinationKey,
        sourceKey: copy.render.storageKey as string,
        value: {
          kind: "render" as const,
          render: copy.render,
          aspectRatio: copy.aspectRatio,
        },
      })),
      ...(previewDestinationKey && source.previewStorageKey
        ? [
            {
              origin: "clip_duplicate_compensation" as const,
              cleanupClass: "preview_proxy" as const,
              projectId,
              clipId: newClipId,
              objectKey: previewDestinationKey,
              sourceKey: source.previewStorageKey,
              value: { kind: "preview" as const },
            },
          ]
        : []),
    ];

    const commit = (insert: ClipInsert) => this.commitNewClip(acceptance, insert);
    const releaseObligations = async (objectKeys: readonly string[], claimId: string) => {
      const released = await prisma.mediaCleanupObligation.updateMany({
        where: {
          origin: "clip_duplicate_compensation",
          objectKey: { in: [...objectKeys] },
          claimId,
          completedAt: null,
        },
        data: {
          claimId: null,
          claimExpiresAt: null,
          nextAttemptAt: new Date(),
          failureCode: "duplicate_compensation_released",
        },
      });
      return released.count;
    };

    try {
      return await runDurableMediaCopies({
        store: createScheduledMediaCleanupAdmissionStore(prisma),
        plans: copyPlans,
        claimId: compensationClaimId,
        claimExpiresAt: new Date(Date.now() + 15 * 60 * 1000),
        leaseMs: 15 * 60 * 1000,
        heartbeatMs: 5 * 60 * 1000,
        async renew({ plans, claimId, now, claimExpiresAt }) {
          const renewed = await prisma.mediaCleanupObligation.updateMany({
            where: {
              claimId,
              claimExpiresAt: { gt: now },
              completedAt: null,
              OR: plans.map((plan) => ({
                origin: plan.origin,
                cleanupClass: plan.cleanupClass,
                objectKey: plan.objectKey,
              })),
            },
            data: { claimExpiresAt },
          });
          return renewed.count === plans.length;
        },
        async copy({ sourceKey, objectKey }) {
          if (duplicationStorage) {
            await duplicationStorage.copy({
              sourceKey,
              destinationKey: objectKey,
            });
          } else {
            await copyObject({ sourceKey, destinationKey: objectKey });
          }
        },
        onCopyFailure(plan) {
          console.warn(
            JSON.stringify({
              level: "warn",
              message:
                plan.value.kind === "render"
                  ? "clip_duplicate_render_copy_failed"
                  : "clip_duplicate_preview_copy_failed",
              clipId,
              newClipId,
              ...(plan.value.kind === "render"
                ? { aspectRatio: plan.value.aspectRatio }
                : {}),
              failureCode: "storage_copy_failed",
            }),
          );
        },
        onReleaseFailure() {
          console.warn(
            JSON.stringify({
              level: "warn",
              message: "clip_duplicate_compensation_release_failed",
              clipId,
              newClipId,
            }),
          );
        },
        onAdoptionOutcome(outcome, context) {
          console.warn(
            JSON.stringify({
              level: outcome === "succeeded" ? "info" : "warn",
              message: "clip_duplicate_adoption_outcome",
              clipId,
              newClipId,
              outcome,
              ...context,
            }),
          );
        },
        onCompensationOutcome(outcome, context) {
          console.warn(
            JSON.stringify({
              level: outcome === "released" ? "info" : "warn",
              message: "clip_duplicate_compensation_outcome",
              clipId,
              newClipId,
              outcome,
              ...context,
            }),
          );
        },
        release: releaseObligations,
        async adopt(copied, claimId, fencedAt) {
          const previewStorageKey =
            copied.find((plan) => plan.value.kind === "preview")?.objectKey ??
            null;
          // Copies of renders the new clip does not keep (see below), released after the commit.
          let droppedRenderKeys: string[] = [];
          const created = await commit(async (tx) => {
            // library lock before any asset or kit lock; see library-reference-guard.ts
            const library = libraryScope ? await stripMissingLibraryMedia(tx, libraryScope, [sourceDocument]) : null;
            const stripped = library !== null && library.dropped > 0;
            const row = stripped ? encodeClipEditorDocumentForStorage(library.documents[0]!, sourceWindow) : duplicateDocument;
            // A render shows the document it was made from. Every edit of a clip retires its renders, so a copy
            // whose document lost layers keeps none of the source's; the preview proxy covers the window only.
            const adoption = planDuplicateCopyAdoption(copied, stripped);
            const kept = adoption.kept;
            droppedRenderKeys = adoption.droppedRenderKeys;
            const copiedRenders = kept.flatMap((plan) =>
              plan.value.kind === "render"
                ? [{ render: plan.value.render, destinationKey: plan.objectKey }]
                : [],
            );
            await adoptDurableMediaCopies(
              tx.mediaCleanupObligation,
              kept,
              claimId,
              fencedAt,
            );
            const highest = await tx.clip.aggregate({
              where: { projectId, workflowRunId: source.workflowRunId },
              _max: { index: true },
            });

            const clip = await tx.clip.create({
              data: {
                id: newClipId,
                projectId,
                workflowRunId: source.workflowRunId,
                index: (highest._max.index ?? source.index) + 1,
                status: "detected",
                ...row,
                title: source.title,
                hookText: source.hookText,
                payoffText: source.payoffText,
                reasoning: source.reasoning,
                category: source.category,
                platformFit: source.platformFit,
                brollCues:
                  source.brollCues === null
                    ? Prisma.JsonNull
                    : (source.brollCues as Prisma.InputJsonValue),
                previewStorageKey,
                previewStartSec: previewStorageKey
                  ? source.previewStartSec
                  : null,
                previewDurationSec: previewStorageKey
                  ? source.previewDurationSec
                  : null,
                viralityScore: source.viralityScore,
                hookStrengthScore: source.hookStrengthScore,
                emotionalIntensityScore: source.emotionalIntensityScore,
                storyCompletenessScore: source.storyCompletenessScore,
                pacingScore: source.pacingScore,
                durationOptimalityScore: source.durationOptimalityScore,
                tiktokScore: source.tiktokScore,
                youtubeScore: source.youtubeScore,
                instagramScore: source.instagramScore,
                llmProvider: source.llmProvider,
                llmModel: source.llmModel,
                llmTokensUsed: source.llmTokensUsed,
              },
            });

            if (copiedRenders.length > 0) {
              await tx.clipRender.createMany({
                data: copiedRenders.map(({ render, destinationKey }) => ({
                  clipId: clip.id,
                  aspectRatio: render.aspectRatio,
                  status: render.status,
                  storageKey: destinationKey,
                  sizeBytes: render.sizeBytes,
                  durationSec: render.durationSec,
                  startedAt: render.startedAt,
                  completedAt: render.completedAt,
                  resolution: render.resolution,
                  // A copied marked file stays marked, so an upgrade clears it too.
                  watermark: render.watermark,
                })),
              });
            }

            return clip;
          });
          if (droppedRenderKeys.length > 0) {
            // Best effort: the held claim expires and Media Cleanup takes them if this fails.
            await releaseObligations(droppedRenderKeys, claimId).catch(() => undefined);
          }
          return created;
        },
      });

    } catch (error) {
      // A concurrent request already accepted this command: the copies were
      // released above and the caller returns the accepted result.
      if (error instanceof ClipCreationReplayed || error instanceof ExpectedDomainFailureError) throw error;
      // Planned destinations are admitted before copying. If persistence fails,
      // releasing the hold makes every successful or ambiguous copy recoverable
      // without relying on this process to finish a best-effort delete.
      throw new ClipActionError("clip_duplicate_failed");
    }
  }

  /**
   * Create clip from selection (vizard-parity.md Phase B step 14): a NEW,
   * from-scratch clip carved out of an arbitrary transcript-panel.tsx
   * selection — the selection toolbar's "Create clip" action. Deliberately
   * NOT `duplicateClip` (above) followed by a boundary update: that chain
   * copies render/proxy assets for the OLD window and then deletes them once
   * the boundaries move to the selection's window, which can orphan copied
   * objects if the process dies between the two steps (plan constraint #7).
   * The new clip queues a preparation obligation for its own frozen window
   * in the admission transaction. Rendering and Studio consume that evidence.
   *
   * `captionPreset`/`studioEdits`/`brollUrl`/`platformFit` ARE copied from the
   * source clip (Vizard: the new clip inherits the source's "look"), EXCEPT
   * `studioEdits.textLayers` and `studioEdits.sfx` (H3) — both carry
   * edited-timeline seconds relative to the SOURCE clip's own window,
   * meaningless once re-anchored to this clip's independently-computed
   * window, so they're dropped rather than copied wrong. Everything else —
   * boundaries, transcript slice, title/hook,
   * duration-dependent scores — comes straight from
   * `planCreateClipFromSelection`, which also owns the snap/expand/clamp/
   * reject policy (see its own doc comment).
   *
   * Known limitation: `planCreateClipFromSelection` builds the new slice from
   * the RAW project transcript (`rawUtterances` below), so any word-level
   * corrections made on the SOURCE clip are lost in the new one. The studio
   * client is gaining a `mergeCorrectedWordsIntoWindow` helper (packages/
   * validators) for commitTrim's equivalent problem — a follow-up should
   * reuse it here once available.
   */
  async createClipFromSelection(
    scope: ActorScope,
    projectId: string,
    sourceClipId: string,
    input: { startSec: number; endSec: number },
    acceptance?: ClipCreationAcceptance,
  ): Promise<ClipSnapshot> {
    await this.authorizeActor(scope, "content.edit");
    const prisma = requirePrisma();

    const [source, project] = await Promise.all([
      prisma.clip.findFirst({
        where: { id: sourceClipId, projectId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
        select: {
          index: true,
          workflowRunId: true,
          startSec: true,
          endSec: true,
          captionPreset: true,
          transcriptSlice: true,
          studioEdits: true,
          brollUrl: true,
          deletedRanges: true,
          editorDocumentVersion: true,
          sceneBlocks: true,
          censorSegments: true,
          wholeSource: true,
          platformFit: true,
        },
      }),
      prisma.project.findFirst({
        where: { id: projectId, workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
        select: {
          sourceDurationSeconds: true,
          sourceProbe: true,
          brandProfileSnapshot: true,
          transcript: { select: { utterancesJson: true } },
        },
      }),
    ]);

    if (!source) {
      throw new ClipActionError("clip_not_found");
    }
    if (!project) {
      throw new ClipActionError("clip_not_found");
    }

    const sourceDocument = decodeClipEditorDocumentFromStorage(source, {
      durationSec: clipSourceEdgeSec(project),
      wholeSource: source.wholeSource,
    });

    return this.createClipAtRange({
      projectId,
      workflowRunId: source.workflowRunId,
      afterIndex: source.index,
      platformFit: source.platformFit,
      sourceDurationSeconds: clipSourceEdgeSec(project),
      rawUtterances: (project.transcript?.utterancesJson as TranscriptUtterance[] | null) ?? [],
      range: input,
      look: {
        captionPreset: sourceDocument.captionPreset,
        studioEdits: planStudioEditsForClipFromSelection(sourceDocument.studioEdits, project.brandProfileSnapshot),
        brollUrl: sourceDocument.brollUrl,
        captionEmojisFrom: sourceDocument,
      },
      origin: { reasoning: "Created from a transcript selection in the studio.", llmModel: "transcript-selection" },
      acceptance,
      scope,
    });
  }

  /**
   * Creates a clip over a transcript range of a Project, such as a library
   * search result, with the same snapping and minimum-length policy as
   * `createClipFromSelection`. It starts from what a fresh generation gives:
   * the caption style of the Project's current run, default Studio edits, and
   * no B-roll. Nothing is copied from an existing clip except its run and
   * position. A Project without any clip has no run to join yet and is refused
   * with `clip_source_missing`.
   */
  async createClipFromRange(
    scope: ActorScope,
    projectId: string,
    input: { startSec: number; endSec: number },
    acceptance?: ClipCreationAcceptance,
  ): Promise<ClipSnapshot> {
    await this.authorizeActor(scope, "content.edit");
    const project = await requirePrisma().project.findFirst({
      where: { id: projectId, workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
      select: {
        sourceDurationSeconds: true,
        sourceProbe: true,
        brandSnapshot: true,
        brandProfileSnapshot: true,
        transcript: { select: { utterancesJson: true } },
        clips: { orderBy: { createdAt: "desc" }, take: 1, select: { workflowRunId: true, index: true } },
      },
    });
    if (!project) throw new ClipActionError("project_not_found");
    const current = project.clips[0];
    if (!current) throw new ClipActionError("clip_source_missing");
    const run = await requirePrisma().workflowRun.findUnique({
      where: { id: current.workflowRunId },
      select: { contentPack: { select: { captionPreset: true, addEmojis: true } } },
    });

    return this.createClipAtRange({
      projectId,
      workflowRunId: current.workflowRunId,
      afterIndex: current.index,
      platformFit: [],
      sourceDurationSeconds: clipSourceEdgeSec(project),
      rawUtterances: (project.transcript?.utterancesJson as TranscriptUtterance[] | null) ?? [],
      range: input,
      look: {
        captionPreset: runDefaultCaptionPreset(project.brandSnapshot, run?.contentPack),
        studioEdits: seedBrandMusic(studioEditsSchema.parse({ layout: brandClipLayout(project.brandProfileSnapshot) }), project.brandProfileSnapshot),
        brollUrl: null,
      },
      origin: { reasoning: "Created from a library search result.", llmModel: "library-search" },
      acceptance,
      scope,
    });
  }

  /** The shared write behind both creation paths: plans the window from the
   * transcript, then adds the clip after `afterIndex` in the run. */
  private async createClipAtRange(input: {
    projectId: string;
    workflowRunId: string;
    afterIndex: number;
    platformFit: string[];
    sourceDurationSeconds: number | null;
    rawUtterances: TranscriptUtterance[];
    range: { startSec: number; endSec: number };
    look: NewClipLook;
    origin: { reasoning: string; llmModel: string };
    acceptance?: ClipCreationAcceptance;
    scope: ActorScope;
  }): Promise<ClipSnapshot> {
    const { projectId, workflowRunId, look } = input;

    const plan = planCreateClipFromSelection({
      rawUtterances: input.rawUtterances,
      sourceDurationSec: input.sourceDurationSeconds,
      startSec: input.range.startSec,
      endSec: input.range.endSec,
    });

    // A clip made from a selection is an ordinary clip, even in a project
    // whose first clip is its whole source.
    const documentWindow = { durationSec: input.sourceDurationSeconds, wholeSource: false };
    const editorDocument = canonicalizeDocument(
      {
        version: EDITOR_DOCUMENT_VERSION,
        clipStartSec: plan.startSec,
        clipEndSec: plan.endSec,
        captionPreset: look.captionPreset,
        transcriptSlice: plan.transcriptSlice,
        // At most the source clip's entries, so the replace never exceeds the cap.
        studioEdits: look.captionEmojisFrom
          ? replaceCaptionEmojis(look.studioEdits, planCaptionEmojisForClipFromSelection(look.captionEmojisFrom, plan)) ?? look.studioEdits
          : look.studioEdits,
        brollUrl: look.brollUrl,
        deletedRanges: [],
        sceneBlocks: [],
        censorSegments: [],
      },
      documentWindow,
    );
    const selectionDocument = encodeClipEditorDocumentForStorage(editorDocument, documentWindow);
    // New clips name library files only through kit music (a range) or the source clip's first music block
    // (a selection); the guard runs inside the insert, and only then is the owner looked up.
    const libraryIds = libraryIdsOfDocuments([editorDocument]);
    const libraryScope = libraryIds.visualIds.length + libraryIds.audioIds.length > 0 ? await this.libraryScope(input.scope) : null;

    const newClipId = randomUUID();

    try {
      return await this.commitNewClip(input.acceptance, async (tx) => {
        // library lock before any asset or kit lock; see library-reference-guard.ts
        const library = libraryScope ? await stripMissingLibraryMedia(tx, libraryScope, [editorDocument]) : null;
        const document = library && library.dropped > 0 ? encodeClipEditorDocumentForStorage(library.documents[0]!, documentWindow) : selectionDocument;
        const highest = await tx.clip.aggregate({
          where: { projectId, workflowRunId },
          _max: { index: true },
        });

        return tx.clip.create({
          data: {
            id: newClipId,
            projectId,
            workflowRunId,
            index: (highest._max.index ?? input.afterIndex) + 1,
            status: "edited",
            ...document,
            title: plan.title,
            hookText: plan.hookText,
            payoffText: null,
            reasoning: input.origin.reasoning,
            category: "quote",
            // Vizard-parity: a duplicate/derived clip keeps the source's
            // platform targeting (duplicateClip does the same).
            platformFit: input.platformFit,
            // Fresh clip: no renders, no preview proxy, no B-roll cues, no
            // editor history — see createClipFromSelection's doc comment for
            // why nothing is copied from the source's rendered assets.
            // deletedRanges / editorRevision / editorOriginal are left unset,
            // taking their Prisma column defaults (null / 0 / null) — exactly
            // the "empty history" state the plan calls for.
            viralityScore: plan.viralityScore,
            hookStrengthScore: plan.hookStrengthScore,
            emotionalIntensityScore: plan.emotionalIntensityScore,
            storyCompletenessScore: plan.storyCompletenessScore,
            pacingScore: plan.pacingScore,
            durationOptimalityScore: plan.durationOptimalityScore,
            tiktokScore: plan.tiktokScore,
            youtubeScore: plan.youtubeScore,
            instagramScore: plan.instagramScore,
            llmProvider: "manual",
            llmModel: input.origin.llmModel,
            llmTokensUsed: null,
          },
        });
      });

    } catch (error) {
      if (error instanceof ClipCreationReplayed || error instanceof ExpectedDomainFailureError) throw error;
      throw new ClipActionError(
        "clip_create_from_selection_failed",
      );
    }
  }

  /**
   * Permanently deletes one clip: its renders, preview proxy, and dub assets
   * come out of R2 first, then the row (ClipRender/ClipDub cascade with it).
   *
   * Refuses while the clip has social posts that are scheduled or mid-publish.
   * `SocialPost.clipId` is `onDelete: SetNull`, so deleting anyway wouldn't
   * cascade — it would leave a queued post whose clip and rendered asset are
   * gone, which the publisher can only fail on. Cancel the posts first.
   *
   * Analytics events also SetNull, deliberately: past performance for a clip
   * that used to exist is still true, and shouldn't vanish from project totals.
   */
  async deleteClip(
    scope: ActorScope,
    projectId: string,
    clipId: string,
  ): Promise<void> {
    await this.authorizeActor(scope, "content.edit");
    const context = { ...scope, projectId, clipId };
    const adapter: ClipDeletionAdapter =
      this.options.clipDeletionAdapter ??
      (() => {
        const prisma = requirePrisma();
        return {
          async getClipRow(input) {
            const clip = await prisma.clip.findFirst({
              where: {
                id: input.clipId,
                projectId: input.projectId,
                project: { workspaceId: input.workspaceId, ...accessibleProjectWhere() },
              },
              select: {
                previewStorageKey: true,
                renders: { select: { storageKey: true } },
                dubs: { select: { audioStorageKey: true } },
                socialPosts: {
                  where: { status: { in: ["scheduled", "publishing"] } },
                  select: { id: true },
                },
                exports: { where: exportWithHistoryWhere, select: { id: true }, take: 1 },
              },
            });
            if (!clip) return null;
            return {
              hasActivePublication: clip.socialPosts.length > 0,
              hasPublicationHistory: clip.exports.length > 0,
              storage: {
                previewStorageKey: clip.previewStorageKey,
                renderStorageKeys: clip.renders.map(
                  (render) => render.storageKey,
                ),
                dubStorageKeys: clip.dubs.map((dub) => dub.audioStorageKey),
              },
            };
          },
          deleteObject,
          isMissingObjectError: (error) =>
            classifyR2StorageError(error) === "storage_object_missing",
          async deleteClipRow(input) {
            try {
              return await prisma.$transaction(async (tx) => {
                await getWorkflowRunLifecycle().lockRenderAdmissionWithinTransaction(tx, input.projectId, input.workspaceId);
                const where = { id: input.clipId, projectId: input.projectId, project: { workspaceId: input.workspaceId, ...accessibleProjectWhere() } };
                if (!await tx.clip.findFirst({ where, select: { id: true } })) return { count: 0 };
                await endDubsOfDeletedClips(tx, { projectId: input.projectId, clipId: input.clipId });
                return tx.clip.deleteMany({ where });
              });
            } catch {
              throw new ClipActionError(
                "clip_delete_failed",
              );
            }
          }
        };
      })();

    const outcome = await runClipDeletion({
      getClipRow: () => adapter.getClipRow(context),
      deleteObject: (key) => adapter.deleteObject(key),
      isMissingObjectError: (error) => adapter.isMissingObjectError(error),
      deleteClipRow: () => adapter.deleteClipRow(context),
    });

    if (outcome.kind === "not_found") {
      throw new ClipActionError("clip_not_found");
    }
    if (outcome.kind === "active_publication") {
      throw new ClipActionError(
        "clip_has_scheduled_posts",
      );
    }
    if (outcome.kind === "publication_history") {
      throw new ClipActionError("clip_has_publication_history");
    }
    if (outcome.kind === "storage_incomplete") {
      throw new ClipActionError(
        "clip_storage_delete_incomplete",
      );
    }
  }

  /** Inserts a new clip and returns its snapshot. Without an acceptance the
   * snapshot is read back after commit, so the remote-Postgres round trip does
   * not hold the transaction's pooled connection open. */
  private async commitNewClip(
    acceptance: ClipCreationAcceptance | undefined,
    insert: ClipInsert,
  ): Promise<ClipSnapshot> {
    const read = async (db: Pick<Prisma.TransactionClient, "clip">, id: string) =>
      toClipSnapshot(
        await db.clip.findUniqueOrThrow({
          where: { id },
          select: clipSnapshotReadSelect,
        }),
      );
    if (acceptance) {
      return acceptance.accept(async (tx) => read(tx, (await insert(tx)).id));
    }
    const prisma = requirePrisma();
    const created = await prisma.$transaction(insert);
    return read(prisma, created.id);
  }

  async regenerateClips(
    scope: ActorScope,
    projectId: string,
    idempotencyKey: string,
    contentPack: ContentPack,
  ) {
    const prisma = requirePrisma();
    await workspaceService.requireActor(
      scope.actorUserId,
      scope.workspaceId,
      "processing.consume",
    );
    const parsedContentPack = contentPackSchema.parse(contentPack);

    const project = await prisma.project.findFirst({
      where: {
        id: projectId,
        workspaceId: scope.workspaceId,
        ...accessibleProjectWhere(),
      },
      select: {
        id: true,
        transcript: { select: { status: true } },
      },
    });

    if (!project) {
      throw new ClipActionError("project_not_found");
    }

    if (project.transcript?.status !== "completed") {
      throw new ClipActionError(
				"transcript_not_ready",
			);
    }

    // Regeneration costs no further minutes; it only requires the Project's
    // first speech-to-text admission to have settled its usage.
    await projectService.assertProjectProcessingSettled(
      scope,
      projectId,
    );

    const admitted = await getWorkflowRunLifecycle().admit({
      projectId,
      idempotencyKey,
      stage: "moment_detection",
      contentPack: parsedContentPack,
    });

    return {
      workflowRunId: admitted.id,
      acceptedAt: new Date().toISOString(),
      initialSeq: await getLastWorkflowSeq(projectId),
    };
  }

  async triggerClipRendering(
    scope: ActorScope,
    projectId: string,
    idempotencyKey: string,
    clipIds?: string[],
    aspectRatios?: ClipAspectRatio[],
    resolution: ClipRenderResolution = "1080p",
  ) {
    const requestedAspectRatios = normalizeAspectRatios(aspectRatios);
    // Fingerprint the caller's selector, never a fresh all-clips expansion.
    const selector = clipIds ? [...new Set(clipIds)].sort() : null;
    const accepted = await getOperationReceiptExecutor().execute({
      identity: { workspaceId: scope.workspaceId, actorUserId: scope.actorUserId, command: "render_clips", clientIdempotencyKey: idempotencyKey },
      input: { projectId, clipIds: selector, aspectRatios: requestedAspectRatios, resolution },
      authorize: async () => { await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "processing.consume"); },
      mutate: async (tx, receipt) => {
        const { now, tier, admission } = await this.openRenderAdmission(tx, scope, projectId);
        const clipsToRender = await tx.clip.findMany({ where: { projectId, ...(selector ? { id: { in: selector } } : {}) }, orderBy: { id: "asc" } });
        if (!clipsToRender.length) throw new ClipActionError("no_clips_available");
        return this.acceptRenders(tx, { projectId, receiptId: receipt.receiptId, clips: clipsToRender, aspectRatios: requestedAspectRatios, resolution, tier, now, admission });
      },
    });
    return accepted.value.response;
  }

  /** Fresh root render work under a receipt: takes the render admission locks, requires open admission, and reads
   * the Project again with the database clock. Receipt recovery never comes here. Call before any Clip lock. */
  private async openRenderAdmission(tx: Prisma.TransactionClient, scope: ActorScope, projectId: string): Promise<{ now: Date; tier: PricingTier; admission: ExecutionAdmission }> {
    const admission = await getWorkflowRunLifecycle().lockRenderAdmissionWithinTransaction(tx, projectId, scope.workspaceId);
    assertExecutionAdmissionOpen(admission);
    const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS "now"`;
    if (!clock) throw new ClipActionError("project_not_found");
    const project = await tx.project.findFirst({ where: { id: projectId, workspaceId: scope.workspaceId, ...accessibleProjectWhere(clock.now), workspace: { status: "active" } },
      select: { ingestStatus: true, workspace: { select: { pricingTier: true } } } });
    if (!project) throw new ClipActionError("project_not_found");
    // Such a render could only hold a render permit until its deadline. While the video is still being
    // imported the render waits for it, without a permit.
    if (project.ingestStatus === "ready" && !(await projectHasLiveSource(tx, projectId))) throw new ClipActionError("source_unavailable");
    return { now: clock.now, tier: resolvePricingTier(project.workspace.pricingTier), admission };
  }

  /** Admits one render per clip and aspect ratio and returns the receipt value that
   * `recoverClipRenderRunWithinTransaction` reads. It records accepted IDs, never execution authority. */
  private async acceptRenders(tx: Prisma.TransactionClient, input: { projectId: string; receiptId: string; clips: Clip[]; aspectRatios: ClipAspectRatio[];
    resolution: ClipRenderResolution; tier: PricingTier; now: Date; admission: ExecutionAdmission }) {
    const { projectId, clips, tier } = input;
    for (const clip of clips) assertClipExportDocumentAllowed(tier, decodeClipEditorDocumentFromStorage(clip, { durationSec: null, wholeSource: clip.wholeSource }));
    const resolution = resolvePlanRenderOutput(tier, input.resolution).resolution;
    const aspectRatios = input.aspectRatios.map(aspectRatio => clipAspectRatioToDb[aspectRatio]);
    const admitted = await getWorkflowRunLifecycle().admitClipRendering({ projectId, idempotencyKey: `render:${input.receiptId}`,
      variants: clips.flatMap(clip => aspectRatios.map(aspectRatio => ({ clipId: clip.id, aspectRatio, resolution }))) }, { tx, admission: input.admission });
    const selection = await tx.clipRender.findMany({ where: { clipId: { in: clips.map(clip => clip.id) }, exportVariantId: null, aspectRatio: { in: aspectRatios } }, orderBy: { id: "asc" },
      select: { id: true, clipId: true, aspectRatio: true, resolution: true, workflowRunId: true, status: true } });
    // A run this transaction created has not frozen its work set yet.
    const run = admitted.created ? { renderWorkSetFrozenAt: null } : await tx.workflowRun.findUniqueOrThrow({ where: { id: admitted.id }, select: { renderWorkSetFrozenAt: true } });
    if (!run.renderWorkSetFrozenAt) await tx.clipRender.updateMany({ where: { id: { in: selection.map(render => render.id) }, status: "pending", workflowRunId: null }, data: { workflowRunId: admitted.id } });
    await flushWorkspaceEvents(tx);
    for (const id of await flushProjectProgressDrains(tx)) collectExecutionDispatch(tx, id);
    const current = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { workflowEventSeq: true } });
    return { resourceType: "workflow_run", resourceId: admitted.id, value: { selection: selection.map(({ workflowRunId, status, ...render }) => ({ ...render,
      deferredToDrain: !!run.renderWorkSetFrozenAt && workflowRunId === null && status === "pending",
    })), response: {
      workflowRunId: admitted.id, acceptedAt: input.now.toISOString(), initialSeq: current.workflowEventSeq,
      clipCount: clips.length, variantCount: clips.length * aspectRatios.length, resolution,
    } } };
  }

  /** The Project's More moments: good moments past the Clip Limit, and what the installed detection run delivered. */
  async listSpareMoments(scope: ActorScope, projectId: string): Promise<ProjectSpareMoments> {
    await this.authorizeActor(scope, "content.view");
    // One snapshot, so a run installed between the reads cannot pair its notes with the moments it replaced.
    const { spareMoments, installed, newest } = await requirePrisma().$transaction(async (tx) => {
      const project = await tx.project.findFirst({ where: { id: projectId, workspaceId: scope.workspaceId, ...accessibleProjectWhere() }, select: { id: true } });
      if (!project) throw new ClipActionError("project_not_found");
      const spareMoments = await readSpareMomentFacts(tx, projectId);
      // A detection run completes in the transaction that installs its clips, so the last one to complete is the installed one.
      const installed = await tx.workflowRun.findFirst({ where: { projectId, stage: "moment_detection", status: "completed" }, orderBy: { updatedAt: "desc" },
        select: { selectionSummary: true, contentPack: { select: { maxClips: true } } } });
      const newest = await tx.workflowRun.findFirst({ where: { projectId, stage: "moment_detection" }, orderBy: { createdAt: "desc" }, select: { errorCode: true, selectionSummary: true } });
      return { spareMoments, installed, newest };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    const summary = installed?.selectionSummary ? clipSelectionSummarySchema.parse(installed.selectionSummary) : null;
    const empty = newest?.errorCode === "no_clips_detected" && newest.selectionSummary ? clipSelectionSummarySchema.parse(newest.selectionSummary) : null;
    return { spareMoments, selection: summary && { maxClips: installed?.contentPack?.maxClips ?? null, clipsDelivered: summary.clipsDelivered,
      belowFloor: summary.belowFloor, uncheckedWindows: summary.uncheckedWindows, emptyLengths: summary.emptyLengths },
      emptyRun: empty && { uncheckedWindows: empty.uncheckedWindows, emptyLengths: empty.emptyLengths } };
  }

  /**
   * Turns a spare moment into a Clip with the spare's id and admits its render. The spare's id is also the
   * idempotency key, so a retry returns the first acceptance and wakes the same run. `workflowRunId` is null when
   * another member had already added it: nothing is admitted then.
   */
  async addSpareMoment(scope: ActorScope, projectId: string, spareId: string): Promise<{ clip: ClipSnapshot; workflowRunId: string | null }> {
    let library: LibraryWriteScope | null = null;
    const accepted = await getOperationReceiptExecutor().execute<{ selection: unknown[]; response: { workflowRunId: string } | null }>({
      identity: { workspaceId: scope.workspaceId, actorUserId: scope.actorUserId, command: "add_spare_moment", clientIdempotencyKey: spareId },
      input: { projectId, spareId },
      authorize: async () => {
        await this.authorizeActor(scope, "content.edit");
        await this.authorizeActor(scope, "processing.consume");
      },
      prepare: async () => {
        const spare = await requirePrisma().spareMoment.findFirst({ where: { id: spareId, projectId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } }, select: { clip: true } });
        library = spare && detectedClipLibraryPlan([decodeSpareMoment(spare.clip)]) ? await this.libraryScope(scope) : null;
      },
      // library lock before any asset or kit lock; see library-reference-guard.ts. Ahead of the receipt lock.
      firstInTransaction: async (tx) => { if (library) await acquireLibraryLockShared(tx, library.workspaceId); },
      mutate: async (tx, receipt) => {
        const { now, tier, admission } = await this.openRenderAdmission(tx, scope, projectId);
        // Every install replaces the whole set under the Project lock held here, so a row that is still here belongs
        // to the installed result.
        const spare = await tx.spareMoment.findFirst({ where: { id: spareId, projectId } });
        if (!spare) {
          // Another member added it first: their receipt owns the render.
          const added = await tx.clip.findFirst({ where: { id: spareId, projectId }, select: { id: true } });
          if (!added) throw new ClipActionError("spare_moment_unavailable");
          return { resourceType: "clip", resourceId: added.id, value: { selection: [], response: null } };
        }
        let row = decodeSpareMoment(spare.clip);
        const plan = detectedClipLibraryPlan([row]);
        if (plan) {
          // Its files were not known before the transaction, and their lock cannot be taken after the Project's.
          if (!library) throw new ClipActionError("spare_moment_conflict");
          row = (await stripDetectedClipRows(tx, library, [row], plan, { lockHeld: true })).rows[0]!;
        }
        const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: spare.workflowRunId }, select: { contentPack: { select: { defaultAspectRatio: true } } } });
        const highest = await tx.clip.aggregate({ where: { projectId, workflowRunId: spare.workflowRunId }, _max: { index: true } });
        const clip = await tx.clip.create({ data: { ...row, id: spare.id, projectId, workflowRunId: spare.workflowRunId, index: (highest._max.index ?? -1) + 1 } });
        await tx.spareMoment.delete({ where: { id: spare.id } });
        return this.acceptRenders(tx, { projectId, receiptId: receipt.receiptId, clips: [clip], resolution: "1080p", tier, now, admission,
          aspectRatios: normalizeAspectRatios(run.contentPack ? [defaultAspectRatioSchema.parse(run.contentPack.defaultAspectRatio)] : undefined) });
      },
    }).catch((error: unknown) => {
      // The executor has already looked for this command's receipt, so a unique clash or deadlock left here is another
      // write, such as a clip made by hand that took the same index. The transaction rolled back and the spare is still there.
      throw transactionConflict(error) || error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" ? new ClipActionError("spare_moment_conflict") : error;
    });
    // A replay can outlive its Clip: it was deleted, or a new detection run replaced it.
    const clip = await requirePrisma().clip.findFirst({ where: { id: spareId, projectId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } }, select: clipSnapshotReadSelect });
    if (!clip) throw new ClipActionError("spare_moment_unavailable");
    return { clip: toClipSnapshot(clip), workflowRunId: accepted.value.response?.workflowRunId ?? null };
  }

  /**
   * How much render work has ALREADY landed for a project — consulted by the
   * worker when a claimed clip_rendering run finds zero pending variants.
   * Live incident 2026-08-06: a run rendered every variant, then its
   * completion bookkeeping threw (expired transaction), the run requeued,
   * and the retry found nothing pending — `no_renderable_clips` is a listed
   * PERMANENT failure code, so a fully-successful render surfaced to the
   * user as "Something went wrong". A retry that finds completed variants
   * must complete the run instead of failing it; this summary is how it
   * tells that state apart from a genuinely-empty project.
   */
  async getCompletedClipRenderSummaryForProject(projectId: string) {
    const prisma = requirePrisma();
    const completed = await prisma.clipRender.findMany({
      where: {
        status: "completed",
        clip: { projectId, project: accessibleProjectWhere() },
      },
      select: { clipId: true },
    });
    return {
      completedVariantCount: completed.length,
      completedClipCount: new Set(completed.map((render) => render.clipId)).size,
    };
  }

  async getProjectRenderStorageReferences(projectId: string) {
    const prisma = requirePrisma();
    const [renders, exportVariants] = await Promise.all([
      prisma.clipRender.findMany({
        where: {
          storageKey: { not: null },
          clip: { projectId },
        },
        select: { storageKey: true },
      }),
      prisma.clipExportVariant.findMany({
        where: {
          storageKey: { not: null },
          export: { projectId },
        },
        select: { storageKey: true },
      }),
    ]);
    return new Set(
      [...renders, ...exportVariants].flatMap((row) =>
        row.storageKey ? [row.storageKey] : [],
      ),
    );
  }

  async getPendingClipRendersForProject(projectId: string) {
    const prisma = requirePrisma();
    const renders = await prisma.clipRender.findMany({
      where: {
        status: "pending",
        clip: { projectId, project: accessibleProjectWhere() },
      },
      include: {
        clip: true,
        exportVariant: { select: { exportId: true } },
      },
    });

    return sortPendingClipRenders(renders);
  }

  async getPendingClipRendersForWorkSet(
    projectId: string,
    workflowRunId: string,
  ) {
    const prisma = requirePrisma();
    const renders = await prisma.clipRender.findMany({
      where: {
        workflowRunId,
        status: "pending",
        clip: { projectId, project: accessibleProjectWhere() },
      },
      include: {
        clip: true,
        exportVariant: { select: { exportId: true, watermark: true } },
      },
    });
    return sortPendingClipRenders(renders);
  }

  /**
   * Loads every mutable input a clip-render attempt is allowed to observe in
   * one repeatable-read transaction. The worker must consume this value as an
   * immutable attempt-start snapshot instead of interleaving project and
   * render-row reads with source I/O.
   */
  async getFrozenRenderingStateForWorkSet(
    projectId: string,
    workflowRunId: string,
    /** A render group reads only its own members. */
    variantIds?: readonly string[],
  ) {
    const prisma = requirePrisma();
    const snapshotAt = new Date();
    return prisma.$transaction(
      async (tx) => {
        const project = await tx.project.findFirst({
          where: { id: projectId, ...accessibleProjectWhere(snapshotAt) },
          select: {
            sourceStorageKey: true,
            sourceSizeBytes: true,
            sourceDurationSeconds: true,
            sourceProbe: true,
            workspaceId: true,
            brandSnapshot: true,
            languageCode: true,
            transcript: { select: { languageCode: true } },
            workspace: { select: { ownerUserId: true, pricingTier: true } },
          },
        });
        if (!project) return null;

        const pendingRenders = await tx.clipRender.findMany({
          where: {
            workflowRunId,
            status: "pending",
            ...(variantIds ? { id: { in: [...variantIds] } } : {}),
            clip: {
              projectId,
              project: accessibleProjectWhere(snapshotAt),
            },
          },
          include: {
            clip: true,
            exportVariant: { select: { exportId: true, watermark: true } },
          },
        });

        return {
          sourceStorageKey: project.sourceStorageKey,
          // Source keys are written once per ingest, so key and byte size
          // identify the immutable object whose probe a worker may reuse.
          sourceSizeBytes:
            project.sourceSizeBytes === null ? null : Number(project.sourceSizeBytes),
          // The exact edge for clip windows (see clipSourceEdgeSec), not the rounded billing seconds.
          sourceDurationSeconds: clipSourceEdgeSec(project),
          workspaceOwnerUserId: project.workspace.ownerUserId,
          workspaceId: project.workspaceId,
          captionLanguage: effectiveCaptionLanguage(project),
          pricingTier: resolvePricingTier(project.workspace.pricingTier),
          brandSnapshot: {
            status: "available" as const,
            value: project.brandSnapshot,
          },
          pendingRenders: sortPendingClipRenders(pendingRenders),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  /** Queues a fresh clip_rendering run for variants that were added while a
   *  now-completed run was already rendering (the one-live-run guard absorbed
   *  their trigger, but that run had already snapshotted its work). Keyed to
   *  the completed run so a crashed retry of the same completion can't queue
   *  twice; a P2002 from the one-live-run index means another live run
   *  already exists and will pick the variants up. */
  async queueFollowUpRenderRun(projectId: string, completedRunId: string) {
    await getWorkflowRunLifecycle().admit({
      projectId,
      idempotencyKey: `drain-${completedRunId}`,
      stage: "clip_rendering",
    });
  }

  async getClipDownloadUrl(
    scope: ActorScope,
    projectId: string,
    clipId: string,
    aspectRatio: ClipAspectRatio = "9:16",
  ): Promise<{
    downloadUrl: string;
    expiresInSeconds: number;
    fileName: string;
    /** True when `downloadUrl` points at the lightweight preview proxy
     *  rather than a finished render — see the fallback below. */
    isPreviewProxy?: boolean;
    /** The proxy's t=0 expressed in source time; only present alongside
     *  `isPreviewProxy`. Callers must subtract this from source-time
     *  boundaries before seeking/trimming against the proxy. */
    previewStartSec?: number;
  }> {
    await this.authorizeActor(scope, "content.download");
    const prisma = requirePrisma();
    const aspectRatioDb = clipAspectRatioToDb[aspectRatio];

    const render = await prisma.clipRender.findFirst({
      where: {
        clipId,
        aspectRatio: aspectRatioDb,
        exportVariantId: null,
        clip: {
          projectId,
          project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
        },
      },
      include: {
        clip: true,
      },
    });

    if (render && render.status === "completed" && render.storageKey) {
      const slug = aspectRatioSlug.get(aspectRatio) ?? "9x16";
      const fileName = `clip-${render.clip.index + 1}-${render.clip.category}-${slug}.mp4`;
      const downloadUrl = await presignDownloadUrl({
        key: render.storageKey,
        fileName,
      });

      await analyticsService.recordProjectEvent({
        projectId,
        clipId,
        type: "download_opened",
        metadata: { aspectRatio },
      });

      return {
        downloadUrl,
        expiresInSeconds: 3600,
        fileName,
      };
    }

    // No completed render for this aspect ratio yet (or none was ever
    // queued) — fall back to the lightweight, aspect-ratio-agnostic preview
    // proxy so callers still get something playable instead of a hard
    // error. This path is never reached by an explicit "Download" click
    // (the UI only offers that button once `hasAsset` is true), so it's
    // exclusively the inline-preview path — no `download_opened` analytics.
    const clip =
      render?.clip ??
      (await prisma.clip.findFirst({
        where: { id: clipId, projectId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
      }));

    if (clip?.previewStorageKey) {
      const fileName = `clip-${clip.index + 1}-preview.mp4`;
      const downloadUrl = await presignDownloadUrl({
        key: clip.previewStorageKey,
        fileName,
      });

      return {
        downloadUrl,
        expiresInSeconds: 3600,
        fileName,
        isPreviewProxy: true,
        previewStartSec: clip.previewStartSec ?? 0,
      };
    }

    if (!render) {
      throw new ClipActionError("clip_render_not_found");
    }

    throw new ClipActionError(
			"clip_render_not_ready",
		);
  }

  /**
   * Resolves the initial clip-row previews in one database read and one HTTP
   * response. Browsers otherwise queue ten independent same-origin requests
   * behind their per-origin connection limit, making later rows wait for
   * multiple database-latency waves before they can paint.
   */
  async getProjectClipPreviewUrls(
    scope: ActorScope,
    projectId: string,
    aspectRatio: ClipAspectRatio = "9:16",
  ): Promise<{
    previews: Record<
      string,
      {
          downloadUrl: string;
          expiresInSeconds: number;
          fileName: string;
          isPreviewProxy?: boolean;
          previewStartSec?: number;
        }
      | null
    >;
  }> {
    await this.authorizeActor(scope, "content.view");
    const prisma = requirePrisma();
    const aspectRatioDb = clipAspectRatioToDb[aspectRatio];
    const clips = await prisma.clip.findMany({
      where: {
        projectId,
        project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
      },
      orderBy: { index: "asc" },
      select: {
        id: true,
        index: true,
        category: true,
        previewStorageKey: true,
        previewStartSec: true,
        renders: {
          where: {
            aspectRatio: aspectRatioDb,
            exportVariantId: null,
          },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            status: true,
            storageKey: true,
          },
        },
      },
    });

    const previews = await Promise.all(
      clips.map(async (clip) => {
        const render = clip.renders[0];
        if (render?.status === "completed" && render.storageKey) {
          const slug = aspectRatioSlug.get(aspectRatio) ?? "9x16";
          const fileName = `clip-${clip.index + 1}-${clip.category}-${slug}.mp4`;
          return [
            clip.id,
            {
              downloadUrl: await presignDownloadUrl({
                key: render.storageKey,
                fileName,
              }),
              expiresInSeconds: 3600,
              fileName,
            },
          ] as const;
        }

        if (clip.previewStorageKey) {
          const fileName = `clip-${clip.index + 1}-preview.mp4`;
          return [
            clip.id,
            {
              downloadUrl: await presignDownloadUrl({
                key: clip.previewStorageKey,
                fileName,
              }),
              expiresInSeconds: 3600,
              fileName,
              isPreviewProxy: true as const,
              previewStartSec: clip.previewStartSec ?? 0,
            },
          ] as const;
        }

        return [clip.id, null] as const;
      }),
    );

    return { previews: Object.fromEntries(previews) };
  }

  /**
   * Resolves a presigned URL for a clip's preview proxy (if one has been
   * generated yet) for the studio editor. Returns nulls when no proxy
   * exists so the caller can fall back to the full source. Kept separate
   * from {@link getClipDownloadUrl} because the studio has no aspect-ratio
   * selector to key a render lookup off of — it always wants "whatever
   * preview exists for this clip," full stop.
   *
   * `waveformPeaksUrl` is a same-origin authenticated API endpoint, not a
   * private-R2 presign. Browser fetches of the latter require bucket CORS;
   * the endpoint keeps the page's critical path free of an R2 GET and streams
   * only this small validated metadata artifact after the editor paints.
   */
  async getClipPreviewSource(
    scope: ActorScope,
    projectId: string,
    clipId: string,
  ): Promise<{
    previewUrl: string | null;
    previewStartSec: number;
    previewDurationSec: number | null;
    waveformPeaksUrl: string | null;
  }> {
    await this.authorizeActor(scope, "content.view");
    const prisma = requirePrisma();

    const clip = await prisma.clip.findFirst({
      where: {
        id: clipId,
        projectId,
        project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
      },
      select: {
        previewStorageKey: true,
        previewStartSec: true,
        previewDurationSec: true,
      },
    });

    if (!clip?.previewStorageKey) {
      return {
        previewUrl: null,
        previewStartSec: 0,
        previewDurationSec: null,
        waveformPeaksUrl: null,
      };
    }

    try {
      const previewUrl = await presignDownloadUrl({
        key: clip.previewStorageKey,
        expiresIn: 3600,
      });

      return {
        previewUrl,
        previewStartSec: clip.previewStartSec ?? 0,
        previewDurationSec: clip.previewDurationSec ?? null,
        waveformPeaksUrl:
          `/api/projects/${encodeURIComponent(projectId)}/clips/${encodeURIComponent(clipId)}/preview-peaks` +
          `?v=${encodeURIComponent(clip.previewStorageKey.split("/").at(-1) ?? "preview")}`,
      };
    } catch {
      return {
        previewUrl: null,
        previewStartSec: 0,
        previewDurationSec: null,
        waveformPeaksUrl: null,
      };
    }
  }

  /** Reads the small peaks sibling for the authenticated same-origin API.
   * Missing, silent, or malformed artifacts are normal and return null. */
  async getClipPreviewPeaks(
    scope: ActorScope,
    projectId: string,
    clipId: string,
  ): Promise<ClipPreviewPeaks | null> {
    await this.authorizeActor(scope, "content.view");
    const prisma = requirePrisma();
    const clip = await prisma.clip.findFirst({
      where: { id: clipId, projectId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
      select: { previewStorageKey: true },
    });
    if (!clip?.previewStorageKey) return null;
    try {
      const value = await getJsonObject({
        key: derivePeaksStorageKey(clip.previewStorageKey),
        maxBytes: 256 * 1024,
      });
      return isClipPreviewPeaks(value) ? value : null;
    } catch {
      return null;
    }
  }

  /**
   * Loads the editor document + revision for the studio, plus the immutable
   * revision-zero original used by Reset-to-original. Before the first save
   * no snapshot exists yet, so the current state IS the original.
   */
  async getClipEditorDocument(
    actor: ClipEditorDocumentActorScope,
    projectId: string,
    clipId: string,
  ): Promise<{
    revision: number;
    document: EditorDocument;
    original: EditorDocument;
    /** `Clip.layoutEvidence` from `prepare_clip`, or null before analysis
     *  (or when stored evidence no longer parses). Derived data beside the
     *  document; the client never saves it. */
    layoutEvidence: ClipLayoutEvidenceOutcome | null;
  }> {
    const result = await clipEditorDocumentPersistence.readDocument({
      ...actor,
      projectId,
      clipId,
    });
    return {
      revision: result.revision,
      document: result.document,
      original: result.original,
      layoutEvidence: parseClipLayoutEvidence(result.evidence.layout),
    };
  }

  /** Lightweight readiness read for the Studio's poll while a clip prepares. Keep this separate from
   * getClipEditorDocument: transcripts and editor JSON can be large, while the poll needs one derived column and
   * whether a render of the clip is queued or running (the only thing that can write it). */
  async getClipLayout(
    scope: ActorScope,
    projectId: string,
    clipId: string,
  ): Promise<{ evidence: ClipLayoutEvidenceOutcome | null; preparing: boolean }> {
    await this.authorizeActor(scope, "content.view");
    const prisma = requirePrisma();
    const clip = await prisma.clip.findFirst({
      where: { id: clipId, projectId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
      select: { layoutEvidence: true },
    });
    if (!clip) throw new ClipActionError("clip_not_found");
    return { evidence: parseClipLayoutEvidence(clip.layoutEvidence), preparing: await clipLayoutInFlight(prisma, clipId) };
  }
}

export const clipService = new ClipService();
