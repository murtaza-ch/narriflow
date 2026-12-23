import { z } from "zod";
import type { ClipWindow } from "./edit-ranges";
import {
  AI_CLEANUP_KINDS,
  cleanupTokenKey,
  cleanupWordsText,
  type AiCleanupItem,
  type AiCleanupKind,
  type AiSpeechCleanupOptions,
  type CleanupWord,
} from "./speech-cleanup";

// AI cleanup contract (plan C1/C2), ported from the measured prototype
// `.scratch/cleanup-vs-opus/ai/contract.ts` (prompt v2; gpt-6.1-terra low:
// 96.9% precision on 62 clips in 10 languages). One call per clip returns
// every removal tagged by kind; levels filter by kind in code. Transcript text
// is untrusted data: it is sanitized, capped, and every model answer passes
// the guards below before anything is cut.

export const SPEECH_CLEANUP_AI_SYSTEM_PROMPT = `You clean up spoken transcripts for short social video clips. Pick words to delete so the clip sounds tight and fluent while every meaning, fact, joke, emphasis and answer stays. The transcript can be in any language: judge it as a native speaker of that language.

Each word has an id like [12]. Lines start with the speaker (S1, S2). ⟨0.8s⟩ marks a pause. Languages written without spaces (Japanese, Chinese, Thai) may have one character per id: cover the whole word.

Kinds you may delete:
- hesitation: non-lexical sounds and their equivalent in the language (um, uh, er, hmm; Hindi अ/उम; Japanese えー/あの/えっと when they are hesitation; Spanish eh/este as hesitation; French euh; German äh/ähm; Portuguese é/hã as hesitation; Arabic/Urdu ممم or يعني only as hesitation).
- discourse_filler: words used only as filler that carry no meaning here (like, you know, I mean, basically, actually). Delete only if the sentence stays grammatical and means the same. Keep "I mean" / "you know" when they open an answer or introduce a clarification. Keep "so" / "and so" when they link a conclusion or start a new point. Keep "like" when it means "about" (before a number or amount) or introduces a quote or reaction ("I was like...").
- repeat: an unintended immediate repeat of a word or short phrase ("I I think", "the, the"). Delete the first copy. Never delete deliberate emphasis or idioms ("very, very", "no, no", "sorry, sorry", "खत्म, खत्म"), or a phrase repeated as its own sentence for effect.
- false_start: words the speaker abandons, including cut-off partial words ("br-", "we went to the-- we drove to the store": delete "we went to the--"). Delete only the abandoned words; the restart stays.
- bad_take: an earlier attempt at a sentence that the same speaker says again in full, better, later in this transcript. Delete only the earlier attempt; the later version must stay. Never treat a refrain, a list, a quote repeated for effect, or a summary as a bad take.

When a filler sits between two copies of the same word ("for, you know, for"), delete the first copy with the filler so no doubled word is left.

Never delete: content words that change meaning, negations, numbers, names, punchlines, or a reply to a question (a short turn like "Yeah." or "Sort of." that answers someone is content). Never delete a whole speaker turn. When unsure, keep.

Each removal is one contiguous range of word ids (from..to, inclusive) inside one speaker line; "text" repeats those words exactly. Return an empty list if nothing should be deleted.`;

/** The strict JSON schema sent with the request (OpenAI structured output). */
export const SPEECH_CLEANUP_AI_RESPONSE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["removals"],
  properties: {
    removals: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "from", "to", "text"],
        properties: {
          kind: { type: "string", enum: [...AI_CLEANUP_KINDS] },
          from: { type: "integer" },
          to: { type: "integer" },
          text: { type: "string" },
        },
      },
    },
  },
} as const;

/** One removal as the model returns it (an unknown kind drops only that item). */
export interface AiRemoval {
  kind: string;
  from: number;
  to: number;
  text: string;
}

/** Parses the model's JSON. Item-level problems (bounds, text) are the
 *  guards' business; only the envelope must be right. */
export const aiCleanupResponseSchema = z.object({
  removals: z.array(z.object({ kind: z.string(), from: z.number(), to: z.number(), text: z.string() })).max(2_000),
});

/** The rendered transcript must fit this many UTF-8 bytes. A clip of a few
 *  minutes renders to about 10 kB; larger is not a short clip. */
export const SPEECH_CLEANUP_AI_MAX_INPUT_BYTES = 60_000;
/** Pauses at least this long are shown to the model. */
const PAUSE_MARK_SEC = 0.3;

