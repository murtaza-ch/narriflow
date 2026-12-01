import { type Clip, ellipsePath, type Frames, type Measure, mixColour, type PathCmd, type Piece, polygonPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  drawnPath,
  fadeFrames,
  flattenCubics,
  type GraphicFace,
  graphicFace,
  introAt,
  introSpan,
  type Move,
  moveTrack,
  outroAt,
  outroSpan,
  type PathPoint,
  type Phases,
  popOpaque,
  restBox,
  sequentialFades,
  shrinkOpaque,
  type TextBlock,
  textBlock,
  wholeWordBlock,
} from "../kit";
import { type OutlinePt, roundedPolygonPath, smoothClosedPath, transformPath } from "../kit/doodle-shape";
import { decorativePhases } from "../kit/hold-motion";

/**
 * doodle-word: one short editable word on a drawn badge (doodles catalogue §6, catalogue-2 §6, catalogue-3 §6). Sixteen badge geometries, each with
 * its own reveal; the word (one measured line shrunk to fit, two only for a phrase that cannot fit one, never split into glyph paths) fades in only once
 * its backing is opaque and at full size, the accent marks finish by the intro's end, and the hold is still (a
 * word never takes decorative hold motion). In the outro the word leaves first, then the badge retracts. A blank
 * word leaves the badge at its smallest width with its accents. Every badge piece is opaque, so nothing stacks
 * translucently; the word is the only fading piece and always sits on an opaque panel.
 *
 * Geometry is in design units around the placement (badge centre); the word is at most 300u wide and the badge
 * at most 380u.
 */

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly ph: Phases;
  readonly x: number;
  readonly y: number;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly face: GraphicFace;
  readonly word: string;
  readonly measure: Measure;
}

function context(input: GraphicBuildInput): Ctx {
  return {
    input,
    u: input.u,
    ph: decorativePhases(input.fromMs, input.toMs),
    x: input.centerPx.x,
    y: input.centerPx.y,
    panel: input.colours.panel!,
    ink: input.colours.ink!,
    accent: input.colours.accent!,
    face: graphicFace(input.fonts.title ?? "Caveat Brush"),
    word: input.fields.word?.text ?? "",
    measure: input.measure,
  };
}

// ─── Shared parts ──────────────────────────────────────────────────────────

type Pt = readonly [number, number];

const end = (beat: Beat): number => beat.startMs + beat.durMs;
/** Design units → canvas px around the placement. */
const at = (c: Ctx, x: number, y: number): [number, number] => [c.x + x * c.u, c.y + y * c.u];
/** Local design units → local px (a path drawn about its piece's pivot). */
const local = (c: Ctx, points: readonly Pt[]): [number, number][] => points.map(([x, y]) => [x * c.u, y * c.u]);

/** Grows from nothing to rest without overshoot, opaque throughout: a panel filling an outline already drawn. */
const grow: Move = { pose: { scale: 0, opacity: 1 }, ease: "outQuint", fadeShare: 1 };

/**
 * The word, at most `maxWidth` u wide (and never over 300u): one line of `size` u, shrinking to half before it
 * would be cut; a word that still does not fit (a long CJK phrase) wraps to two lines at that half size, whole
 * words first, before an ellipsis cuts it.
 */
function fitWord(c: Ctx, size: number, maxWidth: number, minShare = 0.5): TextBlock {
  const options = { text: c.word, font: c.face, sizePx: size * c.u, minSizePx: size * minShare * c.u, maxWidth: Math.min(300, maxWidth) * c.u, maxLines: 1 };
  const single = textBlock(options, c.measure);
  return single.truncated ? wholeWordBlock({ ...options, sizePx: size * 0.5 * c.u, maxLines: 2, lineHeight: 1.1 }, c.measure) : single;
}

/** The bottom of the word's lowest descender, u below its centre (`wordPieces`); 0 when blank. */
const wordBottomU = (c: Ctx, block: TextBlock): number => (block.lines.length > 0 ? ((block.lines.at(-1)!.baseline) / 2 + 0.24 * block.sizePx) / c.u : 0);

/** The word's width in u (0 when blank). */
const widthU = (c: Ctx, block: TextBlock): number => block.width / c.u;

/** The word centred on (x, y) u (its lines' cap tops to last baseline centred there), fading in over `enter` and out over `exit`. */
function wordPieces(c: Ctx, block: TextBlock, o: { x: number; y: number; z: number; fill: string; enter: Beat; exit: Beat }): Piece[] {
  const [px, py] = at(c, o.x, o.y);
  const top = py - (block.lines.at(-1)?.baseline ?? 0) / 2;
  // Two lines' boxes can meet: they fade in turn, never partly transparent together.
  const turns = sequentialFades(o.enter, o.exit, block.lines.length);
  return block.lines.map((line, index) =>
    blockTextPiece(block, {
      id: `word${index}`,
      z: o.z,
      fromMs: o.enter.startMs,
      toMs: end(o.exit),
      text: line.text,
      fill: o.fill,
      anchor: "baseline-center",
      track: { x: [[o.enter.startMs, px]], y: [[o.enter.startMs, top + line.baseline]], o: fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut) },
      language: c.input.language,
    }),
  );
}

function shape(c: Ctx, o: { id: string; z: number; path: PathCmd[]; track: Track; fill?: string; stroke?: { width: number; colour: string }; clip?: Clip; fromMs?: number; toMs?: number }): ShapePiece {
  return {
    id: o.id,
    kind: "shape",
    z: o.z,
    fromMs: o.fromMs ?? c.ph.fromMs,
    toMs: o.toMs ?? c.ph.toMs,
    track: o.track,
    path: o.path,
    ...(o.fill ? { fill: { colour: o.fill } } : {}),
    ...(o.stroke ? { stroke: { widthPx: o.stroke.width * c.u, colour: o.stroke.colour } } : {}),
    ...(o.clip ? { clip: o.clip } : {}),
  };
}

/** A small opaque accent mark (accent fill, ink contour) popping about `pivot` u and shrinking away. */
function accentMark(c: Ctx, o: { id: string; z: number; pivot: Pt; points: readonly Pt[]; enter: Beat; exit: Beat; contour?: number }): ShapePiece {
  const [px, py] = at(c, o.pivot[0], o.pivot[1]);
  return shape(c, {
    id: o.id,
    z: o.z,
    path: polygonPath(local(c, o.points)),
    fill: c.accent,
    stroke: { width: o.contour ?? 4.5, colour: c.ink },
    track: moveTrack({ x: px, y: py }, { move: popOpaque(0), beat: o.enter }, { move: shrinkOpaque(), beat: o.exit }),
  });
}

/** A tapered wedge from `inner` to `outer` u (local to its own base), `base` u wide at the base, `tip` u at the tip. */
function wedge(angleDeg: number, length: number, base: number, tip: number): Pt[] {
  const a = (angleDeg * Math.PI) / 180;
  const [dx, dy, nx, ny] = [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a)];
  return [
    [(nx * base) / 2, (ny * base) / 2],
    [dx * length + (nx * tip) / 2, dy * length + (ny * tip) / 2],
    [dx * length - (nx * tip) / 2, dy * length - (ny * tip) / 2],
    [(-nx * base) / 2, (-ny * base) / 2],
  ];
}

