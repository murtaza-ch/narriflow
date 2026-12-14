/** The clip editor pass without its I/O: builds one editor row's request over its proposer window's
 * candidates, validates the answer one pick at a time, records the Selection Audit, merges the rows'
 * accepted picks into one ranked list and maps them to clips.
 *
 * Sentence ids are `utterance.index` of the full split transcript. `plan.utterances` may be a
 * processing-range subset that keeps those ids, so ids are looked up, never used as positions. */
import {
  CLIP_EDITOR_AUDIT_REJECTED_MAX,
  CLIP_EDITOR_MAX_CANDIDATES,
  clampClipTitle,
  clipDurationWithinBounds,
  clipEditorVerdictSchema,
  clipSelectionAuditSchema,
  normalizeTranscriptSliceForClip,
  padSentenceWindow,
  type ClipCategory,
  type ClipEditorRejectReason,
  type ClipEditorVerdict,
  type ClipLengthPreset,
  type ClipSelectionAudit,
  type TranscriptUtterance,
} from "@narriflow/validators";
import { CLIP_EDITOR_PROMPT_VERSION, CLIP_EDITOR_USER_TEMPLATE } from "./clip-editor-prompt";
import { computeDurationOptimality, computePacingScore, computePlatformScore } from "./clip-scoring";
import type { ParallelClipSelectionPlan } from "./clip-selection-plan";
import { roundSeconds, type FinalDetectedClip, type RawDetectedClip } from "./clip-selection-policy";

/** Bump whenever the request builder, the user template or the sentence splitter changes what a
 * sentence id or candidate id means. */
export const CLIP_EDITOR_REQUEST_VERSION = 3;
/** Transcript shown on each side of a candidate, so the editor can grow it into a full arc. */
const CONTEXT_SEC = 120;
const NEAR_DUPLICATE_IOU = 0.6;
/** How far a sentence span may overrun the processing range or the source: the stored source
 * duration is rounded to whole seconds, so a last sentence can sit half a second past it. */
const EDGE_CLAMP_TOLERANCE_SEC = 0.5;
export const AUDIT_TEXT_MAX_BYTES = 800;
const DURATION_EPSILON_SEC = 1e-6;
/** The merge's floor settings. Production uses `CLIP_EDITOR_MERGE_POLICY`; the eval replays stored audits under others. */
export interface ClipEditorMergePolicy {
  /** Clips kept before the floor applies. 0 applies it to every clip. */
  floorAfter: number;
  scoreFloor: number;
}
/** The merge's score floor, for the whole video, over every pass's rows. The best 3 clips ship whatever they score, so a
 * run with a valid cut always delivers one; after that, a clip the editor scored under 60 is dropped, at any length and
 * on every length preset. 60 comes from R4 (`.scratch/clip-selection-eval/v2/max-clips/RESULTS-R4.md`): five passes at
 * floor 60 gave 91 postable clips of 131 against OpusClip's 56 of 158, and the owner kept the top-3 exemption
 * (2026-12-14), which adds one clip on R4. It is fitted to editor prompt v4.1-E at five passes: a change to the editor
 * prompt or to `CLIP_SELECTION_PASSES` must refit it. It replaces the single-pass floor of 63 and does not stack on it. */
export const CLIP_EDITOR_MERGE_POLICY: ClipEditorMergePolicy = { floorAfter: 3, scoreFloor: 60 };
/** E's delivery screen, as R4 ran it before the merge: a cut whose hook scored under 40 or whose completeness scored
 * under 60 never ships, whatever its overall score. Fixed with the v4.1-E prompt; not a policy. */
const MIN_HOOK_SCORE = 40, MIN_COMPLETENESS_SCORE = 60;
/** Against runaway runs only: no video gets more clips than this. */
export const CLIP_SELECTION_SAFETY_CAP = 100;

