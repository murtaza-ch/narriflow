import { splitUtterancesIntoSentences, wholeSourceWindow, wholeSourceWindowFault, USER_ERROR_MESSAGES, type SelectionContentPack, type TranscriptUtterance } from "@narriflow/validators";
import { WorkflowFailure } from "./workflow-attempt-contract";
import { buildCaptionOnlyTranscriptSlice, buildUserPrompt, resolveDurationPolicy,
  formatTranscriptForLlm, CLIP_SELECTION_WINDOW_SECONDS, CLIP_SELECTION_OVERLAP_SECONDS,
  type ClipDurationPolicy, type FinalDetectedClip } from "./clip-selection-policy";

/** Private-object builder input. This content never enters Workflow parameters or step results. */
export interface ClipSelectionPlanInput {
  projectTitle: string;
  contentPack: SelectionContentPack;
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
  durationPolicy: ClipDurationPolicy;
  windows: PlannedClipSelectionWindow[];
}

export function buildClipSelectionPlan(input: ClipSelectionPlanInput): ParallelClipSelectionPlan | { kind: "caption_only"; clips: FinalDetectedClip[] } {
  const pack = input.contentPack, all = splitUtterancesIntoSentences(input.utterances);
  const measuredEnd = all.reduce((end, utterance) => Math.max(end, utterance.endSec), 0);
  const sourceDurationSec = input.sourceDurationSec || measuredEnd || null;
  const start = pack.processingStartSec ?? 0, end = pack.processingEndSec ?? sourceDurationSec ?? 0;
  if (pack.mode === "caption_only") {
    const window = wholeSourceWindow(pack, { durationSec: Math.max(1, sourceDurationSec ?? measuredEnd), probeDurationSec: input.sourceProbeDurationSec });
    const fault = wholeSourceWindowFault(window);
    if (fault) throw new WorkflowFailure(fault, "permanent", USER_ERROR_MESSAGES[fault]!);
    return { kind: "caption_only", clips: [{ startSec: window.startSec, endSec: window.endSec, title: input.projectTitle, hookText: input.projectTitle, payoffText: null,
      reasoning: "Caption-only mode: full-length captioned render", category: "story", platformFit: pack.platformTargets, hookStrengthScore: 1, emotionalIntensityScore: 1,
      storyCompletenessScore: 100, pacingScore: 1, durationOptimalityScore: 1, viralityScore: 1, tiktokScore: 1, youtubeScore: 1, instagramScore: 1,
      transcriptSlice: buildCaptionOnlyTranscriptSlice(all, window.startSec, window.endSec) }] };
  }
  if (!all.length && !input.fullText.length) throw new WorkflowFailure("source_has_no_speech", "permanent", USER_ERROR_MESSAGES.source_has_no_speech!);
  const utterances = pack.processingStartSec !== null || pack.processingEndSec !== null ? all.filter(utterance =>
    (pack.processingStartSec === null || utterance.endSec > pack.processingStartSec) && (pack.processingEndSec === null || utterance.startSec < pack.processingEndSec)) : all;
  if (!utterances.length || !Number.isFinite(end - start) || end <= start) throw new WorkflowFailure("transcript_processing_window_empty", "permanent", "Processing window contains no transcript content");
  const totalDurationSec = end - start, count = Math.ceil(totalDurationSec / CLIP_SELECTION_WINDOW_SECONDS);
  if (count > 6) throw new WorkflowFailure("clip_selection_window_limit", "permanent", "The processing window exceeds the supported source duration");
  const durationPolicy = resolveDurationPolicy(pack);
  // Equal slices of the range, each at most 30 minutes, so no window is a short tail. Every window but the
  // last reads 120 s past its slice, so a moment across the edge stays whole in one of them.
  const edge = (index: number) => index === count ? end : start + totalDurationSec * index / count;
  const windows: PlannedClipSelectionWindow[] = Array.from({ length: count }, (_, windowIndex) => {
    const startSec = edge(windowIndex), endSec = Math.min(end, edge(windowIndex + 1) + CLIP_SELECTION_OVERLAP_SECONDS);
    return { windowIndex, startSec, endSec, utterances: utterances.filter(utterance => (windowIndex === 0 ? utterance.endSec > startSec : utterance.startSec >= startSec) && utterance.startSec < endSec) };
  });
  return { kind: "selection", utterances, sourceUtterances: all, sourceDurationSec, totalDurationSec, durationPolicy, windows };
}

/** One window's proposer prompt. Null means a deterministic empty result, requiring no provider permit.
 * Built only where it is sent or measured, so no other step holds every window's transcript text. */
export function clipSelectionWindowPrompt(input: ClipSelectionPlanInput, plan: ParallelClipSelectionPlan, window: PlannedClipSelectionWindow): string | null {
  if (!window.utterances.length) return null;
  const pack = input.contentPack;
  return buildUserPrompt(input.projectTitle, formatTranscriptForLlm(window.utterances), pack.clipDurationSecTarget, plan.durationPolicy, pack.platformTargets, pack.toneConstraints,
    input.speakerCount ?? 1, Math.round(plan.totalDurationSec / 60), {
      autoHook: pack.autoHook, specificMoments: pack.specificMoments, processingStartSec: pack.processingStartSec, processingEndSec: pack.processingEndSec,
      sourceLanguageCode: input.sourceLanguageCode, audienceDataLine: input.audienceDataLine,
    });
}
