import { ClipEditorRevisionConflictError, ClipEditorDocumentPersistenceError, canonicalizeDocument, persistenceError, decodeClipEditorDocumentFromStorage, type ClipSourceWindow, } from "./clip-editor-document-codec";
export { ClipEditorRevisionConflictError, ClipEditorDocumentPersistenceError, canonicalizeDocument, persistenceError, decodeClipEditorDocumentFromStorage, decodeFrozenClipEditorDocument, type ClipSourceWindow, type ClipEditorDocumentPersistenceErrorCode } from "./clip-editor-document-codec";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { getPrismaClient } from "@narriflow/db/client";
import {
  clipDurationBounds,
  clipDurationWithinBounds,
  clipSourceEdgeSec,
  DEFAULT_CAPTION_PRESET,
  applyEditorAction,
  applyStudioEditsPatchSchema,
  editorDocumentSchema,
  editorDocumentsEqual,
  getEffectiveClipTiming,
  mergeCorrectedWordsIntoWindow,
  normalizeTranscriptSliceForClip,
  replaceCaptionEmojis,
  sourceProbeSchema,
  splitUtterancesIntoSentences,
  updateClipBoundariesSchema,
  updateClipTranscriptSliceSchema,
  type EditorDocument,
  type ApplyStudioEditsPatch,
  type CaptionEmojiRef,
  type ClipStatus,
  type TranscriptUtterance,
} from "@narriflow/validators";
import { UnsafeUrlError } from "./url-policy";
import { tryDerivePeaksStorageKey } from "./clip-preview-storage";
import { preparationContains, preparationNeed, storedProxyWindow } from "./clip-preparation-window";
import { computeDurationOptimality, computePlatformScore } from "./clip-scoring";
import {
  admitMediaCleanupObligations,
  type MediaCleanupObligationInput,
} from "./media-cleanup";
import { accessibleProjectWhere } from "./project-access";
import type { ActorScope } from "./actor-scope";
import { workspaceService } from "./workspace.service";
import { assertEditorDocumentFeatureDelta, introducedMotionGraphicImages, introducedUploadSelection } from "./scene-document-mutation";
import { visualAssetService } from "./visual-asset.service";
import { introducedMediaOverlays, mediaOverlayReferences } from "./media-overlay-references";
import { resolveBrandOwner, type BrandOwner } from "./brand-ownership";
import {
  guardLibraryReferences,
  libraryDocumentCheck,
  libraryFontKey,
  namesLibraryReferences,
  settleLibraryChecks,
  unionLibraryIds,
  type LibraryDocumentCheck,
  type LiveLibraryReferences,
} from "./library-reference-guard";
import { transactionConflict } from "./transaction-conflict";
import { applyTitlePatch, clipEditedDurationSec, clipTitleWords, type TitlePatchOutcome } from "./clip-title-text";

export interface ClipEditorDocumentStoredState {
  workspaceId: string;
  projectId: string;
  clipId: string;
  revision: number;
  document: EditorDocument;
  original: EditorDocument | null;
  /** The clip's AI title and hook text: the words Apply to all clips gives a clip without a title layer. */
  title: string | null;
  hookText: string;
  sourceDurationSec: number | null;
  /** The clip is its whole source; `clipDurationBounds(wholeSource)` bounds its window. */
  wholeSource: boolean;
  /** The model that decides the clip's effective window (sentence expansion), with the document. */
  llmModel: string;
  /** The committed source has no video, so its preview proxy is an audiogram that bakes in the caption highlight colour. */
  sourceAudioOnly: boolean;
  sourceStorageKey: string | null;
  viralityScore: number;
  status: ClipStatus;
  preview: {
    storageKey: string | null;
    startSec: number | null;
    durationSec: number | null;
  };
  evidence: {
    /** `Clip.layoutEvidence`, unparsed. */
    layout: unknown | null;
  };
  scores: {
    durationOptimality: number;
    tiktok: number;
    youtube: number;
    instagram: number;
  };
  mutableRenders: Array<{ id: string; storageKey: string | null }>;
}

/** A clip the project-selection read could not decode. It is skipped, and its revision still
 *  guards the commit, so a concurrent repair of it is noticed like any other change. */
export interface ClipEditorDocumentUnreadableClip {
  unreadable: true;
  clipId: string;
  revision: number;
}

export type ClipEditorDocumentActorScope = ActorScope;

export interface ClipEditorDocumentScope extends ClipEditorDocumentActorScope {
  projectId: string;
  clipId: string;
}

export type ClipEditorDocumentMutationIntent =
  | { kind: "replace"; baseRevision: number; document: EditorDocument }
  | { kind: "reset"; baseRevision: number }
  | { kind: "set_boundaries"; startSec: number; endSec: number }
  | { kind: "set_transcript"; transcriptSlice: TranscriptUtterance[] }
  | {
      kind: "set_caption_preset";
      captionPreset: EditorDocument["captionPreset"] | null;
    }
  | { kind: "set_broll_url"; brollUrl: string | null }
  | { kind: "set_studio_edits"; studioEdits: EditorDocument["studioEdits"] };

export type ClipEditorProjectSelectionIntent =
  | {
      kind: "set_caption_preset";
      captionPreset: EditorDocument["captionPreset"];
      /** Caption Emojis by Clip id, suggested from the clip at `revision`. Written
       * in the same update only into a clip still at that revision with an empty
       * map, so emojis added since are never replaced and a suggestion for
       * words, cuts or masks that changed since is never written. */
      captionEmojis?: ReadonlyMap<string, { readonly revision: number; readonly emojis: Readonly<Record<string, CaptionEmojiRef>> }>;
    }
  | {
      kind: "patch_studio_edits";
      patches: ReadonlyArray<ApplyStudioEditsPatch>;
    };

export interface ClipEditorProjectSelectionResult {
  updated: number;
  /** Per-clip title outcomes when the patches carry a title: changed title layers, new title
   *  layers, and clips left without one (at the layer limit or without usable words). */
  title?: { restyled: number; created: number; skipped: number };
  /** Clips skipped because their stored document could not be read; absent when none. */
  unreadable?: number;
  /** Clips whose update also wrote `captionEmojis` from the intent. */
  captionEmojisAdded: number;
  /** Clips with intent emojis that were not written because the clip changed since
   *  their revision, and still has no emojis. */
  captionEmojisStale: number;
}

export interface ClipEditorDocumentMutationResult {
  revision: number;
  document: EditorDocument;
  noop: boolean;
  /** A reset only: layers of the restored original dropped because their library file is gone (0 when none). */
  removedMissingMedia?: number;
}

interface ClipEditorDocumentCommit {
  scope: ClipEditorDocumentScope;
  expectedRevision: number;
  nextDocument: EditorDocument;
  captureOriginal: EditorDocument | null;
  retirePreview: boolean;
  /** The preview tuple the retain-or-retire decision was made on. The commit holds only while the clip still stores exactly
   *  it; set whenever the commit `affects` the proxy (a window change, or an audio-only colour change). */
  expectedPreview: ClipEditorDocumentStoredState["preview"] | null;
  scores: ClipEditorDocumentStoredState["scores"];
  cleanupIntents: MediaCleanupObligationInput[];
  /**
   * The library files `nextDocument` names, absent when it names none (plan D7). The store takes the Workspace
   * library lock as the first statement of its transaction, checks which of them are live, and writes
   * `check.settle(live).document`; a file that is not live and was not already named is a refusal.
   */
  library?: ClipEditorDocumentLibraryGuard;
}

export interface ClipEditorDocumentLibraryGuard {
  check: LibraryDocumentCheck;
  /**
   * A reset only: the stored document at `expectedRevision`. When the settled document equals it (the restored
   * original is the document, or differs only by layers whose file is gone), the store writes nothing and returns the
   * state at that revision; the caller reads an unchanged revision as a no-op.
   */
  unchangedFrom?: EditorDocument;
  /** Whose library the files must belong to. Absent only in tests with an in-memory store. */
  owner: BrandOwner | null;
}

interface ClipEditorProjectSelectionScope extends ClipEditorDocumentActorScope {
  projectId: string;
  excludeClipId?: string;
}

interface ClipEditorProjectSelectionCommit {
  scope: ClipEditorProjectSelectionScope;
  expectedRevisions: Array<{ clipId: string; revision: number }>;
  documents: ClipEditorDocumentCommit[];
}

