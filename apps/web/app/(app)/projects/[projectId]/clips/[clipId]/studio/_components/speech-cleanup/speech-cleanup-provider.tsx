"use client";

import { createContext, useCallback, useContext, useDeferredValue, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toaster } from "@narriflow/ui/components/toaster";
import { clipCommands, createClipsClient } from "@narriflow/api-client/clips";
import { invalidateWorkspaceUsage } from "@narriflow/api-client/workspace";
import {
  buildSpeechCleanupProposal,
  speechCleanupWords,
  userErrorMessage,
  type SpeechCleanupCategory,
  type SpeechCleanupProposal,
  type SpeechCleanupProposalItem,
  type TranscriptUtterance,
} from "@narriflow/validators";
import { upgradePromptFromFailure } from "@/lib/authenticated-request-browser";
import { useUpgrade } from "@/app/(app)/_components/upgrade";
import { useStudio } from "../studio-shell";
import { apiFailureBody, apiFailureStatus, requireStudioApi } from "../studio-api";
import { useStudioApi } from "../use-studio-api";
import { keyBelongsToTarget } from "../studio-shortcut-target";
import { loadTrimTranscript } from "../trim-transcript-cache";
import {
  aiNeedsAnalysis,
  analysisFreshness,
  appliedCategoryRows,
  appliedStands,
  categoryRows,
  cleanupReviewReducer,
  cleanupSubjectKey,
  cleanupSummary,
  costChip,
  coversWindow,
  currentItem,
  initialCleanupReview,
  pollWhileInProgress,
  proposalInput,
  removedItemIds,
  reviewKeyAction,
  stepCursor,
  summaryLine,
  type AnalysisFreshness,
  type CategoryRow,
  type CleanupReviewAction,
  type CleanupReviewState,
  type CleanupSummary,
  type CostChip,
  type AppliedCleanup,
} from "./speech-cleanup-review";
import { AuditionPlayer, IDLE_AUDITION, auditionRange, auditionSegments, type AuditionSnapshot } from "./speech-cleanup-audition";

// One speech cleanup review per Studio, shared by the Speech cleanup panel (opened from AI tools or
// the timeline toolbar) and the transcript, which strikes the words while the panel is open. The
// review is ephemeral: nothing is saved and no undo step is recorded until Apply.

export interface SpeechCleanupReview {
  readonly state: CleanupReviewState;
  readonly dispatch: (action: CleanupReviewAction) => void;
  /** The Speech cleanup panel is open: the transcript shows the review. */
  readonly open: boolean;
  /** The proposal for the current settings and analysis; null while the panel is closed. */
  readonly proposal: SpeechCleanupProposal | null;
  readonly removed: ReadonlySet<string>;
  /** Bad takes, repeats and stutters chosen for removal but kept: their later take or copy is removed too (`skippedItemIds`). */
  readonly skipped: ReadonlySet<string>;
  readonly summary: CleanupSummary | null;
  readonly categories: readonly CategoryRow[];
  /** Cuts an AI analysis of this clip already made (at generation or an earlier Apply), by category. */
  readonly applied: readonly { readonly category: SpeechCleanupCategory; readonly count: number }[];
  /** The last Apply, while the clip still holds its cuts: undoing it clears this. */
  readonly justApplied: AppliedCleanup | null;
  /** AI suggestions that do not match this clip's source words, so they are not offered. */
  readonly unmatched: number;
  /** AI bad takes not offered because the take that replaces them is already cut. */
  readonly retakesGone: number;
  /** The clip reaches past the audio measured when it was opened (a trim): no pause is cut there. */
  readonly partlyUnmeasured: boolean;
  readonly current: { readonly item: SpeechCleanupProposalItem; readonly index: number } | null;
  readonly freshness: AnalysisFreshness;
  readonly cost: CostChip;
  /** Another tab holds the write lease: Analyze and Apply are not offered. */
  readonly readOnly: boolean;
  readonly busy: boolean;
  readonly audition: AuditionSnapshot;
  /** Whether the clip has media the review can play. */
  readonly canListen: boolean;
  analyze(): Promise<void>;
  apply(): void;
  /** Keep (false) or remove (true) one item, or every item of its category with `all`. */
  decide(item: SpeechCleanupProposalItem, remove: boolean): void;
  decideCategory(category: SpeechCleanupProposalItem["category"], remove: boolean): void;
  focus(id: string | null): void;
  step(direction: 1 | -1): void;
  listen(item: SpeechCleanupProposalItem, variant: "before" | "after"): void;
  preview(): void;
  stopListening(): void;
}

