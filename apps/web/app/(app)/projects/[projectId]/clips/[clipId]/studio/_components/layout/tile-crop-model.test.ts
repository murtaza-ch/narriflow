import { describe, expect, test } from "bun:test";
import {
  CROP_HANDLES,
  cropRatioLabel,
  cropRectToNormalized,
  cropRectWithRatio,
  fitCropPixelRatio,
  moveCropRect,
  resizeCropRect,
  type CropFrame,
  type CropRect,
} from "./tile-crop-model";

const frame: CropFrame = { width: 1920, height: 1080 };
const inside = (rect: CropRect) =>
  rect.x >= -1e-6 &&
  rect.y >= -1e-6 &&
  rect.x + rect.width <= frame.width + 1e-6 &&
  rect.y + rect.height <= frame.height + 1e-6;

describe("moveCropRect", () => {
  const rect: CropRect = { x: 400, y: 200, width: 300, height: 400 };
  test("moves by the delta", () => {
    expect(moveCropRect(rect, 50, -20, frame)).toEqual({ ...rect, x: 450, y: 180 });
  });
  test("stops at every edge", () => {
    expect(moveCropRect(rect, -9999, -9999, frame)).toEqual({ ...rect, x: 0, y: 0 });
    expect(moveCropRect(rect, 9999, 9999, frame)).toEqual({ ...rect, x: 1620, y: 680 });
  });
});

describe("cropRectWithRatio", () => {
  test("keeps the centre and area when there is room", () => {
    const next = cropRectWithRatio({ x: 800, y: 300, width: 320, height: 480 }, 1, frame);
    expect(next.width / next.height).toBeCloseTo(1, 6);
    expect(next.width * next.height).toBeCloseTo(320 * 480, 3);
    expect(next.x + next.width / 2).toBeCloseTo(960, 3);
    expect(next.y + next.height / 2).toBeCloseTo(540, 3);
  });
  test("shrinks and slides back inside the frame", () => {
    const next = cropRectWithRatio({ x: 1700, y: 0, width: 220, height: 1080 }, 16 / 9, frame);
    expect(inside(next)).toBe(true);
    expect(next.width / next.height).toBeCloseTo(16 / 9, 6);
  });
  test("never exceeds the frame", () => {
    const next = cropRectWithRatio({ x: 0, y: 0, width: 1920, height: 1080 }, 0.5, frame);
    expect(inside(next)).toBe(true);
    expect(next.height).toBeCloseTo(1080, 6);
  });
});

describe("resizeCropRect", () => {
  const ratio = 9 / 8;
  const start = cropRectWithRatio({ x: 700, y: 300, width: 450, height: 400 }, ratio, frame);
  const points = [
    { x: -500, y: -500 },
    { x: 0, y: 0 },
    { x: 960, y: 540 },
    { x: 1500, y: 900 },
    { x: 2500, y: 1500 },
    { x: 700, y: 1500 },
    { x: 2500, y: 100 },
  ];

  test("every handle keeps the ratio and stays inside the frame at any pointer", () => {
    for (const handle of CROP_HANDLES) {
      for (const point of points) {
        const next = resizeCropRect(start, handle, point, ratio, frame);
        expect(inside(next)).toBe(true);
        expect(next.width / next.height).toBeCloseTo(ratio, 6);
        expect(next.width).toBeGreaterThanOrEqual(frame.width * 0.08 - 1e-6);
      }
    }
  });

  test("a corner anchors the opposite corner", () => {
    const next = resizeCropRect(start, "se", { x: 1300, y: 900 }, ratio, frame);
    expect(next.x).toBeCloseTo(start.x, 6);
    expect(next.y).toBeCloseTo(start.y, 6);
    const grown = resizeCropRect(start, "nw", { x: 300, y: 100 }, ratio, frame);
    expect(grown.x + grown.width).toBeCloseTo(start.x + start.width, 6);
    expect(grown.y + grown.height).toBeCloseTo(start.y + start.height, 6);
    expect(grown.width).toBeGreaterThan(start.width);
  });

  test("an edge anchors the opposite edge and grows around the centre", () => {
    const next = resizeCropRect(start, "e", { x: start.x + 600, y: 0 }, ratio, frame);
    expect(next.x).toBeCloseTo(start.x, 6);
    expect(next.width).toBeCloseTo(600, 6);
    expect(next.y + next.height / 2).toBeCloseTo(start.y + start.height / 2, 6);
    const up = resizeCropRect(start, "n", { x: 0, y: start.y - 100 }, ratio, frame);
    expect(up.y + up.height).toBeCloseTo(start.y + start.height, 6);
    expect(up.height).toBeCloseTo(start.height + 100, 6);
    expect(up.x + up.width / 2).toBeCloseTo(start.x + start.width / 2, 6);
  });
});

describe("cropRectToNormalized", () => {
  test("divides by the frame and stays inside it", () => {
    expect(cropRectToNormalized({ x: 480, y: 270, width: 960, height: 540 }, frame)).toEqual({
      x: 0.25,
      y: 0.25,
      w: 0.5,
      h: 0.5,
    });
    const edge = cropRectToNormalized({ x: 1000, y: 0, width: 920.00001, height: 1080 }, frame);
    expect(edge.x + edge.w).toBeLessThanOrEqual(1);
    expect(edge.y + edge.h).toBeLessThanOrEqual(1);
  });
});

describe("ratios", () => {
  test("Fit's presets", () => {
    expect(fitCropPixelRatio("original", frame)).toBeCloseTo(16 / 9, 9);
    expect(fitCropPixelRatio("4:3", frame)).toBeCloseTo(4 / 3, 9);
    expect(fitCropPixelRatio("1:1", frame)).toBe(1);
  });
  test("labels", () => {
    expect(cropRatioLabel(1080 / 960)).toBe("9:8");
    expect(cropRatioLabel(540 / 960)).toBe("9:16");
    expect(cropRatioLabel(1080 / 576)).toBe("15:8");
    expect(cropRatioLabel(1)).toBe("1:1");
    expect(cropRatioLabel(1.1931)).toBe("1.19:1");
  });
});
