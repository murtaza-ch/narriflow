import { type Piece, roundedRectPath } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  combine,
  contrastRatio,
  contrastText,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  introSpan,
  inTurn,
  mirrorPieces,
  mixColour,
  moveTrack,
  mutedText,
  outroSpan,
  panelPath,
  phases,
  popOpaque,
  readableOn,
  restBox,
  rise,
  shrinkOpaque,
  type TextBlock,
  textBlock,
  wholeWordBlock,
} from "../kit";

/**
 * exercise-set: an exercise with its sets, reps and a form cue (families-2.md §68).
 *
 * - `exercise-set-sets-badge`: a big accent badge reading "3 × 12" pops at the start of a board, the
 *   exercise name and the load beside it; the cue slides out beneath in a thin strip.
 * - `exercise-set-coach-board`: a board with the exercise as its header, a row of stat cells (Sets,
 *   Reps, Load) that fill in one after another, and the cue beneath.
 * - `exercise-set-cue-strip`: one wide strip: the exercise in bold, a divider, "3 × 12" and the load
 *   in the accent; the cue slides out beneath as a second, smaller accent strip.
 *
 * The readout is "sets × reps"; a blank sets field leaves only the reps, a blank reps field only the
 * sets, and the load follows in smaller text. Blank slots collapse (a blank cell leaves the row);
 * nothing counts or times anything. The exercise and the readout use the title font, the load, cue
 * and cell labels the body font. Right-to-left text mirrors the layout.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const MAX_WIDTH = 860;
const BADGE = { pad: 28, radius: 30, size: 168, padX: 28, readout: 64, readoutMin: 34, readoutMax: 300, gap: 28, name: 46, nameMin: 30, loadGap: 10, load: 28, loadMin: 21, stripGap: 12, strip: 60, stripPadX: 26, cue: 28, cueMin: 21 } as const;
const BOARD = { width: 780, pad: 32, radius: 30, header: 44, headerMin: 30, cellGap: 16, cellH: 124, cellR: 18, label: 22, value: 48, valueMin: 24, rowGap: 22, cue: 28, cueMin: 22 } as const;
const STRIP = { height: 96, padX: 32, radius: 26, name: 40, nameMin: 28, divider: 26, dividerH: 44, readout: 40, readoutMin: 28, loadGap: 10, load: 28, loadMin: 21, cueGap: 10, cueH: 60, cuePadX: 24, cue: 28, cueMin: 21 } as const;
const Z = { board: 0, shape: 1, text: 3 } as const;
export const EXERCISE_SET_TIMING = { introMs: 700, outroMs: 280 } as const;

interface Copy {
  readonly exercise: string;
  readonly readout: string;
  readonly load: string;
  readonly cue: string;
  readonly sets: string;
  readonly reps: string;
}

function copyOf(input: GraphicBuildInput): Copy {
  const text = (key: string) => (input.fields[key]?.text ?? "").trim();
  const sets = text("sets");
  const reps = text("reps");
  return { exercise: text("exercise"), readout: sets && reps ? `${sets} × ${reps}` : sets || reps, load: text("load"), cue: text("cue"), sets, reps };
}

const isRtl = (blocks: readonly TextBlock[]) => blocks.find((block) => block.lines.length > 0)?.direction === "rtl";

/** A one-line static text piece fading in and out. */
function still(block: TextBlock, id: string, x: number, baseline: number, anchor: "baseline-left" | "baseline-center", fill: string, fadeIn: Beat, fadeOut: Beat, input: GraphicBuildInput): Piece {
  return blockTextPiece(block, { id, z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: block.lines[0]!.text, fill, anchor, track: { x: [[fadeIn.startMs, x]], y: [[fadeIn.startMs, baseline]], o: fadeFrames(fadeIn, fadeOut) }, language: input.language });
}

/** A block's lines, visually left-aligned at x (the layout mirrors for right-to-left text), fading in turn. */
function lines(block: TextBlock, id: string, x: number, top: number, fill: string, fadeIn: Beat, fadeOut: Beat, input: GraphicBuildInput, centreX?: number): Piece[] {
  return inTurn(block.lines.map((line, index) => blockTextPiece(block, { id: `${id}:${index}`, z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill, anchor: centreX === undefined ? "baseline-left" : "baseline-center", track: { x: [[fadeIn.startMs, centreX ?? x]], y: [[fadeIn.startMs, top + line.baseline]] }, language: input.language })), fadeIn, fadeOut);
}

