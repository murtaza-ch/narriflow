import { describe, expect, test } from "bun:test";

import { DEFAULT_CAPTION_PRESET } from "./caption-preset";
import { clipDetectionLlmResponseSchema } from "./clip";
import {
  ADDED_SCENES_CAP_MESSAGE,
  EDITOR_HISTORY_LIMIT,
  addedScenesRoomSec,
  applyEditorAction,
  applyWithHistory,
  canRedo,
  canUndo,
  createEditorHistory,
  clipExportDurationSec,
  deletedRangesEqual,
  editorDocumentSchema,
  editorDocumentUsesTransitions,
  editorDocumentsEqual,
  redoEditor,
  undoEditor,
  type EditorDocument,
} from "./editor-document";
import {
  MEDIA_OVERLAY_LIMITS,
  STUDIO_EDIT_LIMITS,
  studioEditsSchema,
  studioMusicBlockSchema,
  studioSfxPlacementSchema,
} from "./studio-edits";
import { studioTextLayerSchema } from "./text-layer";
import type { TranscriptUtterance } from "./transcript";

function makeUtterance(
  index: number,
  startSec: number,
  words: string[],
): TranscriptUtterance {
  const wordDur = 0.5;
  return {
    index,
    speaker: 0,
    speakerLabel: "Speaker A",
    startSec,
    endSec: startSec + words.length * wordDur,
    text: words.join(" "),
    confidence: null,
    words: words.map((word, i) => ({
      word,
      startSec: startSec + i * wordDur,
      endSec: startSec + (i + 1) * wordDur,
      confidence: null,
    })),
  };
}

function makeDocument(): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 10,
    clipEndSec: 40,
    captionPreset: DEFAULT_CAPTION_PRESET,
    transcriptSlice: [
      makeUtterance(0, 10, ["so", "as", "you", "can"]),
      makeUtterance(1, 14, ["this", "smaller", "again"]),
    ],
    studioEdits: studioEditsSchema.parse(undefined),
    brollUrl: null,
    deletedRanges: [],
  });
}

describe("renderable edited timing", () => {
  test("export duration excludes a discarded 50ms fragment", () => {
    expect(clipExportDurationSec({
      startSec: 0, endSec: 3.2,
      deletedRanges: [{ startSec: 0.05, endSec: 0.3 }],
      sceneBlocks: [],
    })).toBe(2.9);
  });

  test("deleting footage rebases overlays past a discarded fragment", () => {
    const document = editorDocumentSchema.parse({
      ...makeDocumentWithTextLayer(0.4, 1.4),
      clipStartSec: 0, clipEndSec: 3.2, transcriptSlice: [],
    });
    const next = applyEditorAction(document, {
      type: "deleteRange", range: { startSec: 0.05, endSec: 0.3 },
    });
    expect(next.studioEdits.textLayers[0]).toMatchObject({ startSec: 0.1, endSec: 1.1 });
  });

  test("deleting footage (and the 50 ms fragment before it) keeps scene layout edits on their footage and drops emptied ones", () => {
    const base = editorDocumentSchema.parse({ ...makeDocument(), clipStartSec: 0, clipEndSec: 3.2, transcriptSlice: [] });
    const document = {
      ...base,
      studioEdits: {
        ...base.studioEdits,
        layout: {
          ...base.studioEdits.layout,
          scenes: [
            { id: "a", aspectRatio: "9:16" as const, startSec: 0.05, endSec: 0.3, layout: "split" as const },
            { id: "b", aspectRatio: "9:16" as const, startSec: 1, endSec: 2, layout: "fit" as const },
          ],
        },
      },
    };
    const next = applyEditorAction(document, { type: "deleteRange", range: { startSec: 0.05, endSec: 0.3 } });
    expect(next.studioEdits.layout.scenes).toEqual([
      { id: "b", aspectRatio: "9:16", startSec: 0.7, endSec: 1.7, layout: "fit" },
    ]);
    expect(next.studioEdits.layout.preferences).toBe(document.studioEdits.layout.preferences);
  });

  test("restoring a cut keeps pins of the scenes beside it on their own footage", () => {
    // 0–15 s with source 5–10 s cut: edited 0–5 s is source 0–5, edited 5–10 s is source 10–15.
    const base = editorDocumentSchema.parse({
      ...makeDocument(), clipStartSec: 0, clipEndSec: 15, transcriptSlice: [],
      deletedRanges: [{ startSec: 5, endSec: 10 }],
    });
    const document = {
      ...base,
      studioEdits: {
        ...base.studioEdits,
        layout: {
          ...base.studioEdits.layout,
          scenes: [
            // A ends exactly at the join; B starts there.
            { id: "a", aspectRatio: "9:16" as const, startSec: 0, endSec: 5, layout: "split" as const },
            { id: "b", aspectRatio: "9:16" as const, startSec: 5, endSec: 10, layout: "fit" as const },
          ],
        },
      },
    };
    const restored = applyEditorAction(document, { type: "revertRange", range: { startSec: 5, endSec: 10 } });
    expect(restored.deletedRanges).toEqual([]);
    // The restored source 5–10 s belongs to neither pin.
    expect(restored.studioEdits.layout.scenes).toEqual([
      { id: "a", aspectRatio: "9:16", startSec: 0, endSec: 5, layout: "split" },
      { id: "b", aspectRatio: "9:16", startSec: 10, endSec: 15, layout: "fit" },
    ]);
    // Cutting it again maps both pins back exactly.
    const recut = applyEditorAction(restored, { type: "deleteRange", range: { startSec: 5, endSec: 10 } });
    expect(recut.studioEdits.layout.scenes).toEqual(document.studioEdits.layout.scenes);
  });

  describe("scene background looks follow their footage", () => {
    const pink = { style: "color" as const, blur: 30, color: "#FF00AA", cornerPct: 0, paddingPct: 4 };
    const record = (id: string, startSec: number, endSec: number) => ({ id, aspectRatio: "9:16" as const, startSec, endSec, ...pink });
    /** A six-second clip at source 0-6 with scenes A 0-2, B 2-4, C 4-6, where only B has a look. */
    const withLook = (records = [record("b", 2, 4)], deletedRanges: { startSec: number; endSec: number }[] = []) => {
      const base = editorDocumentSchema.parse({ ...makeDocument(), clipStartSec: 0, clipEndSec: 6, transcriptSlice: [], deletedRanges });
      return { ...base, studioEdits: { ...base.studioEdits, background: { imageUrl: null, scenes: records } } };
    };
    const scenes = (doc: EditorDocument) => doc.studioEdits.background.scenes.map(({ id, startSec, endSec }) => [id, startSec, endSec]);

    test("cutting the footage before B moves B's look onto B, not onto C", () => {
      const next = applyEditorAction(withLook(), { type: "deleteRange", range: { startSec: 0, endSec: 2 } });
      expect(scenes(next)).toEqual([["b", 0, 2]]);
    });

    test("trimming the clip start to 2 does the same", () => {
      const next = applyEditorAction(withLook(), { type: "setClipBoundaries", startSec: 2, endSec: 6 });
      expect(scenes(next)).toEqual([["b", 0, 2]]);
    });

    test("a one-millisecond look survives a cut of footage elsewhere", () => {
      const next = applyEditorAction(withLook([record("tiny", 2, 2.001)]), { type: "deleteRange", range: { startSec: 4, endSec: 5 } });
      expect(scenes(next)).toEqual([["tiny", 2, 2.001]]);
    });

    test("a look whose footage is cut disappears, and one left with a sliver keeps the sliver", () => {
      expect(scenes(applyEditorAction(withLook(), { type: "deleteRange", range: { startSec: 2, endSec: 4 } }))).toEqual([]);
      expect(scenes(applyEditorAction(withLook(), { type: "setClipBoundaries", startSec: 0, endSec: 2 }))).toEqual([]);
      // Backgrounds have no minimum duration, unlike layout pins: only an empty record is dropped.
      const sliver = scenes(applyEditorAction(withLook(), { type: "setClipBoundaries", startSec: 3.95, endSec: 6 }));
      expect(sliver).toHaveLength(1);
      expect(sliver[0]![0]).toBe("b");
      expect(sliver[0]![1]).toBe(0);
      expect(sliver[0]![2] as number).toBeCloseTo(0.05, 6);
    });

    test("restoring a cut keeps B's look on B and cutting it again maps it back", () => {
      const cut = withLook([record("b", 0, 2)], [{ startSec: 0, endSec: 2 }]);
      const restored = applyEditorAction(cut, { type: "revertRange", range: { startSec: 0, endSec: 2 } });
      expect(scenes(restored)).toEqual([["b", 2, 4]]);
      const recut = applyEditorAction(restored, { type: "deleteRange", range: { startSec: 0, endSec: 2 } });
      expect(scenes(recut)).toEqual([["b", 0, 2]]);
    });

    test("a look keeps its ratio, and a document with no looks keeps its background reference", () => {
      const wide = { ...record("w", 2, 4), aspectRatio: "16:9" as const };
      expect(applyEditorAction(withLook([wide]), { type: "deleteRange", range: { startSec: 0, endSec: 2 } }).studioEdits.background.scenes[0]).toMatchObject({ aspectRatio: "16:9", startSec: 0, endSec: 2 });
      const none = withLook([]);
      expect(applyEditorAction(none, { type: "deleteRange", range: { startSec: 0, endSec: 2 } }).studioEdits.background).toBe(none.studioEdits.background);
    });
  });

  test("a Scene Block cannot be anchored past the retained footage", () => {
    const parsed = editorDocumentSchema.safeParse({
      ...makeDocument(), clipStartSec: 0, clipEndSec: 3.2, transcriptSlice: [],
      deletedRanges: [{ startSec: 0.05, endSec: 0.3 }],
      sceneBlocks: [{
        schemaVersion: 1, id: "8ab9d330-688f-4574-932c-27ac661245c1",
        anchorSec: 2.925, durationSec: 1, content: { kind: "color", color: "#000000" },
        motion: { entrance: "none", exit: "none" }, templateSnapshot: null,
      }],
    });
    expect(parsed.success).toBe(false);
  });
});

function makeDocumentWithTextLayer(
  startSec: number,
  endSec: number | null,
  role: "title" | "body" = "body",
): EditorDocument {
  const doc = makeDocument();
  return {
    ...doc,
    studioEdits: {
      ...doc.studioEdits,
      textLayers: [
        studioTextLayerSchema.parse({ id: "layer-1", role, text: "Hello", startSec, endSec }),
      ],
    },
  };
}

