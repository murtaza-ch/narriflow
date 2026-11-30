import { type Box, type Measure, type Piece, SCENE_PIECE_BUDGET, sceneBoundsOver } from "@narriflow/caption-scene";
import type { Phases } from "./phases";

/** Most pieces one graphic draws. */
export const GRAPHIC_PIECE_BUDGET = SCENE_PIECE_BUDGET;
/** Most pieces of one graphic with a blur (a blurred track or a blurred shadow). */
export const GRAPHIC_BLUR_BUDGET = 2;

/** True when the piece paints anything blurred. */
export const isBlurred = (piece: Piece): boolean =>
  (piece.track.blur?.some((frame) => frame[1] > 0) ?? false) || (piece.shadows?.some((shadow) => shadow.blur > 0) ?? false);

/**
 * The graphic's rest box: the union of its pieces' bounds over the reading hold (sampled at its start,
 * middle and end), canvas px. Falls back to a point at `centre` when nothing paints in the hold.
 */
export function restBox(pieces: readonly Piece[], measure: Measure, ph: Phases, centre: { readonly x: number; readonly y: number }): Box {
  const start = Math.min(ph.introEnd, ph.outroStart);
  const end = Math.max(start, ph.outroStart - 1);
  const box = sceneBoundsOver(pieces, [start, (start + end) / 2, end], measure);
  return box ?? { x1: centre.x, y1: centre.y, x2: centre.x, y2: centre.y };
}
