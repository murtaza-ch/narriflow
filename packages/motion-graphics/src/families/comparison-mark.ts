import { type Clip, ellipsePath, type PathCmd, type Piece, polygonPath, type ShapePiece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  capsulePath,
  combine,
  contrastText,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  introSpan,
  lineAnchor,
  mixColour,
  type Move,
  moveTrack,
  mutedText,
  neutralTrack,
  outroSpan,
  panel,
  phases,
  restBox,
  rise,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  softShadow,
  type TextAlign,
  type TextBlock,
  wholeWordBlock,
  wipeClip,
} from "../kit";

/**
 * comparison-mark: two short statements compared through a cross and a check, a cross-out and its
 * replacement, or four focus corners (families.md §49). Every variant keeps the first statement, the
 * second and the verdict; a blank one collapses its row.
 *
 * Marks (discs, strokes, corners) are opaque and never fade: they pop in by scale or draw on through a
 * clip, and collapse in the outro. Text fades in turn, one piece at a time, in and out. Tinted tiles fade
 * in before their text arrives and leave after it has gone, before the card fades (kit/stacking.ts).
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const TIMING = { introMs: 800, outroMs: 300 } as const;
const Z = { card: 0, tile: 1, mark: 2, stroke: 3, text: 4 } as const;
const PAD = 52;
/** The card when every statement is blank. */
const EMPTY_HEIGHT = 120;

type Point = { readonly x: number; readonly y: number };

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly ph: ReturnType<typeof phases>;
  readonly centre: Point;
  readonly panelColour: string;
  readonly ink: string;
  readonly muted: string;
  readonly accent: string;
  readonly secondary: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly textExit: { readonly move: Move; readonly beat: Beat };
  readonly markExit: Beat;
}

function context(input: GraphicBuildInput): Ctx {
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const ink = input.colours.text!;
  const panelColour = input.colours.panel!;
  return {
    input,
    u: input.u,
    ph,
    centre: input.centerPx,
    panelColour,
    ink,
    muted: mutedText(ink, panelColour, 0.36),
    accent: input.colours.accent!,
    secondary: input.colours.secondary!,
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    textExit: { move: combine(sink(10 * input.u), fade()), beat: outroSpan(ph, 0, 0.45) },
    markExit: outroSpan(ph, 0.15, 0.5),
  };
}

const text = (c: Ctx, key: string) => c.input.fields[key]?.text ?? "";

/** A whole-word block of `key`'s text. */
function block(c: Ctx, key: string, face: GraphicFace, size: number, min: number, width: number, lines: number): TextBlock {
  return wholeWordBlock({ text: text(c, key), font: face, sizePx: size * c.u, minSizePx: min * c.u, maxWidth: width, maxLines: lines, lineHeight: 1.16 }, c.input.measure);
}

/** The card: scales in about its centre, opaque by 18% of the intro; leaves last. */
function card(c: Ctx, width: number, height: number): Piece {
  return panel({
    id: "card",
    z: Z.card,
    fromMs: c.input.fromMs,
    toMs: c.input.toMs,
    width,
    height,
    radius: 34 * c.u,
    fill: c.panelColour,
    shadow: softShadow(c.u),
    track: moveTrack(c.centre, { move: { ...fadeScale(0.94), fadeShare: 0.45 }, beat: introSpan(c.ph, 0, 0.4) }, { move: shrink(0.94), beat: outroSpan(c.ph, 0.66, 1) }),
  });
}

/** Text pieces of a block, its first cap top at `top`, aligned between `x1` and `x2`, rising in over `beat` (opacity set by `inTurns`). */
function blockPieces(c: Ctx, textBlock: TextBlock, id: string, x1: number, x2: number, top: number, fill: string, align: TextAlign, beat: Beat): Piece[] {
  return textBlock.lines.map((line, index) => {
    const at = lineAnchor(line, align, x1, x2);
    return blockTextPiece(textBlock, {
      id: `${id}:${index}`,
      z: Z.text,
      fromMs: c.input.fromMs,
      toMs: c.input.toMs,
      text: line.text,
      fill,
      anchor: at.anchor,
      track: moveTrack({ x: at.x, y: top + line.baseline }, { move: rise(14 * c.u), beat }, c.textExit),
      language: c.input.language,
    });
  });
}

