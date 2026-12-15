import { describe, expect, test } from "bun:test";
import { buildClipCutPlan, CAPTION_PRESETS, captionPresetSchema, editorDocumentSchema, studioEditsSchema, type CaptionPreset, type EditorDocument } from "@narriflow/validators";
import { captionCueVisibleRange, deriveCaptionCues, deriveCaptionLines, MIN_CAPTION_CUE_SEC, planClipComposition, type CaptionOverride } from "./clip-composition-plan";

// The export ends at the clip's end: a caption that runs past it makes the render refuse the plan, and a
// word that starts after the last frame never shows. The last words must do neither, on every surface.

type Word = readonly [word: string, startSec: number, endSec: number];
interface Options {
  readonly endSec: number;
  readonly preset?: CaptionPreset;
  readonly wordsPerCue?: number;
  readonly cuts?: readonly { startSec: number; endSec: number }[];
  /** Inserted one-second scenes, on the edited clock. */
  readonly scenes?: readonly number[];
  readonly dub?: CaptionOverride;
}

function captionsOf(lines: readonly (readonly Word[])[], options: Options) {
  const document: EditorDocument = editorDocumentSchema.parse({
    version: 1, clipStartSec: 0, clipEndSec: options.endSec,
    captionPreset: captionPresetSchema.parse({ ...(options.preset ?? { textTransform: "none" }), ...(options.wordsPerCue ? { wordsPerCue: options.wordsPerCue } : {}) }),
    transcriptSlice: lines.map((words, index) => ({
      index, speaker: index, speakerLabel: `Speaker ${index + 1}`, startSec: words[0]![1], endSec: words.at(-1)![2], confidence: 1,
      text: words.map(([word]) => word).join(" "), words: words.map(([word, startSec, endSec]) => ({ word, startSec, endSec, confidence: 1 })),
    })),
    studioEdits: studioEditsSchema.parse({}), brollUrl: null, deletedRanges: options.cuts ?? [],
    sceneBlocks: (options.scenes ?? []).map((anchorSec, at) => ({
      schemaVersion: 1, id: `8ab9d330-688f-4574-932c-27ac6612450${at}`, anchorSec, durationSec: 1,
      content: { kind: "color", color: "#000000" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null,
    })),
  });
  const result = planClipComposition({
    document, source: { identity: "source:clip-end", kind: "video", width: 1920, height: 1080, hasAudio: true },
    evidence: { layout: null }, assets: { backgroundImage: { state: "missing" } },
    ...(options.dub ? { captionOverride: options.dub } : {}),
    targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  const burned = result.plan.targets[0]!.visualLayers.flatMap((layer) => (layer.kind === "caption" ? [layer] : []));
  return {
    endSec: result.plan.editedDurationSec,
    burned,
    cues: deriveCaptionCues(document, options.dub ? { captionOverride: options.dub } : {}),
    rows: deriveCaptionLines(document),
    /** Each transcript word some Studio row shows. */
    rowWords: new Set(deriveCaptionLines(document).flatMap((line) => line.words.map((at) => lines[line.utterance]![at]![0]))),
  };
}

/** No caption or word past the export's end, the same windows in the video and the subtitles, and no word missing. */
function expectInside(captions: ReturnType<typeof captionsOf>, words: readonly string[]) {
  const { burned, cues, endSec, rowWords } = captions;
  for (const layer of burned) {
    expect(layer.activeRange.endSec).toBeLessThanOrEqual(endSec + 1e-9);
    for (const word of layer.words) {
      expect(word.endSec).toBeLessThanOrEqual(endSec + 1e-9);
      expect(word.startSec).toBeLessThanOrEqual(word.endSec + 1e-9);
    }
  }
  expect(cues.map(({ startSec, endSec }) => ({ startSec, endSec }))).toEqual(burned.map((layer) => captionCueVisibleRange(layer, endSec)));
  const shown = new Set(burned.flatMap((layer) => layer.words.map((word) => word.text)));
  const listed = new Set(cues.flatMap((cue) => cue.text.split(" ")));
  expect(words.filter((word) => !shown.has(word) || !listed.has(word) || !rowWords.has(word))).toEqual([]);
}

/** When a word is first drawn: on a frame of the video, at every rate exports are made at. */
const startOf = ({ burned }: ReturnType<typeof captionsOf>, word: string) =>
  Math.min(...burned.flatMap((layer) => layer.words.filter((entry) => entry.text === word).map((entry) => Math.max(entry.startSec, layer.activeRange.startSec))));

describe("captions at the clip end", () => {
  test("the last word of a long word-by-word clip stays inside it, and shows before the last frame", () => {
    // Measured on a real 180 s clip: the final word starts 20 ms before the end and used to run to 180.08 s.
    const captions = captionsOf([[["to", 179.6, 179.8], ["the", 179.8, 179.98], ["end", 179.98, 180]]], { endSec: 180, wordsPerCue: 1 });
    expectInside(captions, ["to", "the", "end"]);
    expect(captions.burned.map((layer) => [layer.words.map((word) => word.text).join(" "), layer.activeRange.startSec, layer.activeRange.endSec])).toEqual([["to", 179.6, 179.8], ["the end", 179.8, 180]]);
    // Its cue holds "the" too, and a style that shows each word as it is spoken still has time to show it.
    expect(startOf(captions, "end")).toBeCloseTo(180 - MIN_CAPTION_CUE_SEC, 9);
  });

  test("a last word after a pause takes the time before it", () => {
    const captions = captionsOf([[["so", 8, 8.5], ["yes", 9.99, 10]]], { endSec: 10, wordsPerCue: 1 });
    expectInside(captions, ["so", "yes"]);
    expect(captions.cues.map((cue) => [cue.text, cue.startSec, cue.endSec])).toEqual([["so", 8, 8.5], ["yes", 9.94, 10]]);
  });

  test("a last word with no length of its own stays inside the clip", () => {
    const captions = captionsOf([[["go", 9.5, 9.9], ["on", 9.97, 9.97]]], { endSec: 10, wordsPerCue: 1 });
    expectInside(captions, ["go", "on"]);
  });

  test("a cut through the end: the kept words stay inside the shorter clip", () => {
    const captions = captionsOf([[["one", 9, 9.3], ["two", 9.3, 9.69], ["three", 9.69, 9.9], ["gone", 9.9, 10]]], { endSec: 10, wordsPerCue: 1, cuts: [{ startSec: 9.71, endSec: 10 }] });
    expect(captions.endSec).toBe(9.71);
    expectInside(captions, ["one", "two", "three"]);
  });

  test("a cut just before the end: the words after it stay inside the shorter clip", () => {
    const captions = captionsOf([[["one", 9, 9.3], ["um", 9.3, 9.8], ["two", 9.82, 9.97], ["three", 9.97, 10]]], { endSec: 10, wordsPerCue: 1, cuts: [{ startSec: 9.3, endSec: 9.8 }] });
    expect(captions.endSec).toBe(9.5);
    expectInside(captions, ["one", "two", "three"]);
  });

  test("a scene before the last word, or after it, moves the end and never lets the caption past it", () => {
    const words: Word[][] = [[["one", 9, 9.3], ["two", 9.3, 9.9], ["three", 9.98, 10]]];
    for (const scenes of [[9.5], [9.95], [10], [9.5, 11]]) {
      const captions = captionsOf(words, { endSec: 10, wordsPerCue: 1, scenes });
      expect(captions.endSec).toBe(10 + scenes.length);
      expectInside(captions, ["one", "two", "three"]);
      // Nothing is drawn over the scene either.
      for (const layer of captions.burned) expect(scenes.some((anchor) => layer.activeRange.startSec < anchor + 1 - 1e-9 && layer.activeRange.endSec > anchor + 1e-9)).toBe(false);
    }
  });

  test("a dub's last word stays inside the clip", () => {
    const dub: CaptionOverride = { language: "es", segments: [[{ text: "hasta", startSec: 9.4, endSec: 9.7 }, { text: "luego", startSec: 9.98, endSec: 10 }]] };
    const captions = captionsOf([[["bye", 9.4, 10]]], { endSec: 10, wordsPerCue: 1, dub });
    expect(captions.burned.map((layer) => [layer.words.map((word) => word.text).join(" "), layer.activeRange.startSec, layer.activeRange.endSec])).toEqual([["hasta", 9.4, 9.7], ["luego", 9.94, 10]]);
  });

  test("every catalogue style, at its own cue length and one word at a time", () => {
    const words: Word[][] = [[["one", 9, 9.4], ["two", 9.4, 9.8], ["three", 9.8, 9.98], ["four", 9.98, 10]]];
    for (const { preset } of CAPTION_PRESETS) {
      for (const wordsPerCue of [preset.wordsPerCue, 1]) {
        const captions = captionsOf(words, { endSec: 10, preset: { ...preset, textTransform: "none" }, wordsPerCue });
        expectInside(captions, ["one", "two", "three", "four"]);
        expect(startOf(captions, "four")).toBeLessThanOrEqual(10 - MIN_CAPTION_CUE_SEC + 1e-9);
      }
    }
  });

  test("dense endings with cuts and scenes at random places", () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const ms = (sec: number) => Math.round(sec * 1000) / 1000;
    const between = (from: number, to: number) => ms(from + random() * (to - from));
    for (let run = 0; run < 1500; run++) {
      const endSec = between(3, 4);
      const fast = random() < 0.5;
      const words: Word[] = [];
      for (let at = between(endSec - 1.5, endSec - 0.3); at < endSec - 0.001;) {
        const until = Math.min(endSec, ms(at + (random() < 0.15 ? 0 : between(0.005, fast ? 0.08 : 0.3))));
        words.push([`w${words.length}`, at, until]);
        at = ms(until + (random() < 0.6 ? 0 : between(0, 0.1)) + (until === at ? 0.001 : 0));
      }
      const split = random() < 0.4 ? Math.floor(random() * words.length) : 0;
      const cutFrom = between(endSec - 1.2, endSec - 0.15);
      const cuts = random() < 0.5 ? [{ startSec: cutFrom, endSec: Math.min(endSec, between(cutFrom + 0.02, cutFrom + 0.4)) }] : [];
      const { segments, editedDurationSec } = buildClipCutPlan(cuts, { startSec: 0, endSec });
      const place = random();
      const scenes = place < 0.2 ? [editedDurationSec] : place < 0.4 ? [between(editedDurationSec - 0.3, editedDurationSec)] : [];
      // A word is in the clip when more than a millisecond of it (or its instant) is kept.
      const kept = words.filter(([, from, to]) => segments.some((segment) => (from === to
        ? from >= segment.sourceStartSec && from < segment.sourceEndSec
        : Math.min(to, segment.sourceEndSec) - Math.max(from, segment.sourceStartSec) > 0.0015)));
      const captions = captionsOf(split ? [words.slice(0, split), words.slice(split)] : [words], { endSec, wordsPerCue: 1 + Math.floor(random() * 3), cuts, scenes });
      expectInside(captions, kept.map(([word]) => word));
    }
  });
});