/** A clip over `box` (canvas px) whose right edge wipes in from the left over `enter` and back over `exit`. */
function wipeRight(box: { x1: number; y1: number; x2: number; y2: number }, enter: Beat, exit: Beat): Clip {
  const still = (value: number): Frames => [[enter.startMs, value]];
  return {
    x1: still(box.x1),
    y1: still(box.y1),
    y2: still(box.y2),
    x2: [[enter.startMs, box.x1], [end(enter), box.x2, "inOut"], [exit.startMs, box.x2], [end(exit), box.x1, "in"]],
  };
}

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));

function finish(c: Ctx, pieces: Piece[]): GraphicBuildResult {
  return { pieces, box: restBox(pieces, c.measure, c.ph, { x: c.x, y: c.y }) };
}

// ─── doodle-word-question-puff ─────────────────────────────────────────────

/** A closed puffy outline round an ellipse: `bumps` uneven scallops, clockwise from the left. */
function puffOutline(rx: number, ry: number): Pt[] {
  const offsets = [0, 0.1, -0.06, 0.12, -0.08, 0.05, -0.1, 0.08, -0.04, 0.06];
  const bulges = [1.3, 1.22, 1.34, 1.2, 1.28, 1.36, 1.22, 1.3, 1.24, 1.32];
  const count = offsets.length;
  const step = (2 * Math.PI) / count;
  const angle = (index: number) => Math.PI + (index % count) * step + offsets[index % count]! * step;
  const on = (theta: number, scale = 1): Pt => [Math.cos(theta) * rx * scale, Math.sin(theta) * ry * scale];
  const points: Pt[] = [on(angle(0))];
  for (let index = 0; index < count; index++) {
    const [a, b] = [angle(index), angle(index + 1) + (index + 1 === count ? 2 * Math.PI : 0)];
    const bulge = bulges[index]!;
    const from = on(a);
    const to = on(b);
    points.push(...flattenCubics(from, [[on(a + (b - a) * 0.12, bulge), on(b - (b - a) * 0.12, bulge), to]], 7).slice(1));
  }
  return points;
}

function questionPuff(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { ph } = c;
  const block = fitWord(c, 62, 228);
  const rx = clamp(widthU(c, block) / 2 + 40, 110, 152) * 0.88;
  const ry = 56;
  const exitWord = outroSpan(ph, 0, 0.3);
  const outline = puffOutline(rx, ry).map(([x, y]) => at(c, x, y));
  const pieces: Piece[] = [];
  // The outline draws, the panel fills it (with the tail behind), the word, then three rays.
  pieces.push(...drawnPath({ id: "outline", z: 2, points: outline, chunks: 18, width: 6 * c.u, colour: c.ink, reveal: introSpan(ph, 0, 0.42), conceal: outroSpan(ph, 0.3, 0.9) }));
  const panelBeat = introSpan(ph, 0.34, 0.62);
  const panelExit = outroSpan(ph, 0.36, 0.76);
  const fillPoints = puffOutline(rx, ry).map(([x, y]): [number, number] => [x * c.u, y * c.u]);
  pieces.push(shape(c, { id: "panel", z: 1, path: polygonPath(fillPoints), fill: c.panel, track: moveTrack({ x: c.x, y: c.y }, { move: grow, beat: panelBeat }, { move: shrinkOpaque(), beat: panelExit }) }));
  // The tail: an accent spur from under the lower left of the puff.
  const tailBase: Pt = [-rx * 0.42, ry * 0.72];
  pieces.push(accentMark(c, { id: "tail", z: 0, pivot: tailBase, points: [[-30, -8], [-22, 52], [26, 4]], enter: panelBeat, exit: panelExit, contour: 5 }));
  pieces.push(...wordPieces(c, block, { x: 0, y: -2, z: 3, fill: c.ink, enter: introSpan(ph, 0.6, 0.8), exit: exitWord }));
  // Three short rays fanning off the upper right.
  const rays: [number, number][] = [[-58, 0], [-32, 1], [-6, 2]];
  for (const [deg, index] of rays) {
    const a = (deg * Math.PI) / 180;
    const base: Pt = [Math.cos(a) * (rx * 1.3 + 14), Math.sin(a) * (ry * 1.3 + 14)];
    pieces.push(accentMark(c, { id: `ray${index}`, z: 2, pivot: base, points: wedge(deg, 30, 9, 13), enter: introSpan(ph, 0.72 + 0.06 * index, 0.88 + 0.06 * index), exit: outroSpan(ph, 0.04 * index, 0.24 + 0.04 * index) }));
  }
  return finish(c, pieces);
}

// ─── doodle-word-burst ─────────────────────────────────────────────────────

function burstPath(c: Ctx, rx: number, ry: number): PathCmd[] {
  const radii = [1, 0.9, 1.05, 0.92, 1, 0.87, 1.06, 0.93];
  const offsets = [0, 0.06, -0.04, 0.05, -0.06, 0.03, -0.05, 0.04];
  const points: Pt[] = [];
  for (let index = 0; index < 8; index++) {
    const outer = -Math.PI / 2 + (index + offsets[index]!) * (Math.PI / 4);
    const inner = outer + Math.PI / 8;
    points.push([Math.cos(outer) * rx * radii[index]!, Math.sin(outer) * ry * radii[index]!], [Math.cos(inner) * rx * 0.8, Math.sin(inner) * ry * 0.8]);
  }
  return polygonPath(local(c, points));
}

function burst(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { ph } = c;
  const block = fitWord(c, 64, 222);
  const rx = clamp(widthU(c, block) / 2 / 0.7 + 10, 118, 158);
  const ry = 84;
  const pop = introSpan(ph, 0, 0.5);
  const track = moveTrack({ x: c.x, y: c.y }, { move: popOpaque(0), beat: pop }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.36, 0.9) });
  const pieces: Piece[] = [shape(c, { id: "badge", z: 0, path: burstPath(c, rx, ry), fill: c.panel, stroke: { width: 6, colour: c.ink }, track: { ...track, rz: [[pop.startMs, -12], [end(pop), 0, "outBack"]] } })];
  pieces.push(...wordPieces(c, block, { x: 0, y: 0, z: 1, fill: c.ink, enter: introSpan(ph, 0.5, 0.74), exit: outroSpan(ph, 0, 0.3) }));
  // Two detached wedges pointing away, upper left and lower right.
  const wedges: [number, number][] = [[-150, 0], [28, 1]];
  for (const [deg, index] of wedges) {
    const a = (deg * Math.PI) / 180;
    const base: Pt = [Math.cos(a) * (rx * 1.06 + 16), Math.sin(a) * (ry * 1.06 + 16)];
    pieces.push(accentMark(c, { id: `wedge${index}`, z: 1, pivot: base, points: wedge(deg, 40, 26, 0).filter((_, corner) => corner !== 2), enter: introSpan(ph, 0.66 + 0.12 * index, 0.88 + 0.12 * index), exit: outroSpan(ph, 0.06 * index, 0.26 + 0.06 * index) }));
  }
  return finish(c, pieces);
}

// ─── doodle-word-tape ──────────────────────────────────────────────────────

/** A torn vertical edge from (x, top) to (x, bottom): `teeth` zigzags `depth` u deep, pointing out by `side`. */
function tornEdge(x: number, top: number, bottom: number, side: number, teeth: number[]): Pt[] {
  return teeth.map((depth, index) => [x + side * depth, top + ((bottom - top) * (index + 1)) / (teeth.length + 1)] as Pt);
}