/** How long `speech_cleanup_in_progress` asks to wait (its Retry-After), 1–10 s. */
function retryDelayMs(error: unknown): number {
  const seconds = apiFailureBody(error).retryAfterSeconds;
  return Math.min(10, Math.max(1, typeof seconds === "number" ? seconds : 3)) * 1000;
}

/** How long a second request waits for a running analysis of the clip: the server's call budget. */
const IN_PROGRESS_WAIT_MS = 20_000;

const ReviewContext = createContext<SpeechCleanupReview | null>(null);

/** The shared review; null outside the Studio editor (tests that render one panel alone). */
export function useSpeechCleanup(): SpeechCleanupReview | null {
  return useContext(ReviewContext);
}

export function SpeechCleanupProvider({ children }: { children: ReactNode }) {
  const {
    activeTool,
    clipInfo,
    utterances,
    clipWindow,
    deletedRanges,
    speechCleanupSeed: seed,
    reads,
    editingElsewhere,
    documentWritable,
    checkpointCloud,
    getCloudRevision,
    applyDetectedCuts,
    activeVideoUrl,
    activeOffsetSec,
    isPlaying,
    togglePlay,
  } = useStudio(
    "activeTool",
    "clipInfo",
    "utterances",
    "clipWindow",
    "deletedRanges",
    "speechCleanupSeed",
    "reads",
    "editingElsewhere",
    "documentWritable",
    "checkpointCloud",
    "getCloudRevision",
    "applyDetectedCuts",
    "activeVideoUrl",
    "activeOffsetSec",
    "isPlaying",
    "togglePlay",
  );
  const studioApi = useStudioApi();
  const queryClient = useQueryClient();
  const { openUpgrade } = useUpgrade();
  const open = activeTool === "cleanup";
  const readOnly = editingElsewhere || !documentWritable;

  // The words an analysis numbers: the source transcript in the clip window, as the server builds
  // them (never the edited captions). The bootstrap sends them around the clip as opened; a trim past
  // that reads the full transcript, which the trim itself already loaded.
  const covered = seed !== null && coversWindow(seed.coverage, clipWindow);
  const [fullSource, setFullSource] = useState<readonly TranscriptUtterance[] | null>(null);
  const needsFullSource = seed?.utterances != null && !covered && fullSource === null;
  useEffect(() => {
    if (!needsFullSource) return;
    let live = true;
    loadTrimTranscript(clipInfo.projectId, reads).then(
      (transcript) => live && setFullSource(transcript.rawUtterances),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [needsFullSource, clipInfo.projectId, reads]);
  // No completed source transcript: the captions are all there is (AI analysis is refused anyway).
  const sourceUtterances = seed?.utterances == null ? utterances : covered ? seed.utterances : fullSource;

  // What an analysis reads: the clip's window and its words. Kept in a ref so a request that
  // resolves after an edit compares against the clip it read.
  const words = useMemo(() => (sourceUtterances ? speechCleanupWords(sourceUtterances, clipWindow) : []), [sourceUtterances, clipWindow]);
  const subject = useMemo(() => cleanupSubjectKey(clipWindow, words), [clipWindow, words]);
  const subjectRef = useRef(subject);
  subjectRef.current = subject;
  // A settled analysis of the clip as saved starts the review as already analyzed (free).
  const [state, dispatch] = useReducer(cleanupReviewReducer, null, () => initialCleanupReview({ analysis: seed?.analysis ?? null, subject }));

  // A slider drag re-proposes on every step; the deferred settings keep the drag itself smooth.
  // Only the settings and the analysis shape the proposal; choices are finalized below.
  const settings = useDeferredValue(state.settings);
  const analysis = state.analysis;
  const language = clipInfo.captionLanguage;
  const pauseRanges = seed?.pauseRanges ?? null;
  const audioEvents = seed?.audioEvents ?? null;
  const proposal = useMemo(() => {
    if (!open || !sourceUtterances) return null;
    const evidence = { utterances: sourceUtterances, window: clipWindow, languageCode: language, existingDeleted: deletedRanges, pauseRanges, audioEvents };
    return buildSpeechCleanupProposal(proposalInput({ settings, analysis }, evidence, subject));
  }, [open, settings, analysis, sourceUtterances, clipWindow, language, deletedRanges, pauseRanges, audioEvents, subject]);

  const removed = useMemo(() => (proposal ? removedItemIds(proposal, state.decisions) : new Set<string>()), [proposal, state.decisions]);
  const summary = useMemo(() => (proposal && proposal.items.length > 0 ? cleanupSummary(proposal, removed) : null), [proposal, removed]);
  const skipped = useMemo(() => new Set(summary?.skippedItemIds ?? []), [summary]);
  const categories = useMemo(() => (proposal ? categoryRows(proposal, removed) : []), [proposal, removed]);
  const current = useMemo(() => (proposal ? currentItem(proposal, state.cursor) : null), [proposal, state.cursor]);
  // Provenance: the bootstrap's analysis (even an older window's) and this session's, by what they cut.
  const applied = useMemo(() => {
    if (!proposal) return [];
    const items = [...(seed?.analysis?.items ?? []), ...(state.analysis?.items ?? [])];
    return appliedCategoryRows(items, proposal.context);
  }, [proposal, seed, state.analysis]);
  const justApplied = state.applied && appliedStands(state.applied, deletedRanges) ? state.applied : null;
  const unmatched = proposal ? proposal.droppedAiItems.filter((item) => item.reason !== "missing_retake").length : 0;
  const retakesGone = proposal ? proposal.droppedAiItems.length - unmatched : 0;
  const partlyUnmeasured = seed !== null && pauseRanges !== null && !covered;
  const freshness = analysisFreshness(state.analysis, subject);
  const cost = useMemo(() => costChip(state, subject, clipWindow), [state, subject, clipWindow]);
  const busy = state.request.status === "saving" || state.request.status === "analyzing";

  // ── Analyze ──
  const settingsRef = useRef(state.settings);
  settingsRef.current = state.settings;
  const runningRef = useRef(false);
  const analyze = useCallback(async () => {
    // Pauses alone need no AI (the route refuses that request): the proposal measures them locally.
    if (readOnly || runningRef.current || !aiNeedsAnalysis(settingsRef.current.ai)) return;
    runningRef.current = true;
    try {
      dispatch({ type: "analyze-saving" });
      // The route reads the saved clip: pending edits go first, and the request names that revision.
      const saved = await checkpointCloud().catch(() => ({ ok: false as const, message: undefined }));
      if (!saved.ok) {
        dispatch({ type: "analyze-failed", failure: { reason: "save", message: saved.message ?? null } });
        return;
      }
      const read = subjectRef.current;
      dispatch({ type: "analyze-running" });
      const api = requireStudioApi(studioApi);
      const client = createClipsClient(api.runtime.transport.scoped(api.scope));
      const input = { editorRevision: getCloudRevision(), settings: settingsRef.current.ai };
      const request = () => clipCommands.analyzeSpeechCleanup(client, clipInfo.projectId, clipInfo.id, input);
      // Another tab's analysis of this clip is running: wait as told until it can have settled; the
      // next ask replays its result free.
      const response = await pollWhileInProgress(request, {
        inProgress: (error) => apiFailureBody(error).error === "speech_cleanup_in_progress",
        retryDelayMs,
        budgetMs: IN_PROGRESS_WAIT_MS,
        now: () => Date.now(),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      });
      dispatch({ type: "analyze-done", response, subject: read });
      if (response.charge.credits > 0 && !response.charge.cached) void invalidateWorkspaceUsage(queryClient, api.scope);
    } catch (error) {
      const body = apiFailureBody(error);
      if (body.error === "credits_exhausted") {
        dispatch({ type: "analyze-failed", failure: { reason: "credits", message: typeof body.message === "string" && body.message ? body.message : null } });
        const prompt = upgradePromptFromFailure(body);
        if (prompt) openUpgrade(prompt);
      } else if (body.error === "speech_cleanup_in_progress") {
        dispatch({ type: "analyze-failed", failure: { reason: "busy" } });
      } else if (body.error === "transcript_not_ready") {
        dispatch({ type: "analyze-failed", failure: { reason: "transcript" } });
      } else if (apiFailureStatus(error) === 409 && body.error !== "workspace_selection_changed") {
        dispatch({ type: "analyze-failed", failure: { reason: "conflict" } });
      } else {
        const code = typeof body.error === "string" ? body.error : null;
        dispatch({ type: "analyze-failed", failure: { reason: "request", message: userErrorMessage(code) ?? null } });
      }
    } finally {
      runningRef.current = false;
    }
  }, [readOnly, checkpointCloud, getCloudRevision, studioApi, clipInfo.projectId, clipInfo.id, queryClient, openUpgrade]);

  // ── Audition ──
  const [audition, setAudition] = useState<AuditionSnapshot>(IDLE_AUDITION);
  const playerRef = useRef<AuditionPlayer | null>(null);
  const player = useCallback(() => {
    playerRef.current ??= new AuditionPlayer(setAudition);
    return playerRef.current;
  }, []);
  useEffect(() => () => playerRef.current?.dispose(), []);
  const stopListening = useCallback(() => playerRef.current?.stop(), []);
  // The editor's own playback and a closed panel both end an audition.
  useEffect(() => {
    if (isPlaying || !open) playerRef.current?.stop();
  }, [isPlaying, open]);

  const play = useCallback(
    (id: string, variant: "before" | "after", range: { startSec: number; endSec: number }) => {
      if (!activeVideoUrl || !proposal) return;
      if (isPlaying) togglePlay();
      const skip = variant === "after" && summary ? [...proposal.context.existing, ...summary.cuts] : proposal.context.existing;
      player().play({ id, variant, url: activeVideoUrl, offsetSec: activeOffsetSec, segments: auditionSegments(range, skip, proposal.context.input.window) });
    },
    [activeVideoUrl, activeOffsetSec, proposal, summary, isPlaying, togglePlay, player],
  );
  const listen = useCallback(
    (item: SpeechCleanupProposalItem, variant: "before" | "after") => {
      if (audition.status !== "idle" && audition.id === item.id && audition.variant === variant) return stopListening();
      dispatch({ type: "cursor", id: item.id });
      play(item.id, variant, auditionRange(item, clipWindow));
    },
    [audition, play, clipWindow, stopListening],
  );
  const preview = useCallback(() => {
    if (audition.status !== "idle" && audition.id === "preview") return stopListening();
    play("preview", "after", clipWindow);
  }, [audition, play, clipWindow, stopListening]);

  // ── Choices ──
  const decide = useCallback((item: SpeechCleanupProposalItem, remove: boolean) => {
    dispatch({ type: "decide", items: [{ id: item.id, category: item.category, defaultRemove: item.selected }], remove });
  }, []);
  const decideCategory = useCallback(
    (category: SpeechCleanupProposalItem["category"], remove: boolean) => {
      if (!proposal) return;
      const items = proposal.items.filter((item) => item.category === category).map((item) => ({ id: item.id, category, defaultRemove: item.selected }));
      dispatch({ type: "decide", items, remove });
    },
    [proposal],
  );
  const focus = useCallback((id: string | null) => dispatch({ type: "cursor", id }), []);
  const step = useCallback(
    (direction: 1 | -1) => {
      if (proposal) dispatch({ type: "cursor", id: stepCursor(proposal, state.cursor, direction) });
    },
    [proposal, state.cursor],
  );

  // ── Apply: one undo step ──
  const apply = useCallback(() => {
    if (readOnly || !summary || summary.cuts.length === 0) return;
    if (state.settings.mode === "ai" && freshness === "stale") return;
    stopListening();
    if (!applyDetectedCuts([...summary.cuts])) return;
    dispatch({ type: "applied", cuts: summary.cuts, removedSec: summary.removedSec });
    toaster.create({ type: "success", title: `Cleaned up: ${summaryLine(summary)}`, description: "Undo restores it in one step." });
  }, [readOnly, summary, state.settings.mode, freshness, stopListening, applyDetectedCuts]);

  // ── Keys, while the panel is open: J / K move, Enter keeps, X removes. Space stays play/pause. ──
  const keyState = useRef({ current, step, decide, readOnly });
  keyState.current = { current, step, decide, readOnly };
  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (keyBelongsToTarget(event)) return;
      const action = reviewKeyAction(event);
      if (!action) return;
      const { current: now, step: move, decide: choose, readOnly: locked } = keyState.current;
      if (!now) return;
      event.preventDefault();
      if (action === "next") return move(1);
      if (action === "previous") return move(-1);
      if (locked) return;
      choose(now.item, action === "remove");
      move(1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const value = useMemo<SpeechCleanupReview>(
    () => ({
      state,
      dispatch,
      open,
      proposal,
      removed,
      skipped,
      summary,
      categories,
      applied,
      justApplied,
      unmatched,
      retakesGone,
      partlyUnmeasured,
      current,
      freshness,
      cost,
      readOnly,
      busy,
      audition,
      canListen: activeVideoUrl !== null,
      analyze,
      apply,
      decide,
      decideCategory,
      focus,
      step,
      listen,
      preview,
      stopListening,
    }),
    [state, open, proposal, removed, skipped, summary, categories, applied, justApplied, unmatched, retakesGone, partlyUnmeasured, current, freshness, cost, readOnly, busy, audition, activeVideoUrl, analyze, apply, decide, decideCategory, focus, step, listen, preview, stopListening],
  );
  return <ReviewContext.Provider value={value}>{children}</ReviewContext.Provider>;
}
