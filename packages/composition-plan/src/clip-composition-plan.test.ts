import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  buildClipCutPlan,
  autoCensorWordId,
  captionPresetSchema,
  CLIP_TRANSITION_TYPES,
  clipAutoLayoutAnalysisSchema,
  editorDocumentSchema,
  getCaptionPresetById,
  insertDefaultSceneBlocks,
  MAX_DUCKING_WINDOWS,
  studioEditsSchema,
} from "@narriflow/validators";
import {
  automaticLayoutInputFingerprint,
  deriveCaptionCues,
  interpolateCompositionCropTrack,
  CLIP_COMPOSITION_MAX_SERIALIZED_BYTES,
  compositionOutputSize,
  NARRIFLOW_WATERMARK_ART,
  planClipComposition,
  screenLayoutInputFingerprint,
  splitLayoutInputFingerprint,
} from "./clip-composition-plan";
import { formatSubtitles } from "./subtitles";

function centerDocument() {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 10,
    clipEndSec: 20,
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse({
      framing: { mode: "center" },
    }),
    brollUrl: null,
    deletedRanges: [{ startSec: 12, endSec: 14 }],
  });
}

function fitDocument() {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 12,
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse({
      framing: { mode: "screen" },
      background: {
        mode: "image",
        color: "#123456",
        imageUrl: "https://example.com/background.jpg",
      },
    }),
    brollUrl: null,
    deletedRanges: [],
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
        framing: { mode: "center" },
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
    const result = planClipComposition({
      document,
      source: { identity: "source:inserted-audio", kind: "video", width: 320, height: 180 },
      evidence: { automaticLayout: { state: "missing" } },
      assets: { backgroundImage: { state: "missing" }, music: { bed: { state: "available", ref: "music:bed" } } },
      capabilities: { automaticSpeakerLayout: true, automaticSpeakerEngineVersion: "shot-layout-v1" },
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
        framing: { mode: "center" },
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
    const result = planClipComposition({
      document,
      source: { identity: "source:sliver", kind: "video", width: 320, height: 180 },
      evidence: { automaticLayout: { state: "missing" } },
      assets: { backgroundImage: { state: "missing" }, music: { bed: { state: "available", ref: "music:bed" } } },
      capabilities: { automaticSpeakerLayout: true, automaticSpeakerEngineVersion: "shot-layout-v1" },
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

  test("resolves every clip transition into canonical target motion", () => {
    for (const type of CLIP_TRANSITION_TYPES) {
      const document = editorDocumentSchema.parse({
        ...centerDocument(),
        deletedRanges: [],
        studioEdits: studioEditsSchema.parse({
          framing: { mode: "center" },
          transition: { type, durationSec: 0.4 },
        }),
      });
      const result = planClipComposition({
        document,
        source: {
          identity: `source:${type}`,
          kind: "video",
          width: 1920,
          height: 1080,
        },
        evidence: { automaticLayout: { state: "missing" } },
        assets: { backgroundImage: { state: "missing" } },
        capabilities: {
          automaticSpeakerLayout: true,
          automaticSpeakerEngineVersion: "shot-layout-v1",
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
      const transition = result.plan.targets[0]?.visualLayers.find(
        (layer) => layer.kind === "transition",
      );
      if (type === "none") {
        expect(transition).toBeUndefined();
        continue;
      }
      expect(transition).toMatchObject({
        kind: "transition",
        transition: type,
        motion: {
          version: 1,
          activeRange: { startSec: 0, endSec: 10 },
          entrance: { range: { startSec: 0, endSec: 0.4 } },
          exit: { range: { startSec: 9.6, endSec: 10 } },
        },
      });
    }
  });

  test("plans Scene Block and B-roll motion with transition precedence", () => {
    const sceneId = "10000000-0000-4000-8000-000000000001";
    const document = editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 0,
      clipEndSec: 4,
      captionPreset: captionPresetSchema.parse({ visible: false }),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({
        framing: { mode: "center" },
        transition: { type: "fade-black", durationSec: 0.4 },
      }),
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
      mediaMotions: [
        {
          schemaVersion: 1,
          id: "10000000-0000-4000-8000-000000000002",
          target: { kind: "broll" },
          startSec: 2.5,
          endSec: 3.5,
          entrance: "pan-left",
          exit: "ken-burns-out",
          durationSec: 0.5,
          enabled: true,
        },
      ],
    });
    const result = planClipComposition({
      document,
      source: {
        identity: "source:motion-precedence",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { automaticLayout: { state: "missing" } },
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
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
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
        entrance: null,
        exit: { range: { startSec: 0.5, endSec: 1 } },
      },
    });
    const broll = result.plan.targets[0]?.scenes
      .flatMap((scene) => scene.layers)
      .find((layer) => layer.kind === "broll-video");
    expect(broll).toMatchObject({
      kind: "broll-video",
      activeRange: { startSec: 2, endSec: 4 },
      motion: {
        activeRange: { startSec: 2.5, endSec: 3.5 },
        entrance: { range: { startSec: 2.5, endSec: 3 } },
        exit: { range: { startSec: 3, endSec: 3.5 } },
      },
    });
    expect(result.plan.notices).toContainEqual({
      code: "scene_motion_entrance_suppressed_by_transition",
      fidelity: "degraded",
      targetId: "vertical",
      sceneId,
      effectiveFallback: "center",
      userActionPossible: true,
    });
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
        studioEdits: studioEditsSchema.parse({ framing: { mode: "center" } }),
        brollUrl: null,
        deletedRanges: [],
      });
      const result = planClipComposition({
        document,
        source: { identity: "source:cues", kind: "video", width: 1920, height: 1080, hasAudio: true },
        evidence: { automaticLayout: { state: "missing" } },
        assets: { backgroundImage: { state: "missing" } },
        capabilities: { automaticSpeakerLayout: true, automaticSpeakerEngineVersion: "shot-layout-v1" },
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
        studioEdits: studioEditsSchema.parse({ framing: { mode: "center" }, ...(captionEmojis ? { captionEmojis } : {}) }),
        brollUrl: null, deletedRanges: [],
      });
      const result = planClipComposition({
        document, source: { identity: "source:degenerate", kind: "video", width: 1920, height: 1080, hasAudio: true },
        evidence: { automaticLayout: { state: "missing" } }, assets: { backgroundImage: { state: "missing" } },
        capabilities: { automaticSpeakerLayout: false, automaticSpeakerEngineVersion: "shot-layout-v1" },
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
        studioEdits: studioEditsSchema.parse({ framing: { mode: "center" }, captionEmojis: { "1000": { id: "flame" } } }),
        brollUrl: null, deletedRanges: [], sceneBlocks,
      });
      const result = planClipComposition({
        document, source: { identity: "source:inserted-cue", kind: "video", width: 1920, height: 1080, hasAudio: true },
        evidence: { automaticLayout: { state: "missing" } }, assets: { backgroundImage: { state: "missing" } },
        capabilities: { automaticSpeakerLayout: false, automaticSpeakerEngineVersion: "shot-layout-v1" },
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
      studioEdits: studioEditsSchema.parse({ framing: { mode: "center" } }),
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
    const result = planClipComposition({
      document,
      source: { identity: "source:censor", kind: "video", width: 1920, height: 1080, hasAudio: true },
      evidence: { automaticLayout: { state: "missing" } },
      assets: { backgroundImage: { state: "missing" } },
      capabilities: { automaticSpeakerLayout: true, automaticSpeakerEngineVersion: "shot-layout-v1" },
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
        framing: { mode: "center" },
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
    const result = planClipComposition({
      document,
      source: {
        identity: "source:audio-schedule",
        kind: "video",
        width: 1920,
        height: 1080,
        hasAudio: true,
      },
      evidence: { automaticLayout: { state: "missing" } },
      assets: {
        backgroundImage: { state: "missing" },
        music: { bed: { state: "available", ref: "music:bed" } },
        soundEffects: {
          sting: { state: "available", ref: "sfx:sting", durationSec: 0.75 },
        },
      },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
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
      const result = planClipComposition({
        document: editorDocumentSchema.parse({
          version: 1,
          clipStartSec: 0,
          clipEndSec: options.clipEndSec ?? 20,
          captionPreset: captionPresetSchema.parse({}),
          transcriptSlice: [],
          studioEdits: studioEditsSchema.parse({
            framing: { mode: "center" },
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
        evidence: { automaticLayout: { state: "missing" } },
        assets: { backgroundImage: { state: "missing" }, music: assets as never },
        capabilities: {
          automaticSpeakerLayout: true,
          automaticSpeakerEngineVersion: "shot-layout-v1",
        },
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
    const result = planClipComposition({
      document: editorDocumentSchema.parse({
    version: 1,
        clipStartSec: 0,
        clipEndSec: 0.1,
        captionPreset: captionPresetSchema.parse({}),
        transcriptSlice: [],
        studioEdits: studioEditsSchema.parse({ framing: { mode: "center" } }),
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
      evidence: { automaticLayout: { state: "missing" } },
      assets: { backgroundImage: { state: "missing" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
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
      planClipComposition({
        document: makeDocument(withVisualEdit),
        source: {
          identity: "source:fingerprint-isolation",
          kind: "video",
          width: 1920,
          height: 1080,
          hasAudio: true,
        },
        evidence: { automaticLayout: { state: "missing" } },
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
        capabilities: {
          automaticSpeakerLayout: true,
          automaticSpeakerEngineVersion: "shot-layout-v1",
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
        framing: { mode: "center" },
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
    const result = planClipComposition({
      document,
      source: {
        identity: "source:optional-audio",
        kind: "video",
        width: 1920,
        height: 1080,
        hasAudio: false,
      },
      evidence: { automaticLayout: { state: "missing" } },
      assets: {
        backgroundImage: { state: "missing" },
        music: { bed: { state: "failed" } },
        soundEffects: { impact: { state: "pending" } },
      },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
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
        effectiveFallback: "center" as const,
        userActionPossible: true,
        assetId: "bed",
      })),
      ...["vertical", "square"].map((targetId) => ({
        code: "sound_effect_asset_pending",
        fidelity: "pending" as const,
        targetId,
        sceneId: null,
        effectiveFallback: "center" as const,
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
        framing: { mode: "center" },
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
    const result = planClipComposition({
      document,
      source: {
        identity: "source:invalid-sfx-duration",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { automaticLayout: { state: "missing" } },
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
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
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
      effectiveFallback: "center",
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
      evidence: { automaticLayout: { state: "missing" as const } },
      assets,
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 },
      ],
    };
    const first = planClipComposition(input);
    const second = planClipComposition(input);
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
          mode: "image",
          color: "#123456",
          imageUrl: "https://example.com/background.jpg",
        },
      }),
      brollUrl: null,
      deletedRanges: [],
    });
    const result = planClipComposition({
      document,
      source: {
        identity: "source:podcast",
        kind: "audio",
        width: 0,
        height: 0,
        hasAudio: true,
      },
      evidence: { automaticLayout: { state: "missing" } },
      assets: { backgroundImage: { state: "available", ref: "background:one" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
      ],
    });

    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.evidenceRequests).toEqual([]);
    expect(result.plan.targets[0]).toMatchObject({
      requestedMode: "fit",
      effectiveMode: "audiogram",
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
        effectiveFallback: "audiogram",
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
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 },
      ],
    };
    const exact = planClipComposition({
      ...base,
      evidence: { automaticLayout: { state: "missing" as const } },
    });
    const autoDocument = editorDocumentSchema.parse({
    version: 1,
      ...centerDocument(),
      studioEdits: studioEditsSchema.parse({
        framing: { mode: "auto" },
        transition: { type: "wipe-left", durationSec: 0.4 },
      }),
    });
    const pending = planClipComposition({
      ...base,
      document: autoDocument,
      evidence: { automaticLayout: { state: "missing" as const } },
    });
    const degraded = planClipComposition({
      ...base,
      document: autoDocument,
      evidence: { automaticLayout: { state: "failed" as const } },
    });
    const invalid = planClipComposition({
      ...base,
      targets: [],
      evidence: { automaticLayout: { state: "missing" as const } },
    });

    expect(exact.status === "invalid" ? null : exact.plan.fidelity).toBe("exact");
    expect(pending.status === "invalid" ? null : pending.plan.fidelity).toBe(
      "pending",
    );
    expect(degraded.status === "invalid" ? null : degraded.plan.fidelity).toBe(
      "degraded",
    );
    expect(invalid).toEqual({ status: "invalid", error: { code: "invalid_target" } });
  });

  test("plans Center once for mixed targets with exact bounded geometry", () => {
    const input = {
      document: centerDocument(),
      source: {
        identity: "source:project-1",
        kind: "video" as const,
        width: 1920,
        height: 1080,
      },
      evidence: { automaticLayout: { state: "missing" as const } },
      assets: { backgroundImage: { state: "missing" as const } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 },
        { id: "landscape", aspectRatio: "16:9" as const, width: 1920, height: 1080 },
      ],
    };

    const first = planClipComposition(input);
    const second = planClipComposition(input);

    expect(first.status).toBe("ready");
    if (first.status === "invalid" || second.status === "invalid") {
      throw new Error("expected a valid Center plan");
    }
    expect(first.plan.version).toBe(1);
    expect(first.plan.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(second.plan.fingerprint).toBe(first.plan.fingerprint);
    expect(first.plan.editedDurationSec).toBe(8);
    expect(first.plan.source).toEqual({
      ref: "source:project-1",
      width: 1920,
      height: 1080,
    });
    expect(first.plan.evidenceRequests).toEqual([]);
    expect(first.plan.notices).toEqual([]);
    expect(first.plan.targets).toEqual([
      {
        id: "vertical",
        aspectRatio: "9:16",
        requestedMode: "center",
        effectiveMode: "center",
        canvas: { width: 1080, height: 1920, divisibleBy: 2 },
        visualLayers: [],
        captionHiddenRanges: [],
        scenes: [
          {
            id: "scene:center:vertical:0",
            startSec: 0,
            endSec: 8,
            layers: [
              {
                id: "layer:source:vertical:0",
                kind: "source-video",
                sourceRef: "source:project-1",
                sourceCrop: { x: 656, y: 0, width: 608, height: 1080 },
                destination: { x: 0, y: 0, width: 1080, height: 1920 },
                fit: "cover",
                rotationDeg: 0,
                opacity: 1,
                zIndex: 0,
              },
            ],
          },
        ],
      },
      {
        id: "landscape",
        aspectRatio: "16:9",
        requestedMode: "center",
        effectiveMode: "center",
        canvas: { width: 1920, height: 1080, divisibleBy: 2 },
        visualLayers: [],
        captionHiddenRanges: [],
        scenes: [
          {
            id: "scene:center:landscape:0",
            startSec: 0,
            endSec: 8,
            layers: [
              {
                id: "layer:source:landscape:0",
                kind: "source-video",
                sourceRef: "source:project-1",
                sourceCrop: { x: 0, y: 0, width: 1920, height: 1080 },
                destination: { x: 0, y: 0, width: 1920, height: 1080 },
                fit: "cover",
                rotationDeg: 0,
                opacity: 1,
                zIndex: 0,
              },
            ],
          },
        ],
      },
    ]);
    expect(Object.isFrozen(first.plan)).toBe(true);
    expect(Object.isFrozen(first.plan.targets[0]?.scenes[0]?.layers[0])).toBe(true);
    expect(JSON.stringify(first.plan).length).toBeLessThan(16_000);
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
    const result = planClipComposition({
      document,
      source: { identity: "source:scenes", kind: "video", width: 1920, height: 1080 },
      evidence: { automaticLayout: { state: "missing" } },
      assets: { backgroundImage: { state: "missing" } },
      capabilities: { automaticSpeakerLayout: true, automaticSpeakerEngineVersion: "shot-layout-v1" },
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
        studioEdits: studioEditsSchema.parse({ framing: { mode: "center" } }), brollUrl: null, deletedRanges: [],
      }), defaults);
      const result = planClipComposition({
        document,
        source: { identity: "source:defaults", kind: "video", width: 1920, height: 1080 },
        evidence: { automaticLayout: { state: "missing" } },
        assets: { backgroundImage: { state: "missing" } },
        capabilities: { automaticSpeakerLayout: true, automaticSpeakerEngineVersion: "shot-layout-v1" },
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
    const result = planClipComposition({
      document,
      source: {
        identity: "source:fitted-scene-text",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { automaticLayout: { state: "missing" } },
      assets: { backgroundImage: { state: "missing" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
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
    const result = planClipComposition({
      document,
      source: {
        identity: "source:wrapped-scene-text",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { automaticLayout: { state: "missing" } },
      assets: { backgroundImage: { state: "missing" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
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
    const result = planClipComposition({
      document,
      source: {
        identity: "source:unicode-scene-text",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { automaticLayout: { state: "missing" } },
      assets: { backgroundImage: { state: "missing" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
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

    expect(planClipComposition({
      document,
      source: {
        identity: "source:unfit-scene-text",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { automaticLayout: { state: "missing" } },
      assets: { backgroundImage: { state: "missing" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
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
      evidence: { automaticLayout: { state: "missing" as const } },
      assets: { backgroundImage: { state: "missing" as const } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 },
        { id: "square", aspectRatio: "1:1" as const, width: 1080, height: 1080 },
        { id: "landscape", aspectRatio: "16:9" as const, width: 1920, height: 1080 },
        { id: "portrait", aspectRatio: "4:5" as const, width: 1080, height: 1350 },
      ],
    };
    const first = planClipComposition(input);
    const second = planClipComposition(input);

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
    const result = planClipComposition({
      document,
      source: { identity: "source:missing-scenes", kind: "video", width: 1920, height: 1080 },
      evidence: { automaticLayout: { state: "missing" } },
      assets: {
        backgroundImage: { state: "missing" },
        sceneVisuals: { [imageSceneId]: { state: "failed" } },
        sceneFonts: { [textSceneId]: { state: "pending" } },
      },
      capabilities: { automaticSpeakerLayout: true, automaticSpeakerEngineVersion: "shot-layout-v1" },
      targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });
    expect(result.status).toBe("pending");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.notices).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "scene_asset_unavailable", sceneId: imageSceneId }),
      expect.objectContaining({ code: "scene_font_pending", sceneId: textSceneId }),
    ]));
  });

  test("plans Fit precedence and degrades an unavailable image to the selected color", () => {
    const base = {
      document: fitDocument(),
      source: {
        identity: "source:landscape",
        kind: "video" as const,
        width: 1920,
        height: 1080,
      },
      evidence: { automaticLayout: { state: "missing" as const } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 },
      ],
    };
    const available = planClipComposition({
      ...base,
      assets: {
        backgroundImage: { state: "available" as const, ref: "asset:bg-1" },
      },
    });
    const failed = planClipComposition({
      ...base,
      assets: { backgroundImage: { state: "failed" as const } },
    });

    expect(available.status).toBe("ready");
    expect(failed.status).toBe("ready");
    if (available.status === "invalid" || failed.status === "invalid") {
      throw new Error("expected valid Fit plans");
    }
    expect(available.plan.evidenceRequests).toEqual([]);
    expect(available.plan.targets[0]).toMatchObject({
      requestedMode: "fit",
      effectiveMode: "fit",
      scenes: [
        {
          startSec: 0,
          endSec: 12,
          layers: [
            {
              id: "layer:background:vertical:0",
              kind: "background",
              color: "#123456",
              imageRef: "asset:bg-1",
              destination: { x: 0, y: 0, width: 1080, height: 1920 },
              zIndex: 0,
            },
            {
              id: "layer:source:vertical:0",
              kind: "source-video",
              sourceCrop: { x: 0, y: 0, width: 1920, height: 1080 },
              destination: { x: 0, y: 656, width: 1080, height: 608 },
              fit: "contain",
              zIndex: 1,
            },
          ],
        },
      ],
    });
    expect(failed.plan.targets[0]?.scenes[0]?.layers[0]).toMatchObject({
      kind: "background",
      color: "#123456",
      imageRef: null,
    });
    expect(failed.plan.notices).toEqual([
      {
        code: "background_image_unavailable",
        fidelity: "degraded",
        targetId: "vertical",
        sceneId: null,
        effectiveFallback: "fit",
        userActionPossible: true,
      },
    ]);
  });

  test("requests missing Auto evidence once and plans target-specific speaker scenes when it arrives", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 10,
      clipEndSec: 20,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({ framing: { mode: "auto" } }),
      brollUrl: null,
      deletedRanges: [],
    });
    const source = {
      identity: "source:auto-1",
      kind: "video" as const,
      width: 1920,
      height: 1080,
    };
    const capabilities = {
      automaticSpeakerLayout: true,
      automaticSpeakerEngineVersion: "shot-layout-v1",
    };
    const targets = [
      { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 },
      { id: "square", aspectRatio: "1:1" as const, width: 1080, height: 1080 },
    ];
    const missing = planClipComposition({
      document,
      source,
      evidence: { automaticLayout: { state: "missing" } },
      assets: { backgroundImage: { state: "missing" } },
      capabilities,
      targets,
    });
    const fingerprint = automaticLayoutInputFingerprint({
      sourceIdentity: source.identity,
      clipStartSec: 10,
      clipEndSec: 20,
      deletedRanges: [],
      engineVersion: "shot-layout-v1",
    });
    const analysis = clipAutoLayoutAnalysisSchema.parse({
      version: 1,
      engine: "shot-layout-v1",
      sourceIdentity: source.identity,
      analyzedAtISO: "2026-08-26T00:00:00.000Z",
      clipStartSec: 10,
      clipEndSec: 20,
      deletedRanges: [],
      editedDurationSec: 10,
      // Evidence may be measured on a same-source preview proxy. Speaker
      // coordinates are normalized, so the planner scales them to the
      // authoritative source facts instead of rejecting proxy dimensions.
      sourceWidth: 960,
      sourceHeight: 540,
      segments: [
        { subjects: [{ id: "person-0", cxNorm: 0.25, cyNorm: 0.5, zoom: 1 }, { id: "person-1", cxNorm: 0.75, cyNorm: 0.5, zoom: 1 }],
          startSec: 0,
          endSec: 10,
          layout: "two-up",
          topCxNorm: 0.25,
          bottomCxNorm: 0.75,
        },
      ],
      noSplitSegments: [
        { subjects: [{ id: "person-0", cxNorm: 0.5, cyNorm: 0.5, zoom: 1 }],
          startSec: 0,
          endSec: 10,
          layout: "single",
          cxNorm: 0.5,
        },
      ],
      shotCount: 1,
      soloShotCount: 0,
      multiShotCount: 1,
      twoUpSegmentCount: 1,
      speakerCount: 2,
      mappedSpeakerCount: 2,
    });
    const ready = planClipComposition({
      document,
      source,
      evidence: {
        automaticLayout: {
          state: "available",
          value: {
            sourceIdentity: source.identity,
            inputFingerprint: fingerprint,
            engineVersion: "shot-layout-v1",
            analysis,
          },
        },
      },
      assets: { backgroundImage: { state: "missing" } },
      capabilities,
      targets,
    });

    expect(missing.status).toBe("pending");
    if (missing.status === "invalid" || ready.status === "invalid") {
      throw new Error("expected valid Auto plans");
    }
    expect(missing.plan.evidenceRequests).toEqual([
      {
        key: `automatic-speaker-layout:${fingerprint}`,
        kind: "automatic-speaker-layout",
        engineVersion: "shot-layout-v1",
      },
    ]);
    expect(missing.plan.targets.map((target) => target.effectiveMode)).toEqual([
      "center",
      "center",
    ]);
    expect(ready.status).toBe("ready");
    expect(ready.plan.evidenceRequests).toEqual([]);
    expect(ready.plan.targets[0]).toMatchObject({
      effectiveMode: "auto",
      scenes: [
        {
          startSec: 0,
          endSec: 10,
          layers: [
            {
              speaker: { role: "top" },
              destination: { x: 0, y: 0, width: 1080, height: 960 },
              sourceCrop: { x: 0, y: 0, width: 1215, height: 1080 },
            },
            {
              speaker: { role: "bottom" },
              destination: { x: 0, y: 960, width: 1080, height: 960 },
              sourceCrop: { x: 705, y: 0, width: 1215, height: 1080 },
            },
          ],
        },
      ],
    });
    expect(ready.plan.targets[1]).toMatchObject({
      effectiveMode: "auto",
      scenes: [
        {
          layers: [
            {
              speaker: { role: "single" },
              destination: { x: 0, y: 0, width: 1080, height: 1080 },
              sourceCrop: { x: 420, y: 0, width: 1080, height: 1080 },
            },
          ],
        },
      ],
    });
  });

  test.each([
    { position: "bottom", positionY: undefined, normalY: 72, stackedY: 50 },
    { position: "bottom", positionY: 65, normalY: 65, stackedY: 65 },
    { position: "top", positionY: undefined, normalY: 20, stackedY: 20 },
    { position: "center", positionY: undefined, normalY: 50, stackedY: 50 },
  ] as const)("keeps captions clear of stacked speakers while honoring $position at $positionY", ({ position, positionY, normalY, stackedY }) => {
    const source = { identity: "source:caption-seam", kind: "video" as const, width: 1920, height: 1080 };
    const single = (startSec: number, endSec: number) => ({ startSec, endSec, layout: "single", cxNorm: 0.5, subjects: [] });
    const analysis = clipAutoLayoutAnalysisSchema.parse({
      version: 1, engine: "shot-layout-v1", sourceIdentity: source.identity,
      analyzedAtISO: "2026-10-25T00:00:00.000Z", clipStartSec: 0, clipEndSec: 5,
      deletedRanges: [], editedDurationSec: 5, sourceWidth: 1920, sourceHeight: 1080,
      segments: [single(0, 1), { startSec: 1, endSec: 3, layout: "two-up", topCxNorm: 0.2, bottomCxNorm: 0.8, subjects: [] }, single(3, 5)],
      noSplitSegments: [single(0, 5)], shotCount: 3, soloShotCount: 2, multiShotCount: 1,
      twoUpSegmentCount: 1, speakerCount: 2, mappedSpeakerCount: 2,
    });
    const document = editorDocumentSchema.parse({
      version: 1, clipStartSec: 0, clipEndSec: 5,
      captionPreset: captionPresetSchema.parse({ position, positionY }),
      transcriptSlice: [0.2, 1.2, 3.2].map((startSec, index) => ({
        index, speaker: 0, speakerLabel: "A", startSec, endSec: startSec + 0.4,
        text: "Hello", confidence: null,
        words: [{ word: "Hello", startSec, endSec: startSec + 0.4, confidence: null }],
      })),
      studioEdits: studioEditsSchema.parse({ framing: { mode: "auto" } }),
      brollUrl: null, deletedRanges: [],
    });
    const result = planClipComposition({
      document, source,
      evidence: { automaticLayout: { state: "available", value: {
        sourceIdentity: source.identity, engineVersion: "shot-layout-v1", analysis,
        inputFingerprint: automaticLayoutInputFingerprint({ sourceIdentity: source.identity, clipStartSec: 0, clipEndSec: 5, deletedRanges: [], engineVersion: "shot-layout-v1" }),
      } } },
      assets: { backgroundImage: { state: "missing" } },
      capabilities: { automaticSpeakerLayout: true, automaticSpeakerEngineVersion: "shot-layout-v1" },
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

  test("invalidates Auto evidence when its source identity or relevant window fingerprint is stale", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 0,
      clipEndSec: 5,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({ framing: { mode: "auto" } }),
      brollUrl: null,
      deletedRanges: [],
    });
    const analysis = clipAutoLayoutAnalysisSchema.parse({
      version: 1,
      engine: "shot-layout-v1",
      sourceIdentity: "source:old",
      analyzedAtISO: "2026-08-26T00:00:00.000Z",
      clipStartSec: 0,
      clipEndSec: 5,
      deletedRanges: [],
      editedDurationSec: 5,
      sourceWidth: 1920,
      sourceHeight: 1080,
      segments: [{ subjects: [{ id: "person-0", cxNorm: 0.5, cyNorm: 0.5, zoom: 1 }],  startSec: 0, endSec: 5, layout: "single", cxNorm: 0.5 }],
      noSplitSegments: [{ subjects: [{ id: "person-0", cxNorm: 0.5, cyNorm: 0.5, zoom: 1 }],  startSec: 0, endSec: 5, layout: "single", cxNorm: 0.5 }],
      shotCount: 1,
      soloShotCount: 1,
      multiShotCount: 0,
      twoUpSegmentCount: 0,
      speakerCount: 1,
      mappedSpeakerCount: 1,
    });
    const result = planClipComposition({
      document,
      source: { identity: "source:new", kind: "video", width: 1920, height: 1080 },
      evidence: {
        automaticLayout: {
          state: "available",
          value: {
            sourceIdentity: "source:old",
            inputFingerprint: "stale",
            engineVersion: "shot-layout-v1",
            analysis,
          },
        },
      },
      assets: { backgroundImage: { state: "missing" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
      targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });

    expect(result.status).toBe("pending");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.targets[0]?.effectiveMode).toBe("center");
    expect(result.plan.evidenceRequests).toHaveLength(1);

    const source = {
      identity: "source:new",
      kind: "video" as const,
      width: 1920,
      height: 1080,
    };
    const common = {
      document,
      source,
      assets: { backgroundImage: { state: "missing" as const } },
      targets: [
        {
          id: "vertical",
          aspectRatio: "9:16" as const,
          width: 1080,
          height: 1920,
        },
      ],
    };
    const failed = planClipComposition({
      ...common,
      evidence: { automaticLayout: { state: "failed" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
    });
    const disabled = planClipComposition({
      ...common,
      evidence: { automaticLayout: { state: "disabled" } },
      capabilities: {
        automaticSpeakerLayout: false,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
    });
    const versionMismatch = planClipComposition({
      ...common,
      evidence: {
        automaticLayout: {
          state: "available",
          value: {
            sourceIdentity: source.identity,
            inputFingerprint: automaticLayoutInputFingerprint({
              sourceIdentity: source.identity,
              clipStartSec: 0,
              clipEndSec: 5,
              deletedRanges: [],
              engineVersion: "shot-layout-v1",
            }),
            engineVersion: "shot-layout-v1",
            analysis: { ...analysis, version: 99 } as never,
          },
        },
      },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
    });
    expect(failed).toMatchObject({
      status: "ready",
      plan: {
        evidenceRequests: [],
        notices: [{ code: "automatic_layout_unavailable", fidelity: "degraded" }],
      },
    });
    expect(disabled).toMatchObject({
      status: "ready",
      plan: {
        evidenceRequests: [],
        notices: [{ code: "automatic_layout_disabled", fidelity: "degraded" }],
      },
    });
    expect(versionMismatch).toMatchObject({
      status: "pending",
      plan: {
        evidenceRequests: [{ kind: "automatic-speaker-layout" }],
        notices: [{ code: "automatic_layout_analyzing", fidelity: "pending" }],
      },
    });
  });

  test("applies aspect-specific manual overrides after analysis without freezing caller state", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 0,
      clipEndSec: 5,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({
        framing: { mode: "auto" },
        speakerLayoutOverrides: [
          {
            id: "manual-scene",
            aspectRatio: "9:16",
            startSec: 0,
            endSec: 5,
            layout: "two-up",
            layers: [
              {
                role: "top",
                frameX: 0.1,
                frameY: 0,
                frameWidth: 0.8,
                frameHeight: 0.5,
                rotationDeg: 0,
                cropCxNorm: 0.25,
                cropCyNorm: 0.5,
                cropZoom: 2,
              },
              {
                role: "bottom",
                frameX: 0,
                frameY: 0.5,
                frameWidth: 1,
                frameHeight: 0.5,
                rotationDeg: 0,
                cropCxNorm: 0.75,
                cropCyNorm: 0.5,
                cropZoom: 1,
              },
            ],
          },
        ],
      }),
      brollUrl: null,
      deletedRanges: [],
    });
    const source = {
      identity: "source:override",
      kind: "video" as const,
      width: 1920,
      height: 1080,
    };
    const analysis = clipAutoLayoutAnalysisSchema.parse({
      version: 1,
      engine: "shot-layout-v1",
      sourceIdentity: source.identity,
      analyzedAtISO: "2026-08-26T00:00:00.000Z",
      clipStartSec: 0,
      clipEndSec: 5,
      deletedRanges: [],
      editedDurationSec: 5,
      sourceWidth: 1920,
      sourceHeight: 1080,
      segments: [
        { subjects: [{ id: "person-0", cxNorm: 0.25, cyNorm: 0.5, zoom: 1 }, { id: "person-1", cxNorm: 0.75, cyNorm: 0.5, zoom: 1 }], startSec: 0, endSec: 5, layout: "two-up", topCxNorm: 0.25, bottomCxNorm: 0.75, topCropTrack: [{ timeSec: 0, cxNorm: 0.25, cyNorm: 0.5 }, { timeSec: 5, cxNorm: 0.4, cyNorm: 0.5 }], bottomCropTrack: [{ timeSec: 0, cxNorm: 0.75, cyNorm: 0.5 }, { timeSec: 5, cxNorm: 0.6, cyNorm: 0.5 }] },
      ],
      noSplitSegments: [
        { subjects: [{ id: "person-0", cxNorm: 0.5, cyNorm: 0.5, zoom: 1 }],  startSec: 0, endSec: 5, layout: "single", cxNorm: 0.5 },
      ],
      shotCount: 1,
      soloShotCount: 0,
      multiShotCount: 1,
      twoUpSegmentCount: 1,
      speakerCount: 2,
      mappedSpeakerCount: 2,
    });
    const inputFingerprint = automaticLayoutInputFingerprint({
      sourceIdentity: source.identity,
      clipStartSec: 0,
      clipEndSec: 5,
      deletedRanges: [],
      engineVersion: "shot-layout-v1",
    });
    const result = planClipComposition({
      document,
      source,
      evidence: {
        automaticLayout: {
          state: "available",
          value: {
            sourceIdentity: source.identity,
            inputFingerprint,
            engineVersion: "shot-layout-v1",
            analysis,
          },
        },
      },
      assets: { backgroundImage: { state: "missing" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
      targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });

    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.targets[0]?.scenes[0]?.layers[0]).toMatchObject({
      destination: { x: 108, y: 0, width: 864, height: 960 },
      speaker: {
        overrideId: "manual-scene",
        transform: { frameX: 0.1, frameWidth: 0.8, cropZoom: 2 },
        defaultTransform: { frameX: 0, frameWidth: 1, cropZoom: 1 },
      },
    });
    const topLayer = result.plan.targets[0]?.scenes[0]?.layers[0];
    if (topLayer?.kind !== "source-video") throw new Error("expected source layer");
    expect(topLayer.sourceCropTrack).toBeUndefined();
    expect(Object.isFrozen(document.studioEdits.speakerLayoutOverrides[0])).toBe(false);
    expect(Object.isFrozen(document.studioEdits.speakerLayoutOverrides[0]?.layers[0])).toBe(false);
  });

  test("rejects empty, duplicate, odd, or excessive target sets", () => {
    const base = {
      document: centerDocument(),
      source: { identity: "source", kind: "video" as const, width: 1920, height: 1080 },
      evidence: { automaticLayout: { state: "missing" as const } },
      assets: { backgroundImage: { state: "missing" as const } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
    };
    const target = { id: "one", aspectRatio: "9:16" as const, width: 1080, height: 1920 };
    expect(planClipComposition({ ...base, targets: [] })).toMatchObject({ status: "invalid", error: { code: "invalid_target" } });
    expect(planClipComposition({ ...base, targets: [target, target] })).toMatchObject({ status: "invalid", error: { code: "invalid_target" } });
    expect(planClipComposition({ ...base, targets: [{ ...target, height: 1919 }] })).toMatchObject({ status: "invalid", error: { code: "invalid_target" } });
    expect(planClipComposition({ ...base, targets: Array.from({ length: 5 }, (_, index) => ({ ...target, id: `${index}` })) })).toMatchObject({ status: "invalid", error: { code: "too_many_targets" } });
  });

  test("keeps every Center target contiguous, complete, finite, bounded, and divisible", () => {
    const targets = [
      { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 },
      { id: "square", aspectRatio: "1:1" as const, width: 1080, height: 1080 },
      { id: "landscape", aspectRatio: "16:9" as const, width: 1920, height: 1080 },
      { id: "portrait", aspectRatio: "4:5" as const, width: 1080, height: 1350 },
    ];
    const documents = [
      centerDocument(),
      editorDocumentSchema.parse({ ...centerDocument(), deletedRanges: [] }),
    ];
    for (const [source, document] of [
      [
        { identity: "landscape", kind: "video" as const, width: 1920, height: 1080 },
        documents[0]!,
      ],
      [
        { identity: "portrait", kind: "video" as const, width: 1080, height: 1920 },
        documents[1]!,
      ],
    ] as const) {
      const result = planClipComposition({
        document,
        source,
        evidence: { automaticLayout: { state: "missing" } },
        assets: { backgroundImage: { state: "missing" } },
        capabilities: {
          automaticSpeakerLayout: true,
          automaticSpeakerEngineVersion: "shot-layout-v1",
        },
        targets,
      });
      expect(result.status).toBe("ready");
      if (result.status === "invalid") throw new Error(result.error.code);
      for (const target of result.plan.targets) {
        expect(target.canvas.width % target.canvas.divisibleBy).toBe(0);
        expect(target.canvas.height % target.canvas.divisibleBy).toBe(0);
        expect(target.scenes).toHaveLength(1);
        expect(target.scenes[0]?.startSec).toBe(0);
        expect(target.scenes[0]?.endSec).toBe(result.plan.editedDurationSec);
        for (const layer of target.scenes[0]!.layers) {
          expect(Object.values(layer.destination).every(Number.isFinite)).toBe(true);
          expect(layer.destination.x + layer.destination.width).toBeLessThanOrEqual(target.canvas.width);
          expect(layer.destination.y + layer.destination.height).toBeLessThanOrEqual(target.canvas.height);
          if (layer.kind === "source-video") {
            expect(layer.sourceCrop.x + layer.sourceCrop.width).toBeLessThanOrEqual(source.width);
            expect(layer.sourceCrop.y + layer.sourceCrop.height).toBeLessThanOrEqual(source.height);
          }
        }
      }
    }
  });

  test("plans bounded Fit layers for every target and source orientation", () => {
    const targets = [
      { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 },
      { id: "square", aspectRatio: "1:1" as const, width: 1080, height: 1080 },
      { id: "landscape", aspectRatio: "16:9" as const, width: 1920, height: 1080 },
      { id: "portrait", aspectRatio: "4:5" as const, width: 1080, height: 1350 },
    ];
    for (const source of [
      { identity: "fit:landscape", kind: "video" as const, width: 1920, height: 1080 },
      { identity: "fit:portrait", kind: "video" as const, width: 1080, height: 1920 },
    ]) {
      const result = planClipComposition({
        document: fitDocument(),
        source,
        evidence: { automaticLayout: { state: "missing" } },
        assets: { backgroundImage: { state: "failed" } },
        capabilities: {
          automaticSpeakerLayout: true,
          automaticSpeakerEngineVersion: "shot-layout-v1",
        },
        targets,
      });
      expect(result.status).toBe("ready");
      if (result.status === "invalid") throw new Error(result.error.code);
      for (const target of result.plan.targets) {
        const layers = target.scenes[0]!.layers;
        expect(layers.map((layer) => layer.kind)).toEqual([
          "background",
          "source-video",
        ]);
        const sourceLayer = layers[1]!;
        expect(sourceLayer.destination.x + sourceLayer.destination.width).toBeLessThanOrEqual(
          target.canvas.width,
        );
        expect(sourceLayer.destination.y + sourceLayer.destination.height).toBeLessThanOrEqual(
          target.canvas.height,
        );
      }
    }
  });

  test("deduplicates missing Auto evidence across targets and unrelated edits", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      ...centerDocument(),
      studioEdits: studioEditsSchema.parse({ framing: { mode: "auto" } }),
    });
    const input = {
      document,
      source: { identity: "source:stable", kind: "video" as const, width: 1920, height: 1080 },
      evidence: { automaticLayout: { state: "missing" as const } },
      assets: { backgroundImage: { state: "missing" as const } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 },
        { id: "square", aspectRatio: "1:1" as const, width: 1080, height: 1080 },
      ],
    };
    const first = planClipComposition(input);
    const unrelated = planClipComposition({
      ...input,
      document: editorDocumentSchema.parse({
    version: 1,
        ...document,
        studioEdits: {
          ...document.studioEdits,
          sourceAudio: { muted: true, volume: 37 },
        },
      }),
    });
    if (first.status === "invalid" || unrelated.status === "invalid") {
      throw new Error("expected provisional Auto plans");
    }
    expect(first.plan.evidenceRequests).toHaveLength(1);
    expect(unrelated.plan.evidenceRequests).toEqual(first.plan.evidenceRequests);
  });

  test("keeps evidence fingerprints stable across caller property order", () => {
    const first = automaticLayoutInputFingerprint({
      sourceIdentity: "source:stable-key",
      clipStartSec: 2,
      clipEndSec: 10,
      deletedRanges: [
        { startSec: 4, endSec: 5 },
        { startSec: 7, endSec: 8 },
      ],
      engineVersion: "shot-layout-v1",
    });
    const reordered = automaticLayoutInputFingerprint({
      engineVersion: "shot-layout-v1",
      deletedRanges: [
        { startSec: 7, endSec: 8 },
        { startSec: 4, endSec: 5 },
      ],
      clipEndSec: 10,
      clipStartSec: 2,
      sourceIdentity: "source:stable-key",
    });

    expect(reordered).toBe(first);
  });

  test("keeps the validated 128-scene tracked two-up, four-target Automatic boundary bounded", () => {
    const startedAt = performance.now();
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 0,
      clipEndSec: 128,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({ framing: { mode: "auto" } }),
      brollUrl: null,
      deletedRanges: [],
    });
    const source = {
      identity: "source:max-scenes",
      kind: "video" as const,
      width: 1920,
      height: 1080,
    };
    const segments = Array.from({ length: 128 }, (_, index) => ({ subjects: [{ id: "person-0", cxNorm: 0.25, cyNorm: 0.5, zoom: 1 }, { id: "person-1", cxNorm: 0.75, cyNorm: 0.5, zoom: 1 }],
      startSec: index,
      endSec: index + 1,
      layout: "two-up" as const,
      topCxNorm: 0.25,
      bottomCxNorm: 0.75,
      topCropTrack: [{ timeSec: index, cxNorm: 0.25, cyNorm: 0.5 }, { timeSec: index + 1, cxNorm: 0.3, cyNorm: 0.5 }],
      bottomCropTrack: [{ timeSec: index, cxNorm: 0.75, cyNorm: 0.5 }, { timeSec: index + 1, cxNorm: 0.7, cyNorm: 0.5 }],
    }));
    const noSplitSegments = Array.from({ length: 128 }, (_, index) => ({ subjects: [{ id: "person-0", cxNorm: 0.5, cyNorm: 0.5, zoom: 1 }],
      startSec: index,
      endSec: index + 1,
      layout: "single" as const,
      cxNorm: 0.5,
      cropTrack: [{ timeSec: index, cxNorm: 0.5, cyNorm: 0.5 }, { timeSec: index + 1, cxNorm: 0.55, cyNorm: 0.5 }],
    }));
    const analysis = clipAutoLayoutAnalysisSchema.parse({
      version: 1,
      engine: "shot-layout-v1",
      sourceIdentity: source.identity,
      analyzedAtISO: "2026-08-26T00:00:00.000Z",
      clipStartSec: 0,
      clipEndSec: 128,
      deletedRanges: [],
      editedDurationSec: 128,
      sourceWidth: 960,
      sourceHeight: 540,
      segments,
      noSplitSegments,
      shotCount: 128,
      soloShotCount: 0,
      multiShotCount: 128,
      twoUpSegmentCount: 128,
      speakerCount: 2,
      mappedSpeakerCount: 2,
    });
    const inputFingerprint = automaticLayoutInputFingerprint({
      sourceIdentity: source.identity,
      clipStartSec: 0,
      clipEndSec: 128,
      deletedRanges: [],
      engineVersion: "shot-layout-v1",
    });
    const input = {
      document,
      source,
      evidence: {
        automaticLayout: {
          state: "available" as const,
          value: {
            sourceIdentity: source.identity,
            inputFingerprint,
            engineVersion: "shot-layout-v1",
            analysis,
          },
        },
      },
      assets: { backgroundImage: { state: "missing" as const } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 },
        { id: "square", aspectRatio: "1:1" as const, width: 1080, height: 1080 },
        { id: "landscape", aspectRatio: "16:9" as const, width: 1920, height: 1080 },
        { id: "portrait", aspectRatio: "4:5" as const, width: 1080, height: 1350 },
      ],
    };
    const result = planClipComposition(input);

    expect(result.status).toBe("ready");
    expect(performance.now() - startedAt).toBeLessThan(1_000);
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.targets.map((target) => target.scenes.length)).toEqual([
      128, 128, 128, 128,
    ]);
    expect(new TextEncoder().encode(JSON.stringify(result.plan)).byteLength).toBeLessThanOrEqual(
      CLIP_COMPOSITION_MAX_SERIALIZED_BYTES,
    );
    const compiledMotionTargets = result.plan.targets.map((target) => {
      const transition = target.visualLayers.find(
        (layer) => layer.kind === "transition",
      );
      expect(transition?.motion.entrance).not.toBeNull();
      expect(transition?.motion.exit).not.toBeNull();
      return transition;
    });
    expect(compiledMotionTargets).toHaveLength(4);
    const track = (index: number, center: number) => Array.from({ length: 48 }, (_, key) => ({
      timeSec: index + key / 47,
      cxNorm: center + Math.sin(key) * 0.03,
      cyNorm: 0.5,
    }));
    const maximalAnalysis = clipAutoLayoutAnalysisSchema.parse({
      ...analysis,
      segments: segments.map((segment, index) => ({ ...segment, topCropTrack: track(index, 0.25), bottomCropTrack: track(index, 0.75) })),
      noSplitSegments: noSplitSegments.map((segment, index) => ({ ...segment, cropTrack: track(index, 0.5) })),
    });
    const oversized = planClipComposition({
      ...input,
      evidence: { automaticLayout: { ...input.evidence.automaticLayout, value: { ...input.evidence.automaticLayout.value, analysis: maximalAnalysis } } },
    });
    expect(oversized).toEqual({ status: "invalid", error: { code: "plan_size_exceeded" } });
  });

  test("clips and shifts tracked crops for opening, middle, and closing inserts after source cuts", () => {
    const source = { identity: "source:insert-tracks", kind: "video" as const, width: 1920, height: 1080 };
    const document = editorDocumentSchema.parse({
      ...centerDocument(), clipStartSec: 0, clipEndSec: 8,
      deletedRanges: [{ startSec: 3, endSec: 5 }],
      studioEdits: studioEditsSchema.parse({ framing: { mode: "auto" } }),
    });
    const analysis = clipAutoLayoutAnalysisSchema.parse({
      version: 1, engine: "shot-layout-v1", sourceIdentity: source.identity,
      analyzedAtISO: "2026-10-04T00:00:00.000Z", clipStartSec: 0, clipEndSec: 8,
      deletedRanges: document.deletedRanges, editedDurationSec: 6, sourceWidth: 1920, sourceHeight: 1080,
      segments: [{ startSec: 0, endSec: 6, layout: "single", cxNorm: 0.3, cyNorm: 0.5, zoom: 1.1,
        subjects: [{ id: "speaker", cxNorm: 0.3, cyNorm: 0.5, zoom: 1.1 }],
        cropTrack: [{ timeSec: 0, cxNorm: 0.3, cyNorm: 0.5 }, { timeSec: 6, cxNorm: 0.7, cyNorm: 0.5 }],
      }],
      noSplitSegments: [{ startSec: 0, endSec: 6, layout: "single", cxNorm: 0.3, cyNorm: 0.5, zoom: 1.1,
        subjects: [{ id: "speaker", cxNorm: 0.3, cyNorm: 0.5, zoom: 1.1 }],
        cropTrack: [{ timeSec: 0, cxNorm: 0.3, cyNorm: 0.5 }, { timeSec: 6, cxNorm: 0.7, cyNorm: 0.5 }],
      }],
      shotCount: 1, soloShotCount: 1, multiShotCount: 0, twoUpSegmentCount: 0, speakerCount: 1, mappedSpeakerCount: 1,
    });
    const input = {
      document, source,
      evidence: { automaticLayout: { state: "available" as const, value: {
        sourceIdentity: source.identity,
        inputFingerprint: automaticLayoutInputFingerprint({ sourceIdentity: source.identity, clipStartSec: 0, clipEndSec: 8, deletedRanges: document.deletedRanges, engineVersion: "shot-layout-v1" }),
        engineVersion: "shot-layout-v1", analysis,
      } } },
      assets: { backgroundImage: { state: "missing" as const } },
      capabilities: { automaticSpeakerLayout: true, automaticSpeakerEngineVersion: "shot-layout-v1" },
      targets: [{ id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 }],
    };
    const base = planClipComposition(input);
    const broll = planClipComposition({ ...input, assets: { ...input.assets, broll: { state: "available", placements: [{ id: "cutaway", ref: "asset:cutaway", kind: "image", startSec: 2, endSec: 4 }] } } });
    if (broll.status === "invalid") throw new Error("expected tracked B-roll plan");
    for (const scene of broll.plan.targets[0]!.scenes) {
      const layer = scene.layers.find(layer => layer.kind === "source-video")!;
      if (layer.kind !== "source-video") throw new Error("expected tracked source");
      expect(layer.sourceCropTrack!.map(frame => frame.timeSec)).toEqual([scene.startSec, scene.endSec]);
    }
    const sceneBlocks = [[0, 1], [3, 2], [8, 1]].map(([anchorSec, durationSec], index) => ({
      schemaVersion: 1, id: `10000000-0000-4000-8000-00000000000${index + 1}`, anchorSec, durationSec,
      content: { kind: "color", color: "#000000" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null,
    }));
    const inserted = planClipComposition({ ...input, document: editorDocumentSchema.parse({ ...document, sceneBlocks }) });
    if (base.status === "invalid" || inserted.status === "invalid") throw new Error("expected tracked plans");
    expect(inserted.plan.editedDurationSec).toBe(10);
    const original = base.plan.targets[0]!.scenes[0]!.layers.find(layer => layer.kind === "source-video")!;
    if (original.kind !== "source-video") throw new Error("expected source video");
    const fragments = inserted.plan.targets[0]!.scenes.filter(scene => scene.sourceRange !== null);
    expect(fragments.map(scene => [scene.startSec, scene.endSec])).toEqual([[1, 3], [5, 8], [9, 10]]);
    for (const scene of fragments) {
      const layer = scene.layers.find(layer => layer.kind === "source-video")!;
      if (layer.kind !== "source-video") throw new Error("expected tracked source");
      expect(layer.sourceCropTrack!.map(frame => frame.timeSec)).toEqual([scene.startSec, scene.endSec]);
      for (const timeSec of [scene.startSec, (scene.startSec + scene.endSec) / 2, scene.endSec]) {
        const expected = interpolateCompositionCropTrack(original.sourceCrop, original.sourceCropTrack, scene.sourceRange!.startSec + timeSec - scene.startSec);
        const actual = interpolateCompositionCropTrack(layer.sourceCrop, layer.sourceCropTrack, timeSec);
        expect(Math.abs(actual.x - expected.x)).toBeLessThanOrEqual(1);
        expect(actual.width).toBe(expected.width);
      }
    }
  });

  test("plans explicit Split scenes per target with distinct crops and encodable 4:5 tiles", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 0,
      clipEndSec: 8,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({ framing: { mode: "split" } }),
      brollUrl: null,
      deletedRanges: [],
    });
    const source = {
      identity: "source:split",
      kind: "video" as const,
      width: 1920,
      height: 1080,
    };
    const engineVersion = "explicit-split-v1";
    const result = planClipComposition({
      document,
      source,
      evidence: {
        automaticLayout: { state: "missing" },
        splitLayout: {
          state: "available",
          value: {
            sourceIdentity: source.identity,
            inputFingerprint: splitLayoutInputFingerprint({
              sourceIdentity: source.identity,
              clipStartSec: 0,
              clipEndSec: 8,
              deletedRanges: [],
              engineVersion,
            }),
            engineVersion,
            source: "explicit-detector",
            segments: [
              { subjects: [{ id: "person-0", cxNorm: 0.2, cyNorm: 0.5, zoom: 1 }, { id: "person-1", cxNorm: 0.8, cyNorm: 0.5, zoom: 1 }],
                startSec: 0,
                endSec: 4,
                layout: "two-up",
                topCxNorm: 0.2,
                bottomCxNorm: 0.8,
              },
              { subjects: [{ id: "person-0", cxNorm: 0.72, cyNorm: 0.5, zoom: 1 }],
                startSec: 4,
                endSec: 8,
                layout: "single",
                cxNorm: 0.72,
              },
            ],
            fallbackSegments: [
              { subjects: [{ id: "person-0", cxNorm: 0.2, cyNorm: 0.5, zoom: 1 }],  startSec: 0, endSec: 4, layout: "single", cxNorm: 0.2 },
              { subjects: [{ id: "person-0", cxNorm: 0.72, cyNorm: 0.5, zoom: 1 }],  startSec: 4, endSec: 8, layout: "single", cxNorm: 0.72 },
            ],
          },
        },
      },
      assets: { backgroundImage: { state: "missing" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
        explicitSplitLayout: true,
        splitEngineVersion: engineVersion,
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
        { id: "portrait", aspectRatio: "4:5", width: 1080, height: 1350 },
        { id: "square", aspectRatio: "1:1", width: 1080, height: 1080 },
      ],
    });

    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.evidenceRequests).toEqual([]);
    expect(result.plan.targets[0]).toMatchObject({
      requestedMode: "split",
      effectiveMode: "split",
      scenes: [
        {
          startSec: 0,
          endSec: 4,
          layers: [
            {
              speaker: { role: "top" },
              destination: { x: 0, y: 0, width: 1080, height: 960 },
            },
            {
              speaker: { role: "bottom" },
              destination: { x: 0, y: 960, width: 1080, height: 960 },
            },
          ],
        },
        { startSec: 4, endSec: 8, layers: [{ speaker: { role: "single" } }] },
      ],
    });
    expect(result.plan.targets[1]?.scenes[0]?.layers).toMatchObject([
      { destination: { x: 0, y: 0, width: 1080, height: 676 } },
      { destination: { x: 0, y: 676, width: 1080, height: 674 } },
    ]);
    const verticalLayers = result.plan.targets[0]!.scenes[0]!.layers;
    expect(verticalLayers[0]).not.toMatchObject({
      sourceCrop: verticalLayers[1]?.kind === "source-video"
        ? verticalLayers[1].sourceCrop
        : null,
    });
    expect(result.plan.targets[2]).toMatchObject({
      requestedMode: "split",
      effectiveMode: "auto",
      scenes: [
        { layers: [{ speaker: { role: "single" } }] },
        { layers: [{ speaker: { role: "single" } }] },
      ],
    });
    expect(result.plan.notices).toContainEqual({
      code: "split_target_ineligible",
      fidelity: "degraded",
      targetId: "square",
      sceneId: null,
      effectiveFallback: "auto",
      userActionPossible: false,
    });
  });

  test("plans Screen PiP, face-band, and static fallbacks from one evidence contract", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 2,
      clipEndSec: 10,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({ framing: { mode: "screen" } }),
      brollUrl: null,
      deletedRanges: [],
    });
    const source = {
      identity: "source:screen",
      kind: "video" as const,
      width: 1920,
      height: 1080,
    };
    const engineVersion = "screen-layout-v1";
    const common = {
      document,
      source,
      evidence: { automaticLayout: { state: "missing" as const } },
      assets: { backgroundImage: { state: "missing" as const } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
        screenLayout: true,
        screenEngineVersion: engineVersion,
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 },
        { id: "portrait", aspectRatio: "4:5" as const, width: 1080, height: 1350 },
      ],
    };
    const fingerprint = screenLayoutInputFingerprint({
      sourceIdentity: source.identity,
      clipStartSec: 2,
      clipEndSec: 10,
      deletedRanges: [],
      engineVersion,
    });
    const pip = planClipComposition({
      ...common,
      evidence: {
        ...common.evidence,
        screenLayout: {
          state: "available" as const,
          value: {
            sourceIdentity: source.identity,
            inputFingerprint: fingerprint,
            engineVersion,
            source: "durable-pip" as const,
            pictureInPicture: {
              state: "confirmed" as const,
              rect: { x: 0.72, y: 0.68, width: 0.2, height: 0.22 },
            },
            faceBand: { state: "unavailable" as const },
          },
        },
      },
    });
    const faceBand = planClipComposition({
      ...common,
      evidence: {
        ...common.evidence,
        screenLayout: {
          state: "available" as const,
          value: {
            sourceIdentity: source.identity,
            inputFingerprint: fingerprint,
            engineVersion,
            source: "analysis" as const,
            pictureInPicture: { state: "unavailable" as const },
            faceBand: {
              state: "available" as const,
              segments: [
                { subjects: [{ id: "person-0", cxNorm: 0.75, cyNorm: 0.5, zoom: 1 }],  startSec: 0, endSec: 8, layout: "single" as const, cxNorm: 0.75 },
              ],
            },
          },
        },
      },
    });
    const pending = planClipComposition({
      ...common,
      evidence: {
        ...common.evidence,
        screenLayout: { state: "missing" as const },
      },
    });

    expect(pip.status).toBe("ready");
    expect(faceBand.status).toBe("ready");
    expect(pending.status).toBe("pending");
    if (
      pip.status === "invalid" ||
      faceBand.status === "invalid" ||
      pending.status === "invalid"
    ) {
      throw new Error("expected valid Screen plans");
    }
    expect(pip.plan.targets[0]).toMatchObject({
      requestedMode: "screen",
      effectiveMode: "screen",
      scenes: [
        {
          layers: [
            {
              kind: "source-video",
              fit: "contain",
              sourceCrop: { x: 0, y: 0, width: 1920, height: 1080 },
              destination: { x: 0, y: 0, width: 1080, height: 960 },
            },
            {
              kind: "source-video",
              fit: "cover",
              destination: { x: 0, y: 960, width: 1080, height: 960 },
            },
          ],
        },
      ],
    });
    expect(pip.plan.targets[1]?.scenes[0]?.layers).toMatchObject([
      { destination: { x: 0, y: 0, width: 1080, height: 676 } },
      { destination: { x: 0, y: 676, width: 1080, height: 674 } },
    ]);
    expect(faceBand.plan.targets[0]?.scenes[0]?.layers[1]).toMatchObject({
      sourceCrop: { x: 705, y: 0, width: 1215, height: 1080 },
    });
    expect(pending.plan.evidenceRequests).toEqual([
      {
        key: `screen-layout:${fingerprint}`,
        kind: "screen-layout",
        engineVersion,
      },
    ]);
    expect(pending.plan.notices).toEqual([
      {
        code: "screen_layout_analyzing",
        fidelity: "pending",
        targetId: "vertical",
        sceneId: null,
        effectiveFallback: "screen",
        userActionPossible: false,
      },
      {
        code: "screen_layout_analyzing",
        fidelity: "pending",
        targetId: "portrait",
        sceneId: null,
        effectiveFallback: "screen",
        userActionPossible: false,
      },
    ]);
  });

  test("rejects Split when exact 4:5 tile geometry or clamped crops duplicate tiles", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 0,
      clipEndSec: 8,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({ framing: { mode: "split" } }),
      brollUrl: null,
      deletedRanges: [],
    });
    const engineVersion = "explicit-split-v1";
    const planFor = (source: { identity: string; width: number; height: number }) =>
      planClipComposition({
        document,
        source: { ...source, kind: "video" as const },
        evidence: {
          automaticLayout: { state: "missing" as const },
          splitLayout: {
            state: "available" as const,
            value: {
              sourceIdentity: source.identity,
              inputFingerprint: splitLayoutInputFingerprint({
                sourceIdentity: source.identity,
                clipStartSec: 0,
                clipEndSec: 8,
                deletedRanges: [],
                engineVersion,
              }),
              engineVersion,
              source: "explicit-detector" as const,
              segments: [
                { subjects: [{ id: "person-0", cxNorm: 0.01, cyNorm: 0.5, zoom: 1 }, { id: "person-1", cxNorm: 0.02, cyNorm: 0.5, zoom: 1 }],
                  startSec: 0,
                  endSec: 8,
                  layout: "two-up" as const,
                  topCxNorm: 0.01,
                  bottomCxNorm: 0.02,
                },
              ],
              fallbackSegments: [
                { subjects: [{ id: "person-0", cxNorm: 0.5, cyNorm: 0.5, zoom: 1 }],  startSec: 0, endSec: 8, layout: "single" as const, cxNorm: 0.5 },
              ],
            },
          },
        },
        assets: { backgroundImage: { state: "missing" as const } },
        capabilities: {
          automaticSpeakerLayout: true,
          automaticSpeakerEngineVersion: "shot-layout-v1",
          explicitSplitLayout: true,
          splitEngineVersion: engineVersion,
        },
        targets: [
          { id: "portrait", aspectRatio: "4:5" as const, width: 1080, height: 1350 },
        ],
      });

    const boundary = planFor({ identity: "source:boundary", width: 1600, height: 1000 });
    expect(boundary.status).toBe("ready");
    if (boundary.status === "invalid") throw new Error(boundary.error.code);
    expect(boundary.plan.notices[0]?.code).toBe("split_target_ineligible");

    const duplicated = planFor({ identity: "source:duplicate", width: 1920, height: 1080 });
    expect(duplicated.status).toBe("ready");
    if (duplicated.status === "invalid") throw new Error(duplicated.error.code);
    expect(duplicated.plan.targets[0]?.effectiveMode).toBe("auto");
    expect(duplicated.plan.targets[0]?.scenes[0]?.layers).toHaveLength(1);
    expect(duplicated.plan.notices[0]?.code).toBe("split_tiles_not_distinct");
    expect(duplicated.plan.notices[0]?.sceneId).not.toBeNull();
  });

  test("uses a static Screen speaker tile when the face band has no lateral crop room", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 0,
      clipEndSec: 8,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({ framing: { mode: "screen" } }),
      brollUrl: null,
      deletedRanges: [],
    });
    const source = {
      identity: "source:portrait-screen",
      kind: "video" as const,
      width: 1080,
      height: 1920,
    };
    const engineVersion = "screen-layout-v1";
    const result = planClipComposition({
      document,
      source,
      evidence: {
        automaticLayout: { state: "missing" },
        screenLayout: {
          state: "available",
          value: {
            sourceIdentity: source.identity,
            inputFingerprint: screenLayoutInputFingerprint({
              sourceIdentity: source.identity,
              clipStartSec: 0,
              clipEndSec: 8,
              deletedRanges: [],
              engineVersion,
            }),
            engineVersion,
            source: "analysis",
            pictureInPicture: { state: "unavailable" },
            faceBand: {
              state: "available",
              segments: [
                { subjects: [{ id: "person-0", cxNorm: 0.9, cyNorm: 0.5, zoom: 1 }],  startSec: 0, endSec: 8, layout: "single", cxNorm: 0.9 },
              ],
            },
          },
        },
      },
      assets: { backgroundImage: { state: "missing" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
        screenLayout: true,
        screenEngineVersion: engineVersion,
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
      ],
    });
    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.notices[0]?.code).toBe("screen_static_center_fallback");
  });

  test("keeps Split failure, stale-evidence, and edited-timeline fallbacks typed", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 0,
      clipEndSec: 10,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({ framing: { mode: "split" } }),
      brollUrl: null,
      deletedRanges: [{ startSec: 4, endSec: 6 }],
    });
    const source = {
      identity: "source:split-failures",
      kind: "video" as const,
      width: 1920,
      height: 1080,
    };
    const engineVersion = "explicit-split-v1";
    const common = {
      document,
      source,
      assets: { backgroundImage: { state: "missing" as const } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
        explicitSplitLayout: true,
        splitEngineVersion: engineVersion,
      },
      targets: [
        {
          id: "vertical",
          aspectRatio: "9:16" as const,
          width: 1080,
          height: 1920,
        },
      ],
    };

    for (const reason of [
      "detection_unavailable",
      "insufficient_clusters",
      "empty_plan",
      "no_two_up_segments",
    ] as const) {
      const result = planClipComposition({
        ...common,
        evidence: {
          automaticLayout: { state: "missing" },
          splitLayout: { state: "failed", reason },
        },
      });
      expect(result.status).toBe("ready");
      if (result.status === "invalid") throw new Error(result.error.code);
      expect(result.plan.evidenceRequests).toEqual([]);
      expect(result.plan.targets[0]?.effectiveMode).toBe("center");
      expect(result.plan.targets[0]?.scenes[0]).toMatchObject({
        startSec: 0,
        endSec: 8,
      });
      expect(result.plan.notices[0]?.code).toBe(`split_${reason}`);
    }

    const stale = planClipComposition({
      ...common,
      evidence: {
        automaticLayout: { state: "missing" },
        splitLayout: {
          state: "available",
          value: {
            sourceIdentity: source.identity,
            inputFingerprint: "stale",
            engineVersion,
            source: "explicit-detector",
            segments: [
              { subjects: [{ id: "person-0", cxNorm: 0.25, cyNorm: 0.5, zoom: 1 }, { id: "person-1", cxNorm: 0.75, cyNorm: 0.5, zoom: 1 }],
                startSec: 0,
                endSec: 8,
                layout: "two-up",
                topCxNorm: 0.25,
                bottomCxNorm: 0.75,
              },
            ],
            fallbackSegments: [
              { subjects: [{ id: "person-0", cxNorm: 0.5, cyNorm: 0.5, zoom: 1 }],  startSec: 0, endSec: 8, layout: "single", cxNorm: 0.5 },
            ],
          },
        },
      },
    });
    expect(stale.status).toBe("pending");
    if (stale.status === "invalid") throw new Error(stale.error.code);
    expect(stale.plan.notices[0]?.code).toBe("split_layout_analyzing");
    expect(stale.plan.evidenceRequests).toHaveLength(1);
  });

  test("keeps Screen PiP gating and unavailable-analysis fallbacks explicit", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 0,
      clipEndSec: 8,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({ framing: { mode: "screen" } }),
      brollUrl: null,
      deletedRanges: [],
    });
    const source = {
      identity: "source:screen-failures",
      kind: "video" as const,
      width: 1920,
      height: 1080,
    };
    const engineVersion = "screen-layout-v1";
    const fingerprint = screenLayoutInputFingerprint({
      sourceIdentity: source.identity,
      clipStartSec: 0,
      clipEndSec: 8,
      deletedRanges: [],
      engineVersion,
    });
    const common = {
      document,
      source,
      assets: { backgroundImage: { state: "missing" as const } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
        screenLayout: true,
        screenEngineVersion: engineVersion,
      },
      targets: [
        {
          id: "vertical",
          aspectRatio: "9:16" as const,
          width: 1080,
          height: 1920,
        },
      ],
    };
    const tinyPip = planClipComposition({
      ...common,
      evidence: {
        automaticLayout: { state: "missing" },
        screenLayout: {
          state: "available",
          value: {
            sourceIdentity: source.identity,
            inputFingerprint: fingerprint,
            engineVersion,
            source: "analysis",
            pictureInPicture: {
              state: "confirmed",
              rect: { x: 0.7, y: 0.7, width: 0.05, height: 0.05 },
            },
            faceBand: { state: "unavailable" },
          },
        },
      },
    });
    expect(tinyPip.status).toBe("ready");
    if (tinyPip.status === "invalid") throw new Error(tinyPip.error.code);
    expect(tinyPip.plan.targets[0]?.effectiveMode).toBe("screen");
    expect(tinyPip.plan.notices[0]?.code).toBe("screen_pip_too_small");

    for (const reason of [
      "analysis_unavailable",
      "detection_unavailable",
      "no_face_detected",
      "no_trustworthy_faces",
    ] as const) {
      const failed = planClipComposition({
        ...common,
        evidence: {
          automaticLayout: { state: "missing" },
          screenLayout: { state: "failed", reason },
        },
      });
      expect(failed.status).toBe("ready");
      if (failed.status === "invalid") throw new Error(failed.error.code);
      expect(failed.plan.evidenceRequests).toEqual([]);
      expect(failed.plan.targets[0]?.effectiveMode).toBe("screen");
      expect(failed.plan.notices[0]?.code).toBe(`screen_${reason}`);
    }

    const disabled = planClipComposition({
      ...common,
      capabilities: { ...common.capabilities, screenLayout: false },
      evidence: {
        automaticLayout: { state: "missing" },
        screenLayout: { state: "disabled" },
      },
    });
    expect(disabled.status).toBe("ready");
    if (disabled.status === "invalid") throw new Error(disabled.error.code);
    expect(disabled.plan.targets[0]?.effectiveMode).toBe("center");
    expect(disabled.plan.notices[0]?.code).toBe("screen_layout_disabled");
  });

  test("plans resolved B-roll windows as edited-time layers over the existing base composition", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 10,
      clipEndSec: 20,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({ framing: { mode: "center" } }),
      brollUrl: "https://example.com/cutaway.mp4",
      deletedRanges: [{ startSec: 13, endSec: 15 }],
    });
    const result = planClipComposition({
      document,
      source: {
        identity: "source:broll",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { automaticLayout: { state: "missing" } },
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
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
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
      [0, 2, ["source-video"]],
      [2, 5.5, ["source-video", "broll-video"]],
      [5.5, 8, ["source-video"]],
    ]);
    expect(result.plan.targets[0]?.scenes[1]?.layers[1]).toEqual({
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
      motion: null,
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
        framing: { mode: "center" },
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
    const result = planClipComposition({
      document,
      source: { identity: "source:generated-still", kind: "video", width: 1920, height: 1080 },
      evidence: { automaticLayout: { state: "missing" } },
      assets: {
        backgroundImage: { state: "missing" },
        broll: {
          state: "available",
          placements: [{ id: "generated-1", ref: "visual_asset:still", kind: "image", startSec: 2, endSec: 6 }],
        },
      },
      capabilities: { automaticSpeakerLayout: true, automaticSpeakerEngineVersion: "shot-layout-v1" },
      targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });

    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.targets[0]?.scenes[1]?.layers[1]).toMatchObject({
      kind: "broll-image",
      sourceRef: "visual_asset:still",
      activeRange: { startSec: 2, endSec: 6 },
    });
  });

  test("keeps automatic speaker scenes below B-roll and makes Split fallback truthful for the whole target", () => {
    const automaticDocument = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 0,
      clipEndSec: 8,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({ framing: { mode: "auto" } }),
      brollUrl: "https://example.com/cutaway.mp4",
      deletedRanges: [],
    });
    const source = {
      identity: "source:broll-auto",
      kind: "video" as const,
      width: 1920,
      height: 1080,
    };
    const analysis = clipAutoLayoutAnalysisSchema.parse({
      version: 1,
      engine: "shot-layout-v1",
      sourceIdentity: source.identity,
      clipStartSec: 0,
      clipEndSec: 8,
      deletedRanges: [],
      editedDurationSec: 8,
      analyzedAtISO: "2026-08-26T00:00:00.000Z",
      sourceWidth: 1920,
      sourceHeight: 1080,
      segments: [
        { subjects: [{ id: "person-0", cxNorm: 0.25, cyNorm: 0.5, zoom: 1 }],  startSec: 0, endSec: 4, layout: "single", cxNorm: 0.25 },
        { subjects: [{ id: "person-0", cxNorm: 0.75, cyNorm: 0.5, zoom: 1 }],  startSec: 4, endSec: 8, layout: "single", cxNorm: 0.75 },
      ],
      noSplitSegments: [
        { subjects: [{ id: "person-0", cxNorm: 0.25, cyNorm: 0.5, zoom: 1 }],  startSec: 0, endSec: 4, layout: "single", cxNorm: 0.25 },
        { subjects: [{ id: "person-0", cxNorm: 0.75, cyNorm: 0.5, zoom: 1 }],  startSec: 4, endSec: 8, layout: "single", cxNorm: 0.75 },
      ],
      shotCount: 2,
      soloShotCount: 2,
      multiShotCount: 0,
      twoUpSegmentCount: 0,
      speakerCount: 1,
      mappedSpeakerCount: 1,
    });
    const automaticLayout = {
      state: "available" as const,
      value: {
        sourceIdentity: source.identity,
        inputFingerprint: automaticLayoutInputFingerprint({
          sourceIdentity: source.identity,
          clipStartSec: 0,
          clipEndSec: 8,
          deletedRanges: [],
          engineVersion: "shot-layout-v1",
        }),
        engineVersion: "shot-layout-v1",
        analysis,
      },
    };
    const common = {
      source,
      assets: {
        backgroundImage: { state: "missing" as const },
        broll: {
          state: "available" as const,
          placements: [
            { id: "cutaway", ref: "broll:cutaway", startSec: 2, endSec: 6 },
          ],
        },
      },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
        explicitSplitLayout: true,
        splitEngineVersion: "explicit-split-v1",
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 },
      ],
    };
    const automatic = planClipComposition({
      ...common,
      document: automaticDocument,
      evidence: { automaticLayout },
    });
    const split = planClipComposition({
      ...common,
      document: { ...automaticDocument, studioEdits: studioEditsSchema.parse({ framing: { mode: "split" } }) },
      evidence: { automaticLayout, splitLayout: { state: "missing" } },
    });

    expect(automatic.status).toBe("ready");
    expect(split.status).toBe("ready");
    if (automatic.status === "invalid" || split.status === "invalid") {
      throw new Error("expected ready B-roll plans");
    }
    expect(automatic.plan.targets[0]?.scenes).toHaveLength(4);
    expect(automatic.plan.targets[0]?.scenes[1]?.layers).toMatchObject([
      { kind: "source-video", speaker: { role: "single" } },
      { kind: "broll-video", sourceRef: "broll:cutaway" },
    ]);
    expect(split.plan.evidenceRequests).toEqual([]);
    expect(split.plan.targets[0]?.effectiveMode).toBe("auto");
    expect(split.plan.notices).toContainEqual({
      code: "split_broll_conflict",
      fidelity: "degraded",
      targetId: "vertical",
      sceneId: null,
      effectiveFallback: "auto",
      userActionPossible: false,
    });
    expect(split.plan.targets[0]?.scenes.every((scene) =>
      scene.layers.some((layer) => layer.kind === "source-video"),
    )).toBe(true);
  });

  test("omits failed optional B-roll without degrading the requested base mode", () => {
    const document = editorDocumentSchema.parse({
    version: 1,
      ...centerDocument(),
      brollUrl: "https://example.com/missing.mp4",
    });
    const result = planClipComposition({
      document,
      source: { identity: "source:broll-missing", kind: "video", width: 1920, height: 1080 },
      evidence: { automaticLayout: { state: "missing" } },
      assets: {
        backgroundImage: { state: "missing" },
        broll: { state: "failed" },
      },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
      ],
    });

    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.targets[0]?.effectiveMode).toBe("center");
    expect(result.plan.targets[0]?.scenes).toHaveLength(1);
    expect(result.plan.notices).toContainEqual({
      code: "broll_asset_unavailable",
      fidelity: "degraded",
      targetId: "vertical",
      sceneId: null,
      effectiveFallback: "center",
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
        framing: { mode: "center" },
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
        transition: { type: "dip-white", durationSec: 0.5 },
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
      evidence: { automaticLayout: { state: "missing" as const } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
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

    const available = planClipComposition({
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
      ["layer:transition:vertical", "transition", 60, { startSec: 0, endSec: 8 }],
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
      ["layer:transition:horizontal", "transition", { x: 0, y: 0, width: 1920, height: 1080 }],
      ["layer:output-treatment:horizontal", "output-treatment", { x: 0, y: 0, width: 1920, height: 1080 }],
    ]);
    expect(available.plan.targets[1]?.visualLayers.at(-2)).toMatchObject({
      kind: "transition",
      application: "overlay",
      motion: {
        entrance: { range: { startSec: 0, endSec: 0.5 } },
        exit: { range: { startSec: 7.5, endSec: 8 } },
      },
    });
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
    const freeLogo = planClipComposition({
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

    const failedLogo = planClipComposition({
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
      effectiveFallback: "center",
      userActionPossible: true,
    });
  });

  test("requests only Automatic evidence for a screen-family scene", () => {
    const source = {
      identity: "source:scene-layout-evidence",
      kind: "video" as const,
      width: 1920,
      height: 1080,
    };
    const document = editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 0,
      clipEndSec: 10,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({
        framing: { mode: "center" },
        sceneLayouts: [
          {
            id: "screen-scene",
            aspectRatio: "9:16",
            startSec: 2,
            endSec: 5,
            preset: "screen-top",
          },
        ],
      }),
      brollUrl: null,
      deletedRanges: [],
    });
    const result = planClipComposition({
      document,
      source,
      evidence: {
        automaticLayout: { state: "missing" },
        screenLayout: { state: "missing" },
      },
      assets: {
        backgroundImage: { state: "missing" },
        broll: {
          state: "available",
          placements: [
            {
              id: "unrelated-broll",
              ref: "broll:unrelated",
              startSec: 7,
              endSec: 8,
              kind: "video",
            },
          ],
        },
      },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
        screenLayout: true,
        screenEngineVersion: "screen-layout-v1",
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
      ],
    });
    expect(result.status).toBe("pending");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.evidenceRequests.map((request) => request.kind)).toEqual([
      "automatic-speaker-layout",
    ]);

    const analysis = clipAutoLayoutAnalysisSchema.parse({
      version: 1,
      engine: "shot-layout-v1",
      sourceIdentity: source.identity,
      analyzedAtISO: "2026-09-13T00:00:00.000Z",
      clipStartSec: 0,
      clipEndSec: 10,
      deletedRanges: [],
      editedDurationSec: 10,
      sourceWidth: source.width,
      sourceHeight: source.height,
      segments: [{ subjects: [{ id: "person-0", cxNorm: 0.4, cyNorm: 0.5, zoom: 1 }],  startSec: 0, endSec: 10, layout: "single", cxNorm: 0.4 }],
      noSplitSegments: [
        { subjects: [{ id: "person-0", cxNorm: 0.4, cyNorm: 0.5, zoom: 1 }],  startSec: 0, endSec: 10, layout: "single", cxNorm: 0.4 },
      ],
      shotCount: 1,
      soloShotCount: 1,
      multiShotCount: 0,
      twoUpSegmentCount: 0,
      speakerCount: 1,
      mappedSpeakerCount: 1,
    });
    const available = planClipComposition({
      document,
      source,
      evidence: {
        automaticLayout: {
          state: "available",
          value: {
            sourceIdentity: source.identity,
            inputFingerprint: automaticLayoutInputFingerprint({
              sourceIdentity: source.identity,
              clipStartSec: 0,
              clipEndSec: 10,
              deletedRanges: [],
              engineVersion: "shot-layout-v1",
            }),
            engineVersion: "shot-layout-v1",
            analysis,
          },
        },
        screenLayout: { state: "missing" },
      },
      assets: { backgroundImage: { state: "missing" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
        screenLayout: true,
        screenEngineVersion: "screen-layout-v1",
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
      ],
    });
    expect(available.status).toBe("ready");
    if (available.status === "invalid") throw new Error(available.error.code);
    expect(available.plan.evidenceRequests).toEqual([]);
    const selected = available.plan.targets[0]!.scenes.find(
      (scene) => scene.layoutSelection?.id === "screen-scene",
    )!;
    expect(selected.layers).toMatchObject([
      { kind: "background", color: "#000000", imageRef: null },
      {
        kind: "source-video",
        sourceCrop: { x: 0, y: 0, width: 1920, height: 1080 },
        fit: "contain",
      },
      { kind: "source-video", speaker: { role: "single" }, fit: "cover" },
    ]);
  });

  test("scopes a side-by-side preset to its interval using analyzed subjects on 16:9", () => {
    const source = {
      identity: "source:scene-layout-geometry",
      kind: "video" as const,
      width: 1920,
      height: 1080,
    };
    const document = editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 0,
      clipEndSec: 10,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({
        framing: { mode: "center" },
        speakerLayoutOverrides: [
          {
            id: "manual-two-speakers",
            aspectRatio: "16:9",
            startSec: 2,
            endSec: 4,
            layout: "two-up",
            layers: [
              {
                role: "top",
                frameX: 0.1,
                frameY: 0.1,
                frameWidth: 0.35,
                frameHeight: 0.8,
                rotationDeg: -4,
                cropCxNorm: 0.25,
                cropCyNorm: 0.5,
                cropZoom: 1.2,
              },
              {
                role: "bottom",
                frameX: 0.55,
                frameY: 0.1,
                frameWidth: 0.35,
                frameHeight: 0.8,
                rotationDeg: 5,
                cropCxNorm: 0.75,
                cropCyNorm: 0.5,
                cropZoom: 1.1,
              },
            ],
          },
        ],
        sceneLayouts: [
          {
            id: "two-speakers",
            aspectRatio: "16:9",
            startSec: 2,
            endSec: 4,
            preset: "side-by-side",
          },
          {
            id: "automatic-scene",
            aspectRatio: "16:9",
            startSec: 5.0004,
            endSec: 10,
            preset: "auto",
          },
        ],
      }),
      brollUrl: null,
      deletedRanges: [],
    });
    const analysis = clipAutoLayoutAnalysisSchema.parse({
      version: 1,
      engine: "shot-layout-v1",
      sourceIdentity: source.identity,
      analyzedAtISO: "2026-09-13T00:00:00.000Z",
      clipStartSec: 0,
      clipEndSec: 10,
      deletedRanges: [],
      editedDurationSec: 10,
      sourceWidth: source.width,
      sourceHeight: source.height,
      segments: [
        { subjects: [{ id: "person-0", cxNorm: 0.25, cyNorm: 0.5, zoom: 1 }, { id: "person-1", cxNorm: 0.75, cyNorm: 0.5, zoom: 1 }],
          startSec: 0,
          endSec: 5,
          layout: "two-up",
          topCxNorm: 0.25,
          bottomCxNorm: 0.75,
        },
        { subjects: [{ id: "person-0", cxNorm: 0.5, cyNorm: 0.5, zoom: 1 }],  startSec: 5, endSec: 10, layout: "single", cxNorm: 0.5 },
      ],
      noSplitSegments: [
        { subjects: [{ id: "person-0", cxNorm: 0.25, cyNorm: 0.5, zoom: 1 }],  startSec: 0, endSec: 5, layout: "single", cxNorm: 0.25 },
        { subjects: [{ id: "person-0", cxNorm: 0.5, cyNorm: 0.5, zoom: 1 }],  startSec: 5, endSec: 10, layout: "single", cxNorm: 0.5 },
      ],
      shotCount: 2,
      soloShotCount: 1,
      multiShotCount: 1,
      twoUpSegmentCount: 1,
      speakerCount: 2,
      mappedSpeakerCount: 2,
    });
    const fingerprint = automaticLayoutInputFingerprint({
      sourceIdentity: source.identity,
      clipStartSec: 0,
      clipEndSec: 10,
      deletedRanges: [],
      engineVersion: "shot-layout-v1",
    });
    const result = planClipComposition({
      document,
      source,
      evidence: {
        automaticLayout: {
          state: "available",
          value: {
            sourceIdentity: source.identity,
            inputFingerprint: fingerprint,
            engineVersion: "shot-layout-v1",
            analysis,
          },
        },
      },
      assets: { backgroundImage: { state: "missing" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
      targets: [
        { id: "horizontal", aspectRatio: "16:9", width: 1920, height: 1080 },
      ],
    });
    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    const target = result.plan.targets[0]!;
    expect(target.scenes.map((scene) => [scene.startSec, scene.endSec])).toEqual([
      [0, 2],
      [2, 4],
      [4, 5.0004],
      [5.0004, 10],
    ]);
    const selected = target.scenes[1]!;
    expect(selected.layoutSelection).toEqual({
      id: "two-speakers",
      preset: "side-by-side",
    });
    expect(selected.layers).toMatchObject([
      {
        kind: "source-video",
        destination: { x: 192, y: 108, width: 672, height: 864 },
        rotationDeg: -4,
        speaker: { role: "top", overrideId: "manual-two-speakers" },
      },
      {
        kind: "source-video",
        destination: { x: 1056, y: 108, width: 672, height: 864 },
        rotationDeg: 5,
        speaker: { role: "bottom", overrideId: "manual-two-speakers" },
      },
    ]);
    expect(target.scenes[0]?.layoutSelection).toBeNull();
    expect(target.scenes[2]?.layoutSelection).toBeNull();
    expect(target.scenes[3]).toMatchObject({
      layoutSelection: { id: "automatic-scene", preset: "auto" },
      layers: [{ kind: "source-video", speaker: { role: "single" } }],
    });
    expect(
      selected.layers[0]?.kind === "source-video" &&
        selected.layers[1]?.kind === "source-video" &&
        selected.layers[0].sourceCrop.x !== selected.layers[1].sourceCrop.x,
    ).toBe(true);
  });

  test("keeps stale background images out of a color-backed Fit scene", () => {
    const document = editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 0,
      clipEndSec: 4,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({
        framing: { mode: "center" },
        background: {
          mode: "color",
          color: "#123456",
          imageUrl: "https://example.com/stale.jpg",
        },
        sceneLayouts: [
          {
            id: "fit-all",
            aspectRatio: "9:16",
            startSec: 0,
            endSec: 4,
            preset: "fit",
          },
        ],
      }),
      brollUrl: null,
      deletedRanges: [],
    });
    const result = planClipComposition({
      document,
      source: {
        identity: "source:fit-scene",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { automaticLayout: { state: "missing" } },
      assets: { backgroundImage: { state: "available", ref: "background:stale" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
      ],
    });
    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.evidenceRequests).toEqual([]);
    expect(result.plan.targets[0]?.scenes[0]?.layers[0]).toMatchObject({
      kind: "background",
      color: "#123456",
      imageRef: null,
    });
  });

  test("uses black for a Fit scene when background is off despite stale values", () => {
    const document = editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 0,
      clipEndSec: 4,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({
        framing: { mode: "center" },
        background: {
          mode: "off",
          color: "#123456",
          imageUrl: "https://example.com/stale.jpg",
        },
        sceneLayouts: [
          {
            id: "fit-all",
            aspectRatio: "9:16",
            startSec: 0,
            endSec: 4,
            preset: "fit",
          },
        ],
      }),
      brollUrl: null,
      deletedRanges: [],
    });
    const result = planClipComposition({
      document,
      source: {
        identity: "source:fit-scene-no-background",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { automaticLayout: { state: "missing" } },
      assets: { backgroundImage: { state: "available", ref: "background:stale" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
      ],
    });
    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.targets[0]?.scenes[0]?.layers[0]).toMatchObject({
      kind: "background",
      color: "#000000",
      imageRef: null,
    });
  });

  test("draws Automatic Fit scenes on the clip's resolved background", () => {
    const source = {
      identity: "source:automatic-fit-background",
      kind: "video" as const,
      width: 1920,
      height: 1080,
    };
    const fitSegment = {
      subjects: [],
      startSec: 0,
      endSec: 4,
      layout: "single" as const,
      cxNorm: 0.5,
      intent: "fit" as const,
    };
    const analysis = clipAutoLayoutAnalysisSchema.parse({
      version: 1,
      engine: "shot-layout-v1",
      sourceIdentity: source.identity,
      analyzedAtISO: "2026-10-04T00:00:00.000Z",
      clipStartSec: 0,
      clipEndSec: 4,
      deletedRanges: [],
      editedDurationSec: 4,
      sourceWidth: source.width,
      sourceHeight: source.height,
      segments: [fitSegment],
      noSplitSegments: [fitSegment],
      shotCount: 1,
      soloShotCount: 1,
      multiShotCount: 0,
      twoUpSegmentCount: 0,
      speakerCount: 0,
      mappedSpeakerCount: 0,
    });
    const plan = (studioEdits: Record<string, unknown>) => {
      const result = planClipComposition({
        document: editorDocumentSchema.parse({
          version: 1,
          clipStartSec: 0,
          clipEndSec: 4,
          captionPreset: captionPresetSchema.parse({}),
          transcriptSlice: [],
          studioEdits: studioEditsSchema.parse(studioEdits),
          brollUrl: null,
          deletedRanges: [],
        }),
        source,
        evidence: {
          automaticLayout: {
            state: "available",
            value: {
              sourceIdentity: source.identity,
              inputFingerprint: automaticLayoutInputFingerprint({
                sourceIdentity: source.identity,
                clipStartSec: 0,
                clipEndSec: 4,
                deletedRanges: [],
                engineVersion: "shot-layout-v1",
              }),
              engineVersion: "shot-layout-v1",
              analysis,
            },
          },
        },
        assets: { backgroundImage: { state: "missing" } },
        capabilities: {
          automaticSpeakerLayout: true,
          automaticSpeakerEngineVersion: "shot-layout-v1",
        },
        targets: [
          { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
        ],
      });
      if (result.status === "invalid") throw new Error(result.error.code);
      return result.plan.targets[0]!.scenes.flatMap((scene) =>
        scene.layers.filter((layer) => layer.kind === "background"),
      );
    };

    // Auto framing implies background "off": a remembered color stays unused.
    expect(
      plan({
        framing: { mode: "auto" },
        background: { mode: "off", color: "#123456", imageUrl: null },
      }),
    ).toEqual([expect.objectContaining({ color: "#000000", imageRef: null })]);

    // An Auto scene inside a colored Fit clip matches the rest of the clip.
    expect(
      plan({
        framing: { mode: "auto" },
        background: { mode: "color", color: "#123456", imageUrl: null },
        sceneLayouts: [
          {
            id: "auto-scene",
            aspectRatio: "9:16",
            startSec: 0,
            endSec: 4,
            preset: "auto",
          },
        ],
      }),
    ).toEqual([expect.objectContaining({ color: "#123456", imageRef: null })]);
  });

  test("does not manufacture a second speaker when analysis cannot supply one", () => {
    const document = editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 0,
      clipEndSec: 4,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({
        framing: { mode: "center" },
        sceneLayouts: [
          {
            id: "unavailable-two-up",
            aspectRatio: "9:16",
            startSec: 0,
            endSec: 4,
            preset: "stacked",
          },
        ],
      }),
      brollUrl: null,
      deletedRanges: [],
    });
    const result = planClipComposition({
      document,
      source: {
        identity: "source:no-two-up",
        kind: "video",
        width: 1920,
        height: 1080,
      },
      evidence: { automaticLayout: { state: "failed" } },
      assets: { backgroundImage: { state: "missing" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
      targets: [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
      ],
    });
    expect(result.status).toBe("ready");
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.plan.targets[0]?.scenes[0]?.layers).toHaveLength(1);
    expect(result.plan.notices).toContainEqual({
      code: "scene_layout_subjects_unavailable",
      fidelity: "degraded",
      targetId: "vertical",
      sceneId: "scene:center:vertical:0:layout-slice:0",
      effectiveFallback: "center",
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
    const result = planClipComposition({
      document: centerDocument(),
      source: { identity: "source:watermark", kind: "video", width: 1920, height: 1080 },
      evidence: { automaticLayout: { state: "missing" } },
      assets: { backgroundImage: { state: "missing" } },
      capabilities: {
        automaticSpeakerLayout: true,
        automaticSpeakerEngineVersion: "shot-layout-v1",
      },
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
