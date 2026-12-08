import {
  interpolateCompositionCropTrack,
  type CompositionRect,
  type CompositionSourceVideoLayer,
  type CompositionTargetPlan,
} from "@narriflow/composition-plan";
import { compositionSceneAt } from "./composition-preview-adapter";

/**
 * What the footage canvas draws at one instant (parity-plan §3.2, compose pass): the scene's background and its
 * source tiles, read from the composition plan the export reads. Pure: no DOM, no WebGL, so every layout's geometry is
 * checked without a browser. Rectangles are in canvas (output) pixels; source rectangles are fractions of the source
 * frame, y down.
 */

/** Straight-alpha colour, each channel 0..1. */
export type FootageRgba = readonly [number, number, number, number];

/** A window of the source frame as fractions of its width and height (0..1, y down). */
export interface FootageUvRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type FootageBackground =
  | { readonly kind: "color"; readonly destination: CompositionRect; readonly color: FootageRgba }
  /** The clip's image, cover-fit and centred (CSS `background-size: cover`), over its fallback colour. */
  | { readonly kind: "image"; readonly destination: CompositionRect; readonly url: string; readonly fallbackColor: FootageRgba }
  /**
   * The frame, cover-fit and centred on the destination (the export's `force_original_aspect_ratio=increase,crop`),
   * blurred at `sigmaPx` canvas pixels with the edge pixels repeated (FFmpeg's gblur). Sigma 0 shows it sharp.
   */
  | { readonly kind: "blur"; readonly destination: CompositionRect; readonly sourceUv: FootageUvRect; readonly sigmaPx: number };

/** One source layer: a window of the frame drawn into a rectangle, with rounded corners when `radiusPx` > 0. */
export interface FootageTile {
  readonly id: string;
  readonly destination: CompositionRect;
  readonly sourceUv: FootageUvRect;
  readonly radiusPx: number;
  readonly opacity: number;
}

export interface FootageDrawList {
  readonly canvas: { readonly width: number; readonly height: number };
  /** Null: the canvas stays transparent behind the tiles (Fill, an inserted scene, an audiogram). */
  readonly background: FootageBackground | null;
  /** Back to front. */
  readonly tiles: readonly FootageTile[];
}

export interface FootageSource {
  /** The plan's target: its canvas and scenes. */
  readonly target: Pick<CompositionTargetPlan, "canvas" | "scenes">;
  readonly editedDurationSec: number;
  /** The plan's source dimensions: the space its crops are in (not the proxy's own size). */
  readonly sourceDims: { readonly width: number; readonly height: number };
  /** The clip's background image, used where a scene's background is the image. */
  readonly backgroundImageUrl: string | null;
}

const BLACK: FootageRgba = [0, 0, 0, 1];

/** A CSS hex colour (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`); anything else reads as opaque black. */
export function parseFootageColor(value: string): FootageRgba {
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu.exec(value.trim())?.[1];
  if (!hex) return BLACK;
  const full = hex.length <= 4 ? [...hex].map((digit) => digit + digit).join("") : hex;
  const channel = (index: number) => Number.parseInt(full.slice(index * 2, index * 2 + 2), 16) / 255;
  return [channel(0), channel(1), channel(2), full.length === 8 ? channel(3) : 1];
}

/** The centred window of a `source`-shaped picture that covers a `box`-shaped area (CSS `object-fit: cover`). */
export function coverUvRect(
  source: { readonly width: number; readonly height: number },
  box: { readonly width: number; readonly height: number },
): FootageUvRect {
  if (!(source.width > 0 && source.height > 0 && box.width > 0 && box.height > 0)) {
    return { x: 0, y: 0, width: 1, height: 1 };
  }
  const sourceAspect = source.width / source.height;
  const boxAspect = box.width / box.height;
  if (sourceAspect > boxAspect) {
    const width = boxAspect / sourceAspect;
    return { x: (1 - width) / 2, y: 0, width, height: 1 };
  }
  const height = sourceAspect / boxAspect;
  return { x: 0, y: (1 - height) / 2, width: 1, height };
}

