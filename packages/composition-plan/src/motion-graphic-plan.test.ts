import { describe, expect, test } from "bun:test";
import { captionPresetSchema, editorDocumentSchema, getCaptionPresetById, studioEditsSchema } from "@narriflow/validators";
import {
  captionSceneCutRanges,
  captionWordSegmentEnd,
  deriveCaptionCues,
  insertedSceneRanges,
  planClipComposition,
  type CompositionCaptionVisualLayer,
  type CompositionMotionGraphicVisualLayer,
} from "./clip-composition-plan";

/** Motion Graphics in the plan (spec 2.4): the layer, one span across inserted scenes, and Hide captions. */

const TEMPLATE = "big-number-classic";

/** Ten back-to-back words, word `i` spoken over [i, i + 1) s, so each word's midpoint is i + 0.5 as drawn. */
const WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"].map((word, index) => ({
  word,
  startSec: index,
  endSec: index + 1,
  confidence: 1,
}));

type GraphicInput = { id: string; startSec: number; endSec: number; templateId?: string; hideCaptions?: boolean; fields?: Record<string, string>; images?: Record<string, { kind: "visual_asset"; id: string; fingerprint: string }> };

let sceneIds = 0;
function scene(anchorSec: number, durationSec: number) {
  sceneIds += 1;
  return {
    schemaVersion: 1,
    id: `8ab9d330-688f-4574-932c-${String(sceneIds).padStart(12, "0")}`,
    anchorSec,
    durationSec,
    content: { kind: "color", color: "#000000" },
    motion: { entrance: "none", exit: "none" },
    templateSnapshot: null,
  };
}

function makeDocument(input: {
  graphics?: readonly GraphicInput[];
  scenes?: readonly ReturnType<typeof scene>[];
  words?: readonly (typeof WORDS)[number][];
  /** Several utterances, in place of `words`. */
  utterances?: readonly (readonly (typeof WORDS)[number][])[];
  preset?: Record<string, unknown>;
  textLayers?: readonly Record<string, unknown>[];
  emojis?: Record<string, { id: string }>;
}) {
  const utterances = input.utterances ?? [input.words ?? WORDS];
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 10,
    deletedRanges: [],
    brollUrl: null,
    captionPreset: captionPresetSchema.parse(input.preset ?? {}),
    transcriptSlice: utterances.map((words, index) => ({
      index, speaker: 0, speakerLabel: "Speaker 1", startSec: words[0]!.startSec, endSec: words.at(-1)!.endSec,
      text: words.map((word) => word.word).join(" "), confidence: 1, words,
    })),
    studioEdits: studioEditsSchema.parse({
      framing: { mode: "center" },
      ...(input.emojis ? { captionEmojis: input.emojis } : {}),
      textLayers: input.textLayers ?? [],
      motionGraphics: (input.graphics ?? []).map((graphic) => ({ templateId: TEMPLATE, ...graphic })),
    }),
    sceneBlocks: input.scenes ?? [],
  });
}