/** Word text as data: no control characters (no new lines or fake speaker
 *  lines), no id-like `[12]` and no pause marks. */
export function sanitizeAiWordText(text: string): string {
  return text.replace(/\p{Cc}/gu, " ").replace(/\[\s*\d+\s*\]/gu, "").replace(/[⟨⟩]/gu, "").replace(/\s+/gu, " ").trim();
}

/** Ids, speaker lines and pause marks, one line per speaker turn. */
export function renderAiTranscript(words: readonly CleanupWord[]): string {
  const lines: string[] = [];
  let line = "";
  let turn = -1;
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (word.turn !== turn) {
      if (line) lines.push(line);
      turn = word.turn;
      line = `S${word.speaker + 1}:`;
    } else {
      const gap = word.startSec - words[i - 1]!.endSec;
      if (gap >= PAUSE_MARK_SEC) line += ` ⟨${gap.toFixed(1)}s⟩`;
    }
    line += ` [${word.id}]${sanitizeAiWordText(word.text)}`;
  }
  if (line) lines.push(line);
  return lines.join("\n");
}

/** The user message for one clip, or `too_long` past the byte cap. */
export function buildAiCleanupUserMessage(
  languageCode: string | null,
  words: readonly CleanupWord[],
): { ok: true; message: string } | { ok: false; reason: "too_long" } {
  const message = `Language: ${sanitizeAiWordText(languageCode ?? "unknown")}\n\n${renderAiTranscript(words)}`;
  if (new TextEncoder().encode(message).length > SPEECH_CLEANUP_AI_MAX_INPUT_BYTES) return { ok: false, reason: "too_long" };
  return { ok: true, message };
}

export type AiGuardDropReason =
  | "kind"
  | "bounds"
  | "cross_turn"
  | "text_mismatch"
  | "overlap_speaker"
  | "false_start_shape"
  | "emphatic_repeat"
  | "repeat_shape"
  | "bad_take_shape"
  | "kind_conflict"
  | "whole_turn"
  | "over_limit";

export interface AiGuardResult {
  accepted: AiCleanupItem[];
  dropped: { removal: AiRemoval; reason: AiGuardDropReason }[];
  /** More than 30% of the words or of the clip's duration: the whole AI
   *  result is rejected and the clip falls back to Rule-based cleanup. */
  rejectedAll: boolean;
}

/** Share of words, and of clip duration, above which the AI result is rejected. */
export const SPEECH_CLEANUP_AI_MAX_REMOVED_SHARE = 0.3;
/** A bad take never starts in the clip's opening seconds (the hook). */
export const BAD_TAKE_HOOK_SEC = 4;
const FALSE_START_MAX_WORDS = 12;
const FALSE_START_PAUSE_SEC = 0.25;
const BAD_TAKE_MIN_WORDS = 4;
const BAD_TAKE_MIN_SHARE = 0.8;
const BAD_TAKE_WITHIN_SEC = 30;
/** A repeat's copy starts within this many seconds of the removed copy (the
 *  longest gap in the 62 measured clips was 0.8 s). */
const REPEAT_MAX_GAP_SEC = 1.5;
const BREAK = /(-|–|—|…|\.\.\.|,|、|，|،)$/u;
/** A word broken off mid-way ("bri-"): the only removed word whose copy may be longer. */
const CUT_OFF = /(-|–|—|…|\.\.\.)$/u;
const SENTENCE_END = /[.!?।。！？؟]$/u;

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const wordToken = (word: CleanupWord) => cleanupTokenKey(sanitizeAiWordText(word.text));

/**
 * Whether a bad take `from..to` is said again: at least 4 words, never in the
 * clip's first 4 s, and the same speaker says 80% of them again, in order,
 * within 30 s, in words `isRemoved` keeps, with every number and negation.
 * The guards ask it with the other items' words removed; the proposal and
 * finalize ask again with the clip's deletions and the chosen items, so a
 * later take someone removed never justifies cutting the only one left.
 */
