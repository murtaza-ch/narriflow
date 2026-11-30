import { type Clip, ellipsePath, type Frames, type Measure, type PathCmd, type Piece, polygonPath, polylinePath, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  drawnPath,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  introAt,
  introSpan,
  mirrorPieces,
  mixColour,
  moveTrack,
  type Move,
  mutedText,
  outroAt,
  outroSpan,
  panel,
  type PathPoint,
  type Phases,
  phases,
  popOpaque,
  restBox,
  ringPath,
  rise,
  sequentialFades,
  shrink,
  shrinkOpaque,
  softShadow,
  type TextBlock,
  textBlock,
} from "../kit";

/**
 * callout-leader: a target joined to two labelled details by a leader (families.md §43). The geometry
 * is fixed relative to the graphic's box: a draggable annotation, not subject tracking.
 *
 * - `callout-leader-elbow-feature-pointer`: a target ring scales in, a two-segment elbow extends from
 *   it to one panel holding both label/detail groups.
 * - `callout-leader-dual-branch-comparison`: one target ring, two branches drawn at staggered starts,
 *   each opening its own panel (first group above, second below).
 * - `callout-leader-square-feature-tile`: a target dot, an elbow leader to a square tile whose edges
 *   draw around it before its two groups appear.
 * - `callout-leader-corner-annotation`: four corner brackets spread out around a target area, then a
 *   diagonal leader opens a two-group panel outside them.
 * - `callout-leader-zigzag-caveat`: a caution tab, a three-segment zigzag leader to a spine, and two
 *   label/detail rows that wipe open from the spine.
 * - `callout-leader-scribble-bracket-note`: a vertical bracket draws beside a panel of two stacked
 *   groups, then a small zigzag mark draws at its upper end.
 *
 * Leaders, brackets and borders are fixed polylines cut into opaque chunks (`drawnPath`): they draw on
 * in the intro and retract in the outro. Text fades in turn on an opaque panel after the panel
 * settles, and leaves before it; the zigzag rows wipe (opaque, never fading). A group whose label and
 * detail are both blank collapses (with its branch in the dual layout); a detail without a label is
 * shown on its own. Every reveal finishes inside the intro. Layouts are drawn left to right, centred
 * on the placement by their rest box and reflected for right-to-left text (`mirrorPieces`).
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

export const CALLOUT_LEADER_TIMING = { introMs: 760, outroMs: 320 } as const;

type Pt = { readonly x: number; readonly y: number };

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: Measure;
  readonly ph: Phases;
  readonly centre: Pt;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly muted: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly texts: { readonly label1: string; readonly detail1: string; readonly label2: string; readonly detail2: string };
  readonly rtl: boolean;
  /** Text leaves over the first 35% of the outro. */
  readonly textExit: Beat;
}