export interface ClipEditorDocumentStore {
  read(scope: ClipEditorDocumentScope): Promise<ClipEditorDocumentStoredState | null>;
  /**
   * The Project's whole source transcript (megabytes), read only by a boundary edit. Empty only
   * when the Project has no transcript; a malformed one is `corrupt_stored_document`.
   */
  readSourceTranscript(scope: ClipEditorDocumentScope): Promise<TranscriptUtterance[]>;
  confirmRevision(scope: ClipEditorDocumentScope, expectedRevision: number): Promise<boolean>;
  commit(input: ClipEditorDocumentCommit): Promise<ClipEditorDocumentStoredState | null>;
  readProjectSelection(
    scope: ClipEditorProjectSelectionScope,
  ): Promise<Array<ClipEditorDocumentStoredState | ClipEditorDocumentUnreadableClip> | null>;
  commitProjectSelection(input: ClipEditorProjectSelectionCommit): Promise<boolean>;
}

export interface ClipEditorDocumentDiagnostics {
  record(event: {
    actorUserId: string;
    projectId: string;
    clipId: string | null;
    mutationKind:
      | ClipEditorDocumentMutationIntent["kind"]
      | `project_${ClipEditorProjectSelectionIntent["kind"]}`;
    attempt: number;
    baseRevision: number | null;
    resultingRevision: number;
    noop: boolean;
    invalidationClasses: string[];
    cleanupCount: number;
    outcome: "accepted" | "conflict" | "rejected";
    elapsedMs: number;
  }): void;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

/** The library check a commit carries: the files `next` names, judged against the stored `current`. */
function libraryGuardFor(
  current: EditorDocument,
  next: EditorDocument,
  intentKind: string,
  owner: BrandOwner | null,
  onSettled?: (removed: number) => void,
): ClipEditorDocumentLibraryGuard | undefined {
  const check = libraryDocumentCheck(current, next, intentKind);
  if (!check) return undefined;
  const unchangedFrom = intentKind === "reset" ? { unchangedFrom: current } : {};
  if (!onSettled) return { check, owner, ...unchangedFrom };
  return { owner, ...unchangedFrom, check: { ids: check.ids, settle: (live) => { const settlement = check.settle(live); onSettled(settlement.removed); return settlement; } } };
}

/** True when the commit wrote nothing: the store returned the state at the revision it was asked to fence on. */
const commitWroteNothing = (committed: ClipEditorDocumentStoredState, expectedRevision: number) => committed.revision === expectedRevision;

function sourceOf(state: Pick<ClipEditorDocumentStoredState, "sourceDurationSec" | "wholeSource">): ClipSourceWindow {
  return { durationSec: state.sourceDurationSec, wholeSource: state.wholeSource };
}

function durationScores(
  state: ClipEditorDocumentStoredState,
  document: EditorDocument,
): ClipEditorDocumentStoredState["scores"] {
  const durationSec = document.clipEndSec - document.clipStartSec;
  return {
    durationOptimality: computeDurationOptimality(durationSec),
    tiktok: computePlatformScore(state.viralityScore, durationSec, "tiktok"),
    youtube: computePlatformScore(state.viralityScore, durationSec, "youtube"),
    instagram: computePlatformScore(state.viralityScore, durationSec, "instagram"),
  };
}

function cleanupIntents(
  state: ClipEditorDocumentStoredState,
  retirePreview: boolean,
): MediaCleanupObligationInput[] {
  const obligation = (
    cleanupClass: MediaCleanupObligationInput["cleanupClass"],
    objectKey: string,
  ): MediaCleanupObligationInput => ({
    origin: "clip_editor_document_persistence",
    projectId: state.projectId,
    clipId: state.clipId,
    cleanupClass,
    objectKey,
  });
  const intents: MediaCleanupObligationInput[] = state.mutableRenders.flatMap((render) =>
    render.storageKey
      ? [obligation("mutable_render", render.storageKey)]
      : [],
  );
  if (retirePreview && state.preview.storageKey) {
    intents.push(obligation("preview_proxy", state.preview.storageKey));
    const peaksKey = tryDerivePeaksStorageKey(state.preview.storageKey);
    if (peaksKey) intents.push(obligation("preview_peaks", peaksKey));
  }
  return [...new Map(intents.map((intent) => [intent.objectKey, intent])).values()];
}

/** Clip Emphasis Words are set when the clip is created; a client's
 * document never changes them, and the commit never writes their column. */
function withStoredEmphasisWords(
  document: EditorDocument,
  stored: EditorDocument,
): EditorDocument {
  const { emphasisWords: _client, ...rest } = document;
  return stored.emphasisWords ? { ...rest, emphasisWords: stored.emphasisWords } : rest;
}

/**
 * What a document change does to the clip's stored preview proxy, decided from the state it was read in.
 * The proxy is cut over a padded source window and, for an audio-only source, bakes in the caption highlight colour.
 * - A window change keeps the proxy while its playable interval strictly contains the new document's effective window,
 *   and retires it otherwise.
 * - A colour change on an audio-only source always retires it (including when the same save also trims); a caption colour
 *   edit on a video source never affects the proxy.
 * Whenever the proxy is affected the commit carries the observed tuple as part of its optimistic guard, so a preparation
 * that published a different proxy in between makes the commit retry instead of keeping or retiring the wrong one.
 */
export function previewEffect(
  state: Pick<ClipEditorDocumentStoredState, "document" | "preview" | "llmModel" | "sourceAudioOnly">,
  next: EditorDocument,
): { affected: boolean; retire: boolean; expectedPreview: ClipEditorDocumentStoredState["preview"] | null } {
  const need = preparationNeed(next, state.llmModel);
  const rawWindowChanged = state.document.clipStartSec !== next.clipStartSec || state.document.clipEndSec !== next.clipEndSec;
  // The effective window can also move without the raw trim (a transcript edit that changes sentence boundaries).
  const before = preparationNeed(state.document, state.llmModel);
  const windowChanged = rawWindowChanged || before.startMs !== need.startMs || before.endMs !== need.endMs;
  const colourChanged = state.sourceAudioOnly && state.document.captionPreset.highlightColor !== next.captionPreset.highlightColor;
  const affected = windowChanged || colourChanged;
  const { storageKey, startSec, durationSec } = state.preview;
  const contained = storageKey !== null && startSec !== null && durationSec !== null && preparationContains(storedProxyWindow({ startSec, durationSec }), need);
  return { affected, retire: storageKey !== null && (colourChanged || (windowChanged && !contained)), expectedPreview: affected ? state.preview : null };
}

type ClipBoundaryIntent = Extract<ClipEditorDocumentMutationIntent, { kind: "set_boundaries" }>;
type ClipDocumentIntent = Exclude<ClipEditorDocumentMutationIntent, ClipBoundaryIntent>;

/**
 * A boundary edit re-derives the clip's words from the Project's source transcript. The transcript is
 * an argument, not stored state, so only this planner can see it and the caller must have read it:
 * an empty one writes an empty slice, which is right only for a Project that has no transcript.
 */
function planBoundaries(
  state: ClipEditorDocumentStoredState,
  intent: ClipBoundaryIntent,
  sourceTranscript: TranscriptUtterance[],
): EditorDocument {
  const requested = updateClipBoundariesSchema.safeParse(intent);
  if (!requested.success) {
    persistenceError("editor_boundaries_invalid", "clip boundaries are invalid");
  }
  const bounds = clipDurationBounds(state.wholeSource);
  const requestedDurationSec = requested.data.endSec - requested.data.startSec;
  if (!clipDurationWithinBounds(requestedDurationSec, state.wholeSource, 0)) {
    persistenceError(
      "editor_boundaries_invalid",
      `clip must be ${bounds.minSec} to ${bounds.maxSec} seconds`,
    );
  }
  if (
    state.sourceDurationSec !== null &&
    requested.data.endSec > state.sourceDurationSec + 0.001
  ) {
    persistenceError(
      "editor_boundaries_invalid",
      "clip boundaries extend beyond the source duration",
    );
  }
  const effective = getEffectiveClipTiming({
    utterances: splitUtterancesIntoSentences(sourceTranscript),
    startSec: requested.data.startSec,
    endSec: requested.data.endSec,
    sourceDurationSec: state.sourceDurationSec,
    // A whole-source clip keeps its own ceiling: the codec refuses one that grew past it.
    ...(state.wholeSource ? { maxDurationSec: bounds.maxSec } : {}),
  });
  // The same reducer the Studio uses, so Scenes, text, SFX, and whole-clip
  // motion move with the footage instead of being left behind.
  const moved = applyEditorAction(state.document, {
    type: "setClipBoundaries",
    startSec: effective.startSec,
    endSec: effective.endSec,
  });
  return canonicalizeDocument(
    applyEditorAction(moved, {
      type: "setTranscriptSlice",
      transcriptSlice:
        sourceTranscript.length > 0
          ? mergeCorrectedWordsIntoWindow(
              effective.transcriptSlice,
              state.document.transcriptSlice,
            )
          : [],
    }),
    sourceOf(state),
  );
}

function planNextDocument(
  state: ClipEditorDocumentStoredState,
  intent: ClipDocumentIntent,
): EditorDocument | null {
  if (intent.kind === "replace") {
    return withStoredEmphasisWords(canonicalizeDocument(intent.document, sourceOf(state)), state.document);
  }
  if (intent.kind === "reset") {
    return state.original
      ? withStoredEmphasisWords(canonicalizeDocument(state.original, sourceOf(state)), state.document)
      : null;
  }
  if (intent.kind === "set_caption_preset") {
    return canonicalizeDocument(
      {
        ...state.document,
        captionPreset: intent.captionPreset ?? DEFAULT_CAPTION_PRESET,
      },
      sourceOf(state),
    );
  }
  if (intent.kind === "set_broll_url") {
    return canonicalizeDocument(
      { ...state.document, brollUrl: intent.brollUrl },
      sourceOf(state),
    );
  }
  if (intent.kind === "set_studio_edits") {
    return canonicalizeDocument(
      { ...state.document, studioEdits: intent.studioEdits },
      sourceOf(state),
    );
  }
  const parsed = updateClipTranscriptSliceSchema.safeParse({
    transcriptSlice: intent.transcriptSlice,
  });
  if (!parsed.success) {
    persistenceError("corrupt_stored_document", "transcript mutation is malformed");
  }
  return canonicalizeDocument(
    {
      ...state.document,
      transcriptSlice: normalizeTranscriptSliceForClip(
        parsed.data.transcriptSlice,
        state.document.clipStartSec,
        state.document.clipEndSec,
      ),
    },
    sourceOf(state),
  );
}

function hasCaptionEmojis(document: EditorDocument): boolean {
  return Object.keys(document.studioEdits.captionEmojis ?? {}).length > 0;
}

function planProjectSelectionDocument(
  state: ClipEditorDocumentStoredState,
  intent: ClipEditorProjectSelectionIntent,
): { document: EditorDocument; title: TitlePatchOutcome | "unchanged" | null } {
  if (intent.kind === "set_caption_preset") {
    const suggested = intent.captionEmojis?.get(state.clipId);
    const studioEdits = suggested && suggested.revision === state.revision && !hasCaptionEmojis(state.document)
      ? replaceCaptionEmojis(state.document.studioEdits, suggested.emojis) ?? state.document.studioEdits
      : state.document.studioEdits;
    return {
      document: canonicalizeDocument(
        { ...state.document, captionPreset: intent.captionPreset, studioEdits },
        sourceOf(state),
      ),
      title: null,
    };
  }
  let studioEdits = state.document.studioEdits;
  let title: TitlePatchOutcome | null = null;
  for (const patch of intent.patches) {
    const parsed = applyStudioEditsPatchSchema.safeParse(patch);
    if (!parsed.success || !parsed.data.title) {
      persistenceError("editor_document_invalid", "Studio edit patch is malformed");
    }
    // Not a `studioEdits` key, so it has its own merge (the generic one would drop it).
    const merged = applyTitlePatch(studioEdits, parsed.data.title, {
      words: clipTitleWords(state.title, state.hookText),
      editedDurationSec: clipEditedDurationSec(
        { startSec: state.document.clipStartSec, endSec: state.document.clipEndSec },
        state.document.deletedRanges,
      ),
    });
    studioEdits = merged.studioEdits;
    title = merged.outcome;
  }
  if (title === null) persistenceError("editor_document_invalid", "Studio edit patches cannot be empty");
  const next = { ...state.document, studioEdits };
  // A title that does not canonicalize on this clip skips the clip; it never fails the others.
  let document: EditorDocument;
  try {
    document = canonicalizeDocument(next, sourceOf(state));
  } catch (error) {
    if (!(error instanceof ClipEditorDocumentPersistenceError)) throw error;
    return { document: state.document, title: "skipped" };
  }
  // Restyled only when the title layer itself changed, whatever other patches in the group did.
  // Both documents are canonical, so their layers serialize in schema order.
  const titleOf = (value: EditorDocument) => JSON.stringify(value.studioEdits.textLayers.find((layer) => layer.role === "title") ?? null);
  return { document, title: title === "restyled" && titleOf(document) === titleOf(state.document) ? "unchanged" : title };
}

function canonicalizeStoredState(
  state: ClipEditorDocumentStoredState,
): ClipEditorDocumentStoredState {
  try {
    return {
      ...state,
      document: canonicalizeDocument(state.document, sourceOf(state)),
      original:
        state.original !== null
          ? canonicalizeDocument(state.original, sourceOf(state))
          : null,
    };
  } catch (error) {
    if (
      error instanceof ClipEditorDocumentPersistenceError ||
      error instanceof UnsafeUrlError
    ) {
      throw error;
    }
    throw new ClipEditorDocumentPersistenceError(
      "corrupt_stored_document",
      "Clip Editor Document is malformed",
    );
  }
}

function isUnreadableClipError(error: unknown): boolean {
  return error instanceof ClipEditorDocumentPersistenceError || error instanceof UnsafeUrlError;
}

/** The selection's readable clips, canonical, and the ones that are not: one unreadable clip
 *  never stops a project-wide change to the others. */
function readableSelection(entries: ReadonlyArray<ClipEditorDocumentStoredState | ClipEditorDocumentUnreadableClip>) {
  const states: ClipEditorDocumentStoredState[] = [];
  const unreadable: ClipEditorDocumentUnreadableClip[] = [];
  for (const entry of entries) {
    if ("unreadable" in entry) {
      unreadable.push(entry);
      continue;
    }
    try {
      states.push(canonicalizeStoredState(entry));
    } catch (error) {
      if (!isUnreadableClipError(error)) throw error;
      unreadable.push({ unreadable: true, clipId: entry.clipId, revision: entry.revision });
    }
  }
  return { states, unreadable };
}

function safeRecord(
  diagnostics: ClipEditorDocumentDiagnostics | undefined,
  event: Parameters<ClipEditorDocumentDiagnostics["record"]>[0],
): void {
  try {
    diagnostics?.record(event);
  } catch {
    // Diagnostics cannot change mutation settlement.
  }
}

export function createClipEditorDocumentPersistence(input: {
  /** Admits the actor and returns the Workspace's plan, which bounds the
   * paid content a mutation may add (`assertEditorDocumentFeatureDelta`). */
  authorize(
    scope: ActorScope,
    capability: "content.view" | "content.edit",
  ): Promise<{ pricingTier: string; /** Whose library a document's files must come from. */ libraryOwner?: BrandOwner }>;
  store: ClipEditorDocumentStore;
  /**
   * Vouches for the asset references a change introduces (Motion Graphic image uploads must be live
   * images of the brand with the stored fingerprint). Every document write passes through here, so a
   * whole-document replacement and a `set_studio_edits` patch are held to the same rule. `intentKind`
   * lets a reset, which only restores what the document had, skip the upload entitlement.
   */
  assertIntroducedReferences?(scope: ActorScope, current: EditorDocument, next: EditorDocument, intentKind?: string): Promise<void>;
  diagnostics?: ClipEditorDocumentDiagnostics;
  now?: () => Date;
  fieldRetryLimit?: number;
}) {
  const now = input.now ?? (() => new Date());
  const fieldRetryLimit = input.fieldRetryLimit ?? 3;
  if (!Number.isSafeInteger(fieldRetryLimit) || fieldRetryLimit < 1 || fieldRetryLimit > 10) {
    throw new RangeError("fieldRetryLimit must be an integer between 1 and 10");
  }

  async function readState(scope: ClipEditorDocumentScope) {
    const state = await input.store.read(scope);
    if (!state) persistenceError("clip_not_found", "clip not found");
    return canonicalizeStoredState(state);
  }

  async function mutateDocument(
    request: ClipEditorDocumentScope & { intent: ClipEditorDocumentMutationIntent },
  ): Promise<ClipEditorDocumentMutationResult> {
    const { pricingTier, libraryOwner } = await input.authorize(request, "content.edit");
    const startedAt = now().getTime();
    const isReset = request.intent.kind === "reset";
    let removedMissingMedia = 0;
    const resetReport = () => (isReset ? { removedMissingMedia } : {});
    const baseRevision =
      request.intent.kind === "replace" || request.intent.kind === "reset"
        ? request.intent.baseRevision
        : null;
    // Every intent retries: a commit that only lost its proxy guard to a publication re-reads and re-plans, and an explicit
    // base revision is still checked on every iteration, so a real revision change conflicts as before.
    const attempts = fieldRetryLimit;
    let lastRevision = -1;
    const record = (
      event: Omit<
        Parameters<ClipEditorDocumentDiagnostics["record"]>[0],
        | "actorUserId"
        | "projectId"
        | "clipId"
        | "mutationKind"
        | "baseRevision"
        | "elapsedMs"
      >,
    ) =>
      safeRecord(input.diagnostics, {
        actorUserId: request.actorUserId,
        projectId: request.projectId,
        clipId: request.clipId,
        mutationKind: request.intent.kind,
        baseRevision,
        elapsedMs: now().getTime() - startedAt,
        ...event,
      });
    const acceptNoopIfCurrent = async (
      state: ClipEditorDocumentStoredState,
      attempt: number,
    ): Promise<ClipEditorDocumentMutationResult | null> => {
      let confirmed: boolean;
      try {
        confirmed = await input.store.confirmRevision(request, state.revision);
      } catch (error) {
        record({
          attempt,
          resultingRevision: state.revision,
          noop: false,
          invalidationClasses: [],
          cleanupCount: 0,
          outcome: "rejected",
        });
        throw error;
      }
      if (!confirmed) {
        if (baseRevision !== null) {
          const latest = await readState(request);
          record({
            attempt,
            resultingRevision: latest.revision,
            noop: false,
            invalidationClasses: [],
            cleanupCount: 0,
            outcome: "conflict",
          });
          throw new ClipEditorRevisionConflictError(latest.revision);
        }
        return null;
      }
      record({
        attempt,
        resultingRevision: state.revision,
        noop: true,
        invalidationClasses: [],
        cleanupCount: 0,
        outcome: "accepted",
      });
      return { revision: state.revision, document: state.document, noop: true, ...resetReport() };
    };

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const state = await readState(request);
      lastRevision = state.revision;
      removedMissingMedia = 0;
      let next: EditorDocument | null;
      try {
        next = request.intent.kind === "set_boundaries"
          ? planBoundaries(state, request.intent, await input.store.readSourceTranscript(request))
          : planNextDocument(state, request.intent);
        if (next !== null) assertEditorDocumentFeatureDelta(pricingTier, state.document, next);
        if (next !== null && input.assertIntroducedReferences) await input.assertIntroducedReferences(request, state.document, next, request.intent.kind);
      } catch (error) {
        record({
          attempt: attempt + 1,
          resultingRevision: state.revision,
          noop: false,
          invalidationClasses: [],
          cleanupCount: 0,
          outcome: "rejected",
        });
        throw error;
      }
      // A reset whose document names library files cannot be called a no-op before the commit: a file deleted since
      // the original was restored makes the settled document differ. With no stored original the document itself is
      // the original. Such a reset reaches the guarded transaction, which decides under the revision fence.
      const guardedReset =
        isReset && libraryDocumentCheck(state.document, next ?? state.document, "reset") !== null &&
        (next === null || editorDocumentsEqual(state.document, next));
      if (guardedReset) next = state.document;
      if (next === null) {
        if (
          request.intent.kind === "reset" &&
          state.revision !== request.intent.baseRevision
        ) {
          record({
            attempt: attempt + 1,
            resultingRevision: state.revision,
            noop: false,
            invalidationClasses: [],
            cleanupCount: 0,
            outcome: "conflict",
          });
          throw new ClipEditorRevisionConflictError(state.revision);
        }
        const accepted = await acceptNoopIfCurrent(state, attempt + 1);
        if (accepted) return accepted;
        continue;
      }

      if (!guardedReset && editorDocumentsEqual(state.document, next)) {
        const accepted = await acceptNoopIfCurrent(state, attempt + 1);
        if (accepted) return accepted;
        continue;
      }

      if (
        (request.intent.kind === "replace" || request.intent.kind === "reset") &&
        state.revision !== request.intent.baseRevision
      ) {
        record({
          attempt: attempt + 1,
          resultingRevision: state.revision,
          noop: false,
          invalidationClasses: [],
          cleanupCount: 0,
          outcome: "conflict",
        });
        throw new ClipEditorRevisionConflictError(state.revision);
      }

      const windowChanged =
        state.document.clipStartSec !== next.clipStartSec ||
        state.document.clipEndSec !== next.clipEndSec;
      if (windowChanged && !state.sourceStorageKey) {
        persistenceError(
          "editor_boundaries_invalid",
          "clip boundaries cannot change after source media removal",
        );
      }
      const effect = previewEffect(state, next);
      const cleanup = cleanupIntents(state, effect.retire);
      let committed: ClipEditorDocumentStoredState | null;
      try {
        committed = await input.store.commit({
          scope: request,
          expectedRevision: state.revision,
          nextDocument: next,
          captureOriginal: state.original ? null : state.document,
          retirePreview: effect.retire,
          expectedPreview: effect.expectedPreview,
          scores: windowChanged ? durationScores(state, next) : state.scores,
          cleanupIntents: cleanup,
          library: libraryGuardFor(state.document, next, request.intent.kind, libraryOwner ?? null, (removed) => { removedMissingMedia = removed; }),
        });
      } catch (error) {
        record({
          attempt: attempt + 1,
          resultingRevision: state.revision,
          noop: false,
          invalidationClasses: [],
          cleanupCount: 0,
          outcome: "rejected",
        });
        throw error;
      }
      // A miss is a lost revision or a moved preview tuple. The next iteration re-reads and tells them apart: a landed
      // document is acknowledged, a changed revision under an explicit base conflicts, anything else re-plans.
      if (!committed) continue;
      if (commitWroteNothing(committed, state.revision)) {
        record({
          attempt: attempt + 1,
          resultingRevision: committed.revision,
          noop: true,
          invalidationClasses: [],
          cleanupCount: 0,
          outcome: "accepted",
        });
        return { revision: committed.revision, document: committed.document, noop: true, ...resetReport() };
      }

      const invalidationClasses = ["mutable_renders"];
      if (windowChanged) invalidationClasses.push("duration_scores");
      if (effect.retire) invalidationClasses.push("preview");
      record({
        attempt: attempt + 1,
        resultingRevision: committed.revision,
        noop: false,
        invalidationClasses,
        cleanupCount: cleanup.length,
        outcome: "accepted",
      });
      return {
        revision: committed.revision,
        document: committed.document,
        noop: false,
        ...resetReport(),
      };
    }
    record({
      attempt: attempts,
      resultingRevision: lastRevision,
      noop: false,
      invalidationClasses: [],
      cleanupCount: 0,
      outcome: "conflict",
    });
    persistenceError(
      "retryable_contention",
      "Clip Editor Document changed repeatedly; retry the mutation",
    );
  }

