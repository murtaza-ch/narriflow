import { describe, expect, test } from "bun:test";
import {
  compositionBackgroundBlurSigmaPx,
  planClipComposition,
  type CompositionBackgroundFill,
  type CompositionLayer,
  type CompositionRect,
  type CompositionSourceVideoLayer,
  type CompositionTargetPlan,
} from "@narriflow/composition-plan";
import { captionPresetSchema, editorDocumentSchema, studioEditsSchema } from "@narriflow/validators";
import {
  coverUvRect,
  footageDrawList,
  footageUsesVideo,
  parseFootageColor,
  sameFootageDrawList,
  type FootageSource,
} from "./footage-layers";

const CANVAS = { width: 1080, height: 1920, divisibleBy: 2 as const };
const SOURCE = { width: 1920, height: 1080 };

function tile(
  index: number,
  destination: CompositionRect,
  sourceCrop: CompositionRect,
  extra: Partial<CompositionSourceVideoLayer> = {},
): CompositionSourceVideoLayer {
  return {
    id: `tile:${index}`,
    kind: "source-video",
    sourceRef: "source:1",
    sourceCrop,
    destination,
    fit: "cover",
    opacity: 1,
    zIndex: 1 + index,
    tile: { index, subjectId: null, manualCrop: false },
    ...extra,
  };
}

function background(fill: CompositionBackgroundFill): CompositionLayer {
  return {
    id: "background",
    kind: "background",
    fill,
    destination: { x: 0, y: 0, width: CANVAS.width, height: CANVAS.height },
    fit: "cover",
    rotationDeg: 0,
    opacity: 1,
    zIndex: 0,
  };
}

function source(
  scenes: ReadonlyArray<{ startSec: number; endSec: number; layers: readonly CompositionLayer[] }>,
  backgroundImageUrl: string | null = null,
): FootageSource {
  return {
    target: {
      canvas: CANVAS,
      scenes: scenes.map((scene, index) => ({ id: `scene:${index}`, ...scene })) as unknown as CompositionTargetPlan["scenes"],
    },
    editedDurationSec: scenes.at(-1)!.endSec,
    sourceDims: SOURCE,
    backgroundImageUrl,
  };
}

/** Fit: the whole 16:9 frame letterboxed across the 9:16 canvas. */
const FIT_TILE = tile(0, { x: 0, y: 656, width: 1080, height: 608 }, { x: 0, y: 0, width: 1920, height: 1080 });