export class ClipEditorRequestTooLarge extends Error {
  constructor(candidates: number) {
    super(`The proposer returned ${candidates} candidates; the editor takes at most ${CLIP_EDITOR_MAX_CANDIDATES}`);
    this.name = "ClipEditorRequestTooLarge";
  }
}

export interface ClipEditorRawClip {
  /** The proposer window the clip came from. */
  windowIndex: number;
  clip: RawDetectedClip;
}

export interface ClipEditorCandidate {
  id: number;
  windowIndex: number;
  seed: RawDetectedClip;
  startSentence: number;
  endSentence: number;
}

export interface ClipEditorRequest {
  candidates: ClipEditorCandidate[];
  /** Ids of the sentences shown to the editor, ascending. */
  contextIds: number[];
  userPrompt: string;
  maxOutputTokens: number;
  dropped: ClipSelectionAudit["droppedCandidates"];
}

function nearestSentence(sentences: TranscriptUtterance[], timeSec: number, field: "startSec" | "endSec") {
  return sentences.reduce((best, sentence) => (Math.abs(sentence[field] - timeSec) < Math.abs(best[field] - timeSec) ? sentence : best));
}

function transcriptLine(sentence: TranscriptUtterance) {
  return `#${sentence.index} ${sentence.startSec}-${sentence.endSec} ${sentence.speakerLabel.replace(/^Speaker\s+/i, "S")}: ${sentence.text}`;
}

export function buildClipEditorRequest(input: {
  plan: ParallelClipSelectionPlan;
  /** One proposer window's clips, in array order. */
  rawClips: ClipEditorRawClip[];
  projectTitle: string;
  sourceLanguageCode: string | null;
  clipLengthPreset: ClipLengthPreset;
}): ClipEditorRequest {
  const { plan, rawClips } = input;
  if (rawClips.length > CLIP_EDITOR_MAX_CANDIDATES) throw new ClipEditorRequestTooLarge(rawClips.length);
  const sentences = plan.utterances;
  const byId = new Map(sentences.map((sentence) => [sentence.index, sentence]));
  const sorted = [...rawClips].sort((left, right) => left.clip.startSec - right.clip.startSec || left.clip.endSec - right.clip.endSec);

  const candidates: ClipEditorCandidate[] = [];
  const dropped: ClipEditorRequest["dropped"] = [];
  for (const { windowIndex, clip } of sorted) {
    const startSentence = nearestSentence(sentences, clip.startSec, "startSec").index;
    const endSentence = nearestSentence(sentences, clip.endSec, "endSec").index;
    if (startSentence > endSentence) dropped.push({ rawStartSec: clip.startSec, rawEndSec: clip.endSec, reason: "invalid_span" });
    else candidates.push({ id: candidates.length + 1, windowIndex, seed: clip, startSentence, endSentence });
  }

  const context = new Set<number>();
  for (const candidate of candidates) {
    const from = byId.get(candidate.startSentence)!.startSec - CONTEXT_SEC;
    const to = byId.get(candidate.endSentence)!.endSec + CONTEXT_SEC;
    for (const sentence of sentences) {
      if (sentence.endSec >= from && sentence.startSec <= to) context.add(sentence.index);
    }
  }
  const shown = sentences.filter((sentence) => context.has(sentence.index));

  const candidateList = candidates
    .map(({ id, seed, startSentence, endSentence }) => {
      const start = byId.get(startSentence)!;
      const end = byId.get(endSentence)!;
      return [
        `C${id} | #${startSentence}-#${endSentence} | ${Math.round(end.endSec - start.startSec)} s | proposer scores: hook ${seed.hookStrength}, story ${seed.storyCompleteness}, emotion ${seed.emotionalIntensity}`,
        "note: " + seed.reasoning,
        "opens: " + start.text,
        "ends: " + end.text,
      ].join("\n");
    })
    .join("\n\n");

  const { minDurationSec, maxDurationSec, preferredMinDurationSec, preferredMaxDurationSec } = plan.durationPolicy;
  const preference = input.clipLengthPreset === "auto"
    ? "Choose the length the content needs."
    : `Prefer ${preferredMinDurationSec}–${preferredMaxDurationSec} seconds.`;
  const fields: Record<string, string> = {
    TITLE: input.projectTitle,
    LANGUAGE: input.sourceLanguageCode ?? "infer from transcript",
    LENGTH_POLICY: `Hard bounds ${minDurationSec}–${maxDurationSec} seconds. ${preference}`,
    CANDIDATES: candidateList,
    TRANSCRIPT: shown.map(transcriptLine).join("\n"),
  };
  // One pass, so a title or a transcript line holding `{{...}}` stays text.
  const userPrompt = CLIP_EDITOR_USER_TEMPLATE.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, key: string) => {
    if (!Object.hasOwn(fields, key)) throw new Error("Unknown editor prompt template field " + key);
    return fields[key]!;
  });

  return {
    candidates,
    contextIds: shown.map((sentence) => sentence.index),
    userPrompt,
    maxOutputTokens: Math.max(6500, 500 * candidates.length + 5000),
    dropped,
  };
}

