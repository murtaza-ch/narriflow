import { type Clip, type Frames, type Measure, type Piece, roundedRectPath, type ShapePiece, type TextPiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildResult } from "../contract";
import { arrowheadPath, drawnPath, pathEnd, type PathPoint, polylineLength, polylineSlice } from "./arrow";
import { restBox } from "./budget";
import { mirrorPieces } from "./mirror";
import { type Beat, combine, fadeFrames, fadeScale, moveTrack, popOpaque, rise, sequentialFades, shrink, shrinkOpaque } from "./motion";
import type { Phases } from "./phases";
import { blockTextPiece, type GraphicFace, lineAnchor, type TextAlign, type TextBlock, textBlock } from "./text";

/**
 * Diagram parts (families-2.md §C): node cards, label chips, connectors and the routing between
 * boxes that diagrams over a talking head share. Everything here is opaque except text, which fades
 * line by line on its opaque card (`sequentialFades`), so connectors, cards and chips may overlap at
 * any time without stacking translucency (`stacking.ts`).
 *
 * - `nodeCard`: one rounded card that pops (opaque scale from nothing) or rises while fading, and
 *   leaves by shrinking.
 * - `blockLines`: a text block's lines set in a box, fading in turn and out in reverse
 *   (`centredLines`: centred on a point).
 * - `diagramTitle`: the optional `title` heading every diagram family has, a panel chip above it.
 * - `connector`: a polyline drawn on in opaque chunks over a wider casing in the panel colour (so a
 *   line reads on dark and bright footage), with an optional arrowhead that pops at its end.
 * - `elbowPoints`, `segmentBetweenRects`, `arcBetweenRects`: routes between node boxes.
 * - `centreOnRestBox`: the finished pieces centred on the placement by their rest box and reflected
 *   for right-to-left text.
 */

