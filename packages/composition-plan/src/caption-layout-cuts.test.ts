import { describe, expect, test } from "bun:test";
import { captionPresetSchema, type CaptionEmojiRef, editorDocumentSchema, studioEditsSchema } from "@narriflow/validators";
import { type CompositionCaptionVisualLayer, deriveCaptionCues, planClipComposition } from "./clip-composition-plan";
import { layoutEvidenceFixture } from "./layout-evidence.fixtures";

/**
 * Default-position captions follow the layout (ADR 0027, decision C of `.scratch/autoframing-vs-opus/report.md`): a cue that
 * runs across a scene boundary where the caption's place changes is cut there into drawn pieces, each at the place of the
 * scene at its start, and no piece holds its text past the next such boundary. Subtitles never see the cut.
 */

const SOURCE = { identity: "source:layout-cuts", kind: "video" as const, width: 1920, height: 1080 };
const FILL_Y = 72;
const SEAM_Y = 50;
const TWO = [{ cx: 0.25 }, { cx: 0.75 }];
const ONE = [{ cx: 0.5 }];

type Word = { word: string; startSec: number; endSec: number; confidence: number };
// Whole milliseconds, as transcript times are. A cue's word is drawn until the next one starts, so "two" (1.7 s) is still
// drawn at 2 s and shows on both sides of a cut there, as it would on both sides of an inserted scene.
const ms = (sec: number) => Math.round(sec * 1000) / 1000;
const words = (startSec: number, texts: readonly string[]): Word[] =>
  texts.map((word, index) => ({ word, startSec: ms(startSec + index * 0.4), endSec: ms(startSec + index * 0.4 + 0.3), confidence: 1 }));

function document(input: {
  readonly lines: readonly (readonly Word[])[];
  readonly pins?: readonly { startSec: number; endSec: number; layout: string }[];
  readonly preset?: Record<string, unknown>;
  readonly emojis?: Record<string, CaptionEmojiRef>;
}) {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 5,
    captionPreset: captionPresetSchema.parse({ textTransform: "none", wordsPerCue: 3, ...input.preset }),
    transcriptSlice: input.lines.map((line, index) => ({
      index, speaker: 0, speakerLabel: "A", startSec: line[0]!.startSec, endSec: line.at(-1)!.endSec,
      text: line.map((word) => word.word).join(" "), confidence: 1, words: [...line],
    })),
    studioEdits: studioEditsSchema.parse({
      ...(input.pins ? { layout: { scenes: input.pins.map((pin, index) => ({ id: `pin-${index}`, aspectRatio: "9:16", ...pin })) } } : {}),
      ...(input.emojis ? { captionEmojis: input.emojis } : {}),
    }),
    brollUrl: null,
    deletedRanges: [],
  });
}