  return {
    async readDocument(scope: ClipEditorDocumentScope) {
      await input.authorize(scope, "content.view");
      const state = await readState(scope);
      return {
        revision: state.revision,
        document: state.document,
        original: state.original ?? state.document,
        evidence: state.evidence,
      };
    },
    mutateDocument,
    /** The project's clips (minus `excludeClipId`) as a mutation would read
     * them, for work that must happen before `mutateProjectSelection` and
     * outside its transaction. */
    async readProjectSelection(request: {
      actorUserId: string;
      workspaceId: string;
      projectId: string;
      excludeClipId?: string;
    }): Promise<Array<{ clipId: string; revision: number; document: EditorDocument }>> {
      await input.authorize(request, "content.edit");
      const storedStates = await input.store.readProjectSelection(request);
      if (!storedStates) persistenceError("project_not_found", "project not found");
      return readableSelection(storedStates).states
        .map((state) => ({ clipId: state.clipId, revision: state.revision, document: state.document }));
    },
    async mutateProjectSelection(request: {
      actorUserId: string;
      workspaceId: string;
      projectId: string;
      excludeClipId?: string;
      intent: ClipEditorProjectSelectionIntent;
    }): Promise<ClipEditorProjectSelectionResult> {
      const { pricingTier, libraryOwner } = await input.authorize(request, "content.edit");
      const startedAt = now().getTime();
      const mutationKind =
        request.intent.kind === "set_caption_preset"
          ? "project_set_caption_preset" as const
          : "project_patch_studio_edits" as const;
      let lastStates: ClipEditorDocumentStoredState[] = [];
      for (let attempt = 0; attempt < fieldRetryLimit; attempt += 1) {
        const storedStates = await input.store.readProjectSelection(request);
        if (!storedStates) persistenceError("project_not_found", "project not found");
        const { states, unreadable } = readableSelection(storedStates);
        lastStates = states;
        const titleCounts = { restyled: 0, created: 0, skipped: 0 };
        // A title request always answers with counts, zeros included.
        const titlePatched = request.intent.kind === "patch_studio_edits";
        const documents: ClipEditorProjectSelectionCommit["documents"] = [];
        for (const state of states) {
          const planned = planProjectSelectionDocument(state, request.intent);
          const nextDocument = planned.document;
          const changed = !editorDocumentsEqual(state.document, nextDocument);
          // A title that already matches is neither restyled nor created.
          if (planned.title !== null && planned.title !== "unchanged") titleCounts[planned.title] += 1;
          if (!changed) continue;
          assertEditorDocumentFeatureDelta(pricingTier, state.document, nextDocument);
          // A custom font or upload the change newly selects needs the upload entitlement, clip by clip, as a single edit does.
          if (input.assertIntroducedReferences) {
            await input.assertIntroducedReferences(request, state.document, nextDocument, request.intent.kind);
          }
          // A project-wide caption colour retires an audio-only clip's proxy, which bakes it in, under the same guard.
          const effect = previewEffect(state, nextDocument);
          documents.push({
            scope: {
              actorUserId: request.actorUserId,
              workspaceId: request.workspaceId,
              projectId: request.projectId,
              clipId: state.clipId,
            },
            expectedRevision: state.revision,
            nextDocument,
            captureOriginal: state.original ? null : state.document,
            retirePreview: effect.retire,
            expectedPreview: effect.expectedPreview,
            scores: state.scores,
            cleanupIntents: cleanupIntents(state, effect.retire),
            library: libraryGuardFor(state.document, nextDocument, request.intent.kind, libraryOwner ?? null),
          });
        }
        const committed = await input.store.commitProjectSelection({
          scope: request,
          expectedRevisions: [...states, ...unreadable].map((entry) => ({
            clipId: entry.clipId,
            revision: entry.revision,
          })),
          documents,
        });
        if (committed) {
          const commitsByClipId = new Map(
            documents.map((document) => [document.scope.clipId, document]),
          );
          let captionEmojisAdded = 0;
          let captionEmojisStale = 0;
          for (const state of states) {
            const document = commitsByClipId.get(state.clipId);
            if (document && hasCaptionEmojis(document.nextDocument) && !hasCaptionEmojis(state.document)) {
              captionEmojisAdded += 1;
            } else if (request.intent.kind === "set_caption_preset" && !hasCaptionEmojis(state.document) &&
              (request.intent.captionEmojis?.get(state.clipId)?.revision ?? state.revision) !== state.revision) {
              captionEmojisStale += 1;
            }
            safeRecord(input.diagnostics, {
              actorUserId: request.actorUserId,
              projectId: request.projectId,
              clipId: state.clipId,
              mutationKind,
              attempt: attempt + 1,
              baseRevision: null,
              resultingRevision: state.revision + (document ? 1 : 0),
              noop: !document,
              invalidationClasses: document ? ["mutable_renders"] : [],
              cleanupCount: document?.cleanupIntents.length ?? 0,
              outcome: "accepted",
              elapsedMs: now().getTime() - startedAt,
            });
          }
          for (const clip of unreadable) {
            safeRecord(input.diagnostics, {
              actorUserId: request.actorUserId,
              projectId: request.projectId,
              clipId: clip.clipId,
              mutationKind,
              attempt: attempt + 1,
              baseRevision: null,
              resultingRevision: clip.revision,
              noop: true,
              invalidationClasses: [],
              cleanupCount: 0,
              outcome: "rejected",
              elapsedMs: now().getTime() - startedAt,
            });
          }
          if (titlePatched) titleCounts.skipped += unreadable.length;
          return {
            updated: documents.length,
            captionEmojisAdded,
            captionEmojisStale,
            ...(unreadable.length > 0 ? { unreadable: unreadable.length } : {}),
            ...(titlePatched ? { title: titleCounts } : {}),
          };
        }
      }
      for (const state of lastStates) {
        safeRecord(input.diagnostics, {
          actorUserId: request.actorUserId,
          projectId: request.projectId,
          clipId: state.clipId,
          mutationKind,
          attempt: fieldRetryLimit,
          baseRevision: null,
          resultingRevision: state.revision,
          noop: false,
          invalidationClasses: [],
          cleanupCount: 0,
          outcome: "conflict",
          elapsedMs: now().getTime() - startedAt,
        });
      }
      persistenceError(
        "retryable_contention",
        "Clip Editor Documents changed repeatedly; retry the project mutation",
      );
    },
  };
}

