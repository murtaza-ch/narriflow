import { type Clip, ellipsePath, type Frames, type Measure, type PathCmd, type Piece, polylinePath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  arrowheadPath,
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  type CubicSection,
  drawnPath,
  fade,
  fadeFrames,
  fadeScale,
  flattenCubics,
  type GraphicFace,
  graphicFace,
  introSpan,
  mirrorPieces,
  mixColour,
  moveTrack,
  mutedText,
  openArrowheadPath,
  originFor,
  outroSpan,
  panel,
  type PathPoint,
  pathEnd,
  type Phases,
  phases,
  polylineLength,
  popOpaque,
  restBox,
  rise,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  softShadow,
  type Step,
  type TextBlock,
  textBlock,
} from "../kit";

/**
 * arrow-note: a drawn directional path from an origin label to a destination note (families.md §38).
 *
 * - `arrow-note-loopback-pointer`: a cartoon arrow (light core, dark casing) leaves the origin pill,
 *   curls through one loop and draws down in bounded chunks; its head pops last, pointing down at an
 *   accent note card holding the destination and detail.
 * - `arrow-note-curved-benefit-arrow`: one broad curved arrow silhouette grows from its tail with one
 *   small rotation settle; the origin tab sits above the tail and the destination card under the head.
 * - `arrow-note-loose-hook-note`: a thin hooked arrow draws in short segments from the origin chip to a
 *   note card; two small motion ticks appear once beside the tip, above the detail line.
 * - `arrow-note-dashed-journey`: an S-shaped dashed route appears dash by dash from the origin pill
 *   to an endpoint dot that pops last; the destination and detail rise at the far end.
 * - `arrow-note-subscribe-arrow-note`: a note holding the origin, a bent arrow from it whose tip
 *   nudges once toward the destination chip, and the detail under the chip.
 *
 * Every path is a fixed curve cut into at most 24 opaque chunks (`drawnPath`): it draws on in the intro,
 * holds still and retracts from its tail in the outro; heads settle once. The three texts stay visible
 * wherever they are entered; a blank one removes its plate and the rest keep their places. The layout
 * is drawn left to right, centred on the placement from its rest box, and reflected for right-to-left
 * text (`mirrorPieces`). Every reveal, the hook's ticks and the subscribe nudge included, finishes
 * inside the intro, so the reading hold is still.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

export const ARROW_NOTE_TIMING = { introMs: 780, outroMs: 320 } as const;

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
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly origin: string;
  readonly destination: string;
  readonly detail: string;
  readonly rtl: boolean;
  /** Content leaves over the first 40% of the outro. */
  readonly exit: Step;
}

function context(input: GraphicBuildInput): Ctx {
  const { u, colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, ARROW_NOTE_TIMING);
  const origin = fields.origin?.text ?? "";
  const destination = fields.destination?.text ?? "";
  const detail = fields.detail?.text ?? "";
  const first = [destination, origin, detail].find((value) => value.trim() !== "") ?? "";
  const probe = textBlock({ text: first, font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  return {
    input,
    u,
    measure: input.measure,
    ph,
    centre: input.centerPx,
    panel: colours.panel!,
    ink: colours.text!,
    accent: colours.accent!,
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    origin,
    destination,
    detail,
    rtl: probe.direction === "rtl",
    exit: { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.4) },
  };
}

// ─── Shared parts ──────────────────────────────────────────────────────────

const end = (beat: Beat): number => beat.startMs + beat.durMs;
const at = (c: Ctx, x: number, y: number): [number, number] => [c.centre.x + x * c.u, c.centre.y + y * c.u];
const cap = (block: TextBlock): number => (block.lines.length > 0 ? block.font.capHeight * block.sizePx : 0);

/** A text block's lines from `top`, aligned left, centre or right in `[x1, x2]`, rising in together and fading in turn. */
function blockLines(c: Ctx, block: TextBlock, o: { id: string; z: number; x1: number; x2: number; top: number; align: "left" | "center" | "right"; fill: string; enter: Beat; exit?: Step }): Piece[] {
  const exit = o.exit ?? c.exit;
  const turns = sequentialFades(o.enter, exit.beat, block.lines.length);
  return block.lines.map((line, index) => {
    const x = o.align === "center" ? (o.x1 + o.x2) / 2 : o.align === "left" ? o.x1 : o.x2 - line.width;
    const rest = { x, y: o.top + line.baseline };
    return blockTextPiece(block, {
      id: `${o.id}:${index}`,
      z: o.z,
      fromMs: c.ph.fromMs,
      toMs: c.ph.toMs,
      text: line.text,
      fill: o.fill,
      anchor: o.align === "center" ? "baseline-center" : "baseline-left",
      track: { ...moveTrack(rest, { move: rise(14 * c.u), beat: o.enter }, exit), o: fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut) },
      language: c.input.language,
    });
  });
}

