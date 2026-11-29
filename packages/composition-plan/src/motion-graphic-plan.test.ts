import { describe, expect, test } from "bun:test";
import { captionPresetSchema, editorDocumentSchema, getCaptionPresetById, studioEditsSchema } from "@narriflow/validators";
import {
  captionSceneCutRanges,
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

type GraphicInput = { id: string; startSec: number; endSec: number; templateId?: string; hideCaptions?: boolean; fields?: Record<string, string> };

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
  preset?: Record<string, unknown>;
  textLayers?: readonly Record<string, unknown>[];
}) {
  const words = input.words ?? WORDS;
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 10,
    deletedRanges: [],
    brollUrl: null,
    captionPreset: captionPresetSchema.parse(input.preset ?? {}),
    transcriptSlice: [{
      index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: words[0]!.startSec, endSec: words.at(-1)!.endSec,
      text: words.map((word) => word.word).join(" "), confidence: 1, words,
    }],
    studioEdits: studioEditsSchema.parse({
      framing: { mode: "center" },
      textLayers: input.textLayers ?? [],
      motionGraphics: (input.graphics ?? []).map((graphic) => ({ templateId: TEMPLATE, ...graphic })),
    }),
    sceneBlocks: input.scenes ?? [],
  });
}

function plan(document: ReturnType<typeof makeDocument>, targets = [{ id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 }]) {
  const result = planClipComposition({
    document,
    captionLanguage: "en",
    source: { identity: "source:motion-graphics", kind: "video", width: 1920, height: 1080 },
    evidence: { automaticLayout: { state: "missing" } },
    assets: { backgroundImage: { state: "missing" }, music: {} },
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
});