export interface DiagramRect {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

/** The rect `width` × `height` centred on (cx, cy). */
export const rectAround = (cx: number, cy: number, width: number, height: number): DiagramRect => ({ x1: cx - width / 2, y1: cy - height / 2, x2: cx + width / 2, y2: cy + height / 2 });

/** `rect` grown by `by` on every side. */
export const growRect = (rect: DiagramRect, by: number): DiagramRect => ({ x1: rect.x1 - by, y1: rect.y1 - by, x2: rect.x2 + by, y2: rect.y2 + by });

export const rectCentre = (rect: DiagramRect): { x: number; y: number } => ({ x: (rect.x1 + rect.x2) / 2, y: (rect.y1 + rect.y2) / 2 });

const insideRect = (rect: DiagramRect, p: PathPoint): boolean => p[0] > rect.x1 && p[0] < rect.x2 && p[1] > rect.y1 && p[1] < rect.y2;

/** The graphic's window: every piece lives on it. */
export interface DiagramWindow {
  readonly fromMs: number;
  readonly toMs: number;
}

// ─── Cards ─────────────────────────────────────────────────────────────────

export interface NodeCardOptions {
  readonly id: string;
  readonly z: number;
  readonly window: DiagramWindow;
  readonly rect: DiagramRect;
  readonly radius: number;
  readonly fill: string;
  /** An outline drawn on the card's edge. */
  readonly stroke?: { readonly widthPx: number; readonly colour: string };
  readonly enter: Beat;
  readonly exit: Beat;
  /**
   * `pop`: opaque throughout, growing from nothing with one overshoot and shrinking to nothing.
   * `rise`: comes up `riseBy` px while settling from 0.94 and fading in (opaque from 40% of its beat),
   * shrinking a little while fading out. A rising card must not overlap other fading pieces while it fades.
   */
  readonly motion: "pop" | "rise";
  readonly riseBy?: number;
}

/** One card piece: a rounded rect centred on its track's position. */
export function nodeCard(options: NodeCardOptions): ShapePiece {
  const { rect } = options;
  const width = rect.x2 - rect.x1;
  const height = rect.y2 - rect.y1;
  const centre = rectCentre(rect);
  const track =
    options.motion === "pop"
      ? moveTrack(centre, { move: popOpaque(0), beat: options.enter }, { move: shrinkOpaque(), beat: options.exit })
      : moveTrack(centre, { move: { ...combine(rise(options.riseBy ?? 0), fadeScale(0.94)), fadeShare: 0.4 }, beat: options.enter }, { move: shrink(0.94), beat: options.exit });
  return {
    id: options.id,
    kind: "shape",
    z: options.z,
    fromMs: options.window.fromMs,
    toMs: options.window.toMs,
    track,
    path: roundedRectPath(-width / 2, -height / 2, width, height, Math.min(options.radius, width / 2, height / 2)),
    fill: { colour: options.fill },
    ...(options.stroke ? { stroke: options.stroke } : {}),
  };
}

// ─── Text ──────────────────────────────────────────────────────────────────

export interface BlockLinesOptions {
  readonly id: string;
  readonly z: number;
  readonly window: DiagramWindow;
  readonly block: TextBlock;
  /** The box the lines are set in: `x1..x2` for alignment, `top` for the first line's cap top. */
  readonly x1: number;
  readonly x2: number;
  readonly top: number;
  readonly align: TextAlign;
  readonly fill: string;
  readonly fadeIn: Beat;
  readonly fadeOut: Beat;
  readonly language: string | null;
  /** Clip every line (a row that wipes open): the lines then show at full opacity inside it, never fading. */
  readonly clip?: Clip;
}

/** The lines of one block, fading in one after another over `fadeIn` and out in reverse over `fadeOut` (or clipped, opaque). */
export function blockLines(options: BlockLinesOptions): TextPiece[] {
  const { block } = options;
  const turns = sequentialFades(options.fadeIn, options.fadeOut, block.lines.length);
  return block.lines.map((line, index) => {
    const { x, anchor } = lineAnchor(line, options.align, options.x1, options.x2);
    const still: Track = { x: [[options.window.fromMs, x]], y: [[options.window.fromMs, options.top + line.baseline]] };
    const piece = blockTextPiece(block, {
      id: `${options.id}:${index}`,
      z: options.z,
      fromMs: options.window.fromMs,
      toMs: options.window.toMs,
      text: line.text,
      fill: options.fill,
      anchor,
      track: options.clip ? still : { ...still, o: fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut) },
      language: options.language,
    });
    return options.clip ? { ...piece, clip: options.clip } : piece;
  });
}

/** A block's lines centred on (cx, cy), fading in turn. */
export function centredLines(options: Omit<BlockLinesOptions, "x1" | "x2" | "top" | "align"> & { readonly cx: number; readonly cy: number }): TextPiece[] {
  const { cx, cy, block, ...rest } = options;
  return blockLines({ ...rest, block, x1: cx - block.width / 2, x2: cx + block.width / 2, top: cy - block.height / 2, align: "center" });
}

export interface DiagramTitleOptions {
  readonly text: string;
  /** The title slot's face (bold). */
  readonly font: GraphicFace;
  readonly u: number;
  readonly measure: Measure;
  readonly window: DiagramWindow;
  readonly z: number;
  /** The chip is centred on `cx` (or starts at `x1`, when given) with its bottom `gap` (default 26 u) above `above`. */
  readonly cx: number;
  readonly x1?: number;
  readonly above: number;
  readonly gap?: number;
  readonly panel: string;
  readonly ink: string;
  /** The chip rises in over `enter`; its text fades in over `textIn`, out over `textOut`; the chip leaves over `exit`. */
  readonly enter: Beat;
  readonly textIn: Beat;
  readonly textOut: Beat;
  readonly exit: Beat;
  readonly language: string | null;
}

