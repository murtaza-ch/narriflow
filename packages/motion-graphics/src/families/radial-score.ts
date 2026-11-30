import { type ColourFrames, ellipsePath, type Frames, type PathCmd, type Piece, polygonPath, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { ResolvedGraphicField } from "@narriflow/validators";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  arcStates,
  type Beat,
  blockTextPiece,
  capsuleArcPath,
  capsulePath,
  clampRatio,
  combine,
  contrastText,
  countUp,
  easedTimeAt,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  inTurn,
  introSpan,
  lineAnchor,
  mixColour,
  type Move,
  moveTrack,
  mutedText,
  needlePath,
  neutralTrack,
  numberText,
  outroSpan,
  panel,
  phases,
  polar,
  popOpaque,
  restBox,
  ringPath,
  rise,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  slide,
  softShadow,
  type TextAlign,
  type TextBlock,
  textBlock,
  wedgeSpans,
} from "../kit";

/**
 * radial-score: single or paired 0..100 scores on rings, wedges or discrete dial marks (families.md
 * §21). The primary score is clamped to 0..100. A comparison score, when the layout has one large
 * dial, becomes a reference mark on that dial (a tick, a ringed dot, a pointer, a ghost stop) plus a
 * small legend row under the dial; the dual layouts (nested targets, twin arcs) give it a ring of its
 * own. A comparison label shows even when its value is blank; a comparison value without a label
 * gets a neutral caption. Both comparison slots blank: the reference collapses.
 *
 * Every dial piece is opaque and never fades: tracks pop in by scale, arcs draw on through bounded
 * precomputed states (`arcStates`, ≤ 24 each) synchronised with the score's count-up, and in the
 * outro the dial collapses into its centre while the text sinks and fades, then the card goes. The
 * card is the only fading container, opaque before any text lands on it (kit/stacking.ts).
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const TIMING = { introMs: 800, outroMs: 300 } as const;
const Z = { card: 0, track: 1, fill: 2, mark: 3, needle: 4, text: 5 } as const;
/** The dial draws on and the score counts up over this share of the intro. */
const SWEEP = { start: 0.36, end: 1 } as const;
const LABEL = { size: 36, min: 28 } as const;
const DETAIL = { size: 30, min: 24, lines: 2, lineHeight: 1.2 } as const;
const ROW = { size: 28, min: 22, swatch: 9, gap: 14, valueGap: 14, valueMax: 220 } as const;
const PRIMARY_CAPTION = "Score 1";
const COMPARISON_CAPTION = "Score 2";
const REFERENCE_CAPTION = "Comparison";

type Point = { readonly x: number; readonly y: number };

/** A field's text and number; a blank field has neither. */
const field = (input: GraphicBuildInput, key: string): ResolvedGraphicField => input.fields[key] ?? { kind: "text", text: "", number: null };

/**
 * A score field clamped to 0..100, so the readout and its count-up print the value the geometry
 * draws. An in-range score keeps its text exactly as typed; an out-of-range one is reprinted at the
 * bound with its own prefix, suffix, decimals and grouping. A blank or non-numeric field is unchanged.
 */
function scoreField(raw: ResolvedGraphicField): ResolvedGraphicField {
  const parsed = raw.number;
  if (!parsed) return raw;
  const value = Math.min(100, Math.max(0, parsed.value));
  if (value === parsed.value) return raw;
  const number = { ...parsed, value };
  return { ...raw, text: numberText(number, value), number };
}
const filled = (text: string) => text.trim() !== "";

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly ph: ReturnType<typeof phases>;
  readonly centre: Point;
  readonly panelColour: string;
  readonly ink: string;
  readonly accent: string;
  /** The comparison series: the accent pulled towards the text colour. */
  readonly secondary: string;
  /** An empty track on the panel. */
  readonly idle: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly value: ResolvedGraphicField;
  readonly ratio: number;
  readonly cmp: {
    readonly value: ResolvedGraphicField;
    readonly ratio: number;
    readonly label: string;
    /** Either comparison slot is filled: the reference shows. */
    readonly shown: boolean;
    /** The comparison value parses: it draws geometry. */
    readonly measured: boolean;
  };
  readonly sweep: Beat;
  readonly textExit: { readonly move: Move; readonly beat: Beat };
  readonly dialExit: Beat;
}

function context(input: GraphicBuildInput): Ctx {
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  const panelColour = input.colours.panel!;
  const value = scoreField(field(input, "value"));
  const cmpValue = scoreField(field(input, "comparisonValue"));
  const cmpLabel = field(input, "comparisonLabel").text;
  return {
    input,
    u: input.u,
    ph,
    centre: input.centerPx,
    panelColour,
    ink,
    accent,
    secondary: mixColour(accent, ink, 0.5),
    idle: neutralTrack(panelColour, ink, 0.1),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    value,
    ratio: clampRatio(value.number?.value, 100),
    cmp: {
      value: cmpValue,
      ratio: clampRatio(cmpValue.number?.value, 100),
      label: cmpLabel,
      shown: filled(cmpLabel) || filled(cmpValue.text),
      measured: cmpValue.number !== null,
    },
    sweep: introSpan(ph, SWEEP.start, SWEEP.end),
    textExit: { move: combine(sink(10 * input.u), fade()), beat: outroSpan(ph, 0, 0.45) },
    dialExit: outroSpan(ph, 0, 0.45),
  };
}

// ─── Shared pieces ──────────────────────────────────────────────────────────

/** The card: scales in about its centre, opaque by 18% of the intro; leaves after everything on it. */
function card(c: Ctx, width: number, height: number, at: Point = c.centre, radius = 36): Piece {
  return panel({
    id: "card",
    z: Z.card,
    fromMs: c.input.fromMs,
    toMs: c.input.toMs,
    width: width * c.u,
    height,
    radius: radius * c.u,
    fill: c.panelColour,
    shadow: softShadow(c.u),
    track: moveTrack(at, { move: { ...fadeScale(0.94), fadeShare: 0.45 }, beat: introSpan(c.ph, 0, 0.4) }, { move: shrink(0.94), beat: outroSpan(c.ph, 0.45, 1) }),
  });
}

/** A dial piece's track: resting at `pivot`, entering with `enter`, collapsing into the pivot in the outro (opaque throughout). */
function dialTrack(c: Ctx, pivot: Point, enter: { readonly move: Move; readonly beat: Beat } | null): Track {
  return moveTrack(pivot, enter, { move: shrinkOpaque(), beat: c.dialExit });
}

/** A dial shape drawn about `pivot` (its path in coordinates relative to the pivot). */
function dialShape(c: Ctx, id: string, z: number, pivot: Point, path: PathCmd[], colour: string, enter: { readonly move: Move; readonly beat: Beat } | null, extra: Partial<Track> = {}): ShapePiece {
  return { id, kind: "shape", z, fromMs: c.input.fromMs, toMs: c.input.toMs, track: { ...dialTrack(c, pivot, enter), ...extra }, path, fill: { colour } };
}

/**
 * An arc drawn on from `startDeg` towards `startDeg + spanDeg × ratio` in bounded states, round
 * capped, each state its own piece; nothing for a zero ratio.
 */
function arcSweep(c: Ctx, id: string, pivot: Point, outer: number, inner: number, startDeg: number, spanDeg: number, ratio: number, beat: Beat, colour: string, maxStates = 24): ShapePiece[] {
  if (ratio <= 0) return [];
  const states = arcStates({ startMs: beat.startMs, durMs: beat.durMs, endMs: c.input.toMs, maxStates });
  const track = dialTrack(c, pivot, null);
  return states.map((state, index) => ({
    id: `${id}:${index}`,
    kind: "shape",
    z: Z.fill,
    fromMs: state.fromMs,
    toMs: state.toMs,
    track,
    path: capsuleArcPath(0, 0, outer, inner, startDeg, startDeg + spanDeg * ratio * state.progress),
    fill: { colour },
  }));
}