describe("footage draw list", () => {
  test("Fill: the planner's one tile, its crop as source fractions, nothing behind it", () => {
    const result = planClipComposition({
      document: editorDocumentSchema.parse({
        version: 1,
        clipStartSec: 0,
        clipEndSec: 6,
        captionPreset: captionPresetSchema.parse({}),
        transcriptSlice: [],
        studioEdits: studioEditsSchema.parse({}),
        brollUrl: null,
        deletedRanges: [],
      }),
      source: { identity: "preview:key-1", kind: "video", width: 1920, height: 1080 },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" } },
      targets: [{ id: "9:16", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });
    if (result.status === "invalid") throw new Error(result.error.code);
    const { plan } = result;
    const target = plan.targets[0]!;
    const layer = target.scenes[0]!.layers.find((candidate) => candidate.kind === "source-video")!;
    if (layer.kind !== "source-video") throw new Error("expected source layer");
    const list = footageDrawList(
      { target, editedDurationSec: plan.editedDurationSec, sourceDims: plan.source, backgroundImageUrl: null },
      1,
    );
    expect(list.canvas).toEqual({ width: 1080, height: 1920 });
    expect(list.tiles).toEqual([
      {
        id: layer.id,
        destination: layer.destination,
        sourceUv: {
          x: layer.sourceCrop.x / 1920,
          y: layer.sourceCrop.y / 1080,
          width: layer.sourceCrop.width / 1920,
          height: layer.sourceCrop.height / 1080,
        },
        radiusPx: 0,
        opacity: 1,
      },
    ]);
    // A centred Fill crop of a 16:9 source into 9:16 keeps the full height and the canvas's aspect.
    const uv = list.tiles[0]!.sourceUv;
    expect(uv.height).toBe(1);
    expect((uv.width * 1920) / (uv.height * 1080)).toBeCloseTo(1080 / 1920, 2);
    expect(footageUsesVideo(list)).toBe(true);
  });

  test("Fit over a colour: the colour fills the canvas behind the letterboxed frame", () => {
    const list = footageDrawList(source([{ startSec: 0, endSec: 5, layers: [background({ kind: "color", color: "#1D4ED8" }), FIT_TILE] }]), 2);
    expect(list.background).toEqual({
      kind: "color",
      destination: { x: 0, y: 0, width: 1080, height: 1920 },
      color: [0x1d / 255, 0x4e / 255, 0xd8 / 255, 1],
    });
    expect(list.tiles).toHaveLength(1);
    expect(list.tiles[0]!.destination).toEqual({ x: 0, y: 656, width: 1080, height: 608 });
    expect(list.tiles[0]!.sourceUv).toEqual({ x: 0, y: 0, width: 1, height: 1 });
  });

  test("Fit over the image: the clip's image over its fallback colour, or the colour while there is no URL", () => {
    const layers = [background({ kind: "image", ref: "background:abc", fallbackColor: "#112233" }), FIT_TILE];
    expect(footageDrawList(source([{ startSec: 0, endSec: 5, layers }], "https://cdn.test/bg.png"), 0).background).toEqual({
      kind: "image",
      destination: { x: 0, y: 0, width: 1080, height: 1920 },
      url: "https://cdn.test/bg.png",
      fallbackColor: [0x11 / 255, 0x22 / 255, 0x33 / 255, 1],
    });
    expect(footageDrawList(source([{ startSec: 0, endSec: 5, layers }]), 0).background).toEqual({
      kind: "color",
      destination: { x: 0, y: 0, width: 1080, height: 1920 },
      color: [0x11 / 255, 0x22 / 255, 0x33 / 255, 1],
    });
  });

  test("Fit over the blurred frame: the plan's sigma, and the cover window the export crops", () => {
    const sigmaPx = compositionBackgroundBlurSigmaPx(30, CANVAS);
    const list = footageDrawList(source([{ startSec: 0, endSec: 5, layers: [background({ kind: "blur", sigmaPx }), FIT_TILE] }]), 1);
    expect(list.background).toEqual({
      kind: "blur",
      destination: { x: 0, y: 0, width: 1080, height: 1920 },
      sourceUv: coverUvRect(SOURCE, CANVAS),
      sigmaPx: 49,
    });
    expect(footageUsesVideo({ ...list, tiles: [] })).toBe(true);
  });

  test("the blur window frames the source as the export's scale-to-cover and centre crop, for any source", () => {
    // Export: `scale=…:force_original_aspect_ratio=increase,crop=canvas` takes the centred canvas-shaped crop.
    const exportPoint = (src: { width: number; height: number }, feature: { x: number; y: number }) => {
      const scale = Math.max(CANVAS.width / src.width, CANVAS.height / src.height);
      return {
        x: feature.x * src.width * scale - (src.width * scale - CANVAS.width) / 2,
        y: feature.y * src.height * scale - (src.height * scale - CANVAS.height) / 2,
      };
    };
    for (const src of [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { width: 1440, height: 1080 }]) {
      const uv = coverUvRect(src, CANVAS);
      for (const feature of [{ x: 0.1, y: 0.2 }, { x: 0.5, y: 0.5 }, { x: 0.9, y: 0.75 }]) {
        const expected = exportPoint(src, feature);
        // Where the canvas draws the source point: its position inside the window, stretched to the canvas.
        expect(((feature.x - uv.x) / uv.width) * CANVAS.width).toBeCloseTo(expected.x, 6);
        expect(((feature.y - uv.y) / uv.height) * CANVAS.height).toBeCloseTo(expected.y, 6);
      }
    }
  });

  test("Split: every tile in z order with its own crop and rounded mask", () => {
    const top = tile(0, { x: 0, y: 0, width: 1080, height: 960 }, { x: 0, y: 0, width: 960, height: 854 }, { mask: { kind: "rounded", radiusPx: 24 } });
    const bottom = tile(1, { x: 0, y: 960, width: 1080, height: 960 }, { x: 960, y: 226, width: 960, height: 854 }, { mask: { kind: "rounded", radiusPx: 24 } });
    // Plan order is not z order here: the list sorts back to front.
    const list = footageDrawList(source([{ startSec: 0, endSec: 5, layers: [background({ kind: "color", color: "#000" }), bottom, top] }]), 3);
    expect(list.tiles.map((entry) => entry.id)).toEqual(["tile:0", "tile:1"]);
    expect(list.tiles[0]).toEqual({
      id: "tile:0",
      destination: { x: 0, y: 0, width: 1080, height: 960 },
      sourceUv: { x: 0, y: 0, width: 0.5, height: 854 / 1080 },
      radiusPx: 24,
      opacity: 1,
    });
    expect(list.tiles[1]!.sourceUv).toEqual({ x: 0.5, y: 226 / 1080, width: 0.5, height: 854 / 1080 });
    expect(list.tiles[1]!.radiusPx).toBe(24);
  });

  test("Screen with a facecam: the facecam's tracked crop is sampled at the instant, on the even pixel grid", () => {
    const screen = tile(0, { x: 0, y: 0, width: 1080, height: 1300 }, { x: 0, y: 0, width: 1920, height: 1080 });
    const facecam = tile(
      1,
      { x: 640, y: 1340, width: 400, height: 520 },
      { x: 0, y: 0, width: 400, height: 520 },
      {
        mask: { kind: "rounded", radiusPx: 40 },
        sourceCropTrack: [
          { timeSec: 0, x: 0, y: 0, width: 400, height: 520 },
          { timeSec: 4, x: 1001, y: 300, width: 400, height: 520 },
        ],
      },
    );
    const footage = source([{ startSec: 0, endSec: 5, layers: [background({ kind: "color", color: "#000000" }), screen, facecam] }]);
    // Halfway: x = 500.5, y = 150, floored to even pixels.
    expect(footageDrawList(footage, 2).tiles[1]!.sourceUv).toEqual({ x: 500 / 1920, y: 150 / 1080, width: 400 / 1920, height: 520 / 1080 });
    expect(footageDrawList(footage, 0).tiles[1]!.sourceUv.x).toBe(0);
    // Past the last key the crop holds there.
    expect(footageDrawList(footage, 4.5).tiles[1]!.sourceUv.x).toBe(1001 / 1920);
    expect(footageDrawList(footage, 2).tiles[1]!.radiusPx).toBe(40);
    expect(footageDrawList(footage, 2).tiles[0]!.sourceUv).toEqual({ x: 0, y: 0, width: 1, height: 1 });
  });

  test("a cut switches layout at the scene boundary, and the clip end keeps the last scene", () => {
    const footage = source([
      { startSec: 0, endSec: 2, layers: [FIT_TILE] },
      { startSec: 2, endSec: 4, layers: [tile(0, { x: 0, y: 0, width: 1080, height: 1920 }, { x: 656, y: 0, width: 608, height: 1080 })] },
    ]);
    expect(footageDrawList(footage, 1.999).tiles[0]!.destination.height).toBe(608);
    expect(footageDrawList(footage, 2).tiles[0]!.destination.height).toBe(1920);
    expect(footageDrawList(footage, 4).tiles[0]!.destination.height).toBe(1920);
    expect(footageDrawList(footage, 99).tiles[0]!.destination.height).toBe(1920);
    expect(footageDrawList(footage, -1).tiles[0]!.destination.height).toBe(608);
  });

  test("an audiogram and an inserted scene draw nothing: the canvas stays transparent", () => {
    const audiogram: CompositionLayer = {
      id: "audiogram",
      kind: "audiogram",
      sourceRef: "source:1",
      destination: { x: 0, y: 0, width: 1080, height: 1920 },
      backgroundColor: "#0F172A",
      waveformColor: "#00FF88",
      waveformHeightRatio: 0.42,
      rotationDeg: 0,
      opacity: 1,
      zIndex: 0,
    };
    const audio = footageDrawList({ ...source([{ startSec: 0, endSec: 5, layers: [audiogram] }]), sourceDims: { width: 0, height: 0 } }, 1);
    expect(audio).toEqual({ canvas: { width: 1080, height: 1920 }, background: null, tiles: [] });
    expect(footageUsesVideo(audio)).toBe(false);
    const inserted = { id: "inserted", kind: "inserted-scene", zIndex: 25 } as unknown as CompositionLayer;
    expect(footageDrawList(source([{ startSec: 0, endSec: 5, layers: [inserted] }]), 1).tiles).toEqual([]);
  });

  test("equal instants give equal lists; a moving crop does not", () => {
    const facecam = tile(0, { x: 0, y: 0, width: 1080, height: 1920 }, { x: 0, y: 0, width: 608, height: 1080 }, {
      sourceCropTrack: [
        { timeSec: 0, x: 0, y: 0, width: 608, height: 1080 },
        { timeSec: 4, x: 400, y: 0, width: 608, height: 1080 },
      ],
    });
    const footage = source([{ startSec: 0, endSec: 5, layers: [background({ kind: "blur", sigmaPx: 20 }), facecam] }]);
    expect(sameFootageDrawList(footageDrawList(footage, 1), footageDrawList(footage, 1))).toBe(true);
    expect(sameFootageDrawList(footageDrawList(footage, 1), footageDrawList(footage, 2))).toBe(false);
    expect(sameFootageDrawList(null, null)).toBe(true);
    expect(sameFootageDrawList(footageDrawList(footage, 1), null)).toBe(false);
    const still = source([{ startSec: 0, endSec: 5, layers: [FIT_TILE] }]);
    expect(sameFootageDrawList(footageDrawList(still, 0.5), footageDrawList(still, 4.5))).toBe(true);
  });
});

describe("footage colours and cover windows", () => {
  test("parses the plan's hex colours", () => {
    expect(parseFootageColor("#ffffff")).toEqual([1, 1, 1, 1]);
    expect(parseFootageColor("#000")).toEqual([0, 0, 0, 1]);
    expect(parseFootageColor("#ff000080")).toEqual([1, 0, 0, 128 / 255]);
    expect(parseFootageColor("#f008")).toEqual([1, 0, 0, 0x88 / 255]);
    expect(parseFootageColor("rebeccapurple")).toEqual([0, 0, 0, 1]);
  });

  test("covers wider and taller boxes from the centre", () => {
    expect(coverUvRect({ width: 1920, height: 1080 }, { width: 1080, height: 1920 })).toEqual({
      x: (1 - (1080 / 1920) / (1920 / 1080)) / 2,
      y: 0,
      width: (1080 / 1920) / (1920 / 1080),
      height: 1,
    });
    const tall = coverUvRect({ width: 1080, height: 1920 }, { width: 1920, height: 1080 });
    expect(tall.x).toBe(0);
    expect(tall.width).toBe(1);
    expect(tall.height).toBeCloseTo((1080 / 1920) / (1920 / 1080), 12);
    expect(tall.y).toBeCloseTo((1 - tall.height) / 2, 12);
    expect(coverUvRect({ width: 0, height: 0 }, { width: 10, height: 10 })).toEqual({ x: 0, y: 0, width: 1, height: 1 });
  });
});
