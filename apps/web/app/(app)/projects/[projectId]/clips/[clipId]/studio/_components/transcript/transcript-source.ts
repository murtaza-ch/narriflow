import { joinTranscriptWords, type TranscriptUtterance } from "@narriflow/validators";
import type { CaptionRow } from "../subtitle-lines";
import { replaceRanges, type SearchOccurrence } from "./transcript-search";

// The transcript's own text behind the caption rows, for the operations that read or rewrite words:
// Replace, Copy and the .txt file. A Scene Block inserted inside a word or an untimed utterance cuts
// its cue there, and both rows show that text (`deriveCaptionLines`). Each row carries the utterance
// and word indices its cue shows, so a match maps to the source words it covers and each source
// word is read and rewritten once. The rows, playback and the timed subtitle files keep both slices.

/** Where each word sits in `joinTranscriptWords(words)`: `[start, end)`, or null for a word that joins as nothing. */
function wordRanges(words: readonly { word: string; spaceBefore?: boolean }[]): { text: string; ranges: ([number, number] | null)[] } {
  let text = "";
  let previous = "";
  const ranges = words.map((entry) => {
    const word = entry.word.trim();
    if (!word) return null;
    // `joinTranscriptWords` spaces a word by the word before it only, so the pair decides it.
    if (text && (entry.spaceBefore ?? joinTranscriptWords([{ word: previous }, { word }]).length > previous.length + word.length)) text += " ";
    const range: [number, number] = [text.length, text.length + word.length];
    text += word;
    previous = word;
    return range;
  });
  return { text, ranges };
}

/** One utterance as its captions show it: each word once, in order. */
export interface SourceUtterance {
  readonly utterance: number;
  /** The words its captions show, in order; empty for an untimed utterance. */
  readonly words: readonly number[];
  /** Those words joined, or an untimed utterance's text. */
  readonly text: string;
  /** Where each of `words` sits in `text`. */
  readonly ranges: readonly ([number, number] | null)[];
  /** Composition seconds: its first caption's start to its last caption's end. */
  readonly startSec: number;
  readonly endSec: number;
}

interface SourceRow {
  readonly source: CaptionRow;
  readonly text: string;
  readonly startSec: number;
  readonly endSec: number;
}

/** The utterances the caption rows show, in list order, each once. */
export function sourceUtterances(slice: readonly TranscriptUtterance[], rows: readonly SourceRow[]): SourceUtterance[] {
  const byUtterance = new Map<number, { words: Set<number>; startSec: number; endSec: number }>();
  for (const row of rows) {
    const entry = byUtterance.get(row.source.utterance);
    if (!entry) byUtterance.set(row.source.utterance, { words: new Set(row.source.words), startSec: row.startSec, endSec: row.endSec });
    else {
      for (const at of row.source.words) entry.words.add(at);
      entry.endSec = Math.max(entry.endSec, row.endSec);
    }
  }
  return [...byUtterance.entries()].flatMap(([utterance, entry]) => {
    const line = slice[utterance];
    if (!line) return [];
    const words = [...entry.words].sort((left, right) => left - right);
    const layout = words.length === 0 ? { text: line.text, ranges: [] } : wordRanges(words.map((at) => line.words[at]!));
    return [{ utterance, words, ...layout, startSec: entry.startSec, endSec: entry.endSec }];
  });
}

/** A match in the source: the utterance, the source words it covers (none when untimed), and `[start, end)` in its `SourceUtterance` text. */
export interface SourceSpan {
  readonly utterance: number;
  readonly words: readonly number[];
  readonly start: number;
  readonly end: number;
}

/** Each occurrence (in a row's text) as the source words it covers; an occurrence whose row or utterance is gone is dropped. */
export function occurrenceSpans(
  slice: readonly TranscriptUtterance[],
  sources: readonly SourceUtterance[],
  rows: readonly SourceRow[],
  occurrences: readonly SearchOccurrence[],
): SourceSpan[] {
  const byUtterance = new Map(sources.map((source) => [source.utterance, source]));
  return occurrences.flatMap(({ row: at, start, end }): SourceSpan[] => {
    const row = rows[at];
    const source = row && byUtterance.get(row.source.utterance);
    const spoken = row && slice[row.source.utterance]?.words;
    if (!row || !source || !spoken) return [];
    if (row.source.words.length === 0) return [{ utterance: source.utterance, words: [], start, end }];
    // The row's text is its words joined (`captionRows`), so this places the occurrence on them.
    const { ranges } = wordRanges(row.source.words.map((word) => spoken[word]!));
    // A trimmed query starts and ends inside words: the covered words are those its range touches.
    const covered = row.source.words.flatMap((word, position) => {
      const range = ranges[position];
      return range && range[1] > start && range[0] < end ? [{ word, range }] : [];
    });
    const first = covered[0];
    const last = covered.at(-1);
    if (!first || !last) return [];
    const sourceStart = rangeOf(source, first.word)[0] + Math.max(0, start - first.range[0]);
    const sourceEnd = rangeOf(source, last.word)[0] + Math.min(last.range[1], end) - last.range[0];
    return [{ utterance: source.utterance, words: covered.map(({ word }) => word), start: sourceStart, end: sourceEnd }];
  });
}

function rangeOf(source: SourceUtterance, word: number): [number, number] {
  const range = source.ranges[source.words.indexOf(word)];
  return range ? [range[0], range[1]] : [0, 0];
}

/** An edit of the source: the words to rewrite (an untimed utterance's text when none) and their whole new text. */
export interface SourceEdit {
  readonly row: CaptionRow;
  /** The words' text now, so an edit that changes nothing can be told apart. */
  readonly before: string;
  readonly text: string;
}

/**
 * The edits that replace the spans: each source span once (two rows showing one source word put
 * their matches of it on the same span), and a span that overlaps one already kept dropped. Spans
 * covering a shared word are one edit of their words together. In source order.
 */
export function sourceSpanEdits(sources: readonly SourceUtterance[], spans: readonly SourceSpan[], replacement: string): SourceEdit[] {
  return sources.flatMap((source) => {
    const own = spans
      .filter((span) => span.utterance === source.utterance)
      .sort((left, right) => left.start - right.start || left.end - right.end);
    const kept: SourceSpan[] = [];
    for (const span of own) {
      const previous = kept.at(-1);
      if (!previous || span.start >= previous.end) kept.push(span);
    }
    if (kept.length === 0) return [];
    if (source.words.length === 0) {
      return [{ row: { utterance: source.utterance, words: [] }, before: source.text, text: replaceRanges(source.text, kept.map(({ start, end }) => [start, end]), replacement) }];
    }
    // Spans that share a word rewrite it together.
    const groups: SourceSpan[][] = [];
    for (const span of kept) {
      const group = groups.at(-1);
      if (group && span.words[0]! <= group.at(-1)!.words.at(-1)!) group.push(span);
      else groups.push([span]);
    }
    return groups.map((group) => {
      const words = [...new Set(group.flatMap((span) => span.words))].sort((left, right) => left - right);
      const from = rangeOf(source, words[0]!)[0];
      const before = source.text.slice(from, rangeOf(source, words.at(-1)!)[1]);
      const ranges = group.map(({ start, end }): [number, number] => [start - from, end - from]);
      return { row: { utterance: source.utterance, words }, before, text: replaceRanges(before, ranges, replacement) };
    });
  });
}