export function badTakeIsSaidAgain(
  window: ClipWindow,
  words: readonly CleanupWord[],
  from: number,
  to: number,
  isRemoved: (wordId: number) => boolean,
): boolean {
  const last = words[to]!;
  const removed = range(from, to).map((i) => wordToken(words[i]!)).filter(Boolean);
  const later: string[] = [];
  for (let i = to + 1; i < words.length && later.length < removed.length * 2 && words[i]!.startSec - last.endSec < BAD_TAKE_WITHIN_SEC; i++) {
    if (!isRemoved(i) && words[i]!.speaker === last.speaker) later.push(wordToken(words[i]!));
  }
  return removed.length >= BAD_TAKE_MIN_WORDS && lcs(removed, later) / removed.length >= BAD_TAKE_MIN_SHARE &&
    words[from]!.startSec - window.startSec >= BAD_TAKE_HOOK_SEC && keepsMeaningTokens(removed, later);
}

/** The words a repeat or stutter `from..to` repeats: as many next words of
 *  the same turn as it has words with text. Cutting the repeat is right only
 *  while these stay (or another repeat in the same run removes them and its
 *  own copy stays, "I I I think"). */
export function repeatCopyIds(words: readonly CleanupWord[], from: number, to: number): number[] {
  const count = range(from, to).filter((i) => wordToken(words[i]!)).length;
  const copy: number[] = [];
  for (let i = to + 1; i < words.length && copy.length < count && words[i]!.turn === words[to]!.turn; i++) if (wordToken(words[i]!)) copy.push(i);
  return copy;
}

/**
 * Plan C2 guards, as measured, with each item judged on its own span and kind
 * (final review V2/V3). A broken item loses that item:
 * - structure: known kind, integer in-bounds ordered ids, one speaker turn,
 *   `text` matches the words;
 * - another speaker talking during the item's span drops it;
 * - false_start: at most 12 words, ends in a break mark or a 0.25 s pause,
 *   the same speaker carries on;
 * - repeat: the literally next words of the same turn, within 1.5 s, are the
 *   same tokens (the last may be longer only when the removed word is marked
 *   cut off, "bri- bring"), and no item of another kind removes them; a full
 *   sentence said twice for effect stays;
 * - bad_take: see `badTakeIsSaidAgain`, with the other items' words removed;
 * - doubled word: a cut that leaves "X <cut> X" also takes the first X;
 * - two surviving items of different kinds that partly overlap are both
 *   dropped (the model contradicts itself); one wholly inside another of a
 *   different kind gives way to the outer one; same-kind overlaps merge;
 * - a whole speaker turn goes only when every item in it is a hesitation.
 * More than 30% of the words or of the duration rejects the whole result.
 */