function plan(
  document: ReturnType<typeof makeDocument>,
  targets = [{ id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 }],
  motionGraphicImages?: Parameters<typeof planClipComposition>[0]["assets"]["motionGraphicImages"],
) {
  const result = planClipComposition({
    document,
    captionLanguage: "en",
    source: { identity: "source:motion-graphics", kind: "video", width: 1920, height: 1080 },
    evidence: { automaticLayout: { state: "missing" } },
    assets: { backgroundImage: { state: "missing" }, music: {}, ...(motionGraphicImages ? { motionGraphicImages } : {}) },
    capabilities: { automaticSpeakerLayout: false, automaticSpeakerEngineVersion: "shot-layout-v1" },
    targets,
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  return result.plan;
}

function graphicsOf(target: ReturnType<typeof plan>["targets"][number]) {
  return target.visualLayers.filter((layer): layer is CompositionMotionGraphicVisualLayer => layer.kind === "motion_graphic");
}

function captionsOf(target: ReturnType<typeof plan>["targets"][number]) {
  return target.visualLayers.filter((layer): layer is CompositionCaptionVisualLayer => layer.kind === "caption");
}

/** Every caption word as drawn: text and its window. */
function drawnWords(target: ReturnType<typeof plan>["targets"][number]) {
  return captionsOf(target).flatMap((layer) => layer.words.map((word) => ({ text: word.text.toLowerCase(), startSec: word.startSec, endSec: word.endSec })));
}

describe("Motion Graphic layer", () => {
  test("a graphic becomes one z 35 layer per target, clamped to the edited timeline; empty ranges are skipped", () => {
    const result = plan(
      makeDocument({
        graphics: [
          { id: "inside", startSec: 1, endSec: 3, fields: { value: "42" } },
          { id: "past-end", startSec: 8, endSec: 14 },
          { id: "after-end", startSec: 11, endSec: 13 },
        ],
      }),
      [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
        { id: "square", aspectRatio: "1:1", width: 1080, height: 1080 },
      ],
    );
    for (const target of result.targets) {
      const graphics = graphicsOf(target);
      expect(graphics.map((layer) => layer.value.id)).toEqual(["inside", "past-end"]);
      expect(graphics[0]!.id).toBe(`layer:motion-graphic:inside:${target.id}`);
      expect(graphics[0]!.activeRange).toEqual({ startSec: 1, endSec: 3 });
      expect(graphics[0]!.value).toMatchObject({ templateId: TEMPLATE, startSec: 1, endSec: 3, fields: { value: "42" }, scale: 1, hideCaptions: false });
      expect(graphics[1]!.activeRange).toEqual({ startSec: 8, endSec: 10 });
      expect(graphics[1]!.value).toMatchObject({ startSec: 8, endSec: 10 });
      expect(graphics[0]!.destination).toEqual({ x: 0, y: 0, width: target.canvas.width, height: target.canvas.height });
      expect(target.captionHiddenRanges).toEqual([]);
    }
    expect(result.notices).toEqual([]);
  });

  test("it sits above Text Layers and below captions", () => {
    const target = plan(makeDocument({
      graphics: [{ id: "g", startSec: 1, endSec: 3 }],
      textLayers: [{ id: "t", text: "Title", startSec: 0, endSec: 4, positionX: 50, positionY: 20 }],
    })).targets[0]!;
    const z = (kind: string) => target.visualLayers.find((layer) => layer.kind === kind)!.zIndex;
    expect(z("text")).toBe(30);
    expect(z("motion_graphic")).toBe(35);
    expect(z("caption")).toBe(40);
    expect(target.visualLayers.map((layer) => layer.kind).filter((kind, at, kinds) => kinds.indexOf(kind) === at)).toEqual(["text", "motion_graphic", "caption"]);
  });

  test("an unknown template is skipped with a motion_graphic_unknown_template notice per target", () => {
    const result = plan(
      makeDocument({
        graphics: [
          { id: "gone", templateId: "retired-template", startSec: 1, endSec: 3, hideCaptions: true },
          { id: "gone-and-empty", templateId: "retired-template", startSec: 12, endSec: 14 },
          { id: "kept", startSec: 4, endSec: 5 },
        ],
      }),
      [
        { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
        { id: "wide", aspectRatio: "16:9", width: 1920, height: 1080 },
      ],
    );
    expect(result.targets.map((target) => graphicsOf(target).map((layer) => layer.value.id))).toEqual([["kept"], ["kept"]]);
    expect(result.notices).toEqual([
      { code: "motion_graphic_unknown_template", fidelity: "degraded", targetId: "vertical", sceneId: null, effectiveFallback: "center", userActionPossible: true, assetId: "gone" },
      { code: "motion_graphic_unknown_template", fidelity: "degraded", targetId: "wide", sceneId: null, effectiveFallback: "center", userActionPossible: true, assetId: "gone" },
    ]);
    expect(result.fidelity).toBe("degraded");
    // A skipped graphic hides nothing.
    expect(result.targets[0]!.captionHiddenRanges).toEqual([]);
  });

  test("an image upload is drawn only when available; otherwise the slot's placeholder, with a notice", () => {
    const avatar = { kind: "visual_asset" as const, id: "00000000-0000-4000-8000-000000000001", fingerprint: "ab".repeat(32) };
    const other = { kind: "visual_asset" as const, id: "00000000-0000-4000-8000-000000000002", fingerprint: "cd".repeat(32) };
    const document = makeDocument({
      graphics: [
        { id: "shown", templateId: "reply-to-comment-classic", startSec: 1, endSec: 3, images: { avatar } },
        { id: "lost", templateId: "reply-to-comment-classic", startSec: 4, endSec: 6, images: { avatar: other } },
      ],
    });
    const available = { [`${avatar.id}:${avatar.fingerprint}`]: { state: "available" as const, ref: `visual_asset:${avatar.id}` } };
    const result = plan(document, undefined, { ...available, [`${other.id}:${other.fingerprint}`]: { state: "failed" } });
    expect(graphicsOf(result.targets[0]!).map((layer) => [layer.value.id, layer.value.images])).toEqual([["shown", { avatar }], ["lost", {}]]);
    expect(result.notices).toEqual([
      { code: "motion_graphic_image_unavailable", fidelity: "degraded", targetId: "vertical", sceneId: null, effectiveFallback: "center", userActionPossible: true, assetId: other.id },
    ]);
    // An upload the renderer was not told about counts as missing; one still loading is pending.
    expect(graphicsOf(plan(document).targets[0]!).every((layer) => Object.keys(layer.value.images).length === 0)).toBe(true);
    const pending = plan(document, undefined, { ...available, [`${other.id}:${other.fingerprint}`]: { state: "pending" } });
    expect(pending.notices.map((notice) => [notice.code, notice.fidelity])).toEqual([["motion_graphic_image_pending", "pending"]]);
  });

  test("the plan fingerprints change when a graphic changes", () => {
    const base = plan(makeDocument({ graphics: [{ id: "g", startSec: 1, endSec: 3 }] }));
    const moved = plan(makeDocument({ graphics: [{ id: "g", startSec: 1.5, endSec: 3 }] }));
    const edited = plan(makeDocument({ graphics: [{ id: "g", startSec: 1, endSec: 3, fields: { value: "7" } }] }));
    const none = plan(makeDocument({}));
    const fingerprints = [base, moved, edited, none];
    expect(new Set(fingerprints.map((result) => result.inputFingerprint)).size).toBe(4);
    expect(new Set(fingerprints.map((result) => result.fingerprint)).size).toBe(4);
    expect(plan(makeDocument({ graphics: [{ id: "g", startSec: 1, endSec: 3 }] })).fingerprint).toBe(base.fingerprint);
  });
});

describe("Motion Graphics across inserted Scene Blocks", () => {
  test("one inserted scene inside the graphic: one layer spanning it, on the composition clock", () => {
    const target = plan(makeDocument({ graphics: [{ id: "g", startSec: 2, endSec: 6 }], scenes: [scene(4, 2)] })).targets[0]!;
    const graphics = graphicsOf(target);
    expect(graphics).toHaveLength(1);
    expect(graphics[0]!.id).toBe("layer:motion-graphic:g:vertical");
    expect(graphics[0]!.activeRange).toEqual({ startSec: 2, endSec: 8 });
    expect(insertedSceneRanges(target)).toEqual([{ startSec: 4, endSec: 6 }]);
    // The stored value keeps its edited times; painters build over `activeRange`.
    expect(graphics[0]!.value).toMatchObject({ startSec: 2, endSec: 6 });
  });

  test("two inserted scenes inside the graphic: still one layer", () => {
    const target = plan(makeDocument({ graphics: [{ id: "g", startSec: 2, endSec: 6 }], scenes: [scene(3, 1), scene(5, 1.5)] })).targets[0]!;
    const graphics = graphicsOf(target);
    expect(graphics).toHaveLength(1);
    // Anchors are on the composition clock: the second scene's 5 s is 4 s of edited time, after the first scene's 1 s.
    expect(graphics[0]!.activeRange).toEqual({ startSec: 2, endSec: 8.5 });
    expect(insertedSceneRanges(target)).toEqual([{ startSec: 3, endSec: 4 }, { startSec: 5, endSec: 6.5 }]);
  });

  test("a scene before the graphic shifts it; one at either edge stays outside it", () => {
    const before = plan(makeDocument({ graphics: [{ id: "g", startSec: 4, endSec: 6 }], scenes: [scene(1, 2)] })).targets[0]!;
    expect(graphicsOf(before)[0]!.activeRange).toEqual({ startSec: 6, endSec: 8 });
    const atStart = plan(makeDocument({ graphics: [{ id: "g", startSec: 4, endSec: 6 }], scenes: [scene(4, 1)] })).targets[0]!;
    expect(graphicsOf(atStart)[0]!.activeRange).toEqual({ startSec: 5, endSec: 7 });
    const atEnd = plan(makeDocument({ graphics: [{ id: "g", startSec: 4, endSec: 6 }], scenes: [scene(6, 1)] })).targets[0]!;
    expect(graphicsOf(atEnd)[0]!.activeRange).toEqual({ startSec: 4, endSec: 6 });
  });
});

describe("Hide captions", () => {
  const hiddenOf = (graphics: GraphicInput[]) => plan(makeDocument({ graphics: graphics.map((graphic) => ({ hideCaptions: true, ...graphic })) })).targets[0]!.captionHiddenRanges;

  test("hidden ranges are the union of the hiding graphics' spans", () => {
    expect(hiddenOf([{ id: "a", startSec: 2, endSec: 4 }, { id: "b", startSec: 3, endSec: 5 }])).toEqual([{ startSec: 2, endSec: 5 }]);
    expect(hiddenOf([{ id: "a", startSec: 2, endSec: 4 }, { id: "b", startSec: 4, endSec: 6 }])).toEqual([{ startSec: 2, endSec: 6 }]);
    expect(hiddenOf([{ id: "late", startSec: 8, endSec: 12 }, { id: "early", startSec: 0, endSec: 2 }])).toEqual([{ startSec: 0, endSec: 2 }, { startSec: 8, endSec: 10 }]);
    expect(hiddenOf([{ id: "inner", startSec: 3, endSec: 4 }, { id: "outer", startSec: 2, endSec: 6 }])).toEqual([{ startSec: 2, endSec: 6 }]);
    // Only graphics with Hide captions count.
    expect(hiddenOf([{ id: "a", startSec: 2, endSec: 4 }, { id: "b", startSec: 6, endSec: 8, hideCaptions: false }])).toEqual([{ startSec: 2, endSec: 4 }]);
  });

  test("no caption word is drawn inside a hidden range, and words outside it all are", () => {
    const target = plan(makeDocument({ graphics: [{ id: "g", startSec: 3, endSec: 6, hideCaptions: true }] })).targets[0]!;
    const words = drawnWords(target);
    for (const word of words) expect(word.endSec <= 3 + 1e-9 || word.startSec >= 6 - 1e-9).toBe(true);
    expect(words.map((word) => word.text)).toEqual(["one", "two", "three", "seven", "eight", "nine", "ten"]);
    for (const layer of captionsOf(target)) {
      expect(layer.activeRange.endSec <= 3 + 1e-9 || layer.activeRange.startSec >= 6 - 1e-9).toBe(true);
    }
    // Cue indices stay unique and in order after the cut.
    expect(captionsOf(target).map((layer) => layer.cueIndex)).toEqual(captionsOf(target).map((_, index) => index));
  });

  test("a word straddling a boundary is kept when its midpoint is outside, cut to its outside part", () => {
    // "three" is drawn over 2–3 (midpoint 2.5); "seven" over 6–7 (midpoint 6.5).
    const keptBoth = drawnWords(plan(makeDocument({ graphics: [{ id: "g", startSec: 2.6, endSec: 6.4, hideCaptions: true }] })).targets[0]!);
    expect(keptBoth.find((word) => word.text === "three")).toEqual({ text: "three", startSec: 2, endSec: 2.6 });
    expect(keptBoth.find((word) => word.text === "seven")).toEqual({ text: "seven", startSec: 6.4, endSec: 7 });
    // Midpoint inside: dropped whole.
    const droppedBoth = drawnWords(plan(makeDocument({ graphics: [{ id: "g", startSec: 2.4, endSec: 6.6, hideCaptions: true }] })).targets[0]!);
    expect(droppedBoth.map((word) => word.text)).not.toContain("three");
    expect(droppedBoth.map((word) => word.text)).not.toContain("seven");
    // Midpoint exactly on the range's start is inside (start inclusive); on its end is outside (end exclusive).
    const onEdges = drawnWords(plan(makeDocument({ graphics: [{ id: "g", startSec: 2.5, endSec: 6.5, hideCaptions: true }] })).targets[0]!);
    expect(onEdges.map((word) => word.text)).not.toContain("three");
    expect(onEdges.find((word) => word.text === "seven")).toEqual({ text: "seven", startSec: 6.5, endSec: 7 });
  });

  test("at the clip edges: a graphic from 0 hides the first words, one to the end hides the last", () => {
    const target = plan(makeDocument({ graphics: [{ id: "a", startSec: 0, endSec: 1.5, hideCaptions: true }, { id: "b", startSec: 8.5, endSec: 10, hideCaptions: true }] })).targets[0]!;
    expect(target.captionHiddenRanges).toEqual([{ startSec: 0, endSec: 1.5 }, { startSec: 8.5, endSec: 10 }]);
    expect(drawnWords(target).map((word) => word.text)).toEqual(["two", "three", "four", "five", "six", "seven", "eight"]);
  });

  test("a Dynamic Style cue keeps its block parallel to the words it still shows", () => {
    const target = plan(makeDocument({ preset: getCaptionPresetById("headline")!.preset, graphics: [{ id: "g", startSec: 2.5, endSec: 4.5, hideCaptions: true }] })).targets[0]!;
    for (const layer of captionsOf(target)) {
      expect(layer.block).toBeDefined();
      expect(layer.block!.texts).toHaveLength(layer.words.length);
      expect(layer.block!.roles).toHaveLength(layer.words.length);
      expect(layer.block!.rows.flat().sort((a, b) => a - b)).toEqual(layer.words.map((_, index) => index));
    }
    expect(drawnWords(target).map((word) => word.text)).not.toContain("four");
  });

  test("subtitles keep every word", () => {
    const hidden = makeDocument({ graphics: [{ id: "g", startSec: 2.5, endSec: 6.5, hideCaptions: true }] });
    const shown = makeDocument({});
    expect(deriveCaptionCues(hidden)).toEqual(deriveCaptionCues(shown));
    expect(deriveCaptionCues(hidden).map((cue) => cue.text).join(" ").toLowerCase()).toContain("four five six");
  });

  test("across an inserted scene: the hidden range is the graphic's whole span, and scene pieces cut at scenes and hidden ranges", () => {
    const target = plan(makeDocument({ graphics: [{ id: "g", startSec: 2, endSec: 5, hideCaptions: true }], scenes: [scene(3, 2), scene(8, 1)] })).targets[0]!;
    expect(target.captionHiddenRanges).toEqual([{ startSec: 2, endSec: 7 }]);
    expect(insertedSceneRanges(target)).toEqual([{ startSec: 3, endSec: 5 }, { startSec: 8, endSec: 9 }]);
    expect(captionSceneCutRanges(target)).toEqual([{ startSec: 2, endSec: 7 }, { startSec: 8, endSec: 9 }]);
    for (const word of drawnWords(target)) expect(word.endSec <= 2 + 1e-9 || word.startSec >= 7 - 1e-9).toBe(true);
    // "three" (2–3) and "four", "five" (3–5 edited, 5–7 on the clock) are hidden; "six" resumes at 7.
    expect(drawnWords(target).map((word) => word.text)).toEqual(["one", "two", "six", "seven", "eight", "nine", "ten"]);
  });

  test("without hiding graphics the captions are untouched", () => {
    const plain = plan(makeDocument({}));
    const shown = plan(makeDocument({ graphics: [{ id: "g", startSec: 2.5, endSec: 6.5 }] }));
    expect(captionsOf(shown.targets[0]!)).toEqual(captionsOf(plain.targets[0]!));
    expect(captionSceneCutRanges(shown.targets[0]!)).toEqual([]);
  });

  /** Each cue as drawn: its window, its words with theirs, and its emojis. */
  const cuesOf = (target: ReturnType<typeof plan>["targets"][number]) => captionsOf(target).map((layer) => ({
    range: [layer.activeRange.startSec, layer.activeRange.endSec],
    words: layer.words.map((word) => `${word.text.toLowerCase()} ${word.startSec}-${word.endSec}`),
    emojis: layer.emojis.map((emoji) => ({ id: emoji.id, atSec: emoji.atSec, order: emoji.order })),
  }));
  const word = (text: string, startSec: number, endSec: number) => ({ word: text, startSec, endSec, confidence: 1 });
  const FOUR = [word("one", 0, 1), word("two", 1, 2), word("three", 2, 3), word("four", 3, 4)];
  const emojiPreset = { textTransform: "none", wordsPerCue: 4, emojis: true };

  test("a kept word keeps its emoji, moved to the word's kept start (review 03, finding 1)", () => {
    const target = plan(makeDocument({ words: FOUR, preset: emojiPreset, emojis: { "2000": { id: "rocket" }, "3000": { id: "fire" } }, graphics: [{ id: "g", startSec: 1.6, endSec: 2.4, hideCaptions: true }] })).targets[0]!;
    // "three" (2–3, midpoint 2.5) is kept from 2.4, and its rocket with it.
    expect(cuesOf(target)).toEqual([
      { range: [0, 1.6], words: ["one 0-1", "two 1-1.6"], emojis: [] },
      { range: [2.4, 4], words: ["three 2.4-3", "four 3-4"], emojis: [{ id: "rocket", atSec: 2.4, order: 0 }, { id: "fire", atSec: 3, order: 1 }] },
    ]);
  });

  test("a dropped word drops its emoji; no emoji moves onto the cue before (review 03, finding 1)", () => {
    const target = plan(makeDocument({ words: FOUR, preset: emojiPreset, emojis: { "2000": { id: "rocket" }, "3000": { id: "fire" } }, graphics: [{ id: "g", startSec: 2.4, endSec: 2.6, hideCaptions: true }] })).targets[0]!;
    expect(cuesOf(target)).toEqual([
      { range: [0, 2.4], words: ["one 0-1", "two 1-2"], emojis: [] },
      { range: [2.6, 4], words: ["four 3-4"], emojis: [{ id: "fire", atSec: 3, order: 0 }] },
    ]);
  });

  test("an emoji on words sharing a Word Key goes with the word drawn at its time", () => {
    // "three" and "four" both start at 2 s. The plan pads the zero-length "three" to 1.95–2.05 and anchors the rocket
    // there; "three" is drawn 1.95–2 (midpoint 1.975), "four" 2–3 (midpoint 2.5).
    const TIED = [word("one", 0, 1), word("two", 1, 2), word("three", 2, 2), word("four", 2, 3), word("five", 3, 4)];
    const tiedPlan = (startSec: number, endSec: number) => cuesOf(plan(makeDocument({ words: TIED, preset: { ...emojiPreset, wordsPerCue: 5 }, emojis: { "2000": { id: "rocket" } }, graphics: [{ id: "g", startSec, endSec, hideCaptions: true }] })).targets[0]!);
    // "four" hidden, "three" kept: the rocket stays with "three".
    expect(tiedPlan(2.2, 2.8)).toEqual([
      { range: [0, 2.2], words: ["one 0-1", "two 1-2", "three 1.95-2.05"], emojis: [{ id: "rocket", atSec: 1.95, order: 0 }] },
      { range: [2.8, 4], words: ["five 3-4"], emojis: [] },
    ]);
    // "three" hidden: its rocket goes too, though its own time (1.95) is before the hidden range.
    expect(tiedPlan(1.96, 2.1)).toEqual([
      { range: [0, 1.96], words: ["one 0-1", "two 1-1.96"], emojis: [] },
      { range: [2.1, 4], words: ["four 2.1-3", "five 3-4"], emojis: [] },
    ]);
    // "three" kept from 1.97, its rocket's time hidden: the rocket moves to the word's kept start.
    expect(tiedPlan(1.9, 1.97)).toEqual([
      { range: [0, 1.9], words: ["one 0-1", "two 1-1.9"], emojis: [] },
      { range: [1.97, 4], words: ["three 1.97-2.05", "four 2-3", "five 3-4"], emojis: [{ id: "rocket", atSec: 1.97, order: 0 }] },
    ]);
  });

  test("membership reads the word as drawn, bounded by its cue, not its stored end (review 03, finding 2)", () => {
    const utterances = [[word("Yeah", 3, 3)], [word("That", 3, 3), word("it", 3.1, 3.4)]];
    const shown = cuesOf(plan(makeDocument({ utterances, preset: { textTransform: "none", wordsPerCue: 1 } })).targets[0]!);
    const hidden = cuesOf(plan(makeDocument({ utterances, preset: { textTransform: "none", wordsPerCue: 1 }, graphics: [{ id: "g", startSec: 2.99, endSec: 3.01, hideCaptions: true }] })).targets[0]!);
    // "Yeah" is drawn over its cue, which ends before 3 (its stored end runs on to 3.1): its midpoint is before 2.99.
    const yeah = shown.find((cue) => cue.words[0]!.startsWith("yeah"))!;
    expect(yeah.range[1]).toBeLessThanOrEqual(3);
    const keptYeah = hidden.find((cue) => cue.words[0]?.startsWith("yeah"));
    expect(keptYeah).toBeDefined();
    expect(keptYeah!.range).toEqual([yeah.range[0]!, 2.99]);
    for (const cue of hidden) expect(cue.range[1]! <= 2.99 + 1e-9 || cue.range[0]! >= 3.01 - 1e-9).toBe(true);
  });

  test("a zero-length last word is judged by its padded, cue-bounded window", () => {
    // The plan pads "pop" to 1.95–2.1 and the cue ends at 2: drawn 1.95–2, midpoint 1.975.
    const words = [word("one", 0, 1), word("two", 1, 2), word("pop", 2, 2)];
    const wordsOf = (startSec: number) => cuesOf(plan(makeDocument({ words, preset: { textTransform: "none", wordsPerCue: 3 }, graphics: [{ id: "g", startSec, endSec: 3, hideCaptions: true }] })).targets[0]!).flatMap((cue) => cue.words);
    expect(wordsOf(1.98)).toEqual(["one 0-1", "two 1-1.98", "pop 1.95-1.98"]);
    expect(wordsOf(1.97)).toEqual(["one 0-1", "two 1-1.97"]);
  });

  test("sweep: tied utterances, zero-length words and a merged cue keep exactly the words whose drawn midpoint is outside", () => {
    const cases = [
      // Two speakers tied on one instant, one word zero-length.
      { utterances: [[word("alpha", 0, 0.6), word("beta", 0.6, 1.2)], [word("gamma", 1.2, 1.2), word("delta", 1.2, 1.9), word("eps", 1.9, 2.4)]], wordsPerCue: 2 },
      // One word a cue, the reviewer's tie.
      { utterances: [[word("yeah", 3, 3)], [word("that", 3, 3), word("it", 3.1, 3.4)]], wordsPerCue: 1 },
      // A hand-merged cue of five words.
      { utterances: [[word("one", 0, 0.5), word("two", 0.5, 1), word("three", 1, 1), word("four", 1, 1.6), word("five", 1.6, 2.2)]], wordsPerCue: 2, captionMerges: { "0": "1600" } },
    ];
    for (const entry of cases) {
      const doc = (graphics: GraphicInput[]) => {
        const base = makeDocument({ utterances: entry.utterances, preset: { textTransform: "none", wordsPerCue: entry.wordsPerCue }, graphics });
        return entry.captionMerges ? { ...base, studioEdits: { ...base.studioEdits, captionMerges: entry.captionMerges } } : base;
      };
      const shown = captionsOf(plan(doc([])).targets[0]!);
      if (entry.captionMerges) expect(shown.map((layer) => layer.words.length)).toEqual([5]);
      // Each word's drawn midpoint in the plain plan: from its start to its segment end, bounded by its cue.
      const midpoints = new Map(shown.flatMap((layer) => layer.words.map((w, at) => {
        const end = Math.max(w.startSec, captionWordSegmentEnd(layer.words, at, layer.activeRange.endSec));
        return [w.text.toLowerCase(), (w.startSec + end) / 2] as const;
      })));
      const lo = Math.min(...shown.map((layer) => layer.activeRange.startSec));
      const hi = Math.max(...shown.map((layer) => layer.activeRange.endSec));
      for (let from = lo; from < hi; from += 0.07) {
        for (const length of [0.02, 0.15, 0.5]) {
          const range = { startSec: Math.round(from * 1000) / 1000, endSec: Math.round((from + length) * 1000) / 1000 };
          const target = plan(doc([{ id: "g", ...range, hideCaptions: true }])).targets[0]!;
          const kept = captionsOf(target).flatMap((layer) => layer.words.map((w) => w.text.toLowerCase()));
          const expected = [...midpoints].flatMap(([text, mid]) => (mid >= range.startSec && mid < range.endSec ? [] : [text]));
          expect([range, kept]).toEqual([range, expected]);
          for (const layer of captionsOf(target)) {
            expect([range, layer.activeRange, layer.activeRange.endSec <= range.startSec + 1e-9 || layer.activeRange.startSec >= range.endSec - 1e-9]).toEqual([range, layer.activeRange, true]);
            // As drawn: a stored end may run past the cue, which bounds it.
            layer.words.forEach((w, at) => {
              const drawnEnd = Math.max(w.startSec, captionWordSegmentEnd(layer.words, at, layer.activeRange.endSec));
              expect([range, w.text, drawnEnd <= range.startSec + 1e-9 || w.startSec >= range.endSec - 1e-9]).toEqual([range, w.text, true]);
            });
          }
        }
      }
    }
  });
});
