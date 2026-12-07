import { describe, expect, test } from "bun:test";
import { captionPresetSchema, editorDocumentSchema, studioEditsSchema } from "@narriflow/validators";
import {
  type ClipCompositionPlanInput,
  type CompositionVisualLayer,
  planClipComposition,
} from "./clip-composition-plan";
import { layoutEvidenceFixture } from "./layout-evidence.fixtures";
import {
  type CompositionMediaOverlayVisualLayer,
  type MediaOverlayAvailability,
  type MediaOverlayGeometry,
  MediaOverlayGeometryError,
  mediaOverlayCenterAfterCrop,
  mediaOverlayGeometry,
  visualMediaKind,
} from "./media-overlay-plan";
import { MEDIA_OVERLAY_PARITY_FIXTURE } from "./media-overlay-plan.fixtures";

/** Deterministic random numbers (mulberry32), so a failing property case reproduces. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CANVASES = [
  { width: 1080, height: 1920 },
  { width: 1080, height: 1080 },
  { width: 1920, height: 1080 },
] as const;
const FULL = { x: 0, y: 0, width: 1, height: 1 };
const centred = { centerXPct: 50, centerYPct: 50, scale: 1, rotationDeg: 0, crop: FULL };

function expectWholeNumbers(geometry: MediaOverlayGeometry) {
  for (const value of [
    ...Object.values(geometry.source),
    ...Object.values(geometry.crop),
    ...Object.values(geometry.size),
    ...Object.values(geometry.box),
  ]) {
    expect(Number.isInteger(value)).toBe(true);
  }
  for (const value of [...Object.values(geometry.size), ...Object.values(geometry.box)]) {
    expect(Math.abs(value) % 2).toBe(0);
  }
  expect(geometry.size.width).toBeGreaterThanOrEqual(2);
  expect(geometry.size.height).toBeGreaterThanOrEqual(2);
}

describe("mediaOverlayGeometry", () => {
  test("uncropped and unrotated at scale <= 1, the picture fits the frame for every source size", () => {
    const next = random(1);
    for (let run = 0; run < 3000; run += 1) {
      const canvas = CANVASES[run % CANVASES.length]!;
      const source = { width: 2 + Math.floor(next() * 16383), height: 2 + Math.floor(next() * 16383) };
      const scale = 0.05 + next() * 0.95;
      const geometry = mediaOverlayGeometry({ ...centred, canvas, source, scale });
      expect(geometry.size.width).toBeLessThanOrEqual(canvas.width);
      expect(geometry.size.height).toBeLessThanOrEqual(canvas.height);
      expectWholeNumbers(geometry);
    }
    for (const canvas of CANVASES) {
      for (const source of [{ width: 2, height: 2 }, { width: 16384, height: 16384 }, { width: 2, height: 16384 }, { width: 16384, height: 2 }]) {
        const geometry = mediaOverlayGeometry({ ...centred, canvas, source });
        expect(geometry.size.width).toBeLessThanOrEqual(canvas.width);
        expect(geometry.size.height).toBeLessThanOrEqual(canvas.height);
      }
    }
  });

  test("Sol R2-12: a very tall or very wide picture is quantised inside the frame", () => {
    expect(mediaOverlayGeometry({ ...centred, canvas: { width: 1080, height: 1920 }, source: { width: 506, height: 10000 } }).size)
      .toEqual({ width: 98, height: 1920 });
    expect(mediaOverlayGeometry({ ...centred, canvas: { width: 1920, height: 1080 }, source: { width: 10000, height: 506 } }).size)
      .toEqual({ width: 1920, height: 98 });
  });

  test("at scale 1, centred and unrotated, the box stays inside every frame", () => {
    for (const canvas of CANVASES) {
      for (const source of [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { width: 1000, height: 1000 }, { width: 333, height: 777 }]) {
        const { box } = mediaOverlayGeometry({ ...centred, canvas, source });
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(canvas.width);
        expect(box.y + box.height).toBeLessThanOrEqual(canvas.height);
      }
    }
  });

  test("a rotated overlay may be wider than the frame: a portrait at scale 1 turned 90° on 9:16 has a negative x", () => {
    const geometry = mediaOverlayGeometry({ ...centred, rotationDeg: 90, canvas: { width: 1080, height: 1920 }, source: { width: 1080, height: 1920 } });
    expect(geometry.box.width).toBe(1920);
    expect(geometry.box.x).toBeLessThan(0);
    expect(geometry.box.x).toBe(-420);
  });

  test("every number but the angle is a whole number, sizes are even, and the angle is rounded to 0.1°", () => {
    const next = random(2);
    for (let run = 0; run < 2000; run += 1) {
      const canvas = CANVASES[run % CANVASES.length]!;
      const width = 0.05 + next() * 0.95;
      const height = 0.05 + next() * 0.95;
      const geometry = mediaOverlayGeometry({
        canvas,
        source: { width: 2 + Math.floor(next() * 5000), height: 2 + Math.floor(next() * 5000) },
        centerXPct: next() * 100,
        centerYPct: next() * 100,
        scale: 0.05 + next() * 1.95,
        rotationDeg: -179.9 + next() * 359.9,
        crop: { x: next() * (1 - width), y: next() * (1 - height), width, height },
      });
      expectWholeNumbers(geometry);
      expect(Math.round(geometry.rotationDeg * 10) / 10).toBe(geometry.rotationDeg);
    }
    const canvas = { width: 1080, height: 1920 };
    const source = { width: 400, height: 200 };
    expect(mediaOverlayGeometry({ ...centred, canvas, source, rotationDeg: 89.99999 }).rotationDeg).toBe(90);
    expect(mediaOverlayGeometry({ ...centred, canvas, source, rotationDeg: 12.345 }).rotationDeg).toBe(12.3);
    expect(mediaOverlayGeometry({ ...centred, canvas, source, rotationDeg: -0.01 }).rotationDeg).toBe(0);
  });

  test("every legal crop keeps at least one source pixel inside the picture", () => {
    const next = random(3);
    for (let run = 0; run < 5000; run += 1) {
      const source = { width: 2 + Math.floor(next() * (run % 2 === 0 ? 30 : 8000)), height: 2 + Math.floor(next() * (run % 3 === 0 ? 30 : 8000)) };
      const x = next() * 0.95;
      const y = next() * 0.95;
      const crop = { x, y, width: 0.05 + next() * (0.95 - x), height: 0.05 + next() * (0.95 - y) };
      const geometry = mediaOverlayGeometry({ ...centred, canvas: CANVASES[run % 3]!, source, crop });
      expect(geometry.crop.width).toBeGreaterThanOrEqual(1);
      expect(geometry.crop.height).toBeGreaterThanOrEqual(1);
      expect(geometry.crop.x + geometry.crop.width).toBeLessThanOrEqual(source.width);
      expect(geometry.crop.y + geometry.crop.height).toBeLessThanOrEqual(source.height);
    }
  });

  test("Sol R2-12: the crop origin is clamped before the extent", () => {
    const canvas = { width: 1080, height: 1920 };
    expect(mediaOverlayGeometry({ ...centred, canvas, source: { width: 10, height: 10 }, crop: { x: 0.95, y: 0, width: 0.05, height: 1 } }).crop)
      .toEqual({ x: 9, y: 0, width: 1, height: 10 });
    expect(mediaOverlayGeometry({ ...centred, canvas, source: { width: 2, height: 2 }, crop: { x: 0.95, y: 0, width: 0.05, height: 1 } }).crop)
      .toEqual({ x: 1, y: 0, width: 1, height: 2 });
  });

  test("cropping to the left half keeps the scale: half the drawn width, the same height", () => {
    for (const canvas of CANVASES) {
      const source = { width: 1600, height: 1200 };
      const whole = mediaOverlayGeometry({ ...centred, canvas, source, scale: 0.7 });
      const half = mediaOverlayGeometry({ ...centred, canvas, source, scale: 0.7, crop: { x: 0, y: 0, width: 0.5, height: 1 } });
      expect(Math.abs(half.size.width - whole.size.width / 2)).toBeLessThanOrEqual(2);
      expect(half.size.height).toBe(whole.size.height);
    }
  });

  test("rotation: right angles give exact boxes, 30° the bounding box rounded up to even", () => {
    const canvas = { width: 400, height: 400 };
    const source = { width: 400, height: 200 };
    const box = (rotationDeg: number) => mediaOverlayGeometry({ ...centred, canvas, source, rotationDeg }).box;
    expect(mediaOverlayGeometry({ ...centred, canvas, source }).size).toEqual({ width: 400, height: 200 });
    expect(box(0)).toMatchObject({ width: 400, height: 200 });
    expect(box(90)).toMatchObject({ width: 200, height: 400 });
    expect(box(-90)).toMatchObject({ width: 200, height: 400 });
    expect(box(180)).toMatchObject({ width: 400, height: 200 });
    const t = Math.PI / 6;
    expect(box(30)).toMatchObject({
      width: 2 * Math.ceil((400 * Math.cos(t) + 200 * Math.sin(t)) / 2),
      height: 2 * Math.ceil((400 * Math.sin(t) + 200 * Math.cos(t)) / 2),
    });
    expect(box(30)).toMatchObject({ width: 448, height: 374 });
  });

  test("the box is centred on the requested point within 1 px", () => {
    const next = random(4);
    for (let run = 0; run < 2000; run += 1) {
      const canvas = CANVASES[run % 3]!;
      const centerXPct = next() * 100;
      const centerYPct = next() * 100;
      const { box } = mediaOverlayGeometry({
        ...centred,
        canvas,
        source: { width: 2 + Math.floor(next() * 4000), height: 2 + Math.floor(next() * 4000) },
        centerXPct,
        centerYPct,
        scale: 0.05 + next() * 1.95,
        rotationDeg: -179 + next() * 359,
      });
      expect(Math.abs(box.x + box.width / 2 - (canvas.width * centerXPct) / 100)).toBeLessThanOrEqual(1);
      expect(Math.abs(box.y + box.height / 2 - (canvas.height * centerYPct) / 100)).toBeLessThanOrEqual(1);
    }
  });

  test("a picture with no width or height is a typed error, not NaN", () => {
    const canvas = { width: 1080, height: 1920 };
    expect(() => mediaOverlayGeometry({ ...centred, canvas, source: { width: 0, height: 100 } })).toThrow(MediaOverlayGeometryError);
    expect(() => mediaOverlayGeometry({ ...centred, canvas, source: { width: 100, height: 0 } })).toThrow(MediaOverlayGeometryError);
    try {
      mediaOverlayGeometry({ ...centred, canvas, source: { width: 0, height: 0 } });
    } catch (error) {
      expect((error as MediaOverlayGeometryError).code).toBe("invalid_source");
    }
  });
});

describe("mediaOverlayCenterAfterCrop", () => {
  const canvas = { width: 1080, height: 1920 };
  const source = { width: 1920, height: 1080 };
  const k = Math.min(1080 / 1920, 1920 / 1080);
  const cropLeft40 = { x: 0.4, y: 0, width: 0.6, height: 1 };

  test("unrotated, cropping away the left 40% moves the centre right by 0.2 * sw * k and not vertically", () => {
    const after = mediaOverlayCenterAfterCrop({ canvas, source, centerXPct: 30, centerYPct: 40, scale: 1, rotationDeg: 0, from: FULL, to: cropLeft40 });
    expect(after.centerXPct).toBeCloseTo(30 + ((0.2 * 1920 * k) / 1080) * 100, 9);
    expect(after.centerYPct).toBeCloseTo(40, 9);
    expect(after.clamped).toBe(false);
  });

  test("the same crop returns the same centre", () => {
    const crop = { x: 0.1, y: 0.2, width: 0.5, height: 0.6 };
    expect(mediaOverlayCenterAfterCrop({ canvas, source, centerXPct: 37, centerYPct: 61, scale: 0.8, rotationDeg: 45, from: crop, to: crop }))
      .toEqual({ centerXPct: 37, centerYPct: 61, clamped: false });
  });

  test("at 90° the shift turns with the picture: cropping the left moves the centre down", () => {
    const after = mediaOverlayCenterAfterCrop({ canvas, source, centerXPct: 50, centerYPct: 40, scale: 1, rotationDeg: 90, from: FULL, to: cropLeft40 });
    expect(after.centerXPct).toBeCloseTo(50, 9);
    expect(after.centerYPct).toBeCloseTo(40 + ((0.2 * 1920 * k) / 1920) * 100, 9);
  });

  test("unclamped: cropping a → b then b → a returns to the start", () => {
    const a = FULL;
    const b = { x: 0.1, y: 0.2, width: 0.5, height: 0.6 };
    const start = { canvas, source, centerXPct: 45, centerYPct: 55, scale: 0.6, rotationDeg: 30 };
    const there = mediaOverlayCenterAfterCrop({ ...start, from: a, to: b });
    const back = mediaOverlayCenterAfterCrop({ ...start, ...there, from: b, to: a });
    expect(there.clamped).toBe(false);
    expect(back.clamped).toBe(false);
    expect(Math.abs(back.centerXPct - 45)).toBeLessThan(0.01);
    expect(Math.abs(back.centerYPct - 55)).toBeLessThan(0.01);
  });

  test("clamped: an overlay centred at 98% cropped to its right fifth stops at 100% and does not round-trip", () => {
    const rightFifth = { x: 0.8, y: 0, width: 0.2, height: 1 };
    const start = { canvas, source, centerXPct: 98, centerYPct: 50, scale: 1, rotationDeg: 0 };
    const there = mediaOverlayCenterAfterCrop({ ...start, from: FULL, to: rightFifth });
    expect(there).toEqual({ centerXPct: 100, centerYPct: 50, clamped: true });
    const back = mediaOverlayCenterAfterCrop({ ...start, ...there, from: rightFifth, to: FULL });
    expect(Math.abs(back.centerXPct - 98)).toBeGreaterThan(1);
  });
});

describe("mediaOverlayCenterAfterCrop keeps the retained source pixels where they were", () => {
  const canvas = { width: 1080, height: 1080 };
  const source = { width: 10, height: 10 };
  const lastColumn = { x: 0.95, y: 0, width: 0.05, height: 1 };

  /** Where a source-pixel point lands on the canvas for this crop and centre (unrounded, so no box snapping), clockwise rotation. */
  function placeSourcePoint(point: { x: number; y: number }, at: { centerXPct: number; centerYPct: number; scale: number; rotationDeg: number; crop: typeof FULL }) {
    const { crop } = mediaOverlayGeometry({ canvas, source, ...at });
    const k = Math.min(canvas.width / source.width, canvas.height / source.height) * at.scale;
    const dx = (point.x - (crop.x + crop.width / 2)) * k;
    const dy = (point.y - (crop.y + crop.height / 2)) * k;
    const t = (at.rotationDeg * Math.PI) / 180;
    return {
      x: (canvas.width * at.centerXPct) / 100 + dx * Math.cos(t) - dy * Math.sin(t),
      y: (canvas.height * at.centerYPct) / 100 + dx * Math.sin(t) + dy * Math.cos(t),
    };
  }

  test("a 10x10 picture cropped to its last column (the crop rounds 9.5 up to 10, then clamps to 9) keeps that column at canvas x=972", () => {
    const start = { canvas, source, centerXPct: 50, centerYPct: 50, scale: 1, rotationDeg: 0 };
    const after = mediaOverlayCenterAfterCrop({ ...start, from: FULL, to: lastColumn });
    expect(after.centerXPct).toBeCloseTo(95, 9);
    expect(after.centerYPct).toBeCloseTo(50, 9);
    expect(after.clamped).toBe(false);
    const before = mediaOverlayGeometry({ ...start, crop: FULL });
    expect(before.box).toEqual({ x: 0, y: 0, width: 1080, height: 1080 });
    const geometry = mediaOverlayGeometry({ ...start, ...after, crop: lastColumn });
    expect(geometry.crop).toEqual({ x: 9, y: 0, width: 1, height: 10 });
    expect(geometry.box).toEqual({ x: 972, y: 0, width: 108, height: 1080 });
  });

  test("a rotated overlay keeps a retained source pixel at the same canvas point", () => {
    const base = { centerXPct: 40, centerYPct: 45, scale: 0.6, rotationDeg: 30 };
    const after = mediaOverlayCenterAfterCrop({ canvas, source, ...base, from: FULL, to: lastColumn });
    expect(after.clamped).toBe(false);
    const point = { x: 9.5, y: 4 };
    const was = placeSourcePoint(point, { ...base, crop: FULL });
    const now = placeSourcePoint(point, { ...base, ...after, crop: lastColumn });
    expect(now.x).toBeCloseTo(was.x, 6);
    expect(now.y).toBeCloseTo(was.y, 6);
  });

  test("a crop that rounds on both axes still keeps its pixels in place, unrotated and rotated", () => {
    const rounded = { x: 0.34, y: 0.26, width: 0.33, height: 0.41 };
    for (const rotationDeg of [0, 90, 135, -20]) {
      const base = { centerXPct: 52, centerYPct: 47, scale: 0.5, rotationDeg };
      const from = { x: 0.14, y: 0.06, width: 0.74, height: 0.88 };
      const after = mediaOverlayCenterAfterCrop({ canvas, source, ...base, from, to: rounded });
      expect(after.clamped).toBe(false);
      const point = { x: 4.5, y: 4.5 };
      const was = placeSourcePoint(point, { ...base, crop: from });
      const now = placeSourcePoint(point, { ...base, ...after, crop: rounded });
      expect(now.x).toBeCloseTo(was.x, 6);
      expect(now.y).toBeCloseTo(was.y, 6);
    }
  });
});