/** The destination over the detail, wrapped to `maxWidth`. */
interface Note {
  readonly dest: TextBlock;
  readonly detail: TextBlock;
  readonly gap: number;
  readonly width: number;
  readonly height: number;
}

function note(c: Ctx, o: { maxWidth: number; destSize: number; detailSize: number; gap?: number; destLines?: number }): Note {
  const dest = textBlock({ text: c.destination, font: c.title, sizePx: o.destSize * c.u, minSizePx: o.destSize * 0.75 * c.u, maxWidth: o.maxWidth, maxLines: o.destLines ?? 2, lineHeight: 1.12 }, c.measure);
  const detail = textBlock({ text: c.detail, font: c.body, sizePx: o.detailSize * c.u, minSizePx: o.detailSize * 0.8 * c.u, maxWidth: o.maxWidth, maxLines: 2, lineHeight: 1.22 }, c.measure);
  const gap = dest.lines.length > 0 && detail.lines.length > 0 ? (o.gap ?? 16) * c.u : 0;
  return { dest, detail, gap, width: Math.max(dest.width, detail.width), height: dest.height + gap + detail.height };
}

function drawNote(c: Ctx, n: Note, o: { z: number; x1: number; x2: number; top: number; align: "left" | "center"; destFill: string; detailFill: string; enter: number }): Piece[] {
  return [
    ...blockLines(c, n.dest, { id: "dest", z: o.z, x1: o.x1, x2: o.x2, top: o.top, align: o.align, fill: o.destFill, enter: introSpan(c.ph, o.enter, o.enter + 0.2) }),
    ...blockLines(c, n.detail, { id: "detail", z: o.z, x1: o.x1, x2: o.x2, top: o.top + n.dest.height + n.gap, align: o.align, fill: o.detailFill, enter: introSpan(c.ph, Math.min(o.enter + 0.08, 0.8), Math.min(o.enter + 0.28, 1)) }),
  ];
}

/** A card that rises and settles (opaque by about a third of its beat) and leaves after its text. */
function card(c: Ctx, o: { id: string; z: number; centre: Pt; width: number; height: number; radius: number; fill: string; enter: Beat; shadow?: boolean }): ShapePiece {
  return panel({
    id: o.id,
    z: o.z,
    fromMs: c.ph.fromMs,
    toMs: c.ph.toMs,
    width: o.width,
    height: o.height,
    radius: o.radius,
    fill: o.fill,
    ...(o.shadow === false ? {} : { shadow: softShadow(c.u, 0.2) }),
    track: moveTrack(o.centre, { move: { ...combine(rise(30 * c.u), fadeScale(0.94)), fadeShare: 0.35 }, beat: o.enter }, { move: shrink(0.94), beat: outroSpan(c.ph, 0.4, 0.8) }),
  });
}

/** A one-line pill (plate and label) that pops opaque about its centre: it may sit beside a moving arrow. */
function pill(c: Ctx, o: { id: string; z: number; text: string; font: GraphicFace; size: number; maxWidth: number; padX: number; padY: number; fill: string; textFill: string; centre: (width: number, height: number) => Pt; enter: Beat; leave: Beat; maxLines?: number }): { pieces: Piece[]; width: number; height: number; centre: Pt } | null {
  // One line (shrinking to 75%) when it fits whole; wrapped to `maxLines` only when one line would be cut.
  const at = (lines: number) => textBlock({ text: o.text, font: o.font, sizePx: o.size * c.u, minSizePx: o.size * 0.75 * c.u, maxWidth: o.maxWidth, maxLines: lines, lineHeight: 1.12 }, c.measure);
  const single = at(1);
  const block = single.truncated && (o.maxLines ?? 1) > 1 ? at(o.maxLines ?? 1) : single;
  if (block.lines.length === 0) return null;
  const capH = cap(block);
  // One line: cap height between even pads (a pill). Wrapped: the block's lines, a rounded plate.
  const textH = block.lines.length > 1 ? block.lines[block.lines.length - 1]!.baseline : capH;
  const width = block.width + 2 * o.padX * c.u;
  const height = textH + 2 * o.padY * c.u;
  const centre = o.centre(width, height);
  const track = moveTrack(centre, { move: popOpaque(0), beat: o.enter }, { move: shrinkOpaque(), beat: o.leave });
  const top = centre.y - textH / 2;
  return {
    width,
    height,
    centre,
    pieces: [
      panel({ id: o.id, z: o.z, fromMs: c.ph.fromMs, toMs: c.ph.toMs, width, height, radius: block.lines.length > 1 ? Math.min(height / 2, 30 * c.u) : height / 2, fill: o.fill, track }),
      ...block.lines.map((line, index) => blockTextPiece(block, {
        id: index === 0 ? `${o.id}:text` : `${o.id}:text${index}`,
        z: o.z + 1,
        fromMs: c.ph.fromMs,
        toMs: c.ph.toMs,
        text: line.text,
        fill: o.textFill,
        anchor: "baseline-center",
        track,
        origin: originFor(centre, { x: centre.x, y: top + line.baseline }),
        language: c.input.language,
      })),
    ],
  };
}

