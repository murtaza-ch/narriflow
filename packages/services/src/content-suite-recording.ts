import { contentClock, getScribeLanguage, type LanguageScript, type TranscriptUtterance } from "@narriflow/validators";

/**
 * The recording as the content writers see it: numbered passages with a clock
 * and a speaker. A writer cites a passage by number, so times come from the
 * transcript and a quotation can be held against the words it claims to copy.
 */
export type Passage = { number: number; startSec: number; speaker: string; text: string };

/** Long enough to hold a thought, short enough that a cited passage is a precise time. */
const PASSAGE_WORDS = 90;

const SCRIPT_LETTERS: Record<LanguageScript, RegExp> = {
  Latin: /\p{Script=Latin}/gu, Cyrillic: /\p{Script=Cyrillic}/gu, Greek: /\p{Script=Greek}/gu, Arabic: /\p{Script=Arabic}/gu,
  Hebrew: /\p{Script=Hebrew}/gu, Han: /\p{Script=Han}/gu, Japanese: /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu,
  Hangul: /\p{Script=Hangul}/gu, Devanagari: /\p{Script=Devanagari}/gu, Bengali: /\p{Script=Bengali}/gu, Gurmukhi: /\p{Script=Gurmukhi}/gu,
  Gujarati: /\p{Script=Gujarati}/gu, Oriya: /\p{Script=Oriya}/gu, Tamil: /\p{Script=Tamil}/gu, Telugu: /\p{Script=Telugu}/gu,
  Kannada: /\p{Script=Kannada}/gu, Malayalam: /\p{Script=Malayalam}/gu, Sinhala: /\p{Script=Sinhala}/gu, Thai: /\p{Script=Thai}/gu,
  Lao: /\p{Script=Lao}/gu, Khmer: /\p{Script=Khmer}/gu, Myanmar: /\p{Script=Myanmar}/gu, Armenian: /\p{Script=Armenian}/gu,
  Georgian: /\p{Script=Georgian}/gu, Ethiopic: /\p{Script=Ethiopic}/gu,
};
const lettersOf = (script: LanguageScript, text: string) => text.match(SCRIPT_LETTERS[script])?.length ?? 0;

