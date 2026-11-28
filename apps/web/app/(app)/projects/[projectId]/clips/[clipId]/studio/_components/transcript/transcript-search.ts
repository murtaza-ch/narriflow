// Search over the subtitle rows. Matching folds case and compatibility forms, ignores Arabic
// diacritics and tatweel, and treats the Arabic and Urdu forms of yeh, kaf and heh as one letter, so
// Urdu typed on an Arabic keyboard still finds its words. Ranges point into the original text.

const ARABIC_MARKS = /[\u064B-\u065F\u0670\u0640]/u;
const LETTER_FOLDS: Record<string, string> = { "\u064A": "\u06CC", "\u0649": "\u06CC", "\u0643": "\u06A9", "\u0647": "\u06C1" };

interface Folded {
  readonly text: string;
  /** For each UTF-16 unit of `text`, the index in the original string of the character it came from. */
  readonly from: readonly number[];
  /** For each UTF-16 unit of `text`, the end index of that character in the original string. */
  readonly to: readonly number[];
}

function fold(text: string): Folded {
  let folded = "";
  const from: number[] = [];
  const to: number[] = [];
  let at = 0;
  for (const char of text) {
    const end = at + char.length;
    if (!ARABIC_MARKS.test(char)) {
      const out = (LETTER_FOLDS[char] ?? char).normalize("NFKC").toLowerCase();
      for (let unit = 0; unit < out.length; unit++) {
        from.push(at);
        to.push(end);
      }
      folded += out;
    }
    at = end;
  }
  return { text: folded, from, to };
}

export function normalizeSearchQuery(query: string): string {
  return fold(query.trim()).text;
}

/**
 * `[start, end)` ranges of every match of an already normalized query in `text`, in order and never
 * overlapping: one source character can fold to several units ("ﬀ" to "ff"), so the next search
 * starts past the whole source span of the last match.
 */
export function searchMatches(text: string, query: string): [number, number][] {
  if (!query) return [];
  const folded = fold(text);
  const ranges: [number, number][] = [];
  let at = folded.text.indexOf(query);
  while (at >= 0) {
    // A match ends after the marks on its last letter.
    let end = folded.to[at + query.length - 1]!;
    while (end < text.length && ARABIC_MARKS.test(text[end]!)) end++;
    ranges.push([folded.from[at]!, end]);
    let next = at + query.length;
    while (next < folded.text.length && folded.from[next]! < end) next++;
    at = folded.text.indexOf(query, next);
  }
  return ranges;
}

/** One match of the query: a row's position in the list and the `[start, end)` range it covers in the row's text. */
export interface SearchOccurrence {
  readonly row: number;
  readonly start: number;
  readonly end: number;
}

/** The current occurrence as the row lists take it: its row's id and its range in the row's text. */
export interface SearchMatchRef {
  readonly rowId: string;
  readonly range: readonly [number, number];
}

/** Every match of an already normalized query in the rows, in reading order; two in one row are two. */
export function searchOccurrences(rows: readonly { readonly text: string }[], query: string): SearchOccurrence[] {
  if (!query) return [];
  return rows.flatMap((row, index) => searchMatches(row.text, query).map(([start, end]) => ({ row: index, start, end })));
}

/**
 * `text` with each range replaced literally, spliced right to left so earlier ranges keep their
 * offsets. A range that overlaps an earlier one (the same source text found twice) is replaced once.
 */
export function replaceRanges(text: string, ranges: readonly (readonly [number, number])[], replacement: string): string {
  const kept: (readonly [number, number])[] = [];
  for (const range of [...ranges].sort((left, right) => left[0] - right[0] || left[1] - right[1])) {
    if (kept.length === 0 || range[0] >= kept.at(-1)![1]) kept.push(range);
  }
  let result = text;
  for (const [start, end] of kept.reverse()) {
    result = result.slice(0, start) + replacement + result.slice(end);
  }
  return result;
}

/**
 * Each source row (`sourceRows`) holding one of the caption rows' occurrences, in list order, with
 * its text after replacing them. Two rows showing one source word put their matches of it on the
 * same source range, which is replaced once.
 */
export function replacedSourceTexts<T extends { readonly text: string; readonly rows: readonly { readonly index: number; readonly offset: number }[] }>(
  sources: readonly T[],
  occurrences: readonly SearchOccurrence[],
  replacement: string,
): { row: T; text: string }[] {
  const place = new Map<number, { source: number; offset: number }>();
  sources.forEach((source, at) => {
    for (const { index, offset } of source.rows) place.set(index, { source: at, offset });
  });
  const mapped = occurrences.flatMap(({ row, start, end }) => {
    const found = place.get(row);
    return found ? [{ row: found.source, start: start + found.offset, end: end + found.offset }] : [];
  });
  return replacedRowTexts(sources, mapped, replacement);
}

/** Each row holding one of the occurrences, in list order, with its text after replacing them. */
export function replacedRowTexts<T extends { readonly text: string }>(
  rows: readonly T[],
  occurrences: readonly SearchOccurrence[],
  replacement: string,
): { row: T; text: string }[] {
  const byRow = new Map<number, [number, number][]>();
  for (const { row, start, end } of occurrences) {
    if (!rows[row]) continue;
    byRow.set(row, [...(byRow.get(row) ?? []), [start, end]]);
  }
  return [...byRow.entries()]
    .sort(([left], [right]) => left - right)
    .map(([index, ranges]) => ({ row: rows[index]!, text: replaceRanges(rows[index]!.text, ranges, replacement) }));
}
