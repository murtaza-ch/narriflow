import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  buildClipCutPlan,
  autoCensorWordId,
  captionPresetSchema,
  editorDocumentSchema,
  getCaptionPresetById,
  insertDefaultSceneBlocks,
  MAX_DUCKING_WINDOWS,
  studioEditsSchema,
} from "@narriflow/validators";
import {
  deriveCaptionCues,
  floorToEvenPixel,
  interpolateCompositionCropTrack,
  compositionOutputSize,
  NARRIFLOW_WATERMARK_ART,
  planClipComposition,
} from "./clip-composition-plan";
import { layoutEvidenceFixture } from "./layout-evidence.fixtures";
import { formatSubtitles } from "./subtitles";

/** Plans with analysed layout evidence (one centred camera scene) when the
 * input has none, so a test of something else sees an exact plan. */
function planWithEvidence(input: Parameters<typeof planClipComposition>[0]) {
  return planClipComposition(
    input.evidence.layout === null && input.source.kind === "video"
      ? {
          ...input,
          evidence: {
            layout: layoutEvidenceFixture({
              sourceIdentity: input.source.identity,
              document: input.document,
              source: input.source,
            }),
          },
        }
      : input,
  );
}

function centerDocument() {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 10,
    clipEndSec: 20,
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse({}),
    brollUrl: null,
    deletedRanges: [{ startSec: 12, endSec: 14 }],
  });
}

