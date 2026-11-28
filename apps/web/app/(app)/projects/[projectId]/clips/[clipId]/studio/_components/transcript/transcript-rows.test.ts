import { describe, expect, test } from "bun:test";
import { deriveCaptionLines } from "@narriflow/composition-plan";
import { captionPresetSchema, captionWordKey, editorDocumentSchema, studioEditsSchema, type EditorDocument } from "@narriflow/validators";
import { replaceCaptionRowText, resolveCaptionRow } from "../subtitle-lines";
import { transcriptFixtureDocument } from "./transcript-fixture";
import { captionRows, formatCaptionTime, formatParagraphTime, paragraphRows } from "./transcript-rows";
import { normalizeSearchQuery, replaceRanges, searchMatches, searchOccurrences } from "./transcript-search";
import { occurrenceSpans, sourceSpanEdits, sourceUtterances } from "./transcript-source";

/** One timed utterance per text, its words 0.3 s apart, three words per caption. */
function documentOf(texts: readonly string[]): EditorDocument {
  let t = 0.2;
  const transcriptSlice = texts.map((text, index) => {
    const words = text.split(" ").map((word) => {
      const startSec = t;
      t += 0.3;
      return { word, startSec, endSec: t - 0.05, confidence: 1 };
    });
    t += 1;
    return { index, speaker: 0, speakerLabel: "Speaker 1", startSec: words[0]!.startSec, endSec: words.at(-1)!.endSec, text, confidence: 1, words };
  });
  return editorDocumentSchema.parse({
    version: 1, clipStartSec: 0, clipEndSec: Math.ceil(t), captionPreset: captionPresetSchema.parse({ wordsPerCue: 3, textTransform: "none" }),
    transcriptSlice, studioEdits: studioEditsSchema.parse({ framing: { mode: "center" } }), brollUrl: null, deletedRanges: [],
  });
}

/** Each source edit's new text for `find` replaced (every occurrence, or those at `only`), as Replace builds it. */
function replacedTexts(document: EditorDocument, find: string, replacement: string, only?: number[]) {
  const rows = captionRows(document, "en");
  const occurrences = searchOccurrences(rows, normalizeSearchQuery(find));
  const sources = sourceUtterances(document.transcriptSlice, rows);
  const picked = only ? only.map((at) => occurrences[at]!) : occurrences;
  return sourceSpanEdits(sources, occurrenceSpans(document.transcriptSlice, sources, rows, picked), replacement).map(({ row, before, text }) => [row.utterance, before, text]);
}
import { activeRowAt } from "./use-active-row";

describe("activeRowAt", () => {
  const rows = [
    { startSec: 0.2, endSec: 0.9 },
    { startSec: 1.3, endSec: 1.6 },
    { startSec: 1.7, endSec: 2.9 },
    { startSec: 5, endSec: 6 },
  ];

  test("the row under the playhead, -1 before the first and in a gap", () => {
    expect([0, 0.2, 0.5, 0.9, 1.3, 1.65, 1.7, 2.95, 4, 5.5, 7].map((sec) => activeRowAt(rows, sec))).toEqual([-1, 0, 0, -1, 1, -1, 2, -1, -1, 3, -1]);
    expect(activeRowAt([], 1)).toBe(-1);
  });

  test("a short gap keeps the row before it, never past the next row's start", () => {
    expect([0.95, 1.65, 3.5, 4.5].map((sec) => activeRowAt(rows, sec, 1))).toEqual([0, 1, 2, -1]);
  });

  test("agrees with a linear scan over a 180 s clip", () => {
    const captions = captionRows(transcriptFixtureDocument({ seconds: 180 }), "en");
    for (let sec = 0; sec < 186; sec += 0.137) {
      const linear = captions.findIndex((row) => sec >= row.startSec && sec < row.endSec);
      expect(activeRowAt(captions, sec)).toBe(linear);
    }
  });
});

