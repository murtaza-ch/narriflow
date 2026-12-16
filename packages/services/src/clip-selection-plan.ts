import { CLIP_SELECTION_MAX_PASSES, CLIP_SELECTION_MAX_WINDOWS, clipLengthFamilies, clipLengthFamily, clipLengthPolicy, offeredClipLengthRanges, splitUtterancesIntoSentences, wholeSourceWindow,
  wholeSourceWindowFault, USER_ERROR_MESSAGES, type ClipLengthRange, type ContentPack, type TranscriptUtterance } from "@narriflow/validators";
import { WorkflowFailure } from "./workflow-attempt-contract";
import { buildCaptionOnlyTranscriptSlice, buildUserPrompt, formatTranscriptForLlm, CLIP_SELECTION_WINDOW_SECONDS, CLIP_SELECTION_OVERLAP_SECONDS, type ClipSelectionTarget, type FinalDetectedClip } from "./clip-selection-policy";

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
/** One search of the whole range: its own lengths, requests and windows, over its own passes of the run. The short and the
 * long family have one each; every chapter length has its own. */
export interface ClipSelectionSearch extends ClipSelectionTarget {
  /** The chosen lengths it looks for. */
  ranges: ClipLengthRange[];
  /** Every search of a run cuts the range into the same slices, so they all have the same window count. */
  windows: PlannedClipSelectionWindow[];
  /** The run's pass this search starts at. */
  firstPass: number;
  /** Independent samples of every window. */
  passes: number;
}
export interface ParallelClipSelectionPlan {
  kind: "selection";
  utterances: TranscriptUtterance[];
  /** The whole split transcript. `utterances` keeps these ids but may be a processing-range subset. */
  sourceUtterances: TranscriptUtterance[];
  sourceDurationSec: number | null;
  totalDurationSec: number;
  /** In length order: short, long, then each chapter length. */
  searches: ClipSelectionSearch[];
  /** The chosen lengths this source has room for. Each of them is owed a clip. */
  offeredLengths: ClipLengthRange[];
  /** Every search's passes together. */
  passes: number;
}

/** What one proposer row reads. `planWindow` is the window's place in the range, the same in every pass and search. */
export interface ClipSelectionSlot { search: ClipSelectionSearch; window: PlannedClipSelectionWindow; planWindow: number; pass: number }

/** The run's proposer rows in slot order. Pass `p` over plan window `i` takes slot `p × W + i`: pass-major, so a crowded
 * queue loses late passes, not whole windows. The pass tells the search. */
export function clipSelectionSlots(plan: ParallelClipSelectionPlan): ClipSelectionSlot[] {
  return plan.searches.flatMap((search) => Array.from({ length: search.passes }, (_, index) =>
    search.windows.map((window) => ({ search, window, planWindow: window.windowIndex, pass: search.firstPass + index }))).flat());
}

/** The passes of the long family, and of the chapter family. A window holds few complete ones, so more samples mostly repeat them. */
const LONGER_SEARCH_PASSES = 2;

/** How many times a short search alone reads the whole range. Few clips or a short range need fewer samples; the first rule that matches wins. */
export function selectionPassCount({ maxClips }: Pick<ContentPack, "maxClips">, totalDurationSec: number): number {
  if (maxClips !== null && maxClips <= 3) return 2;
  if (maxClips !== null && maxClips <= 10) return 3;
  return totalDurationSec <= 600 ? 3 : CLIP_SELECTION_MAX_PASSES;
}

/** The end of the last sentence, which stands in for a source length nothing recorded. */
const speechEndSec = (sentences: readonly TranscriptUtterance[]) => sentences.reduce((end, sentence) => Math.max(end, sentence.endSec), 0);

/** The chosen clip lengths that are offered for this source, or all of them while its length is unknown. */
function offeredClipLengths(input: ClipSelectionPlanInput, speechEnd: () => number): ClipLengthRange[] {
  const durationSec = input.sourceDurationSec || speechEnd() || input.sourceProbeDurationSec;
  return durationSec === null ? input.contentPack.clipLengthRanges : offeredClipLengthRanges(input.contentPack, { durationSec, probeDurationSec: input.sourceProbeDurationSec });
}

/** The clip lengths a run searches for, which its capsule freezes the prompts of. A length that is not offered leaves.
 * Short ones are the exception: without a long one beside them they stay as chosen, with or without a chapter, because the
 * editor finds no cut of one that does not fit. */
export function searchedClipLengths(input: ClipSelectionPlanInput): ClipLengthRange[] {
  const chosen = input.contentPack.clipLengthRanges, families = chosen.map(clipLengthFamily);
  if (families.every(family => family === "short")) return chosen;
  const offered = offeredClipLengths(input, () => speechEndSec(splitUtterancesIntoSentences(input.utterances)));
  // With nothing offered the plan refuses the run, and its capsule still needs a valid prompt set.
  if (!offered.length) return chosen;
  const keepShort = !families.includes("long");
  return chosen.filter((range, index) => offered.includes(range) || (keepShort && families[index] === "short"));
}

