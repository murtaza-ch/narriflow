import type { FitCropRatio, NormalizedRect } from "@narriflow/validators";

/**
 * The Crop dialog's geometry as pure functions. Everything is in source pixels against a frame of the source's
 * size; one rectangle is locked to a pixel ratio (the tile's shape, or Fit's crop ratio) and can move and resize
 * inside the frame. Applying converts it to the source-normalized rect a scene edit stores.
 */

export interface CropFrame {
  readonly width: number;
  readonly height: number;
}

export interface CropRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type CropHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export const CROP_HANDLES: readonly CropHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** The smallest crop, as a share of the frame's width. */
export const CROP_MIN_WIDTH_SHARE = 0.08;

const FIT_CROP_RATIOS: Record<Exclude<FitCropRatio, "original">, number> = { "4:3": 4 / 3, "1:1": 1 };

/** The pixel ratio Fit's crop ratio asks for; Original is the source's own shape. */
export function fitCropPixelRatio(fitCrop: FitCropRatio, frame: CropFrame): number {
  return fitCrop === "original" ? frame.width / frame.height : FIT_CROP_RATIOS[fitCrop];
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** Moves `rect` by a pixel delta, stopping at the frame's edges. */
export function moveCropRect(rect: CropRect, dx: number, dy: number, frame: CropFrame): CropRect {
  return {
    ...rect,
    x: clamp(rect.x + dx, 0, frame.width - rect.width),
    y: clamp(rect.y + dy, 0, frame.height - rect.height),
  };
}

/**
 * A rect of `ratio` with the same centre and about the same area as `rect`, shrunk to fit and slid back inside
 * the frame. Used when the ratio changes (Fit's presets) and to snap the opening crop to the exact ratio.
 */
export function cropRectWithRatio(rect: CropRect, ratio: number, frame: CropFrame): CropRect {
  let width = Math.sqrt(rect.width * rect.height * ratio);
  let height = width / ratio;
  if (width > frame.width) {
    width = frame.width;
    height = width / ratio;
  }
  if (height > frame.height) {
    height = frame.height;
    width = height * ratio;
  }
  const centreX = rect.x + rect.width / 2;
  const centreY = rect.y + rect.height / 2;
  return {
    x: clamp(centreX - width / 2, 0, frame.width - width),
    y: clamp(centreY - height / 2, 0, frame.height - height),
    width,
    height,
  };
}

/**
 * Drags one handle of `rect` to `point` (frame pixels) keeping `ratio`. A corner anchors the opposite corner;
 * an edge anchors the opposite edge and grows around the rect's centre on the other axis. The result never
 * leaves the frame or drops under the minimum width.
 */
export function resizeCropRect(
  rect: CropRect,
  handle: CropHandle,
  point: { readonly x: number; readonly y: number },
  ratio: number,
  frame: CropFrame,
): CropRect {
  const minWidth = Math.min(frame.width * CROP_MIN_WIDTH_SHARE, frame.height * ratio);
  const east = handle.includes("e");
  const west = handle.includes("w");
  const south = handle.includes("s");
  const north = handle.includes("n");
  const centreX = rect.x + rect.width / 2;
  const centreY = rect.y + rect.height / 2;

  if ((east || west) && (south || north)) {
    const anchorX = east ? rect.x : rect.x + rect.width;
    const anchorY = south ? rect.y : rect.y + rect.height;
    const wanted = Math.max((east ? point.x - anchorX : anchorX - point.x), (south ? point.y - anchorY : anchorY - point.y) * ratio);
    const room = Math.min(east ? frame.width - anchorX : anchorX, (south ? frame.height - anchorY : anchorY) * ratio);
    const width = clamp(wanted, Math.min(minWidth, room), room);
    const height = width / ratio;
    return { x: east ? anchorX : anchorX - width, y: south ? anchorY : anchorY - height, width, height };
  }

  if (east || west) {
    const anchorX = east ? rect.x : rect.x + rect.width;
    const room = Math.min(east ? frame.width - anchorX : anchorX, 2 * Math.min(centreY, frame.height - centreY) * ratio);
    const width = clamp(east ? point.x - anchorX : anchorX - point.x, Math.min(minWidth, room), room);
    const height = width / ratio;
    return { x: east ? anchorX : anchorX - width, y: centreY - height / 2, width, height };
  }

  const anchorY = south ? rect.y : rect.y + rect.height;
  const room = Math.min(south ? frame.height - anchorY : anchorY, (2 * Math.min(centreX, frame.width - centreX)) / ratio);
  const height = clamp(south ? point.y - anchorY : anchorY - point.y, Math.min(minWidth / ratio, room), room);
  const width = height * ratio;
  return { x: centreX - width / 2, y: south ? anchorY : anchorY - height, width, height };
}

const round4 = (value: number) => Math.round(value * 10000) / 10000;

/** The source-normalized rect a scene edit stores: four decimals, always inside the frame. */
export function cropRectToNormalized(rect: CropRect, frame: CropFrame): NormalizedRect {
  const x = clamp(round4(rect.x / frame.width), 0, 0.99);
  const y = clamp(round4(rect.y / frame.height), 0, 0.99);
  return {
    x,
    y,
    w: Math.max(Math.min(round4(rect.width / frame.width), 1 - x), 0.001),
    h: Math.max(Math.min(round4(rect.height / frame.height), 1 - y), 0.001),
  };
}

/** A source-pixel rect as fractions of the frame, for drawing it over the frame image. */
export function cropRectShares(rect: CropRect, frame: CropFrame) {
  return {
    left: `${(rect.x / frame.width) * 100}%`,
    top: `${(rect.y / frame.height) * 100}%`,
    width: `${(rect.width / frame.width) * 100}%`,
    height: `${(rect.height / frame.height) * 100}%`,
  };
}

/** "9:16", "15:8" or, when the shape has no small ratio (a padded tile), "1.12:1". */
export function cropRatioLabel(ratio: number): string {
  for (let denominator = 1; denominator <= 16; denominator += 1) {
    const numerator = Math.round(ratio * denominator);
    if (numerator > 0 && Math.abs(numerator / denominator - ratio) < 0.004) return `${numerator}:${denominator}`;
  }
  return `${ratio.toFixed(2)}:1`;
}