function tape(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { ph } = c;
  const block = fitWord(c, 64, 284);
  const w = clamp(widthU(c, block) + 96, 230, 372);
  const [hl, hr] = [46, 40];
  const [l, r] = [-w / 2, w / 2];
  // Top edge slants down a little to the right; both ends torn.
  const outline: Pt[] = [
    [l, -hl],
    [r, -hr - 4],
    ...tornEdge(r, -hr - 4, hr - 2, 1, [6, -4, 7, -5, 5, -3]),
    [r, hr - 2],
    [l, hl + 2],
    ...tornEdge(l, hl + 2, -hl, -1, [5, -6, 4, -5, 7, -4]),
  ];
  const wipe = introSpan(ph, 0, 0.5);
  const retract = outroSpan(ph, 0.34, 0.9);
  const [bx1, by1] = at(c, l - 14, -hl - 16);
  const [bx2, by2] = at(c, r + 14, hl + 16);
  const pieces: Piece[] = [
    shape(c, { id: "strip", z: 0, path: polygonPath(local(c, outline)), fill: c.panel, stroke: { width: 5, colour: c.ink }, track: { x: [[wipe.startMs, c.x]], y: [[wipe.startMs, c.y]] }, clip: wipeRight({ x1: bx1, y1: by1, x2: bx2, y2: by2 }, wipe, retract) }),
  ];
  pieces.push(...wordPieces(c, block, { x: 0, y: 0, z: 1, fill: c.ink, enter: introSpan(ph, 0.5, 0.74), exit: outroSpan(ph, 0, 0.3) }));
  // Accent tabs pinning each end of the strip.
  const tab = (angle: number): Pt[] => {
    const a = (angle * Math.PI) / 180;
    return ([[-17, -11], [17, -11], [17, 11], [-17, 11]] as Pt[]).map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]);
  };
  pieces.push(accentMark(c, { id: "tab0", z: 2, pivot: [l + 10, -hl + 2], points: tab(-12), enter: introSpan(ph, 0.62, 0.86), exit: outroSpan(ph, 0.04, 0.26) }));
  pieces.push(accentMark(c, { id: "tab1", z: 2, pivot: [r - 10, hr - 4], points: tab(-12), enter: introSpan(ph, 0.74, 0.98), exit: outroSpan(ph, 0, 0.22) }));
  return finish(c, pieces);
}

// ─── doodle-word-win-pennant ───────────────────────────────────────────────

function winPennant(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { ph } = c;
  const block = fitWord(c, 60, 236);
  const notch = 40;
  const w = clamp(widthU(c, block) + 64 + notch, 236, 334);
  const left = -(w + 16) / 2 + 8;
  const px = left + 6;
  const pieces: Piece[] = [];
  // The pole grows up from its foot: a panel-coloured staff in an ink contour, like the badge, so its exposed ends
  // read on dark footage (the fill) and on light footage (the contour).
  const poleIn = introSpan(ph, 0, 0.3);
  const poleOut = outroSpan(ph, 0.62, 0.9);
  const [footX, footY] = at(c, left, 86);
  pieces.push(shape(c, {
    id: "pole",
    z: 1,
    path: polygonPath(local(c, [[-6, -168], [6, -168], [6, 0], [-6, 0]])),
    fill: c.panel,
    stroke: { width: 4.5, colour: c.ink },
    track: { x: [[poleIn.startMs, footX]], y: [[poleIn.startMs, footY]], sy: [[poleIn.startMs, 0], [end(poleIn), 1, "outQuint"], [poleOut.startMs, 1], [end(poleOut), 0, "in"]] },
  }));
  // The swallowtail pennant wipes out from the pole and retracts into it.
  const wave = (x: number) => 4 * Math.sin((x / w) * Math.PI * 2);
  const top: Pt[] = Array.from({ length: 7 }, (_, index) => {
    const x = (w * index) / 6;
    return [px + x, -64 + (12 * x) / w + wave(x)] as Pt;
  });
  const bottom: Pt[] = Array.from({ length: 7 }, (_, index) => {
    const x = w - (w * index) / 6;
    return [px + x, 56 - (8 * x) / w + wave(x)] as Pt;
  });
  const outline: Pt[] = [...top, [px + w - notch, -2], ...bottom];
  const wipe = introSpan(ph, 0.24, 0.62);
  const retract = outroSpan(ph, 0.3, 0.7);
  const [bx1, by1] = at(c, px - 8, -80);
  const [bx2, by2] = at(c, px + w + 10, 72);
  pieces.push(shape(c, { id: "pennant", z: 0, path: polygonPath(local(c, outline)), fill: c.panel, stroke: { width: 5, colour: c.ink }, track: { x: [[wipe.startMs, c.x]], y: [[wipe.startMs, c.y]] }, clip: wipeRight({ x1: bx1, y1: by1, x2: bx2, y2: by2 }, wipe, retract) }));
  pieces.push(...wordPieces(c, block, { x: px + (w - notch) / 2 + 6, y: -4, z: 2, fill: c.ink, enter: introSpan(ph, 0.6, 0.82), exit: outroSpan(ph, 0, 0.28) }));
  // The accent fold on the top corner by the pole.
  pieces.push(accentMark(c, { id: "fold", z: 3, pivot: [px + 2, -62], points: [[0, 0], [38, 1], [0, 36]], enter: introSpan(ph, 0.76, 1), exit: outroSpan(ph, 0, 0.24) }));
  return finish(c, pieces);
}

// ─── doodle-word-level-tag ─────────────────────────────────────────────────

/** A rectangle `w` × `h` centred on (0, 0) with two-step pixel corners `s` u per step, clockwise from the top left. */
function steppedRect(w: number, h: number, s: number): Pt[] {
  const [l, r, t, b] = [-w / 2, w / 2, -h / 2, h / 2];
  return [
    [l + 2 * s, t], [r - 2 * s, t], [r - 2 * s, t + s], [r - s, t + s], [r - s, t + 2 * s], [r, t + 2 * s],
    [r, b - 2 * s], [r - s, b - 2 * s], [r - s, b - s], [r - 2 * s, b - s], [r - 2 * s, b],
    [l + 2 * s, b], [l + 2 * s, b - s], [l + s, b - s], [l + s, b - 2 * s], [l, b - 2 * s],
    [l, t + 2 * s], [l + s, t + 2 * s], [l + s, t + s], [l + 2 * s, t + s],
  ];
}

/** Discrete steps: `values[i]` from `times[i]` (a 1 ms jump between), for pixel-style reveals with no tween. */
function steps(times: readonly number[], values: readonly number[]): Frames {
  const frames: [number, number][] = [[times[0]!, values[0]!]];
  for (let index = 1; index < times.length; index++) frames.push([times[index]! - 1, values[index - 1]!], [times[index]!, values[index]!]);
  return frames;
}