function makeDocumentWithSfx(startSec: number): EditorDocument {
  const doc = makeDocument();
  return {
    ...doc,
    studioEdits: {
      ...doc.studioEdits,
      sfx: [
        studioSfxPlacementSchema.parse({
          id: "sfx-1",
          assetId: "11111111-1111-4111-8111-111111111111",
          startSec,
        }),
      ],
    },
  };
}

function musicBlock(
  id: string,
  startSec: number,
  endSec: number | null,
  sourceStartSec = 0,
) {
  return studioMusicBlockSchema.parse({
    id,
    url: "https://example.com/track.mp3",
    startSec,
    endSec,
    sourceStartSec,
  });
}

function makeDocumentWithMusic(
  blocks: ReturnType<typeof musicBlock>[],
): EditorDocument {
  const doc = makeDocument();
  return {
    ...doc,
    studioEdits: {
      ...doc.studioEdits,
      music: { ...doc.studioEdits.music, blocks },
    },
  };
}

describe("Clip Editor Document equality", () => {
  test("accepts the same reference and separately allocated canonical documents", () => {
    const document = makeDocument();

    expect(editorDocumentsEqual(document, document)).toBe(true);
    expect(editorDocumentsEqual(document, structuredClone(document))).toBe(true);
  });

  test("ignores object property insertion order after schema parsing", () => {
    const document = makeDocument();
    const reversed = Object.fromEntries(
      Object.entries(structuredClone(document)).reverse(),
    );

    expect(
      editorDocumentsEqual(
        editorDocumentSchema.parse(document),
        editorDocumentSchema.parse(reversed),
      ),
    ).toBe(true);
  });

  test("detects a change in every top-level field", () => {
    const document = makeDocument();
    const changedDocuments: EditorDocument[] = [
      { ...document, clipStartSec: 11 },
      { ...document, clipEndSec: 41 },
      {
        ...document,
        captionPreset: {
          ...document.captionPreset,
          primaryColor: "#123456",
        },
      },
      {
        ...document,
        transcriptSlice: [
          {
            ...document.transcriptSlice[0]!,
            text: "changed transcript",
          },
          ...document.transcriptSlice.slice(1),
        ],
      },
      {
        ...document,
        studioEdits: {
          ...document.studioEdits,
          sourceAudio: {
            ...document.studioEdits.sourceAudio,
            muted: true,
          },
        },
      },
      { ...document, brollUrl: "https://example.com/broll.mp4" },
      {
        ...document,
        deletedRanges: [{ startSec: 12, endSec: 13 }],
      },
    ];

    for (const changed of changedDocuments) {
      expect(editorDocumentsEqual(document, changed)).toBe(false);
    }
  });

  test("keeps ordered transcript, layer, placement, and override arrays order-sensitive", () => {
    const document = makeDocument();
    const textLayers = [
      studioTextLayerSchema.parse({ id: "layer-1", text: "First" }),
      studioTextLayerSchema.parse({ id: "layer-2", text: "Second" }),
    ];
    const sfx = [
      studioSfxPlacementSchema.parse({
        id: "sfx-1",
        assetId: "11111111-1111-4111-8111-111111111111",
        startSec: 1,
      }),
      studioSfxPlacementSchema.parse({
        id: "sfx-2",
        assetId: "22222222-2222-4222-8222-222222222222",
        startSec: 2,
      }),
    ];
    const layoutScenes = [
      { id: "edit-1", aspectRatio: "9:16" as const, startSec: 0, endSec: 5, layout: "split" as const },
      { id: "edit-2", aspectRatio: "9:16" as const, startSec: 5, endSec: 10, layout: "fit" as const },
    ];
    const populated = editorDocumentSchema.parse({
    version: 1,
      ...document,
      studioEdits: {
        ...document.studioEdits,
        textLayers,
        sfx,
        layout: { preferences: document.studioEdits.layout.preferences, scenes: layoutScenes },
      },
    });

    const reorderings = [
      {
        ...populated,
        transcriptSlice: [...populated.transcriptSlice].reverse(),
      },
      {
        ...populated,
        studioEdits: {
          ...populated.studioEdits,
          textLayers: [...populated.studioEdits.textLayers].reverse(),
        },
      },
      {
        ...populated,
        studioEdits: {
          ...populated.studioEdits,
          sfx: [...populated.studioEdits.sfx].reverse(),
        },
      },
      {
        ...populated,
        studioEdits: {
          ...populated.studioEdits,
          layout: {
            ...populated.studioEdits.layout,
            scenes: [...populated.studioEdits.layout.scenes].reverse(),
          },
        },
      },
    ];

    for (const reordered of reorderings) {
      expect(editorDocumentsEqual(populated, reordered)).toBe(false);
    }
  });

  test("normalizes deleted ranges before comparing their domain meaning", () => {
    const window = { startSec: 10, endSec: 40 };

    expect(
      deletedRangesEqual(
        [
          { startSec: 14, endSec: 16 },
          { startSec: 12, endSec: 15 },
        ],
        [{ startSec: 12, endSec: 16 }],
        window,
      ),
    ).toBe(true);
  });

  test("returns after an early scalar difference without reading a large transcript", () => {
    const document = {
      ...makeDocument(),
      transcriptSlice: Array.from({ length: 500 }, (_, index) =>
        makeUtterance(index, 10 + index * 0.01, ["word"]),
      ),
    };
    const changed = {
      ...document,
      clipStartSec: document.clipStartSec + 1,
    };
    Object.defineProperty(changed, "transcriptSlice", {
      get() {
        throw new Error("transcript should not be read after a scalar mismatch");
      },
    });

    expect(
      editorDocumentsEqual(
        document,
        changed as unknown as EditorDocument,
      ),
    ).toBe(false);
  });
});

describe("applyEditorAction", () => {
  test("updateWordText changes one word and rebuilds utterance text only", () => {
    const doc = makeDocument();
    const next = applyEditorAction(doc, {
      type: "updateWordText",
      utteranceIndex: 1,
      wordIndex: 1,
      text: "bigger",
    });
    const utterance = next.transcriptSlice[1]!;
    expect(utterance.text).toBe("this bigger again");
    expect(utterance.words[1]!.word).toBe("bigger");
    // Timings are untouched — no proportional redistribution.
    expect(utterance.words.map((w) => w.startSec)).toEqual(
      doc.transcriptSlice[1]!.words.map((w) => w.startSec),
    );
    // Untouched utterance is referentially identical.
    expect(next.transcriptSlice[0]).toBe(doc.transcriptSlice[0]!);
  });

  test("updateWordText out of bounds is a no-op returning the same reference", () => {
    const doc = makeDocument();
    expect(
      applyEditorAction(doc, {
        type: "updateWordText",
        utteranceIndex: 9,
        wordIndex: 0,
        text: "x",
      }),
    ).toBe(doc);
  });

  test("deleteRange normalizes and merges into the deleted set", () => {
    const doc = makeDocument();
    const once = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 14, endSec: 15.5 },
    });
    const twice = applyEditorAction(once, {
      type: "deleteRange",
      range: { startSec: 15.5, endSec: 17 },
    });
    expect(twice.deletedRanges).toEqual([{ startSec: 14, endSec: 17 }]);
  });

  test("revertRange splits a deletion", () => {
    const doc = applyEditorAction(makeDocument(), {
      type: "deleteRange",
      range: { startSec: 14, endSec: 20 },
    });
    const next = applyEditorAction(doc, {
      type: "revertRange",
      range: { startSec: 16, endSec: 17 },
    });
    expect(next.deletedRanges).toEqual([
      { startSec: 14, endSec: 16 },
      { startSec: 17, endSec: 20 },
    ]);
  });

  test("setClipBoundaries rebases deletions into the new window", () => {
    const doc = applyEditorAction(makeDocument(), {
      type: "deleteRange",
      range: { startSec: 12, endSec: 35 },
    });
    const next = applyEditorAction(doc, {
      type: "setClipBoundaries",
      startSec: 15,
      endSec: 30,
    });
    expect(next.deletedRanges).toEqual([{ startSec: 15, endSec: 30 }]);
  });

  test("reset returns the original document", () => {
    const original = makeDocument();
    const mutated = applyEditorAction(original, {
      type: "setBrollUrl",
      brollUrl: "https://example.com/broll.mp4",
    });
    expect(applyEditorAction(mutated, { type: "reset", original })).toBe(original);
  });

  test("setBrollUrl with the same URL is a semantic no-op (same reference)", () => {
    const doc = applyEditorAction(makeDocument(), {
      type: "setBrollUrl",
      brollUrl: "https://example.com/a.mp4",
    });
    expect(
      applyEditorAction(doc, { type: "setBrollUrl", brollUrl: "https://example.com/a.mp4" }),
    ).toBe(doc);
  });

  test("setCaptionPreset with a deep-equal (but new) object is a no-op", () => {
    const doc = makeDocument();
    const next = applyEditorAction(doc, {
      type: "setCaptionPreset",
      // Structurally identical to doc.captionPreset but a fresh object.
      captionPreset: { ...doc.captionPreset },
    });
    expect(next).toBe(doc);
  });

  test("setStudioEdits with a deep-equal (but new) object is a no-op", () => {
    const doc = makeDocument();
    const next = applyEditorAction(doc, {
      type: "setStudioEdits",
      studioEdits: JSON.parse(JSON.stringify(doc.studioEdits)),
    });
    expect(next).toBe(doc);
  });

  test("setTranscriptSlice with a deep-equal (but new) array is a no-op", () => {
    const doc = makeDocument();
    const next = applyEditorAction(doc, {
      type: "setTranscriptSlice",
      transcriptSlice: JSON.parse(JSON.stringify(doc.transcriptSlice)),
    });
    expect(next).toBe(doc);
  });

  test("setClipBoundaries with unchanged bounds is a no-op", () => {
    const doc = makeDocument();
    const next = applyEditorAction(doc, {
      type: "setClipBoundaries",
      startSec: doc.clipStartSec,
      endSec: doc.clipEndSec,
    });
    expect(next).toBe(doc);
  });

  test("setDeletedRanges with an equivalent (differently-ordered) set is a no-op", () => {
    const doc = applyEditorAction(makeDocument(), {
      type: "setDeletedRanges",
      ranges: [{ startSec: 14, endSec: 15 }],
    });
    const next = applyEditorAction(doc, {
      type: "setDeletedRanges",
      ranges: [{ startSec: 14, endSec: 15 }],
    });
    expect(next).toBe(doc);
  });
});

