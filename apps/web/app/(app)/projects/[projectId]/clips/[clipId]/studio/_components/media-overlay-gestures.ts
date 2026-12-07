import type { MediaOverlayGeometry } from "@narriflow/composition-plan";
import { MEDIA_OVERLAY_LIMITS } from "@narriflow/validators";
import { normalizeRotationDeg } from "./media-overlay-commands";
import { computeSnap, type SnapGuide } from "./snap-guides";

/**
 * What the canvas gestures on a Media Overlay do to it (plan §5.4 "On the canvas"). Every function
 * works in canvas pixels from the plan's geometry and returns document values; a gesture starts from
 * the overlay as it was when the pointer went down. No DOM here.
 */

export interface CanvasPoint {
  readonly x: number;
  readonly y: number;
}

export type OverlayCorner = "nw" | "ne" | "se" | "sw";
export const OVERLAY_CORNERS: readonly OverlayCorner[] = ["nw", "ne", "se", "sw"];

/** The rotate grip snaps to these angles when it comes within `ROTATION_SNAP_DEG` of one. */
export const ROTATION_SNAPS_DEG = [0, 45, -45, 90, -90, 180] as const;
export const ROTATION_SNAP_DEG = 3;
/** With Shift held the grip turns in these steps. */
export const ROTATION_STEP_DEG = 15;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const hundredth = (value: number) => Math.round(value * 100) / 100 || 0;

/**
 * A drag by `delta` canvas px: the centre in percent of the frame, snapped to the frame's guide lines
 * (`computeSnap`, the Text Layer's guides) when `snap` is on, and kept between 0 and 100 on each axis.
 */
export function dragOverlay(
  start: { readonly centerXPct: number; readonly centerYPct: number; readonly canvas: { readonly width: number; readonly height: number } },
  delta: CanvasPoint,
  snap: boolean,
): { centerXPct: number; centerYPct: number; guides: SnapGuide[] } {
  const rawX = start.centerXPct + (delta.x / start.canvas.width) * 100;
  const rawY = start.centerYPct + (delta.y / start.canvas.height) * 100;
  const snapped = snap ? computeSnap(rawX, rawY) : { x: rawX, y: rawY, guides: [] };
  return {
    centerXPct: hundredth(clamp(snapped.x, 0, 100)),
    centerYPct: hundredth(clamp(snapped.y, 0, 100)),
    guides: snapped.guides,
  };
}

/** The drawn rectangle's centre and its four corners on the canvas, turned with the overlay. */
export function overlayFrame(geometry: Pick<MediaOverlayGeometry, "size" | "box" | "rotationDeg">): { center: CanvasPoint; corners: Record<OverlayCorner, CanvasPoint> } {
  const center = { x: geometry.box.x + geometry.box.width / 2, y: geometry.box.y + geometry.box.height / 2 };
  const t = (geometry.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  const halfW = geometry.size.width / 2;
  const halfH = geometry.size.height / 2;
  // Clockwise on screen (y grows downward) is the standard rotation matrix.
  const at = (lx: number, ly: number) => ({ x: center.x + lx * cos - ly * sin, y: center.y + lx * sin + ly * cos });
  return { center, corners: { nw: at(-halfW, -halfH), ne: at(halfW, -halfH), se: at(halfW, halfH), sw: at(-halfW, halfH) } };
}

/**
 * A corner grip: uniform scale about the centre. The factor is how far the pointer has travelled along
 * the grabbed corner's diagonal (measured in the overlay's rotated space, so moving across the diagonal
 * changes nothing), relative to where the corner was at the press. Held between 0.05 and 2.
 */
export function cornerScaleOverlay(start: { readonly scale: number; readonly center: CanvasPoint; readonly corner: CanvasPoint }, pointer: CanvasPoint): number {
  const ax = start.corner.x - start.center.x;
  const ay = start.corner.y - start.center.y;
  const reach = ax * ax + ay * ay;
  const factor = reach > 0 ? ((pointer.x - start.center.x) * ax + (pointer.y - start.center.y) * ay) / reach : Number.NaN;
  if (!Number.isFinite(factor)) return start.scale;
  return clamp(Math.round(start.scale * factor * 1000) / 1000, MEDIA_OVERLAY_LIMITS.scaleMin, MEDIA_OVERLAY_LIMITS.scaleMax);
}

/** The shorter way round between two angles, in degrees (0 to 180). */
function angleBetween(a: number, b: number): number {
  return Math.abs(((((a - b) % 360) + 540) % 360) - 180);
}

/**
 * The rotate grip: the pointer's angle about the centre, with straight up as 0° and clockwise positive.
 * It snaps to 0, ±45, ±90 and 180 within 3°; with Shift it turns in 15° steps. Normalised to (−180, 180].
 */
export function rotateOverlay(center: CanvasPoint, pointer: CanvasPoint, options: { readonly shift: boolean }): number {
  const raw = (Math.atan2(pointer.y - center.y, pointer.x - center.x) * 180) / Math.PI + 90;
  let degrees = normalizeRotationDeg(raw);
  if (options.shift) {
    degrees = Math.round(degrees / ROTATION_STEP_DEG) * ROTATION_STEP_DEG;
  } else {
    const snap = ROTATION_SNAPS_DEG.find((angle) => angleBetween(degrees, angle) <= ROTATION_SNAP_DEG);
    if (snap !== undefined) degrees = snap;
  }
  return normalizeRotationDeg(degrees);
}

/** Where each corner points from the centre on an unrotated square, clockwise from +x (screen y down). */
const CORNER_DIRECTION_DEG: Record<OverlayCorner, number> = { nw: -135, ne: -45, se: 45, sw: 135 };

/** The resize cursor for a corner grip, turned with the overlay to the nearest 45°. */
export function cornerCursor(corner: OverlayCorner, rotationDeg: number): "ew-resize" | "nwse-resize" | "ns-resize" | "nesw-resize" {
  const axis = (((Math.round((CORNER_DIRECTION_DEG[corner] + rotationDeg) / 45) * 45) % 180) + 180) % 180;
  if (axis === 0) return "ew-resize";
  if (axis === 45) return "nwse-resize";
  if (axis === 90) return "ns-resize";
  return "nesw-resize";
}

/**
 * Where the floating Crop button goes, in preview px (its top-left): centred under the overlay's
 * bounding box, or above it when the rotate grip points down or there is no room below, and always
 * inside the preview. Upright whatever the overlay's angle.
 */
export function cropButtonPlacement(input: {
  /** The rotated overlay's bounding box, preview px. */
  readonly box: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
  readonly preview: { readonly width: number; readonly height: number };
  readonly button: { readonly width: number; readonly height: number };
  readonly rotationDeg: number;
  /** Space between the box and the button. */
  readonly gap: number;
}): { left: number; top: number } {
  const { box, preview, button, gap } = input;
  const margin = 8;
  const below = box.top + box.height + gap;
  const above = box.top - gap - button.height;
  const fitsBelow = below + button.height <= preview.height - margin;
  const fitsAbove = above >= margin;
  // The grip points down past ±90°, so the button prefers the other side.
  const preferAbove = Math.abs(input.rotationDeg) > 90;
  let top: number;
  if (preferAbove ? fitsAbove : !fitsBelow && fitsAbove) top = above;
  else if (fitsBelow) top = below;
  else top = preview.height - margin - button.height;
  const centre = box.left + box.width / 2;
  return {
    left: clamp(centre - button.width / 2, margin, Math.max(margin, preview.width - margin - button.width)),
    top: clamp(top, margin, Math.max(margin, preview.height - margin - button.height)),
  };
}
