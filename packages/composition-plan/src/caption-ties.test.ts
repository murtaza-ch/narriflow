import { describe, expect, test } from "bun:test";
import { captionPresetSchema, editorDocumentSchema, joinTranscriptWords, studioEditsSchema, type EditorDocument } from "@narriflow/validators";
import { deriveCaptionCues, deriveCaptionLines, MIN_CAPTION_CUE_SEC, planClipComposition } from "./clip-composition-plan";
import { formatSubtitles } from "./subtitles";

// Words that share a start (a Word Key: the start in whole ms) are common in provider transcripts: a
// zero-length word, then the next word at the same instant. None of them may vanish from the Studio
// rows, the burned-in cues or the subtitle files.

type Word = [word: string, startSec: number, endSec: number];

const utterance = (index: number, words: Word[]) => ({
  index, speaker: index, speakerLabel: `Speaker ${index + 1}`, startSec: words[0]![1], endSec: Math.max(...words.map(([, , end]) => end)),
  text: joinTranscriptWords(words.map(([word]) => ({ word }))), confidence: 1,
  words: words.map(([word, startSec, endSec]) => ({ word, startSec, endSec, confidence: 1 })),
});

function documentOf(lines: Word[][], options: { wordsPerCue: number; captionMerges?: Record<string, string>; sceneAnchors?: number[]; clipEndSec?: number }): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1, clipStartSec: 0, clipEndSec: options.clipEndSec ?? Math.ceil(Math.max(...lines.flat().map(([, , end]) => end))) + 1,
    captionPreset: captionPresetSchema.parse({ wordsPerCue: options.wordsPerCue, textTransform: "none" }),
    transcriptSlice: lines.map((line, index) => utterance(index, line)),
    studioEdits: studioEditsSchema.parse({ framing: { mode: "center" }, ...(options.captionMerges ? { captionMerges: options.captionMerges } : {}) }),
    brollUrl: null, deletedRanges: [],
    sceneBlocks: (options.sceneAnchors ?? []).map((anchorSec, at) => ({
      schemaVersion: 1, id: `8ab9d330-688f-4574-932c-27ac6612450${at}`, anchorSec, durationSec: 1,
      content: { kind: "color", color: "#000000" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null,
    })),
  });
}