/** An arrowhead that pops opaque from its tip, turned along the path's end. */
function head(c: Ctx, o: { id: string; z: number; tip: { x: number; y: number; angleDeg: number }; path: PathCmd[]; fill?: string; stroke?: { widthPx: number; colour: string }; enter: Beat; leave: Beat; nudge?: { beat: Beat; distance: number } }): ShapePiece {
  const track = moveTrack({ x: o.tip.x, y: o.tip.y }, { move: popOpaque(0), beat: o.enter }, { move: shrinkOpaque(), beat: o.leave });
  if (o.nudge) {
    // One nudge forward and back along the head's direction, inside the intro.
    const rad = (o.tip.angleDeg * Math.PI) / 180;
    const { beat, distance } = o.nudge;
    const mid = beat.startMs + beat.durMs * 0.45;
    const nudged = (base: number, axis: number): Frames => [
      [o.enter.startMs, base],
      [beat.startMs, base],
      [mid, base + axis * distance, "out"],
      [end(beat), base, "inOut"],
    ];
    track.x = nudged(o.tip.x, Math.cos(rad));
    track.y = nudged(o.tip.y, Math.sin(rad));
  }
  return {
    id: o.id,
    kind: "shape",
    z: o.z,
    fromMs: c.ph.fromMs,
    toMs: c.ph.toMs,
    track: { ...track, rz: [[c.ph.fromMs, o.tip.angleDeg]] },
    path: o.path,
    ...(o.fill ? { fill: { colour: o.fill } } : {}),
    ...(o.stroke ? { stroke: o.stroke } : {}),
  };
}

/** `points` cut short by `trim` at its end (the shaft stops inside the head, not past its tip). */
function trimEnd(points: readonly PathPoint[], trim: number): [number, number][] {
  const length = polylineLength(points);
  const keep = Math.max(0, length - trim);
  const out: [number, number][] = [];
  let walked = 0;
  out.push([points[0]![0], points[0]![1]]);
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1]!;
    const b = points[index]!;
    const step = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (walked + step >= keep) {
      const t = step > 0 ? (keep - walked) / step : 0;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      return out;
    }
    out.push([b[0], b[1]]);
    walked += step;
  }
  return out;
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

// ─── arrow-note-loopback-pointer ───────────────────────────────────────────

const LOOP = { casing: 26, core: 13, headL: 54, headW: 62, headStroke: 6.5, chunks: 24, pillSize: 32, pillPadX: 26, pillPadY: 18, cardW: 520, cardPadX: 38, cardPadY: 34, cardRadius: 30, destSize: 46, detailSize: 30, tipGap: 22 } as const;
const LOOP_Z = { pill: 0, card: 2, text: 3, casing: 5, core: 6, head: 7 } as const;