describe("Clip Composition Plan", () => {
  test.each([
    { name: "after", wordStart: 2, wordEnd: 2.5, expected: [{ startSec: 2.88, endSec: 3.62 }] },
    { name: "across", wordStart: 0.8, wordEnd: 1.2, expected: [{ startSec: 0.68, endSec: 1.12 }, { startSec: 1.88, endSec: 2.32 }] },
  ])("music ducking follows speech $name an inserted scene", ({ wordStart, wordEnd, expected }) => {
    const document = editorDocumentSchema.parse({
      ...centerDocument(), clipStartSec: 0, clipEndSec: 4, deletedRanges: [],
      studioEdits: studioEditsSchema.parse({
        music: { blocks: [{ id: "bed", url: "https://example.com/music.mp3", startSec: 0 }], ducking: true },
      }),
      transcriptSlice: [{
        index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: wordStart, endSec: wordEnd,
        text: "Speech", confidence: 1,
        words: [{ word: "Speech", startSec: wordStart, endSec: wordEnd, confidence: 1 }],
      }],
      sceneBlocks: [{
        schemaVersion: 1, id: "8ab9d330-688f-4574-932c-27ac661245c1",
        anchorSec: 1, durationSec: 1, content: { kind: "color", color: "#000000" },
        motion: { entrance: "none", exit: "none" }, templateSnapshot: null,
      }],
    });
    const result = planWithEvidence({
      document,
      source: { identity: "source:inserted-audio", kind: "video", width: 320, height: 180 },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" }, music: { bed: { state: "available", ref: "music:bed" } } },
      targets: [{ id: "vertical", aspectRatio: "9:16", width: 90, height: 160 }],
    });
    if (result.status === "invalid") throw new Error(result.error.code);
    const windows = result.plan.audioSchedule.music[0]!.ducking.windows;
    expect(windows).toHaveLength(expected.length);
    expected.forEach((range, index) => {
      expect(windows[index]!.startSec).toBeCloseTo(range.startSec, 8);
      expect(windows[index]!.endSec).toBeCloseTo(range.endSec, 8);
    });
  });

  test("dropped edit slivers share the render duration and caption clock", () => {
    const document = editorDocumentSchema.parse({
      ...centerDocument(),
      clipStartSec: 0,
      clipEndSec: 3.2,
      deletedRanges: [{ startSec: 0.05, endSec: 0.3 }],
      studioEdits: studioEditsSchema.parse({
        music: { blocks: [{ id: "bed", url: "https://example.com/music.mp3", startSec: 0 }], ducking: true },
      }),
      censorSegments: [{
        schemaVersion: 1, id: "10000000-0000-4000-8000-000000000001",
        sourceWordIds: [autoCensorWordId({ utteranceIndex: 0, wordIndex: 1, word: { word: "Kept", startSec: 0.4, endSec: 0.6, confidence: 1 } })], sourceStartSec: 0.4, sourceEndSec: 0.6,
        treatment: "mute", paddingSec: 0, beepSettings: null, captionMaskPolicy: null,
        suggestionFingerprint: "a".repeat(64), policyVersion: "auto-censor-v1", enabled: true,
      }],
      transcriptSlice: [{
        index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: 0, endSec: 0.6,
        text: "Dropped Kept", confidence: 1,
        words: [
          { word: "Dropped", startSec: 0, endSec: 0.04, confidence: 1 },
          { word: "Kept", startSec: 0.4, endSec: 0.6, confidence: 1 },
        ],
      }],
    });
    const result = planWithEvidence({
      document,
      source: { identity: "source:sliver", kind: "video", width: 320, height: 180 },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" }, music: { bed: { state: "available", ref: "music:bed" } } },
      targets: [{ id: "vertical", aspectRatio: "9:16", width: 90, height: 160 }],
    });
    if (result.status === "invalid") throw new Error(result.error.code);
    const cutPlan = buildClipCutPlan(document.deletedRanges, { startSec: 0, endSec: 3.2 });
    expect(cutPlan.droppedSliverCount).toBe(1);
    expect(result.plan.editedDurationSec).toBe(cutPlan.editedDurationSec);
    expect(result.plan.targets[0]!.scenes.at(-1)!.endSec).toBe(2.9);
    expect(deriveCaptionCues(document)).toEqual([{ startSec: 0.1, endSec: 0.3, text: "KEPT", language: null }]);
    expect(formatSubtitles(deriveCaptionCues(document), "srt")).toBe("1\n00:00:00,100 --> 00:00:00,300\nKEPT\n\n");
    expect(formatSubtitles(deriveCaptionCues(document), "vtt")).toBe("WEBVTT\n\n00:00:00.100 --> 00:00:00.300\nKEPT\n\n");
    expect(result.plan.audioSchedule.censors).toEqual([expect.objectContaining({ startSec: 0.1, endSec: 0.3, treatment: "mute" })]);
    expect(result.plan.audioSchedule.music[0]!.ducking.windows).toHaveLength(1);
    expect(result.plan.audioSchedule.music[0]!.ducking.windows[0]!.startSec).toBe(0);
    expect(result.plan.audioSchedule.music[0]!.ducking.windows[0]!.endSec).toBeCloseTo(0.42, 8);
    const captions = result.plan.targets[0]!.visualLayers.filter((layer) => layer.kind === "caption");
    expect(captions.flatMap((layer) => layer.words.map((word) => word.text))).toEqual(["KEPT"]);
    expect(captions[0]!.words[0]!.startSec).toBe(0.1);
  });

  test("plans no clip transition layer, whatever a stored document says", () => {
    const planWith = (transition: { type: "none" | "fade-black"; durationSec: number }) => {
      const result = planWithEvidence({
        document: editorDocumentSchema.parse({
          ...centerDocument(),
          deletedRanges: [],
          studioEdits: studioEditsSchema.parse({ transition }),
        }),
        source: { identity: "source:no-transition", kind: "video", width: 1920, height: 1080 },
        evidence: { layout: null },
        assets: { backgroundImage: { state: "missing" } },
        targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
      });
      if (result.status === "invalid") throw new Error(result.error.code);
      return result.plan;
    };
    const none = planWith({ type: "none", durationSec: 0.4 });
    const fade = planWith({ type: "fade-black", durationSec: 0.4 });
    expect(fade.targets[0]?.visualLayers.map((layer) => layer.kind)).not.toContain("transition");
    expect(fade.inputFingerprint).toBe(none.inputFingerprint);
    expect(fade).toEqual(none);
  });

  test("plans Scene Block motion from the block and leaves B-roll static", () => {
    const sceneId = "10000000-0000-4000-8000-000000000001";
    const document = editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 0,
      clipEndSec: 4,
      captionPreset: captionPresetSchema.parse({ visible: false }),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({}),
      brollUrl: "https://example.com/manual.mp4",
      deletedRanges: [],
      sceneBlocks: [
        {
          schemaVersion: 1,
          id: sceneId,
          anchorSec: 0,
          durationSec: 1,
          content: { kind: "color", color: "#112233" },
          motion: {
            entrance: "fade",
            exit: "pan-down",
            durationSec: 0.5,
          },
          templateSnapshot: null,
        },
      ],
    });
    const result = planWithEvidence({
      document,
      source: {
        identity: "source:scene-block-motion",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { layout: null },
      assets: {
        backgroundImage: { state: "missing" },
        broll: {
          state: "available",
          placements: [
            {
              id: "manual",
              ref: "broll:manual",
              startSec: 1,
              endSec: 3,
              kind: "video",
            },
          ],
        },
      },
      targets: [
        {
          id: "vertical",
          aspectRatio: "9:16",
          width: 1080,
          height: 1920,
        },
      ],
    });

    if (result.status === "invalid") throw new Error(result.error.code);
    const inserted = result.plan.targets[0]?.scenes
      .flatMap((scene) => scene.layers)
      .find((layer) => layer.kind === "inserted-scene");
    expect(inserted).toMatchObject({
      kind: "inserted-scene",
      motion: {
        activeRange: { startSec: 0, endSec: 1 },
        entrance: { range: { startSec: 0, endSec: 0.5 } },
        exit: { range: { startSec: 0.5, endSec: 1 } },
      },
    });
    const broll = result.plan.targets[0]?.scenes
      .flatMap((scene) => scene.layers)
      .find((layer) => layer.kind === "broll-video");
    expect(broll).toMatchObject({
      kind: "broll-video",
      activeRange: { startSec: 2, endSec: 4 },
    });
    expect(broll).not.toHaveProperty("motion");
    expect(JSON.stringify(result.plan)).not.toContain("suppressed_by_transition");
  });

  test("chunks caption cues by the preset's words per cue", () => {
    const words = ["one", "two", "three", "four", "five"].map((word, index) => ({
      word,
      startSec: 1 + index * 0.5,
      endSec: 1.4 + index * 0.5,
      confidence: 0.99,
    }));
    const cueWords = (wordsPerCue: number) => {
      const document = editorDocumentSchema.parse({
        version: 1,
        clipStartSec: 0,
        clipEndSec: 5,
        captionPreset: captionPresetSchema.parse({ wordsPerCue }),
        transcriptSlice: [{
          index: 0,
          speaker: 0,
          speakerLabel: "Speaker 1",
          startSec: 1,
          endSec: 3.4,
          text: words.map((entry) => entry.word).join(" "),
          confidence: 0.99,
          words,
        }],
        studioEdits: studioEditsSchema.parse({}),
        brollUrl: null,
        deletedRanges: [],
      });
      const result = planWithEvidence({
        document,
        source: { identity: "source:cues", kind: "video", width: 1920, height: 1080, hasAudio: true },
        evidence: { layout: null },
        assets: { backgroundImage: { state: "missing" } },
        targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
      });
      if (result.status === "invalid") throw new Error(result.error.code);
      return result.plan.targets[0]!.visualLayers
        .filter((layer) => layer.kind === "caption")
        .map((layer) => (layer.kind === "caption" ? layer.words.map((word) => word.text) : []));
    };
    expect(cueWords(1)).toEqual([["ONE"], ["TWO"], ["THREE"], ["FOUR"], ["FIVE"]]);
    expect(cueWords(2)).toEqual([["ONE", "TWO"], ["THREE", "FOUR"], ["FIVE"]]);
    expect(cueWords(3)).toEqual([["ONE", "TWO", "THREE"], ["FOUR", "FIVE"]]);
  });

  describe("words that start together are never dropped", () => {
    type Word = [word: string, startSec: number, endSec: number];
    const utterance = (index: number, words: Word[]) => ({
      index, speaker: index, speakerLabel: `Speaker ${index + 1}`, startSec: words[0]![1], endSec: words.at(-1)![2],
      text: words.map(([word]) => word).join(" "), confidence: 1,
      words: words.map(([word, startSec, endSec]) => ({ word, startSec, endSec, confidence: 1 })),
    });
    const captions = (lines: Word[][], preset: Record<string, unknown>, captionEmojis?: Record<string, { id: string }>) => {
      const document = editorDocumentSchema.parse({
        version: 1, clipStartSec: 0, clipEndSec: 10,
        captionPreset: captionPresetSchema.parse({ textTransform: "none", emojis: true, ...preset }),
        transcriptSlice: lines.map((line, index) => utterance(index, line)),
        studioEdits: studioEditsSchema.parse({ ...(captionEmojis ? { captionEmojis } : {}) }),
        brollUrl: null, deletedRanges: [],
      });
      const result = planWithEvidence({
        document, source: { identity: "source:degenerate", kind: "video", width: 1920, height: 1080, hasAudio: true },
        evidence: { layout: null }, assets: { backgroundImage: { state: "missing" } },
        targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
      });
      if (result.status === "invalid") throw new Error(result.error.code);
      return {
        cues: deriveCaptionCues(document),
        layers: result.plan.targets[0]!.visualLayers.flatMap((layer) => layer.kind === "caption"
          ? [{ cueIndex: layer.cueIndex, range: [layer.activeRange.startSec, layer.activeRange.endSec], text: layer.words.map((word) => word.text).join(" "),
            emojis: layer.emojis.map((emoji) => emoji.id) }]
          : []),
      };
    };

    test("a zero-length word followed by a word at the same start share one cue", () => {
      const { layers, cues } = captions([[["a", 1, 1], ["b", 1, 1], ["c", 1.5, 2]]], { wordsPerCue: 1 }, { "1000": { id: "fire" } });
      // The emoji resolved to "a", the first word at its key; it shows with the tied pair.
      expect(layers).toEqual([
        { cueIndex: 0, range: [1, 1.1], text: "a b", emojis: ["fire"] },
        { cueIndex: 1, range: [1.5, 2], text: "c", emojis: [] },
      ]);
      expect(cues.map((cue) => cue.text)).toEqual(["a b", "c"]);
    });

    test("two utterances that start together take turns", () => {
      const { layers } = captions([[["hi", 1, 1.5]], [["yo", 1, 1.4]]], { wordsPerCue: 3 });
      expect(layers).toEqual([
        { cueIndex: 0, range: [1, 1.06], text: "hi", emojis: [] },
        { cueIndex: 1, range: [1.06, 1.4], text: "yo", emojis: [] },
      ]);
    });

    test("a normal clip keeps every cue, in order, with its emojis", () => {
      const line: Word[] = [["one", 1, 1.4], ["two", 1.5, 1.9], ["three", 2, 2.4], ["four", 2.5, 2.9], ["five", 3, 3.4]];
      const { layers } = captions([line], { wordsPerCue: 2 }, { "1500": { id: "fire" }, "3000": { id: "rocket" } });
      expect(layers).toEqual([
        { cueIndex: 0, range: [1, 1.9], text: "one two", emojis: ["fire"] },
        { cueIndex: 1, range: [2, 2.9], text: "three four", emojis: [] },
        { cueIndex: 2, range: [3, 3.4], text: "five", emojis: ["rocket"] },
      ]);
    });
  });

  describe("a Scene Block inserted inside a cue splits it into two real cues", () => {
    const WORDS = ["the", "biggest", "mistake", "people", "make", "is", "waiting", "until", "they", "feel", "ready", "today"];
    // Words start every 0.4 s from 0.2 s; four per cue, so the scene at 1.7 s cuts the first cue inside "people" (1.4-1.75).
    const planned = (presetId: string, sceneBlocks: unknown[]) => {
      const spans = WORDS.map((word, index) => ({ word, startSec: 0.2 + index * 0.4, endSec: 0.55 + index * 0.4, confidence: 1 }));
      const document = editorDocumentSchema.parse({
        version: 1, clipStartSec: 0, clipEndSec: 5.4,
        captionPreset: captionPresetSchema.parse({ ...getCaptionPresetById(presetId)!.preset, wordsPerCue: 4, emojis: true }),
        transcriptSlice: [{ index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: 0.2, endSec: 4.95, text: WORDS.join(" "), confidence: 1, words: spans }],
        studioEdits: studioEditsSchema.parse({ captionEmojis: { "1000": { id: "flame" } } }),
        brollUrl: null, deletedRanges: [], sceneBlocks,
      });
      const result = planWithEvidence({
        document, source: { identity: "source:inserted-cue", kind: "video", width: 1920, height: 1080, hasAudio: true },
        evidence: { layout: null }, assets: { backgroundImage: { state: "missing" } },
        targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
      });
      if (result.status === "invalid") throw new Error(result.error.code);
      return result.plan.targets[0]!.visualLayers.flatMap((layer) => (layer.kind === "caption" ? [layer] : []));
    };
    const scene = { schemaVersion: 1, id: "8ab9d330-688f-4574-932c-27ac661245c2", anchorSec: 1.7, durationSec: 2,
      content: { kind: "color", color: "#000000" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null };

    test.each(["electric", "headline", "reveal"])("%s: unique ordered cues, each with its own words' roles, keys, block and emojis", (presetId) => {
      const layers = planned(presetId, [scene]);
      expect(layers.map((layer) => layer.cueIndex)).toEqual([0, 1, 2, 3]);
      expect(layers.map((layer) => layer.words.map((word) => word.text.toLowerCase()).join(" "))).toEqual(["the biggest mistake people", "people", "make is waiting until", "they feel ready today"]);
      expect(layers.map((layer) => [layer.activeRange.startSec, layer.activeRange.endSec].map((sec) => Number(sec.toFixed(3))))).toEqual([[0.2, 1.7], [3.7, 3.75], [3.8, 5.35], [5.4, 6.95]]);
      // The flame's word ("mistake", 1.0 s) is before the scene: only the first side has it, at its own time.
      expect(layers.map((layer) => layer.emojis.map((emoji) => [emoji.id, emoji.atSec, emoji.order]))).toEqual([[["flame", 1, 0]], [], [], []]);
      for (const layer of layers) {
        const facts = layer.block ?? layer.scene;
        if (!facts) continue;
        expect(facts.roles).toHaveLength(layer.words.length);
        expect(facts.keys).toHaveLength(layer.words.length);
      }
      const [first, second] = layers;
      if (presetId === "electric") expect(layers.every((layer) => !layer.block && !layer.scene)).toBe(true);
      if (presetId === "headline") {
        expect(first!.block!.keys).toEqual(["200", "600", "1000", "1400"]);
        expect(second!.block).toMatchObject({ keys: ["1400"], texts: [first!.block!.texts[3]], roles: [first!.block!.roles[3]], rows: [[0]], seed: first!.block!.seed });
      }
      if (presetId === "reveal") {
        expect(first!.scene!.keys).toEqual(["200", "600", "1000", "1400"]);
        expect(second!.scene).toEqual({ keys: ["1400"], roles: [first!.scene!.roles[3]], speaker: 0 });
      }
    });

    test("a Caption Block's rows keep each word's row on its side", () => {
      const layers = planned("headline", [scene]);
      for (const layer of layers) {
        const rows = layer.block!.rows.flat();
        expect(rows).toEqual(layer.words.map((_, index) => index));
      }
    });

    test("a scene between cues leaves the cues whole and numbered as before", () => {
      const layers = planned("reveal", [{ ...scene, anchorSec: 1.8 }]);
      expect(layers.map((layer) => [layer.cueIndex, layer.words.length])).toEqual([[0, 4], [1, 4], [2, 4]]);
    });
  });

  test("plans caption masks and the shared edited-time censor audio schedule", () => {
    const censoredWord = {
      word: "Fuck!",
      startSec: 1,
      endSec: 1.5,
      confidence: 0.98,
    };
    const sourceWordId = autoCensorWordId({
      utteranceIndex: 0,
      wordIndex: 0,
      word: censoredWord,
      locale: "en",
    });
    const document = editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 0,
      clipEndSec: 4,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [{
        index: 0,
        speaker: 0,
        speakerLabel: "Speaker 1",
        startSec: 1,
        endSec: 1.5,
        text: "Fuck!",
        confidence: 0.98,
        words: [censoredWord],
      }],
      studioEdits: studioEditsSchema.parse({}),
      brollUrl: null,
      deletedRanges: [],
      censorSegments: [
        {
          schemaVersion: 1,
          id: "10000000-0000-4000-8000-000000000001",
          sourceWordIds: [sourceWordId],
          sourceStartSec: 1,
          sourceEndSec: 1.5,
          treatment: "caption_mask",
          paddingSec: 0,
          beepSettings: null,
          captionMaskPolicy: { replacement: "first_character", preservePunctuation: true },
          suggestionFingerprint: "a".repeat(64),
          policyVersion: "auto-censor-v1",
          enabled: true,
        },
        {
          schemaVersion: 1,
          id: "10000000-0000-4000-8000-000000000002",
          sourceWordIds: [sourceWordId],
          sourceStartSec: 1,
          sourceEndSec: 1.5,
          treatment: "beep",
          paddingSec: 0.08,
          beepSettings: { frequencyHz: 1_000, levelDb: -12 },
          captionMaskPolicy: null,
          suggestionFingerprint: "b".repeat(64),
          policyVersion: "auto-censor-v1",
          enabled: true,
        },
      ],
    });
    const result = planWithEvidence({
      document,
      source: { identity: "source:censor", kind: "video", width: 1920, height: 1080, hasAudio: true },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" } },
      targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });

    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.audioSchedule.censors).toEqual([{
      startSec: 0.92,
      endSec: 1.58,
      treatment: "beep",
      frequencyHz: 1_000,
      gain: 0.251189,
      fadeInSec: 0.015,
      fadeOutSec: 0.015,
    }]);
    const caption = result.plan.targets[0]?.visualLayers.find((layer) => layer.kind === "caption");
    expect(caption?.kind === "caption" ? caption.words[0]?.text : null).toBe("F***!");
  });

  test("plans one edited-time audio schedule for source, music, ducking, and sound effects", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 10,
      clipEndSec: 20,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [
        {
          index: 0,
          speaker: 0,
          speakerLabel: "Speaker 1",
          startSec: 10.5,
          endSec: 16,
          text: "One two three",
          confidence: 0.99,
          words: [
            { word: "One", startSec: 10.5, endSec: 11, confidence: 0.99 },
            { word: "two", startSec: 12.5, endSec: 13, confidence: 0.99 },
            { word: "three", startSec: 15, endSec: 16, confidence: 0.99 },
          ],
        },
      ],
      studioEdits: studioEditsSchema.parse({
        sourceAudio: { volume: 65, muted: false },
        music: {
          blocks: [
            {
              id: "bed",
              url: "https://example.com/music.mp3",
              startSec: 0,
              volume: 40,
              sourceStartSec: 3,
              fadeInSec: 5,
              fadeOutSec: 5,
            },
          ],
          ducking: true,
        },
        sfx: [
          {
            id: "sting",
            assetId: "11111111-1111-4111-8111-111111111111",
            startSec: 3,
            volume: 80,
          },
        ],
      }),
      brollUrl: null,
      deletedRanges: [{ startSec: 12, endSec: 14 }],
    });
    const result = planWithEvidence({
      document,
      source: {
        identity: "source:audio-schedule",
        kind: "video",
        width: 1920,
        height: 1080,
        hasAudio: true,
      },
      evidence: { layout: null },
      assets: {
        backgroundImage: { state: "missing" },
        music: { bed: { state: "available", ref: "music:bed" } },
        soundEffects: {
          sting: { state: "available", ref: "sfx:sting", durationSec: 0.75 },
        },
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
      ],
    });

    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.audioSchedule.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect({ ...result.plan.audioSchedule, fingerprint: undefined }).toEqual({
      fingerprint: undefined,
      outputFades: {
        fadeIn: { startSec: 0, endSec: 0.04 },
        fadeOut: { startSec: 7.88, endSec: 8 },
      },
      source: {
        sourceRef: "source:audio-schedule",
        available: true,
        activeRange: { startSec: 0, endSec: 8 },
        gain: 0.65,
        muted: false,
      },
      music: [
        {
          id: "bed",
          sourceRef: "music:bed",
          activeRange: { startSec: 0, endSec: 8 },
          gain: 0.4,
          sourceStartSec: 3,
          sourceDurationSec: null,
          loop: true,
          fades: {
            fadeIn: { startSec: 0, endSec: 4 },
            fadeOut: { startSec: 4, endSec: 8 },
          },
          ducking: {
            enabled: true,
            windows: [
              { startSec: 0.38, endSec: 1.12 },
              { startSec: 2.88, endSec: 4.12 },
            ],
            duckedGainFraction: 0.3,
            attackSec: 0.25,
            releaseSec: 0.4,
          },
        },
      ],
      soundEffects: [
        {
          id: "sting",
          sourceRef: "sfx:sting",
          activeRange: { startSec: 3, endSec: 3.75 },
          gain: 0.8,
        },
      ],
      censors: [],
    });
  });

  describe("music blocks", () => {
    const planMusic = (
      blocks: unknown[],
      assets: Record<string, unknown>,
      options: { clipEndSec?: number; ducking?: boolean; sceneBlocks?: unknown[] } = {},
    ) => {
      const result = planWithEvidence({
        document: editorDocumentSchema.parse({
          version: 1,
          clipStartSec: 0,
          clipEndSec: options.clipEndSec ?? 20,
          captionPreset: captionPresetSchema.parse({}),
          transcriptSlice: [],
          studioEdits: studioEditsSchema.parse({
            music: { blocks, ducking: options.ducking ?? false },
          }),
          brollUrl: null,
          deletedRanges: [],
          ...(options.sceneBlocks ? { sceneBlocks: options.sceneBlocks } : {}),
        }),
        source: {
          identity: "source:music-blocks",
          kind: "video",
          width: 1920,
          height: 1080,
          hasAudio: true,
        },
        evidence: { layout: null },
        assets: { backgroundImage: { state: "missing" }, music: assets as never },
        targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
      });
      if (result.status === "invalid") throw new Error(result.error.code);
      return result.plan;
    };
    const track = (id: string, extra: Record<string, unknown>) => ({
      id,
      url: `https://example.com/${id}.mp3`,
      ...extra,
    });

    test("maps blocks onto the composite clock and plays through an inserted scene", () => {
      const scene = (id: string, anchorSec: number) => ({
        schemaVersion: 1,
        id,
        anchorSec,
        durationSec: 2,
        content: { kind: "color", color: "#112233" },
        motion: { entrance: "none", exit: "none", durationSec: 0.5 },
        templateSnapshot: null,
      });
      // Composite anchors: a 2s scene before the clip, one at base 6 (composite 8).
      const plan = planMusic(
        [track("bed", { startSec: 4, endSec: 10 })],
        { bed: { state: "available", ref: "music:bed" } },
        {
          sceneBlocks: [
            scene("10000000-0000-4000-8000-0000000000a1", 0),
            scene("10000000-0000-4000-8000-0000000000a2", 8),
          ],
        },
      );
      expect(plan.audioSchedule.music[0]).toMatchObject({
        activeRange: { startSec: 6, endSec: 14 },
      });
    });

    test("plans one entry per available block with block-relative fades in plan time", () => {
      const plan = planMusic(
        [
          track("intro", { startSec: 2, endSec: 8, sourceStartSec: 5, volume: 60, fadeInSec: 1, fadeOutSec: 2 }),
          track("bed", { startSec: 8, volume: 20 }),
        ],
        {
          intro: { state: "available", ref: "music:intro", durationSec: 30 },
          bed: { state: "available", ref: "music:bed" },
        },
      );
      expect(plan.audioSchedule.music).toHaveLength(2);
      const [intro, bed] = plan.audioSchedule.music;
      expect(intro).toMatchObject({
        id: "intro",
        sourceRef: "music:intro",
        activeRange: { startSec: 2, endSec: 8 },
        gain: 0.6,
        sourceStartSec: 5,
        sourceDurationSec: 30,
        loop: true,
        fades: {
          fadeIn: { startSec: 2, endSec: 3 },
          fadeOut: { startSec: 6, endSec: 8 },
        },
      });
      expect(bed).toMatchObject({
        id: "bed",
        activeRange: { startSec: 8, endSec: 20 },
        gain: 0.2,
        sourceStartSec: 0,
        sourceDurationSec: null,
        fades: {
          fadeIn: { startSec: 8, endSec: 8 },
          fadeOut: { startSec: 20, endSec: 20 },
        },
      });
    });

    test("clamps a block to the clip end and skips one that starts at or past it", () => {
      const plan = planMusic(
        [track("a", { startSec: 15, endSec: 30 }), track("b", { startSec: 30 })],
        {
          a: { state: "available", ref: "music:a" },
          b: { state: "failed" },
        },
      );
      expect(plan.audioSchedule.music.map((entry) => entry.activeRange)).toEqual([
        { startSec: 15, endSec: 20 },
      ]);
      // The block past the end raises no notice either.
      expect(plan.notices).toEqual([]);
    });

    test("scales overlong fades to the block length, not the clip length", () => {
      const plan = planMusic(
        [track("a", { startSec: 4, endSec: 6, fadeInSec: 5, fadeOutSec: 5 })],
        { a: { state: "available", ref: "music:a" } },
      );
      expect(plan.audioSchedule.music[0]!.fades).toEqual({
        fadeIn: { startSec: 4, endSec: 5 },
        fadeOut: { startSec: 5, endSec: 6 },
      });
    });

    test("raises one notice per unavailable block and still plays the others", () => {
      const plan = planMusic(
        [track("a", { startSec: 0, endSec: 5 }), track("b", { startSec: 5, endSec: 9 }), track("c", { startSec: 9 })],
        {
          a: { state: "available", ref: "music:a" },
          b: { state: "pending" },
        },
      );
      expect(plan.audioSchedule.music.map((entry) => entry.id)).toEqual(["a"]);
      expect(plan.notices.map((notice) => [notice.code, notice.assetId])).toEqual([
        ["music_asset_pending", "b"],
        ["music_asset_unavailable", "c"],
      ]);
      expect(plan.fidelity).toBe("pending");
    });

    test("an empty lane plans no music and raises no notice", () => {
      const plan = planMusic([], {});
      expect(plan.audioSchedule.music).toEqual([]);
      expect(plan.notices).toEqual([]);
    });

    test("the audio fingerprint follows every block field", () => {
      const assets = { a: { state: "available", ref: "music:a" } };
      const base = { startSec: 1, endSec: 9, sourceStartSec: 0, volume: 35, fadeInSec: 0, fadeOutSec: 0 };
      const fingerprint = (extra: Record<string, unknown>) =>
        planMusic([track("a", { ...base, ...extra })], assets).audioSchedule.fingerprint;
      const reference = fingerprint({});
      expect(fingerprint({})).toBe(reference);
      for (const change of [
        { startSec: 2 },
        { endSec: 10 },
        { sourceStartSec: 3 },
        { volume: 50 },
        { fadeInSec: 1 },
        { fadeOutSec: 1 },
      ]) {
        expect(fingerprint(change)).not.toBe(reference);
      }
    });

    test("every block shares the clip-wide ducking windows", () => {
      const plan = planMusic(
        [track("a", { startSec: 0, endSec: 8 }), track("b", { startSec: 8 })],
        {
          a: { state: "available", ref: "music:a" },
          b: { state: "available", ref: "music:b" },
        },
        { ducking: true },
      );
      const [a, b] = plan.audioSchedule.music;
      expect(a!.ducking.enabled).toBe(true);
      expect(b!.ducking).toEqual(a!.ducking);
    });
  });

  test("scales boundary fades for sub-160ms clips so export filters never overlap", () => {
    const result = planWithEvidence({
      document: editorDocumentSchema.parse({
    version: 1,
        clipStartSec: 0,
        clipEndSec: 0.1,
        captionPreset: captionPresetSchema.parse({}),
        transcriptSlice: [],
        studioEdits: studioEditsSchema.parse({}),
        brollUrl: null,
        deletedRanges: [],
      }),
      source: {
        identity: "source:short-audio-fades",
        kind: "video",
        width: 1920,
        height: 1080,
        hasAudio: true,
      },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" } },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
      ],
    });

    if (result.status === "invalid") throw new Error(result.error.code);
    const { fadeIn, fadeOut } = result.plan.audioSchedule.outputFades;
    expect(fadeIn.endSec).toBeCloseTo(fadeOut.startSec, 8);
    expect(fadeOut.endSec).toBeLessThan(0.16);
    expect(fadeIn.endSec - fadeIn.startSec).toBeGreaterThan(0);
    expect(fadeOut.endSec - fadeOut.startSec).toBeGreaterThan(0);
  });

  test("keeps the audio schedule fingerprint isolated from unrelated visual edits", () => {
    const audioEdits = {
      sourceAudio: { volume: 75, muted: false },
      music: {
        blocks: [
          {
            id: "bed",
            url: "https://example.com/bed.mp3",
            startSec: 0,
            volume: 30,
            sourceStartSec: 2,
            fadeInSec: 1,
            fadeOutSec: 1,
          },
        ],
      },
    };
    const makeDocument = (withVisualEdit: boolean) =>
      editorDocumentSchema.parse({
    version: 1,
        clipStartSec: 0,
        clipEndSec: 12,
        captionPreset: captionPresetSchema.parse(
          withVisualEdit ? { highlightColor: "#FFCC00" } : {},
        ),
        transcriptSlice: [],
        studioEdits: studioEditsSchema.parse({
          ...audioEdits,
          ...(withVisualEdit
            ? {
                textLayers: [
                  {
                    id: "visual-only",
                    text: "Visual edit",
                    startSec: 1,
                    endSec: 4,
                    positionX: 50,
                    positionY: 20,
                  },
                ],
              }
            : {}),
        }),
        brollUrl: withVisualEdit ? "https://example.com/broll.mp4" : null,
        deletedRanges: [],
      });
    const plan = (withVisualEdit: boolean) =>
      planWithEvidence({
        document: makeDocument(withVisualEdit),
        source: {
          identity: "source:fingerprint-isolation",
          kind: "video",
          width: 1920,
          height: 1080,
          hasAudio: true,
        },
        evidence: { layout: null },
        assets: {
          backgroundImage: { state: "missing" },
          music: { bed: { state: "available", ref: "music:stable" } },
          ...(withVisualEdit
            ? {
                broll: {
                  state: "available" as const,
                  placements: [
                    {
                      id: "visual-only",
                      ref: "broll:visual-only",
                      startSec: 2,
                      endSec: 5,
                    },
                  ],
                },
              }
            : {}),
        },
        targets: [
          { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
        ],
      });

    const before = plan(false);
    const after = plan(true);
    if (before.status === "invalid" || after.status === "invalid") {
      throw new Error("expected valid plans");
    }
    expect(after.plan.fingerprint).not.toBe(before.plan.fingerprint);
    expect(after.plan.audioSchedule).toEqual(before.plan.audioSchedule);
  });

  test("omits unavailable optional audio independently and scopes stable notices", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 0,
      clipEndSec: 10,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({
        music: {
          blocks: [
            {
              id: "bed",
              assetId: "11111111-1111-4111-8111-111111111111",
              startSec: 0,
              volume: 35,
            },
          ],
        },
        sfx: [
          {
            id: "impact",
            assetId: "22222222-2222-4222-8222-222222222222",
            startSec: 4,
            volume: 90,
          },
        ],
      }),
      brollUrl: null,
      deletedRanges: [],
    });
    const result = planWithEvidence({
      document,
      source: {
        identity: "source:optional-audio",
        kind: "video",
        width: 1920,
        height: 1080,
        hasAudio: false,
      },
      evidence: { layout: null },
      assets: {
        backgroundImage: { state: "missing" },
        music: { bed: { state: "failed" } },
        soundEffects: { impact: { state: "pending" } },
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
        { id: "square", aspectRatio: "1:1", width: 1080, height: 1080 },
      ],
    });

    expect(result.status).toBe("pending");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.audioSchedule).toMatchObject({
      source: { available: false, muted: false },
      music: [],
      soundEffects: [],
    });
    expect(result.plan.notices).toEqual([
      ...["vertical", "square"].map((targetId) => ({
        code: "music_asset_unavailable",
        fidelity: "degraded" as const,
        targetId,
        sceneId: null,
        userActionPossible: true,
        assetId: "bed",
      })),
      ...["vertical", "square"].map((targetId) => ({
        code: "sound_effect_asset_pending",
        fidelity: "pending" as const,
        targetId,
        sceneId: null,
        userActionPossible: false,
        assetId: "impact",
      })),
    ]);
  });

  test("degrades an available SFX fact whose duration cannot own a stop time", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 0,
      clipEndSec: 5,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({
        sfx: [
          {
            id: "invalid-duration",
            assetId: "22222222-2222-4222-8222-222222222222",
            startSec: 1,
            volume: 90,
          },
        ],
      }),
      brollUrl: null,
      deletedRanges: [],
    });
    const result = planWithEvidence({
      document,
      source: {
        identity: "source:invalid-sfx-duration",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { layout: null },
      assets: {
        backgroundImage: { state: "missing" },
        soundEffects: {
          "invalid-duration": {
            state: "available",
            ref: "sfx:invalid-duration",
            durationSec: Number.NaN,
          },
        },
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
      ],
    });

    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.fidelity).toBe("degraded");
    expect(result.plan.audioSchedule.soundEffects).toEqual([]);
    expect(result.plan.notices).toContainEqual({
      code: "sound_effect_asset_unavailable",
      fidelity: "degraded",
      targetId: "vertical",
      sceneId: null,
      userActionPossible: true,
      assetId: "invalid-duration",
    });
  });

  test("keeps every planned audio range finite, ordered, clipped, capped, and deterministic", () => {
    const words = Array.from({ length: MAX_DUCKING_WINDOWS * 3 }, (_, index) => ({
      word: `w${index}`,
      startSec: index * 1.5,
      endSec: index * 1.5 + 0.2,
      confidence: 0.99,
    }));
    const duration = words.at(-1)!.endSec + 1;
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 0,
      clipEndSec: duration,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [
        {
          index: 0,
          speaker: 0,
          speakerLabel: "Speaker 1",
          startSec: 0,
          endSec: duration,
          text: words.map((word) => word.word).join(" "),
          confidence: 0.99,
          words,
        },
      ],
      studioEdits: studioEditsSchema.parse({
        music: {
          blocks: [
            {
              id: "bed",
              url: "https://example.com/music.mp3",
              startSec: 0,
              volume: 100,
              fadeInSec: 5,
              fadeOutSec: 5,
            },
          ],
          ducking: true,
        },
        sfx: Array.from({ length: 20 }, (_, index) => ({
          id: `sfx-${index}`,
          assetId: `${String(index + 1).padStart(8, "0")}-1111-4111-8111-111111111111`,
          startSec: Math.min(duration, index * 3),
          volume: index % 2 === 0 ? 0 : 100,
        })),
      }),
      brollUrl: null,
      deletedRanges: [],
    });
    const assets = {
      backgroundImage: { state: "missing" as const },
      music: { bed: { state: "available" as const, ref: "music:bounded" } },
      soundEffects: Object.fromEntries(
        document.studioEdits.sfx.map((placement) => [
          placement.id,
          {
            state: "available" as const,
            ref: `sfx:${placement.id}`,
            durationSec: 0.5,
          },
        ]),
      ),
    };
    const input = {
      document,
      source: {
        identity: "source:bounded-audio",
        kind: "video" as const,
        width: 1920,
        height: 1080,
        hasAudio: true,
      },
      evidence: { layout: null },
      assets,
      targets: [
        { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 },
      ],
    };
    const first = planWithEvidence(input);
    const second = planWithEvidence(input);
    if (first.status === "invalid" || second.status === "invalid") {
      throw new Error("expected valid bounded audio plans");
    }
    const schedule = first.plan.audioSchedule;
    expect(schedule).toEqual(second.plan.audioSchedule);
    expect(schedule.soundEffects).toHaveLength(20);
    expect(schedule.music).toHaveLength(1);
    const bed = schedule.music[0]!;
    expect(bed.ducking.windows.length).toBeLessThanOrEqual(MAX_DUCKING_WINDOWS);
    const ranges = [
      schedule.source.activeRange,
      bed.activeRange,
      bed.fades.fadeIn,
      bed.fades.fadeOut,
      ...bed.ducking.windows,
      ...schedule.soundEffects.map((effect) => effect.activeRange),
    ];
    for (const range of ranges) {
      expect(Number.isFinite(range.startSec)).toBe(true);
      expect(Number.isFinite(range.endSec)).toBe(true);
      expect(range.startSec).toBeGreaterThanOrEqual(0);
      expect(range.endSec).toBeGreaterThanOrEqual(range.startSec);
      expect(range.endSec).toBeLessThanOrEqual(schedule.source.activeRange.endSec);
    }
  });

  test("plans audio-only input as the existing audiogram and makes unsupported backgrounds explicit", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 0,
      clipEndSec: 12,
      captionPreset: captionPresetSchema.parse({ highlightColor: "#00FF88" }),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({
        background: {
          imageUrl: "https://example.com/background.jpg",
          scenes: [
            { id: "image-look", aspectRatio: "9:16", startSec: 0, endSec: 12, style: "image", blur: 30, color: "#123456", cornerPct: 0, paddingPct: 0 },
          ],
        },
      }),
      brollUrl: null,
      deletedRanges: [],
    });
    const result = planWithEvidence({
      document,
      source: {
        identity: "source:podcast",
        kind: "audio",
        width: 0,
        height: 0,
        hasAudio: true,
      },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "available", ref: "background:one" } },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
      ],
    });

    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.targets[0]).toMatchObject({
      kind: "audiogram",
      scenes: [
        {
          startSec: 0,
          endSec: 12,
          layers: [
            {
              kind: "audiogram",
              sourceRef: "source:podcast",
              backgroundColor: "#0F172A",
              waveformColor: "#00FF88",
              waveformHeightRatio: 0.42,
              destination: { x: 0, y: 0, width: 1080, height: 1920 },
            },
          ],
        },
      ],
    });
    expect(result.plan.notices).toEqual([
      {
        code: "audio_only_background_unsupported",
        fidelity: "degraded",
        targetId: "vertical",
        sceneId: null,
        userActionPossible: true,
      },
    ]);
  });

  test("classifies exact, pending, degraded, and invalid composition fidelity", () => {
    const base = {
      document: centerDocument(),
      source: {
        identity: "source:fidelity",
        kind: "video" as const,
        width: 1920,
        height: 1080,
      },
      assets: { backgroundImage: { state: "missing" as const } },
      targets: [
        { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 },
      ],
    };
    const exact = planWithEvidence({
      ...base,
      evidence: { layout: null },
    });
    const pending = planClipComposition({
      ...base,
      evidence: { layout: null },
    });
    const degraded = planClipComposition({
      ...base,
      evidence: {
        layout: {
          version: 2,
          engine: "scene-evidence-v3",
          sourceIdentity: "source:fidelity",
          analyzedAtISO: "2026-12-04T00:00:00.000Z",
          state: "failed",
          reason: "detection_unavailable",
        },
      },
    });
    const invalid = planWithEvidence({
      ...base,
      targets: [],
      evidence: { layout: null },
    });

    expect(exact.status === "invalid" ? null : exact.plan.fidelity).toBe("exact");
    expect(pending.status === "invalid" ? null : pending.plan.fidelity).toBe(
      "pending",
    );
    expect(degraded.status === "invalid" ? null : degraded.plan.fidelity).toBe(
      "degraded",
    );
    expect(invalid).toEqual({ status: "invalid", error: { code: "invalid_target" } });
    expect(pending.status === "invalid" ? [] : pending.plan.notices).toEqual([
      { code: "layout_analyzing", fidelity: "pending", targetId: "vertical", sceneId: null, userActionPossible: false },
    ]);
    expect(degraded.status === "invalid" ? [] : degraded.plan.notices).toEqual([
      { code: "layout_detection_unavailable", fidelity: "degraded", targetId: "vertical", sceneId: null, userActionPossible: false },
    ]);
    // Without evidence every target still shows one centred Fill scene.
    if (pending.status === "invalid") throw new Error(pending.error.code);
    expect(pending.plan.targets[0]!.scenes).toHaveLength(1);
    expect(pending.plan.targets[0]!.scenes[0]!.layout).toMatchObject({ kind: "fill", source: "ai", editId: null });
  });

  test("splices inserted scenes into one contiguous preview and render timeline", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      ...centerDocument(),
      sceneBlocks: [
        { id: "8ab9d330-688f-4574-932c-27ac661245c1", schemaVersion: 1, anchorSec: 0, durationSec: 2, content: { kind: "text", text: "Opening", fontFamily: "Arial", fontAsset: null, color: "#FFFFFF", backgroundColor: "#111827" }, motion: { entrance: "fade", exit: "fade" }, templateSnapshot: null },
        { id: "d8ab95f8-fc16-4e60-814e-69762a59a99b", schemaVersion: 1, anchorSec: 6, durationSec: 1, content: { kind: "color", color: "#1D4ED8" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null },
      ],
    });
    const result = planWithEvidence({
      document,
      source: { identity: "source:scenes", kind: "video", width: 1920, height: 1080 },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" } },
      targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });
    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error("expected scene plan");
    expect(result.plan.editedDurationSec).toBe(11);
    const scenes = result.plan.targets[0]!.scenes;
    expect(scenes.map((scene) => [scene.startSec, scene.endSec])).toEqual([
      [0, 2], [2, 6], [6, 7], [7, 11],
    ]);
    expect(scenes.filter((scene) => scene.layers[0]?.kind === "inserted-scene")).toHaveLength(2);
  });

  describe("a default intro and outro land on the exact source boundaries", () => {
    const colorScene = (id: string, durationSec: number) => ({
      id, schemaVersion: 1 as const, anchorSec: 0, durationSec,
      content: { kind: "color" as const, color: "#112233" },
      motion: { entrance: "none" as const, exit: "none" as const }, templateSnapshot: null,
    });
    const intro = colorScene("5ce4e000-0000-4000-8000-000000000001", 3);
    const outro = colorScene("5ce4e000-0000-4000-8000-000000000002", 2);
    const scenesFor = (clipEndSec: number, defaults: Parameters<typeof insertDefaultSceneBlocks>[1]) => {
      const document = insertDefaultSceneBlocks(editorDocumentSchema.parse({
        version: 1, clipStartSec: 0, clipEndSec, captionPreset: captionPresetSchema.parse({}), transcriptSlice: [],
        studioEdits: studioEditsSchema.parse({}), brollUrl: null, deletedRanges: [],
      }), defaults);
      const result = planWithEvidence({
        document,
        source: { identity: "source:defaults", kind: "video", width: 1920, height: 1080 },
        evidence: { layout: null },
        assets: { backgroundImage: { state: "missing" } },
        targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
      });
      if (result.status === "invalid") throw new Error(result.error.code);
      return result.plan.targets[0]!.scenes;
    };

    test("a 30.002 s clip with an intro and outro splits off no zero-length source scene", () => {
      // 30.002 + 3 - 3 rounds to 30.001999999999995 when the outro anchor is recovered.
      const scenes = scenesFor(30.002, { intro, outro });
      expect(scenes.map((scene) => scene.sourceRange)).toEqual([null, { startSec: 0, endSec: 30.002 }, null]);
      expect(scenes.every((scene) => scene.endSec > scene.startSec)).toBe(true);
      expect(scenes[1]!.endSec).toBeCloseTo(scenes[2]!.startSec, 9);
    });

    test("an intro alone keeps the whole source after it", () => {
      const scenes = scenesFor(30.002, { intro, outro: null });
      expect(scenes.map((scene) => [scene.startSec, scene.sourceRange])).toEqual([
        [0, null], [3, { startSec: 0, endSec: 30.002 }],
      ]);
    });

    test("an outro alone keeps the whole source before it", () => {
      const scenes = scenesFor(30.002, { intro: null, outro });
      expect(scenes.map((scene) => scene.sourceRange)).toEqual([{ startSec: 0, endSec: 30.002 }, null]);
    });
  });

  test("fits inserted Scene text into target-specific plan geometry", () => {
    const document = editorDocumentSchema.parse({
      ...centerDocument(),
      sceneBlocks: [
        {
          id: "8ab9d330-688f-4574-932c-27ac661245c1",
          schemaVersion: 1,
          anchorSec: 0,
          durationSec: 2,
          content: {
            kind: "text",
            text: "Opening",
            fontFamily: "Arial",
            fontAsset: null,
            color: "#FFFFFF",
            backgroundColor: "#111827",
          },
          motion: { entrance: "none", exit: "none" },
          templateSnapshot: null,
        },
      ],
    });
    const result = planWithEvidence({
      document,
      source: {
        identity: "source:fitted-scene-text",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" } },
      targets: [
        {
          id: "vertical",
          aspectRatio: "9:16",
          width: 1080,
          height: 1920,
        },
      ],
    });

    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.version).toBe(1);
    expect(result.plan.targets[0]?.scenes[0]?.layers[0]).toMatchObject({
      kind: "inserted-scene",
      textRender: {
        lines: ["Opening"],
        fontSizePx: 108,
        lineHeightPx: 113,
        maxWidthPx: 886,
      },
    });
  });

  test("normalizes whitespace and wraps Scene copy at word boundaries before shrinking", () => {
    const document = editorDocumentSchema.parse({
      ...centerDocument(),
      sceneBlocks: [
        {
          id: "8ab9d330-688f-4574-932c-27ac661245c1",
          schemaVersion: 1,
          anchorSec: 0,
          durationSec: 2,
          content: {
            kind: "text",
            text: "  The\tquick\n\n brown  ",
            fontFamily: "Arial",
            fontAsset: null,
            color: "#FFFFFF",
            backgroundColor: "#111827",
          },
          motion: { entrance: "none", exit: "none" },
          templateSnapshot: null,
        },
      ],
    });
    const result = planWithEvidence({
      document,
      source: {
        identity: "source:wrapped-scene-text",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" } },
      targets: [
        {
          id: "vertical",
          aspectRatio: "9:16",
          width: 1080,
          height: 1920,
        },
      ],
    });

    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.targets[0]?.scenes[0]?.layers[0]).toMatchObject({
      kind: "inserted-scene",
      textRender: {
        lines: ["The quick", "brown"],
        fontSizePx: 108,
        lineHeightPx: 113,
        maxWidthPx: 886,
      },
    });
  });

  test("keeps Unicode graphemes intact while hard-wrapping an oversized word", () => {
    const graphemeGroup = "e\u0301👨‍👩‍👧‍👦新";
    const text = graphemeGroup.repeat(4);
    const document = editorDocumentSchema.parse({
      ...centerDocument(),
      sceneBlocks: [
        {
          id: "8ab9d330-688f-4574-932c-27ac661245c1",
          schemaVersion: 1,
          anchorSec: 0,
          durationSec: 2,
          content: {
            kind: "text",
            text,
            fontFamily: "Arial",
            fontAsset: null,
            color: "#FFFFFF",
            backgroundColor: "#111827",
          },
          motion: { entrance: "none", exit: "none" },
          templateSnapshot: null,
        },
      ],
    });
    const result = planWithEvidence({
      document,
      source: {
        identity: "source:unicode-scene-text",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" } },
      targets: [
        {
          id: "square",
          aspectRatio: "1:1",
          width: 100,
          height: 100,
        },
      ],
    });

    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.targets[0]?.scenes[0]?.layers[0]).toMatchObject({
      kind: "inserted-scene",
      textRender: {
        lines: [
          `${graphemeGroup.repeat(2)}e\u0301👨‍👩‍👧‍👦`,
          `新${graphemeGroup}`,
        ],
        fontSizePx: 10,
        lineHeightPx: 11,
        maxWidthPx: 82,
      },
    });
  });

  test("rejects text that cannot fit at the target-scaled readable minimum", () => {
    const sceneId = "8ab9d330-688f-4574-932c-27ac661245c1";
    const document = editorDocumentSchema.parse({
      ...centerDocument(),
      sceneBlocks: [
        {
          id: sceneId,
          schemaVersion: 1,
          anchorSec: 0,
          durationSec: 2,
          content: {
            kind: "text",
            text: "W".repeat(500),
            fontFamily: "Arial",
            fontAsset: null,
            color: "#FFFFFF",
            backgroundColor: "#111827",
          },
          motion: { entrance: "none", exit: "none" },
          templateSnapshot: null,
        },
      ],
    });

    expect(planWithEvidence({
      document,
      source: {
        identity: "source:unfit-scene-text",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" } },
      targets: [
        {
          id: "tiny",
          aspectRatio: "1:1",
          width: 2,
          height: 2,
        },
      ],
    })).toEqual({
      status: "invalid",
      error: {
        code: "text_scene_unfit",
        targetId: "tiny",
        sceneId,
      },
    });
  });

  test("fits 500 characters deterministically across every output target", () => {
    const phrase = "مرحبا بالعالم 新产品发布 🚀 The quick brown fox ";
    const text = `${phrase.repeat(10)}${"W".repeat(70)}`;
    expect(text.length).toBe(500);
    const document = editorDocumentSchema.parse({
      ...centerDocument(),
      sceneBlocks: [
        {
          id: "8ab9d330-688f-4574-932c-27ac661245c1",
          schemaVersion: 1,
          anchorSec: 0,
          durationSec: 2,
          content: {
            kind: "text",
            text,
            fontFamily: "Arial",
            fontAsset: null,
            color: "#FFFFFF",
            backgroundColor: "#111827",
          },
          motion: { entrance: "none", exit: "none" },
          templateSnapshot: null,
        },
      ],
    });
    const input = {
      document,
      source: {
        identity: "source:maximum-scene-text",
        kind: "video" as const,
        width: 1920,
        height: 1080,
      },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" as const } },
      targets: [
        { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 },
        { id: "square", aspectRatio: "1:1" as const, width: 1080, height: 1080 },
        { id: "landscape", aspectRatio: "16:9" as const, width: 1920, height: 1080 },
        { id: "portrait", aspectRatio: "4:5" as const, width: 1080, height: 1350 },
      ],
    };
    const first = planWithEvidence(input);
    const second = planWithEvidence(input);

    if (first.status === "invalid" || second.status === "invalid") {
      throw new Error("expected fitted maximum Scene text");
    }
    expect(second.plan.fingerprint).toBe(first.plan.fingerprint);
    expect(first.plan.targets.map((target) => {
      const layer = target.scenes[0]?.layers[0];
      if (layer?.kind !== "inserted-scene" || !layer.textRender) {
        throw new Error("expected planned Scene text");
      }
      return {
        targetId: target.id,
        copyWithoutWhitespace: layer.textRender.lines.join("").replace(/\s/gu, ""),
        fontSizePx: layer.textRender.fontSizePx,
        maxWidthPx: layer.textRender.maxWidthPx,
      };
    })).toEqual([
      { targetId: "vertical", copyWithoutWhitespace: text.replace(/\s/gu, ""), fontSizePx: 57, maxWidthPx: 886 },
      { targetId: "square", copyWithoutWhitespace: text.replace(/\s/gu, ""), fontSizePx: 44, maxWidthPx: 886 },
      { targetId: "landscape", copyWithoutWhitespace: text.replace(/\s/gu, ""), fontSizePx: 56, maxWidthPx: 1574 },
      { targetId: "portrait", copyWithoutWhitespace: text.replace(/\s/gu, ""), fontSizePx: 46, maxWidthPx: 886 },
    ]);
  });

  test("reports frozen Scene media and Brand fonts that cannot be resolved", () => {
    const imageSceneId = "55ac909b-05d4-4da5-8e93-1656c6fbf03f";
    const textSceneId = "3db8cd27-ab96-4dd8-a0c9-46228962fc4f";
    const document = editorDocumentSchema.parse({
      ...centerDocument(),
      sceneBlocks: [
        {
          id: imageSceneId,
          schemaVersion: 1,
          anchorSec: 0,
          durationSec: 1,
          content: {
            kind: "image",
            asset: {
              kind: "visual_asset",
              id: "8e1c60dd-7355-4d20-a807-2ec78106b30e",
              fingerprint: "a".repeat(64),
            },
            fit: "cover",
            backgroundColor: "#000000",
          },
          motion: { entrance: "none", exit: "none" },
          templateSnapshot: null,
        },
        {
          id: textSceneId,
          schemaVersion: 1,
          anchorSec: 2,
          durationSec: 1,
          content: {
            kind: "text",
            text: "Brand opener",
            fontFamily: "Brand Display",
            fontAsset: {
              kind: "brand_font",
              id: "578a2ead-ee6a-4b73-a11e-e7f42d7f0a9a",
              fingerprint: "b".repeat(64),
            },
            color: "#FFFFFF",
            backgroundColor: "#111827",
          },
          motion: { entrance: "fade", exit: "fade" },
          templateSnapshot: null,
        },
      ],
    });
    const result = planWithEvidence({
      document,
      source: { identity: "source:missing-scenes", kind: "video", width: 1920, height: 1080 },
      evidence: { layout: null },
      assets: {
        backgroundImage: { state: "missing" },
        sceneVisuals: { [imageSceneId]: { state: "failed" } },
        sceneFonts: { [textSceneId]: { state: "pending" } },
      },
      targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });
    expect(result.status).toBe("pending");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.notices).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "scene_asset_unavailable", sceneId: imageSceneId }),
      expect.objectContaining({ code: "scene_font_pending", sceneId: textSceneId }),
    ]));
  });

  test.each([
    { position: "bottom", positionY: undefined, normalY: 72, stackedY: 50 },
    { position: "bottom", positionY: 65, normalY: 65, stackedY: 65 },
    { position: "top", positionY: undefined, normalY: 20, stackedY: 20 },
    { position: "center", positionY: undefined, normalY: 50, stackedY: 50 },
  ] as const)("keeps captions clear of stacked speakers while honoring $position at $positionY", ({ position, positionY, normalY, stackedY }) => {
    const source = { identity: "source:caption-seam", kind: "video" as const, width: 1920, height: 1080 };
    const document = editorDocumentSchema.parse({
      version: 1, clipStartSec: 0, clipEndSec: 5,
      captionPreset: captionPresetSchema.parse({ position, positionY }),
      transcriptSlice: [0.2, 1.2, 3.2].map((startSec, index) => ({
        index, speaker: 0, speakerLabel: "A", startSec, endSec: startSec + 0.4,
        text: "Hello", confidence: null,
        words: [{ word: "Hello", startSec, endSec: startSec + 0.4, confidence: null }],
      })),
      brollUrl: null, deletedRanges: [],
    });
    const evidence = layoutEvidenceFixture({
      sourceIdentity: source.identity, document,
      scenes: [
        { startSec: 0, endSec: 1, subjects: [{ cx: 0.5 }] },
        { startSec: 1, endSec: 3, subjects: [{ cx: 0.25 }, { cx: 0.75 }] },
        { startSec: 3, endSec: 5, subjects: [{ cx: 0.5 }] },
      ],
    });
    const result = planWithEvidence({
      document, source,
      evidence: { layout: evidence },
      assets: { backgroundImage: { state: "missing" } },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
        { id: "square", aspectRatio: "1:1", width: 1080, height: 1080 },
      ],
    });
    if (result.status === "invalid") throw new Error(result.error.code);
    const anchors = result.plan.targets.map((target) => target.visualLayers
      .filter((layer) => layer.kind === "caption").map((layer) => layer.anchor.yPct));
    expect(anchors).toEqual([[normalY, stackedY, normalY], [normalY, normalY, normalY]]);
  });

  test("rejects empty, duplicate, odd, or excessive target sets", () => {
    const base = {
      document: centerDocument(),
      source: { identity: "source", kind: "video" as const, width: 1920, height: 1080 },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" as const } },
    };
    const target = { id: "one", aspectRatio: "9:16" as const, width: 1080, height: 1920 };
    expect(planWithEvidence({ ...base, targets: [] })).toMatchObject({ status: "invalid", error: { code: "invalid_target" } });
    expect(planWithEvidence({ ...base, targets: [target, target] })).toMatchObject({ status: "invalid", error: { code: "invalid_target" } });
    expect(planWithEvidence({ ...base, targets: [{ ...target, height: 1919 }] })).toMatchObject({ status: "invalid", error: { code: "invalid_target" } });
    expect(planWithEvidence({ ...base, targets: Array.from({ length: 5 }, (_, index) => ({ ...target, id: `${index}` })) })).toMatchObject({ status: "invalid", error: { code: "too_many_targets" } });
  });

  test("plans resolved B-roll windows as edited-time layers over the existing base composition", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 10,
      clipEndSec: 20,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({}),
      brollUrl: "https://example.com/cutaway.mp4",
      deletedRanges: [{ startSec: 13, endSec: 15 }],
    });
    const result = planWithEvidence({
      document,
      source: {
        identity: "source:broll",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { layout: null },
      assets: {
        backgroundImage: { state: "missing" },
        broll: {
          state: "available",
          placements: [
            {
              id: "manual-1",
              ref: "broll:manual-1",
              startSec: 2,
              endSec: 5.5,
            },
          ],
        },
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
      ],
    });

    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.editedDurationSec).toBe(8);
    expect(result.plan.targets[0]?.scenes.map((scene) => [
      scene.startSec,
      scene.endSec,
      scene.layers.map((layer) => layer.kind),
    ])).toEqual([
      // The faceless evidence scene is Fit, so its blurred background sits under the source.
      [0, 2, ["background", "source-video"]],
      [2, 5.5, ["background", "source-video", "broll-video"]],
      [5.5, 8, ["background", "source-video"]],
    ]);
    expect(result.plan.targets[0]?.scenes[1]?.layers.find((layer) => layer.kind === "broll-video")).toEqual({
      id: "layer:broll:manual-1:vertical",
      kind: "broll-video",
      sourceRef: "broll:manual-1",
      activeRange: { startSec: 2, endSec: 5.5 },
      destination: { x: 0, y: 0, width: 1080, height: 1920 },
      fit: "cover",
      rotationDeg: 0,
      opacity: 1,
      zIndex: 20,
      audio: "source",
    });
  });

  test("plans a generated still as a B-roll image layer without provider URLs in the document", () => {
    const document = editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 0,
      clipEndSec: 10,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({
        visualBroll: [{
          id: "00000000-0000-4000-8000-000000000001",
          asset: {
            kind: "visual_asset",
            id: "00000000-0000-4000-8000-000000000002",
            fingerprint: "a".repeat(64),
          },
          startSec: 2,
          endSec: 6,
          fit: "cover",
        }],
      }),
      brollUrl: null,
      deletedRanges: [],
    });
    const result = planWithEvidence({
      document,
      source: { identity: "source:generated-still", kind: "video", width: 1920, height: 1080 },
      evidence: { layout: null },
      assets: {
        backgroundImage: { state: "missing" },
        broll: {
          state: "available",
          placements: [{ id: "generated-1", ref: "visual_asset:still", kind: "image", startSec: 2, endSec: 6 }],
        },
      },
      targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });

    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.targets[0]?.scenes[1]?.layers.find((layer) => layer.kind === "broll-image")).toMatchObject({
      kind: "broll-image",
      sourceRef: "visual_asset:still",
      activeRange: { startSec: 2, endSec: 6 },
    });
  });

  test("omits failed optional B-roll without degrading the requested base mode", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      ...centerDocument(),
      brollUrl: "https://example.com/missing.mp4",
    });
    const result = planWithEvidence({
      document,
      source: { identity: "source:broll-missing", kind: "video", width: 1920, height: 1080 },
      evidence: { layout: null },
      assets: {
        backgroundImage: { state: "missing" },
        broll: { state: "failed" },
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
      ],
    });

    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.targets[0]?.kind).toBe("video");
    expect(result.plan.targets[0]?.scenes).toHaveLength(1);
    expect(result.plan.notices).toContainEqual({
      code: "broll_asset_unavailable",
      fidelity: "degraded",
      targetId: "vertical",
      sceneId: null,
      userActionPossible: true,
    });
  });

  test("plans the complete timed visual stack in edited time and omits only an unavailable logo", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 10,
      clipEndSec: 20,
      captionPreset: captionPresetSchema.parse({
        position: "bottom",
        positionX: 42,
        visible: true,
      }),
      transcriptSlice: [
        {
          index: 0,
          speaker: 0,
          speakerLabel: "Speaker 1",
          startSec: 10.5,
          endSec: 16,
          text: "One two three four",
          confidence: 0.99,
          words: [
            { word: "One", startSec: 10.5, endSec: 11, confidence: 0.99 },
            { word: "two", startSec: 11, endSec: 11.5, confidence: 0.99 },
            { word: "three", startSec: 12.5, endSec: 13, confidence: 0.99 },
            { word: "four", startSec: 15, endSec: 16, confidence: 0.99 },
          ],
        },
      ],
      studioEdits: studioEditsSchema.parse({
        textLayers: [
          {
            id: "hook",
            text: "Read this",
            startSec: 1,
            endSec: 7,
            positionX: 25,
            positionY: 20,
            widthPct: 60,
            style: { font: "Montserrat", fontSize: 44, italic: true, background: { color: "#111111", opacity: 0.8, corners: "square", display: "block" } },
          },
        ],
      }),
      brollUrl: null,
      deletedRanges: [{ startSec: 12, endSec: 14 }],
    });
    const common = {
      document,
      source: {
        identity: "source:visual-stack",
        kind: "video" as const,
        width: 1920,
        height: 1080,
      },
      evidence: { layout: null },
      targets: [
        {
          id: "vertical",
          aspectRatio: "9:16" as const,
          width: 1080,
          height: 1920,
          outputTreatment: { resolution: "720p" as const, watermark: true },
        },
        {
          id: "horizontal",
          aspectRatio: "16:9" as const,
          width: 1920,
          height: 1080,
          outputTreatment: { resolution: "1080p" as const, watermark: false },
        },
      ],
    };

    const available = planWithEvidence({
      ...common,
      assets: {
        backgroundImage: { state: "missing" as const },
        logo: {
          state: "available" as const,
          ref: "logo:brand",
          settings: {
            enabled: true,
            position: "top-right" as const,
            opacity: 80,
            scalePct: 12,
            center: null,
          },
        },
      },
    });
    expect(available.status).toBe("ready");
    if (available.status === "invalid") throw new Error(available.error.code);
    expect(available.plan.editedDurationSec).toBe(8);
    expect(available.plan.targets[0]?.visualLayers.map((layer) => [
      layer.id,
      layer.kind,
      layer.zIndex,
      layer.activeRange,
    ])).toEqual([
      ["layer:text:hook:vertical", "text", 30, { startSec: 1, endSec: 7 }],
      ["layer:caption:0:0:vertical", "caption", 40, { startSec: 0.5, endSec: 4 }],
      ["layer:logo:vertical", "logo", 50, { startSec: 0, endSec: 8 }],
      ["layer:output-treatment:vertical", "output-treatment", 70, { startSec: 0, endSec: 8 }],
    ]);
    expect(available.plan.targets[0]?.visualLayers[0]).toMatchObject({
      kind: "text",
      anchor: { xPct: 25, yPct: 20 },
      rotationDeg: 0,
      opacity: 1,
      value: {
        id: "hook",
        role: "body",
        text: "Read this",
        startSec: 1,
        endSec: 7,
        positionX: 25,
        positionY: 20,
        widthPct: 60,
        style: {
          font: "Montserrat",
          fontSize: 44,
          bold: true,
          italic: true,
          stroke: { color: "#000000", width: 3 },
          background: { color: "#111111", opacity: 0.8, corners: "square", display: "block" },
        },
      },
    });
    expect(available.plan.targets[0]?.visualLayers[1]).toMatchObject({
      kind: "caption",
      anchor: { xPct: 42, yPct: 72 },
      words: [
        { text: "ONE", startSec: 0.5, endSec: 1 },
        // "two" ends at 1.5, before the cut's joint at 2: its window keeps that side of it.
        { text: "TWO", startSec: 1, endSec: 2 },
        { text: "FOUR", startSec: 3, endSec: 4 },
      ],
    });
    expect(available.plan.targets[0]?.visualLayers.at(-1)).toMatchObject({
      kind: "output-treatment",
      resolution: "720p",
      scale: { numerator: 2, denominator: 3 },
      watermark: {
        enabled: true,
        art: "narriflow-badge-1",
        outputPx: { width: 720, height: 1280 },
        rectPx: { x: 50, y: 300, width: 188, height: 90 },
      },
    });
    expect(available.plan.targets[1]?.visualLayers.map((layer) => [
      layer.id,
      layer.kind,
      layer.destination,
    ])).toEqual([
      ["layer:text:hook:horizontal", "text", { x: 0, y: 0, width: 1920, height: 1080 }],
      ["layer:caption:0:0:horizontal", "caption", { x: 0, y: 0, width: 1920, height: 1080 }],
      ["layer:logo:horizontal", "logo", { x: 0, y: 0, width: 1920, height: 1080 }],
      ["layer:output-treatment:horizontal", "output-treatment", { x: 0, y: 0, width: 1920, height: 1080 }],
    ]);
    expect(available.plan.targets[1]?.visualLayers.at(-1)).toMatchObject({
      kind: "output-treatment",
      resolution: "1080p",
      scale: { numerator: 1, denominator: 1 },
      watermark: { enabled: false },
    });

    expect(available.plan.targets[0]?.visualLayers.find((layer) => layer.kind === "logo")).toMatchObject({
      position: "top-right",
      center: null,
    });
    const freeLogo = planWithEvidence({
      ...common,
      assets: {
        backgroundImage: { state: "missing" as const },
        logo: {
          state: "available" as const,
          ref: "logo:brand",
          settings: { enabled: true, position: "top-right" as const, opacity: 80, scalePct: 12, center: { xPct: 30, yPct: 75 } },
        },
      },
    });
    if (freeLogo.status === "invalid") throw new Error(freeLogo.error.code);
    expect(freeLogo.plan.targets[0]?.visualLayers.find((layer) => layer.kind === "logo")).toMatchObject({
      center: { xPct: 30, yPct: 75 },
    });

    const failedLogo = planWithEvidence({
      ...common,
      assets: {
        backgroundImage: { state: "missing" as const },
        logo: { state: "failed" as const },
      },
    });
    expect(failedLogo.status).toBe("ready");
    if (failedLogo.status === "invalid") throw new Error(failedLogo.error.code);
    expect(failedLogo.plan.targets[0]?.visualLayers.some((layer) => layer.kind === "logo")).toBe(false);
    expect(failedLogo.plan.notices).toContainEqual({
      code: "logo_asset_unavailable",
      fidelity: "degraded",
      targetId: "vertical",
      sceneId: null,
      userActionPossible: true,
    });
  });

});

