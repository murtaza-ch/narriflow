import type { Box } from "@narriflow/caption-scene";
import type { MotionGraphicCategory } from "@narriflow/validators";

/**
 * How a Graphics panel tile's preview is framed and timed (motion-graphics spec 2.9). The recorder
 * (`scripts/motion-graphic-previews`), the dev-only render page and the panel all read this file, and the source hash
 * covers it, so a change here marks every preview stale.
 */
export const MOTION_GRAPHIC_PREVIEW_FRAME = {
  /** The canvas a graphic is built on: a 9:16 clip at 1080p. */
  canvas: { width: 1080, height: 1920 },
  /** Published size, px (recorded at twice this and scaled down). The tile's aspect is `width / height`. */
  width: 240,
  height: 144,
  aspectRatio: "5 / 3",
  fps: 30,
  /** Most bytes a clip may take (spec 2.9); the recorder lowers the quality until it fits. */
  maxClipBytes: 30 * 1024,
  /** The crop around the graphic's rest box: this share of its larger side on every side, and never narrower than `minCropWidth` canvas px. */
  margin: 0.14,
  minCropWidth: 480,
  /** The clip runs from the graphic's first frame, past the point it settles, for 2–3 s. */
  minClipMs: 2000,
  maxClipMs: 3000,
  /** After the graphic settles, the clip keeps going this long; the poster is taken this far into the hold. */
  clipTailMs: 500,
  posterTailMs: 250,
  /** A graphic has settled when nothing moves for this long. */
  stillForMs: 300,
} as const;

/** A soft, out-of-focus backdrop standing in for footage: a base colour under a few blurred colour fields. No people, no real footage. */
export interface MotionGraphicPreviewBackdrop {
  readonly base: string;
  /** Colour fields: centre (percent of the tile), radius (percent of the tile's width) and colour. */
  readonly glows: readonly { readonly x: number; readonly y: number; readonly r: number; readonly colour: string }[];
}

/** One backdrop per category, alternating dark and light so light cards and dark cards both read. */
export const MOTION_GRAPHIC_PREVIEW_BACKDROPS: Readonly<Record<MotionGraphicCategory, MotionGraphicPreviewBackdrop>> = {
  data: { base: "#1C2330", glows: [{ x: 18, y: 22, r: 70, colour: "#2F5D73" }, { x: 86, y: 84, r: 78, colour: "#3A3F6B" }, { x: 60, y: 10, r: 40, colour: "#53708A" }] },
  social: { base: "#8E7F78", glows: [{ x: 14, y: 80, r: 72, colour: "#B39484" }, { x: 88, y: 18, r: 70, colour: "#6F6A7E" }, { x: 52, y: 52, r: 36, colour: "#A08E86" }] },
  promo: { base: "#2A1A2C", glows: [{ x: 20, y: 18, r: 70, colour: "#6A2D52" }, { x: 84, y: 86, r: 74, colour: "#7A4A2A" }, { x: 70, y: 30, r: 34, colour: "#4D2F5E" }] },
  text: { base: "#B9BCB6", glows: [{ x: 16, y: 20, r: 72, colour: "#D5D7CF" }, { x: 86, y: 82, r: 76, colour: "#93A39A" }, { x: 60, y: 60, r: 34, colour: "#C7CBD1" }] },
  proof: { base: "#17241F", glows: [{ x: 18, y: 84, r: 74, colour: "#2C4A3C" }, { x: 84, y: 16, r: 70, colour: "#5B5530" }, { x: 46, y: 40, r: 34, colour: "#2A3B35" }] },
  titles: { base: "#16171B", glows: [{ x: 14, y: 26, r: 70, colour: "#4A3A26" }, { x: 88, y: 78, r: 76, colour: "#243650" }, { x: 52, y: 92, r: 40, colour: "#2C2A30" }] },
  steps: { base: "#A9B3C0", glows: [{ x: 18, y: 16, r: 72, colour: "#C9D2DE" }, { x: 84, y: 86, r: 74, colour: "#8E8FB4" }, { x: 66, y: 44, r: 34, colour: "#B8C4CF" }] },
  callouts: { base: "#2A1F1B", glows: [{ x: 16, y: 82, r: 72, colour: "#6B3A2E" }, { x: 86, y: 20, r: 70, colour: "#3E4652" }, { x: 52, y: 30, r: 34, colour: "#4A3328" }] },
};

/** The backdrop as one CSS `background`. */
export function motionGraphicPreviewBackground(backdrop: MotionGraphicPreviewBackdrop): string {
  const glows = backdrop.glows.map((glow) => `radial-gradient(circle at ${glow.x}% ${glow.y}%, ${glow.colour} 0%, transparent ${glow.r}%)`);
  return [...glows, backdrop.base].join(", ");
}

/**
 * The canvas region a preview shows: the graphic's rest box grown by the margin, widened or heightened to the tile's
 * aspect about the box's centre. It may reach past the canvas: the backdrop covers the tile, not the canvas.
 */
export function motionGraphicPreviewCrop(box: Box): { x: number; y: number; width: number; height: number } {
  const frame = MOTION_GRAPHIC_PREVIEW_FRAME;
  const aspect = frame.width / frame.height;
  const boxWidth = Math.max(1, box.x2 - box.x1);
  const boxHeight = Math.max(1, box.y2 - box.y1);
  const pad = Math.max(boxWidth, boxHeight) * frame.margin;
  let width = Math.max(frame.minCropWidth, boxWidth + 2 * pad);
  let height = boxHeight + 2 * pad;
  if (width / height > aspect) height = width / aspect;
  else width = height * aspect;
  const cx = (box.x1 + box.x2) / 2;
  const cy = (box.y1 + box.y2) / 2;
  return { x: cx - width / 2, y: cy - height / 2, width, height };
}

/**
 * When a preview's clip ends and its poster is taken, from `frames`: one signature per frame (what is drawn then, at
 * `fps` from the graphic's first frame; empty when nothing is drawn). The graphic settles at the first drawn frame that
 * stays unchanged for `stillForMs`. The clip runs past that by `clipTailMs`, kept to 2–3 s (and to the graphic); the poster is `posterTailMs`
 * into the hold. A graphic that never settles is posted at its midpoint.
 */
export function motionGraphicPreviewTimes(frames: readonly string[], fps: number = MOTION_GRAPHIC_PREVIEW_FRAME.fps): { settleMs: number | null; clipMs: number; posterMs: number } {
  const frame = MOTION_GRAPHIC_PREVIEW_FRAME;
  const still = Math.ceil((frame.stillForMs * fps) / 1000);
  let settle: number | null = null;
  for (let at = 0; at + still < frames.length && settle === null; at++) {
    if (frames[at] === "") continue;
    let unchanged = true;
    for (let next = at + 1; next <= at + still && unchanged; next++) unchanged = frames[next] === frames[at];
    if (unchanged) settle = at;
  }
  const settleMs = settle === null ? null : (settle * 1000) / fps;
  const durationMs = (frames.length * 1000) / fps;
  const clipMs = Math.min(durationMs, frame.maxClipMs, Math.max(frame.minClipMs, (settleMs ?? frame.maxClipMs) + frame.clipTailMs));
  const posterMs = settleMs === null ? durationMs / 2 : settleMs + frame.posterTailMs;
  return { settleMs, clipMs, posterMs };
}
