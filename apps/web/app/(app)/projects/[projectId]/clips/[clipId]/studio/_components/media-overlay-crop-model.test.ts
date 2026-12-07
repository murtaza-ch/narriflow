import { describe, expect, test } from "bun:test";
import { type MediaOverlayGeometry, mediaOverlayGeometry } from "@narriflow/composition-plan";
import { type StudioEdits, type StudioMediaOverlay, studioEditsSchema } from "@narriflow/validators";
import { cropMediaOverlay } from "./media-overlay-commands";
import {
  type CropHandle,
  type CropRect,
  CROP_HANDLES,
  WHOLE_PICTURE,
  availableAspects,
  fitAspect,
  matchingPreset,
  moveCrop,
  presetRatio,
  resizeCrop,
  sameCrop,
  unavailableAspectHint,
} from "./media-overlay-crop-model";

const LANDSCAPE = { width: 1600, height: 900 };
const PORTRAIT = { width: 900, height: 1600 };
const SQUARE = { width: 1000, height: 1000 };
const MID: CropRect = { x: 0.3, y: 0.3, width: 0.4, height: 0.4 };

const pixelRatio = (rect: CropRect, source: { width: number; height: number }) => (rect.width * source.width) / (rect.height * source.height);
const inside = (rect: CropRect) => {
  expect(rect.x).toBeGreaterThanOrEqual(0);
  expect(rect.y).toBeGreaterThanOrEqual(0);
  expect(rect.x + rect.width).toBeLessThanOrEqual(1 + 1e-9);
  expect(rect.y + rect.height).toBeLessThanOrEqual(1 + 1e-9);
  expect(rect.width).toBeGreaterThanOrEqual(0.05);
  expect(rect.height).toBeGreaterThanOrEqual(0.05);
};
const close = (actual: CropRect, expected: CropRect) => {
  for (const key of ["x", "y", "width", "height"] as const) expect(actual[key]).toBeCloseTo(expected[key], 6);
};

describe("resizing the box, free", () => {
  const cases: Record<CropHandle, CropRect> = {
    nw: { x: 0.2, y: 0.25, width: 0.5, height: 0.45 },
    n: { x: 0.3, y: 0.25, width: 0.4, height: 0.45 },
    ne: { x: 0.3, y: 0.25, width: 0.5, height: 0.45 },
    e: { x: 0.3, y: 0.3, width: 0.5, height: 0.4 },
    se: { x: 0.3, y: 0.3, width: 0.5, height: 0.35 },
    s: { x: 0.3, y: 0.3, width: 0.4, height: 0.35 },
    sw: { x: 0.2, y: 0.3, width: 0.5, height: 0.35 },
    w: { x: 0.2, y: 0.3, width: 0.5, height: 0.4 },
  };
  for (const handle of CROP_HANDLES) {
    test(`${handle} moves only its own edges`, () => {
      // Out by 0.1 horizontally on the west or east, and 0.05 vertically (down for n, up for s: the box shrinks on s).
      const dx = handle.includes("w") ? -0.1 : 0.1;
      const dy = handle.includes("n") ? -0.05 : -0.05;
      close(resizeCrop(MID, handle, { dx, dy }, { aspect: null, source: LANDSCAPE }), cases[handle]);
    });
  }

  test("stops at 5% of a side and never flips past the opposite edge", () => {
    const shrunk = resizeCrop(MID, "se", { dx: -0.9, dy: -0.9 }, { aspect: null, source: LANDSCAPE });
    close(shrunk, { x: 0.3, y: 0.3, width: 0.05, height: 0.05 });
    const pastWest = resizeCrop(MID, "w", { dx: 0.8, dy: 0 }, { aspect: null, source: LANDSCAPE });
    close(pastWest, { x: 0.65, y: 0.3, width: 0.05, height: 0.4 });
  });

  test("stays inside the picture", () => {
    inside(resizeCrop(MID, "nw", { dx: -5, dy: -5 }, { aspect: null, source: LANDSCAPE }));
    close(resizeCrop(MID, "se", { dx: 5, dy: 5 }, { aspect: null, source: LANDSCAPE }), { x: 0.3, y: 0.3, width: 0.7, height: 0.7 });
  });
});