function sourceTile(
  layer: CompositionSourceVideoLayer,
  sourceDims: { readonly width: number; readonly height: number },
  timeSec: number,
): FootageTile {
  const crop = interpolateCompositionCropTrack(layer.sourceCrop, layer.sourceCropTrack, timeSec);
  return {
    id: layer.id,
    destination: layer.destination,
    sourceUv: {
      x: crop.x / sourceDims.width,
      y: crop.y / sourceDims.height,
      width: crop.width / sourceDims.width,
      height: crop.height / sourceDims.height,
    },
    radiusPx: layer.mask?.radiusPx ?? 0,
    opacity: layer.opacity,
  };
}

/**
 * The draw list at composition time `timeSec`: the scene `adoptCompositionPreview` shows then, its background, and its
 * source tiles in z order with each crop track sampled at that time. An inserted scene or an audiogram draws nothing
 * (the DOM draws the inserted scene; the Studio has never previewed the audiogram's waveform).
 */
export function footageDrawList(source: FootageSource, timeSec: number): FootageDrawList {
  const { target, sourceDims } = source;
  const canvas = { width: target.canvas.width, height: target.canvas.height };
  const time = Math.max(0, Math.min(timeSec, source.editedDurationSec));
  const scene = compositionSceneAt(target.scenes, time);
  if (!scene) return { canvas, background: null, tiles: [] };
  const hasSource = sourceDims.width > 0 && sourceDims.height > 0;

  let background: FootageBackground | null = null;
  const sources: CompositionSourceVideoLayer[] = [];
  for (const layer of scene.layers) {
    if (layer.kind === "source-video") {
      if (hasSource) sources.push(layer);
      continue;
    }
    if (layer.kind !== "background") continue;
    const { fill, destination } = layer;
    if (fill.kind === "color") {
      background = { kind: "color", destination, color: parseFootageColor(fill.color) };
    } else if (fill.kind === "image") {
      background = source.backgroundImageUrl
        ? { kind: "image", destination, url: source.backgroundImageUrl, fallbackColor: parseFootageColor(fill.fallbackColor) }
        : { kind: "color", destination, color: parseFootageColor(fill.fallbackColor) };
    } else {
      background = hasSource
        ? { kind: "blur", destination, sourceUv: coverUvRect(sourceDims, destination), sigmaPx: Math.max(0, fill.sigmaPx) }
        : { kind: "color", destination, color: BLACK };
    }
  }
  // Stable: tiles with the same z keep the plan's order.
  const tiles = sources
    .map((layer, index) => ({ layer, index }))
    .sort((left, right) => left.layer.zIndex - right.layer.zIndex || left.index - right.index)
    .map(({ layer }) => sourceTile(layer, sourceDims, time));
  return { canvas, background, tiles };
}

const sameRect = (left: CompositionRect | FootageUvRect, right: CompositionRect | FootageUvRect): boolean =>
  left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height;

const sameColor = (left: FootageRgba, right: FootageRgba): boolean => left.every((value, index) => value === right[index]);

function sameBackground(left: FootageBackground | null, right: FootageBackground | null): boolean {
  if (left === right) return true;
  if (!left || !right || left.kind !== right.kind || !sameRect(left.destination, right.destination)) return false;
  switch (left.kind) {
    case "color":
      return sameColor(left.color, (right as typeof left).color);
    case "image":
      return left.url === (right as typeof left).url && sameColor(left.fallbackColor, (right as typeof left).fallbackColor);
    case "blur":
      return left.sigmaPx === (right as typeof left).sigmaPx && sameRect(left.sourceUv, (right as typeof left).sourceUv);
  }
}

/** Whether two draw lists draw the same picture from the same frame: a paused redraw with an equal list is skipped. */
export function sameFootageDrawList(left: FootageDrawList | null, right: FootageDrawList | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.canvas.width === right.canvas.width &&
    left.canvas.height === right.canvas.height &&
    sameBackground(left.background, right.background) &&
    left.tiles.length === right.tiles.length &&
    left.tiles.every((tile, index) => {
      const other = right.tiles[index]!;
      return (
        tile.id === other.id &&
        tile.radiusPx === other.radiusPx &&
        tile.opacity === other.opacity &&
        sameRect(tile.destination, other.destination) &&
        sameRect(tile.sourceUv, other.sourceUv)
      );
    })
  );
}

/** Whether the list samples the video frame (a tile, or a blurred background). */
export function footageUsesVideo(list: FootageDrawList): boolean {
  return list.tiles.length > 0 || list.background?.kind === "blur";
}