/**
 * Every text piece in reading order: each group's pieces fade in one after another over its beat, and in
 * the outro all of them fade out one after another in reverse, so no two are ever partly transparent at once.
 */
function inTurns(c: Ctx, groups: readonly { readonly pieces: readonly Piece[]; readonly beat: Beat }[]): Piece[] {
  const entries = groups.flatMap((group) => {
    const turns = sequentialFades(group.beat, group.beat, group.pieces.length);
    return group.pieces.map((piece, index) => ({ piece, fadeIn: turns[index]!.fadeIn }));
  });
  const outs = sequentialFades(c.textExit.beat, c.textExit.beat, entries.length);
  return entries.map((entry, index) => ({ ...entry.piece, track: { ...entry.piece.track, o: fadeFrames(entry.fadeIn, outs[index]!.fadeOut) } }) as Piece);
}

/** An opaque mark resting at `pivot`, growing from nothing over `beat`, collapsing into `pivot` in the outro. */
function mark(c: Ctx, id: string, z: number, pivot: Point, path: PathCmd[], colour: string, beat: Beat, extra: Partial<ShapePiece> = {}): ShapePiece {
  return {
    id,
    kind: "shape",
    z,
    fromMs: beat.startMs,
    toMs: c.input.toMs,
    track: moveTrack(pivot, { move: { pose: { scale: 0, opacity: 1 }, ease: "outBack", fadeShare: 1 }, beat }, { move: shrinkOpaque(), beat: c.markExit }),
    path,
    fill: { colour },
    ...extra,
  };
}

/**
 * A pen stroke from `a` to `b` (relative to `pivot`), drawn on left to right over `beat` through a clip,
 * then collapsing into `pivot` with its mark. Strokes run left to right, so the wipe follows the pen.
 */
function stroke(c: Ctx, id: string, pivot: Point, a: Point, b: Point, width: number, colour: string, beat: Beat): ShapePiece {
  const half = width / 2;
  const box = { x1: pivot.x + Math.min(a.x, b.x) - half, y1: pivot.y + Math.min(a.y, b.y) - half, x2: pivot.x + Math.max(a.x, b.x) + half, y2: pivot.y + Math.max(a.y, b.y) + half };
  return {
    id,
    kind: "shape",
    z: Z.stroke,
    fromMs: c.input.fromMs,
    toMs: c.input.toMs,
    track: moveTrack(pivot, null, { move: shrinkOpaque(), beat: c.markExit }),
    path: capsulePath(a.x, a.y, b.x, b.y, width),
    fill: { colour },
    clip: wipeClip(box, "left", beat, null, "out"),
  };
}

/** A cross of two strokes `size` across, centred on `pivot`, drawn one after the other over `beat`. */
function cross(c: Ctx, id: string, pivot: Point, size: number, width: number, colour: string, beat: Beat): ShapePiece[] {
  const h = size / 2;
  const first = { startMs: beat.startMs, durMs: beat.durMs * 0.5 };
  const second = { startMs: beat.startMs + beat.durMs * 0.5, durMs: beat.durMs * 0.5 };
  return [stroke(c, `${id}:a`, pivot, { x: -h, y: -h }, { x: h, y: h }, width, colour, first), stroke(c, `${id}:b`, pivot, { x: -h, y: h }, { x: h, y: -h }, width, colour, second)];
}

/** A check `size` across centred on `pivot`: the short stroke down, then the long one up, drawn over `beat`. */
function check(c: Ctx, id: string, pivot: Point, size: number, width: number, colour: string, beat: Beat): ShapePiece[] {
  const s = size;
  const knee = { x: -0.12 * s, y: 0.26 * s };
  const first = { startMs: beat.startMs, durMs: beat.durMs * 0.38 };
  const second = { startMs: beat.startMs + beat.durMs * 0.38, durMs: beat.durMs * 0.62 };
  return [stroke(c, `${id}:a`, pivot, { x: -0.42 * s, y: -0.02 * s }, knee, width, colour, first), stroke(c, `${id}:b`, pivot, knee, { x: 0.44 * s, y: -0.32 * s }, width, colour, second)];
}