describe("resizing the box, ratio locked", () => {
  for (const [name, source] of [["landscape", LANDSCAPE], ["portrait", PORTRAIT], ["square", SQUARE]] as const) {
    for (const preset of ["1:1", "9:16", "16:9", "4:5"] as const) {
      const aspect = presetRatio(preset, source);
      test(`every handle keeps ${preset} on a ${name} picture`, () => {
        const start = fitAspect({ x: 0.45, y: 0.45, width: 0.1, height: 0.1 }, aspect, source);
        const small = resizeCrop(start, "se", { dx: -0.3, dy: -0.3 }, { aspect, source });
        for (const handle of CROP_HANDLES) {
          for (const delta of [{ dx: 0.05, dy: 0.04 }, { dx: -0.05, dy: -0.04 }, { dx: 2, dy: 2 }, { dx: -2, dy: -2 }]) {
            const next = resizeCrop(small, handle, delta, { aspect, source });
            inside(next);
            expect(pixelRatio(next, source)).toBeCloseTo(aspect, 3);
          }
        }
      });
    }
  }

  test("a corner pivots on the opposite corner", () => {
    const start = { x: 0.2, y: 0.2, width: 0.3, height: 0.3 };
    const next = resizeCrop(start, "se", { dx: 0.1, dy: 0.02 }, { aspect: 1, source: SQUARE });
    close(next, { x: 0.2, y: 0.2, width: 0.4, height: 0.4 });
    const nw = resizeCrop(start, "nw", { dx: -0.02, dy: -0.1 }, { aspect: 1, source: SQUARE });
    close(nw, { x: 0.1, y: 0.1, width: 0.4, height: 0.4 });
  });

  test("an edge handle keeps the box centred on the other axis", () => {
    const next = resizeCrop({ x: 0.2, y: 0.4, width: 0.2, height: 0.2 }, "e", { dx: 0.1, dy: 0 }, { aspect: 1, source: SQUARE });
    close(next, { x: 0.2, y: 0.35, width: 0.3, height: 0.3 });
  });

  test("at the picture's edge the handle stops instead of breaking the ratio", () => {
    const start = { x: 0.5, y: 0.5, width: 0.3, height: 0.3 };
    const next = resizeCrop(start, "se", { dx: 0.9, dy: 0.1 }, { aspect: 1, source: SQUARE });
    close(next, { x: 0.5, y: 0.5, width: 0.5, height: 0.5 });
    // The east edge reaches 1 while the height is still centred well inside: it stops at 1.
    const east = resizeCrop({ x: 0.6, y: 0.4, width: 0.2, height: 0.2 }, "e", { dx: 0.5, dy: 0 }, { aspect: 1, source: SQUARE });
    close(east, { x: 0.6, y: 0.3, width: 0.4, height: 0.4 });
  });

  test("the minimum holds for both sides", () => {
    const next = resizeCrop({ x: 0.2, y: 0.2, width: 0.3, height: 0.3 }, "se", { dx: -1, dy: -1 }, { aspect: 1, source: SQUARE });
    close(next, { x: 0.2, y: 0.2, width: 0.05, height: 0.05 });
    // A tall ratio: the width is the short side, so it stops at 5% of the width.
    const tall = resizeCrop(fitAspect(WHOLE_PICTURE, 9 / 16, SQUARE), "se", { dx: -1, dy: -1 }, { aspect: 9 / 16, source: SQUARE });
    expect(tall.width).toBeCloseTo(0.05, 6);
    expect(tall.height).toBeCloseTo(0.05 * (16 / 9), 6);
  });
});

describe("moving the box", () => {
  test("by the pointer's travel, stopping at the picture's edges", () => {
    close(moveCrop(MID, { dx: 0.1, dy: -0.1 }), { x: 0.4, y: 0.2, width: 0.4, height: 0.4 });
    close(moveCrop(MID, { dx: 5, dy: -5 }), { x: 0.6, y: 0, width: 0.4, height: 0.4 });
  });
});