describe("Free-plan watermark badge", () => {
  function outputTreatment(
    target: { aspectRatio: "9:16" | "1:1" | "16:9" | "4:5"; width: number; height: number },
    resolution: "720p" | "1080p",
    watermark: boolean,
  ) {
    const result = planWithEvidence({
      document: centerDocument(),
      source: { identity: "source:watermark", kind: "video", width: 1920, height: 1080 },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" } },
      targets: [{ id: "target", ...target, outputTreatment: { resolution, watermark } }],
    });
    if (result.status === "invalid") throw new Error(result.error.code);
    const layer = result.plan.targets[0]!.visualLayers.at(-1)!;
    if (layer.kind !== "output-treatment") throw new Error("missing output treatment");
    return layer;
  }

  const canvases = {
    "9:16": { width: 1080, height: 1920 },
    "1:1": { width: 1080, height: 1080 },
    "16:9": { width: 1920, height: 1080 },
    "4:5": { width: 1080, height: 1350 },
  } as const;

  test.each([
    ["9:16", "720p", { width: 720, height: 1280 }, { x: 50, y: 300, width: 188, height: 90 }],
    ["9:16", "1080p", { width: 1080, height: 1920 }, { x: 76, y: 452, width: 280, height: 132 }],
    ["1:1", "720p", { width: 720, height: 720 }, { x: 50, y: 170, width: 188, height: 90 }],
    ["1:1", "1080p", { width: 1080, height: 1080 }, { x: 76, y: 254, width: 280, height: 132 }],
    ["16:9", "720p", { width: 1280, height: 720 }, { x: 50, y: 170, width: 188, height: 90 }],
    ["16:9", "1080p", { width: 1920, height: 1080 }, { x: 76, y: 254, width: 280, height: 132 }],
    ["4:5", "720p", { width: 720, height: 900 }, { x: 50, y: 212, width: 188, height: 90 }],
    ["4:5", "1080p", { width: 1080, height: 1350 }, { x: 76, y: 318, width: 280, height: 132 }],
  ] as const)("places the badge on %s %s", (aspectRatio, resolution, outputPx, rectPx) => {
    const layer = outputTreatment({ aspectRatio, ...canvases[aspectRatio] }, resolution, true);
    expect(layer.zIndex).toBe(70);
    expect(layer.watermark).toEqual({ enabled: true, art: NARRIFLOW_WATERMARK_ART.id, outputPx, rectPx });
    expect(compositionOutputSize(canvases[aspectRatio], resolution)).toEqual(outputPx);
  });

  test("plans no badge for a workspace entitled to clean exports", () => {
    for (const resolution of ["720p", "1080p"] as const) {
      expect(outputTreatment({ aspectRatio: "9:16", ...canvases["9:16"] }, resolution, false).watermark).toEqual({ enabled: false });
    }
  });

  test("the committed art matches its constant", () => {
    const bytes = readFileSync(new URL("../assets/watermark-badge.png", import.meta.url));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(NARRIFLOW_WATERMARK_ART.sha256);
    expect(bytes.subarray(12, 16).toString("ascii")).toBe("IHDR");
    expect(bytes.readUInt32BE(16)).toBe(NARRIFLOW_WATERMARK_ART.width);
    expect(bytes.readUInt32BE(20)).toBe(NARRIFLOW_WATERMARK_ART.height);
  });
});