/** A plate that fades in over `fadeIn` (before its text arrives) and out over `fadeOut` (after its text has gone). */
function tile(c: Ctx, id: string, at: Point, width: number, height: number, colour: string, fadeIn: Beat, fadeOut: Beat): Piece {
  return {
    ...panel({ id, z: Z.tile, fromMs: c.input.fromMs, toMs: c.input.toMs, width, height, radius: 24 * c.u, fill: colour, track: { x: [[c.input.fromMs, at.x]], y: [[c.input.fromMs, at.y]] } }),
    track: { x: [[c.input.fromMs, at.x]], y: [[c.input.fromMs, at.y]], o: fadeFrames(fadeIn, fadeOut) },
  };
}

// ─── comparison-mark-yes-no-marker-verdict ─────────────────────────────────

/**
 * Two stacked rows on tinted tiles: the first statement, dimmed, beside a disc that receives a cross;
 * the second beside a disc that receives a check. The verdict sits below with a rule that opens outward
 * from its centre. The first row arrives and is crossed, then the second arrives and is checked, then
 * the verdict opens.
 */
const VERDICT = { width: 820, disc: 66, discPad: 26, textGap: 24, padY: 26, size: 40, min: 30, tileGap: 18, verdict: 34, verdictMin: 26, verdictGap: 34, rule: 5, ruleGap: 20, ruleWidth: 120 } as const;