// Fix 2 (Phase B hardening): text layers store EDITED-timeline
// startSec/endSec at creation; deleting/reverting EARLIER footage must
// rebase them at the reducer level (not a component effect) so undo/redo
// each land on an internally-consistent document.
describe("text-layer ripple", () => {
  test("deleteRange shifts a layer after the cut left by exactly the cut duration", () => {
    // window [10,40) uncut -> edited 0 === source 10. Layer at edited
    // [20,25) sits at source [30,35). Deleting source [12,17) (5s, entirely
    // before the layer) shifts everything after it left by 5s.
    const doc = makeDocumentWithTextLayer(20, 25);
    const next = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 12, endSec: 17 },
    });
    const layer = next.studioEdits.textLayers[0]!;
    expect(layer.startSec).toBe(15);
    expect(layer.endSec).toBe(20);
  });

  test("revertRange shifts the layer back to its exact original position", () => {
    const doc = makeDocumentWithTextLayer(20, 25);
    const deleted = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 12, endSec: 17 },
    });
    const reverted = applyEditorAction(deleted, {
      type: "revertRange",
      range: { startSec: 12, endSec: 17 },
    });
    const layer = reverted.studioEdits.textLayers[0]!;
    expect(layer.startSec).toBe(20);
    expect(layer.endSec).toBe(25);
  });

  test("a layer whose whole window falls inside a new cut clamps to a 0.5s floor at the collapse point", () => {
    // Layer at edited [5,8) === source [15,18) -- entirely inside the
    // about-to-be-deleted source range [14,20).
    const doc = makeDocumentWithTextLayer(5, 8);
    const next = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 14, endSec: 20 },
    });
    const layer = next.studioEdits.textLayers[0]!;
    // Both endpoints collapse forward onto the cut point (edited 4 — where
    // the surviving source[20,40) segment now starts) -- clamped to a 0.5s
    // minimum duration there rather than disappearing or going inverted.
    expect(layer.startSec).toBe(4);
    expect(layer.endSec).toBe(4.5);
    expect(layer.endSec! - layer.startSec).toBeCloseTo(0.5, 5);
  });

  test("a layer with no endSec (plays to clip end) only rebases its start", () => {
    const doc = makeDocumentWithTextLayer(20, null);
    const next = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 12, endSec: 17 },
    });
    const layer = next.studioEdits.textLayers[0]!;
    expect(layer.startSec).toBe(15);
    expect(layer.endSec).toBeNull();
  });

  test("a title is pinned to the clip: a cut before it and a trimmed start keep its edited times", () => {
    const deleted = applyEditorAction(makeDocumentWithTextLayer(20, 25, "title"), {
      type: "deleteRange",
      range: { startSec: 12, endSec: 17 },
    });
    expect(deleted.studioEdits.textLayers[0]).toMatchObject({ startSec: 20, endSec: 25 });
    const pinned = makeDocumentWithTextLayer(0, 5, "title");
    const trimmed = applyEditorAction(pinned, {
      type: "setClipBoundaries",
      startSec: 12,
      endSec: 40,
    });
    expect(trimmed.studioEdits.textLayers[0]).toMatchObject({ startSec: 0, endSec: 5 });
    // Nothing moved: the same layers array comes back.
    expect(trimmed.studioEdits.textLayers).toBe(pinned.studioEdits.textLayers);
  });

  test("a title keeps its start on a shorter clip; only its end is clamped, with no floor", () => {
    // window [10,40): edited duration 30. Trim to [10,13): duration 3.
    const trim = (doc: EditorDocument) => applyEditorAction(doc, { type: "setClipBoundaries", startSec: 10, endSec: 13 });
    expect(trim(makeDocumentWithTextLayer(1, 5, "title")).studioEdits.textLayers[0]).toMatchObject({ startSec: 1, endSec: 3 });
    // A start of 2.8 on a clip trimmed to 3 stays 2.8: no 0.5 s floor pulls it back.
    expect(trim(makeDocumentWithTextLayer(2.8, 6, "title")).studioEdits.textLayers[0]).toMatchObject({ startSec: 2.8, endSec: 3 });
    // An open end stays open.
    expect(trim(makeDocumentWithTextLayer(0, null, "title")).studioEdits.textLayers[0]).toMatchObject({ startSec: 0, endSec: null });
  });

  test("a title that no longer touches the clip is left as it is, and extending the clip brings it back", () => {
    const doc = makeDocumentWithTextLayer(4, 6, "title");
    const trimmed = applyEditorAction(doc, { type: "setClipBoundaries", startSec: 10, endSec: 13 });
    expect(trimmed.studioEdits.textLayers).toBe(doc.studioEdits.textLayers);
    const extended = applyEditorAction(trimmed, { type: "setClipBoundaries", startSec: 10, endSec: 40 });
    expect(extended.studioEdits.textLayers[0]).toMatchObject({ startSec: 4, endSec: 6 });
  });

  test("a short title the new duration does not touch keeps its own length", () => {
    const doc = makeDocumentWithTextLayer(1, 1.2, "title");
    const next = applyEditorAction(doc, { type: "deleteRange", range: { startSec: 20, endSec: 25 } });
    expect(next.studioEdits.textLayers).toBe(doc.studioEdits.textLayers);
  });

  test("a body layer keeps today's rebase and 0.5 s floor next to a pinned title", () => {
    const doc = makeDocumentWithTextLayer(5, 8, "body");
    const next = applyEditorAction(doc, { type: "deleteRange", range: { startSec: 14, endSec: 20 } });
    expect(next.studioEdits.textLayers[0]).toMatchObject({ startSec: 4, endSec: 4.5 });
  });

  test("setClipBoundaries rebases layers against the new window, not just deletedRanges", () => {
    // Layer at edited [5,8) === source [15,18). Trimming the clip's start
    // forward to 12 shifts edited-time zero itself, moving the layer left
    // by the same 2s even with no deletedRanges involved.
    const doc = makeDocumentWithTextLayer(5, 8);
    const next = applyEditorAction(doc, {
      type: "setClipBoundaries",
      startSec: 12,
      endSec: 40,
    });
    const layer = next.studioEdits.textLayers[0]!;
    expect(layer.startSec).toBe(3);
    expect(layer.endSec).toBe(6);
  });

  test("undo restores the layer's pre-delete position exactly", () => {
    let history = createEditorHistory(makeDocumentWithTextLayer(20, 25));
    history = applyWithHistory(history, {
      type: "deleteRange",
      range: { startSec: 12, endSec: 17 },
    });
    expect(history.present.studioEdits.textLayers[0]!.startSec).toBe(15);

    history = undoEditor(history);
    const layer = history.present.studioEdits.textLayers[0]!;
    expect(layer.startSec).toBe(20);
    expect(layer.endSec).toBe(25);
  });

  test("a delete that doesn't actually change deletedRanges (fully-covered no-op) leaves textLayers referentially identical", () => {
    const doc = applyEditorAction(makeDocumentWithTextLayer(20, 25), {
      type: "deleteRange",
      range: { startSec: 12, endSec: 17 },
    });
    const next = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 12, endSec: 17 },
    });
    expect(next).toBe(doc);
    expect(next.studioEdits.textLayers).toBe(doc.studioEdits.textLayers);
  });

  describe("trimClip (vizard-parity.md Phase B step 13)", () => {
    test("shrinking the window applies bounds + slice atomically and rebases deletions", () => {
      const doc = applyEditorAction(makeDocument(), {
        type: "deleteRange",
        range: { startSec: 12, endSec: 35 },
      });
      const newSlice = [makeUtterance(0, 15, ["this", "smaller"])];
      const next = applyEditorAction(doc, {
        type: "trimClip",
        startSec: 15,
        endSec: 30,
        transcriptSlice: newSlice,
      });
      expect(next.clipStartSec).toBe(15);
      expect(next.clipEndSec).toBe(30);
      expect(next.transcriptSlice).toBe(newSlice);
      // Same rebase `setClipBoundaries` already covers a unit test for above.
      expect(next.deletedRanges).toEqual([{ startSec: 15, endSec: 30 }]);
    });

    test("extending the window into new words applies bounds + slice atomically", () => {
      const doc = makeDocument();
      const extendedSlice = [
        makeUtterance(0, 5, ["earlier", "words"]),
        ...doc.transcriptSlice,
      ];
      const next = applyEditorAction(doc, {
        type: "trimClip",
        startSec: 5,
        endSec: doc.clipEndSec,
        transcriptSlice: extendedSlice,
      });
      expect(next.clipStartSec).toBe(5);
      expect(next.transcriptSlice).toBe(extendedSlice);
    });

    test("rebases text layers against the new window exactly like setClipBoundaries", () => {
      const doc = makeDocumentWithTextLayer(5, 8);
      const next = applyEditorAction(doc, {
        type: "trimClip",
        startSec: 12,
        endSec: 40,
        transcriptSlice: doc.transcriptSlice,
      });
      const layer = next.studioEdits.textLayers[0]!;
      expect(layer.startSec).toBe(3);
      expect(layer.endSec).toBe(6);
    });

    test("unchanged bounds AND unchanged slice is a no-op returning the same reference", () => {
      const doc = makeDocument();
      const next = applyEditorAction(doc, {
        type: "trimClip",
        startSec: doc.clipStartSec,
        endSec: doc.clipEndSec,
        transcriptSlice: JSON.parse(JSON.stringify(doc.transcriptSlice)),
      });
      expect(next).toBe(doc);
    });

    test("undo restores slice + bounds + ranges + layers exactly", () => {
      let history = createEditorHistory(makeDocumentWithTextLayer(20, 25));
      const before = history.present;
      history = applyWithHistory(history, {
        type: "trimClip",
        startSec: 15,
        endSec: 30,
        transcriptSlice: [makeUtterance(0, 15, ["this", "smaller"])],
      });
      expect(history.present).not.toBe(before);

      history = undoEditor(history);
      expect(history.present).toBe(before);
      expect(history.present.clipStartSec).toBe(before.clipStartSec);
      expect(history.present.clipEndSec).toBe(before.clipEndSec);
      expect(history.present.transcriptSlice).toBe(before.transcriptSlice);
      expect(history.present.deletedRanges).toBe(before.deletedRanges);
      expect(history.present.studioEdits.textLayers).toBe(before.studioEdits.textLayers);
    });
  });
});