function loopbackPointer(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = LOOP;
  const pieces: Piece[] = [];
  // The path: a rising arc off the origin, one loop, then a long descent ending straight down.
  const start: PathPoint = at(c, -150, -190);
  const sections: CubicSection[] = [
    [at(c, -90, -250), at(c, 10, -230), at(c, 60, -190)],
    [at(c, 110, -150), at(c, 150, -210), at(c, 125, -262)],
    [at(c, 100, -310), at(c, 20, -290), at(c, 30, -230)],
    [at(c, 40, -170), at(c, 210, -190), at(c, 225, -90)],
    [at(c, 235, -30), at(c, 235, 10), at(c, 235, 40)],
  ];
  const points = flattenCubics(start, sections, 14);
  const tip = pathEnd(points, 30 * u);
  const shaft = trimEnd(points, P.headL * 0.55 * u);
  const draw = introSpan(ph, 0.14, 0.74);
  const retract = outroSpan(ph, 0.12, 0.72);
  pieces.push(...drawnPath({ id: "casing", z: LOOP_Z.casing, points: shaft, chunks: P.chunks, width: P.casing * u, colour: c.ink, reveal: draw, conceal: retract }));
  pieces.push(...drawnPath({ id: "core", z: LOOP_Z.core, points: shaft, chunks: P.chunks, width: P.core * u, colour: c.panel, reveal: draw, conceal: retract }));
  pieces.push(head(c, { id: "head", z: LOOP_Z.head, tip, path: arrowheadPath(P.headL * u, P.headW * u, 0.18), fill: c.panel, stroke: { widthPx: P.headStroke * u, colour: c.ink }, enter: introSpan(ph, 0.68, 0.92), leave: outroSpan(ph, 0.5, 0.78) }));

  const origin = pill(c, { id: "origin", z: LOOP_Z.pill, text: c.origin, font: c.bodyBold, size: P.pillSize, maxWidth: 250 * u, padX: P.pillPadX, padY: P.pillPadY, fill: c.panel, textFill: c.ink, centre: (w) => ({ x: start[0] - 24 * u - w / 2, y: start[1] }), enter: introSpan(ph, 0, 0.3), leave: outroSpan(ph, 0.55, 0.95), maxLines: 2 });
  if (origin) pieces.push(...origin.pieces);

  const n = note(c, { maxWidth: (P.cardW - 2 * P.cardPadX) * u, destSize: P.destSize, detailSize: P.detailSize });
  if (n.height > 0) {
    const width = Math.max(300 * u, n.width + 2 * P.cardPadX * u);
    const height = n.height + 2 * P.cardPadY * u;
    // The card hangs under the head, its centre a little left of the tip so the arrow lands on its top edge.
    const cx = tip.x - Math.min(width / 2 - 70 * u, 110 * u);
    const top = tip.y + P.tipGap * u;
    const onAccent = contrastText(c.accent);
    pieces.push(card(c, { id: "card", z: LOOP_Z.card, centre: { x: cx, y: top + height / 2 }, width, height, radius: P.cardRadius * u, fill: c.accent, enter: introSpan(ph, 0.48, 0.8) }));
    pieces.push(...drawNote(c, n, { z: LOOP_Z.text, x1: cx - width / 2 + P.cardPadX * u, x2: cx + width / 2 - P.cardPadX * u, top: top + P.cardPadY * u, align: "left", destFill: onAccent, detailFill: mixColour(onAccent, c.accent, 0.25), enter: 0.62 }));
  }
  return finish(c, pieces);
}

// ─── arrow-note-curved-benefit-arrow ───────────────────────────────────────

const BROAD = { tailW: 34, neckW: 70, headL: 104, headW: 150, border: 5, tabSize: 32, tabPadX: 26, tabPadY: 18, cardW: 500, cardPadX: 36, cardPadY: 32, radius: 30, destSize: 44, detailSize: 30, gap: 30 } as const;
const BROAD_Z = { card: 0, text: 1, arrow: 3, tab: 4 } as const;

/** A broad arrow silhouette along `points` (relative to its tail), tapering from `tailW` to `neckW`, with a head: one closed outline. */
function broadArrowPath(points: readonly PathPoint[], tailW: number, neckW: number, headL: number, headW: number): PathCmd[] {
  const body = trimEnd(points, headL);
  const total = polylineLength(body);
  const normal = (index: number): [number, number] => {
    const a = body[Math.max(0, index - 1)]!;
    const b = body[Math.min(body.length - 1, index + 1)]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [-(b[1] - a[1]) / length, (b[0] - a[0]) / length];
  };
  let walked = 0;
  const leftSide: [number, number][] = [];
  const rightSide: [number, number][] = [];
  body.forEach((point, index) => {
    if (index > 0) walked += Math.hypot(point[0] - body[index - 1]![0], point[1] - body[index - 1]![1]);
    const t = total > 0 ? walked / total : 1;
    // Eased taper: thin at the tail, swelling towards the neck.
    const half = (tailW + (neckW - tailW) * (1 - (1 - t) * (1 - t))) / 2;
    const [nx, ny] = normal(index);
    leftSide.push([point[0] + nx * half, point[1] + ny * half]);
    rightSide.push([point[0] - nx * half, point[1] - ny * half]);
  });
  const neck = body[body.length - 1]!;
  const tipPoint = points[points.length - 1]!;
  const [nx, ny] = normal(body.length - 1);
  const h = headW / 2;
  const outline: [number, number][] = [
    ...leftSide,
    [neck[0] + nx * h, neck[1] + ny * h],
    [tipPoint[0], tipPoint[1]],
    [neck[0] - nx * h, neck[1] - ny * h],
    ...rightSide.reverse(),
  ];
  return [["M", outline[0]![0], outline[0]![1]], ...outline.slice(1).map(([x, y]) => ["L", x, y] as PathCmd), ["Z"]];
}