/** A board that rises in, opaque before anything lands on it, and fades after its content. */
function board(id: string, input: GraphicBuildInput, ph: ReturnType<typeof phases>, at: { x: number; y: number }, width: number, height: number, radius: number, fill: string, beat: Beat): Piece {
  return {
    id,
    kind: "shape",
    z: Z.board,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: moveTrack(at, { move: { ...combine(rise(24 * input.u), fadeScale(0.96)), fadeShare: 0.4 }, beat }, { move: fade(), beat: outroSpan(ph, 0.5, 1) }),
    path: panelPath(width, height, radius),
    fill: { colour: fill },
  };
}

/** A strip under a board that slides out of the board's bottom edge: opaque, revealed by its clip as it moves down. */
function slidingStrip(id: string, input: GraphicBuildInput, x1: number, y1: number, width: number, height: number, radius: number, fill: string, beat: Beat, out: Beat): Piece {
  const cy = y1 + height / 2;
  const end = beat.startMs + beat.durMs;
  return {
    id,
    kind: "shape",
    z: Z.board,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: { x: [[beat.startMs, x1 + width / 2]], y: [[beat.startMs, cy - height], [end, cy, "outQuint"], [out.startMs, cy], [out.startMs + out.durMs, cy - height, "in"]] },
    path: roundedRectPath(-width / 2, -height / 2, width, height, radius),
    fill: { colour: fill },
    clip: { x1: [[beat.startMs, x1]], y1: [[beat.startMs, y1]], x2: [[beat.startMs, x1 + width]], y2: [[beat.startMs, y1 + height]] },
  };
}