// Scripts written without spaces count and match one character at a time.
const WORD = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]|[\p{L}\p{N}\p{M}'\u2019]+/gu;
type Word = { text: string; start: number; end: number };
const wordsOf = (text: string): Word[] =>
  [...text.matchAll(WORD)].flatMap((match) => {
    const word = match[0].normalize("NFKC").toLowerCase().replace(/['\u2019]/g, "");
    return word ? [{ text: word, start: match.index, end: match.index + match[0].length }] : [];
  });
export const countWords = (text: string) => text.match(WORD)?.length ?? 0;

export function toPassages(utterances: readonly Pick<TranscriptUtterance, "startSec" | "speakerLabel" | "text">[]): Passage[] {
  const passages: Passage[] = [];
  let words = 0;
  for (const utterance of utterances) {
    const text = utterance.text.trim();
    if (!text) continue;
    const last = passages.at(-1), count = countWords(text), speaker = utterance.speakerLabel.replace(/^Speaker\s+/i, "S");
    if (last && last.speaker === speaker && words + count <= PASSAGE_WORDS) {
      last.text += ` ${text}`;
      words += count;
    } else {
      passages.push({ number: passages.length + 1, startSec: utterance.startSec, speaker, text });
      words = count;
    }
  }
  return passages;
}

const passageLine = (passage: Passage) => `[${passage.number} | ${contentClock(passage.startSec)}] ${passage.speaker}: ${passage.text}`;

/** The passages as text, with a mark where some were left out between two. */
export const passageLines = (passages: readonly Passage[]) =>
  passages.map((passage, index) => `${index > 0 && passages[index - 1]!.number !== passage.number - 1 ? "[...]\n" : ""}${passageLine(passage)}`).join("\n");

const wordsAcross = (passages: readonly Passage[]) => passages.reduce((sum, passage) => sum + countWords(passage.text), 0);

/** The part of all the words said under one speaker label, from 0 to 1. */
export const speakerShare = (passages: readonly Passage[], speaker: string) =>
  wordsAcross(passages.filter((passage) => passage.speaker === speaker)) / Math.max(wordsAcross(passages), 1);

/** Each speaker's part of the words, largest first, leaving out anyone under 1%. */
export function speakerShares(passages: readonly Passage[]): string {
  return [...new Set(passages.map((passage) => passage.speaker))]
    .map((speaker) => ({ speaker, percent: Math.round(speakerShare(passages, speaker) * 100) }))
    .sort((left, right) => right.percent - left.percent)
    .filter(({ percent }, index) => index === 0 || percent >= 1)
    .map(({ speaker, percent }) => `${speaker} ${percent}% of the words`).join(", ");
}

/** The language and script every piece is written in. */
export type WritingLanguage = { code: string | null; name: string; script: LanguageScript };

/**
 * The language's own script when the transcript uses it for a real share of its
 * letters, else the one it is mostly in: Urdu speech transcribed partly in
 * Devanagari is still written in Urdu script, and Hindi typed in Latin stays Latin.
 */
export function writingLanguage(languageCode: string | null, text: string): WritingLanguage {
  const language = getScribeLanguage(languageCode);
  const counts = (Object.keys(SCRIPT_LETTERS) as LanguageScript[]).map((script) => ({ script, letters: lettersOf(script, text) }));
  const most = counts.reduce((left, right) => (right.letters > left.letters ? right : left));
  const own = language && counts.find(({ script }) => script === language.script);
  return {
    code: language?.code ?? null,
    name: language?.label ?? "the language the speakers use",
    script: own && own.letters >= (text.match(/\p{L}/gu)?.length ?? 0) * 0.2 ? own.script : most.script,
  };
}

/** The text has letters only of the writing script and Latin, the one speakers mix in. */
export function staysInScript(text: string, script: LanguageScript): boolean {
  const foreign = text.replace(SCRIPT_LETTERS[script], "").replace(/[\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/gu, "");
  return !/\p{L}/u.test(foreign);
}

/** One word written half in one script and half in another, which only a machine does. */
export const mixesScriptsInAWord = (text: string) =>
  text.split(/[\s,()"'.-]+/).some((word) => /\p{Script=Latin}/u.test(word) && /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(word));

// Speech that English speakers stumble over. Words repeated for meaning ("very, very") are not here, and
// neither is any other language: "um" is a word in German and Portuguese, and Hindi doubles words on purpose.
// Nor are words that can stand twice in a clean sentence ("what it was was", "log in in the morning", "I told you you").
const STUMBLED = "I|I'm|I've|the|a|an|and|to|of|it's|we|we're|you're|they|they're|he|she|but|my|your|our|their|don't|if|when|with|for|this|there's|what|how|because|or|just|can|would|be|at|as|from|got|get|gonna|think|then|some|where|who|that's|didn't|doesn't|I'd|I'll|we've|we'll|they've|he's|she's";
const stumblesInEnglish = (language: WritingLanguage) => language.code === "en" || language.script !== "Latin";

/** Speech with its stumbles taken out and nothing else: "um", a cut-off or doubled word, and a "like" or "you know" between commas. */
export function withoutStumbles(quote: string, language: WritingLanguage): string {
  if (!stumblesInEnglish(language)) return quote.replace(/\s+/g, " ").trim();
  return quote
    .replace(/,\s*(?:um+|uh+|erm|uhm|hmm+),/giu, "")
    .replace(/(^|[\s,])(?:um+|uh+|erm|uhm|hmm+)(?![\p{L}'\u2019])[,.]?/giu, "$1")
    .replace(/(^|\s)\p{Script=Latin}{1,3}-{1,2}(?=\s)/gu, "$1")
    .replace(/,\s*(?:like|you know|I mean),\s*(?:(?:like|you know),\s*)*/giu, " ")
    .replace(new RegExp(`(^|\\s)(${STUMBLED})(?:[,\\s]+\\2)+(?=[\\s,.!?])`, "giu"), "$1$2")
    .replace(/(^|[.!?]\s+)(?:you know|I mean|like),\s*(\p{L})/giu, (_match, before: string, letter: string) => before + letter.toUpperCase())
    .replace(/\s+([,.!?])/g, "$1").replace(/,\s*,/g, ",").replace(/\s+/g, " ").trim()
    .replace(/^[,.\s]+/, "");
}

/** A word the speaker broke off, which the transcript marks with one or two hyphens. */
const BROKEN_OFF = /[\p{L}\p{M}]-{1,2}(?=[\s,.!?]|$)/u;
export const hasBrokenWord = (text: string) => BROKEN_OFF.test(text);

const SKIPPABLE = new Set(["um", "umm", "uh", "uhh", "erm", "hmm", "like", "you", "know", "sort", "kind", "of"]);
/** The part of the quoted words that may differ from the transcript and still be the same line, slightly smoothed. */
const SMOOTHED = 0.25;

type Stretch = { passage: Passage; start: number; end: number };

const passageWords = new WeakMap<Passage, Word[]>();
function wordsIn(passage: Passage): Word[] {
  const known = passageWords.get(passage);
  if (known) return known;
  const words = wordsOf(passage.text);
  passageWords.set(passage, words);
  return words;
}

/** Where in one passage the quoted words were said, allowing for words a writer smoothed over; null when no stretch is close. */
function stretchSaid(quote: string, passages: readonly Passage[]): Stretch | null {
  const said = wordsOf(quote).map((word) => word.text);
  if (said.length === 0) return null;
  let best: (Stretch & { cost: number }) | null = null;
  for (const passage of passages) {
    const words = wordsIn(passage), length = words.length;
    const spoken = new Set(words.map((word) => word.text));
    if (said.filter((word) => !spoken.has(word)).length > said.length * SMOOTHED) continue;
    // Edit distance in which the quote may begin and end anywhere in the passage.
    let row = Array.from({ length: length + 1 }, (_, column) => ({ cost: 0, from: column }));
    for (let index = 0; index < said.length; index += 1) {
      const next = [{ cost: index + 1, from: 0 }];
      for (let column = 1; column <= length; column += 1) {
        const word = words[column - 1]!.text;
        const leftOut = SKIPPABLE.has(word) || word === words[column]?.text ? 0.2 : 1;
        const options = [
          { cost: row[column - 1]!.cost + (said[index] === word ? 0 : 1.2), from: row[column - 1]!.from },
          { cost: next[column - 1]!.cost + leftOut, from: next[column - 1]!.from },
          { cost: row[column]!.cost + 1.05, from: row[column]!.from },
        ];
        next.push(options.reduce((left, right) => (right.cost < left.cost ? right : left)));
      }
      row = next;
    }
    let end = 0;
    for (let column = 1; column <= length; column += 1) if (row[column]!.cost < row[end]!.cost) end = column;
    const { cost, from } = row[end]!;
    if (end <= from || cost > said.length * SMOOTHED || (best && best.cost <= cost)) continue;
    best = { passage, start: words[from]!.start, end: words[end - 1]!.end, cost };
    if (cost === 0) break;
  }
  return best;
}

const nearby = (passages: readonly Passage[], cited: number) => passages.filter((passage) => Math.abs(passage.number - cited) <= 1);

/** Sets the case of a line's first letter, except in a word like "iPhone" or "NASA", which keeps its own. */
const withFirstLetter = (text: string, upper: boolean) =>
  /^\p{L}\p{Lu}/u.test(text) ? text : (upper ? text.charAt(0).toUpperCase() : text.charAt(0).toLowerCase()) + text.slice(1);

/** A quote for a card, in the speaker's own words from one passage, with the sentence's closing mark. */
export function quoteForCard(quote: string, cited: number, passages: readonly Passage[], language: WritingLanguage): { text: string; passage: Passage } | null {
  const stretch = stretchSaid(quote, nearby(passages, cited)) ?? stretchSaid(quote, passages);
  if (!stretch) return null;
  const { passage, start, end } = stretch;
  const opening = passage.text.slice(0, start).match(/[\u00bf\u00a1]$/u)?.[0] ?? "";
  const closing = passage.text.slice(end).match(/^(?:[^\S\n]?[!?]+|[.!?\u0964\u06d4\u061f\u3002\uff01\uff1f\u2026]+)/u)?.[0] ?? "";
  const line = opening + passage.text.slice(start, end) + closing;
  const unclosed = line.includes("\u00ab") && !line.includes("\u00bb") ? "\u00bb" : (line.match(/"/g)?.length ?? 0) % 2 === 1 ? '"' : "";
  const text = withoutStumbles(line + unclosed, language).replaceAll('"', "'");
  return { text: withFirstLetter(text, true), passage };
}

/** Every pair, however short, so the text between two quotations is never taken for one. */
const QUOTATION = /(["\u201c\u201e\u00ab])([^"\u201c\u201d\u201e\u00ab\u00bb\n]*)(["\u201c\u201d\u00bb])/gu;
/** Two words between quotation marks are a title or a turn of phrase, not a line someone is said to have spoken. */
const QUOTED_LINE_WORDS = 4;

/**
 * Holds every quotation in a text to the recording. A line copied exactly stays,
 * with its stumbles out. One a writer smoothed goes back to the speaker's own
 * words. One nobody said loses its quotation marks and is returned in `unsaid`;
 * one with a word the speaker broke off is returned in `broken`.
 */
export function withTrueQuotations(text: string, passages: readonly Passage[], language: WritingLanguage): { text: string; unsaid: string[]; broken: string[] } {
  const unsaid: string[] = [], broken: string[] = [];
  const checked = text.replace(QUOTATION, (whole, open: string, quote: string, close: string) => {
    const said = wordsOf(quote);
    if (said.length < QUOTED_LINE_WORDS) return whole;
    const stretch = stretchSaid(quote, passages);
    if (!stretch) {
      unsaid.push(quote);
      return quote;
    }
    const source = stretch.passage.text.slice(stretch.start, stretch.end);
    const exact = wordsOf(source).map((word) => word.text).join(" ") === said.map((word) => word.text).join(" ");
    const words = exact ? quote : source + (quote.match(/[.,!?\u0964\u06d4\u061f\u3002]+$/u)?.[0] ?? "");
    const clean = withoutStumbles(words, language).replaceAll('"', "'");
    if (hasBrokenWord(clean)) broken.push(clean);
    const first = quote.trim().charAt(0);
    return `${open}${withFirstLetter(clean, first !== first.toLowerCase())}${close}`;
  });
  return { text: checked, unsaid, broken };
}

/** Dashes that join two thoughts become commas, and curly quotes straight ones, the way people type. German keeps its quotation marks and Arabic script its comma. */
export function plainPunctuation(text: string): string {
  const straight = text.replace(/(\d)\s*[\u2013\u2014]\s*(\d)/g, "$1-$2").replace(/(?<=\S)[^\S\n]*[\u2013\u2014][^\S\n]*(?=\S)/g, ", ").replace(/,\s*([,.;:!?])/g, "$1").replace(/[\u2018\u2019]/g, "'");
  return (straight.includes("\u201e") ? straight : straight.replace(/[\u201c\u201d]/g, '"')).replace(/(?<=\p{Script=Arabic}\p{M}*),/gu, "\u060c").trim();
}