// H2 fix (vizard-parity.md "Music/SFX library"): `studioEdits.sfx[].startSec`
// is edited-timeline seconds exactly like a text layer's `startSec` — it
// needs the same ripple rebase on delete/revert/boundary-change, but
// `rebaseStudioEdits` used to only touch `textLayers`, leaving every SFX
// placement pointing at the wrong instant. Mirrors "text-layer ripple"
// above; the one behavioral difference is that a placement whose source
// instant collapses into a new cut is DROPPED (a single instant has no
// window to clamp into), not clamped to a floor duration.
describe("sfx ripple", () => {
  test("deleteRange shifts a placement after the cut left by exactly the cut duration", () => {
    // window [10,40) uncut -> edited 0 === source 10. Placement at edited 20
    // sits at source 30. Deleting source [12,17) (5s, entirely before the
    // placement) shifts everything after it left by 5s.
    const doc = makeDocumentWithSfx(20);
    const next = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 12, endSec: 17 },
    });
    expect(next.studioEdits.sfx).toHaveLength(1);
    expect(next.studioEdits.sfx[0]!.startSec).toBe(15);
  });

  test("revertRange shifts the placement back to its exact original position", () => {
    const doc = makeDocumentWithSfx(20);
    const deleted = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 12, endSec: 17 },
    });
    const reverted = applyEditorAction(deleted, {
      type: "revertRange",
      range: { startSec: 12, endSec: 17 },
    });
    expect(reverted.studioEdits.sfx[0]!.startSec).toBe(20);
  });

  test("a placement whose source instant falls inside a new cut is dropped, not clamped", () => {
    // Placement at edited 5 === source 15 -- entirely inside the
    // about-to-be-deleted source range [14,20).
    const doc = makeDocumentWithSfx(5);
    const next = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 14, endSec: 20 },
    });
    expect(next.studioEdits.sfx).toEqual([]);
  });

  test("a placement after the cut is unaffected in position when the cut is entirely after it", () => {
    // Placement at edited 2 === source 12. Deleting source [20,25) (well
    // after the placement) must not move it at all.
    const doc = makeDocumentWithSfx(2);
    const next = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 20, endSec: 25 },
    });
    expect(next.studioEdits.sfx[0]!.startSec).toBe(2);
  });

  test("setClipBoundaries rebases placements against the new window, not just deletedRanges", () => {
    // Placement at edited 5 === source 15. Trimming the clip's start forward
    // to 12 shifts edited-time zero itself, moving the placement left by the
    // same 2s even with no deletedRanges involved.
    const doc = makeDocumentWithSfx(5);
    const next = applyEditorAction(doc, {
      type: "setClipBoundaries",
      startSec: 12,
      endSec: 40,
    });
    expect(next.studioEdits.sfx[0]!.startSec).toBe(3);
  });

  test("undo restores the placement's pre-delete position exactly", () => {
    let history = createEditorHistory(makeDocumentWithSfx(20));
    history = applyWithHistory(history, {
      type: "deleteRange",
      range: { startSec: 12, endSec: 17 },
    });
    expect(history.present.studioEdits.sfx[0]!.startSec).toBe(15);

    history = undoEditor(history);
    expect(history.present.studioEdits.sfx[0]!.startSec).toBe(20);
  });

  test("a delete that doesn't actually change deletedRanges (fully-covered no-op) leaves sfx referentially identical", () => {
    const doc = applyEditorAction(makeDocumentWithSfx(20), {
      type: "deleteRange",
      range: { startSec: 12, endSec: 17 },
    });
    const next = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 12, endSec: 17 },
    });
    expect(next).toBe(doc);
    expect(next.studioEdits.sfx).toBe(doc.studioEdits.sfx);
  });

  describe("trimClip", () => {
    test("rebases sfx placements against the new window exactly like setClipBoundaries", () => {
      const doc = makeDocumentWithSfx(5);
      const next = applyEditorAction(doc, {
        type: "trimClip",
        startSec: 12,
        endSec: 40,
        transcriptSlice: doc.transcriptSlice,
      });
      expect(next.studioEdits.sfx[0]!.startSec).toBe(3);
    });

    test("undo restores sfx placements exactly", () => {
      let history = createEditorHistory(makeDocumentWithSfx(20));
      const before = history.present;
      history = applyWithHistory(history, {
        type: "trimClip",
        startSec: 15,
        endSec: 30,
        transcriptSlice: [makeUtterance(0, 15, ["this", "smaller"])],
      });
      expect(history.present).not.toBe(before);

      history = undoEditor(history);
      expect(history.present).toBe(before);
      expect(history.present.studioEdits.sfx).toBe(before.studioEdits.sfx);
    });
  });
});

describe("history", () => {
  test("undo/redo walk the document states", () => {
    let history = createEditorHistory(makeDocument());
    history = applyWithHistory(history, {
      type: "setBrollUrl",
      brollUrl: "https://example.com/a.mp4",
    });
    history = applyWithHistory(history, {
      type: "deleteRange",
      range: { startSec: 14, endSec: 15 },
    });

    expect(canUndo(history)).toBe(true);
    expect(canRedo(history)).toBe(false);

    history = undoEditor(history);
    expect(history.present.deletedRanges).toEqual([]);
    expect(history.present.brollUrl).toBe("https://example.com/a.mp4");
    expect(canRedo(history)).toBe(true);

    history = undoEditor(history);
    expect(history.present.brollUrl).toBeNull();
    expect(canUndo(history)).toBe(false);

    history = redoEditor(history);
    history = redoEditor(history);
    expect(history.present.deletedRanges).toEqual([{ startSec: 14, endSec: 15 }]);
    expect(redoEditor(history)).toBe(history);
  });

  test("a new edit clears the redo branch", () => {
    let history = createEditorHistory(makeDocument());
    history = applyWithHistory(history, {
      type: "setBrollUrl",
      brollUrl: "https://example.com/a.mp4",
    });
    history = undoEditor(history);
    history = applyWithHistory(history, {
      type: "setBrollUrl",
      brollUrl: "https://example.com/b.mp4",
    });
    expect(canRedo(history)).toBe(false);
    expect(history.present.brollUrl).toBe("https://example.com/b.mp4");
  });

  test("same coalesceKey collapses a gesture into one undo step", () => {
    let history = createEditorHistory(makeDocument());
    for (let size = 37; size <= 44; size += 1) {
      history = applyWithHistory(
        history,
        {
          type: "setCaptionPreset",
          captionPreset: { ...history.present.captionPreset, fontSize: size },
        },
        { coalesceKey: "caption.fontSize" },
      );
    }
    expect(history.present.captionPreset.fontSize).toBe(44);
    expect(history.past).toHaveLength(1);

    history = undoEditor(history);
    expect(history.present.captionPreset.fontSize).toBe(DEFAULT_CAPTION_PRESET.fontSize);
  });

  test("a different key after a gesture starts a new step", () => {
    let history = createEditorHistory(makeDocument());
    history = applyWithHistory(
      history,
      {
        type: "setCaptionPreset",
        captionPreset: { ...history.present.captionPreset, fontSize: 44 },
      },
      { coalesceKey: "caption.fontSize" },
    );
    history = applyWithHistory(history, {
      type: "setBrollUrl",
      brollUrl: "https://example.com/a.mp4",
    });
    expect(history.past).toHaveLength(2);
  });

  test("history is capped", () => {
    let history = createEditorHistory(makeDocument());
    for (let i = 0; i < EDITOR_HISTORY_LIMIT + 20; i += 1) {
      history = applyWithHistory(history, {
        type: "setBrollUrl",
        brollUrl: `https://example.com/${i}.mp4`,
      });
    }
    expect(history.past).toHaveLength(EDITOR_HISTORY_LIMIT);
  });

  test("no-op actions do not grow history", () => {
    let history = createEditorHistory(makeDocument());
    history = applyWithHistory(history, {
      type: "updateWordText",
      utteranceIndex: 9,
      wordIndex: 0,
      text: "x",
    });
    expect(history.past).toHaveLength(0);
  });

  // Fix 9 (unified-editor-history.ts's meta-undo stack): callers detect "did
  // this apply push a new past frame" via `past` reference INEQUALITY rather
  // than length growth, because length stops growing once the cap is hit.
  // These two tests pin down the two halves of that contract so a future
  // change to applyWithHistory can't silently break it.
  test("every non-coalesced apply produces a new `past` array reference, even at the cap", () => {
    let history = createEditorHistory(makeDocument());
    for (let i = 0; i < EDITOR_HISTORY_LIMIT + 5; i += 1) {
      const prevPast = history.past;
      history = applyWithHistory(history, {
        type: "setBrollUrl",
        brollUrl: `https://example.com/${i}.mp4`,
      });
      expect(history.past).not.toBe(prevPast);
    }
    expect(history.past).toHaveLength(EDITOR_HISTORY_LIMIT);
  });

  test("a coalesced apply at the cap keeps the exact same `past` reference", () => {
    let history = createEditorHistory(makeDocument());
    for (let i = 0; i < EDITOR_HISTORY_LIMIT + 5; i += 1) {
      history = applyWithHistory(history, {
        type: "setBrollUrl",
        brollUrl: `https://example.com/${i}.mp4`,
      });
    }
    // First apply of a NEW coalesceKey still pushes a frame (its predecessor
    // had no/a different key) — past length stays capped, but the reference
    // changes (asserted by the previous test). Only the SECOND apply with
    // the SAME key actually coalesces, which is what this test pins down.
    history = applyWithHistory(
      history,
      { type: "setCaptionPreset", captionPreset: { ...history.present.captionPreset, fontSize: 50 } },
      { coalesceKey: "caption.fontSize" },
    );
    const pastAfterFirstGestureTick = history.past;
    history = applyWithHistory(
      history,
      { type: "setCaptionPreset", captionPreset: { ...history.present.captionPreset, fontSize: 51 } },
      { coalesceKey: "caption.fontSize" },
    );
    expect(history.past).toBe(pastAfterFirstGestureTick);
    expect(history.past).toHaveLength(EDITOR_HISTORY_LIMIT);
  });
});