function yesNoMarkerVerdict(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const inner = (VERDICT.width - 2 * PAD) * u;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const disc = VERDICT.disc * u;
  const textWidth = inner - VERDICT.discPad * u - disc - VERDICT.textGap * u - VERDICT.discPad * u;
  const rows = [
    { key: "before", tint: neutralTrack(c.panelColour, c.ink, 0.06), discColour: c.secondary, fill: c.muted, kind: "cross" as const, start: 0.2 },
    { key: "after", tint: mixColour(c.accent, c.panelColour, 0.9), discColour: c.accent, fill: c.ink, kind: "check" as const, start: 0.44 },
  ]
    .map((row) => ({ ...row, block: block(c, row.key, c.title, VERDICT.size, VERDICT.min, textWidth, 2) }))
    .filter((row) => row.block.lines.length > 0)
    .map((row) => ({ ...row, height: Math.max(disc, row.block.height) + 2 * VERDICT.padY * u }));
  const verdict = block(c, "detail", c.body, VERDICT.verdict, VERDICT.verdictMin, inner, 2);
  const rule = verdict.lines.length > 0 ? VERDICT.ruleGap * u + VERDICT.rule * u : 0;
  const tilesHeight = rows.reduce((sum, row) => sum + row.height, 0) + VERDICT.tileGap * u * Math.max(0, rows.length - 1);
  const verdictGap = rows.length > 0 && verdict.lines.length > 0 ? VERDICT.verdictGap * u : 0;
  const contentHeight = Math.max(tilesHeight + verdictGap + verdict.height + rule, rows.length + verdict.lines.length === 0 ? EMPTY_HEIGHT * u : 0);
  const top = centre.y - contentHeight / 2;

  const pieces: Piece[] = [card(c, VERDICT.width * u, contentHeight + 2 * PAD * u)];
  const groups: { pieces: Piece[]; beat: Beat }[] = [];
  const tileOut = outroSpan(c.ph, 0.46, 0.64);
  let y = top;
  for (const row of rows) {
    const mid = y + row.height / 2;
    const rtl = row.block.direction === "rtl";
    const discX = rtl ? right - (VERDICT.discPad * u + disc / 2) : left + VERDICT.discPad * u + disc / 2;
    const x1 = rtl ? left + VERDICT.discPad * u : discX + disc / 2 + VERDICT.textGap * u;
    const x2 = rtl ? discX - disc / 2 - VERDICT.textGap * u : right - VERDICT.discPad * u;
    const s = row.start;
    pieces.push(tile(c, `${row.key}:tile`, { x: centre.x, y: mid }, inner, row.height, row.tint, introSpan(ph, s, s + 0.1), tileOut));
    const pivot = { x: discX, y: mid };
    pieces.push(mark(c, `${row.key}:disc`, Z.mark, pivot, ellipsePath(0, 0, disc / 2), row.discColour, introSpan(ph, s + 0.06, s + 0.22)));
    const markInk = contrastText(row.discColour);
    const draw = introSpan(ph, s + 0.16, s + 0.34);
    pieces.push(...(row.kind === "cross" ? cross(c, `${row.key}:mark`, pivot, disc * 0.4, disc * 0.11, markInk, draw) : check(c, `${row.key}:mark`, pivot, disc * 0.52, disc * 0.11, markInk, draw)));
    const beat = introSpan(ph, s + 0.1, s + 0.3);
    groups.push({ pieces: blockPieces(c, row.block, row.key, x1, x2, mid - row.block.height / 2 + 0.04 * row.block.sizePx, row.fill, "start", beat), beat });
    y += row.height + VERDICT.tileGap * u;
  }
  if (verdict.lines.length > 0) {
    const verdictTop = top + tilesHeight + verdictGap;
    const beat = introSpan(ph, 0.76, 0.96);
    groups.push({ pieces: blockPieces(c, verdict, "verdict", left, right, verdictTop, c.ink, "center", beat), beat });
    // The rule opens outward from its centre under the verdict.
    const ruleY = verdictTop + verdict.height + VERDICT.ruleGap * u + (VERDICT.rule * u) / 2;
    const half = Math.min(inner, VERDICT.ruleWidth * u) / 2;
    const open = introSpan(ph, 0.78, 1);
    const end = open.startMs + open.durMs;
    const clip: Clip = {
      x1: [[open.startMs, centre.x], [end, centre.x - half - 4 * u, "outQuint"]],
      y1: [[open.startMs, ruleY - 4 * u]],
      x2: [[open.startMs, centre.x], [end, centre.x + half + 4 * u, "outQuint"]],
      y2: [[open.startMs, ruleY + 4 * u]],
    };
    pieces.push({ id: "verdict:rule", kind: "shape", z: Z.mark, fromMs: input.fromMs, toMs: input.toMs, track: moveTrack({ x: centre.x, y: ruleY }, null, { move: shrinkOpaque(), beat: c.markExit }), path: capsulePath(-half, 0, half, 0, VERDICT.rule * u), fill: { colour: c.accent }, clip });
  }
  pieces.push(...inTurns(c, groups));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── comparison-mark-cross-out-replacement ─────────────────────────────────

/**
 * The first statement, small and dimmed, is struck by two crossing marker strokes; a short arrow points
 * down to the larger replacement, which rises in underneath; the verdict fades in last.
 */
const CROSSOUT = { width: 780, before: 40, beforeMin: 28, after: 66, afterMin: 40, verdict: 32, verdictMin: 24, gap: 28, arrow: 34, stroke: 9, overhang: 14 } as const;

function crossOutReplacement(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const inner = (CROSSOUT.width - 2 * PAD) * u;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const before = block(c, "before", c.title, CROSSOUT.before, CROSSOUT.beforeMin, inner - 2 * CROSSOUT.overhang * u, 2);
  const after = block(c, "after", c.title, CROSSOUT.after, CROSSOUT.afterMin, inner, 2);
  const verdict = block(c, "detail", c.body, CROSSOUT.verdict, CROSSOUT.verdictMin, inner, 2);
  const hasBefore = before.lines.length > 0;
  const hasAfter = after.lines.length > 0;
  const arrow = hasBefore && hasAfter ? CROSSOUT.arrow * u : 0;
  const gap = CROSSOUT.gap * u;
  const parts = [before.height, arrow, after.height, verdict.height].filter((height) => height > 0);
  const contentHeight = Math.max(parts.reduce((sum, height) => sum + height, 0) + gap * Math.max(0, parts.length - 1), parts.length === 0 ? EMPTY_HEIGHT * u : 0);
  const top = centre.y - contentHeight / 2;
  const pieces: Piece[] = [card(c, CROSSOUT.width * u, contentHeight + 2 * PAD * u)];
  const groups: { pieces: Piece[]; beat: Beat }[] = [];
  let y = top;
  if (hasBefore) {
    const beat = introSpan(ph, 0.2, 0.4);
    groups.push({ pieces: blockPieces(c, before, "before", left, right, y, c.muted, "center", beat), beat });
    // Two crossing strokes over the statement's ink, a little past its ends.
    const pivot = { x: centre.x, y: y + before.height / 2 - 0.06 * before.sizePx };
    const w = before.width / 2 + CROSSOUT.overhang * u;
    const h = before.height / 2;
    const width = CROSSOUT.stroke * u;
    pieces.push(
      stroke(c, "strike:a", pivot, { x: -w, y: -h }, { x: w, y: h }, width, c.secondary, introSpan(ph, 0.4, 0.54)),
      stroke(c, "strike:b", pivot, { x: -w, y: h }, { x: w, y: -h }, width, c.secondary, introSpan(ph, 0.52, 0.66)),
    );
    y += before.height + gap;
  }
  if (arrow > 0) {
    const pivot = { x: centre.x, y: y + arrow / 2 };
    const t = 6 * u;
    const a = arrow / 2;
    // A short downward arrow: shaft and two head strokes, one path (all strokes wound alike, so they union).
    const path = [...capsulePath(0, -a, 0, a, t), ...capsulePath(-a * 0.55, a * 0.4, 0, a, t), ...capsulePath(a * 0.55, a * 0.4, 0, a, t)];
    pieces.push(mark(c, "arrow", Z.mark, pivot, path, c.accent, introSpan(ph, 0.6, 0.76)));
    y += arrow + gap;
  }
  if (hasAfter) {
    const beat = introSpan(ph, 0.64, 0.86);
    groups.push({ pieces: blockPieces(c, after, "after", left, right, y, c.ink, "center", beat), beat });
    y += after.height + gap;
  }
  if (verdict.lines.length > 0) {
    const beat = introSpan(ph, 0.84, 1);
    groups.push({ pieces: blockPieces(c, verdict, "verdict", left, right, y, c.muted, "center", beat), beat });
  }
  pieces.push(...inTurns(c, groups));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── comparison-mark-four-corner-focus ─────────────────────────────────────

/**
 * The second statement, large, framed by four accent corners that spread outward from its centre; the
 * first statement stays small above, after a dot in the comparison colour; the verdict reveals below.
 */
const FOCUS = { width: 780, before: 30, beforeMin: 24, dot: 7, dotGap: 14, after: 60, afterMin: 38, verdict: 32, verdictMin: 24, frameX: 34, frameY: 30, arm: 42, thickness: 8, gap: 30 } as const;

/** An L-shaped corner, its outer corner at (0, 0), arms `arm` long running right and down, `t` thick. */
function cornerPath(arm: number, t: number): PathCmd[] {
  return polygonPath([[0, 0], [arm, 0], [arm, t], [t, t], [t, arm], [0, arm]]);
}

function fourCornerFocus(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const inner = (FOCUS.width - 2 * PAD) * u;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const dot = FOCUS.dot * u;
  const before = block(c, "before", c.body, FOCUS.before, FOCUS.beforeMin, inner - 2 * dot - FOCUS.dotGap * u, 2);
  const frameX = FOCUS.frameX * u;
  const frameY = FOCUS.frameY * u;
  const after = block(c, "after", c.title, FOCUS.after, FOCUS.afterMin, inner - 2 * frameX, 3);
  const verdict = block(c, "detail", c.body, FOCUS.verdict, FOCUS.verdictMin, inner, 2);
  const hasAfter = after.lines.length > 0;
  const frameHeight = hasAfter ? after.height + 2 * frameY : 0;
  const gap = FOCUS.gap * u;
  const parts = [before.height, frameHeight, verdict.height].filter((height) => height > 0);
  const contentHeight = Math.max(parts.reduce((sum, height) => sum + height, 0) + gap * Math.max(0, parts.length - 1), parts.length === 0 ? EMPTY_HEIGHT * u : 0);
  const top = centre.y - contentHeight / 2;
  const pieces: Piece[] = [card(c, FOCUS.width * u, contentHeight + 2 * PAD * u)];
  const groups: { pieces: Piece[]; beat: Beat }[] = [];
  let y = top;
  if (before.lines.length > 0) {
    const beat = introSpan(ph, 0.2, 0.44);
    // The dot leads the first line on its reading side.
    const first = before.lines[0]!;
    const rowWidth = first.width + 2 * dot + FOCUS.dotGap * u;
    const rtl = first.direction === "rtl";
    const dotX = rtl ? centre.x + rowWidth / 2 - dot : centre.x - rowWidth / 2 + dot;
    pieces.push(mark(c, "before:dot", Z.mark, { x: dotX, y: y + (c.body.capHeight * before.sizePx) / 2 }, ellipsePath(0, 0, dot), c.secondary, introSpan(ph, 0.2, 0.34)));
    const shift = (rtl ? -1 : 1) * (dot + FOCUS.dotGap * u / 2);
    const lines = blockPieces(c, before, "before", left, right, y, c.muted, "center", beat);
    // Only the first line moves aside for the dot; later lines stay centred.
    groups.push({ pieces: lines.map((piece, index) => (index === 0 ? { ...piece, track: { ...piece.track, x: piece.track.x!.map(([t, x, e]) => (e ? [t, (x as number) + shift, e] : [t, (x as number) + shift])) } } as Piece : piece)), beat });
    y += before.height + gap;
  }
  if (hasAfter) {
    const frameWidth = Math.max(after.width + 2 * frameX, 260 * u);
    const box = { x1: centre.x - frameWidth / 2, y1: y, x2: centre.x + frameWidth / 2, y2: y + frameHeight };
    const mid = { x: centre.x, y: y + frameHeight / 2 };
    const arm = Math.min(FOCUS.arm * u, frameHeight / 2 - 4 * u);
    const t = FOCUS.thickness * u;
    const spread = introSpan(ph, 0.22, 0.56);
    // Each corner travels outward from the statement's centre, growing as it goes, opaque throughout.
    const corners: { id: string; x: number; y: number; sx: number; sy: number }[] = [
      { id: "tl", x: box.x1, y: box.y1, sx: 1, sy: 1 },
      { id: "tr", x: box.x2, y: box.y1, sx: -1, sy: 1 },
      { id: "br", x: box.x2, y: box.y2, sx: -1, sy: -1 },
      { id: "bl", x: box.x1, y: box.y2, sx: 1, sy: -1 },
    ];
    for (const corner of corners) {
      const path = cornerPath(arm, t).map((command) => (command[0] === "M" || command[0] === "L" ? ([command[0], command[1] * corner.sx, command[2] * corner.sy] as PathCmd) : command));
      const move: Move = { pose: { dx: (mid.x - corner.x) * 0.7, dy: (mid.y - corner.y) * 0.7, scale: 0, opacity: 1 }, ease: "outQuint", fadeShare: 1 };
      pieces.push({ id: `corner:${corner.id}`, kind: "shape", z: Z.mark, fromMs: spread.startMs, toMs: input.toMs, track: moveTrack({ x: corner.x, y: corner.y }, { move, beat: spread }, { move: shrinkOpaque(), beat: c.markExit }), path, fill: { colour: c.accent } });
    }
    // The statement arrives once the corners have settled, so no corner ever passes over drawn copy.
    const beat = introSpan(ph, 0.56, 0.8);
    groups.push({ pieces: blockPieces(c, after, "after", left, right, y + frameY, c.ink, "center", beat), beat });
    y += frameHeight + gap;
  }
  if (verdict.lines.length > 0) {
    const beat = introSpan(ph, 0.78, 0.98);
    groups.push({ pieces: blockPieces(c, verdict, "verdict", left, right, y, c.ink, "center", beat), beat });
  }
  pieces.push(...inTurns(c, groups));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "comparison-mark-yes-no-marker-verdict": yesNoMarkerVerdict,
  "comparison-mark-cross-out-replacement": crossOutReplacement,
  "comparison-mark-four-corner-focus": fourCornerFocus,
};

export const comparisonMarkProgram: GraphicProgram = {
  family: "comparison-mark",
  build: (input) => (VARIANTS[input.variant] ?? yesNoMarkerVerdict)(input),
};