/** What bounds a stored cut, apart from the plan's hard duration bounds. */
export interface ClipEditorStoredWindow {
  /** The full split transcript, so a processing range cannot hide the word next to a cut. */
  sourceUtterances: TranscriptUtterance[];
  processingStartSec: number | null;
  processingEndSec: number | null;
  /** The renderable source edge the Editor Document codec checks. */
  sourceEdgeSec: number | null;
  storedMaxDurationSec: number;
}

export type ClipEditorValidation =
  | { kind: "invalid"; reason: "not_json" | "invalid_envelope" | "invalid_verdicts" | "no_valid_picks" }
  | {
      kind: "valid";
      verdicts: ClipEditorVerdict[];
      clips: ClipSelectionAudit["clips"];
      /** Every rejected pick; the audit keeps the first ones. */
      rejected: ClipSelectionAudit["rejected"];
      outcome: ClipSelectionAudit["outcome"];
    };

type Rejection = { reason: ClipEditorRejectReason; durationSec?: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : null;
}

function isScore(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 100;
}

function comparableLine(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
}

type SentenceSpan = { startSentence: number; endSentence: number; payoffSentence: number };
/** Two cuts cannot both ship when they land the same payoff line, or when the lines they share are more
 * than 60% of the lines the two cover together. Only the merge applies it, against clips it already kept. */
function overlapRejection(kept: readonly SentenceSpan[], pick: SentenceSpan): "same_payoff_line" | "near_duplicate" | null {
  if (kept.some((clip) => clip.payoffSentence === pick.payoffSentence)) return "same_payoff_line";
  const nearDuplicate = kept.some((clip) => {
    const shared = Math.max(0, Math.min(clip.endSentence, pick.endSentence) - Math.max(clip.startSentence, pick.startSentence) + 1);
    const covered = Math.max(clip.endSentence, pick.endSentence) - Math.min(clip.startSentence, pick.startSentence) + 1;
    return shared / covered > NEAR_DUPLICATE_IOU;
  });
  return nearDuplicate ? "near_duplicate" : null;
}

function durationFault(durationSec: number, plan: ParallelClipSelectionPlan): Rejection | null {
  const { minDurationSec, maxDurationSec } = plan.durationPolicy;
  if (durationSec + DURATION_EPSILON_SEC >= minDurationSec && durationSec - DURATION_EPSILON_SEC <= maxDurationSec) return null;
  return { reason: "duration_out_of_bounds", durationSec: Math.round(durationSec * 100) / 100 };
}

