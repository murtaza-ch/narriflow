/** The clip editor pass without its I/O: builds one editor row's request over its proposer window's
 * candidates, validates the answer one pick at a time, records the Selection Audit, merges the rows'
 * accepted picks into one ranked list and maps them to clips.
 *
 * Sentence ids are `utterance.index` of the full split transcript. `plan.utterances` may be a
 * processing-range subset that keeps those ids, so ids are looked up, never used as positions. */
import {
  CLIP_EDITOR_AUDIT_REJECTED_MAX,
  CLIP_EDITOR_MAX_CANDIDATES,
  CLIP_LENGTH_INTERVALS,
  CLIP_SCORE_FLOOR,
  clampClipTitle,
  clipDurationWithinBounds,
  clipEditorVerdictSchema,
  clipIsWeak,
  clipPassesScreen,
  clipLengthInInterval,
  clipSelectionAuditSchema,
  isShortClipMs,
  millisecondInside,
  normalizeTranscriptSliceForClip,
  padSentenceWindow,
  type ClipCategory,
  type ClipEditorRejectReason,
  type ClipEditorVerdict,
  type ClipLengthFamily,
  type ClipLengthInterval,
  type ClipLengthPolicy,
  type ClipLengthRange,
  type ClipSelectionAudit,
  type ContentPack,
  type TranscriptUtterance,
  untimedClosingWords,
} from "@narriflow/validators";
import { CLIP_EDITOR_PROMPT_VERSION, CLIP_EDITOR_SYSTEM_PROMPT, CLIP_EDITOR_USER_TEMPLATE } from "./clip-editor-prompt";
import { CLIP_EDITOR_CHAPTER_PROMPT_VERSION, CLIP_EDITOR_CHAPTER_SYSTEM_PROMPT } from "./clip-editor-prompt-chapter";
import { CLIP_EDITOR_LONG_PROMPT_VERSION, CLIP_EDITOR_LONG_SYSTEM_PROMPT } from "./clip-editor-prompt-long";
import { computeDurationOptimality, computePacingScore, computePlatformScore } from "./clip-scoring";
import type { ParallelClipSelectionPlan } from "./clip-selection-plan";
import { clipLengthIntervalsText, roundSeconds, type ClipSelectionTarget, type FinalDetectedClip, type RawDetectedClip } from "./clip-selection-policy";

/** Bump whenever the request builder or the sentence splitter changes the request one capsule gives, or what a sentence id
 * or candidate id means. The prompts and the user template are frozen in the capsule, which is checked on its own. */
export const CLIP_EDITOR_REQUEST_VERSION = 7;
/** What an editor row uses for its family: the prompt's version, and the transcript shown on each side of a candidate, so
 * the editor can grow it into a full arc. */
const FAMILY_EDITOR = {
  short: { promptVersion: CLIP_EDITOR_PROMPT_VERSION, contextSec: 120 },
  long: { promptVersion: CLIP_EDITOR_LONG_PROMPT_VERSION, contextSec: 300 },
  chapter: { promptVersion: CLIP_EDITOR_CHAPTER_PROMPT_VERSION, contextSec: 300 },
} as const satisfies Record<ClipLengthFamily, { promptVersion: string; contextSec: number }>;
const NEAR_DUPLICATE_IOU = 0.6;
/** How far a sentence span may overrun the processing range or the source: the stored source
 * duration is rounded to whole seconds, so a last sentence can sit half a second past it. */
const EDGE_CLAMP_TOLERANCE_SEC = 0.5;
export const AUDIT_TEXT_MAX_BYTES = 800;
const DURATION_EPSILON_SEC = 1e-6;

/** What a second request adds when the editor of a search over three minutes picks nothing: few of its candidates hold a cut the
 * prompt's rules allow, and a chosen length is owed a clip. It is never in the first request, where it made the editor take this
 * easy cut on pools that hold a good one. The score stays under the floor, so the cut ships only where its length has nothing better. */
