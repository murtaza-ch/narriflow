import { normalizeProviderLanguageCode } from "./language";
import { cleanupTokenKey, cleanupWordsText, type CleanupWord, type RuleFillerCategory } from "./speech-cleanup";

// Rule-based word cleanup (plan B2): deterministic candidates by category on
// the window's words. Static lists only: each language has its own, and a
// language without one gets no hesitation candidates rather than English's.

export interface RuleCleanupItem {
  id: string;
  category: RuleFillerCategory;
  wordIds: number[];
  startSec: number;
  endSec: number;
  text: string;
}

/**
 * Hesitation sounds per language, on lower-case letters (marks kept, so
 * Devanagari matches). Only sounds that are not words in that language:
 * - en: um, uh, er, erm (and stretched forms). Not "err" (a verb), "uh-huh",
 *   "hmm" (often a reply).
 * - es: eh, ehm, em, mm. Not "este" (this) or "e" (and).
 * - fr: euh, heu, euhm, hum. Not "eh" ("eh bien"), "bah", "ben" (discourse).
 * - de: äh, ähm, öh, öhm, ehm. Not "er" (he), "um" (around), "mhm" (a reply).
 * - pt: ahn, ãh, hã, hum, uhm. Not "um" (a/one), "é" (is), "em" (in), "uhum" (a reply).
 * - it: ehm, ehh, uhm, mm. Not "eh" (a tag question).
 * - id: em, ehm, eee, hmm. Not "eh" (a vocative) or "anu" (a noun).
 * - hi: अ, अं, उम, उम्म, उह, हम्म. Not "आ" (come) or "हम" (we).
 * - ur: امم, ممم, ہمم, آں. Not "آ" (come), "ام" or Roman Urdu "hum" (we).
 * - ar: آآ, امم, ممم. Not "ام" (or / mother) or "يعني" (a discourse word, AI only).
 * - ja: えー, えっと, えーと, あのー, あの, あー, うーん: Scribe writes Japanese
 *   one character per token, so these match a whole run between punctuation
 *   or pauses ("あの" only alone between commas, never inside a sentence).
 */
const HESITATION_FORMS: Readonly<Record<string, RegExp>> = {
  en: /^(?:u+h*m+|u+h+|er|e+r+m+)$/u,
  es: /^(?:e+h+|e+h*m+|m{2,})$/u,
  fr: /^(?:e+u+h+|h+e+u+h*|e+u+h*m+|h+u+m+)$/u,
  de: /^(?:ä+h+m*|ä+m+|ö+h+m*|ö+m+|e+h+m+)$/u,
  pt: /^(?:a+h*n+|ã+h*|h+ã+|h+u+m+|u+h+m+)$/u,
  it: /^(?:e+h*m+|e+h{2,}|u+h*m+|m{2,})$/u,
  id: /^(?:e+h*m+|e{3,}h*|h+m{2,})$/u,
  hi: /^(?:अ+ं?|उ+म+(?:्म)?|उ+ह+|हम्म+)$/u,
  ur: /^(?:ا+م{2,}|م{3,}|ہم{2,}|آ+ں)$/u,
  ar: /^(?:آ{2,}|ا{3,}|ا+م{2,}|إ+م{2,}|م{3,})$/u,
};
const JOINED_HESITATIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  ja: new Set(["えー", "えーと", "えーっと", "えっと", "ええと", "えと", "あのー", "あのう", "あの", "あー", "うーん", "んー", "そのー"]),
};
const JOINED_MAX_TOKENS = 6;
/** A pause this long ends a run of characters in a no-space language. */
const JOINED_PAUSE_SEC = 0.3;

/** Stutter: the next copy follows within this gap. */
export const STUTTER_MAX_GAP_SEC = 0.6;
const BREAK_MARK = /(?:[,\-–—…،、，]|\.\.\.)$/u;
const SENTENCE_END = /[.!?।。！？؟]$/u;

/** English words whose stutter ("I, I think", "the- the") is never meant. A
 *  repeated content word ("very, very", "no, no") is often deliberate. */
const ENGLISH_FUNCTION_WORDS: ReadonlySet<string> = new Set([
  "i", "a", "an", "the", "to", "and", "it", "its", "we", "you", "that", "is", "in", "of", "so", "but", "my", "he", "she",
  "they", "this", "there", "was", "im", "were", "are", "be", "for", "on", "at", "with", "if", "or", "as", "do", "did",
  "have", "has", "had", "what", "how", "when", "where", "why", "who", "your", "our", "their", "his", "her", "me", "us",
  "them", "him", "can", "will", "would", "just", "like", "from", "by", "then", "than",
]);
const KIND_OF_DETERMINERS: ReadonlySet<string> = new Set([
  "a", "an", "the", "this", "that", "these", "those", "what", "which", "some", "any", "every", "one", "same", "different",
  "other", "no", "each", "of", "my", "your", "his", "her", "our", "their", "its", "all", "whatever", "certain", "right", "wrong",
]);
const YOU_KNOW_ASKERS: ReadonlySet<string> = new Set(["do", "did", "dont", "didnt", "if", "as", "would", "wouldnt", "could", "you", "doyou"]);
const NUMBER_WORD = /^(?:\d.*|one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|hundred|thousand|million|billion|half|a)$/u;

function languageKey(languageCode: string | null | undefined): string | null {
  return normalizeProviderLanguageCode(languageCode) ?? (languageCode ? languageCode.toLowerCase().split(/[-_]/)[0] ?? null : null);
}

function letters(text: string): string {
  return text.normalize("NFC").replace(/[^\p{L}\p{M}]/gu, "");
}

/** Whether one token is a hesitation in `languageCode`. An all-capitals
 *  token is an acronym ("ER", "UM"); a token with a question mark asks ("Eh?"). */
