import { CLIP_SELECTION_MAX_PASSES, CLIP_SELECTION_MAX_WINDOWS, clipLengthPolicy, clipLengthsExceedSource, splitUtterancesIntoSentences, wholeSourceWindow, wholeSourceWindowFault, USER_ERROR_MESSAGES,
  type ClipLengthPolicy, type ContentPack, type TranscriptUtterance } from "@narriflow/validators";
import { WorkflowFailure } from "./workflow-attempt-contract";
import { buildCaptionOnlyTranscriptSlice, buildUserPrompt, formatTranscriptForLlm, CLIP_SELECTION_WINDOW_SECONDS, CLIP_SELECTION_OVERLAP_SECONDS, type FinalDetectedClip } from "./clip-selection-policy";

/** Private-object builder input. This content never enters Workflow parameters or step results. */
export interface ClipSelectionPlanInput {
  projectTitle: string;
  contentPack: ContentPack;
  sourceDurationSec: number | null;
  sourceProbeDurationSec: number | null;
  utterances: TranscriptUtterance[];
  fullText: string;
  speakerCount: number | null;
  sourceLanguageCode: string | null;
  audienceDataLine: string | null;
}
export interface PlannedClipSelectionWindow {
  windowIndex: number; startSec: number; endSec: number;
  utterances: TranscriptUtterance[];
}
export interface ParallelClipSelectionPlan {
  kind: "selection";
  utterances: TranscriptUtterance[];
  /** The whole split transcript. `utterances` keeps these ids but may be a processing-range subset. */
  sourceUtterances: TranscriptUtterance[];
  sourceDurationSec: number | null;
  totalDurationSec: number;
  lengthPolicy: ClipLengthPolicy;
  windows: PlannedClipSelectionWindow[];
  /** Independent samples of every window. The run has `passes × windows.length` proposer rows. */
  passes: number;
}

/** How many times a run reads the whole range. Few clips or a short range need fewer samples; the first rule that matches wins. */
export function selectionPassCount({ maxClips }: Pick<ContentPack, "maxClips">, totalDurationSec: number): number {
  if (maxClips !== null && maxClips <= 3) return 2;
  if (maxClips !== null && maxClips <= 10) return 3;
  return totalDurationSec <= 600 ? 3 : CLIP_SELECTION_MAX_PASSES;
}

/** Speech is measured before the video is: the audio's length is cut to whole seconds, and the video may differ from it by
 * about one more. Within that margin of a chosen length, only the video's own edge can tell whether the length fits. */
const SOURCE_EDGE_MARGIN_SEC = 2;
export function clipLengthFitPending({ contentPack: pack, sourceDurationSec, sourceProbeDurationSec }: Pick<ClipSelectionPlanInput, "contentPack" | "sourceDurationSec" | "sourceProbeDurationSec">): boolean {
  if (pack.mode === "caption_only" || sourceDurationSec === null || sourceProbeDurationSec !== null) return false;
  const exceeds = (marginSec: number) => clipLengthsExceedSource(pack, { durationSec: sourceDurationSec + marginSec, probeDurationSec: null });
  return exceeds(-SOURCE_EDGE_MARGIN_SEC) && !exceeds(SOURCE_EDGE_MARGIN_SEC);
}

