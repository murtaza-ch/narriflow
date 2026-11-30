import type { Clip, Frames, Measure, PathCmd, Piece, Track } from "@narriflow/caption-scene";
import { imageSlotOf, markImageSlot } from "./avatar";

/**
 * Right-to-left layouts by reflection. A family lays a graphic out once, left to right, and
 * `mirrorPieces` reflects it about a vertical axis for a right-to-left name: every position, path,
 * clip, pivot offset and turn is reflected; text and uploaded images are not drawn backwards, a text's anchor moves so the
 * line keeps its own reading order and ends up against the mirrored edge (a line set at a box's
 * left edge ends up at its right edge).
 */

const reflect = (frames: Frames, axis: number): Frames => frames.map(([t, value, ease]) => (ease === undefined ? [t, 2 * axis - value] : [t, 2 * axis - value, ease]));
const negate = (frames: Frames | undefined): Frames | undefined => (frames ? reflect(frames, 0) : undefined);

function reflectTrack(track: Track, axis: number): Track {
  const out: Track = { ...track };
  if (track.x) out.x = reflect(track.x, axis);
  for (const key of ["rz", "ry", "skx"] as const) if (track[key]) out[key] = negate(track[key]);
  return out;
}

function reflectClip(clip: Clip, axis: number): Clip {
  // A rounded clip is relative to the pivot (reflect about 0); a plain one is in canvas px.
  const about = clip.radius === undefined ? axis : 0;
  return { ...clip, x1: reflect(clip.x2, about), x2: reflect(clip.x1, about) };
}

const reflectPath = (path: readonly PathCmd[]): PathCmd[] =>
  path.map((command): PathCmd => {
    switch (command[0]) {
      case "M":
      case "L":
        return [command[0], -command[1], command[2]];
      case "C":
        return ["C", -command[1], command[2], -command[3], command[4], -command[5], command[6]];
      default:
        return command;
    }
  });

/** `pieces` reflected about the vertical line `x = axis` (canvas px). A slot's pieces stay its slot's. */
export function mirrorPieces(pieces: readonly Piece[], axis: number, measure: Measure): Piece[] {
  return pieces.map((piece) => {
    const mirrored = mirrorPiece(piece, axis, measure);
    const slot = imageSlotOf(piece);
    return slot === null ? mirrored : markImageSlot([mirrored], slot)[0]!;
  });
}

function mirrorPiece(piece: Piece, axis: number, measure: Measure): Piece {
  const base = {
    track: reflectTrack(piece.track, axis),
    ...(piece.clip ? { clip: reflectClip(piece.clip, axis) } : {}),
  };
  const dx = piece.origin?.dx ?? 0;
  const dy = piece.origin?.dy ?? 0;
  if (piece.kind === "shape") {
    return {
      ...piece,
      ...base,
      ...(piece.origin ? { origin: { dx: -dx, dy } } : {}),
      path: reflectPath(piece.path),
      ...(piece.shadows ? { shadows: piece.shadows.map((shadow) => ({ ...shadow, dx: -shadow.dx })) } : {}),
    };
  }
  if (piece.kind === "image") {
    // An uploaded picture moves to the mirrored place but is never drawn backwards (like text).
    return { ...piece, ...base, ...(piece.origin ? { origin: { dx: -dx, dy } } : {}) };
  }
  // The anchor is the pivot less the origin; a left anchor must land where the line's right end was.
  const width = piece.anchor === "baseline-left" ? measure(piece.text, piece.face, piece.sizePx, piece.letterSpacingEm).advance : 0;
  return {
    ...piece,
    ...base,
    origin: { dx: width - dx, dy },
    ...(piece.shadows ? { shadows: piece.shadows.map((shadow) => ({ ...shadow, dx: -shadow.dx })) } : {}),
  };
}