/** The optional diagram heading (one line, 30 u shrinking to 22 u, then an ellipsis); nothing when blank. */
export function diagramTitle(options: DiagramTitleOptions): Piece[] {
  const { u } = options;
  if (options.text.trim() === "") return [];
  const block = textBlock({ text: options.text, font: options.font, sizePx: 30 * u, minSizePx: 22 * u, maxWidth: 700 * u, maxLines: 1 }, options.measure);
  const height = block.height + 30 * u;
  const width = block.width + 52 * u;
  const cx = options.x1 === undefined ? options.cx : options.x1 + width / 2;
  const rect = rectAround(cx, options.above - (options.gap ?? 26 * u) - height / 2, width, height);
  return [
    nodeCard({ id: "title", z: options.z, window: options.window, rect, radius: height / 2, fill: options.panel, enter: options.enter, exit: options.exit, motion: "rise", riseBy: 14 * u }),
    ...centredLines({ id: "title:text", z: options.z + 1, window: options.window, block, cx, cy: (rect.y1 + rect.y2) / 2, fill: options.ink, fadeIn: options.textIn, fadeOut: options.textOut, language: options.language }),
  ];
}

// ─── Connectors ────────────────────────────────────────────────────────────

export interface ConnectorHead {
  /** Tip to back, px. */
  readonly length: number;
  /** Across the back, px. */
  readonly width: number;
  /** The head pops over `enter` (opaque, from nothing at the tip) and shrinks back over `exit`. */
  readonly enter: Beat;
  readonly exit: Beat;
}

export interface ConnectorOptions {
  readonly id: string;
  /** The casing paints at `z`, the line and its head at `z + 1`. */
  readonly z: number;
  readonly window: DiagramWindow;
  /** Canvas px, tail first. */
  readonly points: readonly PathPoint[];
  readonly colour: string;
  readonly width: number;
  /** A wider stroke under the line (the panel colour), `casing` px on each side; 0 or absent: none. */
  readonly casing?: number;
  readonly casingColour?: string;
  readonly chunks: number;
  readonly reveal: Beat;
  readonly conceal: Beat;
  /** A dashed line: the share of each chunk left out (`drawnPath`); the casing stays solid. */
  readonly gapShare?: number;
  /** An arrowhead at the end; the line stops inside it. */
  readonly head?: ConnectorHead;
}

/** A drawn connector: casing chunks, line chunks and an optional head (with its own casing). */
export function connector(options: ConnectorOptions): ShapePiece[] {
  const length = polylineLength(options.points);
  const head = options.head;
  // The line ends inside the head, so its round cap never pokes out of the tip.
  const shaft = head ? polylineSlice(options.points, 0, Math.max(1, length - head.length * 0.6)) : options.points;
  const casing = options.casing ?? 0;
  const base = { chunks: options.chunks, reveal: options.reveal, conceal: options.conceal };
  const pieces: ShapePiece[] = [];
  // The casing stays solid under a dashed line, so the dashes read as one path on any footage.
  if (casing > 0) pieces.push(...drawnPath({ ...base, id: `${options.id}:case`, z: options.z, points: shaft, width: options.width + 2 * casing, colour: options.casingColour ?? "#FFFFFF" }));
  pieces.push(...drawnPath({ ...base, ...(options.gapShare ? { gapShare: options.gapShare } : {}), id: options.id, z: options.z + 1, points: shaft, width: options.width, colour: options.colour }));
  if (head) {
    const tip = pathEnd(options.points, Math.min(length, head.length));
    const track: Track = { ...moveTrack({ x: tip.x, y: tip.y }, { move: popOpaque(0), beat: head.enter }, { move: shrinkOpaque(), beat: head.exit }), rz: [[options.window.fromMs, tip.angleDeg]] };
    const path = arrowheadPath(head.length, head.width, 0.18);
    const common = { kind: "shape" as const, fromMs: options.window.fromMs, toMs: options.window.toMs, track, path };
    if (casing > 0) pieces.push({ ...common, id: `${options.id}:headcase`, z: options.z, fill: { colour: options.casingColour ?? "#FFFFFF" }, stroke: { widthPx: 2 * casing, colour: options.casingColour ?? "#FFFFFF" } });
    pieces.push({ ...common, id: `${options.id}:head`, z: options.z + 1, fill: { colour: options.colour } });
  }
  return pieces;
}

// ─── Routing ───────────────────────────────────────────────────────────────

/** An orthogonal elbow from `from` down (or up) to `midY`, across, then on to `to`: a tree or fork branch. */
export function elbowPoints(from: PathPoint, to: PathPoint, midY: number): PathPoint[] {
  if (Math.abs(from[0] - to[0]) < 0.5) return [from, to];
  return [from, [from[0], midY], [to[0], midY], to];
}