function levelTag(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { ph } = c;
  const block = fitWord(c, 58, 252);
  const w = clamp(widthU(c, block) + 84, 236, 336);
  const h = 128;
  const pieces: Piece[] = [];
  // The tag switches on in three hard steps and off in reverse.
  const on = [introAt(ph, 0.04), introAt(ph, 0.18), introAt(ph, 0.34)];
  const off = [outroAt(ph, 0.36), outroAt(ph, 0.54), outroAt(ph, 0.72)];
  const scale = steps([...on, ...off], [0.45, 0.75, 1, 0.75, 0.45, 0.45]);
  pieces.push(shape(c, { id: "tag", z: 0, path: polygonPath(local(c, steppedRect(w, h, 9))), fill: c.panel, stroke: { width: 6, colour: c.ink }, track: { x: [[on[0]!, c.x]], y: [[on[0]!, c.y]], sx: scale, sy: scale }, fromMs: on[0]!, toMs: off[2]! }));
  pieces.push(...wordPieces(c, block, { x: 0, y: -14, z: 1, fill: c.ink, enter: introSpan(ph, 0.42, 0.66), exit: outroSpan(ph, 0, 0.3) }));
  // The underbar steps on from its left half, the corner squares switch on in turn.
  const barW = Math.max(96, widthU(c, block) * 0.72);
  const [barX, barY] = at(c, -barW / 2, Math.max(36, -14 + wordBottomU(c, block) + 10));
  const barOn = [introAt(ph, 0.6), introAt(ph, 0.72)];
  pieces.push(shape(c, { id: "underbar", z: 1, path: polygonPath(local(c, [[0, -5], [barW, -5], [barW, 5], [0, 5]])), fill: c.accent, track: { x: [[barOn[0]!, barX]], y: [[barOn[0]!, barY]], sx: steps(barOn, [0.5, 1]) }, fromMs: barOn[0]!, toMs: outroAt(ph, 0.3) }));
  const square: Pt[] = [[-11, -11], [11, -11], [11, 11], [-11, 11]];
  const corners: [Pt, number, number, number][] = [
    [[-w / 2, -h / 2], 0.78, 0.2, 0],
    [[w / 2, h / 2], 0.88, 0.12, 1],
  ];
  for (const [[sx, sy], show, hide, index] of corners) {
    const [qx, qy] = at(c, sx, sy);
    pieces.push(shape(c, { id: `square${index}`, z: 2, path: polygonPath(local(c, square)), fill: c.accent, stroke: { width: 4.5, colour: c.ink }, track: { x: [[introAt(ph, show), qx]], y: [[introAt(ph, show), qy]] }, fromMs: introAt(ph, show), toMs: outroAt(ph, hide) }));
  }
  return finish(c, pieces);
}

// ─── doodle-word-oval-stamp ────────────────────────────────────────────────

function ovalStamp(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { ph } = c;
  const block = fitWord(c, 64, 214);
  const rx = clamp(widthU(c, block) / 2 + 40, 112, 146);
  const ry = 76;
  const pieces: Piece[] = [];
  pieces.push(shape(c, { id: "panel", z: 0, path: ellipsePath(0, 0, rx * c.u, ry * c.u), fill: c.panel, track: moveTrack({ x: c.x, y: c.y }, { move: grow, beat: introSpan(ph, 0, 0.3) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.56, 0.9) }) }));
  // A rough border, once round and a little past its start, drifting inward so the ends overlap off-true.
  const start = 0.62 * Math.PI;
  const sweep = 2 * Math.PI + 0.3;
  const border: PathPoint[] = Array.from({ length: 73 }, (_, index) => {
    const t = index / 72;
    const theta = start + sweep * t;
    const wobble = 1 + 0.025 * Math.sin(5 * theta + 0.7);
    const drift = 1 - 0.045 * t * t;
    return at(c, Math.cos(theta) * rx * wobble * drift, Math.sin(theta) * ry * wobble * drift);
  });
  pieces.push(...drawnPath({ id: "border", z: 1, points: border, chunks: 20, width: 7 * c.u, colour: c.ink, reveal: introSpan(ph, 0.2, 0.62), conceal: outroSpan(ph, 0.3, 0.78) }));
  pieces.push(...wordPieces(c, block, { x: 0, y: -10, z: 1, fill: c.ink, enter: introSpan(ph, 0.56, 0.78), exit: outroSpan(ph, 0, 0.3) }));
  // The accent double baseline under the word: a long stroke, then a shorter one offset right.
  const lineW = Math.max(86, widthU(c, block) * 0.82);
  const lineY = Math.max(30, -10 + wordBottomU(c, block) + 8);
  const lines: [number, number, number, number][] = [[-lineW / 2, lineW / 2, lineY, 0], [-lineW * 0.3, lineW * 0.42, lineY + 12, 1]];
  for (const [x1, x2, y, index] of lines) {
    pieces.push(...drawnPath({ id: `base${index}`, z: 2, points: [at(c, x1, y - 2), at(c, (x1 + x2) / 2, y + 1), at(c, x2, y - 1)], chunks: 4, width: 6 * c.u, colour: c.accent, reveal: introSpan(ph, 0.7 + 0.14 * index, 0.86 + 0.14 * index), conceal: outroSpan(ph, 0.04 * index, 0.24 + 0.04 * index) }));
  }
  return finish(c, pieces);
}

// ─── Set 2 (doodles catalogue-2 §6) ────────────────────────────────────────

/** A path authored in local design units (doodle-shape helpers), as local px. */
const px = (c: Ctx, path: readonly PathCmd[]): PathCmd[] => transformPath(path, { scale: c.u });

/** A four-point sparkle, `r` u, as polygon points about its centre. */
const sparklePoints = (r: number, waist = 0.3): Pt[] => {
  const w = r * waist;
  return [[0, -r], [w, -w], [r, 0], [w, w], [0, r], [-w, w], [-r, 0], [-w, -w]];
};

/** A scalloped outline round an ellipse: smooth bumps reaching `bump` × the radius, sharp valleys at `valley` ×. */
function scallopOutline(rx: number, ry: number, count: number, bump: number, valley: number, jitter: readonly number[] = [0]): OutlinePt[] {
  const points: OutlinePt[] = [];
  for (let index = 0; index < count; index++) {
    const step = (2 * Math.PI) / count;
    const a = -Math.PI / 2 + index * step;
    const k = 1 + jitter[index % jitter.length]!;
    points.push([Math.cos(a) * rx * valley, Math.sin(a) * ry * valley, true]);
    points.push([Math.cos(a + step / 2) * rx * bump * k, Math.sin(a + step / 2) * ry * bump * k]);
  }
  return points;
}

// ─── doodle-word-arrow-sign ────────────────────────────────────────────────