/** The bounds a pick is stored with: clamped to the source, padded, and still holding its payoff. */
function storedBounds(
  span: { startSec: number; endSec: number },
  payoff: TranscriptUtterance,
  plan: ParallelClipSelectionPlan,
  window: ClipEditorStoredWindow,
): Rejection | { startSec: number; endSec: number } {
  const low = Math.max(0, window.processingStartSec ?? 0);
  const high = Math.min(window.processingEndSec ?? Number.POSITIVE_INFINITY, window.sourceEdgeSec ?? Number.POSITIVE_INFINITY);
  if (span.startSec < low - EDGE_CLAMP_TOLERANCE_SEC || span.endSec > high + EDGE_CLAMP_TOLERANCE_SEC) return { reason: "outside_source_window" };

  const startSec = Math.max(span.startSec, low);
  const endSec = Math.min(span.endSec, high);
  const fault = durationFault(endSec - startSec, plan);
  if (fault) return fault;

  const stored = padSentenceWindow({ utterances: window.sourceUtterances, startSec, endSec, minStartSec: low, maxEndSec: high, maxDurationSec: window.storedMaxDurationSec });
  const durationSec = stored.endSec - stored.startSec;
  if (!clipDurationWithinBounds(durationSec, false) || durationSec > window.storedMaxDurationSec + 0.001 || stored.startSec < low || stored.endSec > high) {
    return { reason: "stored_window_invalid" };
  }
  // The slicer that builds the Clip's transcript decides whether the payoff is in the cut.
  if (normalizeTranscriptSliceForClip([payoff], stored.startSec, stored.endSec).length === 0) return { reason: "outside_source_window" };
  return stored;
}

export function validateClipEditorResponse(
  content: string,
  request: ClipEditorRequest,
  plan: ParallelClipSelectionPlan,
  window: ClipEditorStoredWindow,
): ClipEditorValidation {
  let response: unknown;
  try {
    response = JSON.parse(content);
  } catch {
    return { kind: "invalid", reason: "not_json" };
  }
  if (!isRecord(response) || !Array.isArray(response.candidates) || !Array.isArray(response.clips)) return { kind: "invalid", reason: "invalid_envelope" };
  if (response.candidates.length !== request.candidates.length) return { kind: "invalid", reason: "invalid_verdicts" };
  const verdicts: ClipEditorVerdict[] = [];
  for (const [index, item] of response.candidates.entries()) {
    const verdict = clipEditorVerdictSchema.safeParse(item);
    if (!verdict.success || verdict.data.candidate_id !== index + 1) return { kind: "invalid", reason: "invalid_verdicts" };
    verdicts.push(verdict.data);
  }

  const candidates = new Map(request.candidates.map((candidate) => [candidate.id, candidate]));
  const sentences = new Map(plan.utterances.map((sentence) => [sentence.index, sentence]));
  const context = new Set(request.contextIds);
  const clips: ClipSelectionAudit["clips"] = [];
  const rejected: ClipSelectionAudit["rejected"] = [];

  const judge = (pick: unknown, position: number): Rejection | null => {
    if (!isRecord(pick)) return { reason: "invalid_item" };
    const candidate = candidates.get(pick.candidate_id as number);
    const start = pick.start_sentence as number;
    const end = pick.end_sentence as number;
    if (!candidate || !context.has(start) || !context.has(end) || start > end || end < candidate.startSentence || start > candidate.endSentence) {
      return { reason: "invalid_span" };
    }
    const payoff = pick.payoff_sentence as number;
    // Rank is the pick's place in the answer. Picks are never re-sorted by what they claim.
    if (pick.rank !== position || !Number.isInteger(payoff) || payoff < start || payoff > end) return { reason: "invalid_rank_or_payoff" };
    for (let id = start; id <= end; id++) if (!context.has(id)) return { reason: "crosses_unseen_transcript" };
    if (clips.some((clip) => clip.candidateId === candidate.id)) return { reason: "same_candidate" };
    // Overlapping alternates stay in the row: the merge dedupes them against kept clips only, so a cut
    // the floor drops never suppresses a longer alternate that shares its payoff.

    const first = sentences.get(start)!;
    const span = { startSec: first.startSec, endSec: sentences.get(end)!.endSec };
    const fault = durationFault(span.endSec - span.startSec, plan);
    if (fault) return fault;
    const title = typeof pick.title === "string" ? clampClipTitle(pick.title) : "";
    if (!title) return { reason: "empty_title" };
    const { hook_score: hookScore, completeness_score: completenessScore, moment_score: momentScore, overall_score: overallScore } = pick;
    if (!isScore(hookScore) || !isScore(completenessScore) || !isScore(momentScore) || !isScore(overallScore)) return { reason: "invalid_scores" };
    const stored = storedBounds(span, sentences.get(payoff)!, plan, window);
    if ("reason" in stored) return stored;

    const previous = clips.at(-1);
    clips.push({
      rank: clips.length + 1,
      editorRank: position,
      candidateId: candidate.id,
      startSentence: start,
      endSentence: end,
      payoffSentence: payoff,
      startSec: stored.startSec,
      endSec: stored.endSec,
      title,
      why: clampAuditText(typeof pick.why === "string" && pick.why.trim() ? pick.why : candidate.seed.reasoning),
      hookScore,
      completenessScore,
      momentScore,
      overallScore,
      hookMatchesOpening: typeof pick.hook_line === "string" && comparableLine(pick.hook_line) === comparableLine(first.text),
      scoreInversion: previous !== undefined && overallScore > previous.overallScore,
    });
    return null;
  };

  for (const [index, pick] of response.clips.entries()) {
    const rejection = judge(pick, index + 1);
    if (!rejection) continue;
    rejected.push({
      position: index + 1,
      editorRank: isRecord(pick) ? positiveInteger(pick.rank) : null,
      candidateId: isRecord(pick) ? positiveInteger(pick.candidate_id) : null,
      reason: rejection.reason,
      durationSec: rejection.durationSec ?? null,
    });
  }

  if (response.clips.length > 0 && clips.length === 0) return { kind: "invalid", reason: "no_valid_picks" };
  const outcome = clips.length === 0 ? "no_valid_cuts" : "delivered";
  return { kind: "valid", verdicts, clips, rejected, outcome };
}