/** An in-memory clip, with its Project's source transcript when the test needs one. */
export type ClipEditorDocumentSeed = ClipEditorDocumentStoredState & { sourceTranscript?: TranscriptUtterance[] };

export function createInMemoryClipEditorDocumentStore(
  seeds: ClipEditorDocumentSeed[],
): ClipEditorDocumentStore & {
  inspect(clipId: string): {
    state: ClipEditorDocumentStoredState;
    cleanupObligations: Array<MediaCleanupObligationInput & { id: string }>;
    writeCount: number;
  } | null;
  forceContention(count: number): void;
  /** Runs once, inside the next commit, before its guard is evaluated: a writer that lands between the planner's read and its commit. */
  interleaveBeforeNextCommit(effect: () => void): void;
  /** A writer that is not the planner: a preparation publishing a proxy (no revision change), or another editor's save. */
  mutateStored(clipId: string, mutate: (state: ClipEditorDocumentStoredState) => void): void;
  /**
   * The library files and brand fonts that are live (lower-case ids; a font is live with its exact fingerprint, and
   * none is when `fonts` is left out). Null, the default, makes every named file and font live.
   */
  setLiveLibraryFiles(live: { visualIds: Iterable<string>; audioIds: Iterable<string>; fonts?: Iterable<{ id: string; fingerprint: string }> } | null): void;
  /** What each commit's library guard was asked about, in order: one entry per guarded transaction (`fontKeys` only when asked). */
  libraryGuardCalls(): Array<{ visualIds: string[]; audioIds: string[]; fontKeys?: string[] }>;
} {
  const sourceTranscripts = new Map<string, TranscriptUtterance[]>();
  for (const { projectId, sourceTranscript } of seeds) {
    if (sourceTranscript) sourceTranscripts.set(projectId, clone(sourceTranscript));
  }
  const records = new Map(
    seeds.map(({ sourceTranscript: _transcript, ...seed }) => [
      seed.clipId,
      {
        state: clone(seed),
        cleanupObligations: [] as Array<MediaCleanupObligationInput & { id: string }>,
        writeCount: 0,
      },
    ]),
  );
  const projectScopes = new Map(
    seeds.map((seed) => [
      seed.projectId,
      {
        workspaceId: seed.workspaceId,
      },
    ]),
  );
  let forcedContention = 0;
  let liveLibrary: LiveLibraryReferences | null = null;
  const libraryGuards: Array<{ visualIds: string[]; audioIds: string[]; fontKeys?: string[] }> = [];
  /** The guard's answer: the configured live set, or every named file and font when none is configured. */
  const guardLibrary = (ids: LibraryDocumentCheck["ids"]): LiveLibraryReferences => {
    libraryGuards.push({ visualIds: [...ids.visualIds], audioIds: [...ids.audioIds], ...(ids.fontKeys.length > 0 ? { fontKeys: [...ids.fontKeys] } : {}) });
    return liveLibrary ?? { liveVisualIds: new Set(ids.visualIds), liveAudioIds: new Set(ids.audioIds), liveFontKeys: new Set(ids.fontKeys) };
  };
  let interleaved: (() => void) | null = null;
  const runInterleaved = () => { const effect = interleaved; interleaved = null; effect?.(); };
  const previewHolds = (clipId: string, expected: ClipEditorDocumentStoredState["preview"] | null) => {
    const current = records.get(clipId)?.state.preview;
    return !expected || (current?.storageKey === expected.storageKey && current.startSec === expected.startSec && current.durationSec === expected.durationSec);
  };

  const projectMatchesScope = (scope: ClipEditorProjectSelectionScope) => {
    const projectScope = projectScopes.get(scope.projectId);
    return Boolean(
      projectScope &&
        projectScope.workspaceId === scope.workspaceId,
    );
  };

  const selectedRecords = (scope: ClipEditorProjectSelectionScope) =>
    [...records.values()]
      .filter(
        (record) =>
          record.state.projectId === scope.projectId &&
          record.state.workspaceId === scope.workspaceId &&
          record.state.clipId !== scope.excludeClipId,
      )
      .sort((left, right) => left.state.clipId.localeCompare(right.state.clipId));

  const applyCommit = (input: ClipEditorDocumentCommit) => {
    const record = records.get(input.scope.clipId)!;
    record.state.document = clone(input.nextDocument);
    record.state.revision += 1;
    record.state.status = "edited";
    if (!record.state.original && input.captureOriginal) {
      record.state.original = clone(input.captureOriginal);
    }
    record.state.mutableRenders = [];
    record.state.scores = clone(input.scores);
    if (input.retirePreview) {
      record.state.preview = { storageKey: null, startSec: null, durationSec: null };
    }
    for (const intent of input.cleanupIntents) {
      if (
        !record.cleanupObligations.some(
          (existing) => existing.objectKey === intent.objectKey,
        )
      ) {
        record.cleanupObligations.push({ id: randomUUID(), ...clone(intent) });
      }
    }
    record.writeCount += 1;
  };

  return {
    async read(scope) {
      const record = records.get(scope.clipId);
      if (
        !record ||
        record.state.projectId !== scope.projectId ||
        record.state.workspaceId !== scope.workspaceId
      ) {
        return null;
      }
      return clone(record.state);
    },
    async readSourceTranscript(scope) {
      return clone(sourceTranscripts.get(scope.projectId) ?? []);
    },
    async confirmRevision(scope, expectedRevision) {
      const record = records.get(scope.clipId);
      return Boolean(
        record &&
          record.state.projectId === scope.projectId &&
          record.state.workspaceId === scope.workspaceId &&
          record.state.revision === expectedRevision,
      );
    },
    async commit(input) {
      runInterleaved();
      const record = records.get(input.scope.clipId);
      if (!record || record.state.projectId !== input.scope.projectId ||
        record.state.workspaceId !== input.scope.workspaceId ||
        record.state.revision !== input.expectedRevision || !previewHolds(input.scope.clipId, input.expectedPreview)) return null;
      if (forcedContention > 0) {
        forcedContention -= 1;
        return null;
      }
      let write = input;
      if (input.library) {
        const live = guardLibrary(input.library.check.ids);
        const { documents, refusal } = settleLibraryChecks([{ clipId: input.scope.clipId, check: input.library.check }], live, { clipIds: false });
        if (refusal) throw refusal;
        write = { ...input, nextDocument: documents.get(input.scope.clipId)?.document ?? input.nextDocument };
        if (input.library.unchangedFrom && editorDocumentsEqual(input.library.unchangedFrom, write.nextDocument)) return clone(record.state);
      }
      applyCommit(write);
      return clone(record.state);
    },
    async readProjectSelection(scope) {
      if (!projectMatchesScope(scope)) return null;
      return selectedRecords(scope).map((record) => clone(record.state));
    },
    async commitProjectSelection(input) {
      runInterleaved();
      if (!projectMatchesScope(input.scope)) return false;
      const selected = selectedRecords(input.scope);
      const expected = [...input.expectedRevisions].sort((left, right) =>
        left.clipId.localeCompare(right.clipId),
      );
      if (
        selected.length !== expected.length ||
        selected.some(
          (record, index) =>
            record.state.clipId !== expected[index]?.clipId ||
            record.state.revision !== expected[index]?.revision,
        ) ||
        input.documents.some(
          (documentCommit) =>
            records.get(documentCommit.scope.clipId)?.state.revision !==
            documentCommit.expectedRevision || !previewHolds(documentCommit.scope.clipId, documentCommit.expectedPreview),
        )
      ) {
        return false;
      }
      if (forcedContention > 0) {
        forcedContention -= 1;
        return false;
      }
      const checks = input.documents.map((documentCommit) => ({ clipId: documentCommit.scope.clipId, check: documentCommit.library?.check ?? null }));
      const ids = unionLibraryIds(checks);
      const settled = namesLibraryReferences(ids)
        ? settleLibraryChecks(checks, guardLibrary(ids), { clipIds: true })
        : null;
      if (settled?.refusal) throw settled.refusal;
      for (const documentCommit of input.documents) {
        const document = settled?.documents.get(documentCommit.scope.clipId)?.document;
        applyCommit(document ? { ...documentCommit, nextDocument: document } : documentCommit);
      }
      return true;
    },
    inspect(clipId) {
      const record = records.get(clipId);
      return record ? clone(record) : null;
    },
    forceContention(count) {
      forcedContention = count;
    },
    interleaveBeforeNextCommit(effect) {
      interleaved = effect;
    },
    mutateStored(clipId, mutate) {
      mutate(records.get(clipId)!.state);
    },
    setLiveLibraryFiles(live) {
      liveLibrary = live
        ? {
            liveVisualIds: new Set([...live.visualIds].map((id) => id.toLowerCase())),
            liveAudioIds: new Set([...live.audioIds].map((id) => id.toLowerCase())),
            liveFontKeys: new Set([...(live.fonts ?? [])].map(libraryFontKey)),
          }
        : null;
    },
    libraryGuardCalls() {
      return libraryGuards.map((call) => ({ ...call, visualIds: [...call.visualIds], audioIds: [...call.audioIds] }));
    },
  };
}

