import { describe, expect, test } from "bun:test";
import { deriveCaptionCues, formatSubtitles } from "@narriflow/composition-plan";
import { transcriptFileName, transcriptFileText, transcriptPlainText } from "./transcript-export";
import { transcriptFixtureDocument } from "./transcript-fixture";
import { captionRows } from "./transcript-rows";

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
