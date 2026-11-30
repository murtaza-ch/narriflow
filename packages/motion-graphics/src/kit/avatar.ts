import { ellipsePath, type Measure, type Piece, type Track } from "@narriflow/caption-scene";
import type { ImageSlotSource } from "../contract";
import { slotImagePiece } from "./image";
import { blockTextPiece, type GraphicFace } from "./text";

/**
 * Avatars and image slots. An image slot is a fixed window (circle or rounded rectangle) that an
 * uploaded image fills cover-fit (spec 2.6). With an upload the slot draws it (`slotImagePiece`,
 * on the disc's track and z); with nothing uploaded it draws its placeholder: for an avatar, a disc
 * with the initials of the adjacent name (a person glyph when the name has no letters). The
 * placeholder is the "no upload" state, not a stub.
 */

/** Where an image slot's window sits, canvas px, and how it is masked (`slotImagePiece` draws an upload in it). */
export interface ImageSlotWindow {
  readonly key: string;
  readonly mask: "circle" | { readonly radius: number };
  /** Centre and size of the window at rest. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly source: ImageSlotSource | null;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const firstGrapheme = (word: string) => graphemes.segment(word)[Symbol.iterator]().next().value?.segment ?? "";

/**
 * Up to two initials of `name`: the first letters of its first and last words, upper-cased without a
 * locale (so the Studio and the worker agree). Words that start with no letter or digit are skipped.
 */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/u).filter((word) => /^[\p{L}\p{N}]/u.test(word));
  if (words.length === 0) return "";
  const first = firstGrapheme(words[0]!);
  const last = words.length > 1 ? firstGrapheme(words[words.length - 1]!) : "";
  return `${first}${last}`.toUpperCase();
}

export interface AvatarOptions {
  readonly id: string;
  /** z of the disc; the initials draw at `z + 1`. */
  readonly z: number;
  readonly fromMs: number;
  readonly toMs: number;
  /** Rest centre, canvas px. */
  readonly x: number;
  readonly y: number;
  readonly diameter: number;
  readonly name: string;
  readonly slot: string;
  readonly image: ImageSlotSource | null;
  readonly fill: string;
  readonly ink: string;
  readonly font: GraphicFace;
  /** The disc's track (pivot at its centre). */
  readonly track: Track;
  /**
   * The initials' (or person glyph's) track: the disc's geometry with its own opacity, so the two never
   * fade together (`layeredTracks`). Defaults to the disc's track, for a disc that does not fade.
   */
  readonly inkTrack?: Track;
  readonly language?: string | null;
}

/** An avatar's placeholder pieces and its image slot window. */
export function avatar(options: AvatarOptions, measure: Measure): { pieces: Piece[]; slot: ImageSlotWindow } {
  const slot: ImageSlotWindow = { key: options.slot, mask: "circle", x: options.x, y: options.y, width: options.diameter, height: options.diameter, source: options.image };
  const image = slotImagePiece(slot, { id: options.id, z: options.z, fromMs: options.fromMs, toMs: options.toMs, track: options.track });
  if (image) return { pieces: markImageSlot([image], options.slot), slot };
  const r = options.diameter / 2;
  const pieces: Piece[] = [{
    id: options.id,
    kind: "shape",
    z: options.z,
    fromMs: options.fromMs,
    toMs: options.toMs,
    track: options.track,
    path: ellipsePath(0, 0, r, r),
    fill: { colour: options.fill },
  }];
  const inkTrack = options.inkTrack ?? options.track;
  const letters = initials(options.name);
  if (letters) {
    const sizePx = options.diameter * (letters.length > 1 ? 0.4 : 0.46);
    const block = { font: options.font, sizePx, letterSpacingEm: 0 };
    // Optically centred: the cap height straddles the disc's centre.
    const baseline = (options.font.capHeight * sizePx) / 2;
    const width = measure(letters, options.font.face, sizePx, 0).advance;
    const shrink = width > options.diameter * 0.74 ? (options.diameter * 0.74) / width : 1;
    pieces.push(blockTextPiece({ ...block, sizePx: sizePx * shrink }, {
      id: `${options.id}:initials`,
      z: options.z + 1,
      fromMs: options.fromMs,
      toMs: options.toMs,
      text: letters,
      fill: options.ink,
      anchor: "baseline-center",
      track: inkTrack,
      origin: { dx: 0, dy: -baseline * shrink },
      language: options.language ?? null,
    }));
  } else {
    // A head and shoulders, clipped to the disc by construction.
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

const imageSlotPieces = new WeakMap<Piece, string>();

/**
 * Records `pieces` as drawn by the image-slot API for slot `key` (its placeholder, or the uploaded
 * image piece), and returns them. `avatar` and `photoSlot` call it on what they return.
 */
export function markImageSlot<T extends Piece>(pieces: T[], key: string): T[] {
  for (const piece of pieces) imageSlotPieces.set(piece, key);
  return pieces;
}

/**
 * The image slot a piece was drawn for, or null for any other piece. Slot pieces draw above every
 * other piece of their graphic (spec 2.6), so a program gives them its highest z values; the
 * conformance suite checks it through this.
 */
export const imageSlotOf = (piece: Piece): string | null => imageSlotPieces.get(piece) ?? null;