function requirePrisma() {
  const prisma = getPrismaClient();
  if (!prisma) {
    persistenceError("persistence_unavailable", "Database client unavailable");
  }
  return prisma;
}

type PrismaNestedJsonValue = Prisma.InputJsonValue | null;

function toPrismaNestedJson(value: unknown): PrismaNestedJsonValue {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("JSON numbers must be finite");
    return value;
  }
  if (Array.isArray(value)) return value.map(toPrismaNestedJson);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, toPrismaNestedJson(entry)]),
    );
  }
  throw new TypeError("Clip Editor Document JSON cannot contain undefined");
}

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
  const encoded = toPrismaNestedJson(value);
  if (encoded === null) {
    throw new TypeError("Clip Editor Document JSON cannot be top-level null");
  }
  return encoded;
}

export function encodeClipEditorDocumentForStorage(
	/** Parsed through the document schema, so a caller may omit fields it defaults. */
	value: unknown,
	source: ClipSourceWindow,
): {
  startSec: number;
  endSec: number;
  wholeSource: boolean;
  captionPreset: Prisma.InputJsonValue;
  transcriptSlice: Prisma.InputJsonValue;
  studioEdits: Prisma.InputJsonValue;
  brollUrl: string | null;
  deletedRanges: Prisma.InputJsonValue;
  editorDocumentVersion: number;
  sceneBlocks: Prisma.InputJsonValue;
  censorSegments: Prisma.InputJsonValue;
  /** Absent when the clip has none, so its column stays NULL. */
  emphasisWords?: Prisma.InputJsonValue;
} {
  const document = canonicalizeDocument(value, source);
  return {
    wholeSource: source.wholeSource,
    startSec: document.clipStartSec,
    endSec: document.clipEndSec,
    captionPreset: toPrismaJson(document.captionPreset),
    transcriptSlice: toPrismaJson(document.transcriptSlice),
    studioEdits: toPrismaJson(document.studioEdits),
    brollUrl: document.brollUrl,
    deletedRanges: toPrismaJson(document.deletedRanges),
    editorDocumentVersion: document.version,
    sceneBlocks: toPrismaJson(document.sceneBlocks),
    censorSegments: toPrismaJson(document.censorSegments),
    ...(document.emphasisWords ? { emphasisWords: toPrismaJson(document.emphasisWords) } : {}),
  };
}