/** Every caption surface: Studio rows (word indices), burned-in cue texts, SRT text and the subtitle cues. */
function surfaces(document: EditorDocument) {
  const lines = deriveCaptionLines(document);
  const cues = deriveCaptionCues(document);
  const result = planClipComposition({
    document, source: { identity: "source:ties", kind: "video", width: 1920, height: 1080, hasAudio: true },
    evidence: { automaticLayout: { state: "missing" } }, assets: { backgroundImage: { state: "missing" } },
    capabilities: { automaticSpeakerLayout: false, automaticSpeakerEngineVersion: "shot-layout-v1" },
    targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  const burned = result.plan.targets[0]!.visualLayers.flatMap((layer) => (layer.kind === "caption" ? [layer] : []));
  return {
    /** Each transcript word the rows show, as `utterance:word`, once. */
    rowWords: [...new Set(lines.flatMap((line) => line.words.map((at) => `${line.utterance}:${at}`)))],
    burnedWords: burned.flatMap((layer) => layer.words.map((word) => word.text)),
    burned,
    cues,
    srt: formatSubtitles(cues, "srt"),
  };
}

/** Every word of the document, in order, once, on every surface, and every cue with time to show. */
function expectEveryWord(document: EditorDocument, words: Word[][]) {
  const { rowWords, burnedWords, burned, cues, srt } = surfaces(document);
  const all = words.flatMap((line, utterance) => line.map((_, at) => `${utterance}:${at}`));
  expect(rowWords).toEqual(all);
  // A cue split at a scene may show a word on both sides of it; none is missing.
  expect([...new Set(burnedWords)]).toEqual(words.flat().map(([word]) => word));
  for (const [word] of words.flat()) expect(srt).toContain(word);
  for (const layer of burned) expect(layer.activeRange.endSec).toBeGreaterThan(layer.activeRange.startSec);
  for (const cue of cues) expect(cue.endSec).toBeGreaterThan(cue.startSec);
  // Each word is in a cue of at least MIN_CAPTION_CUE_SEC, or one the clip end cuts short.
  const end = Math.max(...cues.map((cue) => cue.endSec));
  for (const [word] of words.flat()) {
    expect([word, cues.some((cue) => cue.text.split(" ").includes(word) && (cue.endSec - cue.startSec >= MIN_CAPTION_CUE_SEC - 1e-9 || cue.endSec === end))]).toEqual([word, true]);
  }
  return { burned, cues };
}

describe("tied words in captions", () => {
  test("a zero-length word tied with the next word across a wordsPerCue boundary shares its cue", () => {
    // As a provider gave it: "pathetic." has no duration and "That's" starts on it.
    const words: Word[][] = [[["is", 4950.514, 4950.534], ["pathetic.", 4950.534, 4950.534], ["That's", 4950.534, 4950.534], ["what", 4950.574, 4950.634]]];
    const document = { ...documentOf(words, { wordsPerCue: 1 }), clipStartSec: 4950, clipEndSec: 4952 };
    const { cues } = expectEveryWord(document, words);
    // "is" lasts 20 ms before them: under MIN_CAPTION_CUE_SEC, it joins them.
    expect(cues.map((cue) => cue.text)).toEqual(["is pathetic. That's", "what"]);
  });

  test("a group of three tied words stays in one cue, past wordsPerCue", () => {
    const words: Word[][] = [[["x", 1, 1], ["y", 1, 1], ["z", 1, 1.3], ["w", 1.5, 1.8], ["v", 2, 2.3]]];
    const { cues } = expectEveryWord(documentOf(words, { wordsPerCue: 2 }), words);
    // The tie counts as one word, so "w" still fits beside it.
    expect(cues.map((cue) => cue.text)).toEqual(["x y z w", "v"]);
  });

  for (const anchor of [1, 1.02]) {
    test(`a tie at a scene boundary (${anchor} s) keeps every word`, () => {
      const words: Word[][] = [[["a", 0.5, 0.8], ["b", 1, 1], ["c", 1, 1.3], ["d", 1.5, 1.8]]];
      const { burned } = expectEveryWord(documentOf(words, { wordsPerCue: 1, sceneAnchors: [anchor] }), words);
      // The tied pair is on one side of the scene together, never split by it.
      for (const layer of burned) {
        const texts = layer.words.map((word) => word.text);
        expect(texts.includes("b")).toBe(texts.includes("c"));
      }
    });
  }

  test("a caption merge whose first Word Key is tied starts at the first tied word", () => {
    const words: Word[][] = [[["p", 0.5, 0.8], ["x", 1, 1], ["y", 1, 1.3], ["q", 1.5, 1.8], ["r", 2, 2.3]]];
    const { cues } = expectEveryWord(documentOf(words, { wordsPerCue: 1, captionMerges: { "1000": "1500" } }), words);
    expect(cues.map((cue) => cue.text)).toEqual(["p", "x y q", "r"]);
  });

  test("a caption merge whose last Word Key is tied ends at the last tied word", () => {
    const words: Word[][] = [[["p", 0.5, 0.8], ["q", 0.9, 0.95], ["x", 1, 1], ["y", 1, 1.3], ["r", 2, 2.3]]];
    const { cues } = expectEveryWord(documentOf(words, { wordsPerCue: 1, captionMerges: { "900": "1000" } }), words);
    expect(cues.map((cue) => cue.text)).toEqual(["p", "q x y", "r"]);
  });

  test("an utterance that ends on the instant the next one starts keeps its words", () => {
    // Sentence-split utterances of two speakers: grouping cannot join them. With room for two turns of
    // MIN_CAPTION_CUE_SEC they take turns; with less (100 ms before "it") they show as one cue.
    const roomy: Word[][] = [[["Yeah", 3, 3]], [["That's", 3, 3], ["it", 3.2, 3.4]]];
    expect(expectEveryWord(documentOf(roomy, { wordsPerCue: 1 }), roomy).cues.map((cue) => [cue.text, cue.startSec])).toEqual([["Yeah", 3], ["That's", 3.06], ["it", 3.2]]);
    const words: Word[][] = [[["Yeah", 3, 3]], [["That's", 3, 3], ["it", 3.1, 3.4]]];
    const { cues } = expectEveryWord(documentOf(words, { wordsPerCue: 1 }), words);
    expect(cues.map((cue) => [cue.text, cue.startSec])).toEqual([["Yeah That's", 3], ["it", 3.1]]);
  });

  test("tied cues near the clip end never reach past it: with no room to take turns they show together", () => {
    // The clip ends 10 ms after "on": no turns fit, and every cue before the end is under 60 ms.
    const words: Word[][] = [[["Yeah", 8, 8]], [["Go", 8, 8.04], ["on", 8.04, 8.08]]];
    const document = documentOf(words, { wordsPerCue: 1, clipEndSec: 8.09 });
    const { cues } = expectEveryWord(document, words);
    expect(cues.map((cue) => [cue.text, cue.startSec, cue.endSec])).toEqual([["Yeah Go on", 8, 8.09]]);
    expect(formatSubtitles(cues, "srt")).toContain("00:00:08,000 --> 00:00:08,090\nYeah Go on");
    expect(formatSubtitles(cues, "vtt")).toContain("00:00:08.000 --> 00:00:08.090\nYeah Go on");
  });

  test("tied cues right before a scene with no room for turns show together, on both sides of it", () => {
    const words: Word[][] = [[["Yeah", 2, 2]], [["Go", 2, 2.3], ["on", 2.4, 2.7]]];
    const { burned } = expectEveryWord(documentOf(words, { wordsPerCue: 1, sceneAnchors: [2.03] }), words);
    // 30 ms before the scene, then the rest of the cue after it (3.03 s): there both words last.
    expect(burned.map((layer) => [layer.words.map((word) => word.text).join(" "), layer.activeRange.startSec, layer.activeRange.endSec])).toEqual([
      ["Yeah Go", 2, 2.03], ["Yeah Go", 3.03, 3.3], ["on", 3.4, 3.7],
    ]);
  });

  test("fast speech: a cue under MIN_CAPTION_CUE_SEC joins the next one", () => {
    // One word per cue, 40 ms apart, no ties.
    const words: Word[][] = [[["fast", 1, 1.04], ["talk", 1.04, 1.3], ["here", 1.6, 1.9]]];
    const { cues } = expectEveryWord(documentOf(words, { wordsPerCue: 1 }), words);
    expect(cues.map((cue) => [cue.text, cue.startSec])).toEqual([["fast talk", 1], ["here", 1.6]]);
  });

  test("a short cue just before a scene never joins or reaches across it: it takes its time before", () => {
    // "go" is cut to 30 ms by "then", which starts on the scene: it cannot join "then" or run past the scene.
    const words: Word[][] = [[["go", 1, 1.02]], [["then", 1.03, 1.3]]];
    const { burned, cues } = expectEveryWord(documentOf(words, { wordsPerCue: 1, sceneAnchors: [1.03] }), words);
    const ms = (sec: number) => Math.round(sec * 1000) / 1000;
    expect(cues.map((cue) => [cue.text, ms(cue.startSec), ms(cue.endSec)])).toEqual([["go", 0.97, 1.03], ["then", 2.03, 2.3]]);
    expect(burned.find((layer) => layer.words.some((word) => word.text === "go"))!.activeRange.endSec).toBeLessThanOrEqual(1.03);
  });

  test("starts one millisecond apart are not tied: the first caption hands off at the scene", () => {
    // 2.001 - 2.000 is 0.000999... in seconds; in whole milliseconds the starts differ.
    const words: Word[][] = [[["Stop", 2, 2.35]], [["Go", 2.001, 2.3]]];
    const document = documentOf(words, { wordsPerCue: 1, sceneAnchors: [2.001] });
    // "Stop" is cut to 1 ms by "Go" on the scene: it takes MIN_CAPTION_CUE_SEC before it instead.
    expect(deriveCaptionCues(document).map((cue) => [cue.text, cue.startSec, cue.endSec])).toEqual([["Stop", 1.941, 2.001], ["Go", 3.001, 3.3]]);
  });

  test("tied cues with no time to take turns share one cue", () => {
    // One millisecond before the clip end is less than a millisecond each.
    const words: Word[][] = [[["Yeah", 8, 8]], [["Go", 8, 8]]];
    const document = documentOf(words, { wordsPerCue: 1, clipEndSec: 8.001 });
    const { cues } = expectEveryWord(document, words);
    expect(cues.map((cue) => [cue.text, cue.startSec, cue.endSec])).toEqual([["Yeah Go", 8, 8.001]]);
    // The Studio lists each utterance's words in its own row, over the one cue's time.
    expect(deriveCaptionLines(document).map((line) => [line.utterance, line.words, line.text, line.startSec, line.endSec])).toEqual([
      [0, [0], "Yeah", 8, 8.001],
      [1, [0], "Go", 8, 8.001],
    ]);
  });
});