/** Trims and cuts at a code point so the JSON-escaped UTF-8 form fits `AUDIT_TEXT_MAX_BYTES`. A
 * character count would not bound bytes: an escaped control character is six. */
export function clampAuditText(text: string): string {
  const encoder = new TextEncoder();
  let bytes = 0;
  let kept = "";
  for (const character of text.trim()) {
    bytes += encoder.encode(JSON.stringify(character).slice(1, -1)).byteLength;
    if (bytes > AUDIT_TEXT_MAX_BYTES) break;
    kept += character;
  }
  return kept;
}

/** The record stored in the editor result. Every verdict and accepted pick is kept; only the reject
 * list is truncated, after the picks were decided. */
export function buildSelectionAudit(input: {
  plan: ParallelClipSelectionPlan;
  request: ClipEditorRequest;
  result: Extract<ClipEditorValidation, { kind: "valid" }>;
  lengthPreset: ClipLengthPreset;
  editor: { model: string; reasoningEffort: string };
  proposer: { model: string; tokensUsed: number };
}): ClipSelectionAudit {
  const { plan, request, result, editor, proposer } = input;
  return clipSelectionAuditSchema.parse({
    version: 1,
    promptVersion: CLIP_EDITOR_PROMPT_VERSION,
    editor: { model: editor.model, reasoningEffort: editor.reasoningEffort },
    proposer: { model: proposer.model, tokensUsed: proposer.tokensUsed },
    lengthPreset: input.lengthPreset,
    minDurationSec: plan.durationPolicy.minDurationSec,
    maxDurationSec: plan.durationPolicy.maxDurationSec,
    contextSec: CONTEXT_SEC,
    delivered: result.clips.length,
    outcome: result.outcome,
    candidates: request.candidates.map(({ id, windowIndex, startSentence, endSentence, seed }) => ({
      id,
      windowIndex,
      rawStartSec: seed.startSec,
      rawEndSec: seed.endSec,
      startSentence,
      endSentence,
      title: clampClipTitle(seed.title),
      category: seed.category,
      hookStrength: seed.hookStrength,
      emotionalIntensity: seed.emotionalIntensity,
      storyCompleteness: seed.storyCompleteness,
      reasoning: clampAuditText(seed.reasoning),
    })),
    droppedCandidates: request.dropped,
    verdicts: result.verdicts.map((verdict) => ({
      candidateId: verdict.candidate_id,
      point: clampAuditText(verdict.point),
      flaw: verdict.flaw,
      duplicateOf: verdict.duplicate_of,
      score: verdict.score,
    })),
    clips: result.clips,
    rejected: result.rejected.slice(0, CLIP_EDITOR_AUDIT_REJECTED_MAX),
    rejectedTotal: result.rejected.length,
  });
}