function setsBadge(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fromMs, toMs } = input;
  const ph = phases(fromMs, toMs, EXERCISE_SET_TIMING);
  const centre = input.centerPx;
  const panel = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const copy = copyOf(input);
  const empty = !copy.exercise && !copy.readout && !copy.load && !copy.cue;
  const readout = textBlock({ text: copy.readout, font: titleBold, sizePx: BADGE.readout * u, minSizePx: BADGE.readoutMin * u, maxWidth: BADGE.readoutMax * u }, measure);
  const hasBadge = readout.lines.length > 0 || empty;
  const badgeW = hasBadge ? Math.max(BADGE.size * u, readout.width + 2 * BADGE.padX * u) : 0;
  const columnMax = (MAX_WIDTH - 2 * BADGE.pad) * u - (hasBadge ? badgeW + BADGE.gap * u : 0);
  const name = wholeWordBlock({ text: copy.exercise, font: titleBold, sizePx: BADGE.name * u, minSizePx: BADGE.nameMin * u, maxWidth: columnMax, maxLines: 2, lineHeight: 1.1 }, measure);
  const load = textBlock({ text: copy.load, font: body, sizePx: BADGE.load * u, minSizePx: BADGE.loadMin * u, maxWidth: columnMax }, measure);
  const loadGap = name.lines.length > 0 && load.lines.length > 0 ? BADGE.loadGap * u : 0;
  const columnH = name.height + loadGap + load.height;
  const columnW = Math.max(name.width, load.width);
  const innerW = badgeW + (hasBadge && columnW > 0 ? BADGE.gap * u : 0) + columnW;
  const innerH = Math.max(hasBadge ? BADGE.size * u : 0, columnH);
  const boardW = innerW + 2 * BADGE.pad * u;
  const boardH = innerH + 2 * BADGE.pad * u;
  const strip = textBlock({ text: copy.cue, font: body, sizePx: BADGE.cue * u, minSizePx: BADGE.cueMin * u, maxWidth: Math.max(boardW, 520 * u) - 2 * BADGE.stripPadX * u }, measure);
  const stripH = strip.lines.length > 0 ? BADGE.strip * u : 0;
  const stripW = Math.max(boardW, strip.width + 2 * BADGE.stripPadX * u);
  const total = boardH + (stripH > 0 ? BADGE.stripGap * u + stripH : 0);
  const top = centre.y - total / 2;
  const left = centre.x - innerW / 2;
  const midY = top + boardH / 2;
  const textOut = outroSpan(ph, 0, 0.28);
  const shapeOut = outroSpan(ph, 0.28, 0.5);

  const pieces: Piece[] = [];
  pieces.push(board("board", input, ph, { x: centre.x, y: midY }, boardW, boardH, BADGE.radius * u, panel, introSpan(ph, 0, 0.4)));
  if (hasBadge) {
    const at = { x: left + badgeW / 2, y: midY };
    const pop = introSpan(ph, 0.2, 0.5);
    pieces.push({ id: "badge", kind: "shape", z: Z.shape, fromMs, toMs, track: moveTrack(at, { move: popOpaque(0), beat: pop }, { move: shrinkOpaque(), beat: shapeOut }), path: panelPath(badgeW, BADGE.size * u, 26 * u), fill: { colour: accent } });
    if (readout.lines[0]) pieces.push(still(readout, "readout", at.x, midY + (titleBold.capHeight * readout.sizePx) / 2, "baseline-center", contrastText(accent), introSpan(ph, 0.4, 0.58), textOut, input));
  }
  const colX = left + (hasBadge ? badgeW + BADGE.gap * u : 0);
  const colTop = midY - columnH / 2;
  // The name's lines and the load are stacked close together: they fade in (and out) in turn.
  const column = lines(name, "exercise", colX, colTop, ink, introSpan(ph, 0.34, 0.62), textOut, input);
  if (load.lines[0]) column.push(still(load, "load", colX, colTop + name.height + loadGap + load.lines[0].baseline, "baseline-left", mutedText(ink, panel, 0.3), introSpan(ph, 0.5, 0.7), textOut, input));
  pieces.push(...inTurn(column, introSpan(ph, 0.34, 0.72), textOut));
  if (stripH > 0) {
    const fill = mixColour(panel, ink, 0.14);
    const x1 = centre.x - stripW / 2;
    const y1 = top + boardH + BADGE.stripGap * u;
    pieces.push(slidingStrip("cue-strip", input, x1, y1, stripW, stripH, 18 * u, fill, introSpan(ph, 0.56, 0.84), shapeOut));
    const textFill = contrastRatio(ink, fill) >= 4.5 ? ink : readableOn(ink, fill);
    pieces.push(still(strip, "cue", x1 + BADGE.stripPadX * u, y1 + stripH / 2 + (body.capHeight * strip.sizePx) / 2, "baseline-left", textFill, introSpan(ph, 0.76, 1), textOut, input));
  }
  const out = isRtl([name, load, strip, readout]) ? mirrorPieces(pieces, centre.x, measure) : pieces;
  return { pieces: out, box: restBox(out, measure, ph, centre) };
}