type PrismaStoredClip = Awaited<
  ReturnType<ReturnType<typeof requirePrisma>["clip"]["findFirst"]>
>;

function decodePrismaState(
  row: NonNullable<PrismaStoredClip> & {
    project: {
      workspaceId: string;
      sourceDurationSeconds: number | null;
      sourceProbe: Prisma.JsonValue | null;
      sourceStorageKey: string | null;
    };
    renders: Array<{ id: string; storageKey: string | null }>;
  },
): ClipEditorDocumentStoredState {
  const sourceDurationSec = clipSourceEdgeSec(row.project);
  const document = decodeClipEditorDocumentFromStorage(row, {
    durationSec: sourceDurationSec,
    wholeSource: row.wholeSource,
  });
  const original =
    row.editorOriginal === null
      ? null
      : editorDocumentSchema.safeParse(row.editorOriginal);
  if (original && !original.success) {
    persistenceError("corrupt_stored_document", "Stored original Clip Editor Document is malformed");
  }
  return {
    workspaceId: row.project.workspaceId,
    projectId: row.projectId,
    clipId: row.id,
    revision: row.editorRevision,
    document,
    original: original?.data ?? null,
    title: row.title,
    hookText: row.hookText,
    sourceDurationSec,
    wholeSource: row.wholeSource,
    llmModel: row.llmModel,
    sourceAudioOnly: sourceProbeSchema.safeParse(row.project.sourceProbe).data?.video === null,
    sourceStorageKey: row.project.sourceStorageKey,
    viralityScore: row.viralityScore,
    status: row.status,
    preview: {
      storageKey: row.previewStorageKey,
      startSec: row.previewStartSec,
      durationSec: row.previewDurationSec,
    },
    evidence: {
      layout: row.layoutEvidence,
    },
    scores: {
      durationOptimality: row.durationOptimalityScore,
      tiktok: row.tiktokScore,
      youtube: row.youtubeScore,
      instagram: row.instagramScore,
    },
    mutableRenders: row.renders,
  };
}