function arrowSign(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { ph } = c;
  const point = 74;
  const stripe = 34;
  const block = fitWord(c, 62, 196);
  const w = clamp(widthU(c, block) + point + stripe + 54, 250, 360);
  const left = -w / 2;
  // The sign stretches out from its left edge (its pivot) towards its point, then retracts into it.
  const outline = roundedPolygonPath([[0, -60], [w - point - 4, -64], [w - point + 2, -78], [w, -2], [w - point, 76], [w - point + 2, 62], [0, 58]], 8);
  const open = introSpan(ph, 0, 0.5);
  const close = outroSpan(ph, 0.34, 0.9);
  const scaleX: Frames = [[open.startMs, 0], [introAt(ph, 0.32), 1.05, "out"], [end(open), 1, "inOut"], [close.startMs, 1], [end(close), 0, "in"]];
  const scaleY: Frames = [[open.startMs, 0.7], [end(open), 1, "outBack"], [close.startMs, 1], [end(close), 0.7, "in"]];
  const [sx, sy] = at(c, left, 0);
  const track: Track = { x: [[open.startMs, sx]], y: [[open.startMs, sy]], sx: scaleX, sy: scaleY };
  const span = { fromMs: open.startMs, toMs: end(close) };
  const pieces: Piece[] = [
    shape(c, { id: "panel", z: 0, path: px(c, outline), fill: c.panel, stroke: { width: 6, colour: c.ink }, track, ...span }),
    // The accent edge stripe down the sign's back end, stretching with it; two nail heads pin it.
    shape(c, { id: "stripe", z: 1, path: px(c, roundedPolygonPath([[14, -50], [stripe, -51], [stripe, 49], [14, 48]], 3)), fill: c.accent, stroke: { width: 4.5, colour: c.ink }, track, ...span }),
    shape(c, { id: "nails", z: 2, path: px(c, [...ellipsePath(24, -36, 4.5), ...ellipsePath(24, 34, 4.5)]), fill: c.ink, track, ...span }),
  ];
  const textLeft = stripe + 20;
  const textRight = w - point + 6;
  pieces.push(...wordPieces(c, block, { x: left + (textLeft + textRight) / 2, y: -2, z: 3, fill: c.ink, enter: introSpan(ph, 0.55, 0.8), exit: outroSpan(ph, 0, 0.3) }));
  return finish(c, pieces);
}

// ─── doodle-word-ribbon ────────────────────────────────────────────────────

function ribbon(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { ph } = c;
  const block = fitWord(c, 58, 232);
  const w = clamp(widthU(c, block) + 64, 216, 280);
  const h = 80;
  const sag = 10;
  const drop = 24;
  const reach = 42;
  const inner = 28;
  const curve = (y: number, from: number, to: number): Pt[] => Array.from({ length: 9 }, (_, i) => {
    const t = from + ((to - from) * i) / 8;
    return [-w / 2 + w * t, y + sag * 4 * t * (1 - t)] as Pt;
  });
  const band: Pt[] = [...curve(-h / 2, 0, 1), ...curve(h / 2, 1, 0)];
  const shadeTail = mixColour(c.panel, c.ink, 0.22);
  const shadeFold = mixColour(c.panel, c.ink, 0.45);
  // Each tail sits behind the band's end, lower, with a swallowtail notch; the fold is its corner showing under the band.
  const tail = (side: number): Pt[] => [[side * (w / 2 - inner), -h / 2 + drop], [side * (w / 2 + reach), -h / 2 + drop - 2], [side * (w / 2 + reach - 20), drop], [side * (w / 2 + reach), h / 2 + drop + 2], [side * (w / 2 - inner), h / 2 + drop]];
  const fold = (side: number): Pt[] => [[side * (w / 2 - inner), h / 2], [side * (w / 2), h / 2], [side * (w / 2 - inner), h / 2 + drop]];
  const open = introSpan(ph, 0, 0.42);
  const close = outroSpan(ph, 0.4, 0.9);
  const unroll: Frames = [[open.startMs, 0], [end(open), 1, "outBack"], [close.startMs, 1], [end(close), 0, "in"]];
  const pieces: Piece[] = [shape(c, { id: "panel", z: 2, path: polygonPath(local(c, band)), fill: c.panel, stroke: { width: 6, colour: c.ink }, track: { x: [[open.startMs, c.x]], y: [[open.startMs, c.y]], sx: unroll }, fromMs: open.startMs, toMs: end(close) })];
  const out = introSpan(ph, 0.36, 0.7);
  const back = outroSpan(ph, 0.26, 0.5);
  for (const [side, name] of [[-1, "L"], [1, "R"]] as const) {
    // The tails slide out from behind the band once it has unrolled, and back in before it rolls up.
    const track = moveTrack({ x: c.x, y: c.y }, { move: { pose: { dx: -side * (reach + inner) * c.u, opacity: 1 }, ease: "outQuint", fadeShare: 1 }, beat: out }, { move: { pose: { dx: -side * (reach + inner) * c.u, opacity: 1 }, ease: "in", fadeShare: 1 }, beat: back });
    const span = { fromMs: out.startMs, toMs: end(back) };
    pieces.push(shape(c, { id: `tail${name}`, z: 0, path: polygonPath(local(c, tail(side))), fill: shadeTail, stroke: { width: 6, colour: c.ink }, track, ...span }));
    pieces.push(shape(c, { id: `fold${name}`, z: 1, path: polygonPath(local(c, fold(side))), fill: shadeFold, stroke: { width: 5, colour: c.ink }, track, ...span }));
  }
  pieces.push(...wordPieces(c, block, { x: 0, y: sag * 0.6 - 2, z: 3, fill: c.ink, enter: introSpan(ph, 0.5, 0.74), exit: outroSpan(ph, 0, 0.26) }));
  // Accent fold ticks: a short slanted tick on each tail beside its fold.
  for (const [side, index] of [[-1, 0], [1, 1]] as const) {
    const pivot: Pt = [side * (w / 2 + 12), h / 2 + drop - 16];
    pieces.push(accentMark(c, { id: `tick${index}`, z: 4, pivot, points: [[-side * 7, -17], [side * 6, -17], [side * 13, 15], [0, 15]].map(([x, y]) => [x!, y!] as Pt), enter: introSpan(ph, 0.72 + 0.1 * index, 0.9 + 0.1 * index), exit: outroSpan(ph, 0.04 * index, 0.22 + 0.04 * index), contour: 3.5 }));
  }
  return finish(c, pieces);
}

// ─── doodle-word-heart-badge ───────────────────────────────────────────────

const HEART: readonly OutlinePt[] = [[0, -50, true], [22, -80], [58, -92], [92, -70], [100, -30], [80, 12], [42, 52], [0, 92, true], [-42, 52], [-80, 12], [-100, -30], [-92, -70], [-58, -92], [-22, -80]];

function heartBadge(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { ph } = c;
  const block = fitWord(c, 58, 188);
  const heart = (sx: number, sy: number, dy = 0): PathCmd[] => smoothClosedPath(HEART.map((p): OutlinePt => (p.length === 3 ? [p[0] * sx, p[1] * sy + dy, true] : [p[0] * sx, p[1] * sy + dy])));
  const pop = introSpan(ph, 0, 0.45);
  const close = outroSpan(ph, 0.36, 0.9);
  const track: Track = { ...moveTrack({ x: c.x, y: c.y }, { move: popOpaque(0), beat: pop }, { move: shrinkOpaque(), beat: close }), rz: [[pop.startMs, -14], [end(pop), 0, "outBack"]] };
  const span = { fromMs: pop.startMs, toMs: end(close) };
  const pieces: Piece[] = [
    // The accent rim: the whole heart; the panel: a smaller heart inside it.
    shape(c, { id: "rim", z: 0, path: px(c, heart(1.44, 1.32, 4)), fill: c.accent, stroke: { width: 6, colour: c.ink }, track, ...span }),
    shape(c, { id: "panel", z: 1, path: px(c, heart(1.24, 1.12, 8)), fill: c.panel, stroke: { width: 4.5, colour: c.ink }, track, ...span }),
  ];
  pieces.push(...wordPieces(c, block, { x: 0, y: -10, z: 2, fill: c.ink, enter: introSpan(ph, 0.55, 0.78), exit: outroSpan(ph, 0, 0.3) }));
  const sparks: [Pt, number, number][] = [[[124, -118], 20, 0], [[154, -78], 14, 1]];
  for (const [pivot, r, index] of sparks) {
    pieces.push(accentMark(c, { id: `spark${index}`, z: 3, pivot, points: sparklePoints(r), enter: introSpan(ph, 0.7 + 0.12 * index, 0.88 + 0.12 * index), exit: outroSpan(ph, 0.04 * index, 0.24 + 0.04 * index), contour: 4 }));
  }
  return finish(c, pieces);
}

