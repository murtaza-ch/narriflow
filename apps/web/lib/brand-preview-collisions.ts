import type { LogoPosition } from "@narriflow/validators";
import type { FrameRect, InterfaceZone, PlatformSafeZones } from "./platform-safe-zones";

/**
 * Collision checks of the brand studio's preview: the measured caption, title
 * and logo boxes of its one sample against a platform's interface zones. All
 * rectangles are fractions of the 9:16 frame. Pure, so the preview only
 * measures and draws.
 */

export type PreviewElement = "captions" | "title" | "logo";

export type PreviewBoxes = Partial<Record<PreviewElement, FrameRect | null>>;

export interface PreviewCollision {
  element: PreviewElement;
  zone: InterfaceZone;
}

type ClientRect = { left: number; top: number; right: number; bottom: number; width: number; height: number };

/**
 * The union of `rects` (client pixels) in fractions of `frame`, NOT clipped to
 * the frame: an element drawn partly past the edge keeps its whole size, so a
 * Fix that moves it checks the box that will actually land. Pieces under a
 * pixel are ignored; null when nothing is drawn.
 */
export function frameBox(rects: readonly ClientRect[], frame: Pick<ClientRect, "left" | "top" | "width" | "height">): FrameRect | null {
  if (frame.width <= 0 || frame.height <= 0) return null;
  const drawn = rects.filter((rect) => rect.width >= 1 && rect.height >= 1);
  if (drawn.length === 0) return null;
  const left = Math.min(...drawn.map((rect) => rect.left));
  const top = Math.min(...drawn.map((rect) => rect.top));
  const right = Math.max(...drawn.map((rect) => rect.right));
  const bottom = Math.max(...drawn.map((rect) => rect.bottom));
  return { x: (left - frame.left) / frame.width, y: (top - frame.top) / frame.height, w: (right - left) / frame.width, h: (bottom - top) / frame.height };
}

const ELEMENTS: readonly PreviewElement[] = ["captions", "title", "logo"];

/** Overlap below this share of the frame on either axis is an edge touch, not a collision. */
const TOUCH = 0.004;

function overlap(a: FrameRect, b: FrameRect): { w: number; h: number } {
  return {
    w: Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x),
    h: Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y),
  };
}

export function rectsCollide(a: FrameRect, b: FrameRect): boolean {
  const { w, h } = overlap(a, b);
  return w > TOUCH && h > TOUCH;
}

/** A Fix leaves this much air (of the frame) between the element and the interface. */
const FIX_GAP = 0.01;

/** Whether `rect` stays clear of `obstacle` with the Fix's air around it. */
function clearOf(rect: FrameRect, obstacle: FrameRect): boolean {
  const { w, h } = overlap(rect, { x: obstacle.x - FIX_GAP, y: obstacle.y - FIX_GAP, w: obstacle.w + 2 * FIX_GAP, h: obstacle.h + 2 * FIX_GAP });
  return w <= 0 || h <= 0;
}

/** Each element that sits under the platform's interface, with the zone it overlaps most. */
export function findPreviewCollisions(boxes: PreviewBoxes, platform: PlatformSafeZones): PreviewCollision[] {
  const collisions: PreviewCollision[] = [];
  for (const element of ELEMENTS) {
    const box = boxes[element];
    if (!box) continue;
    let worst: { zone: InterfaceZone; area: number } | null = null;
    for (const zone of platform.zones) {
      if (!rectsCollide(box, zone.rect)) continue;
      const { w, h } = overlap(box, zone.rect);
      if (!worst || w * h > worst.area) worst = { zone, area: w * h };
    }
    if (worst) collisions.push({ element, zone: worst.zone });
  }
  return collisions;
}

const SUBJECT: Record<PreviewElement, string> = { captions: "Captions sit", title: "The title sits", logo: "The logo sits" };
const CUT_SUBJECT: Record<PreviewElement, string> = { captions: "Captions are", title: "The title is", logo: "The logo is" };

/** "Captions sit under TikTok's caption", or "The logo is cut off at Reels' screen edge" for a cropped strip. */
export function collisionMessage(collision: PreviewCollision, platform: PlatformSafeZones): string {
  if (collision.zone.kind === "edge") return `${CUT_SUBJECT[collision.element]} cut off at ${platform.possessive} ${collision.zone.label}`;
  return `${SUBJECT[collision.element]} under ${platform.possessive} ${collision.zone.label}`;
}

/**
 * The nearest anchor (a whole percent of the frame height, within `range`)
 * at which the measured box, moved with its anchor, stays inside the frame
 * and clear of every obstacle; null when none is.
 */
export function nearestClearAnchorY({
  box,
  anchorPct,
  range,
  obstacles,
}: {
  box: FrameRect;
  anchorPct: number;
  range: readonly [number, number];
  obstacles: readonly FrameRect[];
}): number | null {
  const start = Math.round(anchorPct);
  for (let distance = 0; distance <= 100; distance += 1) {
    for (const candidate of distance === 0 ? [start] : [start - distance, start + distance]) {
      if (candidate < range[0] || candidate > range[1]) continue;
      const moved = { ...box, y: box.y + (candidate - anchorPct) / 100 };
      if (moved.y < 0 || moved.y + moved.h > 1) continue;
      if (!obstacles.every((obstacle) => clearOf(moved, obstacle))) continue;
      return candidate;
    }
  }
  return null;
}

/** The 3x3 grid in reading order. */
export const LOGO_GRID: readonly LogoPosition[] = [
  "top-left", "top-center", "top-right",
  "mid-left", "center", "mid-right",
  "bot-left", "bot-center", "bot-right",
];

/**
 * Where a logo of `size` sits at `position`: the composition plan's placement
 * (left/center/right by top/mid/bottom, `margin` in from the edges).
 */
export function logoRect(position: LogoPosition, size: { w: number; h: number }, margin: { x: number; y: number }): FrameRect {
  const [vertical, horizontal] = position.split("-");
  const x = horizontal === "left" ? margin.x : horizontal === "right" ? 1 - margin.x - size.w : (1 - size.w) / 2;
  const y = vertical === "top" ? margin.y : vertical === "bot" ? 1 - margin.y - size.h : (1 - size.h) / 2;
  return { x, y, w: size.w, h: size.h };
}

function gridDistance(a: LogoPosition, b: LogoPosition): number {
  const ia = LOGO_GRID.indexOf(a);
  const ib = LOGO_GRID.indexOf(b);
  return Math.abs((ia % 3) - (ib % 3)) + Math.abs(Math.floor(ia / 3) - Math.floor(ib / 3));
}

/**
 * The nearest edge cell of the grid where the logo is clear of every obstacle;
 * null when none is. The centre is never offered: it would cover the speaker.
 */
export function freeLogoCell({
  size,
  margin,
  current,
  obstacles,
}: {
  size: { w: number; h: number };
  margin: { x: number; y: number };
  current: LogoPosition;
  obstacles: readonly FrameRect[];
}): LogoPosition | null {
  const cells = LOGO_GRID.filter((cell) => cell !== current && cell !== "center").sort((a, b) => gridDistance(current, a) - gridDistance(current, b));
  return cells.find((cell) => {
    const rect = logoRect(cell, size, margin);
    return obstacles.every((obstacle) => clearOf(rect, obstacle));
  }) ?? null;
}
