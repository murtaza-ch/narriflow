import { describe, expect, test } from "bun:test";
import { captionPresetSchema, editorDocumentSchema, joinTranscriptWords, studioEditsSchema, type EditorDocument } from "@narriflow/validators";
import { deriveCaptionCues, deriveCaptionLines, planClipComposition } from "./clip-composition-plan";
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

function documentOf(lines: Word[][], options: { wordsPerCue: number; captionMerges?: Record<string, string>; sceneAnchors?: number[] }): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1, clipStartSec: 0, clipEndSec: Math.ceil(Math.max(...lines.flat().map(([, , end]) => end))) + 1,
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
  return { burned, cues };
}

describe("tied words in captions", () => {
  test("a zero-length word tied with the next word across a wordsPerCue boundary shares its cue", () => {
    // As a provider gave it: "pathetic." has no duration and "That's" starts on it.
    const words: Word[][] = [[["is", 4950.514, 4950.534], ["pathetic.", 4950.534, 4950.534], ["That's", 4950.534, 4950.534], ["what", 4950.574, 4950.634]]];
    const document = { ...documentOf(words, { wordsPerCue: 1 }), clipStartSec: 4950, clipEndSec: 4952 };
    const { cues } = expectEveryWord(document, words);
    expect(cues.map((cue) => cue.text)).toEqual(["is", "pathetic. That's", "what"]);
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
    // Sentence-split utterances of two speakers: grouping cannot join them, so the cues take turns.
    const words: Word[][] = [[["Yeah", 3, 3]], [["That's", 3, 3], ["it", 3.1, 3.4]]];
    const { cues } = expectEveryWord(documentOf(words, { wordsPerCue: 1 }), words);
    expect(cues.map((cue) => [cue.text, cue.startSec])).toEqual([["Yeah", 3], ["That's", 3.05], ["it", 3.1]]);
  });
});