// ─── doodle-word-think-cloud ───────────────────────────────────────────────

function thinkCloud(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { ph } = c;
  const block = fitWord(c, 60, 214);
  const rx = clamp(widthU(c, block) / 2 + 54, 118, 142);
  const ry = 72;
  // Seven big uneven round scallops on a flatter bottom: each a bulging arc between two valleys on the ellipse.
  const valleys: Pt[] = [-100, -46, 4, 52, 104, 158, 216].map((deg, i) => {
    const a = (deg * Math.PI) / 180;
    const y = Math.sin(a) * ry;
    return [Math.cos(a) * rx * (1 + [0, 0.03, -0.02, 0.02, -0.03, 0.01, 0.02][i]!), y > 0 ? y * 0.84 : y];
  });
  const depths = [0.44, 0.36, 0.3, 0.4, 0.3, 0.36, 0.42];
  const cloudPath: PathCmd[] = [["M", valleys[0]![0], valleys[0]![1]]];
  valleys.forEach((a, i) => {
    const b = valleys[(i + 1) % valleys.length]!;
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const chord = Math.hypot(dx, dy);
    // Clockwise on screen (y down), so outside is to the left of travel: (dy, −dx).
    const [nx, ny] = [(dy / chord) * chord * depths[i]!, (-dx / chord) * chord * depths[i]!];
    cloudPath.push(["C", a[0] + dx * 0.02 + nx * 1.33, a[1] + dy * 0.02 + ny * 1.33, a[0] + dx * 0.98 + nx * 1.33, a[1] + dy * 0.98 + ny * 1.33, b[0], b[1]]);
  });
  cloudPath.push(["Z"]);
  const pieces: Piece[] = [];
  // The thought rises: the small puff, the larger puff, then the cloud.
  const puffs: [Pt, number, number][] = [[[-rx * 0.98, ry * 1.66], 10, 0], [[-rx * 0.72, ry * 1.3], 17, 1]];
  for (const [[pxu, pyu], r, index] of puffs) {
    const [x, y] = at(c, pxu, pyu);
    pieces.push(shape(c, { id: `puff${index}`, z: 0, path: ellipsePath(0, 0, r * c.u, r * 0.9 * c.u), fill: c.panel, stroke: { width: 5, colour: c.ink }, track: moveTrack({ x, y }, { move: popOpaque(0), beat: introSpan(ph, 0.08 * index, 0.24 + 0.08 * index) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.66 - 0.1 * index, 0.92 - 0.1 * index) }) }));
  }
  const grow = introSpan(ph, 0.2, 0.55);
  pieces.push(shape(c, { id: "panel", z: 1, path: px(c, cloudPath), fill: c.panel, stroke: { width: 6, colour: c.ink }, track: moveTrack({ x: c.x, y: c.y }, { move: popOpaque(0), beat: grow }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.3, 0.72) }), fromMs: grow.startMs }));
  pieces.push(...wordPieces(c, block, { x: 0, y: 6, z: 2, fill: c.ink, enter: introSpan(ph, 0.58, 0.8), exit: outroSpan(ph, 0, 0.3) }));
  // The accent inner dash: a short curve inside the cloud's top left bump, above the word.
  const dash = Array.from({ length: 7 }, (_, i) => {
    const a = ((222 + 6 * i) * Math.PI) / 180;
    return at(c, Math.cos(a) * rx * 0.66, -10 + Math.sin(a) * ry * 0.86);
  });
  pieces.push(...drawnPath({ id: "dash", z: 2, points: dash, chunks: 4, width: 9 * c.u, colour: c.accent, reveal: introSpan(ph, 0.72, 0.94), conceal: outroSpan(ph, 0, 0.24) }));
  return finish(c, pieces);
}

// ─── doodle-word-sticky-note ───────────────────────────────────────────────

function stickyNote(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { ph } = c;
  const block = fitWord(c, 56, 196);
  const s = 118;
  const curl = 42;
  const tilt = { deg: -4 };
  const note = transformPath(roundedPolygonPath([[-s, -s + 2], [s, -s], [s + 1, s - curl], [s - curl, s + 1], [-s + 1, s]], 5), tilt);
  const flap = transformPath(roundedPolygonPath([[s + 1, s - curl], [s - curl, s + 1], [s - curl + 8, s - curl + 6]], 3), tilt);
  // The note drops in turned a little further, lands at its tilt, and shrinks away.
  const drop = introSpan(ph, 0.04, 0.45);
  const close = outroSpan(ph, 0.36, 0.9);
  const track: Track = { ...moveTrack({ x: c.x, y: c.y }, { move: { pose: { dy: -40 * c.u, scale: 0.86, opacity: 1 }, ease: "outBack", fadeShare: 1 }, beat: drop }, { move: shrinkOpaque(), beat: close }), rz: [[drop.startMs, -7], [end(drop), 0, "outBack"]] };
  const span = { fromMs: drop.startMs, toMs: end(close) };
  const pieces: Piece[] = [
    shape(c, { id: "panel", z: 0, path: px(c, note), fill: c.panel, stroke: { width: 5, colour: c.ink }, track, ...span }),
    shape(c, { id: "curl", z: 1, path: px(c, flap), fill: mixColour(c.panel, c.ink, 0.2), stroke: { width: 4.5, colour: c.ink }, track, ...span }),
  ];
  pieces.push(...wordPieces(c, block, { x: -2, y: 4, z: 2, fill: c.ink, enter: introSpan(ph, 0.55, 0.78), exit: outroSpan(ph, 0, 0.3) }));
  // The accent tape across the top edge, torn at both ends, slapped on last.
  const tape: Pt[] = [[-56, -16], [56, -17], [52, -9], [58, -1], [53, 7], [57, 16], [-55, 17], [-59, 9], [-53, 1], [-58, -8]];
  const turned = tape.map(([x, y]) => {
    const a = (3 * Math.PI) / 180;
    return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)] as Pt;
  });
  pieces.push(accentMark(c, { id: "tape", z: 3, pivot: [6, -s - 4], points: turned, enter: introSpan(ph, 0.5, 0.82), exit: outroSpan(ph, 0.06, 0.32) }));
  return finish(c, pieces);
}

// ─── doodle-word-seal ──────────────────────────────────────────────────────

