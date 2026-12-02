import type { CaptionFontName } from "@narriflow/validators";
import { ease, type Ease, type Frames, kf, kfAt, kfIndex } from "./ease";
import { livePieceIndexes } from "./piece-index";
import { pathBounds, roundedRectPath } from "./shapes";

/**
 * The Caption Scene model (spec section 3.1, ADR 0021). A Scene Style is a program that turns all
 * the cues of a caption target into pieces with keyframe tracks, in canvas px and clip ms. Both
 * renderers only measure text and paint pieces; `evaluatePiece` is the one function that says
 * where a piece is at a time, so playback, scrubbing, pause and export agree.
 *
 * Model of a piece at time t. Its text (or path) is laid out at rest with its anchor point at
 * `(x - origin.dx, y - origin.dy)`; the pivot is `(x, y)`. The pose then acts about the pivot,
 * in the order of the sample player's `pose()`: scale, shear X, rotate Z, rotate Y, rotate X
 * (with perspective), and the pivot stays at `(x, y)`.
 */

export type { Ease, Frames };

/** Fill colour over time, `#RRGGBB`. Same segment semantics as `Frames`. */
export type ColourFrames = readonly (readonly [number, string, Ease?])[];

export interface Track {
  /** Pivot position, canvas px (absolute, not offsets). */
  x?: Frames;
  y?: Frames;
  /** Scale, 1 = rest. */
  sx?: Frames;
  sy?: Frames;
  /** Degrees. `rx` and `ry` foreshorten with the renderers' shared perspective. */
  rz?: Frames;
  rx?: Frames;
  ry?: Frames;
  /** Shear X, degrees. */
  skx?: Frames;
  /** Opacity 0..1 of the whole piece. */
  o?: Frames;
  /** Gaussian sigma, px, of the whole piece. */
  blur?: Frames;
  colour?: ColourFrames;
}

/** A clip in canvas px, or a rounded rectangle relative to the piece's pivot when radius is set. */
export interface Clip {
  x1: Frames;
  y1: Frames;
  x2: Frames;
  y2: Frames;
  /** A local corner radius in px. The rounded clip follows the piece's scale and Z rotation. */
  radius?: number;
  /** Keep what is outside the rectangle (`\iclip`). */
  inverse?: boolean;
}

export type PathCmd =
  | readonly ["M", number, number]
  | readonly ["L", number, number]
  | readonly ["C", number, number, number, number, number, number]
  | readonly ["Z"];

export interface Shadow {
  dx: number;
  dy: number;
  /** Gaussian sigma, px. */
  blur: number;
  colour: string;
  alpha: number;
}

export interface PieceBase {
  id: string;
  /** Paint order, low first; ties keep array order. */
  z: number;
  /** Visible window, clip ms: from inclusive, to exclusive. */
  fromMs: number;
  toMs: number;
  track: Track;
  clip?: Clip;
  /** Pivot offset from the piece's anchor point, px (default 0, 0). */
  origin?: { dx: number; dy: number };
  /**
   * Runs off the canvas on purpose (a tape, a bar, a marquee): `sceneBoundsAt` leaves it out, so the
   * safe-area shift and the selection box follow the rest of the cue. Painters ignore it.
   */
  bleed?: boolean;
  /**
   * Scene Look roles (ADR 0026); painters ignore them. `element`: a hideable decoration or effect, by the template's element id.
   * `copy`: a duplicate of a word (an echo, a glitch copy, a stack layer). `shade`: a shadow drawn as a piece. An untagged text
   * piece is a word piece: its text is a spoken word (or part of one). `ink`: a copy that shows its word's ink over a decoration
   * that covers the word (Pills' flood); the look dresses it as it dresses a word, with its own shade and outline copy.
   */
  element?: string;
  copy?: true;
  shade?: true;
  ink?: true;
}