describe("visualMediaKind", () => {
  test("a GIF image is an animated image; other images are stills; a video is a video", () => {
    expect(visualMediaKind({ kind: "image", contentType: "image/gif" })).toBe("animated-image");
    expect(visualMediaKind({ kind: "image", contentType: "image/png" })).toBe("image");
    expect(visualMediaKind({ kind: "image", contentType: "image/jpeg" })).toBe("image");
    expect(visualMediaKind({ kind: "video", contentType: "video/mp4" })).toBe("video");
  });
});

// --- Plan -----------------------------------------------------------------------------------------

const ASSET = { kind: "visual_asset" as const, id: "a1000000-0000-4000-8000-000000000001", fingerprint: "a".repeat(64) };
const KEY = `${ASSET.id}:${ASSET.fingerprint}`;
const OVERLAY_ID = "c1000000-0000-4000-8000-000000000001";
const VERTICAL = { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 } as const;

function sceneBlock(id: string, anchorSec: number, durationSec: number) {
  return { schemaVersion: 1, id, anchorSec, durationSec, content: { kind: "color", color: "#000000" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null };
}

function planOverlays(input: {
  overlays: readonly Record<string, unknown>[];
  availability?: Record<string, MediaOverlayAvailability>;
  sceneBlocks?: readonly Record<string, unknown>[];
  targets?: ClipCompositionPlanInput["targets"];
}) {
  const document = editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 10,
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: [],
    brollUrl: null,
    deletedRanges: [],
    sceneBlocks: input.sceneBlocks ?? [],
    studioEdits: studioEditsSchema.parse({ mediaOverlays: input.overlays }),
  });
  const source = { identity: "source:media-overlay", kind: "video" as const, width: 1920, height: 1080 };
  const result = planClipComposition({
    document,
    source,
    evidence: { layout: layoutEvidenceFixture({ sourceIdentity: source.identity, document, source }) },
    assets: { backgroundImage: { state: "missing" }, ...(input.availability ? { mediaOverlays: input.availability } : {}) },
    targets: input.targets ?? [VERTICAL],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  return result.plan;
}

const overlayLayers = (layers: readonly CompositionVisualLayer[]) =>
  layers.filter((layer): layer is CompositionMediaOverlayVisualLayer => layer.kind === "media-overlay");

const available = (extra: Partial<Extract<MediaOverlayAvailability, { state: "available" }>> = {}): Record<string, MediaOverlayAvailability> => ({
  [KEY]: { state: "available", ref: "visual_asset:overlay", kind: "image", width: 1600, height: 900, durationSec: null, ...extra },
});

describe("Media Overlay plan", () => {
  test("one layer per overlay per target, clamped to the edited duration", () => {
    const targets = [VERTICAL, { id: "square", aspectRatio: "1:1", width: 1080, height: 1080 }, { id: "landscape", aspectRatio: "16:9", width: 1920, height: 1080 }] as const;
    const plan = planOverlays({ overlays: [{ id: OVERLAY_ID, asset: ASSET, startSec: 8, endSec: 12 }], availability: available(), targets });
    expect(plan.notices).toEqual([]);
    expect(plan.mediaOverlayPlaceholders).toEqual([]);
    for (const target of plan.targets) {
      const layers = overlayLayers(target.visualLayers);
      expect(layers).toHaveLength(1);
      expect(layers[0]).toMatchObject({
        id: `layer:media-overlay:${OVERLAY_ID}:${target.id}`,
        kind: "media-overlay",
        overlayId: OVERLAY_ID,
        mediaKind: "image",
        sourceRef: "visual_asset:overlay",
        activeRange: { startSec: 8, endSec: 10 },
        sourceStartSec: 0,
        loopDurationSec: null,
        audio: "none",
        destination: { x: 0, y: 0, width: target.canvas.width, height: target.canvas.height },
        zIndex: 28,
      });
    }
  });

  test("geometry is per target: the same overlay keeps its relative size and place on every ratio", () => {
    const targets = [VERTICAL, { id: "square", aspectRatio: "1:1", width: 1080, height: 1080 }, { id: "landscape", aspectRatio: "16:9", width: 1920, height: 1080 }] as const;
    const overlay = { id: OVERLAY_ID, asset: ASSET, startSec: 0, endSec: 5, centerXPct: 30, centerYPct: 70, scale: 0.5 };
    const plan = planOverlays({ overlays: [overlay], availability: available(), targets });
    for (const target of plan.targets) {
      const layer = overlayLayers(target.visualLayers)[0]!;
      const canvas = { width: target.canvas.width, height: target.canvas.height };
      expect(layer.geometry).toEqual(mediaOverlayGeometry({ ...overlay, rotationDeg: 0, crop: FULL, canvas, source: { width: 1600, height: 900 } }));
      const { box } = layer.geometry;
      expect(Math.abs(box.x + box.width / 2 - canvas.width * 0.3)).toBeLessThanOrEqual(1);
      expect(Math.abs(box.y + box.height / 2 - canvas.height * 0.7)).toBeLessThanOrEqual(1);
    }
  });

  test("an overlay with nothing left inside the edited duration plans nothing", () => {
    const plan = planOverlays({ overlays: [{ id: OVERLAY_ID, asset: ASSET, startSec: 10, endSec: 12 }], availability: available() });
    expect(overlayLayers(plan.targets[0]!.visualLayers)).toEqual([]);
    expect(plan.notices).toEqual([]);
    expect(plan.mediaOverlayPlaceholders).toEqual([]);
  });

  test("a video never plays past its end: the excess is cut from the overlay's end", () => {
    const plan = planOverlays({
      overlays: [{ id: OVERLAY_ID, asset: ASSET, startSec: 1, endSec: 8, sourceStartSec: 3 }],
      availability: available({ kind: "video", durationSec: 5 }),
    });
    const [layer] = overlayLayers(plan.targets[0]!.visualLayers);
    expect(layer).toMatchObject({ mediaKind: "video", sourceStartSec: 3, loopDurationSec: null, activeRange: { startSec: 1, endSec: 3 } });
    expect(layer!.activeRange.endSec - layer!.activeRange.startSec).toBeLessThanOrEqual(5 - 3 + 1e-9);
  });

  test("a video with under 0.5 s left after its in-point plans no layer and raises the unavailable notice", () => {
    const plan = planOverlays({
      overlays: [{ id: OVERLAY_ID, asset: ASSET, startSec: 1, endSec: 8, sourceStartSec: 3 }],
      availability: available({ kind: "video", durationSec: 3.4 }),
    });
    expect(overlayLayers(plan.targets[0]!.visualLayers)).toEqual([]);
    expect(plan.notices).toEqual([{ code: "media_overlay_unavailable", fidelity: "degraded", targetId: "vertical", sceneId: null, userActionPossible: true, assetId: ASSET.id }]);
    expect(plan.mediaOverlayPlaceholders).toHaveLength(1);
  });

  test("a video with exactly 0.5 s left (float subtraction just under it) still plans its layer", () => {
    const plan = planOverlays({
      overlays: [{ id: OVERLAY_ID, asset: ASSET, startSec: 1, endSec: 8, sourceStartSec: 0.063 }],
      availability: available({ kind: "video", durationSec: 0.563 }),
    });
    const [layer] = overlayLayers(plan.targets[0]!.visualLayers);
    expect(layer).toMatchObject({ mediaKind: "video" });
    expect(layer!.activeRange.endSec - layer!.activeRange.startSec).toBeCloseTo(0.5, 6);
    expect(plan.notices).toEqual([]);
    expect(plan.mediaOverlayPlaceholders).toEqual([]);
  });

  test("a video with 499 ms left after its in-point plans no layer and raises the placeholder", () => {
    const plan = planOverlays({
      overlays: [{ id: OVERLAY_ID, asset: ASSET, startSec: 1, endSec: 8, sourceStartSec: 0.063 }],
      availability: available({ kind: "video", durationSec: 0.562 }),
    });
    expect(overlayLayers(plan.targets[0]!.visualLayers)).toEqual([]);
    expect(plan.notices).toHaveLength(1);
    expect(plan.mediaOverlayPlaceholders).toHaveLength(1);
  });

  test("an animated image loops over its duration; one with no duration is planned as a still", () => {
    const overlay = { id: OVERLAY_ID, asset: ASSET, startSec: 1, endSec: 4, sourceStartSec: 0.7 };
    const animated = overlayLayers(planOverlays({ overlays: [overlay], availability: available({ kind: "animated-image", durationSec: 1.2 }) }).targets[0]!.visualLayers)[0]!;
    expect(animated).toMatchObject({ mediaKind: "animated-image", loopDurationSec: 1.2, sourceStartSec: 0.7 });
    for (const durationSec of [null, 0]) {
      const still = overlayLayers(planOverlays({ overlays: [overlay], availability: available({ kind: "animated-image", durationSec }) }).targets[0]!.visualLayers)[0]!;
      expect(still).toMatchObject({ mediaKind: "image", loopDurationSec: null });
    }
  });

  test("the map's kind wins over what the document expects", () => {
    const layer = overlayLayers(planOverlays({ overlays: [{ id: OVERLAY_ID, asset: ASSET, startSec: 0, endSec: 2 }], availability: available({ kind: "video", durationSec: 30 }) }).targets[0]!.visualLayers)[0]!;
    expect(layer.mediaKind).toBe("video");
  });

  test("around one Scene Block the overlay is sliced like a Text Layer and its media time resumes", () => {
    for (const kind of ["video", "animated-image"] as const) {
      const plan = planOverlays({
        overlays: [{ id: OVERLAY_ID, asset: ASSET, startSec: 1, endSec: 6, sourceStartSec: 2 }],
        availability: available({ kind, durationSec: kind === "video" ? 100 : 1.5 }),
        sceneBlocks: [sceneBlock("b1000000-0000-4000-8000-000000000001", 3, 2)],
      });
      const layers = overlayLayers(plan.targets[0]!.visualLayers);
      expect(layers.map((layer) => [layer.id, layer.activeRange, layer.sourceStartSec])).toEqual([
        [`layer:media-overlay:${OVERLAY_ID}:vertical:scene-slice:0`, { startSec: 1, endSec: 3 }, 2],
        // The scene's 2 s are not added: the media resumes where it paused, unreduced by the loop.
        [`layer:media-overlay:${OVERLAY_ID}:vertical:scene-slice:1`, { startSec: 5, endSec: 8 }, 4],
      ]);
    }
  });

  test("around two Scene Blocks every slice continues the media time, and nothing plays during a scene", () => {
    const plan = planOverlays({
      overlays: [{ id: OVERLAY_ID, asset: ASSET, startSec: 1, endSec: 8, sourceStartSec: 2 }],
      availability: available({ kind: "video", durationSec: 100 }),
      // Base 3 s and base 6 s; the second block's anchor is on the composition clock.
      sceneBlocks: [sceneBlock("b1000000-0000-4000-8000-000000000001", 3, 1), sceneBlock("b1000000-0000-4000-8000-000000000002", 7, 2)],
    });
    const layers = overlayLayers(plan.targets[0]!.visualLayers);
    expect(layers.map((layer) => [layer.activeRange, layer.sourceStartSec])).toEqual([
      [{ startSec: 1, endSec: 3 }, 2],
      [{ startSec: 4, endSec: 7 }, 4],
      [{ startSec: 9, endSec: 11 }, 7],
    ]);
    const scenes = plan.targets[0]!.scenes.filter((scene) => scene.layers.some((layer) => layer.kind === "inserted-scene"));
    for (const scene of scenes) {
      for (const layer of layers) {
        expect(layer.activeRange.endSec <= scene.startSec || layer.activeRange.startSec >= scene.endSec).toBe(true);
      }
    }
  });

  test.each([
    { name: "missing", entry: { state: "missing" } as const, fidelity: "degraded", size: { width: 1920, height: 1080 } },
    { name: "pending", entry: { state: "pending", width: 640, height: 480 } as const, fidelity: "pending", size: { width: 640, height: 480 } },
    { name: "failed", entry: { state: "failed", width: 300, height: 900 } as const, fidelity: "degraded", size: { width: 300, height: 900 } },
    { name: "absent", entry: null, fidelity: "degraded", size: { width: 1920, height: 1080 } },
  ])("a $name file plans no layer, one notice and one placeholder", ({ entry, fidelity, size }) => {
    const overlay = { id: OVERLAY_ID, asset: ASSET, startSec: 1, endSec: 6, centerXPct: 20, scale: 0.5, rotationDeg: 15 };
    const plan = planOverlays({
      overlays: [overlay],
      availability: entry ? { [KEY]: entry } : {},
      sceneBlocks: [sceneBlock("b1000000-0000-4000-8000-000000000001", 3, 2)],
    });
    expect(overlayLayers(plan.targets[0]!.visualLayers)).toEqual([]);
    expect(plan.notices).toEqual([{ code: "media_overlay_unavailable", fidelity, targetId: "vertical", sceneId: null, userActionPossible: true, assetId: ASSET.id }]);
    expect(plan.mediaOverlayPlaceholders).toEqual([{
      overlayId: OVERLAY_ID,
      targetId: "vertical",
      slices: [{ startSec: 1, endSec: 3 }, { startSec: 5, endSec: 8 }],
      geometry: mediaOverlayGeometry({ ...overlay, centerYPct: 50, crop: FULL, canvas: { width: 1080, height: 1920 }, source: size }),
    }]);
  });
});

describe("MEDIA_OVERLAY_PARITY_FIXTURE", () => {
  test("plans all three kinds on every target, sliced around its Scene Block", () => {
    const result = planClipComposition(MEDIA_OVERLAY_PARITY_FIXTURE);
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.status).toBe("ready");
    expect(result.plan.notices).toEqual([]);
    for (const target of result.plan.targets) {
      const layers = overlayLayers(target.visualLayers);
      expect(layers.map((layer) => [layer.mediaKind, layer.activeRange, layer.sourceStartSec])).toEqual([
        ["image", { startSec: 1, endSec: 4 }, 0],
        ["image", { startSec: 5, endSec: 8 }, 3],
        ["video", { startSec: 2, endSec: 4 }, 3.5],
        ["video", { startSec: 5, endSec: 9 }, 5.5],
        ["animated-image", { startSec: 1.09, endSec: 4 }, 0.37],
        ["animated-image", { startSec: 5, endSec: 7.5 }, expect.closeTo(0.37 + (4 - 1.09), 9)],
      ]);
      expect(layers[0]!.geometry.rotationDeg).toBe(30);
      expect(layers[4]!.loopDurationSec).toBe(1.2);
    }
  });
});
