import { MEDIA_OVERLAY_LIMITS, type StudioMediaOverlay } from "@narriflow/validators";

/**
 * The Crop dialog's box (plan §5.4 "Crop"), pure. The box is in fractions of the displayed picture,
 * as the overlay's `crop` is stored. Aspect ratios are in displayed pixels (width over height), so a
 * "1:1" box is square on screen whatever the picture's shape. Every result keeps each side at least
 * 5% of the picture and stays inside it.
 */

export type CropRect = StudioMediaOverlay["crop"];
export type CropHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export const CROP_HANDLES: readonly CropHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

export type AspectPreset = "original" | "1:1" | "9:16" | "16:9" | "4:5" | "4:3";
export type CropPresetChoice = AspectPreset | "custom";

/** The select's order: Custom first, then Original, then the named ratios. */
export const CROP_PRESETS: readonly { readonly id: CropPresetChoice; readonly label: string }[] = [
  { id: "custom", label: "Custom" },
  { id: "original", label: "Original" },
  { id: "1:1", label: "1:1" },
  { id: "9:16", label: "9:16" },
  { id: "16:9", label: "16:9" },
  { id: "4:5", label: "4:5" },
  { id: "4:3", label: "4:3" },
];

const NAMED_RATIOS: Readonly<Record<Exclude<AspectPreset, "original">, number>> = {
  "1:1": 1,
  "9:16": 9 / 16,
  "16:9": 16 / 9,
  "4:5": 4 / 5,
  "4:3": 4 / 3,
};

export interface PictureSize {
  readonly width: number;
  readonly height: number;
}

export const WHOLE_PICTURE: CropRect = { x: 0, y: 0, width: 1, height: 1 };

const MIN = MEDIA_OVERLAY_LIMITS.cropMinFraction;
/** Within half a percent of a ratio counts as that ratio. */
const RATIO_TOLERANCE = 0.005;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const tidy = (value: number) => Math.round(value * 1e6) / 1e6 || 0;

/** A preset's ratio in displayed pixels. */
export function presetRatio(preset: AspectPreset, source: PictureSize): number {
  return preset === "original" ? source.width / source.height : NAMED_RATIOS[preset];
}

/** A pixel ratio as a ratio of fractions of this picture: width fraction over height fraction. */
const fractionRatio = (aspect: number, source: PictureSize) => (aspect * source.height) / source.width;

/** Rounded to the micro-fraction and held inside the picture with the 5% minimum. */
function settle(rect: CropRect): CropRect {
  const x = clamp(tidy(rect.x), 0, 1 - MIN);
  const y = clamp(tidy(rect.y), 0, 1 - MIN);
  return { x, y, width: clamp(tidy(rect.width), MIN, tidy(1 - x)), height: clamp(tidy(rect.height), MIN, tidy(1 - y)) };
}

/**
 * The box after dragging `handle` by `delta` (fractions of the picture). Free (`aspect: null`), each
 * moved edge stops 5% short of the opposite one and at the picture's edge, so the box never flips.
 * Locked, the box keeps `aspect`: a corner pivots on the opposite corner and follows whichever axis
 * moved further; an edge handle keeps the box centred on the other axis. A locked handle that reaches
 * the picture's edge (or the minimum) stops there rather than breaking the ratio.
 */
export function resizeCrop(
  rect: CropRect,
  handle: CropHandle,
  delta: { readonly dx: number; readonly dy: number },
  options: { readonly aspect: number | null; readonly source: PictureSize },
): CropRect {
  const left = rect.x;
  const top = rect.y;
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const west = handle.includes("w");
  const east = handle.includes("e");
  const north = handle.includes("n");
  const south = handle.includes("s");

  if (options.aspect === null) {
    const nextLeft = west ? clamp(left + delta.dx, 0, right - MIN) : left;
    const nextRight = east ? clamp(right + delta.dx, left + MIN, 1) : right;
    const nextTop = north ? clamp(top + delta.dy, 0, bottom - MIN) : top;
    const nextBottom = south ? clamp(bottom + delta.dy, top + MIN, 1) : bottom;
    return settle({ x: nextLeft, y: nextTop, width: nextRight - nextLeft, height: nextBottom - nextTop });
  }

  const ratio = fractionRatio(options.aspect, options.source);
  // Smallest width that keeps both sides at 5%.
  const minWidth = Math.max(MIN, MIN * ratio);
  const horizontal = west || east;
  const vertical = north || south;

  if (horizontal && vertical) {
    const proposedWidth = east ? rect.width + delta.dx : rect.width - delta.dx;
    const proposedHeight = south ? rect.height + delta.dy : rect.height - delta.dy;
    const byWidth = proposedWidth;
    const byHeight = proposedHeight * ratio;
    const width0 = rect.width;
    let width = Math.abs(byWidth - width0) >= Math.abs(byHeight - width0) ? byWidth : byHeight;
    const roomX = east ? 1 - left : right;
    const roomY = south ? 1 - top : bottom;
    const maxWidth = Math.min(roomX, roomY * ratio);
    if (minWidth > maxWidth) return rect;
    width = clamp(width, minWidth, maxWidth);
    const height = width / ratio;
    return settle({ x: east ? left : right - width, y: south ? top : bottom - height, width, height });
  }

  if (horizontal) {
    const centreY = top + rect.height / 2;
    const proposed = east ? rect.width + delta.dx : rect.width - delta.dx;
    const maxWidth = Math.min(east ? 1 - left : right, 2 * Math.min(centreY, 1 - centreY) * ratio);
    if (minWidth > maxWidth) return rect;
    const width = clamp(proposed, minWidth, maxWidth);
    const height = width / ratio;
    return settle({ x: east ? left : right - width, y: centreY - height / 2, width, height });
  }

  const centreX = left + rect.width / 2;
  const proposed = south ? rect.height + delta.dy : rect.height - delta.dy;
  const minHeight = minWidth / ratio;
  const maxHeight = Math.min(south ? 1 - top : bottom, (2 * Math.min(centreX, 1 - centreX)) / ratio);
  if (minHeight > maxHeight) return rect;
  const height = clamp(proposed, minHeight, maxHeight);
  const width = height * ratio;
  return settle({ x: centreX - width / 2, y: south ? top : bottom - height, width, height });
}