export interface TextPiece extends PieceBase {
  kind: "text";
  text: string;
  /** The requested face; a word the face cannot draw falls back as every caption word does. */
  face: CaptionFontName;
  /**
   * An uploaded brand font drawn in place of `face` when the renderer has it (a Text Layer's, or a
   * Scene Style's text face from the preset's `fontAsset`). `face` is then its fallback: the face for
   * glyphs the upload lacks, and the whole face when the upload cannot be resolved.
   */
  upload?: UploadedFace;
  sizePx: number;
  letterSpacingEm: number;
  fill: string;
  /** 0 draws no fill at all: outline only (hollow). */
  fillAlpha?: number;
  /**
   * Outline outside the glyph, drawn under the fill. `widthPx` is the distance from the contour
   * (`\bord`, CSS `-webkit-text-stroke` of twice that with `paint-order: stroke fill`). With
   * `fillAlpha: 0` (hollow) the glyph's own area is left empty, so the outline is that band alone,
   * as libass draws it; the Studio masks the glyph out of the stroke.
   */
  stroke?: { widthPx: number; colour: string; alpha?: number };
  shadows?: readonly Shadow[];
  /** `x, y` is this point of the text: the middle of its advance, or its left edge, on the baseline. */
  anchor: "baseline-center" | "baseline-left";
  /** The cue's language: picks the fallback face for a script the face lacks. */
  language?: string | null;
}

export interface ShapePiece extends PieceBase {
  kind: "shape";
  /** Local px; (0, 0) is the anchor point. */
  path: readonly PathCmd[];
  fill?: { colour: string; alpha?: number };
  /** Round caps and joins. */
  stroke?: { widthPx: number; colour: string; alpha?: number };
  shadows?: readonly Shadow[];
}

/**
 * The tracks an image may animate (motion-graphics spec 2.6): position, one uniform scale (`sx`, also
 * the vertical scale) and opacity. The worker composites an image with FFmpeg `overlay`, which can
 * move, scale and fade a picture and nothing more.
 */
export const IMAGE_TRACK_KEYS = ["x", "y", "sx", "o"] as const;

/** Why `piece`'s track or extras cannot be drawn as an image, or null when they can. */
export function imagePieceProblem(piece: ImagePiece): string | null {
  for (const key of Object.keys(piece.track) as (keyof Track)[]) {
    if (piece.track[key] !== undefined && !(IMAGE_TRACK_KEYS as readonly string[]).includes(key)) return `image ${piece.id} animates ${key}; an image only moves (x, y), scales (sx) and fades (o)`;
  }
  if (piece.clip !== undefined) return `image ${piece.id} has a clip`;
  if (!(piece.width > 0 && piece.height > 0)) return `image ${piece.id} has an empty window`;
  if (piece.mask !== "circle" && !(piece.mask.radius >= 0)) return `image ${piece.id} has a negative corner radius`;
  return null;
}

/** The uploaded image an image piece draws, by its visual asset id and the fingerprint of its bytes. */
export interface ImagePieceSource {
  readonly id: string;
  readonly fingerprint: string;
}

/** The key of an image in the renderers' image maps (`id:fingerprint`, the worker's asset ref value). */
export const imageSourceKey = (source: ImagePieceSource): string => `${source.id}:${source.fingerprint}`;

/**
 * An uploaded image in a fixed window (Motion Graphics image slots, spec 2.6). The image fills the
 * `width` × `height` window cover-fit (scaled to cover it, centred, the overflow cut), masked to a
 * circle (an ellipse in a non-square window) or a rounded rectangle. The window is centred on the
 * anchor point; it does not change size, only the track's uniform scale. It has no shadow, stroke,
 * clip or colour, and its track holds only `IMAGE_TRACK_KEYS` (`imagePieceProblem`): the Studio
 * paints it as an `<img>`, the worker as a pre-masked RGBA overlay.
 */
export interface ImagePiece extends PieceBase {
  kind: "image";
  /** The image slot (field key) it fills, for diagnostics. */
  slot: string;
  source: ImagePieceSource;
  width: number;
  height: number;
  mask: "circle" | { readonly radius: number };
  /** Images have no shadows (typed so code that reads any piece's shadows still reads none). */
  shadows?: never;
}

export type Piece = TextPiece | ShapePiece | ImagePiece;

/** A stretch of clip time, ms: from inclusive, to exclusive. */
export interface SceneWindow {
  readonly fromMs: number;
  readonly toMs: number;
}

export interface CaptionScene {
  readonly pieces: readonly Piece[];
  /** The inserted scenes the pieces were cut at (`cutAtInsertedScenes`), in time order; absent when the clip has none. */
  readonly insertedScenes?: readonly SceneWindow[];
}