function curvedBenefitArrow(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = BROAD;
  const pieces: Piece[] = [];
  // The arrow arcs over from its tail on the left and comes down onto the card at the right; points relative to the tail.
  const tail = at(c, -230, -60);
  const local = flattenCubics([0, 0], [[[100 * u, -160 * u], [340 * u, -190 * u], [440 * u, 10 * u]]], 28);
  const tip = pathEnd(local, 40 * u);
  const settle = introSpan(ph, 0.04, 0.56);
  const leave = outroSpan(ph, 0.45, 0.88);
  pieces.push({
    id: "arrow",
    kind: "shape",
    z: BROAD_Z.arrow,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    // Grows from its tail and settles with one small turn; leaves by shrinking back into the tail.
    track: { x: [[ph.fromMs, tail[0]]], y: [[ph.fromMs, tail[1]]], sx: [[settle.startMs, 0], [end(settle), 1, "outBack"], [leave.startMs, 1], [end(leave), 0, "in"]], sy: [[settle.startMs, 0], [end(settle), 1, "outBack"], [leave.startMs, 1], [end(leave), 0, "in"]], rz: [[settle.startMs, -14], [end(settle), 0, "outBack"]] },
    path: broadArrowPath(local, P.tailW * u, P.neckW * u, P.headL * u, P.headW * u),
    fill: { colour: c.panel },
    stroke: { widthPx: P.border * u, colour: c.ink },
  });

  const tab = pill(c, { id: "origin", z: BROAD_Z.tab, text: c.origin, font: c.bodyBold, size: P.tabSize, maxWidth: 220 * u, padX: P.tabPadX, padY: P.tabPadY, fill: c.accent, textFill: contrastText(c.accent), centre: (w, h) => ({ x: tail[0] + 8 * u - w / 2, y: tail[1] - (P.tailW / 2 + 22) * u - h / 2 }), enter: introSpan(ph, 0.4, 0.66), leave: outroSpan(ph, 0.3, 0.6), maxLines: 2 });
  if (tab) pieces.push(...tab.pieces);

  const n = note(c, { maxWidth: (P.cardW - 2 * P.cardPadX) * u, destSize: P.destSize, detailSize: P.detailSize });
  if (n.height > 0) {
    const width = Math.max(300 * u, n.width + 2 * P.cardPadX * u);
    const height = n.height + 2 * P.cardPadY * u;
    const tipX = tail[0] + tip.x;
    const top = tail[1] + tip.y + P.gap * u;
    // The head lands on the card's top edge; a wide card grows back under the arrow, never far past the head.
    const cx = Math.min(tipX + width / 2 - 120 * u, tipX + 150 * u - width / 2);
    pieces.push(card(c, { id: "card", z: BROAD_Z.card, centre: { x: cx, y: top + height / 2 }, width, height, radius: P.radius * u, fill: c.panel, enter: introSpan(ph, 0.46, 0.78) }));
    pieces.push(...drawNote(c, n, { z: BROAD_Z.text, x1: cx - width / 2 + P.cardPadX * u, x2: cx + width / 2 - P.cardPadX * u, top: top + P.cardPadY * u, align: "left", destFill: c.ink, detailFill: mutedText(c.ink, c.panel, 0.4), enter: 0.6 }));
  }
  return finish(c, pieces);
}

// ─── arrow-note-loose-hook-note ────────────────────────────────────────────

const HOOK = { stroke: 8, headL: 34, headW: 44, chunks: 20, chipSize: 28, chipPadX: 22, chipPadY: 15, cardW: 480, cardPadX: 36, cardPadY: 32, radius: 26, destSize: 44, detailSize: 30, tick: 26, tickStroke: 7 } as const;
const HOOK_Z = { card: 0, text: 1, chip: 2, arrow: 4 } as const;