/** Where the ray from `rect`'s centre towards `toward` leaves the rect grown by `gap`. */
export function rectExit(rect: DiagramRect, toward: PathPoint, gap = 0): [number, number] {
  const r = growRect(rect, gap);
  const c = rectCentre(r);
  const dx = toward[0] - c.x;
  const dy = toward[1] - c.y;
  const tx = dx === 0 ? Number.POSITIVE_INFINITY : (r.x2 - c.x) / Math.abs(dx);
  const ty = dy === 0 ? Number.POSITIVE_INFINITY : (r.y2 - c.y) / Math.abs(dy);
  const t = Math.min(tx, ty, 1);
  return [c.x + dx * t, c.y + dy * t];
}

/** The straight segment between two boxes' centres, cut `gap` outside each box. */
export function segmentBetweenRects(a: DiagramRect, b: DiagramRect, gap: number): [PathPoint, PathPoint] {
  const ca = rectCentre(a);
  const cb = rectCentre(b);
  return [rectExit(a, [cb.x, cb.y], gap), rectExit(b, [ca.x, ca.y], gap)];
}

/**
 * The arc of the circle (cx, cy, radius) from `startDeg` to `endDeg` (clockwise on screen, 0 = right)
 * that lies outside every box in `avoid` grown by `gap`: from the first sample past the start's box
 * to the last before the end's box. Null when nothing of it is clear.
 */
export function arcBetweenRects(cx: number, cy: number, radius: number, startDeg: number, endDeg: number, avoid: readonly DiagramRect[], gap: number, samples = 96): PathPoint[] | null {
  const grown = avoid.map((rect) => growRect(rect, gap));
  const points: PathPoint[] = [];
  for (let index = 0; index <= samples; index++) {
    const deg = startDeg + ((endDeg - startDeg) * index) / samples;
    const p: PathPoint = [cx + radius * Math.cos((deg * Math.PI) / 180), cy + radius * Math.sin((deg * Math.PI) / 180)];
    const clear = !grown.some((rect) => insideRect(rect, p));
    if (clear) points.push(p);
    else if (points.length > 0) break;
  }
  return points.length >= 2 ? points : null;
}

// ─── Finish ────────────────────────────────────────────────────────────────

const shiftFrames = (frames: Frames | undefined, offset: number): Frames | undefined => frames?.map(([t, value, e]) => (e ? [t, value + offset, e] : [t, value + offset]));

/** Every piece moved by (dx, dy): positions and canvas-px clips (a rounded clip is relative to the pivot). */
export function shiftPieces(pieces: readonly Piece[], dx: number, dy: number): Piece[] {
  return pieces.map((piece) => {
    const track: Track = { ...piece.track, ...(piece.track.x ? { x: shiftFrames(piece.track.x, dx)! } : {}), ...(piece.track.y ? { y: shiftFrames(piece.track.y, dy)! } : {}) };
    const clip: Clip | undefined = piece.clip && piece.clip.radius === undefined ? { ...piece.clip, x1: shiftFrames(piece.clip.x1, dx)!, x2: shiftFrames(piece.clip.x2, dx)!, y1: shiftFrames(piece.clip.y1, dy)!, y2: shiftFrames(piece.clip.y2, dy)! } : piece.clip;
    return { ...piece, track, ...(clip ? { clip } : {}) } as Piece;
  });
}

/** The pieces centred on `centre` by their rest box, reflected about it for right-to-left text, and that box. */
export function centreOnRestBox(pieces: readonly Piece[], measure: Measure, ph: Phases, centre: { readonly x: number; readonly y: number }, rtl: boolean): GraphicBuildResult {
  const box = restBox(pieces, measure, ph, centre);
  const moved = shiftPieces(pieces, centre.x - (box.x1 + box.x2) / 2, centre.y - (box.y1 + box.y2) / 2);
  const out = rtl ? mirrorPieces(moved, centre.x, measure) : moved;
  return { pieces: out, box: restBox(out, measure, ph, centre) };
}
