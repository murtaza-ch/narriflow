import { type Clip, type Frames, type Measure, type PathCmd, type Piece, roundedRectPath, type ShapePiece, type TextPiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildResult } from "../contract";
import { restBox } from "./budget";
import { mirrorPieces } from "./mirror";
import { type Beat, fadeFrames, type Move, moveTrack, rise, sequentialFades } from "./motion";
import { softShadow } from "./panel";
import type { Phases } from "./phases";
import { blockTextPiece, lineAnchor, type TextAlign, type TextBlock } from "./text";

/**
 * Layout helpers for card-and-copy programs: still pieces placed in canvas px, then moved as groups,
 * clipped, faded in turn, and finally centred on the placement by their rest box (reflected for
 * right-to-left copy). Programs draw left to right around an arbitrary origin; `centreOn` moves the
 * finished drawing so its rest box sits on the graphic's centre.
 */

export type Pt = { readonly x: number; readonly y: number };

export const beatEnd = (beat: Beat): number => beat.startMs + beat.durMs;
export const still = (t: number, value: number): Frames => [[t, value]];
/** A still track resting at (`x`, `y`) from the graphic's start. */
export const at = (ph: Phases, x: number, y: number): Track => ({ x: still(ph.fromMs, x), y: still(ph.fromMs, y) });
export const capOf = (block: TextBlock): number => block.font.capHeight * block.sizePx;
/** First cap top to last baseline: a block's height without its descender room. */
export const inkHeight = (block: TextBlock): number => (block.lines.length === 0 ? 0 : block.lines[block.lines.length - 1]!.baseline);
export const filled = (text: string): boolean => text.trim() !== "";

/** A rounded rectangle centred on (0, 0). */
export const rectAbout = (width: number, height: number, radius: number | readonly [number, number, number, number]): PathCmd[] =>
  roundedRectPath(-width / 2, -height / 2, width, height, radius);

export interface ShapeOptions {
  readonly id: string;
  readonly z: number;
  readonly path: PathCmd[];
  readonly track: Track;
  readonly fill?: string;
  readonly stroke?: { readonly widthPx: number; readonly colour: string };
  readonly clip?: Clip;
  /** A soft shadow under a lifted card (`softShadow`), design unit `u`. */
  readonly shadowU?: number;
  readonly origin?: { dx: number; dy: number };
  readonly fromMs?: number;
  readonly toMs?: number;
}

/** A shape piece living for the whole graphic (unless `fromMs`/`toMs` say otherwise). */
export function shapePiece(ph: Phases, o: ShapeOptions): ShapePiece {
  return {
    id: o.id,
    kind: "shape",
    z: o.z,
    fromMs: o.fromMs ?? ph.fromMs,
    toMs: o.toMs ?? ph.toMs,
    track: o.track,
    ...(o.origin ? { origin: o.origin } : {}),
    path: o.path,
    ...(o.fill ? { fill: { colour: o.fill } } : {}),
    ...(o.stroke ? { stroke: { widthPx: o.stroke.widthPx, colour: o.stroke.colour } } : {}),
    ...(o.shadowU !== undefined ? { shadows: [softShadow(o.shadowU, 0.2)] } : {}),
    ...(o.clip ? { clip: o.clip } : {}),
  };
}

export interface TextPlacement {
  readonly id: string;
  readonly z: number;
  /** The column the lines sit in, canvas px. */
  readonly x1: number;
  readonly x2: number;
  /** The first line's cap top. */
  readonly top: number;
  readonly fill: string;
  /**
   * `left`: every line starts at `x1` (for a layout reflected whole for right-to-left copy by `centreOn`);
   * otherwise `lineAnchor`'s alignment, which follows each line's own direction.
   */
  readonly align?: TextAlign | "left";
  readonly language: string | null;
}

/** The lines of `block` as still text pieces, ids `<id>:<line>`. */
export function textPieces(ph: Phases, block: TextBlock, o: TextPlacement): TextPiece[] {
  return block.lines.map((line, index) => {
    const placed = o.align === undefined || o.align === "left" ? { x: o.x1, anchor: "baseline-left" as const } : lineAnchor(line, o.align, o.x1, o.x2);
    return blockTextPiece(block, {
      id: `${o.id}:${index}`,
      z: o.z,
      fromMs: ph.fromMs,
      toMs: ph.toMs,
      text: line.text,
      fill: o.fill,
      anchor: placed.anchor,
      track: at(ph, placed.x, o.top + line.baseline),
      language: o.language,
    });
  });
}