describe("search", () => {
  test("case-insensitive, with every match marked in the original text", () => {
    const query = normalizeSearchQuery("  YouTube ");
    expect(searchMatches("youtube, then YOUTUBE again", query)).toEqual([[0, 7], [14, 21]]);
  });

  test("Urdu typed with Arabic letter forms finds Urdu text", () => {
    const urdu = "پوری ٹیم کو یہ بہت پسند آیا";
    // Arabic yeh, heh and kaf in the queries; Farsi yeh, heh goal and keheh in the text.
    expect(searchMatches(urdu, normalizeSearchQuery("يه"))).toEqual([[12, 14]]);
    expect(searchOccurrences([{ text: urdu }, { text: "سچ کہوں" }], normalizeSearchQuery("كہوں"))).toEqual([{ row: 1, start: 3, end: 7 }]);
  });

  test("Arabic diacritics and tatweel do not stop a match, and the mark covers them", () => {
    const text = "قَالَ الْمُعَلِّمُ";
    const ranges = searchMatches(text, normalizeSearchQuery("المعلم"));
    expect(ranges).toHaveLength(1);
    expect(text.slice(ranges[0]![0], ranges[0]![1])).toBe("الْمُعَلِّمُ");
    expect(searchMatches("كـتـاب", normalizeSearchQuery("كتاب"))).toEqual([[0, 6]]);
  });

  test("Hindi matches across composed and decomposed forms", () => {
    // क़ as one code point (U+0958) in the text, as क + nukta in the query.
    expect(searchMatches("यह क़िला है", normalizeSearchQuery("क़िला"))).toEqual([[3, 7]]);
  });

  test("occurrences count every hit, two in one row being two, in row order", () => {
    const rows = [{ text: "Team work" }, { text: "no hit" }, { text: "team and team" }];
    expect(searchOccurrences(rows, normalizeSearchQuery("team"))).toEqual([
      { row: 0, start: 0, end: 4 },
      { row: 2, start: 0, end: 4 },
      { row: 2, start: 9, end: 13 },
    ]);
    expect(searchOccurrences(rows, "")).toEqual([]);
  });

  test("folded matches inside one source character count, mark and replace it once", () => {
    // NFKC folds the ligature "ﬀ" to "ff": both folded matches of "f" point at the same character.
    const query = normalizeSearchQuery("f");
    expect(searchMatches("ﬀ", query)).toEqual([[0, 1]]);
    expect(searchMatches("ﬀ of", query)).toEqual([[0, 1], [3, 4]]);
    expect(searchOccurrences([{ text: "ﬀ" }], query)).toHaveLength(1);
    expect(replacedTexts(documentOf(["ﬀ of"]), "f", "xx")).toEqual([[0, "ﬀ", "xx"], [0, "of", "oxx"]]);
  });

  test("replacing splices the matched original ranges, whatever their order or the replacement's length", () => {
    expect(replaceRanges("team and team", [[9, 13], [0, 4]], "big crew")).toBe("big crew and big crew");
    expect(replaceRanges("team and team", [[0, 4]], "")).toBe(" and team");
    const document = documentOf(["Team work", "no hit", "team and team"]);
    expect(replacedTexts(document, "team", "crew")).toEqual([[0, "Team", "crew"], [2, "team", "crew"], [2, "team", "crew"]]);
    expect(replacedTexts(document, "team", "crew", [2])).toEqual([[2, "team", "crew"]]);
    // A match inside a word, and one across two words: the edit covers just the words it touches.
    expect(replacedTexts(document, "eam wo", "")).toEqual([[0, "Team work", "Trk"]]);
    expect(replacedTexts(document, "am an", "AM AN")).toEqual([[2, "team and", "teAM ANd"]]);
  });
});