function coachBoard(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fromMs, toMs } = input;
  const ph = phases(fromMs, toMs, EXERCISE_SET_TIMING);
  const centre = input.centerPx;
  const panel = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const copy = copyOf(input);
  const inner = (BOARD.width - 2 * BOARD.pad) * u;
  const header = textBlock({ text: copy.exercise, font: titleBold, sizePx: BOARD.header * u, minSizePx: BOARD.headerMin * u, maxWidth: inner }, measure);
  const cells = [
    { label: "Sets", value: copy.sets },
    { label: "Reps", value: copy.reps },
    { label: "Load", value: copy.load },
  ].filter((cell) => cell.value !== "");
  const cellW = cells.length > 0 ? (inner - (cells.length - 1) * BOARD.cellGap * u) / cells.length : 0;
  const cellFill = mixColour(panel, ink, 0.09);
  const values = cells.map((cell) => textBlock({ text: cell.value, font: titleBold, sizePx: BOARD.value * u, minSizePx: BOARD.valueMin * u, maxWidth: cellW - 24 * u }, measure));
  const labels = cells.map((cell) => textBlock({ text: cell.label, font: body, sizePx: BOARD.label * u, maxWidth: cellW - 24 * u }, measure));
  const cue = wholeWordBlock({ text: copy.cue, font: body, sizePx: BOARD.cue * u, minSizePx: BOARD.cueMin * u, maxWidth: inner, maxLines: 2, lineHeight: 1.2 }, measure);
  const parts = [header.lines.length > 0 ? header.height : 0, cells.length > 0 ? BOARD.cellH * u : 0, cue.lines.length > 0 ? cue.height : 0];
  const shown = parts.filter((h) => h > 0);
  const contentH = shown.reduce((sum, h) => sum + h, 0) + Math.max(0, shown.length - 1) * BOARD.rowGap * u;
  const boardH = Math.max(contentH, 60 * u) + 2 * BOARD.pad * u;
  const top = centre.y - boardH / 2 + BOARD.pad * u;
  const left = centre.x - inner / 2;
  const textOut = outroSpan(ph, 0, 0.28);
  const shapeOut = outroSpan(ph, 0.28, 0.5);

  const pieces: Piece[] = [];
  pieces.push(board("board", input, ph, centre, BOARD.width * u, boardH, BOARD.radius * u, panel, introSpan(ph, 0, 0.4)));
  let y = top;
  if (header.lines[0]) {
    pieces.push(still(header, "exercise", left, y + header.lines[0].baseline, "baseline-left", ink, introSpan(ph, 0.24, 0.46), textOut, input));
    y += header.height + BOARD.rowGap * u;
  }
  if (cells.length > 0) {
    const valueFill = readableOn(accent, cellFill);
    cells.forEach((_, index) => {
      const x1 = left + index * (cellW + BOARD.cellGap * u);
      const at = { x: x1 + cellW / 2, y: y + (BOARD.cellH / 2) * u };
      const start = 0.34 + 0.14 * index;
      const fillIn = introSpan(ph, start, start + 0.14);
      pieces.push({ id: `cell:${index}`, kind: "shape", z: Z.shape, fromMs, toMs, track: { x: [[fillIn.startMs, at.x]], y: [[fillIn.startMs, at.y]], o: fadeFrames(fillIn, shapeOut) }, path: roundedRectPath(-cellW / 2, -(BOARD.cellH / 2) * u, cellW, BOARD.cellH * u, BOARD.cellR * u), fill: { colour: cellFill } });
      const label = labels[index]!;
      pieces.push(still(label, `label:${index}`, at.x, y + 22 * u + (body.capHeight * label.sizePx), "baseline-center", mutedText(ink, cellFill, 0.35), introSpan(ph, start + 0.14, start + 0.28), textOut, input));
      const value = values[index]!;
      const valueBaseline = y + BOARD.cellH * u - 26 * u;
      pieces.push(blockTextPiece(value, { id: `value:${index}`, z: Z.text, fromMs, toMs, text: value.lines[0]!.text, fill: valueFill, anchor: "baseline-center", track: { ...moveTrack({ x: at.x, y: valueBaseline }, { move: rise(12 * u), beat: introSpan(ph, start + 0.14, start + 0.34) }, null), o: fadeFrames(introSpan(ph, start + 0.14, start + 0.3), textOut) }, language: input.language }));
    });
    y += BOARD.cellH * u + BOARD.rowGap * u;
  }
  if (cue.lines.length > 0) pieces.push(...lines(cue, "cue", left, y, mutedText(ink, panel, 0.15), introSpan(ph, 0.74, 1), textOut, input));
  const out = isRtl([header, cue, ...values]) ? mirrorPieces(pieces, centre.x, measure) : pieces;
  return { pieces: out, box: restBox(out, measure, ph, centre) };
}