const prismaClipInclude = {
  project: {
    select: {
      workspaceId: true,
      sourceDurationSeconds: true,
      sourceProbe: true,
      sourceStorageKey: true,
    },
  },
  renders: {
    where: { exportVariantId: null },
    select: { id: true, storageKey: true },
  },
} as const;

function prismaDocumentUpdateData(
  input: ClipEditorDocumentCommit,
): Prisma.ClipUpdateManyMutationInput {
  return {
    startSec: input.nextDocument.clipStartSec,
    endSec: input.nextDocument.clipEndSec,
    captionPreset: toPrismaJson(input.nextDocument.captionPreset),
    transcriptSlice: toPrismaJson(input.nextDocument.transcriptSlice),
    studioEdits: toPrismaJson(input.nextDocument.studioEdits),
    brollUrl: input.nextDocument.brollUrl,
    deletedRanges: toPrismaJson(input.nextDocument.deletedRanges),
    editorDocumentVersion: input.nextDocument.version,
    sceneBlocks: toPrismaJson(input.nextDocument.sceneBlocks),
    censorSegments: toPrismaJson(input.nextDocument.censorSegments),
    editorRevision: { increment: 1 },
    status: "edited",
    durationOptimalityScore: input.scores.durationOptimality,
    tiktokScore: input.scores.tiktok,
    youtubeScore: input.scores.youtube,
    instagramScore: input.scores.instagram,
    ...(input.captureOriginal
      ? { editorOriginal: toPrismaJson(input.captureOriginal) }
      : {}),
    ...(input.retirePreview
      ? {
          previewStorageKey: null,
          previewStartSec: null,
          previewDurationSec: null,
        }
      : {}),
  };
}

class ProjectSelectionRevisionChanged extends Error {}

/** The guard's scope. A commit that names library files and was given no owner is a wiring bug, never a skipped guard. */
function libraryScope(workspaceId: string, guard: ClipEditorDocumentLibraryGuard) {
  if (!guard.owner) persistenceError("persistence_unavailable", "Library owner unavailable");
  return { workspaceId, owner: guard.owner };
}

function prismaProjectAccessWhere(scope: ClipEditorDocumentActorScope) {
  return {
    workspaceId: scope.workspaceId,
    ...accessibleProjectWhere(),
  } satisfies Prisma.ProjectWhereInput;
}