describe("fitting a ratio", () => {
  test("9:16 on a 16:9 picture is full height and centred", () => {
    const fitted = fitAspect(WHOLE_PICTURE, 9 / 16, LANDSCAPE);
    expect(fitted.height).toBe(1);
    expect(fitted.y).toBe(0);
    expect(fitted.x + fitted.width / 2).toBeCloseTo(0.5, 6);
    expect(pixelRatio(fitted, LANDSCAPE)).toBeCloseTo(9 / 16, 4);
  });

  test("16:9 on a 16:9 picture is the whole picture, which matches Original", () => {
    const fitted = fitAspect(WHOLE_PICTURE, 16 / 9, LANDSCAPE);
    expect(fitted).toEqual(WHOLE_PICTURE);
    expect(matchingPreset(fitted, LANDSCAPE)).toBe("original");
  });

  test("on portrait and square pictures", () => {
    const wide = fitAspect(WHOLE_PICTURE, 16 / 9, PORTRAIT);
    expect(wide.width).toBe(1);
    expect(pixelRatio(wide, PORTRAIT)).toBeCloseTo(16 / 9, 4);
    expect(wide.y + wide.height / 2).toBeCloseTo(0.5, 6);
    expect(fitAspect(MID, 1, SQUARE)).toEqual(WHOLE_PICTURE);
    const fourFive = fitAspect(WHOLE_PICTURE, 4 / 5, SQUARE);
    close(fourFive, { x: 0.1, y: 0, width: 0.8, height: 1 });
  });

  test("centred on the current box, slid inside the picture", () => {
    const leftCorner = fitAspect({ x: 0, y: 0, width: 0.1, height: 0.1 }, 1, LANDSCAPE);
    expect(leftCorner.x).toBe(0);
    const right = fitAspect({ x: 0.7, y: 0.2, width: 0.2, height: 0.2 }, 1, LANDSCAPE);
    expect(right.x + right.width).toBeCloseTo(1, 6);
  });
});

describe("the preset a box matches", () => {
  test("named ratios within half a percent", () => {
    expect(matchingPreset(fitAspect(WHOLE_PICTURE, 1, LANDSCAPE), LANDSCAPE)).toBe("1:1");
    expect(matchingPreset(fitAspect(WHOLE_PICTURE, 9 / 16, LANDSCAPE), LANDSCAPE)).toBe("9:16");
    expect(matchingPreset(fitAspect(WHOLE_PICTURE, 4 / 3, LANDSCAPE), LANDSCAPE)).toBe("4:3");
    expect(matchingPreset(fitAspect(WHOLE_PICTURE, 4 / 5, PORTRAIT), PORTRAIT)).toBe("4:5");
    // 1% off a square is Custom.
    expect(matchingPreset({ x: 0, y: 0, width: 0.5, height: 0.5 * (1600 / 900) * 1.01 }, LANDSCAPE)).toBe("custom");
  });

  test("Original wins over a named ratio that also matches", () => {
    expect(matchingPreset(WHOLE_PICTURE, SQUARE)).toBe("original");
    expect(matchingPreset({ x: 0.1, y: 0.1, width: 0.5, height: 0.5 }, LANDSCAPE)).toBe("original");
  });
});

describe("which ratios a picture allows", () => {
  const of = (source: { width: number; height: number }) => Object.fromEntries(availableAspects(source).map((entry) => [entry.preset, entry]));

  test("a 2000 × 60 picture is too short for 9:16 and 4:5; 16:9 and Original remain", () => {
    const aspects = of({ width: 2000, height: 60 });
    expect(aspects["9:16"]).toEqual({ preset: "9:16", available: false, reason: "short" });
    expect(aspects["4:5"]).toEqual({ preset: "4:5", available: false, reason: "short" });
    expect(aspects["16:9"]?.available).toBe(true);
    expect(aspects.original?.available).toBe(true);
    expect(unavailableAspectHint("9:16", "short")).toBe("This picture is too short for 9:16.");
  });

  test("a 60 × 2000 picture is too narrow for 16:9 and 4:3", () => {
    const aspects = of({ width: 60, height: 2000 });
    expect(aspects["16:9"]).toEqual({ preset: "16:9", available: false, reason: "narrow" });
    expect(aspects["4:3"]).toEqual({ preset: "4:3", available: false, reason: "narrow" });
    expect(aspects.original?.available).toBe(true);
    expect(unavailableAspectHint("16:9", "narrow")).toBe("This picture is too narrow for 16:9.");
  });

  test("an ordinary picture allows them all", () => {
    expect(availableAspects(LANDSCAPE).every((entry) => entry.available)).toBe(true);
  });
});

test("sameCrop ignores float noise", () => {
  expect(sameCrop({ x: 0.1 + 0.2, y: 0, width: 0.5, height: 1 }, { x: 0.3, y: 0, width: 0.5, height: 1 })).toBe(true);
  expect(sameCrop(WHOLE_PICTURE, { ...WHOLE_PICTURE, width: 0.99 })).toBe(false);
});

// ─── Apply keeps what remains where it was (ticket 18's `cropMediaOverlay`, checked against the geometry) ─────