function cueStrip(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fromMs, toMs } = input;
  const ph = phases(fromMs, toMs, EXERCISE_SET_TIMING);
  const centre = input.centerPx;
  const panel = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const accentInk = readableOn(accent, panel);
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body: GraphicFace = graphicFace(input.fonts.body ?? "Inter");
  const copy = copyOf(input);
  const inner = (MAX_WIDTH - 2 * STRIP.padX) * u;
  const readout = textBlock({ text: copy.readout, font: titleBold, sizePx: STRIP.readout * u, minSizePx: STRIP.readoutMin * u, maxWidth: 280 * u }, measure);
  const load = textBlock({ text: copy.load, font: body, sizePx: STRIP.load * u, minSizePx: STRIP.loadMin * u, maxWidth: 260 * u }, measure);
  const statW = readout.width + (readout.lines.length > 0 && load.lines.length > 0 ? STRIP.loadGap * u : 0) + load.width;
  const dividerW = statW > 0 ? STRIP.divider * 2 * u : 0;
  const name = textBlock({ text: copy.exercise, font: titleBold, sizePx: STRIP.name * u, minSizePx: STRIP.nameMin * u, maxWidth: inner - statW - dividerW }, measure);
  const hasDivider = statW > 0 && name.lines.length > 0;
  const contentW = name.width + (hasDivider ? dividerW : 0) + statW;
  const stripW = Math.max(STRIP.height * u * 2, contentW + 2 * STRIP.padX * u);
  const cue = textBlock({ text: copy.cue, font: body, sizePx: STRIP.cue * u, minSizePx: STRIP.cueMin * u, maxWidth: stripW - 2 * STRIP.cuePadX * u }, measure);
  const cueH = cue.lines.length > 0 ? STRIP.cueH * u : 0;
  const total = STRIP.height * u + (cueH > 0 ? STRIP.cueGap * u + cueH : 0);
  const top = centre.y - total / 2;
  const midY = top + (STRIP.height / 2) * u;
  const left = centre.x - stripW / 2;
  const textOut = outroSpan(ph, 0, 0.28);
  const shapeOut = outroSpan(ph, 0.28, 0.5);

  const pieces: Piece[] = [];
  pieces.push(board("strip", input, ph, { x: centre.x, y: midY }, stripW, STRIP.height * u, STRIP.radius * u, panel, introSpan(ph, 0, 0.4)));
  let x = left + STRIP.padX * u;
  if (name.lines[0]) {
    pieces.push(still(name, "exercise", x, midY + (titleBold.capHeight * name.sizePx) / 2, "baseline-left", ink, introSpan(ph, 0.22, 0.46), textOut, input));
    x += name.width;
  }
  if (hasDivider) {
    const grow = introSpan(ph, 0.36, 0.56);
    const dx = x + STRIP.divider * u;
    pieces.push({ id: "divider", kind: "shape", z: Z.shape, fromMs, toMs, track: { x: [[grow.startMs, dx]], y: [[grow.startMs, midY]], sx: [[grow.startMs, 1]], sy: [[grow.startMs, 0], [grow.startMs + grow.durMs, 1, "outQuint"], [shapeOut.startMs, 1], [shapeOut.startMs + shapeOut.durMs, 0, "in"]] }, path: roundedRectPath(-1.5 * u, -(STRIP.dividerH / 2) * u, 3 * u, STRIP.dividerH * u, 1.5 * u), fill: { colour: mutedText(ink, panel, 0.55, 2) } });
    x += dividerW;
  }
  // The readout and the load sit close together: they fade in (and out) in turn.
  const baseline = midY + (titleBold.capHeight * readout.sizePx) / 2;
  const stat: Piece[] = [];
  const statIn = introSpan(ph, 0.44, 0.76);
  if (readout.lines[0]) {
    stat.push(still(readout, "readout", x, baseline, "baseline-left", accentInk, statIn, textOut, input));
    x += readout.width + (load.lines.length > 0 ? STRIP.loadGap * u : 0);
  }
  if (load.lines[0]) stat.push(still(load, "load", x, readout.lines.length > 0 ? baseline : midY + (body.capHeight * load.sizePx) / 2, "baseline-left", accentInk, statIn, textOut, input));
  pieces.push(...inTurn(stat, statIn, textOut));
  if (cueH > 0) {
    const cueW = cue.width + 2 * STRIP.cuePadX * u;
    const y1 = top + STRIP.height * u + STRIP.cueGap * u;
    pieces.push(slidingStrip("cue-strip", input, left + 18 * u, y1, Math.min(cueW, stripW - 18 * u), cueH, 18 * u, accent, introSpan(ph, 0.58, 0.86), shapeOut));
    pieces.push(still(cue, "cue", left + 18 * u + STRIP.cuePadX * u, y1 + cueH / 2 + (body.capHeight * cue.sizePx) / 2, "baseline-left", contrastText(accent), introSpan(ph, 0.78, 1), textOut, input));
  }
  const out = isRtl([name, cue, load, readout]) ? mirrorPieces(pieces, centre.x, measure) : pieces;
  return { pieces: out, box: restBox(out, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "exercise-set-sets-badge": setsBadge,
  "exercise-set-coach-board": coachBoard,
  "exercise-set-cue-strip": cueStrip,
};

export const exerciseSetProgram: GraphicProgram = {
  family: "exercise-set",
  build: (input) => (VARIANTS[input.variant] ?? setsBadge)(input),
};