export function buildClipSelectionPlan(input: ClipSelectionPlanInput): ParallelClipSelectionPlan | { kind: "caption_only"; clips: FinalDetectedClip[] } {
  const pack = input.contentPack, all = splitUtterancesIntoSentences(input.utterances);
  const measuredEnd = all.reduce((end, utterance) => Math.max(end, utterance.endSec), 0);
  const sourceDurationSec = input.sourceDurationSec || measuredEnd || null;
  const start = pack.processingStartSec ?? 0, chosenEnd = pack.processingEndSec ?? sourceDurationSec ?? 0;
  if (pack.mode === "caption_only") {
    const window = wholeSourceWindow(pack, { durationSec: Math.max(1, sourceDurationSec ?? measuredEnd), probeDurationSec: input.sourceProbeDurationSec });
    const fault = wholeSourceWindowFault(window);
    if (fault) throw new WorkflowFailure(fault, "permanent", USER_ERROR_MESSAGES[fault]!);
    return { kind: "caption_only", clips: [{ startSec: window.startSec, endSec: window.endSec, title: input.projectTitle, hookText: input.projectTitle, payoffText: null,
      reasoning: "Caption-only mode: full-length captioned render", category: "story", platformFit: pack.platformTargets, hookStrengthScore: 1, emotionalIntensityScore: 1,
      storyCompletenessScore: 100, pacingScore: 1, durationOptimalityScore: 1, viralityScore: 1, tiktokScore: 1, youtubeScore: 1, instagramScore: 1,
      transcriptSlice: buildCaptionOnlyTranscriptSlice(all, window.startSec, window.endSec) }] };
  }
  // Before the speech check, so a short silent video reports its length.
  const knownDurationSec = sourceDurationSec ?? input.sourceProbeDurationSec;
  if (knownDurationSec !== null && clipLengthsExceedSource(pack, { durationSec: knownDurationSec, probeDurationSec: input.sourceProbeDurationSec }))
    throw new WorkflowFailure("clip_length_exceeds_source", "permanent", USER_ERROR_MESSAGES.clip_length_exceeds_source!);
  if (!all.length && !input.fullText.length) throw new WorkflowFailure("source_has_no_speech", "permanent", USER_ERROR_MESSAGES.source_has_no_speech!);
  const utterances = pack.processingStartSec !== null || pack.processingEndSec !== null ? all.filter(utterance =>
    (pack.processingStartSec === null || utterance.endSec > pack.processingStartSec) && (pack.processingEndSec === null || utterance.startSec < pack.processingEndSec)) : all;
  // A chosen end can lie past the source. Only real footage makes windows and passes; the prompts keep the range as chosen.
  const end = knownDurationSec === null ? chosenEnd : Math.min(chosenEnd, wholeSourceWindow(pack, { durationSec: knownDurationSec, probeDurationSec: input.sourceProbeDurationSec }).endSec);
  if (!utterances.length || !Number.isFinite(end - start) || end <= start) throw new WorkflowFailure("transcript_processing_window_empty", "permanent", "Processing window contains no transcript content");
  const searchedSec = end - start, count = Math.ceil(searchedSec / CLIP_SELECTION_WINDOW_SECONDS);
  if (count > CLIP_SELECTION_MAX_WINDOWS) throw new WorkflowFailure("clip_selection_window_limit", "permanent", "The processing window exceeds the supported source duration");
  // Equal slices of the range, each at most 30 minutes, so no window is a short tail. Every window but the
  // last reads 120 s past its slice, so a moment across the edge stays whole in one of them.
  const edge = (index: number) => index === count ? end : start + searchedSec * index / count;
  const windows: PlannedClipSelectionWindow[] = Array.from({ length: count }, (_, windowIndex) => {
    const startSec = edge(windowIndex), endSec = Math.min(end, edge(windowIndex + 1) + CLIP_SELECTION_OVERLAP_SECONDS);
    return { windowIndex, startSec, endSec, utterances: utterances.filter(utterance => (windowIndex === 0 ? utterance.endSec > startSec : utterance.startSec >= startSec) && utterance.startSec < endSec) };
  });
  return { kind: "selection", utterances, sourceUtterances: all, sourceDurationSec, totalDurationSec: chosenEnd - start, lengthPolicy: clipLengthPolicy(pack.clipLengthRanges), windows, passes: selectionPassCount(pack, searchedSec) };
}

/** One window's proposer prompt. Null means a deterministic empty result, requiring no provider permit.
 * Built only where it is sent or measured, so no other step holds every window's transcript text. */
export function clipSelectionWindowPrompt(input: ClipSelectionPlanInput, plan: ParallelClipSelectionPlan, window: PlannedClipSelectionWindow): string | null {
  if (!window.utterances.length) return null;
  const pack = input.contentPack;
  return buildUserPrompt(input.projectTitle, formatTranscriptForLlm(window.utterances), plan.lengthPolicy, pack.platformTargets, pack.toneConstraints,
    input.speakerCount ?? 1, Math.round(plan.totalDurationSec / 60), {
      autoHook: pack.autoHook, specificMoments: pack.specificMoments, processingStartSec: pack.processingStartSec, processingEndSec: pack.processingEndSec,
      sourceLanguageCode: input.sourceLanguageCode, audienceDataLine: input.audienceDataLine,
    });
}