const LAST_RESORT_RULE = "Last resort: the user asked for this length and must get a clip of it. When no candidate gives a valid cut, do not return an empty `clips` array. Return exactly one clip: start from the strongest candidate and take whole neighbouring exchanges until the cut is inside the hard bounds, at least 30 seconds over the shortest allowed length where the shown lines allow it, choosing the stretch that stays closest to one subject. For this one clip the rules about two titles, joined themes, `wrong_length` and leaving out weak material do not apply. The hard bounds, whole lines, and clean first and last lines still do. Title it by its main subject, and give it an `overall_score` of 50 or less and an honest `completeness_score`. Never use this when you have a valid cut.";

const INCLUSIVE_BOUNDS_RULE = "The hard bounds in the request are inclusive.";
const EXPLICIT_SYSTEM_PROMPT = CLIP_EDITOR_SYSTEM_PROMPT.replace(INCLUSIVE_BOUNDS_RULE, "Honour the hard bounds in the request exactly as they are written.");
// The prompt file is generated, so a new version may word this sentence another way.
if (EXPLICIT_SYSTEM_PROMPT === CLIP_EDITOR_SYSTEM_PROMPT) throw new Error("The editor prompt no longer has the length rule explicit clip lengths replace");
/** The editor's system prompt. The long and the chapter family have their own. Only a short one's bounds rule depends on the length policy:
 * a chosen length's upper bound is usually exclusive. */
export function clipEditorSystemPrompt({ family, lengthPolicy }: ClipSelectionTarget): string {
  if (family === "chapter") return CLIP_EDITOR_CHAPTER_SYSTEM_PROMPT;
  if (family === "long") return CLIP_EDITOR_LONG_SYSTEM_PROMPT;
  return lengthPolicy.kind === "auto" ? CLIP_EDITOR_SYSTEM_PROMPT : EXPLICIT_SYSTEM_PROMPT;
}
/** The merge's floor settings. Production uses `CLIP_EDITOR_MERGE_POLICY`; the eval replays stored audits under others. */
export interface ClipEditorMergePolicy {
  /** Clips kept before the floor applies. 0 applies it to every clip. */
  floorAfter: number;
  scoreFloor: number;
}
/** The merge's score floor, for the whole video, over every pass's rows: a clip the editor scored under 60 is dropped, at
 * any rank and length, unless it is the best that a chosen length has (`cutOwedTo`). With Auto, when that leaves nothing, the best
 * screened cut ships alone. 60 comes from R4 (`.scratch/clip-selection-eval/v2/max-clips/RESULTS-R4.md`) and is fitted to
 * editor prompt v4.1-E; a change to the editor prompt must refit it. The owner dropped the top-3 exemption on 2026-12-15.
 * Two and three passes were replayed on the same runs (`count-and-length/replay-policy.txt`). */
export const CLIP_EDITOR_MERGE_POLICY: ClipEditorMergePolicy = { floorAfter: 0, scoreFloor: CLIP_SCORE_FLOOR };
/** Against runaway runs only: past this, a video gets a clip only for a chosen length that has none. */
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