describe("timed content follows the timeline", () => {
  const sceneId = (n: number) => `10000000-0000-4000-8000-00000000000${n}`;
  const scene = (n: number, anchorSec: number) => ({
    schemaVersion: 1 as const,
    id: sceneId(n),
    anchorSec,
    durationSec: 3,
    content: { kind: "color" as const, color: "#1D4ED8" },
    motion: { entrance: "none" as const, exit: "none" as const, durationSec: 0.5 },
    templateSnapshot: null,
  });
  // Source window 10-40 (30s): intro card, a card after 10s of footage, end card.
  function withScenes(extra: Partial<EditorDocument> = {}): EditorDocument {
    return editorDocumentSchema.parse({
      ...makeDocument(),
      sceneBlocks: [scene(1, 0), scene(2, 13), scene(3, 36)],
      ...extra,
    });
  }
  const anchors = (doc: EditorDocument) => doc.sceneBlocks.map((block) => block.anchorSec);

  test("a cut moves Scenes with their footage and keeps the start and end cards in place", () => {
    const before = applyEditorAction(withScenes(), { type: "deleteRange", range: { startSec: 12, endSec: 14 } });
    expect(anchors(before)).toEqual([0, 11, 34]);
    expect(editorDocumentSchema.safeParse(before).success).toBe(true);

    const after = applyEditorAction(withScenes(), { type: "deleteRange", range: { startSec: 30, endSec: 35 } });
    expect(anchors(after)).toEqual([0, 13, 31]);
    expect(editorDocumentSchema.safeParse(after).success).toBe(true);

    const reverted = applyEditorAction(after, { type: "revertRange", range: { startSec: 30, endSec: 35 } });
    expect(anchors(reverted)).toEqual([0, 13, 36]);
  });

  test("trimming the clip keeps an end card on the timeline and an intro card at the start", () => {
    const trimmed = applyEditorAction(withScenes(), { type: "setClipBoundaries", startSec: 5, endSec: 30 });
    expect(anchors(trimmed)).toEqual([0, 18, 31]);
    expect(editorDocumentSchema.safeParse(trimmed).success).toBe(true);
  });

  const block = (n: number, startSec: number, endSec: number) => ({
    id: `60000000-0000-4000-8000-00000000000${n}`,
    type: "zoom-in" as const,
    startSec,
    endSec,
    auto: false,
  });
  const withBlocks = (blocks: ReturnType<typeof block>[]): EditorDocument => {
    const document = withScenes();
    return editorDocumentSchema.parse({
      ...document,
      studioEdits: { ...document.studioEdits, animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks } },
    });
  };
  const spans = (document: EditorDocument) =>
    document.studioEdits.animations.blocks.map((entry) => [entry.id.slice(-1), entry.startSec, entry.endSec]);

  test("a cut shifts Animation Blocks with their footage and drops one left under 0.2 s", () => {
    // The cut removes source 12-14 (edited 2-4); block 2 keeps only 0.1 s of footage.
    const document = withBlocks([block(1, 0, 1), block(2, 1.9, 2.1), block(3, 5, 7)]);
    const cut = applyEditorAction(document, { type: "deleteRange", range: { startSec: 12, endSec: 14 } });
    expect(spans(cut)).toEqual([["1", 0, 1], ["3", 3, 5]]);
    expect(editorDocumentSchema.safeParse(cut).success).toBe(true);
  });

  test("a cut inside an Animation Block shrinks it, and reverting the cut does not stretch it back", () => {
    const document = withBlocks([block(1, 1, 3)]);
    const cut = applyEditorAction(document, { type: "deleteRange", range: { startSec: 12, endSec: 14 } });
    expect(spans(cut)).toEqual([["1", 1, 2]]);
    expect(editorDocumentSchema.safeParse(cut).success).toBe(true);
    expect(spans(applyEditorAction(cut, { type: "revertRange", range: { startSec: 12, endSec: 14 } }))).toEqual([["1", 1, 2]]);
  });

  test("a cut that leaves exactly 0.2 s keeps the block", () => {
    const document = withBlocks([block(1, 1.8, 3)]);
    const cut = applyEditorAction(document, { type: "deleteRange", range: { startSec: 12, endSec: 14 } });
    expect(spans(cut)).toEqual([["1", 1.8, 2]]);
  });

  test("trimming the clip start moves blocks and drops the ones trimmed away", () => {
    const document = withBlocks([block(1, 0, 1), block(2, 5, 7)]);
    const trimmed = applyEditorAction(document, { type: "setClipBoundaries", startSec: 15, endSec: 40 });
    expect(spans(trimmed)).toEqual([["2", 0, 2]]);
    expect(editorDocumentSchema.safeParse(trimmed).success).toBe(true);
  });

  test("blocks never overlap after a rebase", () => {
    const document = withBlocks([block(1, 1, 2), block(2, 2, 3), block(3, 3, 4)]);
    const cut = applyEditorAction(document, { type: "deleteRange", range: { startSec: 11.5, endSec: 12.5 } });
    const blocks = cut.studioEdits.animations.blocks;
    blocks.forEach((entry, index) => {
      if (index > 0) expect(entry.startSec).toBeGreaterThanOrEqual(blocks[index - 1]!.endSec);
    });
    expect(editorDocumentSchema.safeParse(cut).success).toBe(true);
  });

  test("a removed Scene moves Scenes but not Animation Blocks, which are in base edited time", () => {
    const document = withBlocks([block(1, 5, 7)]);
    const removed = applyEditorAction(document, { type: "deleteSceneBlock", id: sceneId(1) });
    expect(removed).not.toBe(document);
    expect(anchors(removed)).toEqual([10, 33]);
    expect(spans(removed)).toEqual([["1", 5, 7]]);
  });
});

describe("setStudioEdits keeps the document saveable", () => {
  const layer = (index: number, text = `Layer ${index}`) =>
    studioTextLayerSchema.parse({ id: `layer-${index}`, text, startSec: 0, endSec: null });
  const placement = (index: number) => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    asset: { kind: "visual_asset" as const, id: "00000000-0000-4000-8000-000000000999", fingerprint: "a".repeat(64) },
    startSec: index * 1,
    endSec: index * 1 + 1,
    fit: "cover" as const,
  });
  const set = (doc: EditorDocument, edits: Partial<EditorDocument["studioEdits"]>) =>
    applyEditorAction(doc, { type: "setStudioEdits", studioEdits: { ...doc.studioEdits, ...edits } });

  test("accepts edits at the shared caps and refuses edits past them", () => {
    const doc = makeDocument();
    const { textLayers, textLayerChars, visualBroll } = STUDIO_EDIT_LIMITS;
    const layers = (count: number) => Array.from({ length: count }, (_, index) => layer(index));
    const placements = (count: number) => Array.from({ length: count }, (_, index) => placement(index));

    expect(set(doc, { textLayers: layers(textLayers) })).not.toBe(doc);
    expect(set(doc, { textLayers: layers(textLayers + 1) })).toBe(doc);
    expect(set(doc, { visualBroll: placements(visualBroll) })).not.toBe(doc);
    expect(set(doc, { visualBroll: placements(visualBroll + 1) })).toBe(doc);
    expect(set(doc, { textLayers: [layer(0, "a".repeat(textLayerChars))] })).not.toBe(doc);
    expect(set(doc, { textLayers: [{ ...layer(0), text: "a".repeat(textLayerChars + 1) }] })).toBe(doc);
  });
});

describe("Clip Emphasis Words on the document", () => {
  test("are optional and bounded", () => {
    const document = makeDocument();
    expect("emphasisWords" in document).toBe(false);
    expect(editorDocumentSchema.parse({ ...document, emphasisWords: ["growth", "50 percent"] }).emphasisWords).toEqual(["growth", "50 percent"]);
    expect(editorDocumentSchema.safeParse({ ...document, emphasisWords: Array.from({ length: 9 }, () => "word") }).success).toBe(false);
    expect(editorDocumentSchema.safeParse({ ...document, emphasisWords: ["x".repeat(41)] }).success).toBe(false);
    expect(editorDocumentSchema.safeParse({ ...document, emphasisWords: [""] }).success).toBe(false);
  });
});

describe("clipDetectionLlmResponseSchema emphasis_words", () => {
  const clip = { title: "T", start_time: 1, end_time: 40, hook_text: "H", payoff_text: "P", reasoning: "R", category: "story", platform_fit: ["tiktok"],
    hook_strength: 50, emotional_intensity: 50, story_completeness_score: 50, broll_cues: [] };

  test("keeps the model's list and turns a missing or malformed one into an empty list", () => {
    const parse = (extra: Record<string, unknown>) => clipDetectionLlmResponseSchema.parse({ clips: [{ ...clip, ...extra }] }).clips[0]!.emphasis_words;
    expect(parse({ emphasis_words: ["growth", "not"] })).toEqual(["growth", "not"]);
    expect(parse({})).toEqual([]);
    expect(parse({ emphasis_words: [1, "growth"] })).toEqual([]);
  });
});

// Music Blocks store EDITED-timeline seconds like text layers and SFX, so
// they ripple through the same edited -> source -> edited rebase.
describe("music block ripple", () => {
  test("deleteRange shifts blocks after the cut and leaves sourceStartSec alone", () => {
    // window [10,40): edited 20 === source 30. Deleting source [12,17) shifts
    // everything after it left by 5s.
    const doc = makeDocumentWithMusic([
      musicBlock("a", 20, 25, 7),
      musicBlock("b", 25, null, 3),
    ]);
    const next = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 12, endSec: 17 },
    });
    expect(next.studioEdits.music.blocks).toEqual([
      expect.objectContaining({ id: "a", startSec: 15, endSec: 20, sourceStartSec: 7 }),
      expect.objectContaining({ id: "b", startSec: 20, endSec: null, sourceStartSec: 3 }),
    ]);
  });

  test("revertRange restores the original block positions", () => {
    const doc = makeDocumentWithMusic([musicBlock("a", 20, 25)]);
    const deleted = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 12, endSec: 17 },
    });
    const reverted = applyEditorAction(deleted, {
      type: "revertRange",
      range: { startSec: 12, endSec: 17 },
    });
    expect(reverted.studioEdits.music.blocks[0]).toMatchObject({
      startSec: 20,
      endSec: 25,
    });
  });

  test("a block whose whole range falls inside a new cut is dropped, not stretched", () => {
    // [5,8) === source [15,18), inside the deleted source range [14,20).
    const doc = makeDocumentWithMusic([
      musicBlock("gone", 5, 8),
      musicBlock("kept", 10, 14),
    ]);
    const next = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 14, endSec: 20 },
    });
    expect(next.studioEdits.music.blocks.map((block) => block.id)).toEqual(["kept"]);
    expect(next.studioEdits.music.blocks[0]).toMatchObject({ startSec: 4, endSec: 8 });
  });

  test("a bed running to the clip end stays null-ended and is dropped when too little remains", () => {
    const bed = makeDocumentWithMusic([musicBlock("bed", 10, null)]);
    const shifted = applyEditorAction(bed, {
      type: "deleteRange",
      range: { startSec: 12, endSec: 17 },
    });
    expect(shifted.studioEdits.music.blocks[0]).toMatchObject({
      startSec: 5,
      endSec: null,
    });

    // Trimming the clip end to source 20.2 leaves 0.2s of bed.
    const nearEnd = makeDocumentWithMusic([musicBlock("bed", 10, null)]);
    const trimmed = applyEditorAction(nearEnd, {
      type: "setClipBoundaries",
      startSec: 10,
      endSec: 20.2,
    });
    expect(trimmed.studioEdits.music.blocks).toEqual([]);
  });

  test("a block that would overlap the previous one is clamped to its end, or dropped if too little is left", () => {
    // Overlapping input can only come from a document that skipped the
    // schema; rebasing still has to leave a valid lane.
    const doc = makeDocumentWithMusic([
      musicBlock("a", 2, 10),
      musicBlock("b", 8, 20),
      musicBlock("c", 9.9, 10.2),
    ]);
    const next = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 38, endSec: 39 },
    });
    expect(next.studioEdits.music.blocks).toEqual([
      expect.objectContaining({ id: "a", startSec: 2, endSec: 10 }),
      expect.objectContaining({ id: "b", startSec: 10, endSec: 20 }),
    ]);
  });

  test("setClipBoundaries rebases blocks against the new window", () => {
    const doc = makeDocumentWithMusic([musicBlock("a", 5, 9)]);
    const next = applyEditorAction(doc, {
      type: "setClipBoundaries",
      startSec: 12,
      endSec: 40,
    });
    expect(next.studioEdits.music.blocks[0]).toMatchObject({ startSec: 3, endSec: 7 });
  });

  test("a delete that changes nothing leaves the music lane referentially identical", () => {
    const doc = applyEditorAction(
      makeDocumentWithMusic([musicBlock("a", 20, 25)]),
      { type: "deleteRange", range: { startSec: 12, endSec: 17 } },
    );
    const next = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 12, endSec: 17 },
    });
    expect(next).toBe(doc);
    expect(next.studioEdits.music).toBe(doc.studioEdits.music);
  });

  test("a boundary change that only moves a sibling field keeps the same blocks reference", () => {
    const doc = makeDocumentWithMusic([musicBlock("a", 1, 3)]);
    const next = applyEditorAction(doc, {
      type: "deleteRange",
      range: { startSec: 38, endSec: 39 },
    });
    expect(next.studioEdits.music.blocks).toBe(doc.studioEdits.music.blocks);
  });
});