/** A small mark drawn around its own centre `at` (relative points from the dial's pivot), popping in about that centre. */
function markPiece(c: Ctx, id: string, pivot: Point, at: Point, path: PathCmd[], colour: string, beat: Beat): ShapePiece {
  return dialShape(c, id, Z.mark, { x: pivot.x + at.x, y: pivot.y + at.y }, path, colour, { move: popOpaque(), beat });
}

/** A pointer triangle outside a dial at `deg`, its tip `gap` beyond `radius`, pointing at the centre. */
function pointerMark(c: Ctx, id: string, pivot: Point, radius: number, deg: number, colour: string, beat: Beat): ShapePiece {
  const { u } = c;
  const tip = polar(0, 0, radius + 8 * u, deg);
  const back = radius + 34 * u;
  const left = polar(0, 0, back, deg - (13 * u * 180) / (Math.PI * back));
  const right = polar(0, 0, back, deg + (13 * u * 180) / (Math.PI * back));
  const at = { x: (tip.x + left.x + right.x) / 3, y: (tip.y + left.y + right.y) / 3 };
  // Clockwise on screen: tip, then the corner clockwise of it, then the other.
  const points: [number, number][] = [[tip.x - at.x, tip.y - at.y], [right.x - at.x, right.y - at.y], [left.x - at.x, left.y - at.y]];
  return markPiece(c, id, pivot, at, polygonPath(points), colour, beat);
}

/** The text pieces of a block whose first cap top is at `top`, aligned between `x1` and `x2`, rising in line by line. */
function lines(c: Ctx, block: TextBlock, id: string, x1: number, x2: number, top: number, fill: string, start: number, align: TextAlign = "center", enter: Move = rise(14 * c.u)): Piece[] {
  const from = Math.min(start, 0.8);
  const beat = introSpan(c.ph, from, Math.min(from + 0.3, 1));
  // Lines of one block fade one after another (their ink boxes may overlap); they move together.
  const fades = sequentialFades(beat, c.textExit.beat, block.lines.length);
  return block.lines.map((line, index) => {
    const at = lineAnchor(line, align, x1, x2);
    return blockTextPiece(block, {
      id: `${id}:${index}`,
      z: Z.text,
      fromMs: c.input.fromMs,
      toMs: c.input.toMs,
      text: line.text,
      fill,
      anchor: at.anchor,
      track: { ...moveTrack({ x: at.x, y: top + line.baseline }, { move: enter, beat }, c.textExit), o: fadeFrames(fades[index]!.fadeIn, fades[index]!.fadeOut) },
      language: c.input.language,
    });
  });
}

/**
 * Stacked text blocks (a label over its context) whose lines may sit close: every line of the group
 * fades in turn over one beat from `start`, and out in reverse, so no two are partly transparent at once.
 */
function inSequence(c: Ctx, start: number, groups: readonly Piece[][]): Piece[] {
  const from = Math.min(start, 0.8);
  return inTurn(groups.flat(), introSpan(c.ph, from, Math.min(from + 0.34, 1)), c.textExit.beat);
}

/** A score that counts up over `count` while it rises in; a cut score shows as cut (a count would print digits nobody typed). */
function scorePieces(c: Ctx, id: string, block: TextBlock, value: ResolvedGraphicField, at: Point, anchor: "baseline-center" | "baseline-left", count: Beat, enterStart: number, fill: string, enter: Move = rise(16 * c.u)): Piece[] {
  const line = block.lines[0];
  if (!line) return [];
  const { input } = c;
  const states = countUp(value.text, block.truncated ? null : value.number, { startMs: count.startMs, durMs: count.durMs, endMs: input.toMs });
  const track = moveTrack(at, { move: enter, beat: introSpan(c.ph, enterStart, Math.min(enterStart + 0.28, 1)) }, c.textExit);
  return states.map((state, index) => blockTextPiece(block, {
    id: `${id}:${index}`,
    z: Z.text,
    fromMs: index === 0 ? input.fromMs : state.fromMs,
    toMs: state.toMs,
    text: index === states.length - 1 && block.truncated ? line.text : state.text,
    fill,
    anchor,
    track,
    language: input.language,
  }));
}

/** The label and context blocks most layouts set under their dial. */
function labelBlocks(c: Ctx, width: number, label: { size: number; min: number; face?: GraphicFace } = LABEL): { label: TextBlock; detail: TextBlock } {
  const { input } = c;
  return {
    label: textBlock({ text: field(input, "label").text, font: label.face ?? c.bodyBold, sizePx: label.size * c.u, minSizePx: label.min * c.u, maxWidth: width }, input.measure),
    detail: textBlock(
      { text: field(input, "detail").text, font: c.body, sizePx: DETAIL.size * c.u, minSizePx: DETAIL.min * c.u, maxWidth: width, maxLines: DETAIL.lines, lineHeight: DETAIL.lineHeight },
      input.measure,
    ),
  };
}

interface Row {
  readonly height: number;
  /** The row's pieces once its top and horizontal span are known. */
  place(top: number, x1: number, x2: number, align: "center" | "start", start: number): Piece[];
}

/**
 * The comparison legend: a swatch in the comparison colour, its label (a neutral caption when only a
 * value is given) and its value. Height 0 and no pieces when both slots are blank. Right-to-left
 * labels lay the row out from the right.
 */
function referenceRow(c: Ctx, maxWidth: number): Row {
  const { input, u } = c;
  if (!c.cmp.shown) return { height: 0, place: () => [] };
  const valueBlock = textBlock({ text: c.cmp.value.text, font: c.bodyBold, sizePx: ROW.size * u, minSizePx: ROW.min * u, maxWidth: ROW.valueMax * u }, input.measure);
  const swatch = 2 * ROW.swatch * u;
  const valueRoom = valueBlock.width > 0 ? valueBlock.width + ROW.valueGap * u : 0;
  const labelText = filled(c.cmp.label) ? c.cmp.label : REFERENCE_CAPTION;
  const labelBlock = textBlock({ text: labelText, font: c.body, sizePx: ROW.size * u, minSizePx: ROW.min * u, maxWidth: Math.max(40 * u, maxWidth - swatch - ROW.gap * u - valueRoom) }, input.measure);
  const cap = c.body.capHeight * labelBlock.sizePx;
  const height = cap + 0.24 * labelBlock.sizePx;
  return {
    height,
    place(top, x1, x2, align, start) {
      const width = swatch + ROW.gap * u + labelBlock.width + valueRoom;
      const rtl = labelBlock.direction === "rtl";
      const left = align === "center" ? (x1 + x2) / 2 - width / 2 : rtl ? x2 - width : x1;
      const baseline = top + cap;
      // Reading order swatch, label, value; laid out from the right for a right-to-left label.
      const parts = [{ key: "swatch", width: swatch }, { key: "label", width: labelBlock.width }, ...(valueRoom > 0 ? [{ key: "value", width: valueBlock.width }] : [])];
      const visual = rtl ? [...parts].reverse() : parts;
      const xs: Record<string, number> = {};
      let x = left;
      visual.forEach((part, index) => {
        xs[part.key] = x;
        const next = visual[index + 1];
        if (next) x += part.width + (part.key === "swatch" || next.key === "swatch" ? ROW.gap : ROW.valueGap) * u;
      });
      const beat = introSpan(c.ph, start, Math.min(start + 0.3, 1));
      const enter = rise(10 * u);
      const pieces: Piece[] = [
        dialShape(c, "ref:swatch", Z.text, { x: xs.swatch! + swatch / 2, y: baseline - cap / 2 }, ellipsePath(0, 0, ROW.swatch * u), c.secondary, { move: popOpaque(), beat }),
      ];
      const texts: Piece[] = [];
      const text = (id: string, block: TextBlock, at: number, fill: string) => {
        const line = block.lines[0];
        if (!line) return;
        texts.push(blockTextPiece(block, { id, z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill, anchor: "baseline-left", track: moveTrack({ x: at, y: baseline }, { move: enter, beat }, c.textExit), language: input.language }));
      };
      text("ref:label", labelBlock, xs.label!, mutedText(c.ink, c.panelColour, 0.32));
      text("ref:value", valueBlock, xs.value!, c.ink);
      // Label and value sit close: they fade in turn, never both partly transparent.
      return [...pieces, ...inTurn(texts, beat, c.textExit.beat)];
    },
  };
}

