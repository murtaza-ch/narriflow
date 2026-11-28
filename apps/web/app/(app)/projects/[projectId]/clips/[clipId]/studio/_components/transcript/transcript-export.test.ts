import { describe, expect, test } from "bun:test";
import { deriveCaptionCues, formatSubtitles } from "@narriflow/composition-plan";
import type { EditorDocument, TranscriptUtterance } from "@narriflow/validators";
import { transcriptFileName, transcriptFileText, transcriptPlainText } from "./transcript-export";
import { midWordSceneDocument, transcriptFixtureDocument, untimedSceneDocument } from "./transcript-fixture";
import { captionRows } from "./transcript-rows";

/** Untimed utterances, one row each: the row's text is its utterance's. */
function untimedRows(entries: readonly [text: string, startSec: number, endSec: number][]) {
  const slice: TranscriptUtterance[] = entries.map(([text, startSec, endSec], index) => ({
    index, speaker: 0, speakerLabel: "Speaker 1", startSec, endSec, text, confidence: 1, words: [],
  }));
  const rows = entries.map(([text, startSec, endSec], utterance) => ({ text, startSec, endSec, source: { utterance, words: [] } }));
  return { slice, rows };
}

describe("transcript plain text", () => {
  test("rows join with a space, and a pause of at least PARAGRAPH_PAUSE_SEC starts a paragraph", () => {
    const { slice, rows } = untimedRows([["We threw", 0, 1], ["a party.", 1.2, 2], ["Everyone came.", 3, 4], ["  ", 4, 4.2], ["Then left.", 4.3, 5]]);
    expect(transcriptPlainText(slice, rows)).toBe("We threw a party.\n\nEveryone came. Then left.");
    expect(transcriptPlainText([], [])).toBe("");
  });

  test("the fixture clip reads as its captions, without timestamps", () => {
    const document = transcriptFixtureDocument({ seconds: 30 });
    const rows = captionRows(document, "en");
    const text = transcriptPlainText(document.transcriptSlice, rows);
    expect(text.startsWith(rows[0]!.text)).toBe(true);
    expect(text).not.toMatch(/\d\d:\d\d/);
    expect(text.replace(/\s+/g, " ")).toBe(rows.map((caption) => caption.text).join(" "));
  });
});

describe("a scene inserted inside a word", () => {
  const document = midWordSceneDocument();
  const rows = captionRows(document, "en");

  test("Copy and the .txt file join each spoken word once", () => {
    expect(rows.slice(0, 2).map((row) => row.text)).toEqual(["the biggest mistake people", "people"]);
    expect(transcriptPlainText(document.transcriptSlice, rows)).toBe("the biggest mistake people make is waiting until they feel ready today");
    expect(transcriptFileText(document, rows, "txt", "en")).toBe("the biggest mistake people make is waiting until they feel ready today\n");
  });

  test("timed subtitle files keep both cue slices", () => {
    const cues = deriveCaptionCues(document, { ignoreVisibility: true, language: "en" });
    expect(cues.length).toBe(rows.length);
    expect(cues.slice(0, 2).map((cue) => cue.text.toLowerCase().split(" ").filter((word) => word === "people"))).toEqual([["people"], ["people"]]);
    expect(transcriptFileText(document, rows, "srt", "en")).toBe(formatSubtitles(cues, "srt"));
  });
});

describe("Copy and .txt read each source utterance once", () => {
  const plain = (document: EditorDocument) => {
    const rows = captionRows(document, "en");
    return [transcriptPlainText(document.transcriptSlice, rows), transcriptFileText(document, rows, "txt", "en")];
  };

  test("an untimed utterance a scene cut in two", () => {
    expect(plain(untimedSceneDocument())).toEqual(["Delete me Keep this", "Delete me Keep this\n"]);
  });

  test("two words with the same start", () => {
    const text = "the biggest mistake people make is waiting until they feel ready today";
    expect(plain(midWordSceneDocument({ biggestStartsWithThe: true }))).toEqual([text, `${text}\n`]);
  });
});

describe("Copy and .txt keep paragraph breaks between captions", () => {
  const plain = (document: EditorDocument) => {
    const rows = captionRows(document, "en");
    return [transcriptPlainText(document.transcriptSlice, rows), transcriptFileText(document, rows, "txt", "en")];
  };
  const paragraphs = "the biggest mistake people\n\nmake is waiting until they feel ready today";

  test("a spoken pause inside one utterance", () => {
    const document = midWordSceneDocument({ sceneAnchorSec: null, pauseBeforeMakeSec: 1 });
    const rows = captionRows(document, "en");
    expect(rows.slice(0, 2).map((row) => [row.text.split(" ")[0], row.startSec, row.endSec])).toEqual([["the", 0.2, 1.75], ["make", 2.8, 3.95]]);
    expect(plain(document)).toEqual([paragraphs, `${paragraphs}\n`]);
  });

  test("a Scene Block between two captions", () => {
    expect(plain(midWordSceneDocument({ sceneAnchorSec: 1.77 }))).toEqual([paragraphs, `${paragraphs}\n`]);
  });

  test("a short pause, and a scene inside a word, stay one paragraph", () => {
    const text = "the biggest mistake people make is waiting until they feel ready today";
    expect(plain(midWordSceneDocument({ sceneAnchorSec: null, pauseBeforeMakeSec: 0.6 }))).toEqual([text, `${text}\n`]);
    expect(plain(midWordSceneDocument())).toEqual([text, `${text}\n`]);
  });
});

describe("transcript files", () => {
  const document = transcriptFixtureDocument({ seconds: 30 });

  test("SRT and WebVTT are the export's subtitle files of the clip's cues", () => {
    const cues = deriveCaptionCues(document, { ignoreVisibility: true, language: "en" });
    expect(transcriptFileText(document, captionRows(document, "en"), "srt", "en")).toBe(formatSubtitles(cues, "srt"));
    expect(transcriptFileText(document, captionRows(document, "en"), "vtt", "en")).toBe(formatSubtitles(cues, "vtt"));
    const hidden = { ...document, captionPreset: { ...document.captionPreset, visible: false } };
    expect(transcriptFileText(hidden, captionRows(hidden, "en"), "srt", "en")).toBe(formatSubtitles(cues, "srt"));
  });

  test("text is the plain transcript", () => {
    const rows = captionRows(document, "en");
    expect(transcriptFileText(document, rows, "txt", "en")).toBe(`${transcriptPlainText(document.transcriptSlice, rows)}\n`);
  });

  test("the file is named after the clip, slugged, or clip-transcript", () => {
    expect(transcriptFileName("  The Big Party: Part 2! ", "srt")).toBe("the-big-party-part-2.srt");
    expect(transcriptFileName("پوری ٹیم", "txt")).toBe("پوری-ٹیم.txt");
    expect(transcriptFileName("***", "vtt")).toBe("clip-transcript.vtt");
    expect(transcriptFileName(null, "txt")).toBe("clip-transcript.txt");
    expect(transcriptFileName("a".repeat(200), "txt")).toBe(`${"a".repeat(80)}.txt`);
  });
});
