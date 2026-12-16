import { describe, expect, test } from "bun:test";
import { CAPTION_PRESETS, captionPresetSchema, editorDocumentSchema, studioEditsSchema, type EditorDocument } from "@narriflow/validators";
import { planClipComposition, type CaptionOverride } from "./clip-composition-plan";

// A 15-minute clip, by default at five words a second, more than the densest speech measured (four), in the caption style with the largest plan and
// one word on screen at a time.
const DURATION_SEC = 900;
const FORMATS = [
  { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
  { id: "square", aspectRatio: "1:1", width: 1080, height: 1080 },
  { id: "portrait", aspectRatio: "4:5", width: 1080, height: 1350 },
  { id: "wide", aspectRatio: "16:9", width: 1920, height: 1080 },
] as const;

const ms = (sec: number) => Math.round(sec * 1000) / 1000;
function denseDocument(wordText: (index: number) => string, wordsPerSec = 5): EditorDocument {
  const perLine = 12;
  return editorDocumentSchema.parse({
    version: 1, clipStartSec: 0, clipEndSec: DURATION_SEC, captionPreset: captionPresetSchema.parse({ ...CAPTION_PRESETS.find((style) => style.id === "broadway")!.preset, wordsPerCue: 1 }),
    transcriptSlice: Array.from({ length: (DURATION_SEC * wordsPerSec) / perLine }, (_, line) => {
      const words = Array.from({ length: perLine }, (_, at) => {
        const index = line * perLine + at;
        return { word: wordText(index), startSec: ms(index / wordsPerSec), endSec: ms((index + 1) / wordsPerSec), confidence: 0.99 };
      });
      return { index: line, speaker: 0, speakerLabel: "Speaker 1", startSec: words[0]!.startSec, endSec: words.at(-1)!.endSec, confidence: 0.99, text: words.map(({ word }) => word).join(" "), words };
    }),
    studioEdits: studioEditsSchema.parse({}), brollUrl: null, deletedRanges: [], sceneBlocks: [],
  });
}
const plan = (document: EditorDocument, targets: readonly (typeof FORMATS)[number][], captionOverride?: CaptionOverride) => planClipComposition({
  document, source: { identity: "source:long", kind: "video", width: 1920, height: 1080, hasAudio: true },
  evidence: { layout: null }, assets: { backgroundImage: { state: "missing" } }, targets: [...targets],
  ...(captionOverride ? { captionOverride } : {}),
});
const code = (result: ReturnType<typeof plan>) => result.status === "invalid" ? result.error.code : "planned";

describe("the plan size limit", () => {
  test("a dense 15-minute clip plans in one format and in all four", () => {
    const document = denseDocument((index) => `word${index % 1000}`);
    expect(code(plan(document, FORMATS.slice(0, 1)))).toBe("planned");
    expect(code(plan(document, FORMATS))).toBe("planned");
  });

  test("15 minutes of very fast Japanese, timed per character and shown one at a time, plans in all four", () => {
    // 800 characters a minute, twice a fast speaker.
    expect(code(plan(denseDocument((index) => "日本語経済"[index % 5]!, 800 / 60), FORMATS))).toBe("planned");
  });

  test("a plan past its formats' share is still refused", () => {
    // The Studio document has its own limit, so the text comes from a dub's captions.
    const document = denseDocument((index) => `word${index % 1000}`);
    const dub: CaptionOverride = { language: "es", segments: document.transcriptSlice.map(({ words }) => words.map(({ startSec, endSec }, at) => ({ text: `${at}`.padEnd(1_200, "x"), startSec, endSec }))) };
    expect(code(plan(document, FORMATS.slice(0, 1), dub))).toBe("plan_size_exceeded");
  });
});