function seal(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { ph } = c;
  // A long word grows the seal a little and may shrink further than elsewhere, so it stays one whole line.
  const block = fitWord(c, 64, 172, 0.38);
  const r = clamp(widthU(c, block) / 2 + 52, 108, 134);
  const ring = r - 24;
  const spin = introSpan(ph, 0, 0.45);
  const close = outroSpan(ph, 0.5, 0.9);
  const track: Track = { ...moveTrack({ x: c.x, y: c.y }, { move: popOpaque(0), beat: spin }, { move: shrinkOpaque(), beat: close }), rz: [[spin.startMs, -70], [end(spin), 0, "out"], [close.startMs, 0], [end(close), 40, "in"]] };
  const pieces: Piece[] = [shape(c, { id: "panel", z: 0, path: px(c, smoothClosedPath(scallopOutline(r, r, 16, 1.03, 0.93))), fill: c.panel, stroke: { width: 5.5, colour: c.ink }, track, fromMs: spin.startMs, toMs: end(close) })];
  // The accent inner ring draws clockwise from the top once the seal has stopped turning.
  const points = Array.from({ length: 49 }, (_, i) => {
    const a = -Math.PI / 2 + (i / 48) * 2 * Math.PI;
    return at(c, Math.cos(a) * ring, Math.sin(a) * ring);
  });
  pieces.push(...drawnPath({ id: "ring", z: 1, points, chunks: 16, width: 7 * c.u, colour: c.accent, reveal: introSpan(ph, 0.46, 0.84), conceal: outroSpan(ph, 0.24, 0.58) }));
  pieces.push(...wordPieces(c, block, { x: 0, y: 0, z: 2, fill: c.ink, enter: introSpan(ph, 0.5, 0.74), exit: outroSpan(ph, 0, 0.26) }));
  return finish(c, pieces);
}

// ─── Set 3 (doodles catalogue-3 §6) ────────────────────────────────────────

/** A point `radius` u from (cx, cy) at `deg` (y down). */
const polarPt = (radius: number, deg: number, cx = 0, cy = 0): Pt => [cx + radius * Math.cos((deg * Math.PI) / 180), cy + radius * Math.sin((deg * Math.PI) / 180)];

/** A closed outline through `points` (x, y, corner radius u), each corner rounded by its own radius (clamped to half of each edge). */
function roundedOutline(points: readonly (readonly [number, number, number])[]): PathCmd[] {
  const K = 0.5522847498307936;
  const n = points.length;
  const cut = (from: readonly [number, number, number], to: readonly [number, number, number]): Pt => {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
    const d = Math.min(from[2], length / 2);
    return [from[0] + ((to[0] - from[0]) / length) * d, from[1] + ((to[1] - from[1]) / length) * d];
  };
  const out: PathCmd[] = [];
  points.forEach((corner, index) => {
    const before = cut(corner, points[(index - 1 + n) % n]!);
    const after = cut(corner, points[(index + 1) % n]!);
    out.push([index === 0 ? "M" : "L", before[0], before[1]]);
    out.push(["C", before[0] + (corner[0] - before[0]) * K, before[1] + (corner[1] - before[1]) * K, after[0] + (corner[0] - after[0]) * K, after[1] + (corner[1] - after[1]) * K, after[0], after[1]]);
  });
  out.push(["Z"]);
  return out;
}

// ─── doodle-word-speech ────────────────────────────────────────────────────

function speech(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { ph } = c;
  const block = fitWord(c, 62, 268);
  const w = clamp(widthU(c, block) + 80, 250, 350);
  const h = 124;
  const lift = 18;
  const [l, r, t, b] = [-w / 2, w / 2 - 6, -h / 2 - lift, h / 2 - lift];
  // The bubble pops out of its tail's tip, the pivot: a rounded rectangle, a little off true, with the tail at lower left.
  const tip: Pt = [l + 30, b + 44];
  const outline = roundedOutline([[l, t + 3, 30], [r, t - 2, 32], [r + 3, b, 28], [l + 108, b + 2, 6], [tip[0], tip[1], 4], [l + 58, b, 6], [l - 2, b - 1, 30]]);
  const path = transformPath(outline, { dx: -tip[0], dy: -tip[1], scale: c.u });
  const [tx, ty] = at(c, tip[0], tip[1]);
  const pop = introSpan(ph, 0, 0.45);
  const close = outroSpan(ph, 0.36, 0.9);
  const base = moveTrack({ x: tx, y: ty }, { move: popOpaque(0), beat: pop }, { move: shrinkOpaque(), beat: close });
  const rz: Frames = [[pop.startMs, -8], [end(pop), 0, "outBack"]];
  // The accent shadow waits hidden under the bubble, slides out to its offset once the bubble lands, and back before it shrinks.
  const slideIn = introSpan(ph, 0.42, 0.74);
  const slideOut = outroSpan(ph, 0, 0.32);
  const offset = 13 * c.u;
  const slide = (rest: number): Frames => [[slideIn.startMs, rest], [end(slideIn), rest + offset, "outBack"], [slideOut.startMs, rest + offset], [end(slideOut), rest, "in"]];
  const span = { fromMs: pop.startMs, toMs: end(close) };
  const pieces: Piece[] = [
    shape(c, { id: "shadow", z: 0, path, fill: c.accent, stroke: { width: 6, colour: c.ink }, track: { ...base, rz, x: slide(tx), y: slide(ty) }, ...span }),
    shape(c, { id: "panel", z: 1, path, fill: c.panel, stroke: { width: 6, colour: c.ink }, track: { ...base, rz }, ...span }),
  ];
  pieces.push(...wordPieces(c, block, { x: (l + r) / 2, y: (t + b) / 2 - 1, z: 2, fill: c.ink, enter: introSpan(ph, 0.55, 0.78), exit: outroSpan(ph, 0, 0.3) }));
  return finish(c, pieces);
}

// ─── doodle-word-hang-tag ──────────────────────────────────────────────────

function hangTag(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { ph } = c;
  const block = fitWord(c, 60, 218);
  const w = clamp(widthU(c, block) + 112, 236, 330);
  const h = 128;
  const [l, r, t, b] = [-w / 2 + 16, w / 2 + 16, -h / 2, h / 2];
  const hole: Pt = [l + 28, 0];
  // The tag: clipped corners at its left end, slightly uneven, hung from its punched hole (the pivot).
  const outline = roundedPolygonPath([[l + 46, t + 1], [r, t - 2], [r + 2, b], [l + 46, b + 1], [l, b - 46], [l - 1, t + 46]], 12);
  const local = (path: readonly PathCmd[]) => transformPath(path, { dx: -hole[0], dy: -hole[1], scale: c.u });
  const [hx, hy] = at(c, hole[0], hole[1]);
  const swing = introSpan(ph, 0, 0.48);
  const close = outroSpan(ph, 0.4, 0.9);
  const track: Track = { ...moveTrack({ x: hx, y: hy }, { move: popOpaque(0), beat: swing }, { move: shrinkOpaque(), beat: close }), rz: [[swing.startMs, -24], [introAt(ph, 0.3), 7, "out"], [end(swing), 0, "inOut"]] };
  const span = { fromMs: swing.startMs, toMs: end(close) };
  const pieces: Piece[] = [
    shape(c, { id: "panel", z: 0, path: local(outline), fill: c.panel, stroke: { width: 6, colour: c.ink }, track, ...span }),
    shape(c, { id: "eyelet", z: 1, path: local(ellipsePath(hole[0], hole[1], 16)), fill: mixColour(c.panel, c.ink, 0.18), stroke: { width: 4.5, colour: c.ink }, track, ...span }),
    shape(c, { id: "hole", z: 2, path: local(ellipsePath(hole[0], hole[1], 7.5)), fill: c.ink, track, ...span }),
  ];
  pieces.push(...wordPieces(c, block, { x: (l + 52 + r - 14) / 2, y: -2, z: 3, fill: c.ink, enter: introSpan(ph, 0.58, 0.8), exit: outroSpan(ph, 0, 0.3) }));
  // The string: a short accent loop threaded through the hole, an ink edge under it so it reads on any footage.
  const loop = transformPath(smoothClosedPath([[0, 0, true], [-30, -14], [-58, -34], [-64, -62], [-44, -80], [-18, -64], [-6, -32]]), { scale: c.u });
  const tie = introSpan(ph, 0.5, 0.82);
  const untie = outroSpan(ph, 0.16, 0.46);
  const stringTrack = moveTrack({ x: hx, y: hy }, { move: popOpaque(0), beat: tie }, { move: shrinkOpaque(), beat: untie });
  const stringSpan = { fromMs: tie.startMs, toMs: end(untie) };
  pieces.push(shape(c, { id: "stringEdge", z: 4, path: loop, stroke: { width: 14, colour: c.ink }, track: stringTrack, ...stringSpan }));
  pieces.push(shape(c, { id: "string", z: 5, path: loop, stroke: { width: 7, colour: c.accent }, track: stringTrack, ...stringSpan }));
  return finish(c, pieces);
}

