import { ellipsePath, type Measure, type Piece, roundedRectPath, type Track } from "@narriflow/caption-scene";
import type { ImageSlotSource } from "../contract";
import { type ImageSlotWindow, initials, markImageSlot } from "./avatar";
import { slotImagePiece } from "./image";
import { blockTextPiece, type GraphicFace } from "./text";

/**
 * Rounded avatar tiles: an avatar image slot masked as a rounded square (`imageShape: "rounded"`),
 * the square counterpart of `avatar`'s disc. With an upload the tile draws it cover-fit
 * (`slotImagePiece`, on the tile's track and z); with nothing uploaded it draws its placeholder: a
 * rounded tile with the initials of the adjacent name, or a head-and-shoulders glyph when the name
 * has no letters. Give it the graphic's highest z values (images are topmost) and keep text beside it.
 */

export interface AvatarTileOptions {
  readonly id: string;
  /** z of the tile; the initials draw at `z + 1`. */
  readonly z: number;
  readonly fromMs: number;
  readonly toMs: number;
  /** Rest centre, canvas px. */
  readonly x: number;
  readonly y: number;
  /** Side of the square window, px. */
  readonly size: number;
  /** Corner radius, px (clamped to half the side). */
  readonly radius: number;
  readonly name: string;
  readonly slot: string;
  readonly image: ImageSlotSource | null;
  readonly fill: string;
  readonly ink: string;
  readonly font: GraphicFace;
  /** The tile's track (pivot at its centre). */
  readonly track: Track;
  /** The initials' (or glyph's) track: the tile's geometry with its own opacity. Defaults to the tile's track. */
  readonly inkTrack?: Track;
  readonly language?: string | null;
}

/** A rounded avatar tile's placeholder pieces (or its uploaded image) and its image slot window. */
export function avatarTile(options: AvatarTileOptions, measure: Measure): { pieces: Piece[]; slot: ImageSlotWindow } {
  const { size } = options;
  const radius = Math.min(options.radius, size / 2);
  const slot: ImageSlotWindow = { key: options.slot, mask: { radius }, x: options.x, y: options.y, width: size, height: size, source: options.image };
  const image = slotImagePiece(slot, { id: options.id, z: options.z, fromMs: options.fromMs, toMs: options.toMs, track: options.track });
  if (image) return { pieces: markImageSlot<Piece>([image], options.slot), slot };
  const half = size / 2;
  const pieces: Piece[] = [{
    id: options.id,
    kind: "shape",
    z: options.z,
    fromMs: options.fromMs,
    toMs: options.toMs,
    track: options.track,
    path: roundedRectPath(-half, -half, size, size, radius),
    fill: { colour: options.fill },
  }];
  const inkTrack = options.inkTrack ?? options.track;
  const letters = initials(options.name);
  if (letters) {
    const sizePx = size * (letters.length > 1 ? 0.4 : 0.46);
    const width = measure(letters, options.font.face, sizePx, 0).advance;
    const shrink = width > size * 0.74 ? (size * 0.74) / width : 1;
    // Optically centred: the cap height straddles the tile's centre.
    const baseline = (options.font.capHeight * sizePx * shrink) / 2;
    pieces.push(blockTextPiece({ font: options.font, sizePx: sizePx * shrink, letterSpacingEm: 0 }, {
      id: `${options.id}:initials`,
      z: options.z + 1,
      fromMs: options.fromMs,
      toMs: options.toMs,
      text: letters,
      fill: options.ink,
      anchor: "baseline-center",
      track: inkTrack,
      origin: { dx: 0, dy: -baseline },
      language: options.language ?? null,
    }));
  } else {
    const r = half;
    pieces.push({
      id: `${options.id}:glyph`,
      kind: "shape",
      z: options.z + 1,
      fromMs: options.fromMs,
      toMs: options.toMs,
      track: inkTrack,
      path: [
        ...ellipsePath(0, -r * 0.2, r * 0.3, r * 0.3),
        ["M", -r * 0.56, r * 0.62],
        ["C", -r * 0.56, r * 0.26, -r * 0.3, r * 0.14, 0, r * 0.14],
        ["C", r * 0.3, r * 0.14, r * 0.56, r * 0.26, r * 0.56, r * 0.62],
        ["Z"],
      ],
      fill: { colour: options.ink },
    });
  }
  return { pieces: markImageSlot(pieces, options.slot), slot };
}