describe("caption rows", () => {
  const document = transcriptFixtureDocument({ seconds: 60 });

  test("one row per caption on the video, with the transcript's own text", () => {
    const rows = captionRows(document, "en");
    const lines = deriveCaptionLines(document, { language: "en" });
    expect(rows).toHaveLength(lines.length);
    expect(rows.map((row) => [row.startSec, row.endSec])).toEqual(lines.map((line) => [line.startSec, line.endSec]));
    // The preset upper-cases its captions; a row keeps the words as typed, punctuation included.
    expect(rows[0]!.text).toBe("Of course.");
    expect(lines[0]!.text).not.toBe(rows[0]!.text);
  });

  test("each row owns its words' emojis, from its first word to the next caption's", () => {
    const rows = captionRows(document, "en");
    const byLine = new Map<number, [number, number][]>();
    for (const row of rows) {
      const span = row.spans[0]!;
      if (typeof span === "number") continue;
      byLine.set(span.line, [...(byLine.get(span.line) ?? []), [span.from, span.to]]);
    }
    for (const [line, spans] of byLine) {
      expect(spans[0]![0]).toBe(0);
      expect(spans.at(-1)![1]).toBe(document.transcriptSlice[line]!.words.length);
      for (const [at, [from]] of spans.slice(1).entries()) expect(from).toBe(spans[at]![1]);
    }
  });

  test("an edit gives new objects only to the rows it changed", () => {
    const before = captionRows(document, "en");
    const target = before[5]!;
    const row = resolveCaptionRow(document.transcriptSlice, target.address)!;
    const edited = replaceCaptionRowText(document.transcriptSlice, row, target.text.replace(/\w+/, "Totally")).lines;
    const after = captionRows({ ...document, transcriptSlice: edited }, "en", before);
    const changed = after.flatMap((next, at) => (next === before[at] ? [] : [at]));
    expect(changed).toEqual([5]);
  });

  test("an edit that adds a caption leaves the rows of other utterances as they were", () => {
    const before = captionRows(document, "en");
    const target = before[5]!;
    const row = resolveCaptionRow(document.transcriptSlice, target.address)!;
    const edited = replaceCaptionRowText(document.transcriptSlice, row, `${target.text} and then some more words here`).lines;
    const after = captionRows({ ...document, transcriptSlice: edited }, "en", before);
    expect(after.length).toBeGreaterThan(before.length);
    const changed = after.filter((next) => !before.includes(next));
    expect(changed.length).toBeGreaterThan(0);
    // Only the edited utterance's rows and the row before them (its "next" changed) are new.
    expect(changed.every((next) => next.address.utterance === target.address.utterance || next.next?.utterance === target.address.utterance)).toBe(true);
    expect(after.filter((next) => before.includes(next)).length).toBeGreaterThan(before.length - 10);
  });

  test("a row addresses its words by Word Key", () => {
    const [first] = captionRows(document, "en");
    expect(first!.address).toEqual({ utterance: 0, keys: document.transcriptSlice[0]!.words.map((word) => captionWordKey(word.startSec)) });
  });

  test("paragraphs start at their first caption and end where the next begins", () => {
    const captions = captionRows(document, "en");
    const paragraphs = paragraphRows(document, captions, 60);
    expect(paragraphs[0]!.startSec).toBe(captions[0]!.startSec);
    for (const [at, paragraph] of paragraphs.slice(1).entries()) expect(paragraphs[at]!.endSec).toBe(paragraph.startSec);
    expect(paragraphs.flatMap((paragraph) => paragraph.lines)).toEqual(document.transcriptSlice.map((_, at) => at));
    expect(paragraphRows(document, captions, 60, paragraphs)).toEqual(paragraphs);
    expect(paragraphRows(document, captions, 60, paragraphs)[0]).toBe(paragraphs[0]);
  });

  test("times read as on the video", () => {
    expect(formatCaptionTime(0)).toBe("00:00.00");
    expect(formatCaptionTime(72.346)).toBe("01:12.35");
    expect(formatParagraphTime(72.9)).toBe("01:12");
  });
});