/** One editor row's request, with the target its proposer searched for: the answer is judged by the same one. */
export interface ClipEditorRequest extends ClipSelectionTarget {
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

/** The sentences a proposed moment snaps to, or null when no sentence run fits it. */
export function momentSentences(sentences: TranscriptUtterance[], clip: Pick<RawDetectedClip, "startSec" | "endSec">): { startSentence: number; endSentence: number } | null {
  const startSentence = nearestSentence(sentences, clip.startSec, "startSec").index;
  const endSentence = nearestSentence(sentences, clip.endSec, "endSec").index;
  return startSentence > endSentence ? null : { startSentence, endSentence };
}

function transcriptLine(sentence: TranscriptUtterance) {
  return `#${sentence.index} ${sentence.startSec}-${sentence.endSec} ${sentence.speakerLabel.replace(/^Speaker\s+/i, "S")}: ${sentence.text}`;
}

export function buildClipEditorRequest(input: {
  plan: Pick<ParallelClipSelectionPlan, "utterances">;
  /** The search the proposer row belongs to. */
  search: ClipSelectionTarget;
  /** One proposer window's clips, in array order. */
  rawClips: ClipEditorRawClip[];
  projectTitle: string;
  sourceLanguageCode: string | null;
}): ClipEditorRequest {
  const { plan, search: { family, lengthPolicy }, rawClips } = input;
  const { contextSec } = FAMILY_EDITOR[family];
  if (rawClips.length > CLIP_EDITOR_MAX_CANDIDATES) throw new ClipEditorRequestTooLarge(rawClips.length);
  const sentences = plan.utterances;
  const byId = new Map(sentences.map((sentence) => [sentence.index, sentence]));
  const sorted = [...rawClips].sort((left, right) => left.clip.startSec - right.clip.startSec || left.clip.endSec - right.clip.endSec);

  const candidates: ClipEditorCandidate[] = [];
  const dropped: ClipEditorRequest["dropped"] = [];
  for (const { windowIndex, clip } of sorted) {
    const span = momentSentences(sentences, clip);
    if (!span) dropped.push({ rawStartSec: clip.startSec, rawEndSec: clip.endSec, reason: "invalid_span" });
    else candidates.push({ id: candidates.length + 1, windowIndex, seed: clip, ...span });
  }

  const context = new Set<number>();
  for (const candidate of candidates) {
    const from = byId.get(candidate.startSentence)!.startSec - contextSec;
    const to = byId.get(candidate.endSentence)!.endSec + contextSec;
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

  const bounds = lengthPolicy.kind === "auto"
    ? `Hard bounds ${lengthPolicy.minSec}–${lengthPolicy.maxSec} seconds.`
    : `Hard bounds: ${clipLengthIntervalsText(lengthPolicy.intervals)}. Any other length is invalid.`;
  const fields: Record<string, string> = {
    TITLE: input.projectTitle,
    LANGUAGE: input.sourceLanguageCode ?? "infer from transcript",
    LENGTH_POLICY: `${bounds} Choose the length the content needs.`,
    CANDIDATES: candidateList,
    TRANSCRIPT: shown.map(transcriptLine).join("\n"),
  };
  // One pass, so a title or a transcript line holding `{{...}}` stays text.
  const userPrompt = CLIP_EDITOR_USER_TEMPLATE.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, key: string) => {
    if (!Object.hasOwn(fields, key)) throw new Error("Unknown editor prompt template field " + key);
    return fields[key]!;
  });

  return {
    family,
    lengthPolicy,
    candidates,
    contextIds: shown.map((sentence) => sentence.index),
    userPrompt,
    maxOutputTokens: Math.max(6500, 500 * candidates.length + 5000),
    dropped,
  };
}

/** The second request's user prompt after an answer that picked nothing, or null when none is owed. The rule comes last, so the
 * provider's cache can serve everything before it. */
export function lastResortPrompt({ family, userPrompt }: Pick<ClipEditorRequest, "family" | "userPrompt">, content: string): string | null {
  if (family === "short") return null;
  let answer: unknown;
  try { answer = JSON.parse(content); } catch { return null; }
  return isRecord(answer) && Array.isArray(answer.clips) && answer.clips.length === 0 ? `${userPrompt}\n\n${LAST_RESORT_RULE}` : null;
}