export type ClipEditorMergeRejectReason = "same_payoff_line" | "near_duplicate" | "below_score_floor" | "over_safety_cap";
export type ClipEditorAuditClip = ClipSelectionAudit["clips"][number];
/** One editor row's stored answer. `windowIndex` is the plan window the row's proposer read, never a row slot;
 * `pass` is the selection pass the row belongs to. */
export interface ClipEditorMergeRow {
  windowIndex: number;
  pass: number;
  audit: Pick<ClipSelectionAudit, "clips">;
}
export interface ClipEditorMergedClip {
  /** Merged order, 1 first; this becomes `Clip.index` order. */
  rank: number;
  windowIndex: number;
  pass: number;
  clip: ClipEditorAuditClip;
}
export interface ClipEditorMerge {
  clips: ClipEditorMergedClip[];
  /** In merged sort order. `rank` is the clip's rank within its row. */
  rejected: Array<{ windowIndex: number; pass: number; rank: number; candidateId: number; overallScore: number; reason: ClipEditorMergeRejectReason }>;
  /** Cuts E's delivery screen removed before the merge; they are in no other list. */
  screened: number;
}

/** Whether a cut passes E's delivery screen. */
export function clipPassesDeliveryScreen(clip: Pick<ClipEditorAuditClip, "hookScore" | "completenessScore">): boolean {
  return clip.hookScore >= MIN_HOOK_SCORE && clip.completenessScore >= MIN_COMPLETENESS_SCORE;
}

/** Every pass's editor rows' accepted clips as one ranked list. E's delivery screen first removes cuts with a weak hook
 * or an incomplete arc, so they never suppress an alternate; kept cuts keep their row ranks. The rest sort by score, then
 * plan window, then the row's own rank, then pass; a clip that repeats a kept clip's payoff line or lines is dropped,
 * across passes too, since every pass reads the same sentence ids. The score floor applies once `policy.floorAfter`
 * clips are kept, and nothing past `CLIP_SELECTION_SAFETY_CAP` ships. Pure: the stored audits are its whole input. */
export function mergeEditedClips(
  rows: readonly ClipEditorMergeRow[],
  policy: ClipEditorMergePolicy = CLIP_EDITOR_MERGE_POLICY,
): ClipEditorMerge {
  let screened = 0;
  const sorted = rows
    .flatMap(({ windowIndex, pass, audit }) => audit.clips.flatMap((clip) => {
      if (clipPassesDeliveryScreen(clip)) return [{ windowIndex, pass, clip }];
      screened++;
      return [];
    }))
    .sort((left, right) => right.clip.overallScore - left.clip.overallScore || left.windowIndex - right.windowIndex || left.clip.rank - right.clip.rank
      || left.pass - right.pass);
  const kept: Array<{ windowIndex: number; pass: number; clip: ClipEditorAuditClip }> = [];
  const rejected: ClipEditorMerge["rejected"] = [];
  for (const { windowIndex, pass, clip } of sorted) {
    const reason = mergeRejection(kept.map((item) => item.clip), clip, policy);
    if (reason) rejected.push({ windowIndex, pass, rank: clip.rank, candidateId: clip.candidateId, overallScore: clip.overallScore, reason });
    else kept.push({ windowIndex, pass, clip });
  }
  return { clips: kept.map((item, index) => ({ rank: index + 1, ...item })), rejected, screened };
}