export function isHesitationToken(text: string, languageCode: string | null | undefined): boolean {
  const lang = languageKey(languageCode);
  const forms = lang ? HESITATION_FORMS[lang] : undefined;
  if (!forms || /[?¿？؟]/u.test(text)) return false;
  const raw = letters(text);
  if (raw.length > 1 && raw === raw.toUpperCase() && raw !== raw.toLowerCase()) return false;
  return forms.test(raw.toLowerCase());
}

/** Rule-based candidates in every category, on the window's words in order.
 *  A turn is never removed whole except by hesitations. */
export function detectRuleCleanupItems(words: readonly CleanupWord[], languageCode: string | null | undefined): RuleCleanupItem[] {
  const lang = languageKey(languageCode);
  const items: RuleCleanupItem[] = [];
  const push = (category: RuleFillerCategory, ids: number[]) => {
    const span = ids.map((id) => words[id]!);
    items.push({ id: `${category}:${ids[0]}-${ids.at(-1)}`, category, wordIds: ids, startSec: span[0]!.startSec, endSec: span.at(-1)!.endSec, text: cleanupWordsText(span) });
  };
  const key = (i: number) => (words[i] ? cleanupTokenKey(words[i]!.text) : "");
  const sameTurn = (a: number, b: number) => !!words[a] && !!words[b] && words[a]!.turn === words[b]!.turn;
  const isTurnStart = (i: number) => !sameTurn(i - 1, i);
  const endsSentence = (i: number) => !!words[i] && SENTENCE_END.test(words[i]!.text.trim());
  const endsComma = (i: number) => !!words[i] && /[,،、，]$/u.test(words[i]!.text.trim());

  // Hesitations.
  const joined = lang ? JOINED_HESITATIONS[lang] : undefined;
  if (joined) {
    let run: number[] = [];
    const flush = () => {
      if (run.length > 0 && run.length <= JOINED_MAX_TOKENS && joined.has(run.map((i) => letters(words[i]!.text)).join(""))) push("hesitation", run);
      run = [];
    };
    for (let i = 0; i < words.length; i++) {
      const word = words[i]!;
      if (isTurnStart(i) || word.startSec - words[i - 1]!.endSec >= JOINED_PAUSE_SEC) flush();
      if (letters(word.text)) run.push(i);
      if (!letters(word.text) || /[\p{P}]$/u.test(word.text.trim())) flush();
    }
    flush();
  } else {
    for (let i = 0; i < words.length; i++) if (isHesitationToken(words[i]!.text, lang)) push("hesitation", [i]);
  }

  // Stutters: the first copy of an adjacent identical token that breaks off.
  for (let i = 0; i + 1 < words.length; i++) {
    const k = key(i);
    if (!k || !sameTurn(i, i + 1) || k !== key(i + 1) || !BREAK_MARK.test(words[i]!.text.trim())) continue;
    if (words[i + 1]!.startSec - words[i]!.endSec >= STUTTER_MAX_GAP_SEC) continue;
    push(lang === "en" && ENGLISH_FUNCTION_WORDS.has(k) ? "stutter" : "stutter_content", [i]);
  }

  // English discourse phrases (offered, off by default).
  if (lang === "en") {
    for (let i = 0; i < words.length; i++) {
      const k = key(i);
      if (k === "you" && key(i + 1) === "know" && sameTurn(i, i + 1) && BREAK_MARK.test(words[i + 1]!.text.trim()) &&
        !(sameTurn(i - 1, i) && YOU_KNOW_ASKERS.has(key(i - 1)))) push("you_know", [i, i + 1]);
      if (k === "i" && key(i + 1) === "mean" && sameTurn(i, i + 1) && !isTurnStart(i) && BREAK_MARK.test(words[i + 1]!.text.trim())) push("i_mean", [i, i + 1]);
      const hedgeEnd = (k === "kind" || k === "sort") && key(i + 1) === "of" && sameTurn(i, i + 1) ? i + 1 : k === "kinda" || k === "sorta" ? i : -1;
      if (hedgeEnd >= 0 && !endsSentence(hedgeEnd) && sameTurn(hedgeEnd, hedgeEnd + 1) && !(sameTurn(i - 1, i) && KIND_OF_DETERMINERS.has(key(i - 1)))) {
        push("kind_of_sort_of", hedgeEnd === i ? [i] : [i, hedgeEnd]);
      }
      // "like" set off by commas (", like," or a sentence-opening "Like,"), not
      // the quotative "I was like" and not "like 75" (about).
      if (k === "like" && endsComma(i) && (isTurnStart(i) || endsComma(i - 1) || endsSentence(i - 1)) &&
        sameTurn(i, i + 1) && !NUMBER_WORD.test(key(i + 1))) push("like", [i]);
      if (k === "yeah" && !isTurnStart(i) && (endsComma(i) || endsSentence(i))) push("yeah", [i]);
    }
  }

  // A turn whose every word is a candidate is a reply ("Yeah." / "Sort of."):
  // only hesitations may remove it.
  const byTurn = new Map<number, Set<number>>();
  for (const item of items) for (const id of item.wordIds) {
    const turn = words[id]!.turn;
    if (!byTurn.has(turn)) byTurn.set(turn, new Set());
    byTurn.get(turn)!.add(id);
  }
  const wholeTurn = (turn: number) => words.every((word) => word.turn !== turn || !letters(word.text) || byTurn.get(turn)?.has(word.id));
  return items
    .filter((item) => item.category === "hesitation" || !wholeTurn(words[item.wordIds[0]!]!.turn))
    .sort((a, b) => a.wordIds[0]! - b.wordIds[0]! || a.wordIds.length - b.wordIds.length);
}