/** The vertical target's caption layers, with the evidence's scenes pinned to `layouts` (null: no layout evidence). */
function captions(doc: ReturnType<typeof document>, scenes: readonly { startSec: number; endSec: number; subjects: readonly { cx: number }[] }[] | null) {
  const result = planClipComposition({
    document: doc,
    captionLanguage: "en",
    source: SOURCE,
    evidence: { layout: scenes ? layoutEvidenceFixture({ sourceIdentity: SOURCE.identity, document: doc, scenes }) : null },
    assets: { backgroundImage: { state: "missing" } },
    targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  return result.plan.targets[0]!.visualLayers.filter((layer): layer is CompositionCaptionVisualLayer => layer.kind === "caption");
}

const view = (layers: readonly CompositionCaptionVisualLayer[]) =>
  layers.map((layer) => ({
    text: layer.words.map((word) => word.text).join(" "),
    y: layer.anchor.yPct,
    from: layer.activeRange.startSec,
    to: layer.activeRange.endSec,
  }));

/** Two scenes meeting at `atSec`: Split then Fill, or Fill then Split. */
function twoScenes(first: "split" | "fill", atSec: number) {
  const second = first === "split" ? "fill" : "split";
  return {
    evidence: [
      { startSec: 0, endSec: atSec, subjects: first === "split" ? TWO : ONE },
      { startSec: atSec, endSec: 5, subjects: second === "split" ? TWO : ONE },
    ],
    pins: [{ startSec: 0, endSec: atSec, layout: first }, { startSec: atSec, endSec: 5, layout: second }],
  };
}

describe("a cue across a layout change that moves the caption", () => {
  // "one two three" runs 1.3–2.4 s across the change at 2 s; "four five six" is wholly after it.
  const LINE = words(1.3, ["one", "two", "three", "four", "five", "six"]);

  test("Split → Fill: the words before the cut stay on the seam, the words after it go down with the Fill", () => {
    const { evidence, pins } = twoScenes("split", 2);
    const layers = captions(document({ lines: [LINE], pins }), evidence);
    expect(view(layers).slice(0, 2)).toEqual([
      { text: "one two", y: SEAM_Y, from: 1.3, to: 2 },
      { text: "two three", y: FILL_Y, from: 2, to: 2.4 },
    ]);
    expect(layers.slice(2).map((layer) => layer.anchor.yPct)).toEqual([FILL_Y]);
    // The first piece may hold its text no later than the cut; nothing after it moves the caption again.
    expect(layers[0]!.holdUntilSec).toBe(2);
    expect(layers.slice(1).every((layer) => layer.holdUntilSec === undefined)).toBe(true);
  });

  test("Fill → Split: the caption reaches the seam at the cut, not before it", () => {
    const { evidence, pins } = twoScenes("fill", 2);
    const layers = captions(document({ lines: [LINE], pins }), evidence);
    expect(view(layers).slice(0, 2)).toEqual([
      { text: "one two", y: FILL_Y, from: 1.3, to: 2 },
      { text: "two three", y: SEAM_Y, from: 2, to: 2.4 },
    ]);
    expect(layers.slice(2).map((layer) => layer.anchor.yPct)).toEqual([SEAM_Y]);
  });

  test("every piece has its own cue number, and the pieces of a cue show each of its words", () => {
    const { evidence, pins } = twoScenes("split", 2);
    const layers = captions(document({ lines: [LINE], pins }), evidence);
    expect(layers.map((layer) => layer.cueIndex)).toEqual(layers.map((_, index) => index));
    expect(new Set(layers.map((layer) => layer.id)).size).toBe(layers.length);
    const plain = captions(document({ lines: [LINE] }), null);
    expect(new Set(layers.flatMap((layer) => layer.words.map((word) => word.text)))).toEqual(new Set(plain.flatMap((layer) => layer.words.map((word) => word.text))));
  });
});

describe("a layout change near a cue's edge leaves no sliver", () => {
  test("a change 50 ms after a cue starts places the whole cue at the new scene's place", () => {
    const { evidence, pins } = twoScenes("split", 2.05);
    const layers = captions(document({ lines: [words(2, ["one", "two", "three"])], pins }), evidence);
    expect(view(layers)).toEqual([{ text: "one two three", y: FILL_Y, from: 2, to: expect.any(Number) }]);
    expect(layers[0]!.holdUntilSec).toBeUndefined();
  });

  test("a change 50 ms before a cue ends cuts nothing, and the cue holds no tail past it", () => {
    const LINE = words(1.3, ["one", "two", "three"]);
    const plain = captions(document({ lines: [LINE] }), null);
    const endSec = plain[0]!.activeRange.endSec;
    const { evidence, pins } = twoScenes("fill", endSec - 0.05);
    const layers = captions(document({ lines: [LINE], pins }), evidence);
    expect(view(layers)).toEqual([{ text: "one two three", y: FILL_Y, from: 1.3, to: endSec }]);
    expect(layers[0]!.holdUntilSec).toBe(endSec);
  });

  test("a change 100 ms or more inside the cue cuts it", () => {
    const { evidence, pins } = twoScenes("split", 1.4);
    const layers = captions(document({ lines: [words(1.3, ["one", "two", "three"])], pins }), evidence);
    expect(view(layers).map(({ text, y }) => ({ text, y }))).toEqual([{ text: "one", y: SEAM_Y }, { text: "one two three", y: FILL_Y }]);
  });
});

describe("a layout change that does not move the caption", () => {
  const LINE = words(1.3, ["one", "two", "three"]);

  test("Split → Split keeps the cue whole on the seam", () => {
    const pins = [{ startSec: 0, endSec: 2, layout: "split" }, { startSec: 2, endSec: 5, layout: "split" }];
    const layers = captions(document({ lines: [LINE], pins }), [{ startSec: 0, endSec: 2, subjects: TWO }, { startSec: 2, endSec: 5, subjects: [{ cx: 0.3 }, { cx: 0.7 }] }]);
    const plain = captions(document({ lines: [LINE] }), null);
    expect(view(layers)).toEqual(view(plain).map((cue) => ({ ...cue, y: SEAM_Y })));
    expect(layers.map((layer) => layer.id)).toEqual(plain.map((layer) => layer.id));
    expect(layers[0]!.holdUntilSec).toBeUndefined();
  });

  test("Fill → Fill keeps the cue whole where the preset puts it", () => {
    const pins = [{ startSec: 0, endSec: 2, layout: "fill" }, { startSec: 2, endSec: 5, layout: "fill" }];
    const layers = captions(document({ lines: [LINE], pins }), [{ startSec: 0, endSec: 2, subjects: ONE }, { startSec: 2, endSec: 5, subjects: [{ cx: 0.3 }] }]);
    expect(layers).toEqual(captions(document({ lines: [LINE] }), null));
  });

  test("a placed caption is never cut", () => {
    const { evidence, pins } = twoScenes("split", 2);
    const layers = captions(document({ lines: [LINE], pins, preset: { positionY: 40 } }), evidence);
    expect(view(layers)).toEqual(view(captions(document({ lines: [LINE], preset: { positionY: 40 } }), null)));
  });
});

describe("subtitles and stored emojis are the same with and without layouts", () => {
  const LINE = words(1.3, ["one", "two", "three", "four", "five", "six"]);
  // Word Keys: "two" starts at 1700 ms (before the cut), "three" at 2100 (after it).
  const EMOJIS = { "1700": { id: "fire" }, "2100": { id: "rocket" } };

  test("deriveCaptionCues reads no layout", () => {
    const { pins } = twoScenes("split", 2);
    expect(deriveCaptionCues(document({ lines: [LINE], pins }))).toEqual(deriveCaptionCues(document({ lines: [LINE] })));
  });

  test("each emoji keeps its id, time and order, on the piece that shows its word", () => {
    const { evidence, pins } = twoScenes("split", 2);
    const cut = captions(document({ lines: [LINE], pins, emojis: EMOJIS, preset: { emojis: true } }), evidence);
    const plain = captions(document({ lines: [LINE], emojis: EMOJIS, preset: { emojis: true } }), null);
    expect(plain[0]!.emojis.length).toBeGreaterThan(0);
    expect(cut.flatMap((layer) => layer.emojis)).toEqual(plain.flatMap((layer) => layer.emojis));
    for (const layer of cut) {
      for (const emoji of layer.emojis) expect(layer.words.some((word) => Math.abs(word.startSec - emoji.atSec) < 1e-6)).toBe(true);
    }
  });
});

describe("an inserted scene at a layout change", () => {
  test("the hold moves onto the composition clock and ends where the inserted scene starts", () => {
    const { evidence, pins } = twoScenes("split", 2);
    const doc = document({ lines: [words(1.3, ["one", "two", "three"])], pins });
    const block = {
      id: "22222222-2222-4222-8222-222222222222", schemaVersion: 1, anchorSec: 2, durationSec: 1,
      content: { kind: "color", color: "#111827" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null,
    };
    const layers = captions(editorDocumentSchema.parse({ ...doc, sceneBlocks: [block] }), evidence);
    expect(view(layers).map(({ text, y, from }) => ({ text, y, from }))).toEqual([
      { text: "one two", y: SEAM_Y, from: 1.3 },
      { text: "three", y: FILL_Y, from: 3 },
    ]);
    expect(layers[0]!.holdUntilSec).toBe(2);
  });
});

const timed = (entries: readonly (readonly [string, number, number])[]): Word[] =>
  entries.map(([word, startSec, endSec]) => ({ word, startSec, endSec, confidence: 1 }));

describe("a piece shorter than the lookahead keeps the side it spends more time on", () => {
  test("a short cue that ends at a Split → Fill change stays on the seam and holds no tail past it", () => {
    const { evidence, pins } = twoScenes("split", 2);
    const line = timed([["one", 1.92, 1.98], ["two", 2, 2.3]]);
    const layers = captions(document({ lines: [line], pins, preset: { wordsPerCue: 1 } }), evidence);
    expect(view(layers).map(({ text, y }) => ({ text, y }))).toEqual([{ text: "one", y: SEAM_Y }, { text: "two", y: FILL_Y }]);
    expect(layers[0]!.holdUntilSec).toBe(2);
  });

  test("a short cue that ends at a Fill → Split change stays where the Fill puts it", () => {
    const { evidence, pins } = twoScenes("fill", 1.99);
    const line = timed([["one", 1.92, 1.99], ["two", 1.99, 2.06]]);
    const layers = captions(document({ lines: [line], pins, preset: { wordsPerCue: 1 } }), evidence);
    expect(view(layers).map(({ text, y }) => ({ text, y }))).toEqual([{ text: "one", y: FILL_Y }, { text: "two", y: SEAM_Y }]);
    expect(layers[0]!.holdUntilSec).toBe(1.99);
  });

  test("a short cue with a change in its second half stays at its start's place", () => {
    const { evidence, pins } = twoScenes("split", 1.97);
    const line = timed([["one", 1.92, 1.99], ["two", 2.2, 2.5]]);
    const layers = captions(document({ lines: [line], pins, preset: { wordsPerCue: 1 } }), evidence);
    expect(layers[0]!.anchor.yPct).toBe(SEAM_Y);
    expect(layers[0]!.holdUntilSec).toBe(layers[0]!.activeRange.endSec);
  });
});

describe("a word on a layout change after a deleted range", () => {
  test("goes wholly to the piece after the change, with its emoji", () => {
    // Evidence in source seconds, pins in edited seconds: the change is at source 2.3 s, edited 2.2 s.
    const evidence = [{ startSec: 0, endSec: 2.3, subjects: TWO }, { startSec: 2.3, endSec: 5, subjects: ONE }];
    const pins = [{ startSec: 0, endSec: 2.2, layout: "split" }, { startSec: 2.2, endSec: 4.9, layout: "fill" }];
    const line = timed([["a", 1.5, 1.9], ["b", 1.9, 2.3], ["c", 2.3, 2.8]]);
    const emojis = { "2300": { id: "rocket" } };
    const doc = document({ lines: [line], pins, emojis, preset: { emojis: true } });
    const layers = captions(editorDocumentSchema.parse({ ...doc, deletedRanges: [{ startSec: 0.1, endSec: 0.2 }] }), evidence);
    expect(view(layers).map(({ text, y }) => ({ text, y }))).toEqual([{ text: "a b", y: SEAM_Y }, { text: "c", y: FILL_Y }]);
    expect(layers.map((layer) => layer.emojis.length)).toEqual([0, 1]);
  });
});

describe("a layout flicker shorter than a cut", () => {
  test("Split → 80 ms of Fill → Split leaves the cue whole on the seam", () => {
    const evidence = [
      { startSec: 0, endSec: 1.5, subjects: TWO },
      { startSec: 1.5, endSec: 1.58, subjects: ONE },
      { startSec: 1.58, endSec: 5, subjects: TWO },
    ];
    const pins = [{ startSec: 0, endSec: 1.5, layout: "split" }, { startSec: 1.5, endSec: 1.58, layout: "fill" }, { startSec: 1.58, endSec: 5, layout: "split" }];
    const LINE = words(1, ["one", "two", "three"]);
    const layers = captions(document({ lines: [LINE], pins }), evidence);
    const plain = captions(document({ lines: [LINE] }), null);
    expect(view(layers)).toEqual(view(plain).map((cue) => ({ ...cue, y: SEAM_Y })));
  });
});

describe("an inserted scene at a layout change just after a cue starts", () => {
  test("the part before the inserted scene stays where the scene before it puts the caption", () => {
    const { evidence, pins } = twoScenes("split", 2.03);
    const doc = document({ lines: [timed([["one", 1.95, 2.2], ["two", 2.3, 2.5], ["three", 2.6, 2.9]])], pins });
    const block = {
      id: "33333333-3333-4333-8333-333333333333", schemaVersion: 1, anchorSec: 2.03, durationSec: 1,
      content: { kind: "color", color: "#111827" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null,
    };
    const layers = captions(editorDocumentSchema.parse({ ...doc, sceneBlocks: [block] }), evidence);
    expect(view(layers).map(({ text, y, from }) => ({ text, y, from }))).toEqual([
      { text: "one", y: SEAM_Y, from: 1.95 },
      { text: "one two three", y: FILL_Y, from: 3.03 },
    ]);
    expect(layers[0]!.holdUntilSec).toBe(2.03);
  });
});

describe("the pieces of one cue share its look", () => {
  // Three cues of two words: "one two" 1.3–1.7, "three four" 2.1–2.5 (across the change at 2.3), "five six" 2.9–3.3.
  const LINE = words(1.3, ["one", "two", "three", "four", "five", "six"]);
  const preset = { wordsPerCue: 2 };

  test("a cue cut at a layout change gives both pieces its look number, and the later cue keeps its own", () => {
    const { evidence, pins } = twoScenes("split", 2.3);
    const layers = captions(document({ lines: [LINE], pins, preset }), evidence);
    const plain = captions(document({ lines: [LINE], preset }), null);
    expect(view(layers).map(({ text }) => text)).toEqual(["one two", "three", "three four", "five six"]);
    expect(layers.map((layer) => layer.cueIndex)).toEqual([0, 1, 2, 3]);
    expect(layers.map((layer) => layer.lookIndex)).toEqual([0, 1, 1, 2]);
    expect(plain.map((layer) => layer.lookIndex)).toEqual([0, 1, 2]);
  });

  test("a cue cut at an inserted Scene Block gives both pieces its look number", () => {
    const doc = document({ lines: [LINE], preset });
    const block = {
      id: "44444444-4444-4444-8444-444444444444", schemaVersion: 1, anchorSec: 2.3, durationSec: 1,
      content: { kind: "color", color: "#111827" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null,
    };
    const layers = captions(editorDocumentSchema.parse({ ...doc, sceneBlocks: [block] }), null);
    expect(view(layers).map(({ text }) => text)).toEqual(["one two", "three", "three four", "five six"]);
    expect(layers.map((layer) => layer.cueIndex)).toEqual([0, 1, 2, 3]);
    expect(layers.map((layer) => layer.lookIndex)).toEqual([0, 1, 1, 2]);
  });
});

describe("a cue that ends before the next layout change that moves the caption", () => {
  test("holds its text until that change and no later", () => {
    // The cue ends at 2.1 s; the Split → Fill change is at 2.6 s; the next cue starts after it.
    const { evidence, pins } = twoScenes("split", 2.6);
    const line = timed([["one", 1.5, 1.8], ["two", 1.8, 2.1], ["three", 3, 3.3]]);
    const layers = captions(document({ lines: [line], pins, preset: { wordsPerCue: 2 } }), evidence);
    expect(view(layers)).toEqual([
      { text: "one two", y: SEAM_Y, from: 1.5, to: 2.1 },
      { text: "three", y: FILL_Y, from: 3, to: 3.3 },
    ]);
    expect(layers[0]!.holdUntilSec).toBe(2.6);
    expect(layers[1]!.holdUntilSec).toBeUndefined();
  });
});

describe("a caption before an inserted Scene Block", () => {
  const colourBlock = (anchorSec: number) => ({
    id: "55555555-5555-4555-8555-555555555555", schemaVersion: 1, anchorSec, durationSec: 1,
    content: { kind: "color", color: "#111827" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null,
  });

  test("the piece cut at the block holds its text no later than the block's start", () => {
    const doc = document({ lines: [words(1.3, ["one", "two", "three"])] });
    const layers = captions(editorDocumentSchema.parse({ ...doc, sceneBlocks: [colourBlock(2)] }), null);
    expect(view(layers).map(({ text, from, to }) => ({ text, from, to }))).toEqual([
      { text: "one two", from: 1.3, to: 2 },
      { text: "three", from: 3, to: 3.4 },
    ]);
    expect(layers[0]!.holdUntilSec).toBe(2);
    expect(layers[1]!.holdUntilSec).toBeUndefined();
  });

  test("an earlier hold from a layout change is kept", () => {
    const { evidence, pins } = twoScenes("split", 1.8);
    const doc = document({ lines: [words(1.3, ["one", "two", "three"])], pins });
    const layers = captions(editorDocumentSchema.parse({ ...doc, sceneBlocks: [colourBlock(2)] }), evidence);
    expect(layers[0]!.holdUntilSec).toBe(1.8);
  });
});