function looseHookNote(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = HOOK;
  const pieces: Piece[] = [];
  const n = note(c, { maxWidth: (P.cardW - 2 * P.cardPadX) * u, destSize: P.destSize, detailSize: P.detailSize });
  const width = Math.max(320 * u, n.width + 2 * P.cardPadX * u);
  const height = Math.max(120 * u, n.height + 2 * P.cardPadY * u);
  // The hook: up from the origin chip, curling over and into the note card's left edge, tip pointing right.
  const cardX1 = c.centre.x - 60 * u;
  const cardCy = c.centre.y - 40 * u;
  const tipPt: PathPoint = [cardX1 - 26 * u, cardCy];
  const start: PathPoint = [cardX1 - 250 * u, cardCy + 190 * u];
  const points = flattenCubics(start, [
    [[start[0] - 40 * u, start[1] - 110 * u], [start[0] - 20 * u, cardCy - 120 * u], [start[0] + 110 * u, cardCy - 70 * u]],
    [[start[0] + 170 * u, cardCy - 45 * u], [tipPt[0] - 50 * u, cardCy - 4 * u], tipPt],
  ], 14);
  const tip = pathEnd(points, 24 * u);
  const draw = introSpan(ph, 0.16, 0.66);
  pieces.push(...drawnPath({ id: "hook", z: HOOK_Z.arrow, points: trimEnd(points, 3 * u), chunks: P.chunks, width: P.stroke * u, colour: c.accent, reveal: draw, conceal: outroSpan(ph, 0.1, 0.66) }));
  pieces.push(head(c, { id: "head", z: HOOK_Z.arrow, tip, path: openArrowheadPath(P.headL * u, P.headW * u), stroke: { widthPx: P.stroke * u, colour: c.accent }, enter: introSpan(ph, 0.62, 0.84), leave: outroSpan(ph, 0.5, 0.74) }));

  // Two short motion ticks above the tip, drawn once at the end of the intro and held.
  const ticks: [number, number, number][] = [[-40, -60, -116], [-4, -66, -72]];
  ticks.forEach(([dx, dy, deg], index) => {
    const a = { x: tip.x + dx * u, y: tip.y + dy * u };
    const rad = (deg * Math.PI) / 180;
    const b: [number, number] = [a.x + Math.cos(rad) * P.tick * u, a.y + Math.sin(rad) * P.tick * u];
    const show = introSpan(ph, 0.8 + 0.06 * index, 0.94 + 0.06 * index);
    pieces.push({
      id: `tick${index}`,
      kind: "shape",
      z: HOOK_Z.arrow,
      fromMs: ph.fromMs,
      toMs: ph.toMs,
      track: moveTrack(a, { move: popOpaque(0), beat: show }, { move: shrinkOpaque(), beat: outroSpan(ph, 0, 0.3) }),
      path: polylinePath([[0, 0], [b[0] - a.x, b[1] - a.y]]),
      stroke: { widthPx: P.tickStroke * u, colour: c.accent },
    });
  });

  const chip = pill(c, { id: "origin", z: HOOK_Z.chip, text: c.origin, font: c.bodyBold, size: P.chipSize, maxWidth: 260 * u, padX: P.chipPadX, padY: P.chipPadY, fill: c.ink, textFill: contrastText(c.ink), centre: (_w, h) => ({ x: start[0], y: start[1] + 16 * u + h / 2 }), enter: introSpan(ph, 0, 0.28), leave: outroSpan(ph, 0.55, 0.95), maxLines: 2 });
  if (chip) pieces.push(...chip.pieces);

  if (n.height > 0) {
    const cx = cardX1 + width / 2;
    const top = cardCy - Math.max(height / 2, 70 * u);
    pieces.push(card(c, { id: "card", z: HOOK_Z.card, centre: { x: cx, y: top + height / 2 }, width, height, radius: P.radius * u, fill: c.panel, enter: introSpan(ph, 0.3, 0.62) }));
    pieces.push(...drawNote(c, n, { z: HOOK_Z.text, x1: cardX1 + P.cardPadX * u, x2: cardX1 + width - P.cardPadX * u, top: top + (height - n.height) / 2, align: "left", destFill: c.ink, detailFill: mutedText(c.ink, c.panel, 0.4), enter: 0.5 }));
  }
  return finish(c, pieces);
}

// ─── arrow-note-dashed-journey ─────────────────────────────────────────────