function mergeRejection(
  kept: readonly ClipEditorAuditClip[],
  clip: ClipEditorAuditClip,
  policy: ClipEditorMergePolicy,
): ClipEditorMergeRejectReason | null {
  const overlap = overlapRejection(kept, clip);
  if (overlap) return overlap;
  if (kept.length >= policy.floorAfter && clip.overallScore < policy.scoreFloor) return "below_score_floor";
  // Last, so a full list still reports why a clip would have been dropped anyway.
  if (kept.length >= CLIP_SELECTION_SAFETY_CAP) return "over_safety_cap";
  return null;
}

/** One accepted pick as a clip. `request` is the one rebuilt from the same plan and the pick's own proposer row (its
 * pass and plan window); a mismatch is a defect and throws. */
export function editedClipToDetectedClip(clip: ClipEditorAuditClip, request: ClipEditorRequest, plan: ParallelClipSelectionPlan): FinalDetectedClip {
  const candidate = request.candidates.find((item) => item.id === clip.candidateId);
  const context = new Set(request.contextIds);
  if (!candidate || ![clip.startSentence, clip.endSentence, clip.payoffSentence].every((id) => context.has(id))) {
    throw new Error("Editor audit names a candidate or sentence the request does not have");
  }
  const payoff = plan.utterances.find((sentence) => sentence.index === clip.payoffSentence)!;
  const { startSec, endSec } = clip;
  const durationSec = roundSeconds(endSec - startSec);
  const transcriptSlice = normalizeTranscriptSliceForClip(plan.sourceUtterances, startSec, endSec);
  const hookText = transcriptSlice[0]?.text;
  const payoffText = normalizeTranscriptSliceForClip([payoff], startSec, endSec)[0]?.text;
  if (!hookText || !payoffText) throw new Error("Editor clip keeps no payoff text inside its bounds");
  const { seed } = candidate;
  return {
    startSec,
    endSec,
    title: clip.title,
    hookText,
    payoffText,
    reasoning: clip.why,
    category: seed.category as ClipCategory,
    platformFit: seed.platformFit,
    viralityScore: clip.overallScore,
    hookStrengthScore: clip.hookScore,
    storyCompletenessScore: clip.completenessScore,
    // The editor does not score emotion; this stays the proposer's score of the seed.
    emotionalIntensityScore: Math.min(100, Math.max(1, seed.emotionalIntensity)),
    pacingScore: computePacingScore(transcriptSlice, durationSec),
    durationOptimalityScore: computeDurationOptimality(durationSec, plan.durationPolicy),
    tiktokScore: computePlatformScore(clip.overallScore, durationSec, "tiktok"),
    youtubeScore: computePlatformScore(clip.overallScore, durationSec, "youtube"),
    instagramScore: computePlatformScore(clip.overallScore, durationSec, "instagram"),
    transcriptSlice,
    // Cue times count from the clip start, which the editor may have moved off the seed's. The
    // source time is tested unrounded, so rounding never moves a cue across either edge.
    brollCues: seed.brollCues?.flatMap((cue) => {
      const sourceSec = cue.atSec + seed.startSec;
      return sourceSec >= startSec && sourceSec < endSec ? [{ ...cue, atSec: sourceSec - startSec }] : [];
    }),
    emphasisWords: seed.emphasisWords,
  };
}
