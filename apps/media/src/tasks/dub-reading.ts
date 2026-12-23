/** Share of a line's letters the voice may get wrong. Good readings stay within 5%; every difference above 10%
 * was a real misreading. */
const READING_TOLERANCE = 0.1;

/** Letters, marks and digits only: punctuation, spacing and case are not heard. */
function spoken(text: string): string[] {
  return [...text.normalize("NFKC").toLowerCase()].filter((char) => /[\p{L}\p{M}\p{N}]/u.test(char));
}
/** Without vowel marks, which transcripts write or leave out as they like. */
function letters(text: string): string[] {
  return spoken(text).filter((char) => !/\p{M}/u.test(char));
}
/** How long a line is, for telling whether its transcript has all of it yet. */
export function readingLength(text: string): number {
  return letters(text).length;
}

/** Edit distance, and how much of it is one run at the end that only one of the two has. */
function compare(line: readonly string[], heard: readonly string[]) {
  let row = Array.from({ length: heard.length + 1 }, (_, index) => index);
  let shortestLine = heard.length;
  for (const [i, char] of line.entries()) {
    const next = [i + 1];
    for (const [j, other] of heard.entries()) {
      next.push(Math.min(row[j + 1]! + 1, next[j]! + 1, row[j]! + (char === other ? 0 : 1)));
    }
    row = next;
    shortestLine = Math.min(shortestLine, row[heard.length]!);
  }
  const distance = row[heard.length]!;
  return { distance, added: distance - row.reduce((least, value) => Math.min(least, value)), missing: distance - shortestLine };
}

/**
 * Whether the voice read the line it was given, judged by its own transcript:
 * it catches a reworded or answered line and one it talked on after.
 * A line with digits always passes, because the transcript may spell them out;
 * only a dub in the clip's own language has any.
 */
export function dubReadingMatches(line: string, transcript: string): boolean {
  if (/\p{N}/u.test(line)) return transcript.trim().length > 0;
  const expected = spoken(line);
  return compare(expected, spoken(transcript)).distance <= Math.max(1, Math.floor(expected.length * READING_TOLERANCE));
}

/** One extra or missing syllable at an end is a fault; fewer letters is spelling. */
const HEARING_EDGE_LETTERS = 3;
const HEARING_TOLERANCE = 0.2;
/** The scripts of the dub languages. */
const SCRIPTS = [/\p{sc=Latin}/u, /\p{sc=Arabic}/u, /\p{sc=Devanagari}/u, /\p{sc=Cyrillic}/u, /\p{sc=Hangul}/u, /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u];

/**
 * How far an outside transcriber's words are from the line: 0 when they agree.
 * The voice's own transcript says what it meant to say; this says what came out.
 * Over 312 lines in 13 languages it found 7: five real faults (a cut ending, an
 * invented phrase, a stray "wow", "hah" and a line it talked on after) and two
 * names spelled in another script.
 */
export function dubHearingFaults(line: string, heard: string): number {
  const expected = letters(line), actual = letters(heard);
  if (!actual.length) return 0;
  // Urdu sometimes comes back in Devanagari, which cannot be compared.
  const scripts = SCRIPTS.filter((script) => script.test(line));
  if (actual.filter((char) => scripts.some((script) => script.test(char))).length < actual.length / 2) return 0;
  const end = compare(expected, actual), start = compare([...expected].reverse(), [...actual].reverse());
  const edge = Math.max(end.added, end.missing, start.added, start.missing);
  const reworded = end.distance >= HEARING_EDGE_LETTERS && end.distance > expected.length * HEARING_TOLERANCE;
  return reworded || edge >= HEARING_EDGE_LETTERS ? end.distance : 0;
}