export function applyAiGuards(window: ClipWindow, words: readonly CleanupWord[], raw: readonly AiRemoval[]): AiGuardResult {
  const W = words;
  const dropped: AiGuardResult["dropped"] = [];
  const text = (i: number) => wordToken(W[i]!);
  const valid: AiRemoval[] = [];
  for (const r of raw) {
    if (!(AI_CLEANUP_KINDS as readonly string[]).includes(r.kind)) { dropped.push({ removal: r, reason: "kind" }); continue; }
    if (!Number.isInteger(r.from) || !Number.isInteger(r.to) || r.from < 0 || r.to >= W.length || r.from > r.to) { dropped.push({ removal: r, reason: "bounds" }); continue; }
    if (W[r.from]!.turn !== W[r.to]!.turn) { dropped.push({ removal: r, reason: "cross_turn" }); continue; }
    const actual = range(r.from, r.to).map(text).join(" ");
    if (cleanupTokenKey(actual).replace(/\s+/g, "") !== cleanupTokenKey(sanitizeAiWordText(r.text)).replace(/\s+/g, "")) { dropped.push({ removal: r, reason: "text_mismatch" }); continue; }
    const speaker = W[r.from]!.speaker;
    const startSec = W[r.from]!.startSec;
    const endSec = W[r.to]!.endSec;
    if (W.some((w) => w.speaker !== speaker && w.startSec < endSec && startSec < w.endSec)) { dropped.push({ removal: r, reason: "overlap_speaker" }); continue; }
    valid.push({ ...r });
  }
  valid.sort((a, b) => a.from - b.from || a.to - b.to);

  // Kind guards, each item alone. `alive` holds the items not dropped yet;
  // a guard that looks past other cuts (the restart, the later take) treats
  // every other live item's words as removed, the most any level removes.
  const alive = new Set(valid);
  const removedByOther = (self: AiRemoval, i: number) => [...alive].some((x) => x !== self && x.from <= i && i <= x.to);
  const drop = (r: AiRemoval, reason: AiGuardDropReason) => {
    dropped.push({ removal: r, reason });
    alive.delete(r);
  };
  // Repeats right to left: a repeat's copy may be the next repeat's removed
  // copy ("I I I think") only while that repeat survives.
  const repeats = valid.filter((r) => r.kind === "repeat").reverse();
  for (const r of repeats) {
    const last = W[r.to]!;
    const removed = range(r.from, r.to).filter((i) => text(i));
    const copy = repeatCopyIds(W, r.from, r.to);
    const gapOk = copy.length > 0 && W[copy[0]!]!.startSec - last.endSec <= REPEAT_MAX_GAP_SEC;
    const same = copy.length === removed.length && removed.every((id, j) => {
      const a = text(id);
      const b = text(copy[j]!);
      return a === b || (j === removed.length - 1 && CUT_OFF.test(W[id]!.text.trim()) && b.startsWith(a));
    });
    const witnessStays = copy.every((i) => ![...alive].some((x) => x !== r && x.kind !== "repeat" && x.from <= i && i <= x.to));
    if (!gapOk || !same || !witnessStays) drop(r, "repeat_shape");
    else if (SENTENCE_END.test(last.text.trim()) && removed.length > 1) drop(r, "emphatic_repeat");
  }
  for (const r of valid) {
    if (!alive.has(r)) continue;
    const last = W[r.to]!;
    if (r.kind === "false_start") {
      // Abandoned words: short, broken off (mark or pause), and the same speaker carries on.
      let k = r.to + 1;
      while (k < W.length && removedByOther(r, k)) k++;
      const next = W[k];
      const after = W[r.to + 1];
      const broken = BREAK.test(last.text.trim()) || (after ? after.startSec - last.endSec >= FALSE_START_PAUSE_SEC : false);
      if (!(r.to - r.from + 1 <= FALSE_START_MAX_WORDS && broken && !!next && next.speaker === last.speaker)) drop(r, "false_start_shape");
      continue;
    }
    if (r.kind === "bad_take" && !badTakeIsSaidAgain(window, W, r.from, r.to, (i) => removedByOther(r, i))) drop(r, "bad_take_shape");
  }

  // Doubled word: a cut that leaves "X <cut> X" also takes the first X, unless another item already does.
  const survivors = valid.filter((r) => alive.has(r));
  for (const r of survivors) {
    const before = W[r.from - 1];
    const after = W[r.to + 1];
    if (before && after && before.turn === W[r.from]!.turn && after.turn === W[r.to]!.turn && !survivors.some((x) => x.from <= before.id && before.id <= x.to) &&
      text(before.id) && text(before.id) === text(after.id)) {
      r.from -= 1;
    }
  }

  // Different kinds on the same words. Partly overlapping (or the very same
  // words): the model contradicts itself, so both go. One wholly inside the
  // other: the outer item passed its own guard, so it stays and takes the
  // inner one's words. Same kind: merge.
  survivors.sort((a, b) => a.from - b.from || a.to - b.to);
  const otherKind = (x: AiRemoval, y: AiRemoval) => x !== y && x.kind !== y.kind && x.from <= y.to && y.from <= x.to;
  const strictlyInside = (x: AiRemoval, y: AiRemoval) => y.from <= x.from && x.to <= y.to && (y.from < x.from || x.to < y.to);
  const conflicted = new Set(survivors.filter((x) => survivors.some((y) => otherKind(x, y) && !strictlyInside(x, y) && !strictlyInside(y, x))));
  const absorbed = new Set(survivors.filter((x) => !conflicted.has(x) && survivors.some((y) => !conflicted.has(y) && otherKind(x, y) && strictlyInside(x, y))));
  const merged: AiRemoval[] = [];
  for (const r of survivors) {
    if (conflicted.has(r)) { dropped.push({ removal: r, reason: "kind_conflict" }); continue; }
    if (absorbed.has(r)) continue;
    const last = merged.at(-1);
    if (last && r.from <= last.to) { last.to = Math.max(last.to, r.to); continue; }
    merged.push({ ...r });
  }

  // Whole-turn guard.
  const turnWords = new Map<number, number[]>();
  for (const w of W) turnWords.set(w.turn, [...(turnWords.get(w.turn) ?? []), w.id]);
  const finalIds = new Set(merged.flatMap((r) => range(r.from, r.to)));
  const turnOk: AiRemoval[] = [];
  for (const r of merged) {
    const turn = W[r.from]!.turn;
    const allGone = turnWords.get(turn)!.every((i) => finalIds.has(i));
    const turnItems = merged.filter((x) => W[x.from]!.turn === turn);
    if (allGone && !turnItems.every((x) => x.kind === "hesitation")) { dropped.push({ removal: r, reason: "whole_turn" }); continue; }
    turnOk.push(r);
  }
  const removedWords = turnOk.reduce((n, r) => n + r.to - r.from + 1, 0);
  const removedSec = turnOk.reduce((n, r) => n + Math.max(0, W[r.to]!.endSec - W[r.from]!.startSec), 0);
  const durationSec = window.endSec - window.startSec;
  if (removedWords > W.length * SPEECH_CLEANUP_AI_MAX_REMOVED_SHARE || removedSec > durationSec * SPEECH_CLEANUP_AI_MAX_REMOVED_SHARE) {
    return { accepted: [], dropped: [...dropped, ...turnOk.map((removal) => ({ removal, reason: "over_limit" as const }))], rejectedAll: true };
  }
  return {
    accepted: turnOk.map((r) => ({
      id: `ai:${r.from}-${r.to}`,
      kind: r.kind as AiCleanupKind,
      fromWordId: r.from,
      toWordId: r.to,
      startSec: W[r.from]!.startSec,
      endSec: W[r.to]!.endSec,
      text: cleanupWordsText(W.slice(r.from, r.to + 1)),
    })),
    dropped,
    rejectedAll: false,
  };
}