describe("crop tracking between keys", () => {
  const crop = { x: 0, y: 0, width: 100, height: 100 };
  const track = [
    { ...crop, timeSec: 0 },
    { ...crop, x: 2, y: 4, timeSec: 1 },
  ];

  test("the position sits on the even pixel grid FFmpeg's chroma-aligned crop uses", () => {
    expect(floorToEvenPixel(1)).toBe(0);
    expect(floorToEvenPixel(3.9)).toBe(2);
    // Even keys 0 and 2 meet at 1 halfway: the exported frame crops at 0, so the preview must too.
    expect(interpolateCompositionCropTrack(crop, track, 0.5)).toMatchObject({ x: 0, y: 2 });
    expect(interpolateCompositionCropTrack(crop, track, 0.99)).toMatchObject({ x: 0, y: 2 });
    expect(interpolateCompositionCropTrack(crop, track, 1)).toMatchObject({ x: 2, y: 4 });
    for (let t = 0; t <= 1; t += 0.05) {
      const at = interpolateCompositionCropTrack(crop, track, t);
      expect(at.x % 2).toBe(0);
      expect(at.y % 2).toBe(0);
    }
  });
});

describe("Media Overlays in the plan", () => {
  const asset = { kind: "visual_asset" as const, id: "a2000000-0000-4000-8000-000000000001", fingerprint: "e".repeat(64) };
  const otherAsset = { kind: "visual_asset" as const, id: "a2000000-0000-4000-8000-000000000002", fingerprint: "f".repeat(64) };
  const overlay = {
    id: "c2000000-0000-4000-8000-000000000001",
    asset,
    startSec: 1,
    endSec: 5,
    centerXPct: 40,
    centerYPct: 60,
    scale: 0.5,
    rotationDeg: 10,
    crop: { x: 0.1, y: 0, width: 0.8, height: 1 },
  };
  const availability = (key: { id: string; fingerprint: string }) => ({
    [`${key.id}:${key.fingerprint}`]: { state: "available" as const, ref: `visual_asset:${key.id}`, kind: "image" as const, width: 800, height: 600, durationSec: null },
  });

  function plan(overlays: readonly Record<string, unknown>[], mediaOverlays?: Record<string, never> | ReturnType<typeof availability>) {
    const document = editorDocumentSchema.parse({
      ...centerDocument(),
      clipStartSec: 0,
      clipEndSec: 8,
      deletedRanges: [],
      transcriptSlice: [{
        index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: 1, endSec: 2, text: "Hello there", confidence: 1,
        words: [{ word: "Hello", startSec: 1, endSec: 1.5, confidence: 1 }, { word: "there", startSec: 1.5, endSec: 2, confidence: 1 }],
      }],
      studioEdits: studioEditsSchema.parse({
        textLayers: [{ id: "hook", text: "Read this", startSec: 0, endSec: 4 }],
        mediaOverlays: overlays,
      }),
    });
    const result = planWithEvidence({
      document,
      source: { identity: "source:media-overlay-stack", kind: "video", width: 1920, height: 1080 },
      evidence: { layout: null },
      assets: {
        backgroundImage: { state: "missing" },
        logo: { state: "available", ref: "logo:brand", settings: { enabled: true, position: "top-right", center: null, scalePct: 12, opacity: 100 } },
        ...(mediaOverlays ? { mediaOverlays } : {}),
      },
      targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });
    if (result.status === "invalid") throw new Error(result.error.code);
    return result.plan;
  }

  test("overlays sit before the first Text Layer, in document order, at z 28, and z never decreases", () => {
    const second = { ...overlay, id: "c2000000-0000-4000-8000-000000000002", asset: otherAsset, startSec: 2, endSec: 6 };
    const planned = plan([overlay, second], { ...availability(asset), ...availability(otherAsset) });
    const layers = planned.targets[0]!.visualLayers;
    expect(layers.map((layer) => layer.kind).slice(0, 3)).toEqual(["media-overlay", "media-overlay", "text"]);
    expect(layers.slice(0, 2).map((layer) => layer.kind === "media-overlay" && layer.overlayId)).toEqual([overlay.id, second.id]);
    expect(layers.slice(0, 2).every((layer) => layer.zIndex === 28)).toBe(true);
    expect(layers.some((layer) => layer.kind === "caption")).toBe(true);
    expect(layers.some((layer) => layer.kind === "logo")).toBe(true);
    for (let index = 1; index < layers.length; index += 1) {
      expect(layers[index]!.zIndex).toBeGreaterThanOrEqual(layers[index - 1]!.zIndex);
    }
  });

  test("the fingerprint follows the overlay's time, placement, rotation, crop and asset", () => {
    const reference = plan([overlay], availability(asset)).fingerprint;
    expect(plan([overlay], availability(asset)).fingerprint).toBe(reference);
    for (const change of [
      { startSec: 1.5 },
      { endSec: 4 },
      { centerXPct: 41 },
      { centerYPct: 59 },
      { scale: 0.6 },
      { rotationDeg: 11 },
      { crop: { x: 0.2, y: 0, width: 0.7, height: 1 } },
    ]) {
      expect(plan([{ ...overlay, ...change }], availability(asset)).fingerprint).not.toBe(reference);
    }
    expect(plan([{ ...overlay, asset: otherAsset }], availability(otherAsset)).fingerprint).not.toBe(reference);
  });

  test("an overlay-free plan is the same with no overlay map or an empty one", () => {
    const none = plan([]);
    expect(none.mediaOverlayPlaceholders).toEqual([]);
    expect(none.targets[0]!.visualLayers.some((layer) => layer.kind === "media-overlay")).toBe(false);
    expect(plan([], {})).toEqual(none);
  });
});