/** Stacks heights with gaps, skipping empty rows: the top of each row and the total. */
function stack(rows: readonly { readonly height: number; readonly gap: number }[]): { tops: number[]; height: number } {
  const tops: number[] = [];
  let y = 0;
  let any = false;
  for (const row of rows) {
    if (row.height > 0 && any) y += row.gap;
    tops.push(y);
    if (row.height > 0) {
      y += row.height;
      any = true;
    }
  }
  return { tops, height: y };
}

/** The lit marks of a discrete dial: at least one for any score above zero. */
const litCount = (ratio: number, count: number) => (ratio > 0 ? Math.max(1, Math.min(count, Math.round(ratio * count))) : 0);

/**
 * Colour frames lighting a mark by `at`: idle until a moment before, fully lit at `at` (never later
 * than the intro's end), so the colour holds still through the reading hold.
 */
const lightAt = (c: Ctx, at: number, idle: string, lit: string): ColourFrames => {
  const end = Math.min(at, c.ph.introEnd);
  const start = Math.max(c.input.fromMs, end - Math.min(90, c.sweep.durMs * 0.2));
  return [[c.input.fromMs, idle], [start, idle], [end, lit, "out"]];
};

// ─── radial-score-goal-checkpoint ──────────────────────────────────────────

/**
 * A compact goal card: a small ring with a goal flag on the left, the label, large score, a thin
 * divider and the context on the right. The arc and the number advance together; a comparison is a
 * tick across the ring and a legend row under the context.
 */
const GOAL = { width: 780, pad: 46, ring: 100, band: 24, gap: 44, score: 150, scoreMin: 64, label: 30, labelMin: 24, dividerGap: 20, divider: 4 } as const;