export const prismaClipEditorDocumentStore: ClipEditorDocumentStore = {
  async read(scope) {
    const row = await requirePrisma().clip.findFirst({
      where: {
        id: scope.clipId,
        projectId: scope.projectId,
        project: prismaProjectAccessWhere(scope),
      },
      include: prismaClipInclude,
    });
    return row ? decodePrismaState(row) : null;
  },

  async readSourceTranscript(scope) {
    const row = await requirePrisma().transcript.findFirst({
      where: { projectId: scope.projectId, project: prismaProjectAccessWhere(scope) },
      select: { utterancesJson: true },
    });
    if (!row) return [];
    const parsed = updateClipTranscriptSliceSchema.safeParse({ transcriptSlice: row.utterancesJson });
    if (!parsed.success) {
      persistenceError("corrupt_stored_document", "Stored source transcript is malformed");
    }
    return parsed.data.transcriptSlice;
  },

  async confirmRevision(scope, expectedRevision) {
    const count = await requirePrisma().clip.count({
      where: {
        id: scope.clipId,
        projectId: scope.projectId,
        editorRevision: expectedRevision,
        project: prismaProjectAccessWhere(scope),
      },
    });
    return count === 1;
  },

  async commit(input) {
    const prisma = requirePrisma();
    return prisma.$transaction(async (tx) => {
      // Plan D7: when the document names library files, the first statements of the transaction take the Workspace
      // library lock shared and lock the live files, before the guarded `updateMany`. No guard when it names none.
      let write = input;
      let refusal: Error | null = null;
      if (input.library) {
        const live = await guardLibraryReferences(tx, libraryScope(input.scope.workspaceId, input.library), input.library.check.ids);
        const settled = settleLibraryChecks([{ clipId: input.scope.clipId, check: input.library.check }], live, { clipIds: false });
        write = { ...input, nextDocument: settled.documents.get(input.scope.clipId)?.document ?? input.nextDocument };
        refusal = settled.refusal;
        if (input.library.unchangedFrom && editorDocumentsEqual(input.library.unchangedFrom, write.nextDocument)) {
          // Nothing to write: confirm the revision still holds and hand back the stored state.
          const row = await tx.clip.findFirst({
            where: {
              id: input.scope.clipId,
              projectId: input.scope.projectId,
              editorRevision: input.expectedRevision,
              project: prismaProjectAccessWhere(input.scope),
            },
            include: prismaClipInclude,
          });
          return row ? decodePrismaState(row) : null;
        }
      }
      const guarded = await tx.clip.updateMany({
        where: {
          id: input.scope.clipId,
          projectId: input.scope.projectId,
          editorRevision: input.expectedRevision,
          // Prisma `null` is `IS NULL`. One statement, so the guard is atomic with the row lock a publication also takes.
          ...(input.expectedPreview ? {
            previewStorageKey: input.expectedPreview.storageKey,
            previewStartSec: input.expectedPreview.startSec,
            previewDurationSec: input.expectedPreview.durationSec,
          } : {}),
          project: prismaProjectAccessWhere(input.scope),
        },
        data: prismaDocumentUpdateData(write),
      });
      if (guarded.count !== 1) return null;
      // A lost revision is a retry, not a refusal: only a save that still owns the revision is refused. The throw rolls the update back.
      if (refusal) throw refusal;

      await tx.clipRender.deleteMany({
        where: { clipId: input.scope.clipId, exportVariantId: null },
      });
      if (input.cleanupIntents.length > 0) {
        await admitMediaCleanupObligations(
          tx,
          input.cleanupIntents,
        );
      }
      const row = await tx.clip.findUniqueOrThrow({
        where: { id: input.scope.clipId },
        include: prismaClipInclude,
      });
      return decodePrismaState(row);
    }, { isolationLevel: "ReadCommitted", timeout: 30_000, maxWait: 10_000 });
  },

  async readProjectSelection(scope) {
    const project = await requirePrisma().project.findFirst({
      where: { id: scope.projectId, ...prismaProjectAccessWhere(scope) },
      select: {
          workspaceId: true,
        sourceDurationSeconds: true,
        sourceProbe: true,
        sourceStorageKey: true,
        clips: {
          where: scope.excludeClipId ? { id: { not: scope.excludeClipId } } : {},
          orderBy: { id: "asc" },
          include: { renders: prismaClipInclude.renders },
        },
      },
    });
    if (!project) return null;
    return project.clips.map((row): ClipEditorDocumentStoredState | ClipEditorDocumentUnreadableClip => {
      try {
        return decodePrismaState({
          ...row,
          project: {
            workspaceId: project.workspaceId,
            sourceDurationSeconds: project.sourceDurationSeconds,
            sourceProbe: project.sourceProbe,
            sourceStorageKey: project.sourceStorageKey,
          },
        });
      } catch (error) {
        if (!isUnreadableClipError(error)) throw error;
        return { unreadable: true, clipId: row.id, revision: row.editorRevision };
      }
    });
  },

  async commitProjectSelection(input) {
    const prisma = requirePrisma();
    try {
      await prisma.$transaction(
        async (tx) => {
          // Plan D7: once, for every file any clip's new document names, before the Project is read and before any Clip row is locked.
          const checks = input.documents.map((document) => ({ clipId: document.scope.clipId, check: document.library?.check ?? null }));
          const libraryIds = unionLibraryIds(checks);
          const libraryGuard = input.documents.find((document) => document.library)?.library;
          let settled: ReturnType<typeof settleLibraryChecks> | null = null;
          if (libraryGuard && namesLibraryReferences(libraryIds)) {
            const live = await guardLibraryReferences(tx, libraryScope(input.scope.workspaceId, libraryGuard), libraryIds);
            settled = settleLibraryChecks(checks, live, { clipIds: true });
          }
          const projectCount = await tx.project.count({
            where: {
              id: input.scope.projectId,
              ...prismaProjectAccessWhere(input.scope),
            },
          });
          if (projectCount !== 1) throw new ProjectSelectionRevisionChanged();

          const excludeClause = input.scope.excludeClipId
            ? Prisma.sql`AND "id" <> ${input.scope.excludeClipId}::uuid`
            : Prisma.empty;
          const locked = await tx.$queryRaw<
            Array<{ id: string; editorRevision: number; previewStorageKey: string | null; previewStartSec: number | null; previewDurationSec: number | null }>
          >(Prisma.sql`
            SELECT "id", "editorRevision", "previewStorageKey", "previewStartSec", "previewDurationSec"
            FROM "Clip"
            WHERE "projectId" = ${input.scope.projectId}::uuid
            ${excludeClause}
            ORDER BY "id"
            FOR UPDATE
          `);
          const expected = [...input.expectedRevisions].sort((left, right) =>
            left.clipId.localeCompare(right.clipId),
          );
          if (
            locked.length !== expected.length ||
            locked.some(
              (row, index) =>
                row.id !== expected[index]?.clipId ||
                row.editorRevision !== expected[index]?.revision,
            )
          ) {
            throw new ProjectSelectionRevisionChanged();
          }

          // A stale plan is a retry (above); a plan that still owns every revision is refused as a whole, writing no clip.
          if (settled?.refusal) throw settled.refusal;
          const documents = [...input.documents].sort((left, right) =>
            left.scope.clipId.localeCompare(right.scope.clipId),
          ).map((document) => {
            const settledDocument = settled?.documents.get(document.scope.clipId)?.document;
            return settledDocument ? { ...document, nextDocument: settledDocument } : document;
          });
          // A proxy retained or retired on a tuple that has since moved retries the batch (its field retry loop re-plans).
          for (const document of documents) {
            const row = locked.find((candidate) => candidate.id === document.scope.clipId);
            const expected = document.expectedPreview;
            if (
              expected &&
              (row?.previewStorageKey !== expected.storageKey ||
                row.previewStartSec !== expected.startSec ||
                row.previewDurationSec !== expected.durationSec)
            ) {
              throw new ProjectSelectionRevisionChanged();
            }
          }
          if (documents.length === 0) return;
          const clipIds = documents.map((document) => document.scope.clipId);
          await tx.clipRender.deleteMany({
            where: { clipId: { in: clipIds }, exportVariantId: null },
          });
          for (const document of documents) {
            await tx.clip.update({
              where: { id: document.scope.clipId },
              data: prismaDocumentUpdateData(document),
            });
          }
          const cleanup = documents.flatMap((document) => document.cleanupIntents);
          if (cleanup.length > 0) {
            await admitMediaCleanupObligations(tx, cleanup);
          }
        },
        { isolationLevel: "Serializable", timeout: 30_000, maxWait: 10_000 },
      );
      return true;
    } catch (error) {
      // `transactionConflict` also recognises SQLSTATE 40001 raised on the raw `FOR SHARE` / `FOR UPDATE` statements;
      // the caller's field retry loop re-reads and re-plans, so it is the retry wrapper this Serializable transaction needs.
      if (error instanceof ProjectSelectionRevisionChanged || transactionConflict(error)) {
        return false;
      }
      throw error;
    }
  },
};

const structuredDiagnostics: ClipEditorDocumentDiagnostics = {
  record(event) {
    console.warn(
      JSON.stringify({
        level: event.outcome === "accepted" ? "info" : "warn",
        message: "clip_editor_document_mutation",
        ...event,
      }),
    );
  },
};

/**
 * What a document change must prove before it commits: the shape of the references it introduces, and the plan
 * gate for uploads. Whether a file or a newly chosen caption or Text Layer font is still live (the owner's, of the
 * same fingerprint) is not decided here but inside the commit (the library guard), so one deleted in between is
 * still caught. A reset only restores what the document had: it skips both, and the
 * commit drops the layers whose file is gone instead of refusing.
 */
export function introducedReferenceCheck(deps: {
  requireActor(scope: ActorScope): Promise<Parameters<typeof visualAssetService.assertUploadSelection>[0]>;
  visualAssets: Pick<typeof visualAssetService, "assertMotionGraphicImageReferences" | "assertUploadSelection">;
  overlays: Pick<typeof mediaOverlayReferences, "assertMediaOverlayReferences">;
}) {
  return async (scope: ActorScope, current: EditorDocument, next: EditorDocument, intentKind?: string): Promise<void> => {
    if (intentKind === "reset") return;
    const graphics = introducedMotionGraphicImages(current, next);
    const overlays = introducedMediaOverlays(current, next);
    // Uploads the change newly selects (scene media and fonts, B-roll, graphic images, overlays, user audio) need the upload entitlement.
    const selection = introducedUploadSelection(current, next, intentKind);
    if (graphics.length === 0 && overlays.length === 0 && selection.fontCount === 0 && selection.assetIds.length === 0 && selection.audioIds.length === 0) return;
    // The brand that owns the uploads: the Workspace's, or the personal owner's.
    const actor = await deps.requireActor(scope);
    if (graphics.length > 0) await deps.visualAssets.assertMotionGraphicImageReferences(actor, graphics);
    if (overlays.length > 0) await deps.overlays.assertMediaOverlayReferences(actor, overlays);
    await deps.visualAssets.assertUploadSelection(actor, selection);
  };
}

export const clipEditorDocumentPersistence = createClipEditorDocumentPersistence({
  async authorize(scope, capability) {
    const actor = await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, capability);
    return { pricingTier: actor.pricingTier, libraryOwner: resolveBrandOwner(actor) };
  },
  store: prismaClipEditorDocumentStore,
  assertIntroducedReferences: introducedReferenceCheck({
    requireActor: (scope) => workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.edit"),
    visualAssets: visualAssetService,
    overlays: mediaOverlayReferences,
  }),
  diagnostics: structuredDiagnostics,
});