const DASH = { stroke: 9, chunks: 18, gap: 0.56, dot: 24, ring: 7, pillSize: 28, pillPadX: 24, pillPadY: 16, cardW: 480, cardPadX: 34, cardPadY: 30, radius: 26, destSize: 42, detailSize: 28, gap2: 28 } as const;
const DASH_Z = { card: 0, text: 1, pill: 2, dash: 4, dot: 5 } as const;

function dashedJourney(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = DASH;
  const pieces: Piece[] = [];
  const start = at(c, -250, -170);
  const finishPt = at(c, 190, 80);
  const points = flattenCubics(start, [[at(c, 90, -280), at(c, -150, 190), finishPt]], 48);
  pieces.push(...drawnPath({ id: "dash", z: DASH_Z.dash, points: trimEnd(points, (P.dot + 10) * u), chunks: P.chunks, gapShare: P.gap, width: P.stroke * u, colour: c.accent, reveal: introSpan(ph, 0.14, 0.68), conceal: outroSpan(ph, 0.1, 0.7) }));
  // The endpoint: an accent dot in a panel ring, popping once the route arrives.
  const dotCentre = { x: finishPt[0], y: finishPt[1] };
  const dotTrack = moveTrack(dotCentre, { move: popOpaque(0), beat: introSpan(ph, 0.64, 0.9) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.55, 0.85) });
  pieces.push({ id: "dot", kind: "shape", z: DASH_Z.dot, fromMs: ph.fromMs, toMs: ph.toMs, track: dotTrack, path: ellipsePath(0, 0, P.dot * u), fill: { colour: c.accent }, stroke: { widthPx: P.ring * u, colour: c.panel } });

  const origin = pill(c, { id: "origin", z: DASH_Z.pill, text: c.origin, font: c.bodyBold, size: P.pillSize, maxWidth: 300 * u, padX: P.pillPadX, padY: P.pillPadY, fill: c.panel, textFill: c.ink, centre: (_w, h) => ({ x: start[0], y: start[1] - 20 * u - h / 2 }), enter: introSpan(ph, 0, 0.28), leave: outroSpan(ph, 0.55, 0.95), maxLines: 2 });
  if (origin) pieces.push(...origin.pieces);

  const n = note(c, { maxWidth: (P.cardW - 2 * P.cardPadX) * u, destSize: P.destSize, detailSize: P.detailSize });
  if (n.height > 0) {
    const width = Math.max(280 * u, n.width + 2 * P.cardPadX * u);
    const height = n.height + 2 * P.cardPadY * u;
    const top = dotCentre.y + (P.dot + P.gap2) * u;
    const cx = dotCentre.x;
    pieces.push(card(c, { id: "card", z: DASH_Z.card, centre: { x: cx, y: top + height / 2 }, width, height, radius: P.radius * u, fill: c.panel, enter: introSpan(ph, 0.6, 0.86) }));
    pieces.push(...drawNote(c, n, { z: DASH_Z.text, x1: cx - width / 2 + P.cardPadX * u, x2: cx + width / 2 - P.cardPadX * u, top: top + P.cardPadY * u, align: "center", destFill: c.ink, detailFill: mutedText(c.ink, c.panel, 0.4), enter: 0.7 }));
  }
  return finish(c, pieces);
}

// ─── arrow-note-subscribe-arrow-note ───────────────────────────────────────

const SUB = { noteSize: 46, notePadX: 36, notePadY: 30, noteRadius: 28, noteMax: 420, stroke: 14, corner: 70, headL: 46, headW: 54, chunks: 16, chipSize: 38, chipPadX: 32, chipPadY: 22, chipMax: 460, detailSize: 30, detailGap: 22, nudge: 14 } as const;
const SUB_Z = { note: 0, noteText: 1, chip: 2, chipText: 3, detail: 1, arrow: 5 } as const;