function goalCheckpoint(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const left = centre.x - (GOAL.width / 2 - GOAL.pad) * u;
  const right = centre.x + (GOAL.width / 2 - GOAL.pad) * u;
  const ringDiameter = 2 * GOAL.ring * u;
  const x1 = left + ringDiameter + GOAL.gap * u;
  const width = right - x1;
  const label = textBlock({ text: field(input, "label").text, font: c.bodyBold, sizePx: GOAL.label * u, minSizePx: GOAL.labelMin * u, maxWidth: width }, measure);
  const score = textBlock({ text: c.value.text, font: c.title, sizePx: GOAL.score * u, minSizePx: GOAL.scoreMin * u, maxWidth: width }, measure);
  const { detail } = labelBlocks(c, width);
  const row = referenceRow(c, width);
  const hasDivider = detail.height > 0 || row.height > 0;
  const divider = hasDivider ? GOAL.divider * u : 0;
  const rows = stack([
    { height: label.height, gap: 0 },
    { height: score.height, gap: 24 * u },
    { height: divider, gap: GOAL.dividerGap * u },
    { height: detail.height, gap: GOAL.dividerGap * u },
    { height: row.height, gap: 16 * u },
  ]);
  const contentHeight = Math.max(ringDiameter, rows.height);
  const cardHeight = contentHeight + 2 * GOAL.pad * u;
  const columnTop = centre.y - rows.height / 2;
  // With every column slot blank the card closes around the ring.
  const alone = rows.height === 0;
  const pivot = { x: alone ? centre.x : left + GOAL.ring * u, y: centre.y };
  const outer = GOAL.ring * u;
  const inner = outer - GOAL.band * u;

  const pieces: Piece[] = [card(c, alone ? 2 * (GOAL.ring + GOAL.pad) : GOAL.width, cardHeight)];
  pieces.push(dialShape(c, "track", Z.track, pivot, ringPath(0, 0, outer, inner), c.idle, { move: popOpaque(), beat: introSpan(ph, 0.14, 0.5) }));
  pieces.push(...arcSweep(c, "arc", pivot, outer, inner, 270, 360, c.ratio, c.sweep, c.accent));
  // The goal flag inside the ring: pole and pennant pop together about the ring's centre.
  const flagPop = { move: popOpaque(), beat: introSpan(ph, 0.3, 0.62) };
  pieces.push(dialShape(c, "flag:pole", Z.mark, pivot, capsulePath(-14 * u, -30 * u, -14 * u, 32 * u, 8 * u), c.ink, flagPop));
  pieces.push(dialShape(c, "flag:pennant", Z.mark, pivot, polygonPath([[-12 * u, -32 * u], [28 * u, -19 * u], [-12 * u, -5 * u]]), c.accent, flagPop));
  if (c.cmp.measured && c.cmp.ratio > 0) {
    const deg = 270 + 360 * c.cmp.ratio;
    const a = polar(0, 0, inner - 8 * u, deg);
    const b = polar(0, 0, outer + 8 * u, deg);
    const at = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    pieces.push(markPiece(c, "ref:tick", pivot, at, capsulePath(a.x - at.x, a.y - at.y, b.x - at.x, b.y - at.y, 7 * u), c.secondary, introSpan(ph, 0.82, 1)));
  }

  // The label drops in from above, away from the rising score.
  pieces.push(...lines(c, label, "label", x1, right, columnTop + rows.tops[0]!, mutedText(c.ink, c.panelColour, 0.3), 0.26, "start", slide(0, -10 * u)));
  const scoreLine = score.lines[0];
  if (scoreLine) {
    const at = lineAnchor(scoreLine, "start", x1, right);
    pieces.push(...scorePieces(c, "score", score, c.value, { x: at.x, y: columnTop + rows.tops[1]! + scoreLine.baseline }, "baseline-left", c.sweep, 0.32, c.ink));
  }
  if (hasDivider) {
    const y = columnTop + rows.tops[2]! + divider / 2;
    pieces.push(dialShape(c, "divider", Z.mark, { x: (x1 + right) / 2, y }, capsulePath(-width / 2, 0, width / 2, 0, divider), c.idle, { move: popOpaque(), beat: introSpan(ph, 0.5, 0.8) }));
  }
  pieces.push(...lines(c, detail, "detail", x1, right, columnTop + rows.tops[3]!, mutedText(c.ink, c.panelColour, 0.36), 0.62, "start"));
  pieces.push(...row.place(columnTop + rows.tops[4]!, x1, right, "start", 0.7));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── radial-score-halo-percentage ──────────────────────────────────────────

/**
 * One broad arc sweeps around a central score; the caption rises beneath the completed ring. A
 * comparison draws a thin reference ring inside the broad one and a legend row under the caption.
 */
const HALO = { width: 620, padTop: 52, padBottom: 54, padX: 52, outer: 196, band: 40, refGap: 12, refBand: 10, score: 150, scoreMin: 52, scoreInset: 26, labelGap: 38 } as const;

function haloPercentage(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const innerWidth = (HALO.width - 2 * HALO.padX) * u;
  const outer = HALO.outer * u;
  const inner = outer - HALO.band * u;
  const refOuter = inner - HALO.refGap * u;
  const refInner = refOuter - HALO.refBand * u;
  const hole = c.cmp.shown ? refInner : inner;
  const score = textBlock({ text: c.value.text, font: c.title, sizePx: HALO.score * u, minSizePx: HALO.scoreMin * u, maxWidth: 2 * (hole - HALO.scoreInset * u) }, measure);
  const { label, detail } = labelBlocks(c, innerWidth);
  const row = referenceRow(c, innerWidth);
  const rows = stack([
    { height: 2 * outer, gap: 0 },
    { height: label.height, gap: HALO.labelGap * u },
    { height: detail.height, gap: (label.height > 0 ? 10 : HALO.labelGap) * u },
    { height: row.height, gap: 22 * u },
  ]);
  const cardHeight = rows.height + (HALO.padTop + HALO.padBottom) * u;
  const top = centre.y - cardHeight / 2 + HALO.padTop * u;
  const pivot = { x: centre.x, y: top + outer };
  const x1 = centre.x - innerWidth / 2;
  const x2 = centre.x + innerWidth / 2;

  const pieces: Piece[] = [card(c, HALO.width, cardHeight)];
  pieces.push(dialShape(c, "track", Z.track, pivot, ringPath(0, 0, outer, inner), c.idle, { move: popOpaque(), beat: introSpan(ph, 0.12, 0.48) }));
  pieces.push(...arcSweep(c, "arc", pivot, outer, inner, 270, 360, c.ratio, c.sweep, c.accent));
  if (c.cmp.shown) {
    pieces.push(dialShape(c, "ref:track", Z.track, pivot, ringPath(0, 0, refOuter, refInner), c.idle, { move: popOpaque(), beat: introSpan(ph, 0.2, 0.54) }));
    if (c.cmp.measured) pieces.push(...arcSweep(c, "ref:arc", pivot, refOuter, refInner, 270, 360, c.cmp.ratio, introSpan(ph, SWEEP.start + 0.1, 1), c.secondary, 18));
  }
  const scoreLine = score.lines[0];
  if (scoreLine) {
    const cap = c.title.capHeight * score.sizePx;
    pieces.push(...scorePieces(c, "score", score, c.value, { x: pivot.x, y: pivot.y + cap / 2 }, "baseline-center", c.sweep, 0.3, c.ink, fadeScale(0.9)));
  }
  pieces.push(...inSequence(c, 0.6, [
    lines(c, label, "label", x1, x2, top + rows.tops[1]!, c.ink, 0.6),
    lines(c, detail, "detail", x1, x2, top + rows.tops[2]!, mutedText(c.ink, c.panelColour, 0.36), 0.6),
  ]));
  pieces.push(...row.place(top + rows.tops[3]!, x1, x2, "center", 0.74));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── radial-score-twelve-dot-score ─────────────────────────────────────────

/**
 * Twelve discrete dots appear around the score, then light in order with the count instead of a
 * continuous arc. A comparison rings the dot it reaches and adds the legend row.
 */
const DOTS = { width: 620, padTop: 56, padBottom: 54, padX: 52, count: 12, radius: 186, dot: 25, score: 140, scoreMin: 52, scoreInset: 30, labelGap: 40, refRing: 9, refBand: 5 } as const;

function twelveDotScore(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const innerWidth = (DOTS.width - 2 * DOTS.padX) * u;
  const ringRadius = DOTS.radius * u;
  const dot = DOTS.dot * u;
  const reach = ringRadius + dot;
  const score = textBlock({ text: c.value.text, font: c.title, sizePx: DOTS.score * u, minSizePx: DOTS.scoreMin * u, maxWidth: 2 * (ringRadius - dot - DOTS.scoreInset * u) }, measure);
  const { label, detail } = labelBlocks(c, innerWidth);
  const row = referenceRow(c, innerWidth);
  const rows = stack([
    { height: 2 * reach, gap: 0 },
    { height: label.height, gap: DOTS.labelGap * u },
    { height: detail.height, gap: (label.height > 0 ? 10 : DOTS.labelGap) * u },
    { height: row.height, gap: 22 * u },
  ]);
  const cardHeight = rows.height + (DOTS.padTop + DOTS.padBottom) * u;
  const top = centre.y - cardHeight / 2 + DOTS.padTop * u;
  const pivot = { x: centre.x, y: top + reach };
  const x1 = centre.x - innerWidth / 2;
  const x2 = centre.x + innerWidth / 2;

  const pieces: Piece[] = [card(c, DOTS.width, cardHeight)];
  const lit = litCount(c.ratio, DOTS.count);
  const reference = c.cmp.measured ? litCount(c.cmp.ratio, DOTS.count) - 1 : -1;
  for (let index = 0; index < DOTS.count; index++) {
    const at = polar(0, 0, ringRadius, 270 + (360 * index) / DOTS.count);
    const where = { x: pivot.x + at.x, y: pivot.y + at.y };
    // Each dot pops in clockwise from the top, then lights when the count passes its share.
    const appear = { move: popOpaque(), beat: introSpan(ph, 0.1 + 0.02 * index, 0.34 + 0.02 * index) };
    const colour = index < lit ? lightAt(c, easedTimeAt((index + 1) / lit, c.sweep.startMs, c.sweep.durMs), c.idle, c.accent) : undefined;
    pieces.push(dialShape(c, `dot:${index}`, Z.track, where, ellipsePath(0, 0, dot), c.idle, appear, colour ? { colour } : {}));
    if (index === reference) {
      pieces.push(dialShape(c, "ref:ring", Z.mark, where, ringPath(0, 0, dot + (DOTS.refRing + DOTS.refBand) * u, dot + DOTS.refRing * u), c.secondary, { move: popOpaque(), beat: introSpan(ph, 0.82, 1) }));
    }
  }
  const scoreLine = score.lines[0];
  if (scoreLine) {
    const cap = c.title.capHeight * score.sizePx;
    pieces.push(...scorePieces(c, "score", score, c.value, { x: pivot.x, y: pivot.y + cap / 2 }, "baseline-center", c.sweep, 0.3, c.ink));
  }
  pieces.push(...inSequence(c, 0.5, [
    lines(c, label, "label", x1, x2, top + rows.tops[1]!, c.ink, 0.5),
    lines(c, detail, "detail", x1, x2, top + rows.tops[2]!, mutedText(c.ink, c.panelColour, 0.36), 0.5),
  ]));
  pieces.push(...row.place(top + rows.tops[3]!, x1, x2, "center", 0.7));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── radial-score-wedge-wheel ──────────────────────────────────────────────

/**
 * Ten separated wedges spin in and settle into a ring, then their active fill switches on clockwise
 * around the score. A comparison is a pointer outside the wheel and the legend row.
 */
const WEDGES = { width: 620, padTop: 26, padBottom: 54, padX: 52, count: 10, outer: 204, inner: 138, gapDeg: 4.5, spinDeg: -36, pointerRoom: 36, score: 132, scoreMin: 48, scoreInset: 22, labelGap: 10 } as const;

function wedgeWheel(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const innerWidth = (WEDGES.width - 2 * WEDGES.padX) * u;
  const outer = WEDGES.outer * u;
  const inner = WEDGES.inner * u;
  // Room for the comparison pointer outside the wheel, all round.
  const reach = outer + WEDGES.pointerRoom * u;
  const score = textBlock({ text: c.value.text, font: c.title, sizePx: WEDGES.score * u, minSizePx: WEDGES.scoreMin * u, maxWidth: 2 * (inner - WEDGES.scoreInset * u) }, measure);
  const { label, detail } = labelBlocks(c, innerWidth);
  const row = referenceRow(c, innerWidth);
  const rows = stack([
    { height: 2 * reach, gap: 0 },
    { height: label.height, gap: WEDGES.labelGap * u },
    { height: detail.height, gap: 10 * u },
    { height: row.height, gap: 22 * u },
  ]);
  const cardHeight = rows.height + (WEDGES.padTop + WEDGES.padBottom) * u;
  const top = centre.y - cardHeight / 2 + WEDGES.padTop * u;
  const pivot = { x: centre.x, y: top + reach };
  const x1 = centre.x - innerWidth / 2;
  const x2 = centre.x + innerWidth / 2;

  const pieces: Piece[] = [card(c, WEDGES.width, cardHeight)];
  const gap = WEDGES.gapDeg;
  const spans = wedgeSpans(WEDGES.count, 270 + gap / 2, 630 - gap / 2, gap);
  const lit = litCount(c.ratio, WEDGES.count);
  spans.forEach((span, index) => {
    const beat = introSpan(ph, 0.08 + 0.026 * index, 0.4 + 0.026 * index);
    const colour = index < lit ? lightAt(c, easedTimeAt((index + 1) / lit, c.sweep.startMs, c.sweep.durMs), c.idle, c.accent) : undefined;
    // Each wedge grows out of the centre while turning a little, overshooting once into place.
    const rz: Frames = [[beat.startMs, WEDGES.spinDeg], [beat.startMs + beat.durMs, 0, "outBack"]];
    pieces.push(dialShape(c, `wedge:${index}`, Z.track, pivot, roundedWedgePath(outer, inner, span.startDeg, span.endDeg), c.idle, { move: popOpaque(), beat }, { rz, ...(colour ? { colour } : {}) }));
  });
  if (c.cmp.measured && c.cmp.ratio > 0) pieces.push(pointerMark(c, "ref:pointer", pivot, outer, 270 + 360 * c.cmp.ratio, c.secondary, introSpan(ph, 0.82, 1)));
  const scoreLine = score.lines[0];
  if (scoreLine) {
    const cap = c.title.capHeight * score.sizePx;
    pieces.push(...scorePieces(c, "score", score, c.value, { x: pivot.x, y: pivot.y + cap / 2 }, "baseline-center", c.sweep, 0.44, c.ink, fadeScale(0.9)));
  }
  pieces.push(...inSequence(c, 0.5, [
    lines(c, label, "label", x1, x2, top + rows.tops[1]!, c.ink, 0.5),
    lines(c, detail, "detail", x1, x2, top + rows.tops[2]!, mutedText(c.ink, c.panelColour, 0.36), 0.5),
  ]));
  pieces.push(...row.place(top + rows.tops[3]!, x1, x2, "center", 0.7));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** A wedge of an annulus with softly rounded corners: the band between `inner` and `outer` from `startDeg` to `endDeg`. */
function roundedWedgePath(outer: number, inner: number, startDeg: number, endDeg: number): PathCmd[] {
  // Corners rounded by insetting the arcs a few degrees and bridging with short curves.
  const r = (outer - inner) * 0.12;
  const insetOuter = (r / outer) * (180 / Math.PI);
  const insetInner = (r / inner) * (180 / Math.PI);
  const p = (radius: number, deg: number) => polar(0, 0, radius, deg);
  const outerArc = arcBetween(outer, startDeg + insetOuter, endDeg - insetOuter);
  const innerArc = arcBetween(inner, endDeg - insetInner, startDeg + insetInner);
  const c1 = p(outer, endDeg);
  const e1 = p(outer - r, endDeg);
  const c2 = p(inner, endDeg);
  const e2 = p(inner, endDeg - insetInner);
  const c3 = p(inner, startDeg);
  const e3 = p(inner + r, startDeg);
  const c4 = p(outer, startDeg);
  const e4 = p(outer, startDeg + insetOuter);
  const s2 = p(inner + r, endDeg);
  const s4 = p(outer - r, startDeg);
  return [
    ...outerArc,
    ["C", c1.x, c1.y, c1.x, c1.y, e1.x, e1.y],
    ["L", s2.x, s2.y],
    ["C", c2.x, c2.y, c2.x, c2.y, e2.x, e2.y],
    ...innerArc.slice(1),
    ["C", c3.x, c3.y, c3.x, c3.y, e3.x, e3.y],
    ["L", s4.x, s4.y],
    ["C", c4.x, c4.y, c4.x, c4.y, e4.x, e4.y],
    ["Z"],
  ];
}

function arcBetween(radius: number, fromDeg: number, toDeg: number): PathCmd[] {
  const sweep = toDeg - fromDeg;
  const segments = Math.max(1, Math.ceil(Math.abs(sweep) / 45));
  const step = ((sweep / segments) * Math.PI) / 180;
  const handle = (4 / 3) * Math.tan(step / 4);
  const out: PathCmd[] = [];
  let angle = (fromDeg * Math.PI) / 180;
  out.push(["M", radius * Math.cos(angle), radius * Math.sin(angle)]);
  for (let index = 0; index < segments; index++) {
    const next = angle + step;
    out.push([
      "C",
      radius * (Math.cos(angle) - handle * Math.sin(angle)),
      radius * (Math.sin(angle) + handle * Math.cos(angle)),
      radius * (Math.cos(next) + handle * Math.sin(next)),
      radius * (Math.sin(next) - handle * Math.cos(next)),
      radius * Math.cos(next),
      radius * Math.sin(next),
    ]);
    angle = next;
  }
  return out;
}

// ─── radial-score-verdict-needle ───────────────────────────────────────────

/**
 * Five semicircular zones, a tonal ramp from the track to the accent, fan out left to right before a
 * slim needle swings to the score with one restrained overshoot. The score sits under the pivot with
 * the label and context below it; a comparison is a pointer outside the arc and the legend row.
 */
const VERDICT = { width: 660, padTop: 30, padBottom: 54, padX: 52, outer: 236, inner: 164, zones: 5, gapDeg: 2.4, hub: 16, needleBase: 16, needleInset: 26, overshootDeg: 5, score: 120, scoreMin: 52, scoreGap: 28, pointerRoom: 36 } as const;

function verdictNeedle(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const innerWidth = (VERDICT.width - 2 * VERDICT.padX) * u;
  const outer = VERDICT.outer * u;
  const inner = VERDICT.inner * u;
  const hub = VERDICT.hub * u;
  const score = textBlock({ text: c.value.text, font: c.title, sizePx: VERDICT.score * u, minSizePx: VERDICT.scoreMin * u, maxWidth: innerWidth }, measure);
  const { label, detail } = labelBlocks(c, innerWidth);
  const row = referenceRow(c, innerWidth);
  const dialHeight = VERDICT.pointerRoom * u + outer + hub;
  const rows = stack([
    { height: dialHeight, gap: 0 },
    { height: score.height, gap: VERDICT.scoreGap * u },
    { height: label.height, gap: 14 * u },
    { height: detail.height, gap: 8 * u },
    { height: row.height, gap: 22 * u },
  ]);
  const cardHeight = rows.height + (VERDICT.padTop + VERDICT.padBottom) * u;
  const top = centre.y - cardHeight / 2 + VERDICT.padTop * u;
  const pivot = { x: centre.x, y: top + VERDICT.pointerRoom * u + outer };
  const x1 = centre.x - innerWidth / 2;
  const x2 = centre.x + innerWidth / 2;

  const pieces: Piece[] = [card(c, VERDICT.width, cardHeight)];
  const spans = wedgeSpans(VERDICT.zones, 180, 360, VERDICT.gapDeg);
  spans.forEach((span, index) => {
    // Pale to full accent from left to right; each zone fans out of the pivot in turn.
    const colour = mixColour(c.idle, c.accent, 0.22 + (0.78 * index) / (VERDICT.zones - 1));
    pieces.push(dialShape(c, `zone:${index}`, Z.track, pivot, roundedWedgePath(outer, inner, span.startDeg, span.endDeg), colour, { move: popOpaque(), beat: introSpan(ph, 0.1 + 0.06 * index, 0.38 + 0.06 * index) }));
  });
  if (c.cmp.measured && c.cmp.ratio > 0) pieces.push(pointerMark(c, "ref:pointer", pivot, outer, 180 + 180 * c.cmp.ratio, c.secondary, introSpan(ph, 0.82, 1)));
  const target = 180 + 180 * c.ratio;
  const overshoot = Math.min(VERDICT.overshootDeg, 180 * c.ratio * 0.1);
  const reach = { startMs: c.sweep.startMs, durMs: c.sweep.durMs * 0.78 };
  const rz: Frames = c.ratio > 0
    ? [[reach.startMs, 180], [reach.startMs + reach.durMs, target + overshoot, "out"], [c.sweep.startMs + c.sweep.durMs, target, "inOut"]]
    : [[input.fromMs, 180]];
  // The needle pops on at its rest angle on the left, then swings; it is opaque throughout.
  pieces.push(dialShape(c, "needle", Z.needle, pivot, needlePath(inner - VERDICT.needleInset * u, VERDICT.needleBase * u, hub), c.ink, { move: popOpaque(), beat: introSpan(ph, 0.24, 0.46) }, { rz }));

  const scoreLine = score.lines[0];
  if (scoreLine) {
    const countBeat = { startMs: reach.startMs, durMs: reach.durMs };
    pieces.push(...scorePieces(c, "score", score, c.value, { x: centre.x, y: top + rows.tops[1]! + scoreLine.baseline }, "baseline-center", countBeat, 0.5, c.ink));
  }
  pieces.push(...inSequence(c, 0.6, [
    lines(c, label, "label", x1, x2, top + rows.tops[2]!, c.ink, 0.6),
    lines(c, detail, "detail", x1, x2, top + rows.tops[3]!, mutedText(c.ink, c.panelColour, 0.36), 0.6),
  ]));
  pieces.push(...row.place(top + rows.tops[4]!, x1, x2, "center", 0.72));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── radial-score-mood-checkpoint ──────────────────────────────────────────

/**
 * Three faces (low, middle, high) stand above a gently curved rail instead of dial ticks; a selector
 * dot travels along the rail to the score and the face it lands on turns accent and enlarges once.
 * The score, label and context sit under the rail; a comparison is a hollow ghost stop on the rail
 * and the legend row.
 */
const MOOD = { width: 680, padTop: 44, padBottom: 54, padX: 52, rail: 430, railStart: 232, railSpan: 76, railBand: 14, faceRise: 84, face: 44, faceGapDeg: 25, chosenScale: 1.2, dot: 17, score: 112, scoreMin: 48, scoreGap: 74 } as const;

type Mood = 0 | 1 | 2;

/** A face's features (eyes and mouth), drawn about its centre: one clockwise path. */
function faceFeatures(mood: Mood, r: number): PathCmd[] {
  const eye = r * 0.11;
  const eyes = [...ellipsePath(-r * 0.33, -r * 0.2, eye, eye * 1.25), ...ellipsePath(r * 0.33, -r * 0.2, eye, eye * 1.25)];
  const band = r * 0.13;
  if (mood === 1) return [...eyes, ...capsulePath(-r * 0.32, r * 0.34, r * 0.32, r * 0.34, band)];
  // A smile is the lower arc of a circle above the mouth; a frown the upper arc of one below it.
  const radius = r * 0.42;
  return mood === 2
    ? [...eyes, ...capsuleArcPath(0, r * 0.02, radius + band / 2, radius - band / 2, 35, 145)]
    : [...eyes, ...capsuleArcPath(0, r * 0.78, radius + band / 2, radius - band / 2, 215, 325)];
}

function moodCheckpoint(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const innerWidth = (MOOD.width - 2 * MOOD.padX) * u;
  const R = MOOD.rail * u;
  const faceOrbit = R + MOOD.faceRise * u;
  const faceR = MOOD.face * u;
  const chosenR = faceR * MOOD.chosenScale;
  // From the top of the middle (highest) face to the rail's top at its middle.
  const faceBand = chosenR + MOOD.faceRise * u + (MOOD.railBand / 2) * u + (chosenR - faceR);
  const score = textBlock({ text: c.value.text, font: c.title, sizePx: MOOD.score * u, minSizePx: MOOD.scoreMin * u, maxWidth: innerWidth * 0.6 }, measure);
  const { label, detail } = labelBlocks(c, innerWidth);
  const row = referenceRow(c, innerWidth);
  const railDepth = R * (1 - Math.cos(((MOOD.railSpan / 2) * Math.PI) / 180)) + MOOD.railBand * u;
  const rows = stack([
    { height: faceBand, gap: 0 },
    { height: score.height, gap: MOOD.scoreGap * u },
    { height: label.height, gap: 14 * u },
    { height: detail.height, gap: 8 * u },
    { height: row.height, gap: 22 * u },
  ]);
  // The rail's ends droop below its middle; keep the card around them when there is no text.
  const contentHeight = Math.max(rows.height, faceBand + railDepth);
  const cardHeight = contentHeight + (MOOD.padTop + MOOD.padBottom) * u;
  const top = centre.y - cardHeight / 2 + MOOD.padTop * u;
  const railCentre = { x: centre.x, y: top + faceBand - (MOOD.railBand / 2) * u + R };
  const x1 = centre.x - innerWidth / 2;
  const x2 = centre.x + innerWidth / 2;

  const pieces: Piece[] = [card(c, MOOD.width, cardHeight)];
  const railStart = MOOD.railStart;
  const railEnd = railStart + MOOD.railSpan;
  const band = MOOD.railBand * u;
  pieces.push(dialShape(c, "rail", Z.track, railCentre, capsuleArcPath(0, 0, R + band / 2, R - band / 2, railStart, railEnd), c.idle, { move: popOpaque(), beat: introSpan(ph, 0.06, 0.36) }));

  const measured = c.value.number !== null;
  const mood: Mood | null = measured ? (c.ratio < 1 / 3 ? 0 : c.ratio < 2 / 3 ? 1 : 2) : null;
  // The selector travels along the rail; the face it reaches turns once it lands.
  const travel = { startMs: c.sweep.startMs, durMs: c.sweep.durMs * 0.7 };
  const landed = travel.startMs + travel.durMs;
  const featureInk = mutedText(c.ink, c.panelColour, 0.12);
  for (const index of [0, 1, 2] as const) {
    const deg = 270 + (index - 1) * MOOD.faceGapDeg;
    const at = polar(railCentre.x, railCentre.y, faceOrbit, deg);
    const appear = introSpan(ph, 0.14 + 0.11 * index, 0.44 + 0.11 * index);
    const chosen = index === mood;
    const grow: Frames = [
      [appear.startMs, 0],
      [appear.startMs + appear.durMs, 1, "outBack"],
      ...(chosen ? ([[landed, 1], [landed + Math.min(260, c.sweep.durMs * 0.3), MOOD.chosenScale, "outBack"]] as const) : []),
      [c.dialExit.startMs, chosen ? MOOD.chosenScale : 1],
      [c.dialExit.startMs + c.dialExit.durMs, 0, "in"],
    ];
    const track: Track = { x: [[input.fromMs, at.x]], y: [[input.fromMs, at.y]], sx: grow, sy: grow };
    const turn = (idle: string, lit: string): Partial<Track> => (chosen ? { colour: lightAt(c, landed + Math.min(90, c.sweep.durMs * 0.2), idle, lit) } : {});
    pieces.push({ id: `face:${index}`, kind: "shape", z: Z.track, fromMs: input.fromMs, toMs: input.toMs, track: { ...track, ...turn(c.idle, c.accent) }, path: ellipsePath(0, 0, faceR), fill: { colour: c.idle } });
    pieces.push({ id: `face:${index}:features`, kind: "shape", z: Z.mark, fromMs: input.fromMs, toMs: input.toMs, track: { ...track, ...turn(featureInk, contrastText(c.accent)) }, path: faceFeatures(index, faceR), fill: { colour: featureInk } });
  }
  const railAt = (ratio: number) => railStart + 4 + (MOOD.railSpan - 8) * Math.min(1, Math.max(0, ratio));
  if (c.cmp.measured) {
    const at = polar(0, 0, R, railAt(c.cmp.ratio));
    pieces.push(markPiece(c, "ref:stop", railCentre, at, ringPath(0, 0, MOOD.dot * u, (MOOD.dot - 6) * u), c.secondary, introSpan(ph, 0.82, 1)));
  }
  if (measured) {
    // The dot's path along the rail, sampled (a straight track would cut the curve).
    const from = railAt(0);
    const to = railAt(c.ratio);
    const samples = 14;
    const xs: [number, number, "linear"?][] = [];
    const ys: [number, number, "linear"?][] = [];
    for (let step = 0; step <= samples; step++) {
      const t = travel.startMs + (travel.durMs * step) / samples;
      const p = 1 - (1 - step / samples) ** 3;
      const point = polar(railCentre.x, railCentre.y, R, from + (to - from) * p);
      xs.push([t, point.x]);
      ys.push([t, point.y]);
    }
    const appear = introSpan(ph, 0.24, 0.42);
    const rest = polar(railCentre.x, railCentre.y, R, from);
    const pop = moveTrack(rest, { move: popOpaque(), beat: appear }, { move: shrinkOpaque(), beat: c.dialExit });
    pieces.push({ id: "selector", kind: "shape", z: Z.needle, fromMs: input.fromMs, toMs: input.toMs, track: { ...pop, x: xs, y: ys }, path: ellipsePath(0, 0, MOOD.dot * u), fill: { colour: c.accent } });
  }
  const scoreLine = score.lines[0];
  if (scoreLine) pieces.push(...scorePieces(c, "score", score, c.value, { x: centre.x, y: top + rows.tops[1]! + scoreLine.baseline }, "baseline-center", travel, 0.4, c.ink));
  pieces.push(...inSequence(c, 0.56, [
    lines(c, label, "label", x1, x2, top + rows.tops[2]!, c.ink, 0.56),
    lines(c, detail, "detail", x1, x2, top + rows.tops[3]!, mutedText(c.ink, c.panelColour, 0.36), 0.56),
  ]));
  pieces.push(...row.place(top + rows.tops[4]!, x1, x2, "center", 0.72));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── radial-score-nested-targets ───────────────────────────────────────────

/**
 * Two concentric tracks sweep at offset starts around the primary score; the primary and comparison
 * labels with their values sit in a separate column beside the rings, each with a swatch in its
 * ring's colour. With both comparison slots blank the inner ring and its row collapse.
 */
const NESTED = { width: 860, pad: 50, outer: 176, band: 30, ringGap: 10, gap: 52, score: 100, scoreMin: 40, scoreInset: 16, rowLabel: 28, rowLabelMin: 22, rowValue: 64, rowValueMin: 36, swatch: 22, rowGap: 30 } as const;

interface SeriesRow {
  readonly label: TextBlock;
  readonly value: TextBlock;
  readonly height: number;
}

function seriesRow(c: Ctx, label: string, value: ResolvedGraphicField, caption: string, width: number): SeriesRow | null {
  const { u } = c;
  const { measure } = c.input;
  if (!filled(label) && !filled(value.text)) return null;
  const labelBlock = textBlock({ text: filled(label) ? label : caption, font: c.body, sizePx: NESTED.rowLabel * u, minSizePx: NESTED.rowLabelMin * u, maxWidth: width - (NESTED.swatch + 14) * u }, measure);
  const valueBlock = textBlock({ text: value.text, font: c.title, sizePx: NESTED.rowValue * u, minSizePx: NESTED.rowValueMin * u, maxWidth: width }, measure);
  const labelHeight = c.body.capHeight * labelBlock.sizePx + 0.24 * labelBlock.sizePx;
  return { label: labelBlock, value: valueBlock, height: labelHeight + (valueBlock.height > 0 ? 14 * u + valueBlock.height : 0) };
}

function placeSeriesRow(c: Ctx, row: SeriesRow, id: string, top: number, x1: number, x2: number, colour: string, start: number): Piece[] {
  const { u } = c;
  const swatch = NESTED.swatch * u;
  const cap = c.body.capHeight * row.label.sizePx;
  const line = row.label.lines[0]!;
  const rtl = line.direction === "rtl";
  const swatchX = rtl ? x2 - swatch / 2 : x1 + swatch / 2;
  const beat = introSpan(c.ph, start, Math.min(start + 0.3, 1));
  const pieces: Piece[] = [dialShape(c, `${id}:swatch`, Z.text, { x: swatchX, y: top + cap / 2 }, roundedRectPath(-swatch / 2, -swatch / 2, swatch, swatch, 6 * u), colour, { move: popOpaque(), beat })];
  const labelX1 = rtl ? x1 : x1 + swatch + 14 * u;
  const labelX2 = rtl ? x2 - swatch - 14 * u : x2;
  pieces.push(...lines(c, row.label, `${id}:label`, labelX1, labelX2, top, mutedText(c.ink, c.panelColour, 0.3), start, "start"));
  const valueLine = row.value.lines[0];
  if (valueLine) pieces.push(...lines(c, row.value, `${id}:value`, x1, x2, top + cap + 0.24 * row.label.sizePx + 14 * u, c.ink, Math.min(start + 0.08, 0.8), "start"));
  return pieces;
}

function nestedTargets(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const left = centre.x - (NESTED.width / 2 - NESTED.pad) * u;
  const right = centre.x + (NESTED.width / 2 - NESTED.pad) * u;
  const outer = NESTED.outer * u;
  const outerInner = outer - NESTED.band * u;
  const innerOuter = outerInner - NESTED.ringGap * u;
  const innerInner = innerOuter - NESTED.band * u;
  const x1 = left + 2 * outer + NESTED.gap * u;
  const width = right - x1;
  const primary = seriesRow(c, field(input, "label").text, c.value, PRIMARY_CAPTION, width);
  const comparison = c.cmp.shown ? seriesRow(c, c.cmp.label, c.cmp.value, COMPARISON_CAPTION, width) : null;
  const hole = comparison ? innerInner : outerInner;
  const score = textBlock({ text: c.value.text, font: c.title, sizePx: NESTED.score * u, minSizePx: NESTED.scoreMin * u, maxWidth: 2 * (hole - NESTED.scoreInset * u) }, measure);
  const { detail } = labelBlocks(c, width);
  const rows = stack([
    { height: primary?.height ?? 0, gap: 0 },
    { height: comparison?.height ?? 0, gap: NESTED.rowGap * u },
    { height: detail.height, gap: NESTED.rowGap * u },
  ]);
  const cardHeight = Math.max(2 * outer, rows.height) + 2 * NESTED.pad * u;
  const columnTop = centre.y - rows.height / 2;
  // With every column slot blank the card closes around the rings.
  const alone = rows.height === 0;
  const pivot = { x: alone ? centre.x : left + outer, y: centre.y };

  const pieces: Piece[] = [card(c, alone ? 2 * (NESTED.outer + NESTED.pad) : NESTED.width, cardHeight)];
  pieces.push(dialShape(c, "track:outer", Z.track, pivot, ringPath(0, 0, outer, outerInner), c.idle, { move: popOpaque(), beat: introSpan(ph, 0.1, 0.44) }));
  pieces.push(...arcSweep(c, "arc:outer", pivot, outer, outerInner, 270, 360, c.ratio, c.sweep, c.accent, 20));
  if (comparison) {
    pieces.push(dialShape(c, "track:inner", Z.track, pivot, ringPath(0, 0, innerOuter, innerInner), c.idle, { move: popOpaque(), beat: introSpan(ph, 0.18, 0.5) }));
    // The inner ring starts its sweep a beat after the outer one.
    if (c.cmp.measured) pieces.push(...arcSweep(c, "arc:inner", pivot, innerOuter, innerInner, 270, 360, c.cmp.ratio, introSpan(ph, SWEEP.start + 0.12, 1), c.secondary, 20));
  }
  const scoreLine = score.lines[0];
  if (scoreLine) {
    const cap = c.title.capHeight * score.sizePx;
    pieces.push(...scorePieces(c, "score", score, c.value, { x: pivot.x, y: pivot.y + cap / 2 }, "baseline-center", c.sweep, 0.3, c.ink, fadeScale(0.9)));
  }
  if (primary) pieces.push(...placeSeriesRow(c, primary, "primary", columnTop + rows.tops[0]!, x1, right, c.accent, 0.36));
  if (comparison) pieces.push(...placeSeriesRow(c, comparison, "comparison", columnTop + rows.tops[1]!, x1, right, c.secondary, 0.48));
  pieces.push(...lines(c, detail, "detail", x1, right, columnTop + rows.tops[2]!, mutedText(c.ink, c.panelColour, 0.36), 0.62, "start"));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── radial-score-twin-arc-comparison ──────────────────────────────────────

/**
 * Two open rings spread apart from the centre and sweep together: each holds its score with its
 * label under the ring's opening, the primary in the accent and the comparison in its deeper shade,
 * at equal size. The context runs centred under both. With both comparison slots blank one ring
 * stays, centred.
 */
const TWIN = { width: 860, padTop: 52, padBottom: 54, padX: 50, outer: 150, band: 26, spread: 205, startDeg: 135, spanDeg: 270, score: 104, scoreMin: 40, scoreInset: 16, label: 32, labelMin: 24, labelLines: 2, labelWidth: 360, labelGap: 22, detailGap: 30 } as const;

function twinArcComparison(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const innerWidth = (TWIN.width - 2 * TWIN.padX) * u;
  const outer = TWIN.outer * u;
  const inner = outer - TWIN.band * u;
  const dual = c.cmp.shown;
  type Side = { id: string; value: ResolvedGraphicField; ratio: number; label: string; caption: string; colour: string; dx: number; start: number };
  const sides: Side[] = [
    { id: "a", value: c.value, ratio: c.ratio, label: field(input, "label").text, caption: PRIMARY_CAPTION, colour: c.accent, dx: dual ? -TWIN.spread * u : 0, start: 0 },
    ...(dual ? [{ id: "b", value: c.cmp.value, ratio: c.cmp.measured ? c.cmp.ratio : 0, label: c.cmp.label, caption: COMPARISON_CAPTION, colour: c.secondary, dx: TWIN.spread * u, start: 0.04 }] : []),
  ];
  const blocks = sides.map((side) => ({
    side,
    score: textBlock({ text: side.value.text, font: c.title, sizePx: TWIN.score * u, minSizePx: TWIN.scoreMin * u, maxWidth: 2 * (inner - TWIN.scoreInset * u) }, measure),
    label: textBlock(
      {
        // A single ring keeps a blank label blank; two rings name each other (a neutral caption for a value alone).
        text: filled(side.label) || !dual || !filled(side.value.text) ? side.label : side.caption,
        font: c.bodyBold,
        sizePx: TWIN.label * u,
        minSizePx: TWIN.labelMin * u,
        maxWidth: TWIN.labelWidth * u,
        maxLines: TWIN.labelLines,
        lineHeight: 1.18,
      },
      measure,
    ),
  }));
  const detail = textBlock({ text: field(input, "detail").text, font: c.body, sizePx: DETAIL.size * u, minSizePx: DETAIL.min * u, maxWidth: innerWidth, maxLines: DETAIL.lines, lineHeight: DETAIL.lineHeight }, measure);
  // The ring's lowest points are its caps; labels start just under them.
  const capBottom = outer * Math.sin((TWIN.startDeg * Math.PI) / 180) + (TWIN.band / 2) * u;
  const ringHeight = outer + capBottom;
  const labelHeight = Math.max(0, ...blocks.map((block) => block.label.height));
  const rows = stack([
    { height: ringHeight, gap: 0 },
    { height: labelHeight, gap: TWIN.labelGap * u },
    { height: detail.height, gap: TWIN.detailGap * u },
  ]);
  const cardHeight = rows.height + (TWIN.padTop + TWIN.padBottom) * u;
  const top = centre.y - cardHeight / 2 + TWIN.padTop * u;
  const ringY = top + outer;

  const pieces: Piece[] = [card(c, dual ? TWIN.width : TWIN.width * 0.62, cardHeight)];
  const texts: Piece[][] = [];
  for (const { side, score, label } of blocks) {
    const pivot = { x: centre.x + side.dx, y: ringY };
    // The tracks grow out of the shared centre and spread apart.
    const spread = { move: combine(popOpaque(), slide(-side.dx, 0)), beat: introSpan(ph, 0.08 + side.start, 0.42 + side.start) };
    pieces.push(dialShape(c, `${side.id}:track`, Z.track, pivot, capsuleArcPath(0, 0, outer, inner, TWIN.startDeg, TWIN.startDeg + TWIN.spanDeg), c.idle, spread));
    pieces.push(...arcSweep(c, `${side.id}:arc`, pivot, outer, inner, TWIN.startDeg, TWIN.spanDeg, side.ratio, c.sweep, side.colour, 20));
    const scoreLine = score.lines[0];
    if (scoreLine) {
      const cap = c.title.capHeight * score.sizePx;
      pieces.push(...scorePieces(c, `${side.id}:score`, score, side.value, { x: pivot.x, y: pivot.y + cap / 2 }, "baseline-center", c.sweep, 0.42, c.ink, fadeScale(0.9)));
    }
    const half = (TWIN.labelWidth / 2) * u;
    // Labels slide outwards a little as they arrive.
    const outward = side.dx === 0 ? rise(10 * u) : slide(side.dx < 0 ? 8 * u : -8 * u, 0);
    texts.push(lines(c, label, `${side.id}:label`, pivot.x - half, pivot.x + half, top + rows.tops[1]!, c.ink, 0.5, "center", outward));
  }
  texts.push(lines(c, detail, "detail", centre.x - innerWidth / 2, centre.x + innerWidth / 2, top + rows.tops[2]!, mutedText(c.ink, c.panelColour, 0.36), 0.5));
  pieces.push(...inSequence(c, 0.5, texts));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "radial-score-goal-checkpoint": goalCheckpoint,
  "radial-score-halo-percentage": haloPercentage,
  "radial-score-twelve-dot-score": twelveDotScore,
  "radial-score-wedge-wheel": wedgeWheel,
  "radial-score-verdict-needle": verdictNeedle,
  "radial-score-mood-checkpoint": moodCheckpoint,
  "radial-score-nested-targets": nestedTargets,
  "radial-score-twin-arc-comparison": twinArcComparison,
};

export const radialScoreProgram: GraphicProgram = {
  family: "radial-score",
  build: (input) => (VARIANTS[input.variant] ?? haloPercentage)(input),
};