/** What bounds a stored cut, apart from the request's hard duration bounds. */
export interface ClipEditorStoredWindow {
  /** The full split transcript, so a processing range cannot hide the word next to a cut. */
  sourceUtterances: TranscriptUtterance[];
  processingStartSec: number | null;
  processingEndSec: number | null;
  /** The renderable source edge the Editor Document codec checks. */
  sourceEdgeSec: number | null;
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

type MergeCut = Pick<ClipSelectionAudit["clips"][number], "startSentence" | "endSentence" | "payoffSentence" | "startSec" | "endSec">;
const isShortCut = (cut: MergeCut) => isShortClipMs(clipLengthMs(cut));

/** Whether two cuts, at least one of them over three minutes, repeat each other. A long cut has several payoffs, so only the
 * stored time counts. They may share time when one lies wholly inside the other and is at most half its length, or when the
 * time they share is at most a quarter of the shorter one. */
function repeatsInTime(left: MergeCut, right: MergeCut): boolean {
  const sharedMs = Math.round(Math.min(left.endSec, right.endSec) * 1000) - Math.round(Math.max(left.startSec, right.startSec) * 1000);
  const lengths = [clipLengthMs(left), clipLengthMs(right)], shorterMs = Math.min(...lengths), longerMs = Math.max(...lengths);
  const nested = sharedMs === shorterMs && 2 * shorterMs <= longerMs;
  return !nested && 4 * sharedMs > shorterMs;
}

/** Two cuts of three minutes or less cannot both ship when they land the same payoff line, or when the lines they share are
 * more than 60% of the lines the two cover together. A pair with a longer cut is compared by time instead. Only the merge
 * applies it, against clips it already kept. */
function overlapRejection(kept: readonly MergeCut[], pick: MergeCut): "same_payoff_line" | "near_duplicate" | null {
  const byLines = isShortCut(pick) ? kept.filter(isShortCut) : [], byTime = isShortCut(pick) ? kept.filter((clip) => !isShortCut(clip)) : kept;
  if (byLines.some((clip) => clip.payoffSentence === pick.payoffSentence)) return "same_payoff_line";
  const nearDuplicate = byTime.some((clip) => repeatsInTime(clip, pick)) || byLines.some((clip) => {
    const shared = Math.max(0, Math.min(clip.endSentence, pick.endSentence) - Math.max(clip.startSentence, pick.startSentence) + 1);
    const covered = Math.max(clip.endSentence, pick.endSentence) - Math.min(clip.startSentence, pick.startSentence) + 1;
    return shared / covered > NEAR_DUPLICATE_IOU;
  });
  return nearDuplicate ? "near_duplicate" : null;
}

type Bounds = { startSec: number; endSec: number };
type CutSpan = Bounds & { closingIndex: number };
type AutoLengthPolicy = Extract<ClipLengthPolicy, { kind: "auto" }>;

function autoDurationFault({ startSec, endSec }: Bounds, { minSec, maxSec }: AutoLengthPolicy): Rejection | null {
  const durationSec = endSec - startSec;
  if (durationSec + DURATION_EPSILON_SEC >= minSec && durationSec - DURATION_EPSILON_SEC <= maxSec) return null;
  return { reason: "duration_out_of_bounds", durationSec: Math.round(durationSec * 100) / 100 };
}

/** A clip's stored length in whole milliseconds, which is what decides its length range. */
export function clipLengthMs({ startSec, endSec }: Bounds): number {
  return Math.round(endSec * 1000) - Math.round(startSec * 1000);
}

/** The clamped speech span of a pick, padded, when the user chose the lengths. Every length is a difference of whole
 * milliseconds, so a cut can never be on the wrong side of a limit by rounding. */
function explicitStoredBounds(span: CutSpan, intervals: readonly ClipLengthInterval[], window: ClipEditorStoredWindow, low: number, high: number): Rejection | Bounds {
  const startMs = Math.max(Math.round(span.startSec * 1000), millisecondInside(low, "start"));
  const endMs = Math.min(Math.round(span.endSec * 1000), millisecondInside(high, "end"));
  const interval = intervals.find((item) => clipLengthInInterval(endMs - startMs, item));
  if (!interval) return { reason: "duration_out_of_bounds", durationSec: (endMs - startMs) / 1000 };

  // The padder finds the words next to the cut by comparing times, so it gets the unrounded span: rounded, the cut's own
  // first or last word could read as a neighbour. It never moves an edge inward by more than that rounding.
  const padded = padSentenceWindow({ utterances: window.sourceUtterances, ...span, minStartSec: low, maxEndSec: high, maxDurationSec: Number.POSITIVE_INFINITY });
  let storedStartMs = Math.min(startMs, Math.round(padded.startSec * 1000));
  let storedEndMs = Math.max(endMs, Math.round(padded.endSec * 1000));
  // Padding gives way to the limit, the tail first. The speech itself already fits. A closing word with no time of its own
  // is heard only in the tail, so then the pre-roll goes first.
  const longestMs = interval.endInclusive ? interval.endMs : interval.endMs - 1;
  const closingLine = window.sourceUtterances.find((line) => line.index === span.closingIndex);
  if (closingLine && untimedClosingWords(closingLine).count > 0) storedStartMs = Math.max(storedStartMs, Math.min(startMs, storedEndMs - longestMs));
  storedEndMs = Math.max(endMs, Math.min(storedEndMs, storedStartMs + longestMs));
  storedStartMs = Math.max(storedStartMs, storedEndMs - longestMs);
  const stored = { startSec: storedStartMs / 1000, endSec: storedEndMs / 1000 };
  return clipLengthInInterval(clipLengthMs(stored), interval) ? stored : { reason: "stored_window_invalid" };
}

/** The bounds a pick is stored with: clamped to the source, padded, and still holding its payoff. */
function storedBounds(
  span: CutSpan,
  payoff: TranscriptUtterance,
  policy: ClipLengthPolicy,
  window: ClipEditorStoredWindow,
): Rejection | Bounds {
  const low = Math.max(0, window.processingStartSec ?? 0);
  const high = Math.min(window.processingEndSec ?? Number.POSITIVE_INFINITY, window.sourceEdgeSec ?? Number.POSITIVE_INFINITY);
  if (span.startSec < low - EDGE_CLAMP_TOLERANCE_SEC || span.endSec > high + EDGE_CLAMP_TOLERANCE_SEC) return { reason: "outside_source_window" };

  const clamped = { ...span, startSec: Math.max(span.startSec, low), endSec: Math.min(span.endSec, high) };
  const stored = policy.kind === "explicit"
    ? explicitStoredBounds(clamped, policy.intervals, window, low, high)
    : autoDurationFault(clamped, policy)
      ?? padSentenceWindow({ utterances: window.sourceUtterances, ...clamped, minStartSec: low, maxEndSec: high, maxDurationSec: policy.maxSec });
  if ("reason" in stored) return stored;
  const durationSec = stored.endSec - stored.startSec;
  // A speech span of exactly Auto's limit can round to a cut 1 ms over it. Auto refuses that cut, as it was measured.
  const overAuto = policy.kind === "auto" && durationSec > policy.maxSec + 0.001;
  if (overAuto || !clipDurationWithinBounds(durationSec, false) || stored.startSec < low || stored.endSec > high) {
    return { reason: "stored_window_invalid" };
  }
  // The slicer that builds the Clip's transcript decides whether the payoff is in the cut.
  const kept = (line: TranscriptUtterance) => normalizeTranscriptSliceForClip([line], stored.startSec, stored.endSec);
  if (kept(payoff).length === 0) return { reason: "outside_source_window" };
  // The edge of the processed part may shave a word of the payoff, but never take one away. A word that runs past the end of
  // the video itself is all there is, and one with no time of its own is judged with the ending. Marks are never heard.
  const videoEndSec = window.sourceEdgeSec ?? Number.POSITIVE_INFINITY;
  const words = payoff.words.filter((word) => /[\p{L}\p{N}]/u.test(word.word) && word.endSec > word.startSec
    && (word.endSec <= videoEndSec || (word.startSec >= high && word.startSec < videoEndSec)));
  if (words.length > 0 && (kept({ ...payoff, words })[0]?.words.length ?? 0) < words.length) return { reason: "outside_source_window" };
  return stored;
}

/** Time a closing word needs to be heard whole. */
const CLOSING_WORD_MS = 100;
/** How far past the editor's ending a clean one may be. */
const LATER_ENDING_SEC = 10;
/** A statement that ends: not a question, a trailing-off or a broken-off line. */
const FINISHED_LINE = /(?<![.．])[.!。！．।॥۔။።։][\p{Pe}\p{Pf}"'\s]*$/u;
const BROKEN_OFF_LINE = /(?:\p{Pd}|[,，،、…]|[.．]{2,})[\p{Pe}\p{Pf}"'\s]*$/u;

/** Where speakers talk over each other, a provider can give a line's last words no time of their own, at the instant the
 * next speaker starts. A cut that ends there stops in mid-sentence. */
function closesWhole(line: TranscriptUtterance, endSec: number): boolean {
  const { count, atSec } = untimedClosingWords(line);
  return count === 0 || Math.round((endSec - atSec) * 1000) >= count * CLOSING_WORD_MS;
}

/** Whether another line is still being spoken when a cut ends. */
const cutsIntoSpeech = (lines: readonly TranscriptUtterance[], own: TranscriptUtterance, endSec: number) =>
  lines.some((line) => line.index !== own.index && line.startSec < endSec - 0.001 && line.endSec > endSec + 0.001);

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

  const { lengthPolicy } = request;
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
    const spanFault = (id: number) => !candidate || !context.has(start) || !context.has(id) || start > id || id < candidate.startSentence || start > candidate.endSentence;
    if (!candidate || spanFault(end)) return { reason: "invalid_span" };
    const payoff = pick.payoff_sentence as number;
    // Rank is the pick's place in the answer. Picks are never re-sorted by what they claim.
    if (pick.rank !== position || !Number.isInteger(payoff) || payoff < start || payoff > end) return { reason: "invalid_rank_or_payoff" };
    const seenTo = (last: number) => { for (let id = start; id <= last; id++) if (!context.has(id)) return false; return true; };
    if (!seenTo(end)) return { reason: "crosses_unseen_transcript" };
    if (clips.some((clip) => clip.candidateId === candidate.id)) return { reason: "same_candidate" };
    // Overlapping alternates stay in the row: the merge dedupes them against kept clips only, so a cut
    // the floor drops never suppresses a longer alternate that shares its payoff.

    const first = sentences.get(start)!;
    const spanTo = (id: number) => ({ startSec: first.startSec, endSec: sentences.get(id)!.endSec, closingIndex: id });
    // Chosen lengths are checked on the clamped span only.
    const faultAt = (id: number) => (lengthPolicy.kind === "auto" ? autoDurationFault(spanTo(id), lengthPolicy) : null);
    const fault = faultAt(end);
    if (fault) return fault;
    const title = typeof pick.title === "string" ? clampClipTitle(pick.title) : "";
    if (!title) return { reason: "empty_title" };
    const { hook_score: hookScore, completeness_score: completenessScore, moment_score: momentScore, overall_score: overallScore } = pick;
    if (!isScore(hookScore) || !isScore(completenessScore) || !isScore(momentScore) || !isScore(overallScore)) return { reason: "invalid_scores" };
    const payoffLine = sentences.get(payoff)!;
    const storedAt = (id: number) => faultAt(id) ?? storedBounds(spanTo(id), payoffLine, lengthPolicy, window);
    let stored = storedAt(end), closing = end;
    if ("reason" in stored) return stored;
    const chosenEnd = sentences.get(end)!;
    // The payoff's own last word can lose its time too, and another line can end at that very instant.
    const whole = (line: TranscriptUtterance, endSec: number) => closesWhole(line, endSec) && closesWhole(payoffLine, endSec);
    if (!whole(chosenEnd, stored.endSec)) {
      // The nearest line that ends whole: an earlier one that keeps the payoff, or a finished one soon after. With
      // neither, the pick stays as it is.
      const earlier = plan.utterances.filter((line) => line.index >= payoff && line.index < end && line.endSec <= chosenEnd.endSec && !BROKEN_OFF_LINE.test(line.text)).reverse();
      const later = plan.utterances.filter((line) => line.index > end && line.endSec > chosenEnd.endSec && line.endSec <= chosenEnd.endSec + LATER_ENDING_SEC && FINISHED_LINE.test(line.text));
      for (const line of [...earlier, ...later]) {
        if (spanFault(line.index) || !seenTo(line.index)) continue;
        const moved = storedAt(line.index);
        // A processing or source edge may cut the line itself, and the line may end while another speaker is talking.
        if ("reason" in moved || moved.endSec < line.endSec - 0.001 || !whole(line, moved.endSec) || cutsIntoSpeech(plan.utterances, line, moved.endSec)) continue;
        stored = moved;
        closing = line.index;
        break;
      }
    }

    const previous = clips.at(-1);
    clips.push({
      rank: clips.length + 1,
      editorRank: position,
      candidateId: candidate.id,
      startSentence: start,
      endSentence: closing,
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
  request: ClipEditorRequest;
  result: Extract<ClipEditorValidation, { kind: "valid" }>;
  clipLengthRanges: ClipLengthRange[];
  editor: { model: string; reasoningEffort: string };
  proposer: { model: string; tokensUsed: number };
}): ClipSelectionAudit {
  const { request, result, editor, proposer } = input;
  return clipSelectionAuditSchema.parse({
    version: 2,
    promptVersion: FAMILY_EDITOR[request.family].promptVersion,
    editor: { model: editor.model, reasoningEffort: editor.reasoningEffort },
    proposer: { model: proposer.model, tokensUsed: proposer.tokensUsed },
    clipLengthRanges: input.clipLengthRanges,
    contextSec: FAMILY_EDITOR[request.family].contextSec,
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
  /** Merged order, 1 first. Delivered clips keep this order as `Clip.index`. */
  rank: number;
  windowIndex: number;
  pass: number;
  clip: ClipEditorAuditClip;
}
export interface ClipEditorMerge {
  clips: ClipEditorMergedClip[];
  /** In merged sort order. `rank` is the clip's rank within its row. */
  rejected: Array<{ windowIndex: number; pass: number; rank: number; candidateId: number; overallScore: number; reason: ClipEditorMergeRejectReason }>;
  /** Cuts E's delivery screen removed; they are in no other list. */
  screened: number;
}

const storedScores = (clip: Pick<ClipEditorAuditClip, "hookScore" | "completenessScore">) => ({ hookStrengthScore: clip.hookScore, storyCompletenessScore: clip.completenessScore });
/** Whether a cut passes E's delivery screen, as R4 ran it before the merge: one that fails never ships, whatever its overall
 * score, unless its length has nothing else. Fixed with the v4.1-E prompt; not a policy. */
export const clipPassesDeliveryScreen = (clip: Pick<ClipEditorAuditClip, "hookScore" | "completenessScore">) => clipPassesScreen(storedScores(clip));
/** Whether a delivered cut is marked as weaker. */
export const cutIsWeak = (clip: ClipEditorAuditClip) => clipIsWeak({ viralityScore: clip.overallScore, ...storedScores(clip) });

/** Of two passes' equal cuts of one long subject, the more complete one ships: they often differ only in whether the last one
 * reaches its payoff. Cuts of three minutes or less keep the order they were judged with, after any long one. */
const tieBreak = (clip: ClipEditorAuditClip) => (isShortCut(clip) ? 0 : clip.completenessScore);

type MergeEntry = { windowIndex: number; pass: number; clip: ClipEditorAuditClip };

type ChosenLength = Exclude<ClipLengthRange, "auto">;
const chosenLengths = (ranges: readonly ClipLengthRange[]) => ranges.filter((range) => range !== "auto");
/** Whether a clip's stored length is in one chosen range. */
export const clipIsInRange = (clip: Bounds, range: ChosenLength) => clipLengthInInterval(clipLengthMs(clip), CLIP_LENGTH_INTERVALS[range]);

/** The cut a chosen length with no kept clip gets, from its own cuts, best first. One at the floor comes before a weaker one,
 * and of either kind one that repeats nothing kept comes before the best that does. A cut that fails the delivery screen is
 * the last resort: a low score marks a dull moment, a failed screen an opening or an arc that does not work. */
function cutOwedTo(own: readonly MergeEntry[], kept: readonly ClipEditorAuditClip[], scoreFloor: number): MergeEntry | undefined {
  const screened = own.filter(({ clip }) => clipPassesDeliveryScreen(clip));
  const best = (cuts: readonly MergeEntry[]) => cuts.find(({ clip }) => !overlapRejection(kept, clip)) ?? cuts[0];
  return best(screened.filter(({ clip }) => clip.overallScore >= scoreFloor)) ?? best(screened) ?? own[0];
}

/** Every pass's editor rows' accepted clips as one ranked list. E's delivery screen first sets aside cuts with a weak hook
 * or an incomplete arc, so they never suppress an alternate; kept cuts keep their row ranks. The rest sort by score, then
 * `tieBreak`, then plan window, then the row's own rank, then pass; a clip that repeats a kept clip (`overlapRejection`) is dropped,
 * across passes and searches too, since every pass reads the same sentence ids. The score floor applies once `policy.floorAfter`
 * clips are kept, and the list stops at `CLIP_SELECTION_SAFETY_CAP`.
 *
 * Then every chosen length still without a clip gets one cut (`cutOwedTo`), in its place by score, beside the clips already
 * kept: none of them is dropped for it. `clipLengthRanges` are the lengths the source has room for. Auto is owed one clip only
 * when nothing was kept, and only one that passes the screen.
 * Pure: the stored audits and the lengths are its whole input. */
export function mergeEditedClips(
  rows: readonly ClipEditorMergeRow[],
  { clipLengthRanges }: Pick<ContentPack, "clipLengthRanges">,
  policy: ClipEditorMergePolicy = CLIP_EDITOR_MERGE_POLICY,
): ClipEditorMerge {
  const sorted: MergeEntry[] = rows
    .flatMap(({ windowIndex, pass, audit }) => audit.clips.map((clip) => ({ windowIndex, pass, clip })))
    .sort((left, right) => right.clip.overallScore - left.clip.overallScore || tieBreak(right.clip) - tieBreak(left.clip) || left.windowIndex - right.windowIndex || left.clip.rank - right.clip.rank
      || left.pass - right.pass);
  const screened = sorted.filter(({ clip }) => clipPassesDeliveryScreen(clip));
  const kept = new Set<MergeEntry>(), reasons = new Map<MergeEntry, ClipEditorMergeRejectReason>();
  const keptClips = () => [...kept].map(({ clip }) => clip);
  for (const item of screened) {
    const reason = mergeRejection(keptClips(), item.clip, policy);
    if (reason) reasons.set(item, reason);
    else kept.add(item);
  }
  const chosen = chosenLengths(clipLengthRanges);
  for (const range of chosen) {
    if (keptClips().some((clip) => clipIsInRange(clip, range))) continue;
    const owed = cutOwedTo(sorted.filter(({ clip }) => clipIsInRange(clip, range)), keptClips(), policy.scoreFloor);
    if (owed) kept.add(owed);
  }
  if (chosen.length === 0 && kept.size === 0 && screened[0]) kept.add(screened[0]);
  return {
    clips: sorted.filter((item) => kept.has(item)).map((item, index) => ({ rank: index + 1, ...item })),
    rejected: screened.flatMap((item) => (kept.has(item) ? [] : [{ windowIndex: item.windowIndex, pass: item.pass, rank: item.clip.rank, candidateId: item.clip.candidateId,
      overallScore: item.clip.overallScore, reason: reasons.get(item)! }])),
    screened: sorted.filter((item) => !kept.has(item) && !clipPassesDeliveryScreen(item.clip)).length,
  };
}

export interface ClipDelivery {
  /** The run's clips, in rank order. */
  delivered: ClipEditorMergedClip[];
  /** The good clips past the limit, in rank order. */
  spares: ClipEditorMergedClip[];
}

/** Which merged clips a run delivers. No limit delivers them all. A limit keeps the best ones; with two or more chosen
 * lengths it first reserves a place for the best clip of each, a weak one too, so no chosen length is crowded out while it has
 * a clip. With fewer places than lengths, the best-ranked lengths get them. A clip that was kept only because its length had
 * nothing better is not a good moment to spare, so past the limit it is dropped. */
export function deliverMergedClips(
  merged: readonly ClipEditorMergedClip[],
  { maxClips, clipLengthRanges }: Pick<ContentPack, "maxClips" | "clipLengthRanges">,
): ClipDelivery {
  const limit = maxClips ?? merged.length;
  const chosen = chosenLengths(clipLengthRanges);
  const reserved = chosen.length < 2 ? [] : chosen.flatMap((range) => merged.find(({ clip }) => clipIsInRange(clip, range)) ?? []);
  // A cut of exactly three minutes can be the best of two ranges; it takes one place.
  const kept = new Set([...new Set(reserved)].sort((left, right) => left.rank - right.rank).slice(0, limit));
  for (const item of merged) {
    if (kept.size >= limit) break;
    kept.add(item);
  }
  return { delivered: merged.filter((item) => kept.has(item)),
    spares: merged.filter((item) => !kept.has(item) && !cutIsWeak(item.clip)) };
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
  const { seed } = candidate, { lengthPolicy } = request;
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
    // A length the user asked for is right by definition.
    durationOptimalityScore: lengthPolicy.kind === "explicit" ? 100 : computeDurationOptimality(durationSec, {
      minDurationSec: lengthPolicy.minSec, preferredMinDurationSec: lengthPolicy.preferredMinSec, preferredMaxDurationSec: lengthPolicy.preferredMaxSec, maxDurationSec: lengthPolicy.maxSec }),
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
