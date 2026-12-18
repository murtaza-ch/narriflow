import { describe, expect, test } from "bun:test";
import { captionPresetSchema, type ClipAspectRatio, editorDocumentSchema, LAYOUT_KINDS, type LayoutKind, studioEditsSchema, TITLE_POSITIONS } from "@narriflow/validators";
import { type CompositionTextVisualLayer, planClipComposition } from "./clip-composition-plan";
import { layoutEvidenceFixture } from "./layout-evidence.fixtures";

/**
 * In a Gameplay scene the cam/game seam is a floor for a title's top edge (ADR 0027, "Captions follow the layout"): the
 * plan gives a title `minTopY` when Gameplay scenes cover more than half of its range, decided once for its whole range,
 * and leaves its stored place alone. A title placed above the seam is drawn on it; one wholly below keeps its place.
 * Body layers, other layouts and other ratios get no floor. Painters draw `value` as given, so preview and export agree.
 */

const SOURCE = { identity: "source:title-seam", kind: "video" as const, width: 1920, height: 1080 };
const FACECAM = { x: 0.75, y: 0.7, w: 0.2, h: 0.25 };
const CAM = [{ cx: 0.85, cy: 0.82, h: 0.12 }];
const ONE = [{ cx: 0.5 }];
const TARGETS: Record<ClipAspectRatio, { width: number; height: number }> = {
  "9:16": { width: 1080, height: 1920 },
  "16:9": { width: 1920, height: 1080 },
  "1:1": { width: 1080, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
};

type Scene = { startSec: number; endSec: number; subjects: readonly { cx: number; cy?: number; h?: number }[]; facecam?: boolean };
type Layer = { role?: "title" | "body"; startSec?: number; endSec?: number; positionY?: number };

const gameplay = (startSec: number, endSec: number): Scene => ({ startSec, endSec, subjects: CAM, facecam: true });
const fill = (startSec: number, endSec: number): Scene => ({ startSec, endSec, subjects: ONE });

type Options = { readonly aspect?: ClipAspectRatio; readonly pin?: LayoutKind; readonly audio?: boolean; readonly paddingPct?: number };

function planTarget(scenes: readonly Scene[] | null, layers: readonly Layer[], options: Options = {}) {
  const aspect = options.aspect ?? "9:16";
  const document = editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 5,
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse({
      textLayers: layers.map((layer, index) => ({ id: `t${index}`, role: "title", text: "A title", startSec: 0, endSec: 5, ...layer })),
      ...(options.pin ? { layout: { scenes: [{ id: "pin", aspectRatio: aspect, startSec: 0, endSec: 5, layout: options.pin }] } } : {}),
      ...(options.paddingPct
        ? { background: { imageUrl: null, scenes: [{ id: "pad", aspectRatio: aspect, startSec: 0, endSec: 5, style: "blur", blur: 30, color: null, cornerPct: 0, paddingPct: options.paddingPct }] } }
        : {}),
    }),
    brollUrl: null,
    deletedRanges: [],
  });
  const source = options.audio ? { identity: SOURCE.identity, kind: "audio" as const, width: 0, height: 0 } : SOURCE;
  const result = planClipComposition({
    document,
    captionLanguage: "en",
    source,
    evidence: {
      layout: scenes
        ? layoutEvidenceFixture({ sourceIdentity: SOURCE.identity, document, scenes, facecam: FACECAM, contentMotion: "moving" })
        : null,
    },
    assets: { backgroundImage: { state: "missing" } },
    targets: [{ id: "target", aspectRatio: aspect, ...TARGETS[aspect] }],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  return result.plan.targets[0]!;
}

function textLayers(scenes: readonly Scene[] | null, layers: readonly Layer[], options: Options = {}): CompositionTextVisualLayer[] {
  return planTarget(scenes, layers, options).visualLayers.filter((layer): layer is CompositionTextVisualLayer => layer.kind === "text");
}

/** Each layer's `positionY` and its floor; the anchor is always the stored place. */
const places = (layers: readonly CompositionTextVisualLayer[]) =>
  layers.map((layer) => {
    expect(layer.anchor.yPct).toBe(layer.value.positionY);
    return [layer.value.positionY, layer.value.minTopY];
  });

describe("a title over a Gameplay majority keeps its place and gets the seam (30% of 1080 × 1920) as a floor", () => {
  test("Top, a brand template's Custom 19, and a Custom 40 below the seam", () => {
    expect(TITLE_POSITIONS.top).toBe(12);
    expect(places(textLayers([gameplay(0, 5)], [{}, { positionY: 19 }, { positionY: 40 }]))).toEqual([
      [12, 30],
      [19, 30],
      [40, 30],
    ]);
  });

  test("a Custom 19 over a padded Gameplay scene: the floor is the middle of the gap between the cam and the game", () => {
    const target = planTarget([gameplay(0, 5)], [{ positionY: 19 }], { paddingPct: 4 });
    expect(target.scenes[0]!.layout?.kind).toBe("gameplay");
    const tiles = target.scenes[0]!.layers.flatMap((layer) => (layer.kind === "source-video" ? [layer] : []));
    const cam = tiles.find((tile) => tile.tile.index === 0)!.destination;
    const game = tiles.find((tile) => tile.tile.index === 1)!.destination;
    expect(game.y).toBeGreaterThan(cam.y + cam.height);
    const [[positionY, minTopY]] = places(target.visualLayers.filter((layer): layer is CompositionTextVisualLayer => layer.kind === "text")) as [[number, number]];
    expect(positionY).toBe(19);
    expect(minTopY).toBeCloseTo(((cam.y + cam.height + game.y) / 2 / TARGETS["9:16"].height) * 100, 9);
    // The padding opens a gap on both sides of the unpadded seam, so its middle stays at 30%.
    expect(minTopY).toBeCloseTo(30, 9);
  });

  test("a title starting at 3 s inside a Gameplay scene", () => {
    expect(places(textLayers([fill(0, 2), gameplay(2, 5)], [{ startSec: 3 }]))).toEqual([[12, 30]]);
  });
});

describe("a majority of the title's own range decides, once", () => {
  test("Fill to 2 s, then Gameplay: Gameplay covers 3 of 5 s", () => {
    expect(places(textLayers([fill(0, 2), gameplay(2, 5)], [{}, { positionY: 19 }]))).toEqual([
      [12, 30],
      [19, 30],
    ]);
  });

  test("a minority: Gameplay to 2 s, then Fill", () => {
    expect(places(textLayers([gameplay(0, 2), fill(2, 5)], [{}, { positionY: 19 }]))).toEqual([
      [12, undefined],
      [19, undefined],
    ]);
  });

  test("a tie gets no floor; just over half does", () => {
    expect(places(textLayers([gameplay(0, 2.5), fill(2.5, 5)], [{ positionY: 19 }]))).toEqual([[19, undefined]]);
    expect(places(textLayers([gameplay(0, 2.6), fill(2.6, 5)], [{ positionY: 19 }]))).toEqual([[19, 30]]);
  });

  test("a 0.5 s Fill opening before Gameplay, and a 1 s Gameplay opening before Fill", () => {
    expect(places(textLayers([fill(0, 0.5), gameplay(0.5, 5)], [{}]))).toEqual([[12, 30]]);
    expect(places(textLayers([gameplay(0, 1), fill(1, 5)], [{}]))).toEqual([[12, undefined]]);
  });

  test("the title's range decides, not the clip's: a 0–2 s title over Gameplay to 1.5 s", () => {
    expect(places(textLayers([gameplay(0, 1.5), fill(1.5, 5)], [{ endSec: 2 }]))).toEqual([[12, 30]]);
  });

  test("Gameplay split around Fill, 3.2 of 5 s", () => {
    expect(places(textLayers([gameplay(0, 1.2), fill(1.2, 3), gameplay(3, 5)], [{}]))).toEqual([[12, 30]]);
  });
});

describe("no floor", () => {
  test("body layers", () => {
    expect(places(textLayers([gameplay(0, 5)], [{ role: "body" }, { role: "body", positionY: 19 }]))).toEqual([
      [12, undefined],
      [19, undefined],
    ]);
  });

  test("every other 9:16 layout", () => {
    for (const kind of LAYOUT_KINDS.filter((kind) => kind !== "gameplay")) {
      expect(places(textLayers([gameplay(0, 5)], [{}, { positionY: 19 }], { pin: kind }))).toEqual([
        [12, undefined],
        [19, undefined],
      ]);
    }
  });

  test("no layout evidence, and a source with no layout", () => {
    expect(places(textLayers(null, [{}]))).toEqual([[12, undefined]]);
    expect(places(textLayers([gameplay(0, 5)], [{}], { audio: true }))).toEqual([[12, undefined]]);
  });

  test("other ratios", () => {
    for (const aspect of ["16:9", "1:1", "4:5"] as const) {
      expect(places(textLayers([gameplay(0, 5)], [{}, { positionY: 19 }], { aspect }))).toEqual([
        [12, undefined],
        [19, undefined],
      ]);
    }
  });
});
