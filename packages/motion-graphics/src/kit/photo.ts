import { type PathCmd, type Piece, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { ImageSlotSource } from "../contract";
import { type ImageSlotWindow, markImageSlot } from "./avatar";
import { slotImagePiece } from "./image";

/**
 * Photo slots: a fixed rounded-rectangle window that an uploaded photo fills cover-fit (spec 2.6,
 * ticket 10), like `avatar` for a circle. With nothing uploaded the slot draws its placeholder: a
 * soft card in the window's shape with a small landscape glyph (hills and a sun) in its centre. The
 * placeholder is the "no upload" state, not a stub. With an upload the slot draws it instead
 * (`slotImagePiece`, on the card's track and z).
 *
 * Image pieces draw above every vector piece of their graphic, so give a photo slot the graphic's
 * highest z values; keep text and badges beside or below the window, never on it.
 */

/** A landscape glyph `size` px wide centred on (0, 0): two hills and a sun, one path, no overlaps. */
export function photoGlyphPath(size: number): PathCmd[] {
  const w = size / 2;
  const h = size * 0.36;
  const sun = size * 0.11;
  const hills: PathCmd[] = [
    ["M", -w, h],
    ["L", -w * 0.34, -h * 0.42],
    ["L", w * 0.08, h * 0.2],
    ["L", w * 0.38, -h * 0.08],
    ["L", w, h],
    ["Z"],
  ];
  // The sun sits up and to the right, clear of both hills.
  const cx = w * 0.56;
  const cy = -h * 0.92;
  const k = sun * 0.5523;
  const disc: PathCmd[] = [
    ["M", cx + sun, cy],
    ["C", cx + sun, cy + k, cx + k, cy + sun, cx, cy + sun],
    ["C", cx - k, cy + sun, cx - sun, cy + k, cx - sun, cy],
    ["C", cx - sun, cy - k, cx - k, cy - sun, cx, cy - sun],
    ["C", cx + k, cy - sun, cx + sun, cy - k, cx + sun, cy],
    ["Z"],
  ];
  return [...hills, ...disc];
}

export interface PhotoSlotOptions {
  readonly id: string;
  /** z of the card; the glyph draws at `z + 1`. */
  readonly z: number;
  readonly fromMs: number;
  readonly toMs: number;
  /** Rest centre, canvas px. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Corner radius, px. */
  readonly radius: number;
  readonly slot: string;
  readonly image: ImageSlotSource | null;
  /** The placeholder card. */
  readonly fill: string;
  /** The placeholder glyph. */
  readonly ink: string;
  /** The card's track (pivot at the window's centre). */
  readonly track: Track;
  /**
   * The glyph's track: the card's geometry with its own opacity, so the two never fade together
   * (`layeredTracks`). Defaults to the card's track, for a card that does not fade.
   */
  readonly inkTrack?: Track;
}

/** A photo slot's placeholder pieces and its image slot window. */
export function photoSlot(options: PhotoSlotOptions): { pieces: Piece[]; slot: ImageSlotWindow } {
  const { width, height } = options;
  const radius = Math.min(options.radius, width / 2, height / 2);
  const slot: ImageSlotWindow = { key: options.slot, mask: { radius }, x: options.x, y: options.y, width, height, source: options.image };
  const image = slotImagePiece(slot, { id: options.id, z: options.z, fromMs: options.fromMs, toMs: options.toMs, track: options.track });
  if (image) return { pieces: markImageSlot<Piece>([image], options.slot), slot };
  const card: ShapePiece = {
    id: options.id,
    kind: "shape",
    z: options.z,
    fromMs: options.fromMs,
    toMs: options.toMs,
    track: options.track,
    path: roundedRectPath(-width / 2, -height / 2, width, height, radius),
    fill: { colour: options.fill },
  };
  const glyph: ShapePiece = {
    id: `${options.id}:glyph`,
    kind: "shape",
    z: options.z + 1,
    fromMs: options.fromMs,
    toMs: options.toMs,
    track: options.inkTrack ?? options.track,
    path: photoGlyphPath(Math.min(width, height) * 0.34),
    fill: { colour: options.ink },
  };
  return { pieces: markImageSlot<Piece>([card, glyph], options.slot), slot };
}