// ─── doodle-word-star-badge ────────────────────────────────────────────────

function starBadge(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { ph } = c;
  const block = fitWord(c, 56, 132, 0.4);
  const dy = 14;
  // A plump five-point star: deep valleys, every corner rounded; tilted a touch.
  const star = (radius: number, round: number) => px(c, transformPath(roundedPolygonPath(Array.from({ length: 10 }, (_, i) => polarPt(i % 2 === 0 ? radius : radius * 0.66, -90 + 36 * i)), round), { deg: -4 }));
  const spin = introSpan(ph, 0, 0.45);
  const close = outroSpan(ph, 0.44, 0.9);
  const [sx, sy] = at(c, 0, dy);
  const rim: Track = { ...moveTrack({ x: sx, y: sy }, { move: popOpaque(0), beat: spin }, { move: shrinkOpaque(), beat: close }), rz: [[spin.startMs, -40], [end(spin), 0, "out"], [close.startMs, 0], [end(close), 24, "in"]] };
  // The panel pops inside the rim once it has turned, and shrinks away before it.
  const grow = introSpan(ph, 0.2, 0.56);
  const shrink = outroSpan(ph, 0.3, 0.7);
  const pieces: Piece[] = [
    shape(c, { id: "rim", z: 0, path: star(142, 24), fill: c.accent, stroke: { width: 6, colour: c.ink }, track: rim, fromMs: spin.startMs, toMs: end(close) }),
    shape(c, { id: "panel", z: 1, path: star(120, 18), fill: c.panel, stroke: { width: 4.5, colour: c.ink }, track: moveTrack({ x: sx, y: sy }, { move: popOpaque(0), beat: grow }, { move: shrinkOpaque(), beat: shrink }), fromMs: grow.startMs, toMs: end(shrink) }),
  ];
  pieces.push(...wordPieces(c, block, { x: 0, y: dy - 6, z: 2, fill: c.ink, enter: introSpan(ph, 0.6, 0.82), exit: outroSpan(ph, 0, 0.28) }));
  return finish(c, pieces);
}

// ─── doodle-word-ticket ────────────────────────────────────────────────────

function ticket(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { ph } = c;
  const stub = 84;
  const block = fitWord(c, 62, 212);
  const w = clamp(widthU(c, block) + 64 + stub, 262, 360);
  const h = 132;
  const notch = 17;
  const [l, r, t, b] = [-w / 2, w / 2, -h / 2, h / 2];
  const semi = (cx: number, cy: number, from: number, to: number): Pt[] => Array.from({ length: 9 }, (_, i) => polarPt(notch, from + ((to - from) * i) / 8, cx, cy));
  // Half-circle notches bite into both short ends; the corners are softly rounded and a little off true.
  const outline = roundedPolygonPath([[l, t + 1], [r, t - 2], ...semi(r + 1, -1, -90, -270), [r + 1, b], [l + 1, b + 1], ...semi(l, 1, 90, -90)], 10);
  const slide = introSpan(ph, 0, 0.46);
  const close = outroSpan(ph, 0.4, 0.9);
  const track: Track = { ...moveTrack({ x: c.x, y: c.y }, { move: { pose: { dx: 70 * c.u, scale: 0, opacity: 1 }, ease: "outBack", fadeShare: 1 }, beat: slide }, { move: shrinkOpaque(), beat: close }), rz: [[slide.startMs, 7], [end(slide), 0, "outBack"]] };
  const pieces: Piece[] = [shape(c, { id: "panel", z: 0, path: px(c, outline), fill: c.panel, stroke: { width: 6, colour: c.ink }, track, fromMs: slide.startMs, toMs: end(close) })];
  pieces.push(...wordPieces(c, block, { x: (l + r - stub) / 2, y: -2, z: 1, fill: c.ink, enter: introSpan(ph, 0.55, 0.78), exit: outroSpan(ph, 0, 0.3) }));
  // The perforation: six rounded accent dashes in thin ink edges, ticking on from the top and off from the bottom.
  const x = r - stub;
  const dash = px(c, roundedPolygonPath([[-4, -7], [4, -7], [4, 7], [-4, 7]], 4));
  for (let index = 0; index < 6; index++) {
    const [dx, dy] = at(c, x + (index % 2 === 0 ? 0 : 1), -50 + index * 20);
    const from = introAt(ph, 0.5 + 0.07 * index);
    const to = outroAt(ph, 0.34 - 0.05 * index);
    pieces.push(shape(c, { id: `dash${index}`, z: 2, path: dash, fill: c.accent, stroke: { width: 2.5, colour: c.ink }, track: { x: [[from, dx]], y: [[from, dy]] }, fromMs: from, toMs: to }));
  }
  // A small accent star stamped on the stub.
  const starPoints = Array.from({ length: 10 }, (_, i) => polarPt(i % 2 === 0 ? 15 : 6.5, -90 + 36 * i));
  pieces.push(accentMark(c, { id: "stamp", z: 2, pivot: [r - stub / 2 - 4, 0], points: starPoints, enter: introSpan(ph, 0.78, 1), exit: outroSpan(ph, 0, 0.24) }));
  return finish(c, pieces);
}

/** Variant (= template id) → badge geometry and reveal. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "doodle-word-question-puff": questionPuff,
  "doodle-word-burst": burst,
  "doodle-word-tape": tape,
  "doodle-word-win-pennant": winPennant,
  "doodle-word-level-tag": levelTag,
  "doodle-word-oval-stamp": ovalStamp,
  "doodle-word-arrow-sign": arrowSign,
  "doodle-word-ribbon": ribbon,
  "doodle-word-heart-badge": heartBadge,
  "doodle-word-think-cloud": thinkCloud,
  "doodle-word-sticky-note": stickyNote,
  "doodle-word-seal": seal,
  "doodle-word-speech": speech,
  "doodle-word-hang-tag": hangTag,
  "doodle-word-star-badge": starBadge,
  "doodle-word-ticket": ticket,
};

export const doodleWordProgram: GraphicProgram = {
  family: "doodle-word",
  build: (input) => (VARIANTS[input.variant] ?? burst)(input),
};