/** Negations per language (token keys). A take whose negation or number the
 *  later version lacks is a different statement ("revenue grew 10% in 2023",
 *  "revenue grew 20% in 2024"), not a bad take. */
const NEGATIONS: ReadonlySet<string> = new Set([
  "not", "no", "never", "dont", "didnt", "doesnt", "cant", "cannot", "wont", "isnt", "wasnt", "arent", "werent", "havent", "hasnt", "shouldnt", "wouldnt", "couldnt", "nothing", "nobody",
  "nunca", "nada", "nadie", "ni", "ne", "pas", "jamais", "rien", "personne", "nicht", "kein", "keine", "keinen", "keinem", "keiner", "nie", "niemals", "nichts",
  "não", "nao", "nem", "non", "mai", "niente", "नहीं", "नही", "न", "मत", "कभी", "نہیں", "نہ", "مت", "لا", "لم", "لن", "ليس", "ما", "tidak", "bukan", "enggak", "nggak", "gak", "tak", "belum",
]);
const isMeaningToken = (token: string) => NEGATIONS.has(token) || /\p{N}/u.test(token);

function keepsMeaningTokens(removed: readonly string[], later: readonly string[]): boolean {
  const count = (tokens: readonly string[]) => {
    const counts = new Map<string, number>();
    for (const token of tokens) if (isMeaningToken(token)) counts.set(token, (counts.get(token) ?? 0) + 1);
    return counts;
  };
  const after = count(later);
  for (const [token, n] of count(removed)) if ((after.get(token) ?? 0) < n) return false;
  return true;
}

function lcs(a: string[], b: string[]): number {
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) dp[i]![j] = a[i - 1] === b[j - 1] ? dp[i - 1]![j - 1]! + 1 : Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!);
  }
  return dp[a.length]![b.length]!;
}

const LIGHT_KINDS: ReadonlySet<AiCleanupKind> = new Set(["hesitation", "repeat"]);
const BALANCED_KINDS: ReadonlySet<AiCleanupKind> = new Set(["hesitation", "repeat", "false_start", "discourse_filler"]);

/** Whether a kind is applied at these settings: Light = hesitation + repeat,
 *  Balanced adds false starts and discourse fillers; bad takes are their own
 *  toggle. Switching is free: the analysis does not depend on it. */
export function aiKindSelected(kind: AiCleanupKind, options: Pick<AiSpeechCleanupOptions, "fillers" | "badTakes">): boolean {
  if (kind === "bad_take") return options.badTakes;
  if (options.fillers === "light") return LIGHT_KINDS.has(kind);
  if (options.fillers === "balanced") return BALANCED_KINDS.has(kind);
  return false;
}

export function aiItemsForLevel<T extends { kind: AiCleanupKind }>(items: readonly T[], options: Pick<AiSpeechCleanupOptions, "fillers" | "badTakes">): T[] {
  return items.filter((item) => aiKindSelected(item.kind, options));
}
