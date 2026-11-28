import { describe, expect, test } from "bun:test";
import { deriveCaptionCues, formatSubtitles } from "@narriflow/composition-plan";
import type { EditorDocument } from "@narriflow/validators";
import { transcriptFileName, transcriptFileText, transcriptPlainText } from "./transcript-export";
import { midWordSceneDocument, transcriptFixtureDocument, untimedSceneDocument } from "./transcript-fixture";
import { captionRows } from "./transcript-rows";
import { sourceUtterances } from "./transcript-source";

const row = (text: string, startSec: number, endSec: number) => ({ text, startSec, endSec });

describe("transcript plain text", () => {
  test("rows join with a space, and a pause of at least PARAGRAPH_PAUSE_SEC starts a paragraph", () => {
    const rows = [row("We threw", 0, 1), row("a party.", 1.2, 2), row("Everyone came.", 3, 4), row("  ", 4, 4.2), row("Then left.", 4.3, 5)];
    expect(transcriptPlainText(rows)).toBe("We threw a party.\n\nEveryone came. Then left.");
    expect(transcriptPlainText([])).toBe("");
  });

  test("the fixture clip reads as its captions, without timestamps", () => {
    const document = transcriptFixtureDocument({ seconds: 30 });
    const rows = captionRows(document, "en");
    const text = transcriptPlainText(rows);
    expect(text.startsWith(rows[0]!.text)).toBe(true);
    expect(text).not.toMatch(/\d\d:\d\d/);
    expect(text.replace(/\s+/g, " ")).toBe(rows.map((caption) => caption.text).join(" "));
  });
});

describe("a scene inserted inside a word", () => {
  const document = midWordSceneDocument();
  const rows = captionRows(document, "en");
  const sources = sourceUtterances(document.transcriptSlice, rows);

  test("Copy and the .txt file join each spoken word once", () => {
    expect(rows.slice(0, 2).map((row) => row.text)).toEqual(["the biggest mistake people", "people"]);
    expect(transcriptPlainText(sources)).toBe("the biggest mistake people make is waiting until they feel ready today");
    expect(transcriptFileText(document, sources, "txt", "en")).toBe("the biggest mistake people make is waiting until they feel ready today\n");
  });

  test("timed subtitle files keep both cue slices", () => {
    const cues = deriveCaptionCues(document, { ignoreVisibility: true, language: "en" });
    expect(cues.length).toBe(rows.length);
    expect(cues.slice(0, 2).map((cue) => cue.text.toLowerCase().split(" ").filter((word) => word === "people"))).toEqual([["people"], ["people"]]);
    expect(transcriptFileText(document, sources, "srt", "en")).toBe(formatSubtitles(cues, "srt"));
  });
});

describe("Copy and .txt read each source utterance once", () => {
  const plain = (document: EditorDocument) => {
    const rows = captionRows(document, "en");
    const sources = sourceUtterances(document.transcriptSlice, rows);
    return [transcriptPlainText(sources), transcriptFileText(document, sources, "txt", "en")];
  };

  test("an untimed utterance a scene cut in two", () => {
    expect(plain(untimedSceneDocument())).toEqual(["Delete me Keep this", "Delete me Keep this\n"]);
  });

  test("two words with the same start", () => {
    const text = "the biggest mistake people make is waiting until they feel ready today";
    expect(plain(midWordSceneDocument({ biggestStartsWithThe: true }))).toEqual([text, `${text}\n`]);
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
    expect(transcriptFileText(document, rows, "txt", "en")).toBe(`${transcriptPlainText(rows)}\n`);
  });

  test("the file is named after the clip, slugged, or clip-transcript", () => {
    expect(transcriptFileName("  The Big Party: Part 2! ", "srt")).toBe("the-big-party-part-2.srt");
    expect(transcriptFileName("پوری ٹیم", "txt")).toBe("پوری-ٹیم.txt");
    expect(transcriptFileName("***", "vtt")).toBe("clip-transcript.vtt");
    expect(transcriptFileName(null, "txt")).toBe("clip-transcript.txt");
    expect(transcriptFileName("a".repeat(200), "txt")).toBe(`${"a".repeat(80)}.txt`);
  });
});