// Motion Graphics follow their footage like body text, but a graphic whose footage is entirely
// removed is dropped (like an SFX placement), and a partly cut one never shrinks below 1 s.
describe("motion graphic ripple", () => {
  // window [10,40) uncut: edited 0 === source 10.
  function withGraphics(...ranges: Array<[number, number]>): EditorDocument {
    const doc = makeDocument();
    return {
      ...doc,
      studioEdits: studioEditsSchema.parse({
        motionGraphics: ranges.map(([startSec, endSec], index) => ({ id: `g${index}`, templateId: "big-number-classic", startSec, endSec })),
      }),
    };
  }
  const graphics = (doc: EditorDocument) => doc.studioEdits.motionGraphics.map(({ id, startSec, endSec }) => ({ id, startSec, endSec }));

  test("a cut before a graphic shifts it by the cut; reverting puts it back exactly", () => {
    const doc = withGraphics([20, 25]);
    const deleted = applyEditorAction(doc, { type: "deleteRange", range: { startSec: 12, endSec: 17 } });
    expect(graphics(deleted)).toEqual([{ id: "g0", startSec: 15, endSec: 20 }]);
    const reverted = applyEditorAction(deleted, { type: "revertRange", range: { startSec: 12, endSec: 17 } });
    expect(graphics(reverted)).toEqual([{ id: "g0", startSec: 20, endSec: 25 }]);
  });

  test("a cut inside a graphic shrinks it", () => {
    // [5,9) === source [15,19); cutting source [16,18) leaves 2 s.
    const next = applyEditorAction(withGraphics([5, 9]), { type: "deleteRange", range: { startSec: 16, endSec: 18 } });
    expect(graphics(next)).toEqual([{ id: "g0", startSec: 5, endSec: 7 }]);
  });

  test("a graphic cut below 1 s is held at 1 s, inside the clip", () => {
    // [5,8) === source [15,18); cutting source [15.5,25) leaves 0.5 s, floored to 1 s.
    const next = applyEditorAction(withGraphics([5, 8]), { type: "deleteRange", range: { startSec: 15.5, endSec: 25 } });
    expect(graphics(next)).toEqual([{ id: "g0", startSec: 5, endSec: 6 }]);
    // At the clip's end the floor extends backwards: [28,30) on a clip trimmed to source [10,38.5) keeps [27.5,28.5).
    const trimmed = applyEditorAction(withGraphics([28, 30]), { type: "setClipBoundaries", startSec: 10, endSec: 38.5 });
    expect(graphics(trimmed)).toEqual([{ id: "g0", startSec: 27.5, endSec: 28.5 }]);
  });

  test("a graphic already shorter than 1 s is not stretched by an unrelated cut", () => {
    const doc = withGraphics([20, 20.4]);
    const next = applyEditorAction(doc, { type: "deleteRange", range: { startSec: 12, endSec: 17 } });
    expect(graphics(next)).toEqual([{ id: "g0", startSec: 15, endSec: 15.4 }]);
  });

  test("a partly cut graphic that was already shorter than 1 s is floored to 1 s", () => {
    // [5,5.4) === source [15,15.4); cutting source [15.2,16) leaves 0.2 s, floored to 1 s.
    const next = applyEditorAction(withGraphics([5, 5.4]), { type: "deleteRange", range: { startSec: 15.2, endSec: 16 } });
    expect(graphics(next)).toEqual([{ id: "g0", startSec: 5, endSec: 6 }]);
  });

  test("a graphic ending exactly at a cut is not stretched when the cut is reverted", () => {
    // [0,1) === source [10,11); cut source [11,20) right after it.
    const deleted = applyEditorAction(withGraphics([0, 1]), { type: "deleteRange", range: { startSec: 11, endSec: 20 } });
    expect(graphics(deleted)).toEqual([{ id: "g0", startSec: 0, endSec: 1 }]);
    const reverted = applyEditorAction(deleted, { type: "revertRange", range: { startSec: 11, endSec: 20 } });
    expect(graphics(reverted)).toEqual([{ id: "g0", startSec: 0, endSec: 1 }]);
  });

  test("a graphic starting exactly at a cut stays on the footage after it when the cut is reverted", () => {
    // Cut source [11,20); the edited instant 1 now plays source 20, so a graphic at [1,3) covers source [20,22).
    const deleted = applyEditorAction(withGraphics([0, 0.5]), { type: "deleteRange", range: { startSec: 11, endSec: 20 } });
    const placed = { ...deleted, studioEdits: { ...deleted.studioEdits, motionGraphics: [{ ...deleted.studioEdits.motionGraphics[0]!, id: "g1", startSec: 1, endSec: 3 }] } };
    const reverted = applyEditorAction(placed, { type: "revertRange", range: { startSec: 11, endSec: 20 } });
    expect(graphics(reverted)).toEqual([{ id: "g1", startSec: 10, endSec: 12 }]);
  });

  test("decimal cut boundaries keep start (right) and end (left) affinity through delete and revert", () => {
    const deleted = applyEditorAction(withGraphics([10, 11]), { type: "deleteRange", range: { startSec: 11.003, endSec: 20 } });
    expect(graphics(deleted)).toEqual([{ id: "g0", startSec: 1.003, endSec: 2.003 }]);
    const reverted = applyEditorAction(deleted, { type: "revertRange", range: { startSec: 11.003, endSec: 20 } });
    expect(graphics(reverted)).toEqual([{ id: "g0", startSec: 10, endSec: 11 }]);

    // Adjacent to cuts at both ends, over several segments.
    let doc = applyEditorAction(withGraphics([10, 12.004]), { type: "deleteRange", range: { startSec: 11.003, endSec: 20 } });
    doc = applyEditorAction(doc, { type: "deleteRange", range: { startSec: 22.004, endSec: 30 } });
    doc = applyEditorAction(doc, { type: "revertRange", range: { startSec: 11.003, endSec: 30 } });
    expect(graphics(doc)).toEqual([{ id: "g0", startSec: 10, endSec: 12.004 }]);
  });

  test("millisecond rounding never counts as a cut: an untouched sub-second graphic keeps its length", () => {
    const after = applyEditorAction(withGraphics([5, 5.4004]), { type: "deleteRange", range: { startSec: 36, endSec: 38 } });
    const [graphic] = graphics(after);
    expect(graphic!.endSec - graphic!.startSec).toBeLessThan(0.5);
    const trimmed = applyEditorAction(withGraphics([5, 5.4004]), { type: "setClipBoundaries", startSec: 10, endSec: 39 });
    expect(graphics(trimmed)[0]!.endSec).toBeLessThan(5.5);
    const offGrid = applyEditorAction(withGraphics([5.0006, 5.4002]), { type: "deleteRange", range: { startSec: 36, endSec: 38 } });
    expect(graphics(offGrid)[0]!.endSec).toBeLessThan(5.5);
    const offGridTrim = applyEditorAction(withGraphics([5.0006, 5.4002]), { type: "setClipBoundaries", startSec: 10, endSec: 39 });
    expect(graphics(offGridTrim)[0]!.endSec).toBeLessThan(5.5);
    const shifted = applyEditorAction(withGraphics([20, 20.4004]), { type: "deleteRange", range: { startSec: 12, endSec: 17 } });
    const [moved] = graphics(shifted);
    expect(moved!.startSec).toBe(15);
    expect(moved!.endSec - moved!.startSec).toBeLessThan(0.5);
  });

  test("a graphic entirely inside a cut, or trimmed out of the clip, is dropped", () => {
    const cut = applyEditorAction(withGraphics([5, 8], [20, 22]), { type: "deleteRange", range: { startSec: 14, endSec: 20 } });
    expect(graphics(cut)).toEqual([{ id: "g1", startSec: 14, endSec: 16 }]);
    const trimmed = applyEditorAction(withGraphics([1, 3], [20, 22]), { type: "setClipBoundaries", startSec: 15, endSec: 40 });
    expect(graphics(trimmed)).toEqual([{ id: "g1", startSec: 15, endSec: 17 }]);
  });

  test("a graphic past a trimmed end is clamped to the clip", () => {
    const next = applyEditorAction(withGraphics([18, 25]), { type: "setClipBoundaries", startSec: 10, endSec: 30 });
    expect(graphics(next)).toEqual([{ id: "g0", startSec: 18, endSec: 20 }]);
  });

  test("nothing moving keeps the same graphics, and each untouched graphic keeps its identity", () => {
    const doc = withGraphics([2, 4], [20, 25]);
    const after = applyEditorAction(doc, { type: "deleteRange", range: { startSec: 36, endSec: 38 } });
    expect(after.studioEdits.motionGraphics).toBe(doc.studioEdits.motionGraphics);
    const moved = applyEditorAction(doc, { type: "deleteRange", range: { startSec: 15, endSec: 17 } });
    expect(moved.studioEdits.motionGraphics[0]).toBe(doc.studioEdits.motionGraphics[0]);
    expect(moved.studioEdits.motionGraphics[1]).not.toBe(doc.studioEdits.motionGraphics[1]);
  });

  test("undo restores a dropped graphic exactly, and redo drops it again", () => {
    let history = createEditorHistory(withGraphics([5, 8]));
    const before = history.present;
    history = applyWithHistory(history, { type: "deleteRange", range: { startSec: 14, endSec: 20 } });
    expect(history.present.studioEdits.motionGraphics).toEqual([]);
    history = undoEditor(history);
    expect(history.present).toBe(before);
    expect(history.present.studioEdits.motionGraphics).toBe(before.studioEdits.motionGraphics);
    history = redoEditor(history);
    expect(history.present.studioEdits.motionGraphics).toEqual([]);
  });
});