const has = (text: string): boolean => text.trim() !== "";

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, CALLOUT_LEADER_TIMING);
  const texts = { label1: fields.label1?.text ?? "", detail1: fields.detail1?.text ?? "", label2: fields.label2?.text ?? "", detail2: fields.detail2?.text ?? "" };
  const first = [texts.label1, texts.detail1, texts.label2, texts.detail2].find(has) ?? "";
  const probe = textBlock({ text: first, font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  return {
    input,
    u: input.u,
    measure: input.measure,
    ph,
    centre: input.centerPx,
    panel: colours.panel!,
    ink: colours.text!,
    accent: colours.accent!,
    muted: mutedText(colours.text!, colours.panel!, 0.4),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    texts,
    rtl: probe.direction === "rtl",
    textExit: outroSpan(ph, 0, 0.35),
  };
}

// ─── Shared parts ──────────────────────────────────────────────────────────

const end = (beat: Beat): number => beat.startMs + beat.durMs;
const at = (c: Ctx, x: number, y: number): PathPoint => [c.centre.x + x * c.u, c.centre.y + y * c.u];
const pt = (p: PathPoint): Pt => ({ x: p[0], y: p[1] });
const still = (t: number, value: number): Frames => [[t, value]];

/** One label/detail group: the label (title face) over its detail (body face). */
interface Group {
  readonly n: 1 | 2;
  readonly label: TextBlock;
  readonly detail: TextBlock;
  readonly gap: number;
  readonly width: number;
  readonly height: number;
}

const SIZES = { label: 40, detail: 29 } as const;

/** Group `n` wrapped to `maxWidth`, or null when both its texts are blank. */
function group(c: Ctx, n: 1 | 2, maxWidth: number, sizes: { label: number; detail: number } = SIZES): Group | null {
  const labelText = n === 1 ? c.texts.label1 : c.texts.label2;
  const detailText = n === 1 ? c.texts.detail1 : c.texts.detail2;
  if (!has(labelText) && !has(detailText)) return null;
  const label = textBlock({ text: labelText, font: c.title, sizePx: sizes.label * c.u, minSizePx: sizes.label * 0.8 * c.u, maxWidth, maxLines: 2, lineHeight: 1.1 }, c.measure);
  const detail = textBlock({ text: detailText, font: c.body, sizePx: sizes.detail * c.u, minSizePx: sizes.detail * 0.85 * c.u, maxWidth, maxLines: 2, lineHeight: 1.24 }, c.measure);
  const gap = label.lines.length > 0 && detail.lines.length > 0 ? 12 * c.u : 0;
  return { n, label, detail, gap, width: Math.max(label.width, detail.width), height: label.height + gap + detail.height };
}

/** Two groups stacked with a hairline divider between them (when both are there). */
interface Stack {
  readonly groups: readonly { readonly g: Group; readonly top: number }[];
  /** The divider's offset from the stack's top, when both groups are there. */
  readonly divider: number | null;
  readonly width: number;
  readonly height: number;
}

function stack(c: Ctx, maxWidth: number, sizes?: { label: number; detail: number }, gapU = 52): Stack {
  const found = [group(c, 1, maxWidth, sizes), group(c, 2, maxWidth, sizes)].filter((g): g is Group => g !== null);
  const gap = gapU * c.u;
  let y = 0;
  const groups = found.map((g, index) => {
    const top = y + (index > 0 ? gap : 0);
    y = top + g.height;
    return { g, top };
  });
  const second = groups[1];
  return { groups, divider: second ? second.top - gap / 2 : null, width: Math.max(0, ...found.map((g) => g.width)), height: y };
}

interface TextItem {
  readonly id: string;
  readonly block: TextBlock;
  readonly x1: number;
  readonly top: number;
  readonly fill: string;
}

/** The lines of every item, left aligned at `x1` from `top`, rising in together and fading in turn (out in reverse). */
function fadingLines(c: Ctx, items: readonly TextItem[], z: number, enter: Beat, exit: Beat = c.textExit): Piece[] {
  const lines = items.flatMap((item) => item.block.lines.map((line, index) => ({ item, line, index })));
  const turns = sequentialFades(enter, exit, lines.length);
  return lines.map(({ item, line, index }, k) => {
    const rest = { x: item.x1, y: item.top + line.baseline };
    return blockTextPiece(item.block, {
      id: `${item.id}:${index}`,
      z,
      fromMs: c.ph.fromMs,
      toMs: c.ph.toMs,
      text: line.text,
      fill: item.fill,
      anchor: "baseline-left",
      track: { ...moveTrack(rest, { move: rise(12 * c.u), beat: enter }, null), o: fadeFrames(turns[k]!.fadeIn, turns[k]!.fadeOut) },
      language: c.input.language,
    });
  });
}

/** A group's text items at (x1, top). */
const groupItems = (c: Ctx, g: Group, x1: number, top: number): TextItem[] => [
  { id: `label${g.n}`, block: g.label, x1, top, fill: c.ink },
  // A detail without a label stands on its own, in the text colour.
  { id: `detail${g.n}`, block: g.detail, x1, top: top + g.label.height + g.gap, fill: g.label.lines.length > 0 ? c.muted : c.ink },
];

/** A card that rises and settles (opaque about a third into its beat) and shrinks away after its text. */
function card(c: Ctx, o: { id: string; z: number; centre: Pt; width: number; height: number; radius: number; enter: Beat; leave?: Beat; shadow?: boolean }): ShapePiece {
  return panel({
    id: o.id,
    z: o.z,
    fromMs: c.ph.fromMs,
    toMs: c.ph.toMs,
    width: o.width,
    height: o.height,
    radius: o.radius,
    fill: c.panel,
    ...(o.shadow === false ? {} : { shadow: softShadow(c.u, 0.2) }),
    track: moveTrack(o.centre, { move: { ...combine(rise(24 * c.u), fadeScale(0.94)), fadeShare: 0.35 }, beat: o.enter }, { move: shrink(0.94), beat: o.leave ?? outroSpan(c.ph, 0.35, 0.75) }),
  });
}

/** A hairline divider on a card at `y` from `x1` to `x2`, fading in turn after the text above it. */
function divider(c: Ctx, id: string, z: number, x1: number, x2: number, y: number, show: Beat, hide: Beat): ShapePiece {
  return { id, kind: "shape", z, fromMs: c.ph.fromMs, toMs: c.ph.toMs, track: { x: still(c.ph.fromMs, 0), y: still(c.ph.fromMs, 0), o: fadeFrames(show, hide) }, path: polylinePath([[x1, y], [x2, y]]), stroke: { widthPx: 3 * c.u, colour: mixColour(c.panel, c.ink, 0.12) } };
}

/** A stack on a card whose left edge (or `anchorY` point on it) sits at `left`: card, divider and text. */
function stackCard(c: Ctx, s: Stack, o: { left: number; centreY: number; padX: number; padY: number; minWidth: number; z: number; enter: Beat; textEnter: Beat; id?: string }): { pieces: Piece[]; x1: number; x2: number; y1: number; y2: number } {
  const { u } = c;
  const width = Math.max(o.minWidth, s.width + 2 * o.padX * u);
  const height = s.height + 2 * o.padY * u;
  const x1 = o.left;
  const y1 = o.centreY - height / 2;
  const id = o.id ?? "card";
  const pieces: Piece[] = [card(c, { id, z: o.z, centre: { x: x1 + width / 2, y: o.centreY }, width, height, radius: 28 * u, enter: o.enter })];
  const items = s.groups.flatMap(({ g, top }) => groupItems(c, g, x1 + o.padX * u, y1 + o.padY * u + top));
  // Text of the first group, then the divider, then the second group, each in its share of the beat.
  const firstCount = s.groups[0] ? s.groups[0].g.label.lines.length + s.groups[0].g.detail.lines.length : 0;
  const total = items.reduce((sum, item) => sum + item.block.lines.length, 0) + (s.divider !== null ? 1 : 0);
  const share = (from: number, count: number, beat: Beat): Beat => ({ startMs: beat.startMs + (beat.durMs * from) / Math.max(1, total), durMs: (beat.durMs * count) / Math.max(1, total) });
  if (s.divider === null) pieces.push(...fadingLines(c, items, o.z + 1, o.textEnter));
  else {
    const firstItems = items.slice(0, 2);
    const secondItems = items.slice(2);
    pieces.push(...fadingLines(c, firstItems, o.z + 1, share(0, firstCount, o.textEnter), share(total - firstCount, firstCount, c.textExit)));
    pieces.push(divider(c, `${id}:rule`, o.z + 1, x1 + o.padX * u, x1 + width - o.padX * u, y1 + o.padY * u + s.divider, share(firstCount, 1, o.textEnter), share(total - firstCount - 1, 1, c.textExit)));
    pieces.push(...fadingLines(c, secondItems, o.z + 1, share(firstCount + 1, total - firstCount - 1, o.textEnter), share(0, total - firstCount - 1, c.textExit)));
  }
  return { pieces, x1, x2: x1 + width, y1, y2: y1 + height };
}

/** A target: an accent ring around an accent dot, popping in opaque and collapsing at the outro's end. */
function target(c: Ctx, o: { centre: Pt; outer: number; band: number; dot: number; enter: Beat; z: number; ring?: boolean }): ShapePiece[] {
  const { u } = c;
  const track = moveTrack(o.centre, { move: popOpaque(0), beat: o.enter }, { move: shrinkOpaque(), beat: outroSpan(c.ph, 0.62, 0.95) });
  const pieces: ShapePiece[] = [{ id: "target:dot", kind: "shape", z: o.z, fromMs: c.ph.fromMs, toMs: c.ph.toMs, track, path: ellipsePath(0, 0, o.dot * u), fill: { colour: c.accent }, stroke: { widthPx: 5 * u, colour: c.panel } }];
  if (o.ring !== false) pieces.unshift({ id: "target:ring", kind: "shape", z: o.z, fromMs: c.ph.fromMs, toMs: c.ph.toMs, track, path: ringPath(0, 0, o.outer * u, (o.outer - o.band) * u), fill: { colour: c.accent } });
  return pieces;
}

/** A leader along `points`, drawn on over `reveal` and retracting from its start over `conceal`. */
const leader = (c: Ctx, id: string, z: number, points: readonly PathPoint[], reveal: Beat, conceal: Beat = outroSpan(c.ph, 0.15, 0.62), width = 7, chunks = 16): ShapePiece[] =>
  drawnPath({ id, z, points, chunks, width: width * c.u, colour: c.accent, reveal, conceal });

/** `from` moved `distance` towards `to`. */
function toward(from: PathPoint, to: PathPoint, distance: number): PathPoint {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  return [from[0] + ((to[0] - from[0]) * distance) / length, from[1] + ((to[1] - from[1]) * distance) / length];
}

const shiftFrames = (frames: Frames | undefined, offset: number): Frames | undefined => frames?.map(([t, value, e]) => (e ? [t, value + offset, e] : [t, value + offset]));

/** Every piece moved by (dx, dy): positions and canvas-px clips (a rounded clip is relative to the pivot). */
function shifted(pieces: readonly Piece[], dx: number, dy: number): Piece[] {
  return pieces.map((piece) => {
    const track: Track = { ...piece.track, ...(piece.track.x ? { x: shiftFrames(piece.track.x, dx)! } : {}), ...(piece.track.y ? { y: shiftFrames(piece.track.y, dy)! } : {}) };
    const clip: Clip | undefined = piece.clip && piece.clip.radius === undefined ? { ...piece.clip, x1: shiftFrames(piece.clip.x1, dx)!, x2: shiftFrames(piece.clip.x2, dx)!, y1: shiftFrames(piece.clip.y1, dy)!, y2: shiftFrames(piece.clip.y2, dy)! } : piece.clip;
    return { ...piece, track, ...(clip ? { clip } : {}) } as Piece;
  });
}

/** The pieces centred on the placement by their rest box, reflected for right-to-left text, and that box. */
function finish(c: Ctx, pieces: Piece[]): GraphicBuildResult {
  const box = restBox(pieces, c.measure, c.ph, c.centre);
  const moved = shifted(pieces, c.centre.x - (box.x1 + box.x2) / 2, c.centre.y - (box.y1 + box.y2) / 2);
  const out = c.rtl ? mirrorPieces(moved, c.centre.x, c.measure) : moved;
  return { pieces: out, box: restBox(out, c.measure, c.ph, c.centre) };
}

// ─── callout-leader-elbow-feature-pointer ─────────────────────────────────

const ELBOW = { maxText: 400, padX: 38, padY: 34, minW: 300, left: -110, cardY: -20 } as const;
const ELBOW_Z = { leader: 0, target: 1, card: 2 } as const;

function elbowFeaturePointer(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = ELBOW;
  const pieces: Piece[] = [];
  const t = at(c, -310, 150);
  const elbow = at(c, -200, P.cardY);
  const attach = at(c, P.left, P.cardY);
  pieces.push(...target(c, { centre: pt(t), outer: 40, band: 9, dot: 15, enter: introSpan(ph, 0, 0.3), z: ELBOW_Z.target }));
  pieces.push(...leader(c, "leader", ELBOW_Z.leader, [toward(t, elbow, 48 * u), elbow, attach], introSpan(ph, 0.2, 0.56)));
  const s = stack(c, P.maxText * u);
  if (s.groups.length > 0) pieces.push(...stackCard(c, s, { left: attach[0], centreY: attach[1], padX: P.padX, padY: P.padY, minWidth: P.minW * u, z: ELBOW_Z.card, enter: introSpan(ph, 0.46, 0.76), textEnter: introSpan(ph, 0.6, 1) }).pieces);
  return finish(c, pieces);
}

// ─── callout-leader-dual-branch-comparison ─────────────────────────────────

const DUAL = { maxText: 380, padX: 34, padY: 30, minW: 260, left: -100, branchY: 140, gap: 16, elbowX: -190 } as const;
const DUAL_Z = { leader: 0, target: 1, card: 2 } as const;

function dualBranchComparison(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = DUAL;
  const pieces: Piece[] = [];
  const t = at(c, -300, 0);
  pieces.push(...target(c, { centre: pt(t), outer: 40, band: 9, dot: 15, enter: introSpan(ph, 0, 0.28), z: DUAL_Z.target }));
  const groups = [group(c, 1, P.maxText * u), group(c, 2, P.maxText * u)];
  groups.forEach((g, index) => {
    if (!g) return;
    const up = index === 0;
    const height = g.height + 2 * P.padY * u;
    // Panels sit above and below the target's line, never meeting, their branch ending at their left edge's middle.
    // No shadows: two soft shadows this close would stack translucently.
    const y = up ? Math.min(-P.branchY * u, -(P.gap * u) / 2 - height / 2) : Math.max(P.branchY * u, (P.gap * u) / 2 + height / 2);
    const cy = c.centre.y + y;
    const elbow: PathPoint = [c.centre.x + P.elbowX * u, cy];
    const attach: PathPoint = [c.centre.x + P.left * u, cy];
    const branchStart = toward(t, elbow, 48 * u);
    const delay = up ? 0 : 0.12;
    pieces.push(...leader(c, `branch${g.n}`, DUAL_Z.leader, [branchStart, elbow, attach], introSpan(ph, 0.18 + delay, 0.5 + delay)));
    const width = Math.max(P.minW * u, g.width + 2 * P.padX * u);
    const x1 = attach[0];
    pieces.push(card(c, { id: `card${g.n}`, z: DUAL_Z.card, centre: { x: x1 + width / 2, y: cy }, width, height, radius: 26 * u, enter: introSpan(ph, 0.44 + delay, 0.7 + delay), shadow: false }));
    pieces.push(...fadingLines(c, groupItems(c, g, x1 + P.padX * u, cy - height / 2 + P.padY * u), DUAL_Z.card + 1, introSpan(ph, 0.58 + delay, 0.88 + delay)));
  });
  return finish(c, pieces);
}

// ─── callout-leader-square-feature-tile ────────────────────────────────────

const TILE = { maxText: 360, pad: 40, minSide: 340, left: -110, border: 6, chunks: 24 } as const;
const TILE_Z = { leader: 0, target: 1, tile: 2, border: 4 } as const;

function squareFeatureTile(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = TILE;
  const pieces: Piece[] = [];
  const s = stack(c, P.maxText * u, { label: 38, detail: 28 }, 40);
  const side = Math.max(P.minSide * u, s.width + 2 * P.pad * u, s.height + 2 * P.pad * u);
  const x1 = c.centre.x + P.left * u;
  const y1 = c.centre.y - side / 2;
  const attachY = c.centre.y + Math.min(side / 2 - 40 * u, 70 * u);
  const dot = at(c, -330, 170);
  const elbow: PathPoint = [c.centre.x - 230 * u, dot[1]];
  pieces.push(...target(c, { centre: pt(dot), outer: 0, band: 0, dot: 17, enter: introSpan(ph, 0, 0.24), z: TILE_Z.target, ring: false }));
  pieces.push(...leader(c, "leader", TILE_Z.leader, [toward(dot, elbow, 24 * u), elbow, [x1, attachY]], introSpan(ph, 0.16, 0.42)));
  // The tile: its fill settles while its four edges draw around it from the leader's end.
  pieces.push({
    id: "tile",
    kind: "shape",
    z: TILE_Z.tile,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack({ x: x1 + side / 2, y: c.centre.y }, { move: fadeScale(0.97), beat: introSpan(ph, 0.36, 0.62) }, { move: shrink(0.96), beat: outroSpan(ph, 0.5, 0.85) }),
    path: roundedRectPath(-side / 2, -side / 2, side, side, 8 * u),
    fill: { colour: c.panel },
    shadows: [softShadow(u, 0.2)],
  });
  const x2 = x1 + side;
  const y2 = y1 + side;
  const edges: PathPoint[] = [[x1, attachY], [x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1, attachY]];
  pieces.push(...drawnPath({ id: "edge", z: TILE_Z.border, points: edges, chunks: P.chunks, width: P.border * u, colour: c.accent, reveal: introSpan(ph, 0.4, 0.72), conceal: outroSpan(ph, 0.3, 0.6) }));
  const items = s.groups.flatMap(({ g, top }) => groupItems(c, g, x1 + P.pad * u, c.centre.y - s.height / 2 + top));
  pieces.push(...fadingLines(c, items, TILE_Z.tile + 1, introSpan(ph, 0.7, 1)));
  return finish(c, pieces);
}

// ─── callout-leader-corner-annotation ──────────────────────────────────────

const CORNER = { areaW: 300, areaH: 220, areaX: -200, areaY: 80, arm: 56, stroke: 9, maxText: 380, padX: 36, padY: 32, minW: 280 } as const;
const CORNER_Z = { bracket: 0, leader: 0, card: 2 } as const;

function cornerAnnotation(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = CORNER;
  const pieces: Piece[] = [];
  const cx = c.centre.x + P.areaX * u;
  const cy = c.centre.y + P.areaY * u;
  const hw = (P.areaW / 2) * u;
  const hh = (P.areaH / 2) * u;
  const arm = P.arm * u;
  // Four brackets spread out from the area's middle to its corners at full opacity, then hold.
  const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  corners.forEach(([sx, sy], index) => {
    const corner = { x: cx + sx * hw, y: cy + sy * hh };
    const spread: Move = { pose: { dx: -sx * hw * 0.55, dy: -sy * hh * 0.55, scale: 0, opacity: 1 }, ease: "outBack", fadeShare: 1 };
    const back: Move = { pose: { dx: -sx * hw * 0.4, dy: -sy * hh * 0.4, scale: 0, opacity: 1 }, ease: "in", fadeShare: 1 };
    pieces.push({
      id: `bracket${index}`,
      kind: "shape",
      z: CORNER_Z.bracket,
      fromMs: ph.fromMs,
      toMs: ph.toMs,
      track: moveTrack(corner, { move: spread, beat: introSpan(ph, 0.02 + 0.04 * index, 0.4 + 0.04 * index) }, { move: back, beat: outroSpan(ph, 0.55, 0.92) }),
      path: polylinePath([[0, -sy * arm], [0, 0], [-sx * arm, 0]]),
      stroke: { widthPx: P.stroke * u, colour: c.accent },
    });
  });
  // A diagonal leader from outside the upper right bracket to the panel's lower left corner.
  const start: PathPoint = [cx + hw + 22 * u, cy - hh - 22 * u];
  const tip: PathPoint = [start[0] + 96 * u, start[1] - 96 * u];
  pieces.push(...leader(c, "leader", CORNER_Z.leader, [start, tip], introSpan(ph, 0.4, 0.62), outroSpan(ph, 0.15, 0.55), 7, 10));
  const s = stack(c, P.maxText * u);
  if (s.groups.length > 0) {
    const height = s.height + 2 * P.padY * u;
    const left = tip[0] - 6 * u;
    pieces.push(...stackCard(c, s, { left, centreY: tip[1] + 34 * u - height / 2, padX: P.padX, padY: P.padY, minWidth: P.minW * u, z: CORNER_Z.card, enter: introSpan(ph, 0.54, 0.8), textEnter: introSpan(ph, 0.66, 1) }).pieces);
  }
  return finish(c, pieces);
}

// ─── callout-leader-zigzag-caveat ──────────────────────────────────────────

const ZIG = { tab: 116, radius: 26, maxText: 400, rowPadX: 30, rowPadY: 22, rowGap: 14, spine: 8, left: -40, minRowW: 260 } as const;
const ZIG_Z = { leader: 0, tab: 1, glyph: 2, row: 3, rowText: 4, spine: 5 } as const;

/** A warning sign about (0, 0): a rounded triangle outline with an exclamation mark, `size` tall. */
function warningGlyph(size: number): { triangle: PathCmd[]; bar: PathCmd[]; dot: PathCmd[] } {
  const h = size;
  const w = size * 1.12;
  return {
    triangle: polygonPath([[0, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]),
    bar: polylinePath([[0, -h * 0.14], [0, h * 0.16]]),
    dot: ellipsePath(0, h * 0.33, h * 0.055),
  };
}

function zigzagCaveat(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = ZIG;
  const pieces: Piece[] = [];
  const groups = [group(c, 1, P.maxText * u, { label: 36, detail: 27 }), group(c, 2, P.maxText * u, { label: 36, detail: 27 })].filter((g): g is Group => g !== null);
  const rows = groups.map((g) => ({ g, width: Math.max(P.minRowW * u, g.width + 2 * P.rowPadX * u), height: g.height + 2 * P.rowPadY * u }));
  const stackH = rows.reduce((sum, row) => sum + row.height, 0) + Math.max(0, rows.length - 1) * P.rowGap * u;
  const spineH = Math.max(120 * u, stackH);
  const spineX = c.centre.x + P.left * u;
  const midY = c.centre.y;

  // The caution tab, upper left; it pops with one small turn settle.
  const tabCentre = at(c, -330, -150);
  const tabSize = P.tab * u;
  const tabTrack: Track = { ...moveTrack(pt(tabCentre), { move: popOpaque(0), beat: introSpan(ph, 0, 0.3) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.6, 0.95) }), rz: [[introAt(ph, 0.1), -14], [introAt(ph, 0.42), 0, "outBack"]] };
  pieces.push({ id: "tab", kind: "shape", z: ZIG_Z.tab, fromMs: ph.fromMs, toMs: ph.toMs, track: tabTrack, path: roundedRectPath(-tabSize / 2, -tabSize / 2, tabSize, tabSize, P.radius * u), fill: { colour: c.accent } });
  const glyph = warningGlyph(tabSize * 0.5);
  const onAccent = contrastText(c.accent);
  const glyphStroke = { widthPx: 7 * u, colour: onAccent };
  pieces.push({ id: "tab:sign", kind: "shape", z: ZIG_Z.glyph, fromMs: ph.fromMs, toMs: ph.toMs, track: tabTrack, path: glyph.triangle, stroke: glyphStroke });
  pieces.push({ id: "tab:bar", kind: "shape", z: ZIG_Z.glyph, fromMs: ph.fromMs, toMs: ph.toMs, track: tabTrack, path: glyph.bar, stroke: glyphStroke });
  pieces.push({ id: "tab:dot", kind: "shape", z: ZIG_Z.glyph, fromMs: ph.fromMs, toMs: ph.toMs, track: tabTrack, path: glyph.dot, fill: { colour: onAccent } });

  // Three segments, a lightning zigzag: down past the spine's middle, back up, then down onto it.
  const from: PathPoint = [tabCentre[0] + tabSize / 2 + 18 * u, tabCentre[1] + tabSize * 0.2];
  const to: PathPoint = [spineX - 6 * u, midY];
  const span = to[0] - from[0];
  const zig: PathPoint[] = [from, [from[0] + span * 0.36, to[1] + 44 * u], [from[0] + span * 0.64, from[1] + 10 * u], to];
  pieces.push(...leader(c, "leader", ZIG_Z.leader, zig, introSpan(ph, 0.2, 0.5), outroSpan(ph, 0.3, 0.7), 7, 18));
  // The spine pops from its middle, then the rows wipe open from it.
  pieces.push({
    id: "spine",
    kind: "shape",
    z: ZIG_Z.spine,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: { ...moveTrack({ x: spineX, y: midY }, null, null), sy: [[introAt(ph, 0.46), 0], [introAt(ph, 0.62), 1, "outBack"], [outroAt(ph, 0.25), 1], [outroAt(ph, 0.55), 0, "in"]], sx: still(ph.fromMs, 1) },
    path: roundedRectPath(-(P.spine / 2) * u, -spineH / 2, P.spine * u, spineH, (P.spine / 2) * u),
    fill: { colour: c.accent },
  });
  let y = midY - stackH / 2;
  rows.forEach((row, index) => {
    const x1 = spineX;
    const x2 = spineX + row.width;
    const top = y;
    y += row.height + P.rowGap * u;
    const open: Beat = introSpan(ph, 0.6 + 0.1 * index, 0.86 + 0.1 * index);
    const close: Beat = outroSpan(ph, 0.1 - 0.08 * index + 0.08, 0.3 - 0.08 * index + 0.08);
    const clip: Clip = { x1: still(ph.fromMs, x1), y1: still(ph.fromMs, top - 20 * u), x2: [[open.startMs, x1], [end(open), x2 + 4 * u, "inOut"], [close.startMs, x2 + 4 * u], [end(close), x1, "in"]], y2: still(ph.fromMs, top + row.height + 20 * u) };
    pieces.push({ id: `row${row.g.n}`, kind: "shape", z: ZIG_Z.row, fromMs: ph.fromMs, toMs: ph.toMs, track: { x: still(ph.fromMs, x1 + row.width / 2), y: still(ph.fromMs, top + row.height / 2) }, path: roundedRectPath(-row.width / 2, -row.height / 2, row.width, row.height, [0, 22 * u, 22 * u, 0]), fill: { colour: c.panel }, clip });
    for (const item of groupItems(c, row.g, x1 + P.rowPadX * u, top + P.rowPadY * u)) {
      item.block.lines.forEach((line, lineIndex) => {
        pieces.push({ ...blockTextPiece(item.block, { id: `${item.id}:${lineIndex}`, z: ZIG_Z.rowText, fromMs: ph.fromMs, toMs: ph.toMs, text: line.text, fill: item.fill, anchor: "baseline-left", track: { x: still(ph.fromMs, item.x1), y: still(ph.fromMs, item.top + line.baseline) }, language: c.input.language }), clip });
      });
    }
  });
  return finish(c, pieces);
}

// ─── callout-leader-scribble-bracket-note ──────────────────────────────────

const BRACKET = { maxText: 420, padX: 36, padY: 32, minW: 320, minH: 180, gap: 34, hook: 28, stroke: 8, chunks: 20, zig: 22 } as const;
const BRACKET_Z = { bracket: 0, card: 1, mark: 3 } as const;

function scribbleBracketNote(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = BRACKET;
  const pieces: Piece[] = [];
  const s = stack(c, P.maxText * u);
  const height = Math.max(P.minH * u, s.height + 2 * P.padY * u);
  const left = c.centre.x - 140 * u;
  const bx = left - P.gap * u;
  const top = c.centre.y - height / 2;
  const bottom = c.centre.y + height / 2;
  const hook = P.hook * u;
  // The bracket draws top to bottom beside the note.
  pieces.push(...drawnPath({ id: "bracket", z: BRACKET_Z.bracket, points: [[bx + hook, top], [bx, top], [bx, bottom], [bx + hook, bottom]], chunks: P.chunks, width: P.stroke * u, colour: c.accent, reveal: introSpan(ph, 0.04, 0.48), conceal: outroSpan(ph, 0.35, 0.8) }));
  if (s.groups.length > 0) pieces.push(...stackCard(c, s, { left, centreY: c.centre.y, padX: P.padX, padY: P.padY, minWidth: P.minW * u, z: BRACKET_Z.card, enter: introSpan(ph, 0.3, 0.6), textEnter: introSpan(ph, 0.46, 0.84) }).pieces);
  // A small zigzag mark at the bracket's upper end, drawn once after the note.
  const z = P.zig * u;
  const zx = bx - 18 * u;
  const zy = top - 26 * u;
  const zig: PathPoint[] = [[zx - 2.2 * z, zy + 0.6 * z], [zx - 1.5 * z, zy - 0.6 * z], [zx - 0.8 * z, zy + 0.6 * z], [zx - 0.1 * z, zy - 0.6 * z], [zx + 0.6 * z, zy + 0.6 * z]];
  pieces.push(...drawnPath({ id: "mark", z: BRACKET_Z.mark, points: zig, chunks: 8, width: 7 * u, colour: c.accent, reveal: introSpan(ph, 0.8, 1), conceal: outroSpan(ph, 0.05, 0.35) }));
  return finish(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "callout-leader-elbow-feature-pointer": elbowFeaturePointer,
  "callout-leader-dual-branch-comparison": dualBranchComparison,
  "callout-leader-square-feature-tile": squareFeatureTile,
  "callout-leader-corner-annotation": cornerAnnotation,
  "callout-leader-zigzag-caveat": zigzagCaveat,
  "callout-leader-scribble-bracket-note": scribbleBracketNote,
};

export const calloutLeaderProgram: GraphicProgram = {
  family: "callout-leader",
  build: (input) => (VARIANTS[input.variant] ?? elbowFeaturePointer)(input),
};