/**
 * The camera distance, canvas px, of `rx` and `ry`: the Studio's CSS `perspective()` of a turned
 * piece. libass has no setting for it, so this is libass's own, 20000 / 64 px in libass's transform matrix, independently measured
 * with turned planks on multiple canvas sizes. The Studio and bounds follow it.
 */
export const SCENE_PERSPECTIVE_PX = 312.5;

/** Pieces one cue may draw (shadow copies count once per shadow layer). */
export const SCENE_PIECE_BUDGET = 150;

/** Everything a renderer paints from at one instant. */
export interface PiecePose {
  readonly visible: boolean;
  readonly x: number;
  readonly y: number;
  readonly sx: number;
  readonly sy: number;
  readonly rz: number;
  readonly rx: number;
  readonly ry: number;
  readonly skx: number;
  readonly o: number;
  readonly blur: number;
  /** `#RRGGBB` fill now (the track's, else the piece's own fill). */
  readonly colour: string;
  readonly clip: (Box & { readonly inverse: boolean; readonly radius?: number }) | null;
}

const channel = (hex: string, at: number) => Number.parseInt(hex.slice(1 + 2 * at, 3 + 2 * at), 16);
const toHex = (value: number) => Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, "0");

/** `#RRGGBB` mixed in sRGB, as the samples' CSS colour transitions are. */
export function mixColour(from: string, to: string, p: number): string {
  return `#${[0, 1, 2].map((at) => toHex(channel(from, at) + (channel(to, at) - channel(from, at)) * p)).join("").toUpperCase()}`;
}

/** A colour track at `t`: the first colour before the first frame, the last after the last. */
export function colourAt(frames: ColourFrames, t: number): string {
  const count = frames.length;
  if (count === 0) throw new Error("colourAt needs at least one frame");
  // Indexed, not destructured, for the reason `kf` gives.
  let previous = frames[0]!;
  if (t <= previous[0]) return previous[1];
  for (let index = 1; index < count; index++) {
    const frame = frames[index]!;
    const at = frame[0];
    if (t <= at) {
      const previousAt = previous[0];
      return mixColour(previous[1], frame[1], ease(frame[2], (t - previousAt) / (at - previousAt || 1)));
    }
    previous = frame;
  }
  return previous[1];
}

/** The piece's own fill: text fill, or a shape's fill colour. */
export function pieceFillColour(piece: Piece): string {
  if (piece.kind === "image") return "#FFFFFF";
  return piece.kind === "text" ? piece.fill : (piece.fill?.colour ?? "#FFFFFF");
}

/** The one evaluator both renderers use (spec 3.1). */
export function evaluatePiece(piece: Piece, ms: number): PiecePose {
  const { track } = piece;
  const at = (frames: Frames | undefined, rest: number) => (frames ? kf(ms, frames) : rest);
  const clip = piece.clip
    ? { x1: kf(ms, piece.clip.x1), y1: kf(ms, piece.clip.y1), x2: kf(ms, piece.clip.x2), y2: kf(ms, piece.clip.y2), inverse: piece.clip.inverse === true, ...(piece.clip.radius !== undefined ? { radius: piece.clip.radius } : {}) }
    : null;
  return {
    visible: ms >= piece.fromMs && ms < piece.toMs,
    x: at(track.x, 0),
    y: at(track.y, 0),
    sx: at(track.sx, 1),
    // An image scales uniformly: its one scale is `sx`.
    sy: piece.kind === "image" ? at(track.sx, 1) : at(track.sy, 1),
    rz: at(track.rz, 0),
    rx: at(track.rx, 0),
    ry: at(track.ry, 0),
    skx: at(track.skx, 0),
    o: Math.min(1, Math.max(0, at(track.o, 1))),
    blur: Math.max(0, at(track.blur, 0)),
    colour: track.colour ? colourAt(track.colour, ms) : pieceFillColour(piece),
    clip,
  };
}