function subscribeArrowNote(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = SUB;
  const pieces: Piece[] = [];
  // The note (origin) sits upper left; the arrow leaves its right side, bends down and points at the chip.
  const noteBlock = textBlock({ text: c.origin, font: c.title, sizePx: P.noteSize * u, minSizePx: P.noteSize * 0.75 * u, maxWidth: (P.noteMax - 2 * P.notePadX) * u, maxLines: 2, lineHeight: 1.1 }, c.measure);
  const noteTextH = noteBlock.lines.length > 0 ? noteBlock.lines[noteBlock.lines.length - 1]!.baseline : 0;
  const noteW = Math.max(200 * u, noteBlock.width + 2 * P.notePadX * u);
  const noteH = noteTextH + 2 * P.notePadY * u;
  const noteRight = c.centre.x - 20 * u;
  const noteCentre = { x: noteRight - noteW / 2, y: c.centre.y - 150 * u };
  if (noteBlock.lines.length > 0) {
    pieces.push(card(c, { id: "note", z: SUB_Z.note, centre: noteCentre, width: noteW, height: noteH, radius: P.noteRadius * u, fill: c.panel, enter: introSpan(ph, 0, 0.36) }));
    pieces.push(...blockLines(c, noteBlock, { id: "origin", z: SUB_Z.noteText, x1: noteCentre.x - noteW / 2, x2: noteCentre.x + noteW / 2, top: noteCentre.y - noteTextH / 2, align: "center", fill: c.ink, enter: introSpan(ph, 0.14, 0.4) }));
  }
  const ax = c.centre.x + 170 * u;
  const start: PathPoint = [noteRight + 28 * u, noteCentre.y];
  const r = P.corner * u;
  const arc = flattenCubics([ax - r, noteCentre.y], [[[ax - r * 0.45, noteCentre.y], [ax, noteCentre.y + r * 0.55], [ax, noteCentre.y + r]]], 10);
  const tipY = c.centre.y + 60 * u;
  const points: [number, number][] = [[start[0], start[1]], ...arc, [ax, tipY]];
  const tip = pathEnd(points, 20 * u);
  pieces.push(...drawnPath({ id: "arrow", z: SUB_Z.arrow, points: trimEnd(points, P.headL * 0.55 * u), chunks: P.chunks, width: P.stroke * u, colour: c.accent, reveal: introSpan(ph, 0.2, 0.6), conceal: outroSpan(ph, 0.1, 0.66) }));
  pieces.push(head(c, { id: "head", z: SUB_Z.arrow, tip, path: arrowheadPath(P.headL * u, P.headW * u, 0.12), fill: c.accent, enter: introSpan(ph, 0.56, 0.76), leave: outroSpan(ph, 0.5, 0.74), nudge: { beat: introSpan(ph, 0.78, 1), distance: P.nudge * u } }));

  // The destination chip under the tip, the detail under the chip.
  const chip = pill(c, { id: "chip", z: SUB_Z.chip, text: c.destination, font: c.title, size: P.chipSize, maxWidth: (P.chipMax - 2 * P.chipPadX) * u, padX: P.chipPadX, padY: P.chipPadY, fill: c.accent, textFill: contrastText(c.accent), centre: (_w, h) => ({ x: ax, y: tipY + 22 * u + h / 2 }), enter: introSpan(ph, 0.5, 0.78), leave: outroSpan(ph, 0.3, 0.62), maxLines: 2 });
  if (chip) pieces.push(...chip.pieces);
  const detail = textBlock({ text: c.detail, font: c.body, sizePx: P.detailSize * u, minSizePx: P.detailSize * 0.8 * u, maxWidth: 420 * u, maxLines: 2, lineHeight: 1.22 }, c.measure);
  if (detail.lines.length > 0) {
    const top = chip ? chip.centre.y + chip.height / 2 + P.detailGap * u : tipY + 30 * u;
    // On the video, the detail sits on its own soft plate so it reads on any footage.
    const plateW = detail.width + 48 * u;
    const plateH = detail.height + 30 * u;
    pieces.push(card(c, { id: "detail:plate", z: SUB_Z.note, centre: { x: ax, y: top + plateH / 2 }, width: plateW, height: plateH, radius: 20 * u, fill: c.panel, enter: introSpan(ph, 0.56, 0.82), shadow: false }));
    pieces.push(...blockLines(c, detail, { id: "detail", z: SUB_Z.detail, x1: ax - plateW / 2, x2: ax + plateW / 2, top: top + 15 * u, align: "center", fill: mutedText(c.ink, c.panel, 0.3), enter: introSpan(ph, 0.66, 0.92) }));
  }
  return finish(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "arrow-note-loopback-pointer": loopbackPointer,
  "arrow-note-curved-benefit-arrow": curvedBenefitArrow,
  "arrow-note-loose-hook-note": looseHookNote,
  "arrow-note-dashed-journey": dashedJourney,
  "arrow-note-subscribe-arrow-note": subscribeArrowNote,
};

export const arrowNoteProgram: GraphicProgram = {
  family: "arrow-note",
  build: (input) => (VARIANTS[input.variant] ?? loopbackPointer)(input),
};