/** The box moved by `delta` (fractions), stopping at the picture's edges. */
export function moveCrop(rect: CropRect, delta: { readonly dx: number; readonly dy: number }): CropRect {
  return settle({ ...rect, x: clamp(rect.x + delta.dx, 0, 1 - rect.width), y: clamp(rect.y + delta.dy, 0, 1 - rect.height) });
}

/** The largest box of `aspect` inside the picture, in fractions (not yet placed). */
function largestBox(aspect: number, source: PictureSize): { width: number; height: number } {
  const ratio = fractionRatio(aspect, source);
  return ratio <= 1 ? { width: ratio, height: 1 } : { width: 1, height: 1 / ratio };
}

/**
 * The largest box of `aspect` that fits the picture, centred on the current box's centre and slid
 * inside the picture. The caller never passes a preset `availableAspects` marks unavailable; if it
 * did, the box is returned unchanged.
 */
export function fitAspect(rect: CropRect, aspect: number, source: PictureSize): CropRect {
  const { width, height } = largestBox(aspect, source);
  if (width < MIN || height < MIN) return rect;
  const centreX = rect.x + rect.width / 2;
  const centreY = rect.y + rect.height / 2;
  return settle({ x: clamp(centreX - width / 2, 0, 1 - width), y: clamp(centreY - height / 2, 0, 1 - height), width, height });
}

const sameRatio = (ratio: number, target: number) => Math.abs(ratio / target - 1) <= RATIO_TOLERANCE;

/** The preset a box matches (within 0.5% of its ratio); Original wins when a named ratio also matches. */
export function matchingPreset(rect: CropRect, source: PictureSize): CropPresetChoice {
  const ratio = (rect.width * source.width) / (rect.height * source.height);
  if (sameRatio(ratio, source.width / source.height)) return "original";
  for (const [preset, target] of Object.entries(NAMED_RATIOS) as [AspectPreset, number][]) {
    if (sameRatio(ratio, target)) return preset;
  }
  return "custom";
}

export interface AspectAvailability {
  readonly preset: AspectPreset;
  readonly available: boolean;
  /** Why it is not: the picture is too narrow (tall picture) or too short (wide picture) for the ratio. */
  readonly reason: "narrow" | "short" | null;
}

/** For each preset, whether its largest box inside the picture is at least 5% of both sides. */
export function availableAspects(source: PictureSize): AspectAvailability[] {
  return (["original", "1:1", "9:16", "16:9", "4:5", "4:3"] as const).map((preset) => {
    const { width, height } = largestBox(presetRatio(preset, source), source);
    if (width < MIN) return { preset, available: false, reason: "short" };
    if (height < MIN) return { preset, available: false, reason: "narrow" };
    return { preset, available: true, reason: null };
  });
}

/** The tooltip on a preset that is not available. */
export function unavailableAspectHint(preset: AspectPreset, reason: "narrow" | "short"): string {
  return `This picture is too ${reason} for ${preset}.`;
}

/** Whether two boxes are the same crop (to the micro-fraction). */
export function sameCrop(a: CropRect, b: CropRect): boolean {
  return tidy(a.x) === tidy(b.x) && tidy(a.y) === tidy(b.y) && tidy(a.width) === tidy(b.width) && tidy(a.height) === tidy(b.height);
}
