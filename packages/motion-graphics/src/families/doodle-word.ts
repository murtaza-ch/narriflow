import { type Clip, ellipsePath, type Frames, type Measure, type PathCmd, type Piece, polygonPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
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
import { decorativePhases } from "../kit/hold-motion";

/**
 * doodle-word: one short editable word on a drawn badge (doodles catalogue §6). Six badge geometries, each with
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
function fitWord(c: Ctx, size: number, maxWidth: number): TextBlock {
  const options = { text: c.word, font: c.face, sizePx: size * c.u, minSizePx: size * 0.5 * c.u, maxWidth: Math.min(300, maxWidth) * c.u, maxLines: 1 };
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

/** Variant (= template id) → badge geometry and reveal. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "doodle-word-question-puff": questionPuff,
  "doodle-word-burst": burst,
  "doodle-word-tape": tape,
  "doodle-word-win-pennant": winPennant,
  "doodle-word-level-tag": levelTag,
  "doodle-word-oval-stamp": ovalStamp,
};

export const doodleWordProgram: GraphicProgram = {
  family: "doodle-word",
  build: (input) => (VARIANTS[input.variant] ?? burst)(input),
};