/** Axis-aligned rectangle, canvas px. */
export interface Box {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

/** Transform the local rounded clip to canvas coordinates for both renderers. */
export function roundedClipPath(pose: Pick<PiecePose, "x" | "y" | "sx" | "sy" | "rz" | "clip">, scale = 1): PathCmd[] {
  const clip = pose.clip;
  if (!clip || clip.radius === undefined || clip.x2 <= clip.x1 || clip.y2 <= clip.y1) return [];
  const angle = pose.rz * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const point = (x: number, y: number) => [
    (pose.x + x * pose.sx * cos - y * pose.sy * sin) * scale,
    (pose.y + x * pose.sx * sin + y * pose.sy * cos) * scale,
  ] as const;
  return roundedRectPath(clip.x1, clip.y1, clip.x2 - clip.x1, clip.y2 - clip.y1, clip.radius).map((command): PathCmd => {
    switch (command[0]) {
      case "Z": return command;
      case "C": return ["C", ...point(command[1], command[2]), ...point(command[3], command[4]), ...point(command[5], command[6])];
      default: return [command[0], ...point(command[1], command[2])];
    }
  });
}

/** What a renderer measures for a run of text: px, advance excludes the trailing letter spacing. */
export interface TextMeasure {
  readonly advance: number;
  /** y of the ink's top relative to the baseline, negative above it. */
  readonly inkTop: number;
  /** y of the ink's bottom relative to the baseline, positive below it. */
  readonly inkBottom: number;
  /** The face's line box above and below the baseline (win metrics), px, positive. */
  readonly ascent: number;
  readonly descent: number;
}

/** An uploaded brand font, by its upload id and the SHA-256 fingerprint of its bytes. */
export interface UploadedFace {
  readonly id: string;
  readonly fingerprint: string;
}

/** The key of an upload in caches and font maps (the same `id:fingerprint` as the worker's `brandFontKey`). */
export const uploadedFaceKey = (upload: UploadedFace): string => `${upload.id}:${upload.fingerprint}`;

/**
 * Measures a run of text in `face`, or in `upload` with `face` as its fallback when one is given.
 * A renderer that cannot resolve the upload measures `face`, as it then draws it.
 */
export type Measure = (text: string, face: CaptionFontName, sizePx: number, letterSpacingEm: number, upload?: UploadedFace) => TextMeasure;

/** The rest box of a piece's drawing in its own coordinates, relative to its anchor point. */
export function pieceLocalBox(piece: Piece, measure: Measure): Box {
  // A piece's rest box is fixed for one measurement, and bounds sampling asks for it on every sample.
  const cached = localBoxes.get(piece);
  if (cached?.measure === measure) return cached.box;
  const box = restBox(piece, measure);
  localBoxes.set(piece, { measure, box });
  return box;
}

const localBoxes = new WeakMap<Piece, { readonly measure: Measure; readonly box: Box }>();

function restBox(piece: Piece, measure: Measure): Box {
  if (piece.kind === "image") return { x1: -piece.width / 2, y1: -piece.height / 2, x2: piece.width / 2, y2: piece.height / 2 };
  if (piece.kind === "shape") {
    const bounds = pathBounds(piece.path);
    // A shape's stroke is centred on its path (SVG `stroke-width`, libass's retrace with `\bord` of half the width): half reaches out.
    const reach = piece.stroke ? piece.stroke.widthPx / 2 : 0;
    return { x1: bounds.x1 - reach, y1: bounds.y1 - reach, x2: bounds.x2 + reach, y2: bounds.y2 + reach };
  }
  const m = piece.upload ? measure(piece.text, piece.face, piece.sizePx, piece.letterSpacingEm, piece.upload) : measure(piece.text, piece.face, piece.sizePx, piece.letterSpacingEm);
  const left = piece.anchor === "baseline-center" ? -m.advance / 2 : 0;
  const reach = piece.stroke ? piece.stroke.widthPx : 0;
  return { x1: left - reach, y1: m.inkTop - reach, x2: left + m.advance + reach, y2: m.inkBottom + reach };
}

/**
 * Where the piece's drawing sits on the canvas at `ms`: its rest box moved to the pivot and posed
 * about it as the renderers pose it (scale, shear X, rotate Z, rotate Y, rotate X with the shared
 * perspective), cut to its clip. Null when it is not visible or the clip leaves nothing. A bound
 * for the selection box and the safe-area shift, not a render.
 */
export function pieceBounds(piece: Piece, ms: number, measure: Measure): Box | null {
  return boundsWith(piece, ms, measure, kf);
}

/** The geometry tracks `pieceBounds` reads, by slot (a sampler keeps one keyframe cursor per slot). */
const SLOT = { o: 0, clipX1: 1, clipY1: 2, clipX2: 3, clipY2: 4, x: 5, y: 6, sx: 7, sy: 8, rz: 9, rx: 10, ry: 11, skx: 12 } as const;
const SLOTS = 13;
type Read = (t: number, frames: Frames, slot: number) => number;

/** `pieceBounds` of one piece sampled in time order (`pieceBoundsSampler`). */
export interface PieceBoundsSampler {
  /** `pieceBounds(piece, ms, measure)`, the same numbers. */
  at(ms: number): Box | null;
  /**
   * The latest time up to which the last `at` answer holds: every track it read is before its first frame, after its last, or
   * between two frames of one value (`lerp(a, a, p)` is `a`), and none of them leaves that stretch before this time. It holds
   * only for times before the piece's `toMs`, where the answer turns null whatever this says (`sceneBoundsOver` stops there).
   */
  readonly steadyUntil: number;
}

/**
 * `pieceBounds` of one piece at times that mostly grow (fits and probes sample in time order): each track's keyframe search
 * resumes where the previous sample left it (`kfIndex`, whose answer never moves back as the time grows), so a long sampled track
 * is not scanned from its start on every sample, and `steadyUntil` tells the caller how long the answer cannot change. A time
 * earlier than the last one starts the searches over.
 */
export function pieceBoundsSampler(piece: Piece, measure: Measure): PieceBoundsSampler {
  const cursors = new Int32Array(SLOTS).fill(1);
  let last = Number.NEGATIVE_INFINITY;
  let steady = Number.NEGATIVE_INFINITY;
  const read: Read = (t, frames, slot) => {
    const index = kfIndex(t, frames, cursors[slot]!);
    if (index > 0) cursors[slot] = index;
    const until = index === 0 ? frames[0]![0] : index >= frames.length ? Number.POSITIVE_INFINITY : frames[index - 1]![1] === frames[index]![1] ? frames[index]![0] : t;
    if (until < steady) steady = until;
    return kfAt(t, frames, index);
  };
  return {
    at(ms) {
      if (ms < last) cursors.fill(1);
      last = ms;
      // Outside the piece's window the answer is null only until the window: no hold is claimed there.
      if (ms < piece.fromMs || ms >= piece.toMs) {
        steady = ms;
        return null;
      }
      steady = Number.POSITIVE_INFINITY;
      return boundsWith(piece, ms, measure, read);
    },
    get steadyUntil() {
      return steady;
    },
  };
}

function boundsWith(piece: Piece, ms: number, measure: Measure, read: Read): Box | null {
  // The geometry part of `evaluatePiece`, the same numbers: fits and safe-area shifts sample bounds
  // thousands of times per build, and colour and blur do not move the box.
  if (ms < piece.fromMs || ms >= piece.toMs) return null;
  const { track } = piece;
  if (track.o && read(ms, track.o, SLOT.o) <= 0) return null;
  const clip = piece.clip
    ? { x1: read(ms, piece.clip.x1, SLOT.clipX1), y1: read(ms, piece.clip.y1, SLOT.clipY1), x2: read(ms, piece.clip.x2, SLOT.clipX2), y2: read(ms, piece.clip.y2, SLOT.clipY2), inverse: piece.clip.inverse === true, ...(piece.clip.radius !== undefined ? { radius: piece.clip.radius } : {}) }
    : null;
  const pose = {
    x: track.x ? read(ms, track.x, SLOT.x) : 0,
    y: track.y ? read(ms, track.y, SLOT.y) : 0,
    sx: track.sx ? read(ms, track.sx, SLOT.sx) : 1,
    // An image scales uniformly: its one scale is `sx` (as `evaluatePiece`).
    sy: piece.kind === "image" ? (track.sx ? read(ms, track.sx, SLOT.sx) : 1) : track.sy ? read(ms, track.sy, SLOT.sy) : 1,
    rz: track.rz ? read(ms, track.rz, SLOT.rz) : 0,
    clip,
  };
  const local = pieceLocalBox(piece, measure);
  const origin = piece.origin ?? { dx: 0, dy: 0 };
  // An image is only moved, scaled and faded (`IMAGE_TRACK_KEYS`).
  const turns = piece.kind !== "image";
  const rx = turns && track.rx ? read(ms, track.rx, SLOT.rx) : 0;
  const ry = turns && track.ry ? read(ms, track.ry, SLOT.ry) : 0;
  const skx = turns && track.skx ? read(ms, track.skx, SLOT.skx) : 0;
  let box = posedBox(pose.x, pose.y, (local.x1 - origin.dx) * pose.sx, (local.y1 - origin.dy) * pose.sy, (local.x2 - origin.dx) * pose.sx, (local.y2 - origin.dy) * pose.sy, pose.rz, rx, ry, skx);
  if (pose.clip && !pose.clip.inverse) {
    const path = pose.clip.radius === undefined ? undefined : roundedClipPath(pose);
    if (path?.length === 0) return null;
    const clip = path ? pathBounds(path) : pose.clip;
    box = {
      x1: Math.max(box.x1, Math.min(clip.x1, clip.x2)),
      y1: Math.max(box.y1, Math.min(clip.y1, clip.y2)),
      x2: Math.min(box.x2, Math.max(clip.x1, clip.x2)),
      y2: Math.min(box.y2, Math.max(clip.y1, clip.y2)),
    };
    if (box.x2 <= box.x1 || box.y2 <= box.y1) return null;
  }
  return box;
}

const RADIANS = Math.PI / 180;

/**
 * The canvas box of a scaled rest box (`left`..`right`, `top`..`bottom` from the pivot at `x, y`) under shear X, rotate Z,
 * rotate Y and rotate X with the shared perspective, the model's order. Each map takes a rectangle to a quadrilateral whose
 * corners are the four corners' images (the projection keeps lines straight while every corner is in front of the camera),
 * so the box of the four is the box of the drawing. Written out: this runs per sample.
 */
function posedBox(x: number, y: number, left: number, top: number, right: number, bottom: number, rz: number, rx: number, ry: number, skx: number): Box {
  const angle = (rz * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // CSS `skewX`, after the scale: a point's x leans by its scaled y.
  const lean = skx === 0 ? 0 : Math.tan(skx * RADIANS);
  const ax = lean === 0 ? left : left + lean * top;
  const bx = lean === 0 ? right : right + lean * top;
  const cx = lean === 0 ? right : right + lean * bottom;
  const dx = lean === 0 ? left : left + lean * bottom;
  if (rx === 0 && ry === 0) {
    const pax = x + ax * cos - top * sin;
    const pay = y + ax * sin + top * cos;
    const pbx = x + bx * cos - top * sin;
    const pby = y + bx * sin + top * cos;
    const pcx = x + cx * cos - bottom * sin;
    const pcy = y + cx * sin + bottom * cos;
    const pdx = x + dx * cos - bottom * sin;
    const pdy = y + dx * sin + bottom * cos;
    return { x1: Math.min(pax, pbx, pcx, pdx), y1: Math.min(pay, pby, pcy, pdy), x2: Math.max(pax, pbx, pcx, pdx), y2: Math.max(pay, pby, pcy, pdy) };
  }
  const cosY = Math.cos(ry * RADIANS);
  const sinY = Math.sin(ry * RADIANS);
  const cosX = Math.cos(rx * RADIANS);
  const sinX = Math.sin(rx * RADIANS);
  let x1 = Number.POSITIVE_INFINITY;
  let y1 = Number.POSITIVE_INFINITY;
  let x2 = Number.NEGATIVE_INFINITY;
  let y2 = Number.NEGATIVE_INFINITY;
  const corner = (px: number, py: number) => {
    const tx = px * cos - py * sin;
    const ty = px * sin + py * cos;
    // CSS rotateY then rotateX (z toward the viewer), then perspective about the pivot. A corner at or behind the camera
    // has no image; it is held just in front of it (no template turns a piece that far).
    const z = -tx * sinY;
    const turnedY = ty * cosX - z * sinX;
    const depth = ty * sinX + z * cosX;
    const scale = SCENE_PERSPECTIVE_PX / Math.max(SCENE_PERSPECTIVE_PX - depth, 1);
    const sx = tx * cosY * scale;
    const sy = turnedY * scale;
    if (sx < x1) x1 = sx;
    if (sx > x2) x2 = sx;
    if (sy < y1) y1 = sy;
    if (sy > y2) y2 = sy;
  };
  corner(ax, top);
  corner(bx, top);
  corner(cx, bottom);
  corner(dx, bottom);
  return { x1: x + x1, y1: y + y1, x2: x + x2, y2: y + y2 };
}

/** Union of the boxes of `pieces` visible at `ms` (only the pieces live then are looked at). */
export function sceneBoundsAt(pieces: readonly Piece[], ms: number, measure: Measure): Box | null {
  let found = false;
  let x1 = Number.POSITIVE_INFINITY;
  let y1 = Number.POSITIVE_INFINITY;
  let x2 = Number.NEGATIVE_INFINITY;
  let y2 = Number.NEGATIVE_INFINITY;
  for (const at of livePieceIndexes(pieces, ms)) {
    const piece = pieces[at]!;
    if (piece.bleed) continue;
    const box = pieceBounds(piece, ms, measure);
    if (!box) continue;
    if (!found) {
      found = true;
      x1 = box.x1;
      y1 = box.y1;
      x2 = box.x2;
      y2 = box.y2;
      continue;
    }
    x1 = Math.min(x1, box.x1);
    y1 = Math.min(y1, box.y1);
    x2 = Math.max(x2, box.x2);
    y2 = Math.max(y2, box.y2);
  }
  return found ? { x1, y1, x2, y2 } : null;
}

/**
 * The union of `sceneBoundsAt` over every time in `times`: the same box, computed piece by piece. A piece's geometry holds one
 * pose up to its first keyframe, after its last and wherever its tracks hold a value between two frames, so each hold is
 * evaluated once instead of once per sample (fits and safe-area checks sample every few ms, and most of a piece's life is a hold).
 */
export function sceneBoundsOver(pieces: readonly Piece[], times: Iterable<number>, measure: Measure): Box | null {
  const sorted = Float64Array.from(times).sort();
  let found = false;
  let x1 = Number.POSITIVE_INFINITY;
  let y1 = Number.POSITIVE_INFINITY;
  let x2 = Number.NEGATIVE_INFINITY;
  let y2 = Number.NEGATIVE_INFINITY;
  const add = (box: Box | null) => {
    if (!box) return;
    if (!found) {
      found = true;
      x1 = box.x1;
      y1 = box.y1;
      x2 = box.x2;
      y2 = box.y2;
      return;
    }
    x1 = Math.min(x1, box.x1);
    y1 = Math.min(y1, box.y1);
    x2 = Math.max(x2, box.x2);
    y2 = Math.max(y2, box.y2);
  };
  for (const piece of pieces) {
    if (piece.bleed) continue;
    // Samples run in time order: the sampler resumes each track's keyframe search and says how long its answer holds.
    const bounds = pieceBoundsSampler(piece, measure);
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (sorted[mid]! < piece.fromMs) low = mid + 1;
      else high = mid;
    }
    let steady = Number.NEGATIVE_INFINITY;
    for (let at = low; at < sorted.length; at++) {
      const t = sorted[at]!;
      if (t >= piece.toMs) break;
      // Inside a hold the box is the one already added.
      if (t <= steady) continue;
      add(bounds.at(t));
      steady = bounds.steadyUntil;
    }
  }
  return found ? { x1, y1, x2, y2 } : null;
}

/** The time range a scene covers: first piece start to last piece end. */
export function sceneRange(scene: CaptionScene): { fromMs: number; toMs: number } {
  let fromMs = Number.POSITIVE_INFINITY;
  let toMs = Number.NEGATIVE_INFINITY;
  for (const piece of scene.pieces) {
    fromMs = Math.min(fromMs, piece.fromMs);
    toMs = Math.max(toMs, piece.toMs);
  }
  return Number.isFinite(fromMs) ? { fromMs, toMs } : { fromMs: 0, toMs: 0 };
}

/** The pieces visible at `ms`, in paint order (`z`, then array order). */
export function visiblePieces(scene: CaptionScene, ms: number): Piece[] {
  return livePieceIndexes(scene.pieces, ms)
    .sort((a, b) => scene.pieces[a]!.z - scene.pieces[b]!.z || a - b)
    .map((at) => scene.pieces[at]!);
}