describe("media overlay ripple", () => {
  // window [10,40) uncut: edited 0 === source 10. Each overlay sits at [5,9) === source [15,19).
  const kinds = [
    { kind: "video", assetId: "21111111-1111-4111-8111-111111111111" },
    { kind: "animated image", assetId: "22222222-2222-4222-8222-222222222222" },
    { kind: "still image", assetId: "23333333-3333-4333-8333-333333333333" },
  ] as const;
  const overlayId = "30000000-0000-4000-8000-000000000001";
  function withOverlay(assetId: string, startSec = 5, endSec = 9, sourceStartSec = 4): EditorDocument {
    const doc = makeDocument();
    return {
      ...doc,
      studioEdits: studioEditsSchema.parse({
        mediaOverlays: [{
          id: overlayId,
          asset: { kind: "visual_asset", id: assetId, fingerprint: "c".repeat(32) },
          startSec,
          endSec,
          sourceStartSec,
          centerXPct: 30,
          rotationDeg: 12,
          crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.6 },
        }],
      }),
    };
  }
  const timing = (doc: EditorDocument) =>
    doc.studioEdits.mediaOverlays.map(({ startSec, endSec, sourceStartSec }) => ({ startSec, endSec, sourceStartSec }));
  const expectSaveable = (doc: EditorDocument) => expect(editorDocumentSchema.safeParse(doc).success).toBe(true);

  for (const { kind, assetId } of kinds) {
    describe(`a ${kind}`, () => {
      test("a cut entirely before it shifts it earlier by the cut and keeps sourceStartSec", () => {
        const next = applyEditorAction(withOverlay(assetId), { type: "deleteRange", range: { startSec: 11, endSec: 13 } });
        expect(timing(next)).toEqual([{ startSec: 3, endSec: 7, sourceStartSec: 4 }]);
        expectSaveable(next);
      });

      test("a cut inside it shortens it and keeps sourceStartSec; reverting restores it", () => {
        const deleted = applyEditorAction(withOverlay(assetId), { type: "deleteRange", range: { startSec: 16, endSec: 17 } });
        expect(timing(deleted)).toEqual([{ startSec: 5, endSec: 8, sourceStartSec: 4 }]);
        expectSaveable(deleted);
        const reverted = applyEditorAction(deleted, { type: "revertRange", range: { startSec: 16, endSec: 17 } });
        expect(timing(reverted)).toEqual([{ startSec: 5, endSec: 9, sourceStartSec: 4 }]);
      });

      test("a cut over its head moves its start to the cut and advances sourceStartSec by the covered amount", () => {
        // Cut source [14,16): the overlay's first second (source [15,16)) goes.
        const next = applyEditorAction(withOverlay(assetId), { type: "deleteRange", range: { startSec: 14, endSec: 16 } });
        expect(timing(next)).toEqual([{ startSec: 4, endSec: 7, sourceStartSec: 5 }]);
        expect(next.studioEdits.mediaOverlays[0]).toMatchObject({ id: overlayId, centerXPct: 30, rotationDeg: 12, crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.6 } });
        expectSaveable(next);
      });

      test("a cut over all of it drops it", () => {
        const next = applyEditorAction(withOverlay(assetId), { type: "deleteRange", range: { startSec: 14, endSec: 20 } });
        expect(next.studioEdits.mediaOverlays).toEqual([]);
        expectSaveable(next);
      });

      test("a cut leaving less than 0.5 s drops it", () => {
        const next = applyEditorAction(withOverlay(assetId), { type: "deleteRange", range: { startSec: 15.2, endSec: 19 } });
        expect(next.studioEdits.mediaOverlays).toEqual([]);
      });

      test("a cut leaving exactly 0.5 s at a fractional boundary keeps it saveable", () => {
        // Window [0,30), overlay [0.063,4): floating subtraction of the rebased range is just under 0.5.
        const doc = editorDocumentSchema.parse({ ...withOverlay(assetId, 0.063, 4, 0), clipStartSec: 0, clipEndSec: 30 });
        const next = applyEditorAction(doc, { type: "deleteRange", range: { startSec: 0.563, endSec: 4 } });
        expect(next.studioEdits.mediaOverlays).toHaveLength(1);
        expect(next.studioEdits.mediaOverlays[0]!.startSec).toBeCloseTo(0.063, 9);
        expect(next.studioEdits.mediaOverlays[0]!.endSec).toBeCloseTo(0.563, 9);
        expectSaveable(next);
      });

      test("a cut leaving 0.5 s between off-grid source endpoints keeps it saveable", () => {
        // Deleted ranges sit on the millisecond grid and the rebased overlay snaps to it too.
        const doc = editorDocumentSchema.parse({ ...withOverlay(assetId, 0.0005, 4, 0), clipStartSec: 0, clipEndSec: 30 });
        const next = applyEditorAction(doc, { type: "deleteRange", range: { startSec: 0.501, endSec: 4 } });
        expect(next.studioEdits.mediaOverlays).toHaveLength(1);
        expect(next.studioEdits.mediaOverlays[0]!.startSec).toBeCloseTo(0.001, 9);
        expect(next.studioEdits.mediaOverlays[0]!.endSec).toBeCloseTo(0.501, 9);
        expectSaveable(next);
        expect(() => editorDocumentSchema.parse(next)).not.toThrow();
      });

      test("a cut stored at 0.5 s leaves under 0.5 s of an off-grid overlay and drops it", () => {
        // deleteRange [0.5005,4) is stored as [0.5,4): 0.4995 s of overlay remains, so the rebase drops it.
        const doc = editorDocumentSchema.parse({ ...withOverlay(assetId, 0.0005, 4, 0), clipStartSec: 0, clipEndSec: 30 });
        const next = applyEditorAction(doc, { type: "deleteRange", range: { startSec: 0.5005, endSec: 4 } });
        expect(next.deletedRanges).toEqual([{ startSec: 0.5, endSec: 4 }]);
        expect(next.studioEdits.mediaOverlays).toEqual([]);
        expect(() => editorDocumentSchema.parse(next)).not.toThrow();
      });

      test("a head cut or start trim that would push sourceStartSec past the ceiling drops it", () => {
        const max = MEDIA_OVERLAY_LIMITS.maxSourceStartSec;
        const headCut = applyEditorAction(withOverlay(assetId, 5, 9, max), { type: "deleteRange", range: { startSec: 14, endSec: 16 } });
        expect(headCut.studioEdits.mediaOverlays).toEqual([]);
        expectSaveable(headCut);
        const startTrim = applyEditorAction(withOverlay(assetId, 5, 9, max), { type: "setClipBoundaries", startSec: 16, endSec: 40 });
        expect(startTrim.studioEdits.mediaOverlays).toEqual([]);
        expectSaveable(startTrim);
        // Reaching the ceiling exactly is representable and kept.
        const atCeiling = applyEditorAction(withOverlay(assetId, 5, 9, max - 1), { type: "deleteRange", range: { startSec: 14, endSec: 16 } });
        expect(timing(atCeiling)).toEqual([{ startSec: 4, endSec: 7, sourceStartSec: max }]);
        expectSaveable(atCeiling);
        const trimAtCeiling = applyEditorAction(withOverlay(assetId, 5, 9, max - 1), { type: "setClipBoundaries", startSec: 16, endSec: 40 });
        expect(timing(trimAtCeiling)).toEqual([{ startSec: 0, endSec: 3, sourceStartSec: max }]);
        expectSaveable(trimAtCeiling);
        // An overlay at the ceiling that only moves keeps it.
        const moved = applyEditorAction(withOverlay(assetId, 5, 9, max), { type: "deleteRange", range: { startSec: 11, endSec: 13 } });
        expect(timing(moved)).toEqual([{ startSec: 3, endSec: 7, sourceStartSec: max }]);
      });

      test("undo brings back the original overlay exactly", () => {
        const original = withOverlay(assetId);
        for (const range of [{ startSec: 11, endSec: 13 }, { startSec: 16, endSec: 17 }, { startSec: 14, endSec: 16 }, { startSec: 14, endSec: 20 }]) {
          const history = applyWithHistory(createEditorHistory(original), { type: "deleteRange", range });
          expect(history.present).not.toBe(original);
          expect(undoEditor(history).present).toBe(original);
          expect(redoEditor(undoEditor(history)).present).toBe(history.present);
        }
      });

      test("trimming the clip start over its head advances sourceStartSec; before it, only shifts it", () => {
        const over = applyEditorAction(withOverlay(assetId), { type: "setClipBoundaries", startSec: 16, endSec: 40 });
        expect(timing(over)).toEqual([{ startSec: 0, endSec: 3, sourceStartSec: 5 }]);
        expectSaveable(over);
        const before = applyEditorAction(withOverlay(assetId), { type: "setClipBoundaries", startSec: 12, endSec: 40 });
        expect(timing(before)).toEqual([{ startSec: 3, endSec: 7, sourceStartSec: 4 }]);
        const past = applyEditorAction(withOverlay(assetId), { type: "setClipBoundaries", startSec: 20, endSec: 40 });
        expect(past.studioEdits.mediaOverlays).toEqual([]);
      });

      test("trimming the clip end shortens or drops it and keeps sourceStartSec", () => {
        const doc = withOverlay(assetId);
        const shortened = applyEditorAction(doc, { type: "trimClip", startSec: 10, endSec: 18, transcriptSlice: doc.transcriptSlice });
        expect(timing(shortened)).toEqual([{ startSec: 5, endSec: 8, sourceStartSec: 4 }]);
        expectSaveable(shortened);
        const sliver = applyEditorAction(doc, { type: "setClipBoundaries", startSec: 10, endSec: 15.3 });
        expect(sliver.studioEdits.mediaOverlays).toEqual([]);
        const gone = applyEditorAction(doc, { type: "setClipBoundaries", startSec: 10, endSec: 14 });
        expect(gone.studioEdits.mediaOverlays).toEqual([]);
        expectSaveable(gone);
      });

      test("a trim and its revert through history restore the overlay exactly", () => {
        const original = withOverlay(assetId);
        const history = applyWithHistory(createEditorHistory(original), { type: "setClipBoundaries", startSec: 16, endSec: 18 });
        expect(timing(history.present)).toEqual([{ startSec: 0, endSec: 2, sourceStartSec: 5 }]);
        expect(undoEditor(history).present).toBe(original);
      });
    });
  }

  test("a rebase never leaves more than four at one instant: the latest-added is dropped", () => {
    // A document the schema would refuse (five over one range) still comes out of a rebase saveable.
    const doc = makeDocument();
    const five = Array.from({ length: 5 }, (_, index) => ({
      id: `3000000${index}-0000-4000-8000-000000000001`,
      asset: { kind: "visual_asset" as const, id: kinds[0].assetId, fingerprint: "c".repeat(32) },
      startSec: 5, endSec: 9, sourceStartSec: 0, centerXPct: 50, centerYPct: 50, scale: 1, rotationDeg: 0,
      crop: { x: 0, y: 0, width: 1, height: 1 },
    }));
    const crowded: EditorDocument = { ...doc, studioEdits: { ...doc.studioEdits, mediaOverlays: five } };
    const next = applyEditorAction(crowded, { type: "deleteRange", range: { startSec: 11, endSec: 12 } });
    expect(next.studioEdits.mediaOverlays.map((overlay) => overlay.id)).toEqual(five.slice(0, 4).map((overlay) => overlay.id));
    expectSaveable(next);
  });

  test("a rebase of a document with no overlays keeps the same array", () => {
    const doc = makeDocumentWithTextLayer(5, 9);
    const next = applyEditorAction(doc, { type: "deleteRange", range: { startSec: 11, endSec: 13 } });
    expect(next).not.toBe(doc);
    expect(next.studioEdits.mediaOverlays).toBe(doc.studioEdits.mediaOverlays);
    const empty = applyEditorAction(makeDocument(), { type: "deleteRange", range: { startSec: 11, endSec: 13 } });
    expect(empty.studioEdits.mediaOverlays).toEqual([]);
  });

  test("an overlay that only moves keeps its sourceStartSec through a later cut and revert", () => {
    const doc = withOverlay(kinds[0].assetId);
    const deleted = applyEditorAction(doc, { type: "deleteRange", range: { startSec: 30, endSec: 35 } });
    expect(deleted.studioEdits.mediaOverlays).toBe(doc.studioEdits.mediaOverlays);
  });
});