/** Where a still piece rests (its track's first x/y). */
export const restOf = (piece: Piece): Pt => ({ x: piece.track.x?.[0]?.[1] ?? 0, y: piece.track.y?.[0]?.[1] ?? 0 });

/** Still pieces sharing one clip: they show and hide with it, never fading. */
export const clipped = <T extends Piece>(pieces: readonly T[], clip: Clip): T[] => pieces.map((piece) => ({ ...piece, clip }));

/**
 * Still pieces moved as one group: they share `geometry` (its x/y frames place `pivot`), each keeping its
 * place relative to the pivot through `origin`, so scale and turn act about the pivot. The opacity is
 * `opacity` when given, else the piece's own, else the geometry's.
 */
export function grouped<T extends Piece>(pieces: readonly T[], pivot: Pt, geometry: Track, opacity?: Frames): T[] {
  return pieces.map((piece) => {
    const rest = restOf(piece);
    const o = opacity ?? piece.track.o ?? geometry.o;
    const { o: _geometryOpacity, ...shape } = geometry;
    return { ...piece, track: { ...shape, ...(o ? { o } : {}) }, origin: { dx: pivot.x - rest.x, dy: pivot.y - rest.y } };
  });
}

/**
 * Still pieces in reading order fading in one after another over `enter` and out in reverse over `exit`
 * (`sequentialFades`), each rising `riseBy` px as it fades in (0: in place). For copy on a settled, opaque
 * card whose lines' extents may meet.
 */
export function fadeInTurn<T extends Piece>(pieces: readonly T[], enter: Beat, exit: Beat, riseBy = 0): T[] {
  const turns = sequentialFades(enter, exit, pieces.length);
  return pieces.map((piece, index) => {
    const turn = turns[index]!;
    const move: Move = rise(riseBy);
    const geometry = riseBy > 0 ? moveTrack(restOf(piece), { move, beat: turn.fadeIn }, null) : piece.track;
    return { ...piece, track: { ...geometry, o: fadeFrames(turn.fadeIn, turn.fadeOut) } };
  });
}

const shiftFrames = (frames: Frames | undefined, offset: number): Frames | undefined => frames?.map(([t, value, e]) => (e ? [t, value + offset, e] : [t, value + offset]));

/** Every piece moved by (`dx`, `dy`): positions and canvas-px clips. */
export function shifted(pieces: readonly Piece[], dx: number, dy: number): Piece[] {
  return pieces.map((piece) => {
    const track: Track = { ...piece.track, ...(piece.track.x ? { x: shiftFrames(piece.track.x, dx)! } : {}), ...(piece.track.y ? { y: shiftFrames(piece.track.y, dy)! } : {}) };
    const clip: Clip | undefined =
      piece.clip && piece.clip.radius === undefined
        ? { ...piece.clip, x1: shiftFrames(piece.clip.x1, dx)!, x2: shiftFrames(piece.clip.x2, dx)!, y1: shiftFrames(piece.clip.y1, dy)!, y2: shiftFrames(piece.clip.y2, dy)! }
        : piece.clip;
    return { ...piece, track, ...(clip ? { clip } : {}) } as Piece;
  });
}

/** The pieces centred on `centre` by their rest box, reflected about it when `rtl`, and that box. */
export function centreOn(pieces: readonly Piece[], o: { readonly measure: Measure; readonly ph: Phases; readonly centre: Pt; readonly rtl: boolean }): GraphicBuildResult {
  const box = restBox(pieces, o.measure, o.ph, o.centre);
  const moved = shifted(pieces, o.centre.x - (box.x1 + box.x2) / 2, o.centre.y - (box.y1 + box.y2) / 2);
  const out = o.rtl ? mirrorPieces(moved, o.centre.x, o.measure) : moved;
  return { pieces: out, box: restBox(out, o.measure, o.ph, o.centre) };
}