export function buildClipSelectionPlan(input: ClipSelectionPlanInput): ParallelClipSelectionPlan | { kind: "caption_only"; clips: FinalDetectedClip[] } {
  const pack = input.contentPack, all = splitUtterancesIntoSentences(input.utterances);
  const measuredEnd = speechEndSec(all);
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
  const offeredLengths = offeredClipLengths(input, () => measuredEnd);
  if (!offeredLengths.length)
    throw new WorkflowFailure("clip_length_exceeds_source", "permanent", USER_ERROR_MESSAGES.clip_length_exceeds_source!);
  if (!all.length && !input.fullText.length) throw new WorkflowFailure("source_has_no_speech", "permanent", USER_ERROR_MESSAGES.source_has_no_speech!);
  const utterances = pack.processingStartSec !== null || pack.processingEndSec !== null ? all.filter(utterance =>
    (pack.processingStartSec === null || utterance.endSec > pack.processingStartSec) && (pack.processingEndSec === null || utterance.startSec < pack.processingEndSec)) : all;
  // A chosen end can lie past the source. Only real footage makes windows and passes; the prompts keep the range as chosen.
  // The stored whole second bounds it, so a whole-source run keeps the windows it was measured with.
  const end = Math.min(chosenEnd, sourceDurationSec ?? input.sourceProbeDurationSec ?? chosenEnd);
  if (!utterances.length || !Number.isFinite(end - start) || end <= start) throw new WorkflowFailure("transcript_processing_window_empty", "permanent", "Processing window contains no transcript content");
  const searchedSec = end - start, count = Math.ceil(searchedSec / CLIP_SELECTION_WINDOW_SECONDS);
  if (count > CLIP_SELECTION_MAX_WINDOWS) throw new WorkflowFailure("clip_selection_window_limit", "permanent", "The processing window exceeds the supported source duration");
  // Equal slices of the range, each at most 30 minutes, so no window is a short tail. Every window but the
  // last reads past its slice, so a moment across the edge stays whole in one of them.
  const edge = (index: number) => index === count ? end : start + searchedSec * index / count;
  const windowsReading = (overlapSec: number): PlannedClipSelectionWindow[] => Array.from({ length: count }, (_, windowIndex) => {
    const startSec = edge(windowIndex), endSec = Math.min(end, edge(windowIndex + 1) + overlapSec);
    return { windowIndex, startSec, endSec, utterances: utterances.filter(utterance => (windowIndex === 0 ? utterance.endSec > startSec : utterance.startSec >= startSec) && utterance.startSec < endSec) };
  });
  const families = clipLengthFamilies(searchedClipLengths(input));
  // The short search gets what the others leave, so a run never has more rows than five passes make.
  const leftForShort = CLIP_SELECTION_MAX_PASSES - LONGER_SEARCH_PASSES * families.filter(({ family }) => family !== "short").length;
  const searches: ClipSelectionSearch[] = [];
  let passes = 0;
  for (const { family, ranges } of families) {
    // Asked for both chapter lengths at once, the proposer offered none of the longer one, so each has a search of its own. Beside
    // another family they share the passes: five rows a window is the most a run makes.
    const parts = family === "chapter" ? ranges.map(range => [range]) : [ranges];
    const own = family === "short" ? Math.min(selectionPassCount(pack, searchedSec), leftForShort) : families.length === 1 ? LONGER_SEARCH_PASSES : LONGER_SEARCH_PASSES / parts.length;
    for (const part of parts) {
      const lengthPolicy = clipLengthPolicy(part);
      const longestSec = lengthPolicy.kind === "explicit" ? lengthPolicy.intervals.at(-1)!.endMs / 1000 : lengthPolicy.maxSec;
      searches.push({ family, ranges: part, lengthPolicy, windows: windowsReading(family === "short" ? CLIP_SELECTION_OVERLAP_SECONDS : longestSec), firstPass: passes, passes: own });
      passes += own;
    }
  }
  return { kind: "selection", utterances, sourceUtterances: all, sourceDurationSec, totalDurationSec: chosenEnd - start, searches, offeredLengths, passes };
}

/** One window's proposer prompt. Null means a deterministic empty result, requiring no provider permit.
 * Built only where it is sent or measured, so no other step holds every window's transcript text. */
export function clipSelectionWindowPrompt(input: ClipSelectionPlanInput, plan: ParallelClipSelectionPlan, search: ClipSelectionTarget, window: PlannedClipSelectionWindow): string | null {
  if (!window.utterances.length) return null;
  const pack = input.contentPack;
  return buildUserPrompt(input.projectTitle, formatTranscriptForLlm(window.utterances), search, pack.platformTargets, pack.toneConstraints,
    input.speakerCount ?? 1, Math.round(plan.totalDurationSec / 60), {
      autoHook: pack.autoHook, specificMoments: pack.specificMoments, processingStartSec: pack.processingStartSec, processingEndSec: pack.processingEndSec,
      sourceLanguageCode: input.sourceLanguageCode, audienceDataLine: input.audienceDataLine,
    });
}