const CANVAS = { width: 1080, height: 1920 };
const PREVIEW_PX = 360 / CANVAS.width;

function overlay(overrides: Partial<StudioMediaOverlay>): StudioEdits {
  return studioEditsSchema.parse({
    mediaOverlays: [
      {
        id: "5d9f3f3e-3b6c-4d77-9a6e-0e8b5b1f7a10",
        asset: { kind: "visual_asset", id: "7a1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d", fingerprint: "f".repeat(64) },
        startSec: 0,
        endSec: 2,
        sourceStartSec: 0,
        centerXPct: 50,
        centerYPct: 40,
        scale: 0.6,
        rotationDeg: 0,
        crop: WHOLE_PICTURE,
        ...overrides,
      },
    ],
  });
}

const geometryOf = (value: StudioMediaOverlay) =>
  mediaOverlayGeometry({ canvas: CANVAS, source: LANDSCAPE, centerXPct: value.centerXPct, centerYPct: value.centerYPct, scale: value.scale, rotationDeg: value.rotationDeg, crop: value.crop });

/** Where a source pixel lands on the canvas under a geometry. */
function onCanvas(geometry: MediaOverlayGeometry, sx: number, sy: number) {
  const { crop, size, box } = geometry;
  const lx = (sx - crop.x) * (size.width / crop.width) - size.width / 2;
  const ly = (sy - crop.y) * (size.height / crop.height) - size.height / 2;
  const t = (geometry.rotationDeg * Math.PI) / 180;
  return { x: box.x + box.width / 2 + lx * Math.cos(t) - ly * Math.sin(t), y: box.y + box.height / 2 + lx * Math.sin(t) + ly * Math.cos(t) };
}

describe("Apply keeps what remains of the picture in place", () => {
  for (const rotationDeg of [0, 30]) {
    test(`at the same size and place at ${rotationDeg}°`, () => {
      const edits = overlay({ rotationDeg });
      const before = edits.mediaOverlays[0]!;
      const to = { x: 0.2, y: 0.1, width: 0.5, height: 0.6 };
      const after = cropMediaOverlay(edits, before.id, to, { canvas: CANVAS, source: LANDSCAPE }).mediaOverlays[0]!;
      const was = geometryOf(before);
      const now = geometryOf(after);
      // Same canvas px per source px: the remaining pixels keep their size (within the even rounding).
      expect(Math.abs(now.size.width - (was.size.width * now.crop.width) / was.crop.width)).toBeLessThanOrEqual(2);
      expect(Math.abs(now.size.height - (was.size.height * now.crop.height) / was.crop.height)).toBeLessThanOrEqual(2);
      // The corners and centre of what remains stay within one preview px.
      for (const [sx, sy] of [[now.crop.x, now.crop.y], [now.crop.x + now.crop.width, now.crop.y + now.crop.height], [now.crop.x + now.crop.width / 2, now.crop.y + now.crop.height / 2]] as const) {
        const a = onCanvas(was, sx, sy);
        const b = onCanvas(now, sx, sy);
        expect(Math.hypot(a.x - b.x, a.y - b.y) * PREVIEW_PX).toBeLessThanOrEqual(1);
      }
    });
  }

  test("an overlay centred at 98% cropped to its right fifth stops at the frame edge and shifts by the difference", () => {
    const edits = overlay({ centerXPct: 98, centerYPct: 50, scale: 1 });
    const before = edits.mediaOverlays[0]!;
    const after = cropMediaOverlay(edits, before.id, { x: 0.8, y: 0, width: 0.2, height: 1 }, { canvas: CANVAS, source: LANDSCAPE }).mediaOverlays[0]!;
    expect(after.centerXPct).toBe(100);
    expect(after.centerYPct).toBe(50);
    const was = geometryOf(before);
    const now = geometryOf(after);
    const centre = [0.9 * LANDSCAPE.width, 0.5 * LANDSCAPE.height] as const;
    const a = onCanvas(was, ...centre);
    const b = onCanvas(now, ...centre);
    // Where the right fifth's centre was: 98% plus 0.4 of the picture's drawn width, past the frame.
    const ideal = 0.98 * CANVAS.width + 0.4 * was.size.width;
    expect(ideal).toBeGreaterThan(CANVAS.width);
    expect(b.x - a.x).toBeCloseTo(CANVAS.width - ideal, 0);
    expect(Math.abs(b.y - a.y)).toBeLessThanOrEqual(1);
  });
});