describe("media overlays on the document", () => {
  const overlay = {
    id: "31000000-0000-4000-8000-000000000001",
    asset: { kind: "visual_asset" as const, id: "21111111-1111-4111-8111-111111111111", fingerprint: "d".repeat(32) },
    startSec: 2,
    endSec: 4,
  };

  test("setStudioEdits that sets only mediaOverlays is one undo step and survives undo then redo", () => {
    const doc = makeDocument();
    const studioEdits = studioEditsSchema.parse({ ...doc.studioEdits, mediaOverlays: [overlay] });
    const history = applyWithHistory(createEditorHistory(doc), { type: "setStudioEdits", studioEdits });
    expect(history.present).not.toBe(doc);
    expect(history.past).toHaveLength(1);
    expect(history.present.studioEdits.mediaOverlays).toHaveLength(1);
    const undone = undoEditor(history);
    expect(undone.present).toBe(doc);
    expect(undone.present.studioEdits.mediaOverlays).toEqual([]);
    const redone = redoEditor(undone);
    expect(redone.present).toBe(history.present);
    expect(redone.present.studioEdits.mediaOverlays[0]).toMatchObject({ ...overlay, sourceStartSec: 0, scale: 1 });
    // Changing only one overlay field is a new step too.
    const rotated = applyWithHistory(redone, {
      type: "setStudioEdits",
      studioEdits: { ...redone.present.studioEdits, mediaOverlays: [{ ...redone.present.studioEdits.mediaOverlays[0]!, rotationDeg: 45 }] },
    });
    expect(rotated.past).toHaveLength(2);
    expect(rotated.present.studioEdits.mediaOverlays[0]!.rotationDeg).toBe(45);
  });

  test("setStudioEdits refuses overlays the save would refuse", () => {
    const doc = makeDocument();
    const five = Array.from({ length: 5 }, (_, index) => ({ ...overlay, id: `3100000${index}-0000-4000-8000-000000000001` }));
    expect(applyEditorAction(doc, { type: "setStudioEdits", studioEdits: { ...doc.studioEdits, mediaOverlays: five as never } })).toBe(doc);
  });

  test("a stored document from before overlays loads with none; an overlay with an unknown key is refused", () => {
    const doc = makeDocument();
    const { mediaOverlays: _absent, ...stored } = doc.studioEdits;
    expect(editorDocumentSchema.parse({ ...doc, studioEdits: stored }).studioEdits.mediaOverlays).toEqual([]);
    expect(editorDocumentSchema.safeParse({ ...doc, studioEdits: { ...stored, mediaOverlays: [{ ...overlay, opacity: 1 }] } }).success).toBe(false);
  });
});

describe("added scenes cap", () => {
  const scene = (anchorSec: number, durationSec: number) => ({
    schemaVersion: 1 as const,
    id: crypto.randomUUID(),
    anchorSec,
    durationSec,
    content: { kind: "color" as const, color: "#1D4ED8" },
    motion: { entrance: "none" as const, exit: "none" as const, durationSec: 0.5 },
    templateSnapshot: null,
  });
  /** Scenes of the given lengths appended one after another at the end of a clip of `clipSec`. */
  const appended = (clipSec: number, durations: number[]) => {
    let anchorSec = clipSec;
    return durations.map((durationSec) => {
      const block = scene(anchorSec, durationSec);
      anchorSec += durationSec;
      return block;
    });
  };
  const clip = (clipSec: number, durations: number[]) => ({
    ...makeDocument(),
    clipStartSec: 0,
    clipEndSec: clipSec,
    transcriptSlice: [],
    sceneBlocks: appended(clipSec, durations),
  });
  const issues = (value: unknown) => {
    const parsed = editorDocumentSchema.safeParse(value);
    return parsed.success ? [] : parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
  };

  test("a 300 s clip takes 120 s of scenes and refuses 121 s", () => {
    expect(issues(clip(300, [30, 30, 30, 30]))).toEqual([]);
    expect(issues(clip(300, [30, 30, 30, 30, 1]))).toEqual([{ path: "sceneBlocks", message: ADDED_SCENES_CAP_MESSAGE }]);
    expect(ADDED_SCENES_CAP_MESSAGE).toBe("Added scenes can total up to 2:00.");
  });

  test("a 30 s clip takes 120 s of scenes (it took only 90 s before)", () => {
    expect(issues(clip(30, [30, 30, 30, 30]))).toEqual([]);
    expect(issues(clip(30, [30, 30, 30, 30, 1]))).toEqual([{ path: "sceneBlocks", message: ADDED_SCENES_CAP_MESSAGE }]);
  });

  test("the insert action refuses a scene past the cap and accepts one that fits", () => {
    const full = editorDocumentSchema.parse(clip(300, [30, 30, 30, 29]));
    expect(applyEditorAction(full, { type: "insertSceneBlock", scene: scene(419, 2) })).toBe(full);
    expect(applyEditorAction(full, { type: "insertSceneBlock", scene: scene(419, 1) }).sceneBlocks).toHaveLength(5);
  });

  test("an Animation Block is bounded by the base edited duration, not by added scenes", () => {
    const block = (endSec: number) => ({
      id: crypto.randomUUID(), type: "zoom-in" as const, startSec: 0, endSec, auto: false,
    });
    const withBlock = (endSec: number) => {
      const document = clip(300, [30, 30, 30, 30]);
      return { ...document, studioEdits: { ...document.studioEdits, animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [block(endSec)] } } };
    };
    expect(issues(withBlock(300))).toEqual([]);
    expect(issues(withBlock(301)).map((issue) => issue.message)).toEqual(["animation block is outside the edited timeline"]);
  });

  test("room left is 120 s minus the scenes", () => {
    expect(addedScenesRoomSec([])).toBe(120);
    expect(addedScenesRoomSec(appended(300, [30, 45]))).toBe(45);
    expect(addedScenesRoomSec(appended(300, [30, 30, 30, 30]))).toBe(0);
  });
});

describe("editorDocumentUsesTransitions", () => {
  const withEdits = (edits: Record<string, unknown>) => {
    const document = makeDocument();
    return editorDocumentSchema.parse({ ...document, studioEdits: studioEditsSchema.parse(edits) });
  };
  const noZoom = { autoZoom: { enabled: false, style: "slow-push" }, blocks: [] };

  test("false for the default document, none records and Auto zoom with no blocks", () => {
    expect(editorDocumentUsesTransitions(makeDocument())).toBe(false);
    expect(editorDocumentUsesTransitions(withEdits({
      transitions: { auto: { enabled: false, type: "wink" }, seams: [{ sourceMs: 12000, type: "none" }] },
    }))).toBe(false);
    expect(editorDocumentUsesTransitions(withEdits({ animations: { ...noZoom, autoZoom: { enabled: true, style: "punch-in" } } }))).toBe(false);
  });

  test("true for a non-none seam record, enabled Auto transitions or any Animation Block", () => {
    expect(editorDocumentUsesTransitions(withEdits({
      transitions: { auto: { enabled: false, type: "wink" }, seams: [{ sourceMs: 12000, type: "blur" }] },
    }))).toBe(true);
    expect(editorDocumentUsesTransitions(withEdits({ transitions: { auto: { enabled: true, type: "wink" }, seams: [] } }))).toBe(true);
    expect(editorDocumentUsesTransitions(withEdits({
      animations: { ...noZoom, blocks: [{ id: "60000000-0000-4000-8000-000000000001", type: "fade-out", startSec: 1, endSec: 2 }] },
    }))).toBe(true);
  });
});
