import { isAnimatedImage, mediaOverlayLastsLongEnough, type StudioMediaOverlay } from "@narriflow/validators";
import type { CompositionActiveRange, CompositionRect } from "./clip-composition-plan";

/**
 * Where a Media Overlay is drawn on one canvas (plan D4, "Geometry, defined once"). The export, the
 * preview and the Studio's gestures all read these numbers; none recomputes them from the document.
 * Every field but `rotationDeg` is an integer; `size` and `box` are even (the 4:2:0 chroma grid).
 */
export interface MediaOverlayGeometry {
  /** The displayed (upright, square-pixel) picture, in px. */
  readonly source: { readonly width: number; readonly height: number };
  /** The window cut out of `source`, in source px. */
  readonly crop: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  /** The cropped window as drawn, before rotation, in canvas px. */
  readonly size: { readonly width: number; readonly height: number };
  /** Clockwise, rounded to 0.1°. */
  readonly rotationDeg: number;
  /** The rotated picture's bounding box on the canvas. It may hang off the frame; painters clip at the edge. */
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}

export interface MediaOverlayCrop {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface MediaOverlayPlacement {
  readonly canvas: { readonly width: number; readonly height: number };
  readonly source: { readonly width: number; readonly height: number };
  readonly centerXPct: number;
  readonly centerYPct: number;
  readonly scale: number;
  readonly rotationDeg: number;
}

export class MediaOverlayGeometryError extends Error {
  constructor(readonly code: "invalid_canvas" | "invalid_source") {
    super(code === "invalid_canvas" ? "the canvas must be a positive whole size" : "the picture must be a positive whole size");
    this.name = "MediaOverlayGeometryError";
  }
}

const isWholeSize = (size: { readonly width: number; readonly height: number }) =>
  Number.isInteger(size.width) && Number.isInteger(size.height) && size.width >= 1 && size.height >= 1;

function assertSizes(input: Pick<MediaOverlayPlacement, "canvas" | "source">): void {
  if (!isWholeSize(input.canvas)) throw new MediaOverlayGeometryError("invalid_canvas");
  if (!isWholeSize(input.source)) throw new MediaOverlayGeometryError("invalid_source");
}

/** `-0` becomes `0`, so a result compares and serialises like the number it is. */
const even = (value: number) => 2 * Math.round(value / 2) || 0;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The angle as used: rounded to 0.1° (so 89.99999 is 90), with -180 written as 180. */
function roundedRotation(rotationDeg: number): number {
  const rounded = Math.round(rotationDeg * 10) / 10 || 0;
  return rounded === -180 ? 180 : rounded;
}

/** Output px per source px: the contain fit of the whole uncropped picture, times `scale`. */
function fitScale(input: Pick<MediaOverlayPlacement, "canvas" | "source" | "scale">): number {
  return Math.min(input.canvas.width / input.source.width, input.canvas.height / input.source.height) * input.scale;
}

/** The crop as source px: whole, clamped, with at least one pixel (the origin is clamped before the extent). */
function cropInSourcePixels(crop: MediaOverlayCrop, source: { readonly width: number; readonly height: number }): MediaOverlayGeometry["crop"] {
  const x = Math.min(Math.round(crop.x * source.width), source.width - 1);
  const y = Math.min(Math.round(crop.y * source.height), source.height - 1);
  return {
    x,
    y,
    width: clamp(Math.round(crop.width * source.width), 1, source.width - x),
    height: clamp(Math.round(crop.height * source.height), 1, source.height - y),
  };
}

export function mediaOverlayGeometry(input: MediaOverlayPlacement & { readonly crop: MediaOverlayCrop }): MediaOverlayGeometry {
  assertSizes(input);
  const { width: W, height: H } = input.canvas;
  const { width: sw, height: sh } = input.source;
  const { x: cx, y: cy, width: cw, height: ch } = cropInSourcePixels(input.crop, input.source);
  const k = fitScale(input);
  const w = Math.max(2, even(cw * k));
  const h = Math.max(2, even(ch * k));
  const rotationDeg = roundedRotation(input.rotationDeg);
  let bw = w;
  let bh = h;
  if (Math.abs(rotationDeg) === 90) {
    bw = h;
    bh = w;
  } else if (rotationDeg !== 0 && rotationDeg !== 180) {
    const t = (rotationDeg * Math.PI) / 180;
    const cos = Math.abs(Math.cos(t));
    const sin = Math.abs(Math.sin(t));
    bw = 2 * Math.ceil((w * cos + h * sin) / 2);
    bh = 2 * Math.ceil((w * sin + h * cos) / 2);
  }
  return {
    source: { width: sw, height: sh },
    crop: { x: cx, y: cy, width: cw, height: ch },
    size: { width: w, height: h },
    rotationDeg,
    box: {
      x: even((W * input.centerXPct) / 100 - bw / 2),
      y: even((H * input.centerYPct) / 100 - bh / 2),
      width: bw,
      height: bh,
    },
  };
}

/**
 * The centre (in %) that keeps what remains of the picture where it was when the crop changes from
 * `from` to `to`: the old centre moved by the offset between the centres of the retained source pixels
 * (the same rounded, clamped rectangles `mediaOverlayGeometry` uses), times the fit scale,
 * turned by the rotation, then clamped to 0..100 on each axis. `clamped` says the clamp acted, in
 * which case the picture shifts by the clamped amount and cropping back does not restore the centre.
 */
export function mediaOverlayCenterAfterCrop(
  input: MediaOverlayPlacement & { readonly from: MediaOverlayCrop; readonly to: MediaOverlayCrop },
): { centerXPct: number; centerYPct: number; clamped: boolean } {
  assertSizes(input);
  const k = fitScale(input);
  // Centres of the source pixels geometry keeps, so the retained pixels do not move when a crop rounds or clamps.
  const from = cropInSourcePixels(input.from, input.source);
  const to = cropInSourcePixels(input.to, input.source);
  const dx = (to.x + to.width / 2 - (from.x + from.width / 2)) * k;
  const dy = (to.y + to.height / 2 - (from.y + from.height / 2)) * k;
  // Clockwise on screen (y grows downward) is the standard rotation matrix.
  const t = (roundedRotation(input.rotationDeg) * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  const x = input.centerXPct + ((dx * cos - dy * sin) / input.canvas.width) * 100;
  const y = input.centerYPct + ((dx * sin + dy * cos) / input.canvas.height) * 100;
  const centerXPct = clamp(x, 0, 100);
  const centerYPct = clamp(y, 0, 100);
  return { centerXPct, centerYPct, clamped: centerXPct !== x || centerYPct !== y };
}

export type VisualMediaKind = "image" | "animated-image" | "video";

export function visualMediaKind(asset: { kind: "image" | "video"; contentType: string }): VisualMediaKind {
  if (asset.kind === "video") return "video";
  return isAnimatedImage(asset) ? "animated-image" : "image";
}

/**
 * What the caller knows about one overlay file, keyed `<asset id>:<fingerprint>` in
 * `assets.mediaOverlays`. An unavailable entry keeps the size it had (a deleted row keeps it) so the
 * preview can still draw its placeholder.
 */
export type MediaOverlayAvailability =
  | { readonly state: "missing" | "pending" | "failed"; readonly width?: number; readonly height?: number }
  | {
      readonly state: "available";
      readonly ref: string;
      readonly kind: VisualMediaKind;
      readonly width: number;
      readonly height: number;
      readonly durationSec: number | null;
    };

/** A Media Overlay on one target, between the scene stack (B-roll 20, inserted scenes 25) and Text (30). */
export interface CompositionMediaOverlayVisualLayer {
  /** `layer:media-overlay:<overlayId>:<targetId>`, plus `:scene-slice:<n>` when Scene Blocks slice it. */
  readonly id: string;
  readonly kind: "media-overlay";
  readonly overlayId: string;
  readonly mediaKind: VisualMediaKind;
  readonly sourceRef: string;
  /** Composition clock. */
  readonly activeRange: CompositionActiveRange;
  /** Media time at this slice's start, for every kind: the overlay's own plus the base time before the slice.
   * Not reduced modulo an animated image's loop; its frame schedule does that. */
  readonly sourceStartSec: number;
  /** One loop of an animated image; null for a still or a video. */
  readonly loopDurationSec: number | null;
  readonly geometry: MediaOverlayGeometry;
  readonly audio: "none";
  /** The full frame, so the shared layer checks hold; `geometry.box` is where it is drawn. */
  readonly destination: CompositionRect;
  readonly zIndex: 28;
}

/** Where the preview draws a box for an overlay whose file cannot be shown. The export ignores it. */
export interface CompositionMediaOverlayPlaceholder {
  readonly overlayId: string;
  readonly targetId: string;
  /** Composition clock, one range per Scene Block slice. */
  readonly slices: readonly CompositionActiveRange[];
  readonly geometry: MediaOverlayGeometry;
}

/** The size a placeholder assumes when the file's own is unknown. */
export const MEDIA_OVERLAY_FALLBACK_SIZE = { width: 1920, height: 1080 } as const;

export interface UnplannedMediaOverlay {
  readonly overlay: StudioMediaOverlay;
  readonly pending: boolean;
  /** Base edited seconds, clamped to the edited duration. */
  readonly range: CompositionActiveRange;
  readonly geometry: MediaOverlayGeometry;
}

/**
 * The document's Media Overlays on one target, in document order, with base edited ranges (Scene
 * Blocks slice them later). An overlay with nothing left inside the edited duration is skipped. An
 * overlay whose file is not available, or a video with under 0.5 s of media after its in-point,
 * draws nothing and is returned in `unavailable` with the geometry of the size it still has.
 */
export function planMediaOverlaysForTarget(input: {
  readonly overlays: readonly StudioMediaOverlay[];
  readonly availability: Readonly<Record<string, MediaOverlayAvailability>> | undefined;
  readonly target: { readonly id: string; readonly width: number; readonly height: number };
  readonly durationSec: number;
}): { layers: CompositionMediaOverlayVisualLayer[]; unavailable: UnplannedMediaOverlay[] } {
  const canvas = { width: input.target.width, height: input.target.height };
  const layers: CompositionMediaOverlayVisualLayer[] = [];
  const unavailable: UnplannedMediaOverlay[] = [];
  for (const overlay of input.overlays) {
    const startSec = Math.max(0, Math.min(input.durationSec, overlay.startSec));
    let endSec = Math.max(startSec, Math.min(input.durationSec, overlay.endSec));
    if (endSec <= startSec) continue;
    const entry = input.availability?.[`${overlay.asset.id}:${overlay.asset.fingerprint}`];
    const geometryFor = (source: { width: number; height: number }) =>
      mediaOverlayGeometry({ ...overlay, canvas, source });
    const knownSize =
      entry && entry.width !== undefined && entry.height !== undefined && isWholeSize({ width: entry.width, height: entry.height })
        ? { width: entry.width, height: entry.height }
        : null;
    const skip = (pending: boolean) =>
      unavailable.push({
        overlay,
        pending,
        range: { startSec, endSec },
        geometry: geometryFor(knownSize ?? MEDIA_OVERLAY_FALLBACK_SIZE),
      });
    if (entry?.state !== "available" || !knownSize) {
      skip(entry?.state === "pending");
      continue;
    }
    const animated = entry.kind === "animated-image" && entry.durationSec !== null && entry.durationSec > 0;
    const mediaKind: VisualMediaKind = entry.kind === "animated-image" && !animated ? "image" : entry.kind;
    if (mediaKind === "video" && entry.durationSec !== null) {
      const remainingSec = entry.durationSec - overlay.sourceStartSec;
      if (!mediaOverlayLastsLongEnough(overlay.sourceStartSec, entry.durationSec)) {
        skip(false);
        continue;
      }
      endSec = Math.min(endSec, startSec + remainingSec);
    }
    layers.push({
      id: `layer:media-overlay:${overlay.id}:${input.target.id}`,
      kind: "media-overlay",
      overlayId: overlay.id,
      mediaKind,
      sourceRef: entry.ref,
      activeRange: { startSec, endSec },
      sourceStartSec: overlay.sourceStartSec,
      loopDurationSec: animated ? entry.durationSec : null,
      geometry: geometryFor(knownSize),
      audio: "none",
      destination: { x: 0, y: 0, ...canvas },
      zIndex: 28,
    });
  }
  return { layers, unavailable };
}
