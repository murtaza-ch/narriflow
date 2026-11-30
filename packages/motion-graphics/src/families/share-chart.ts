import { arcPath, ellipsePath, type PathCmd, type Piece, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { ResolvedGraphicField } from "@narriflow/validators";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  arcBandPath,
  arcStates,
  type Beat,
  blockTextPiece,
  capsulePath,
  contrastRatio,
  contrastText,
  easedTimeAt,
  fadeFrames,
  fadeScale,
  formatGraphicNumber,
  type GraphicFace,
  graphicFace,
  growClip,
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
  polar,
  restBox,
  ringPath,
  rise,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  combine,
  fade,
  softShadow,
  type TextAlign,
  type TextBlock,
  textBlock,
  wholeWordBlock,
  wipeClip,
} from "../kit";

/**
 * share-chart: three labelled shares drawn as sectors, nested arcs or budget lanes (families.md §46).
 *
 * The three values are clamped to zero or more and normalised to whole percentages that add up to 100
 * (largest remainder), and every geometry and every printed share reads that one percentage: a slice
 * spans exactly `percent × 3.6°`, a lane exactly `percent` of its track, and the readout prints the
 * same `percent%`. Nothing counts up past a value the geometry has not reached; shares print once their
 * geometry has landed. All-zero values leave the empty tracks. A blank value stays unset (its label shows
 * without a share); a value without a label is captioned "Share N"; a row with both blank collapses.
 * Slices keep their true angle: square ends, no minimum span, no gaps cut from them (thin panel-coloured
 * separators sit on the boundaries where a layout wants them).
 *
 * Every chart piece is opaque and never fades: tracks and wedges pop in by scale, arcs draw on through
 * bounded precomputed states (`arcStates`), lanes grow from their start through a clip, and in the outro
 * the geometry collapses while the text sinks and fades in turn, then the card goes. The card is the
 * only fading container, opaque before any text lands on it (kit/stacking.ts).
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const TIMING = { introMs: 800, outroMs: 300 } as const;
const Z = { card: 0, track: 1, fill: 2, separator: 3, mark: 4, text: 5 } as const;
const PAD = 48;
const SEPARATOR = 6;
/** Grows from nothing about its pivot without overshooting (a wedge must never reach past its radius), opaque throughout. */
const GROW: Move = { pose: { scale: 0, opacity: 1 }, ease: "outQuint", fadeShare: 1 };

type Point = { readonly x: number; readonly y: number };

interface Share {
  readonly slot: number;
  /** The label, or "Share N" for a value without one. */
  readonly caption: string;
  /** The value parses: it has a share. */
  readonly measured: boolean;
  /** The normalised whole percentage, 0..100 (0 for a blank value). */
  readonly percent: number;
  readonly ratio: number;
  /** `percent%`, or "" for a blank value. */
  readonly readout: string;
  readonly colour: string;
}

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly ph: ReturnType<typeof phases>;
  readonly centre: Point;
  readonly panelColour: string;
  readonly ink: string;
  readonly muted: string;
  /** An empty track on the panel. */
  readonly idle: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  /** The rows with a label or a value, in slot order. */
  readonly rows: readonly Share[];
  /** The rows with a share above zero, in slot order. */
  readonly drawn: readonly Share[];
  /** The sum of the entered values, printed like the first of them; null when none is entered. */
  readonly total: string | null;
  readonly textExit: { readonly move: Move; readonly beat: Beat };
  readonly shapeExit: Beat;
}

const field = (input: GraphicBuildInput, key: string): ResolvedGraphicField => input.fields[key] ?? { kind: "text", text: "", number: null };
const filled = (text: string) => text.trim() !== "";

/**
 * Whole percentages of `values` (each clamped to ≥ 0; null stays out) that add up to exactly 100 when
 * any value is above zero: floors first, then one point each to the largest remainders (ties to the
 * earlier slot). All zero or none: every entered value is 0.
 */
export function wholeShares(values: readonly (number | null)[]): (number | null)[] {
  const clamped = values.map((value) => (value === null ? null : Math.max(0, value)));
  const total = clamped.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  if (!(total > 0) || !Number.isFinite(total)) return clamped.map((value) => (value === null ? null : 0));
  const exact = clamped.map((value) => (value === null ? null : (value / total) * 100));
  const shares = exact.map((value) => (value === null ? null : Math.floor(value)));
  let left = 100 - shares.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  const order = exact
    .map((value, index) => ({ index, remainder: value === null ? -1 : value - Math.floor(value) }))
    .filter((entry) => entry.remainder > 0)
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const entry of order) {
    if (left <= 0) break;
    shares[entry.index] = shares[entry.index]! + 1;
    left -= 1;
  }
  return shares;
}

function context(input: GraphicBuildInput): Ctx {
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  const panelColour = input.colours.panel!;
  const colours = [accent, input.colours.secondary!, mixColour(accent, ink, 0.55)];
  const values = [1, 2, 3].map((slot) => field(input, `share${slot}Value`));
  const labels = [1, 2, 3].map((slot) => field(input, `share${slot}Label`).text);
  const percents = wholeShares(values.map((value) => value.number?.value ?? null));
  const shares = [0, 1, 2].map((index): Share & { readonly filled: boolean } => {
    const percent = percents[index] ?? null;
    return {
      slot: index + 1,
      caption: filled(labels[index]!) ? labels[index]! : `Share ${index + 1}`,
      measured: percent !== null,
      percent: percent ?? 0,
      ratio: (percent ?? 0) / 100,
      readout: percent === null ? "" : `${percent}%`,
      colour: colours[index]!,
      filled: filled(labels[index]!) || percent !== null,
    };
  });
  const parsed = values.flatMap((value) => (value.number ? [value.number] : []));
  const first = parsed[0];
  const total = first
    ? `${first.prefix}${formatGraphicNumber(parsed.reduce((sum, number) => sum + Math.max(0, number.value), 0), Math.max(...parsed.map((number) => number.decimals)), parsed.some((number) => number.grouping))}${first.suffix}`
    : null;
  return {
    input,
    u: input.u,
    ph,
    centre: input.centerPx,
    panelColour,
    ink,
    muted: mutedText(ink, panelColour, 0.3),
    idle: neutralTrack(panelColour, ink, 0.1),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    rows: shares.filter((share) => share.filled),
    drawn: shares.filter((share) => share.filled && share.percent > 0),
    total,
    textExit: { move: combine(sink(10 * input.u), fade()), beat: outroSpan(ph, 0, 0.45) },
    shapeExit: outroSpan(ph, 0.12, 0.55),
  };
}

/** The share drawn largest (the earliest slot on a tie); null when nothing has a share. */
const dominant = (c: Ctx): Share | null => c.drawn.reduce<Share | null>((best, share) => (best && best.percent >= share.percent ? best : share), null);

// ─── Shared pieces ──────────────────────────────────────────────────────────

/** The card: scales in about its centre, opaque by 18% of the intro; leaves after everything on it. */
function card(c: Ctx, width: number, height: number): Piece {
  return panel({
    id: "card",
    z: Z.card,
    fromMs: c.input.fromMs,
    toMs: c.input.toMs,
    width,
    height,
    radius: 36 * c.u,
    fill: c.panelColour,
    shadow: softShadow(c.u),
    track: moveTrack(c.centre, { move: { ...fadeScale(0.94), fadeShare: 0.45 }, beat: introSpan(c.ph, 0, 0.4) }, { move: shrink(0.94), beat: outroSpan(c.ph, 0.5, 1) }),
  });
}

/** A chart shape resting at `pivot` (its path relative to it), popping in over `beat`, collapsing into the pivot in the outro, opaque throughout. */
function chartShape(c: Ctx, id: string, z: number, pivot: Point, path: PathCmd[], colour: string, beat: Beat | null): ShapePiece {
  return {
    id,
    kind: "shape",
    z,
    fromMs: beat ? beat.startMs : c.input.fromMs,
    toMs: c.input.toMs,
    track: moveTrack(pivot, beat ? { move: GROW, beat } : null, { move: shrinkOpaque(), beat: c.shapeExit }),
    path,
    fill: { colour },
  };
}

/** Shapes drawing `path(progress)` through bounded eased states over `beat`, sharing `track`; the last state holds to the end. */
function sweep(c: Ctx, id: string, track: Track, beat: Beat, path: (progress: number) => PathCmd[], colour: string, maxStates: number, ease: "out" | "linear" = "out"): ShapePiece[] {
  const states = arcStates({ startMs: beat.startMs, durMs: beat.durMs, endMs: c.input.toMs, ease, maxStates });
  return states.map((state, index) => ({ id: `${id}:${index}`, kind: "shape", z: Z.fill, fromMs: state.fromMs, toMs: state.toMs, track, path: path(state.progress), fill: { colour } }));
}

interface Span {
  readonly share: Share;
  readonly startDeg: number;
  readonly endDeg: number;
  /** Share of the whole before this span, 0..1. */
  readonly before: number;
}

/** The drawn shares as consecutive spans clockwise from `startDeg`, each exactly `percent × 3.6°`. */
function spans(c: Ctx, startDeg: number): Span[] {
  let before = 0;
  return c.drawn.map((share) => {
    const span = { share, startDeg: startDeg + 360 * before, endDeg: startDeg + 360 * (before + share.ratio), before };
    before += share.ratio;
    return span;
  });
}

/**
 * One continuous clockwise sweep over `beat`: each span draws on in turn at the same angular pace (its
 * own part of the beat, its states in proportion to its share), so a 2% slice is a 2% stretch of the run.
 */
function sequentialSweep(c: Ctx, all: readonly Span[], beat: Beat, path: (span: Span, endDeg: number) => PathCmd[], track: (span: Span) => Track, states = 22): ShapePiece[] {
  return all.flatMap((span) => {
    const t0 = easedTimeAt(span.before, beat.startMs, beat.durMs, "inOut");
    const t1 = easedTimeAt(span.before + span.share.ratio, beat.startMs, beat.durMs, "inOut");
    const count = Math.max(2, Math.round(states * span.share.ratio));
    return sweep(c, `sector${span.share.slot}`, track(span), { startMs: t0, durMs: Math.max(1, t1 - t0) }, (p) => path(span, span.startDeg + (span.endDeg - span.startDeg) * p), span.share.colour, count, "linear");
  });
}

/** When the sequential sweep reaches the share `at` (0..1) of the whole. */
const sweepTime = (beat: Beat, at: number) => easedTimeAt(at, beat.startMs, beat.durMs, "inOut");

/** A thin radial bar from `r1` to `r2` at `deg`, `width` wide, relative to the centre (clockwise on screen). */
function radialBar(deg: number, r1: number, r2: number, width: number): PathCmd[] {
  const a = (deg * Math.PI) / 180;
  const px = (-Math.sin(a) * width) / 2;
  const py = (Math.cos(a) * width) / 2;
  const p1 = polar(0, 0, r1, deg);
  const p2 = polar(0, 0, r2, deg);
  return [["M", p1.x - px, p1.y - py], ["L", p2.x - px, p2.y - py], ["L", p2.x + px, p2.y + py], ["L", p1.x + px, p1.y + py], ["Z"]];
}

/** The boundaries between neighbouring drawn spans (with two or more), as angles: the seam of the first span last. */
function boundaries(all: readonly Span[]): number[] {
  if (all.length < 2) return [];
  return [...all.slice(1).map((span) => span.startDeg), all[0]!.startDeg];
}

/** A pie wedge from the centre between two angles. */
function wedgePath(radius: number, startDeg: number, endDeg: number): PathCmd[] {
  const arc = arcPath(0, 0, radius, startDeg, endDeg);
  const [, x, y] = arc[0] as ["M", number, number];
  return [["M", 0, 0], ["L", x, y], ...arc.slice(1), ["Z"]];
}

/** Text pieces of a block, its first cap top at `top`, aligned between `x1` and `x2`, rising in over `beat` (or still, with none); opacity set by `inTurns`. */
function blockPieces(c: Ctx, block: TextBlock, id: string, x1: number, x2: number, top: number, fill: string, align: TextAlign, beat: Beat | null): Piece[] {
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
      track: beat
        ? moveTrack({ x: at.x, y: top + line.baseline }, { move: rise(14 * c.u), beat }, c.textExit)
        : moveTrack({ x: at.x, y: top + line.baseline }, null, { move: fade(), beat: c.textExit.beat }),
      language: c.input.language,
    });
  });
}

interface TextGroup {
  readonly pieces: readonly Piece[];
  readonly beat: Beat;
  /** Opaque from the start (revealed by a clip): no fade in. */
  readonly wiped?: boolean;
}

/**
 * Every text piece of a layout, in reading order: each group's pieces fade in one after another over
 * the group's beat, and in the outro all of them fade out one after another in reverse, so no two text
 * pieces are ever partly transparent at once.
 */
function inTurns(c: Ctx, groups: readonly TextGroup[]): Piece[] {
  const entries = groups.flatMap((group) => {
    const turns = sequentialFades(group.beat, group.beat, group.pieces.length);
    return group.pieces.map((piece, index) => ({ piece, fadeIn: turns[index]!.fadeIn, wiped: group.wiped ?? false }));
  });
  const outs = sequentialFades(c.textExit.beat, c.textExit.beat, entries.length);
  return entries.map((entry, index) => {
    const out = outs[index]!.fadeOut;
    const o = entry.wiped ? ([[c.input.fromMs, 1], [out.startMs, 1], [out.startMs + out.durMs, 0]] as const) : fadeFrames(entry.fadeIn, out);
    return { ...entry.piece, track: { ...entry.piece.track, o } } as Piece;
  });
}

/** The title block: the title face, up to `lines` whole-word lines. */
function titleBlock(c: Ctx, width: number, size: number, min: number, lines: number): TextBlock {
  return wholeWordBlock({ text: field(c.input, "title").text, font: c.title, sizePx: size * c.u, minSizePx: min * c.u, maxWidth: width, maxLines: lines, lineHeight: 1.14 }, c.input.measure);
}

/** The ink a share's readout prints in: its own colour where that reads on the panel, else the text colour. */
const readoutInk = (c: Ctx, share: Share) => (contrastRatio(share.colour, c.panelColour) >= 3 ? share.colour : c.ink);

interface Row {
  readonly height: number;
  /** The row's shapes (swatch) and texts once its top and span are known. */
  place(top: number, x1: number, x2: number, beat: Beat): { shapes: Piece[]; texts: Piece[] };
}

/**
 * A legend row: a swatch in the share's colour (a numbered disc when `numbered`), the caption and the
 * share. Right-to-left captions lay the row out from the right.
 */
function legendRow(c: Ctx, share: Share, width: number, size: number, numbered = false): Row {
  const { u } = c;
  const { measure } = c.input;
  const px = size * u;
  const value = textBlock({ text: share.readout, font: c.title, sizePx: px, minSizePx: px * 0.8, maxWidth: 150 * u }, measure);
  const swatch = numbered ? 1.36 * px : 0.6 * px;
  const gap = (numbered ? 16 : 14) * u;
  const valueRoom = value.width > 0 ? value.width + 20 * u : 0;
  const label = textBlock({ text: share.caption, font: c.body, sizePx: px, minSizePx: px * 0.8, maxWidth: Math.max(40 * u, width - swatch - gap - valueRoom) }, measure);
  const cap = c.body.capHeight * px;
  const height = Math.max(swatch, cap + 0.24 * px);
  return {
    height,
    place(top, x1, x2, beat) {
      const mid = top + height / 2;
      const baseline = mid + cap / 2;
      const rtl = label.direction === "rtl";
      const swatchX = rtl ? x2 - swatch / 2 : x1 + swatch / 2;
      const labelX1 = rtl ? x1 + valueRoom : x1 + swatch + gap;
      const labelX2 = rtl ? x2 - swatch - gap : x2 - valueRoom;
      const pop = { startMs: beat.startMs, durMs: beat.durMs * 0.6 };
      const shapes: Piece[] = [chartShape(c, `row${share.slot}:swatch`, Z.mark, { x: swatchX, y: mid }, ellipsePath(0, 0, swatch / 2), share.colour, pop)];
      const texts: Piece[] = [];
      const enter = { move: rise(10 * u), beat };
      if (numbered) {
        const digit = textBlock({ text: String(share.slot), font: c.title, sizePx: px * 0.74, maxWidth: swatch }, measure);
        const digitCap = c.title.capHeight * digit.sizePx;
        texts.push(blockTextPiece(digit, { id: `row${share.slot}:number`, z: Z.text, fromMs: c.input.fromMs, toMs: c.input.toMs, text: String(share.slot), fill: contrastText(share.colour), anchor: "baseline-center", track: moveTrack({ x: swatchX, y: mid + digitCap / 2 }, enter, c.textExit), language: c.input.language }));
      }
      const line = label.lines[0];
      if (line) {
        const at = lineAnchor(line, "start", labelX1, labelX2);
        texts.push(blockTextPiece(label, { id: `row${share.slot}:label`, z: Z.text, fromMs: c.input.fromMs, toMs: c.input.toMs, text: line.text, fill: c.ink, anchor: at.anchor, track: moveTrack({ x: at.x, y: baseline }, enter, c.textExit), language: c.input.language }));
      }
      const valueLine = value.lines[0];
      if (valueLine) {
        texts.push(blockTextPiece(value, { id: `row${share.slot}:value`, z: Z.text, fromMs: c.input.fromMs, toMs: c.input.toMs, text: valueLine.text, fill: c.ink, anchor: "baseline-left", track: moveTrack({ x: rtl ? x1 : x2 - value.width, y: baseline }, enter, c.textExit), language: c.input.language }));
      }
      return { shapes, texts };
    },
  };
}

/** Rows stacked from `top` with `gap` between them, entering one after another from `start` (intro fractions). */
function placeRows(c: Ctx, rows: readonly Row[], top: number, x1: number, x2: number, gap: number, start: number, step: number, end = 1): { shapes: Piece[]; groups: TextGroup[]; height: number } {
  const shapes: Piece[] = [];
  const groups: TextGroup[] = [];
  let y = top;
  rows.forEach((row, index) => {
    const from = Math.min(start + step * index, end - 0.16);
    const beat = introSpan(c.ph, from, Math.min(from + 0.26, end));
    const placed = row.place(y, x1, x2, beat);
    shapes.push(...placed.shapes);
    groups.push({ pieces: placed.texts, beat });
    y += row.height + gap;
  });
  return { shapes, groups, height: rows.length > 0 ? y - gap - top : 0 };
}

const rowsHeight = (rows: readonly Row[], gap: number) => (rows.length > 0 ? rows.reduce((sum, row) => sum + row.height, 0) + gap * (rows.length - 1) : 0);

// ─── share-chart-open-donut-summary ────────────────────────────────────────

/**
 * A tall card: the title, a thick open donut around the total, and a legend row per share below. The
 * total arrives first, the three sectors expand clockwise in one continuous run, thin panel-coloured
 * separators land on each boundary as the run passes it, then the legend rows reveal in turn.
 */
const DONUT = { width: 720, radius: 176, band: 62, title: 42, titleMin: 30, total: 84, totalMin: 36, row: 30, rowGap: 18, rowWidth: 480, gap: 40 } as const;

function openDonutSummary(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const inner = (DONUT.width - 2 * PAD) * u;
  const title = titleBlock(c, inner, DONUT.title, DONUT.titleMin, 2);
  const rowWidth = Math.min(inner, DONUT.rowWidth * u);
  const rows = c.rows.map((share) => legendRow(c, share, rowWidth, DONUT.row));
  const outer = DONUT.radius * u;
  const hole = outer - DONUT.band * u;
  const titleGap = title.height > 0 ? 34 * u : 0;
  const rowsGap = rows.length > 0 ? DONUT.gap * u : 0;
  const contentHeight = title.height + titleGap + 2 * outer + rowsGap + rowsHeight(rows, DONUT.rowGap * u);
  const cardHeight = contentHeight + 2 * PAD * u;
  const top = centre.y - contentHeight / 2;
  const pivot = { x: centre.x, y: top + title.height + titleGap + outer };

  const pieces: Piece[] = [card(c, DONUT.width * u, cardHeight)];
  pieces.push(chartShape(c, "track", Z.track, pivot, ringPath(0, 0, outer, hole), c.idle, introSpan(ph, 0.1, 0.42)));
  const run = introSpan(ph, 0.3, 0.86);
  const all = spans(c, 270);
  const still: Track = moveTrack(pivot, null, { move: shrinkOpaque(), beat: c.shapeExit });
  pieces.push(...sequentialSweep(c, all, run, (span, end) => arcBandPath(0, 0, outer, hole, span.startDeg, end), () => still));
  boundaries(all).forEach((deg, index) => {
    const at = sweepTime(run, index === all.length - 1 ? 1 : all[index + 1]!.before);
    pieces.push({ ...chartShape(c, `separator:${index}`, Z.separator, pivot, radialBar(deg, hole - 2 * u, outer + 2 * u, SEPARATOR * u), c.panelColour, null), fromMs: at });
  });

  const groups: TextGroup[] = [];
  const titleBeat = introSpan(ph, 0.2, 0.46);
  groups.push({ pieces: blockPieces(c, title, "title", centre.x - inner / 2, centre.x + inner / 2, top, c.ink, "center", titleBeat), beat: titleBeat });
  if (c.total !== null) {
    const total = textBlock({ text: c.total, font: c.title, sizePx: DONUT.total * u, minSizePx: DONUT.totalMin * u, maxWidth: 2 * hole * 0.8 }, measure);
    const cap = c.title.capHeight * total.sizePx;
    const beat = introSpan(ph, 0.22, 0.5);
    groups.push({ pieces: blockPieces(c, total, "total", pivot.x, pivot.x, pivot.y - cap / 2, c.ink, "center", beat), beat });
  }
  const placed = placeRows(c, rows, pivot.y + outer + rowsGap, centre.x - rowWidth / 2, centre.x + rowWidth / 2, DONUT.rowGap * u, 0.66, 0.1);
  pieces.push(...placed.shapes, ...inTurns(c, [...groups, ...placed.groups]));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── Callout column (pie-with-one-answer, slice-pulled-out) ────────────────

interface Callout {
  /** Above and below the readout's vertical middle, px. */
  readonly above: number;
  readonly below: number;
  place(x1: number, x2: number, middle: number, start: number, mode: "rise" | "wipe"): { shapes: Piece[]; groups: TextGroup[] };
}

/**
 * A column beside the chart: the dominant share's readout large, its caption under it, then a compact
 * legend row for every other share. Without a dominant share every row is a legend row.
 */
function calloutColumn(c: Ctx, chosen: Share | null, width: number, sizes: { readonly value: number; readonly label: number; readonly row: number }): Callout {
  const { u } = c;
  const { measure } = c.input;
  const value = chosen ? textBlock({ text: chosen.readout, font: c.title, sizePx: sizes.value * u, minSizePx: sizes.value * 0.5 * u, maxWidth: width }, measure) : null;
  const label = chosen ? wholeWordBlock({ text: chosen.caption, font: c.body, sizePx: sizes.label * u, minSizePx: sizes.label * 0.78 * u, maxWidth: width, maxLines: 2, lineHeight: 1.18 }, measure) : null;
  const rows = c.rows.filter((share) => share !== chosen).map((share) => legendRow(c, share, width, sizes.row));
  const cap = value ? c.title.capHeight * value.sizePx : 0;
  const labelGap = 30 * u;
  const rowsGap = 30 * u;
  const rowGap = 14 * u;
  const listHeight = rowsHeight(rows, rowGap);
  const below = value ? cap / 2 + labelGap + label!.height + (rows.length > 0 ? rowsGap + listHeight : 0) : listHeight / 2;
  const above = value ? cap / 2 : listHeight / 2;
  return {
    above,
    below,
    place(x1, x2, middle, start, mode) {
      const groups: TextGroup[] = [];
      const shapes: Piece[] = [];
      let y = middle - above;
      if (value && label && chosen) {
        const beat = introSpan(c.ph, start, Math.min(start + 0.26, 1));
        const ink = readoutInk(c, chosen);
        const valueTop = y;
        const labelTop = y + cap + labelGap;
        if (mode === "wipe") {
          // Revealed left to right into the gap beside the ring, opaque while the clip opens; a clip in
          // canvas px must not move, so these hold still and only fade in the outro.
          const box = { x1: x1 - 0.4 * value.sizePx, y1: valueTop - 0.5 * value.sizePx, x2: x2 + 0.4 * value.sizePx, y2: labelTop + label.height + 0.5 * label.sizePx };
          const head = [...blockPieces(c, value, "callout:value", x1, x2, valueTop, ink, "start", null), ...blockPieces(c, label, "callout:label", x1, x2, labelTop, c.muted, "start", null)];
          groups.push({ pieces: head.map((piece) => ({ ...piece, clip: wipeClip(box, "left", beat) })), beat, wiped: true });
        } else {
          groups.push({ pieces: [...blockPieces(c, value, "callout:value", x1, x2, valueTop, ink, "start", beat), ...blockPieces(c, label, "callout:label", x1, x2, labelTop, c.muted, "start", beat)], beat });
        }
        y += cap + labelGap + label.height + rowsGap;
      }
      const placed = placeRows(c, rows, y, x1, x2, rowGap, Math.min(start + 0.14, 0.74), 0.1);
      shapes.push(...placed.shapes);
      groups.push(...placed.groups);
      return { shapes, groups };
    },
  };
}

// ─── share-chart-pie-with-one-answer ───────────────────────────────────────

/**
 * A wide card: the title over a flat pie turned so its largest slice faces right; a leader pulls that
 * share's readout and caption out beside the pie, with the other shares as legend rows beneath. The
 * empty disc pops in, the wedges pop out of the centre one after another, the separators grow out over
 * them, then the leader draws out and the answer rises in.
 */
const PIE = { width: 860, radius: 166, title: 40, titleMin: 28, gap: 36, columnGap: 74, value: 124, label: 32, row: 28 } as const;

function pieWithOneAnswer(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  // With no row to show, the card closes around the empty pie.
  const cardWidth = c.rows.length > 0 ? PIE.width * u : 2 * (PIE.radius + PAD) * u;
  const left = centre.x - cardWidth / 2 + PAD * u;
  const right = centre.x + cardWidth / 2 - PAD * u;
  const title = titleBlock(c, right - left, PIE.title, PIE.titleMin, 2);
  const radius = PIE.radius * u;
  const chosen = dominant(c);
  const x1 = left + 2 * radius + PIE.columnGap * u;
  const column = calloutColumn(c, chosen, right - x1, PIE);
  const above = Math.max(radius, column.above);
  const below = Math.max(radius, column.below);
  const titleGap = title.height > 0 ? PIE.gap * u : 0;
  const contentHeight = title.height + titleGap + above + below;
  const top = centre.y - contentHeight / 2;
  const pivot = { x: left + radius, y: top + title.height + titleGap + above };
  // The largest slice faces right (0°), where the leader leaves the pie.
  const startDeg = chosen ? -360 * (spans(c, 0).find((span) => span.share === chosen)!.before + chosen.ratio / 2) : 270;
  const all = spans(c, startDeg);

  const pieces: Piece[] = [card(c, cardWidth, contentHeight + 2 * PAD * u)];
  pieces.push(chartShape(c, "disc", Z.track, pivot, ellipsePath(0, 0, radius), c.idle, introSpan(ph, 0.08, 0.38)));
  all.forEach((span, index) => {
    pieces.push({ ...chartShape(c, `wedge${span.share.slot}`, Z.fill, pivot, wedgePath(radius, span.startDeg, span.endDeg), span.share.colour, introSpan(ph, 0.2 + 0.08 * index, 0.5 + 0.08 * index)) });
  });
  const seams = boundaries(all);
  if (seams.length > 0) {
    pieces.push(chartShape(c, "separators", Z.separator, pivot, seams.flatMap((deg) => radialBar(deg, 0, radius + 2 * u, SEPARATOR * u)), c.panelColour, introSpan(ph, 0.5, 0.7)));
  }

  const groups: TextGroup[] = [];
  const titleBeat = introSpan(ph, 0.2, 0.46);
  groups.push({ pieces: blockPieces(c, title, "title", left, right, top, c.ink, "center", titleBeat), beat: titleBeat });
  if (chosen) {
    // The leader leaves the slice's outer edge and stops short of the readout.
    const from = pivot.x + radius + 14 * u;
    const to = x1 - 18 * u;
    const thickness = 5 * u;
    const dot = 9 * u;
    pieces.push(chartShape(c, "leader:dot", Z.mark, { x: from, y: pivot.y }, ellipsePath(0, 0, dot), c.ink, introSpan(ph, 0.56, 0.72)));
    pieces.push({
      id: "leader",
      kind: "shape",
      z: Z.mark,
      fromMs: input.fromMs,
      toMs: input.toMs,
      track: moveTrack(pivot, null, { move: shrinkOpaque(), beat: c.shapeExit }),
      path: capsulePath(from - pivot.x, 0, to - pivot.x, 0, thickness),
      fill: { colour: c.ink },
      clip: wipeClip({ x1: from - thickness, y1: pivot.y - thickness, x2: to + thickness, y2: pivot.y + thickness }, "left", introSpan(ph, 0.6, 0.8)),
    });
  }
  const placed = column.place(x1, right, pivot.y, chosen ? 0.66 : 0.5, "rise");
  pieces.push(...placed.shapes, ...inTurns(c, [...groups, ...placed.groups]));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── share-chart-slice-pulled-out ──────────────────────────────────────────

/**
 * A wide card: the title over a donut turned so its largest sector faces right, the total in its open
 * centre. The donut assembles in one clockwise run, the largest sector slides out to the right, and its
 * readout and caption wipe into the gap beside the ring, the other shares as legend rows beneath.
 */
const SLICE = { width: 860, radius: 168, band: 64, pull: 28, title: 40, titleMin: 28, gap: 36, columnGap: 60, total: 54, totalMin: 28, value: 116, label: 32, row: 28 } as const;

function slicePulledOut(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const cardWidth = c.rows.length > 0 ? SLICE.width * u : 2 * (SLICE.radius + PAD) * u;
  const left = centre.x - cardWidth / 2 + PAD * u;
  const right = centre.x + cardWidth / 2 - PAD * u;
  const title = titleBlock(c, right - left, SLICE.title, SLICE.titleMin, 2);
  const outer = SLICE.radius * u;
  const hole = outer - SLICE.band * u;
  const pull = SLICE.pull * u;
  const chosen = dominant(c);
  const x1 = left + 2 * outer + pull + SLICE.columnGap * u;
  const column = calloutColumn(c, chosen, right - x1, SLICE);
  const above = Math.max(outer, column.above);
  const below = Math.max(outer, column.below);
  const titleGap = title.height > 0 ? SLICE.gap * u : 0;
  const contentHeight = title.height + titleGap + above + below;
  const top = centre.y - contentHeight / 2;
  const pivot = { x: left + outer, y: top + title.height + titleGap + above };
  const startDeg = chosen ? -360 * (spans(c, 0).find((span) => span.share === chosen)!.before + chosen.ratio / 2) : 270;
  const all = spans(c, startDeg);

  const pieces: Piece[] = [card(c, cardWidth, contentHeight + 2 * PAD * u)];
  const run = introSpan(ph, 0.18, 0.58);
  // Once the run has covered the track it goes, so the pulled sector leaves a real gap, not an empty track.
  const track = chartShape(c, "track", Z.track, pivot, ringPath(0, 0, outer, hole), c.idle, introSpan(ph, 0.08, 0.38));
  pieces.push(all.length > 0 ? { ...track, toMs: run.startMs + run.durMs } : track);
  const pullBeat = introSpan(ph, 0.6, 0.8);
  const still: Track = moveTrack(pivot, null, { move: shrinkOpaque(), beat: c.shapeExit });
  // The pulled sector slides out along its middle (0°) at full opacity, then collapses into its own centre.
  const pulled: Track = moveTrack({ x: pivot.x + pull, y: pivot.y }, { move: { pose: { dx: -pull, opacity: 1 }, ease: "outQuint", fadeShare: 1 }, beat: pullBeat }, { move: shrinkOpaque(), beat: c.shapeExit });
  pieces.push(...sequentialSweep(c, all, run, (span, end) => arcBandPath(0, 0, outer, hole, span.startDeg, end), (span) => (span.share === chosen && all.length > 1 ? pulled : still)));

  const groups: TextGroup[] = [];
  const titleBeat = introSpan(ph, 0.2, 0.46);
  groups.push({ pieces: blockPieces(c, title, "title", left, right, top, c.ink, "center", titleBeat), beat: titleBeat });
  if (c.total !== null) {
    const total = textBlock({ text: c.total, font: c.title, sizePx: SLICE.total * u, minSizePx: SLICE.totalMin * u, maxWidth: 2 * hole * 0.8 }, measure);
    const cap = c.title.capHeight * total.sizePx;
    const beat = introSpan(ph, 0.24, 0.5);
    groups.push({ pieces: blockPieces(c, total, "total", pivot.x, pivot.x, pivot.y - cap / 2, c.ink, "center", beat), beat });
  }
  const placed = column.place(x1, right, pivot.y, chosen ? 0.66 : 0.5, chosen && all.length > 1 ? "wipe" : "rise");
  pieces.push(...placed.shapes, ...inTurns(c, [...groups, ...placed.groups]));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── share-chart-nested-share-tracks ───────────────────────────────────────

/**
 * Three concentric three-quarter tracks open from the top, one per share, outermost first; each fills
 * exactly its share of the track, sweeping on at a staggered start. The quarter left open at the top
 * left holds the aligned label column: each caption reads along its own track's row and ends in the
 * track's share at the row's end, where its arc begins.
 */
const NESTED = { width: 820, radius: 240, band: 36, pitch: 50, title: 40, titleMin: 28, gap: 34, row: 28, columnGap: 22, emptyHeight: 120 } as const;

function nestedShareTracks(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const left = centre.x - (NESTED.width / 2 - PAD) * u;
  const right = centre.x + (NESTED.width / 2 - PAD) * u;
  const title = titleBlock(c, right - left, NESTED.title, NESTED.titleMin, 2);
  const radius = NESTED.radius * u;
  const hasChart = c.rows.length > 0;
  const titleGap = title.height > 0 && hasChart ? NESTED.gap * u : 0;
  const chartHeight = hasChart ? 2 * radius : 0;
  const contentHeight = Math.max(title.height + titleGap + chartHeight, hasChart ? 0 : NESTED.emptyHeight * u);
  const top = centre.y - contentHeight / 2;
  const pivot = { x: right - radius, y: top + title.height + titleGap + radius };
  const columnRight = pivot.x - NESTED.columnGap * u;

  const pieces: Piece[] = [card(c, NESTED.width * u, contentHeight + 2 * PAD * u)];
  const groups: TextGroup[] = [];
  const titleBeat = introSpan(ph, 0.2, 0.46);
  groups.push({ pieces: blockPieces(c, title, "title", left, right, hasChart ? top : centre.y - title.height / 2, c.ink, "center", titleBeat), beat: titleBeat });
  const px = NESTED.row * u;
  c.rows.forEach((share, index) => {
    const outer = radius - index * NESTED.pitch * u;
    const inner = outer - NESTED.band * u;
    const mid = (outer + inner) / 2;
    pieces.push(chartShape(c, `track${share.slot}`, Z.track, pivot, arcBandPath(0, 0, outer, inner, 270, 540), c.idle, introSpan(ph, 0.1 + 0.06 * index, 0.4 + 0.06 * index)));
    if (share.percent > 0) {
      const still = moveTrack(pivot, null, { move: shrinkOpaque(), beat: c.shapeExit });
      pieces.push(...sweep(c, `arc${share.slot}`, still, introSpan(ph, 0.3 + 0.1 * index, 0.78 + 0.08 * index), (p) => arcBandPath(0, 0, outer, inner, 270, 270 + 270 * share.ratio * p), share.colour, 18));
    }
    const value = textBlock({ text: share.readout, font: c.title, sizePx: px, minSizePx: px * 0.8, maxWidth: 150 * u }, measure);
    const valueRoom = value.width > 0 ? value.width + 18 * u : 0;
    const label = textBlock({ text: share.caption, font: c.body, sizePx: px, minSizePx: px * 0.78, maxWidth: Math.max(40 * u, columnRight - left - valueRoom) }, measure);
    const baseline = pivot.y - mid + (c.body.capHeight * px) / 2;
    const beat = introSpan(ph, 0.26 + 0.1 * index, 0.56 + 0.1 * index);
    const enter = { move: rise(10 * u), beat };
    const texts: Piece[] = [];
    // The share prints as its arc lands (the arc ends at 0.78 + 0.08 × index).
    const landedBeat = introSpan(ph, 0.74 + 0.08 * index, Math.min(0.88 + 0.08 * index, 1));
    const landed: Piece[] = [];
    const line = label.lines[0];
    if (line) {
      const at = lineAnchor(line, "start", left, columnRight - valueRoom);
      texts.push(blockTextPiece(label, { id: `row${share.slot}:label`, z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill: c.ink, anchor: at.anchor, track: moveTrack({ x: at.x, y: baseline }, enter, c.textExit), language: input.language }));
    }
    const valueLine = value.lines[0];
    if (valueLine) {
      landed.push(blockTextPiece(value, { id: `row${share.slot}:value`, z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: valueLine.text, fill: c.ink, anchor: "baseline-left", track: moveTrack({ x: columnRight - value.width, y: baseline }, { move: rise(10 * u), beat: landedBeat }, c.textExit), language: input.language }));
    }
    groups.push({ pieces: texts, beat });
    if (landed.length > 0) groups.push({ pieces: landed, beat: landedBeat });
  });
  pieces.push(...inTurns(c, groups));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── share-chart-circular-process ──────────────────────────────────────────

/**
 * A wide card: three arrow-ended sectors, each exactly its share of the ring, chase each other around the
 * title in the open centre; a numbered legend beside the ring gives each step's caption and share. The
 * sectors turn and grow into place one by one, their step numbers appear once they land, then the legend
 * rows reveal.
 */
const CYCLE = { width: 860, radius: 196, band: 70, head: 26, title: 36, titleMin: 24, columnGap: 56, row: 30, rowGap: 22, number: 34, turn: -36 } as const;

/**
 * A ring sector from `startDeg` to `endDeg`, its end an arrowhead (`head`) and its start the matching
 * notch (`notch`), so a chain of sectors interlocks and each still covers exactly its angle: the head
 * pushes into the next sector exactly as far as that sector's notch is cut. Without either, that end is
 * square.
 */
function arrowSectorPath(outer: number, inner: number, startDeg: number, endDeg: number, depth: number, head: boolean, notch: boolean): PathCmd[] {
  const mid = (outer + inner) / 2;
  const depthDeg = (depth / mid) * (180 / Math.PI);
  const tip = polar(0, 0, mid, endDeg + depthDeg);
  const cut = polar(0, 0, mid, startDeg + depthDeg);
  const innerEnd = polar(0, 0, inner, endDeg);
  return [
    ...arcPath(0, 0, outer, startDeg, endDeg),
    ...(head ? ([["L", tip.x, tip.y]] as PathCmd[]) : []),
    ["L", innerEnd.x, innerEnd.y],
    ...arcPath(0, 0, inner, endDeg, startDeg).slice(1),
    ...(notch ? ([["L", cut.x, cut.y]] as PathCmd[]) : []),
    ["Z"],
  ];
}

/** Whether each span is long enough for an arrowhead and a notch (its arc at mid radius at least 2.4 heads long). */
const arrowRoom = (all: readonly Span[], mid: number, depth: number): boolean[] => all.map((span) => ((span.endDeg - span.startDeg) * Math.PI * mid) / 180 >= 2.4 * depth);

function circularProcess(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const cardWidth = c.rows.length > 0 ? CYCLE.width * u : 2 * (CYCLE.radius + PAD) * u;
  const left = centre.x - cardWidth / 2 + PAD * u;
  const right = centre.x + cardWidth / 2 - PAD * u;
  const outer = CYCLE.radius * u;
  const inner = outer - CYCLE.band * u;
  const pivot0 = left + outer;
  const x1 = pivot0 + outer + CYCLE.columnGap * u;
  const rows = c.rows.map((share) => legendRow(c, share, right - x1, CYCLE.row, true));
  const listHeight = rowsHeight(rows, CYCLE.rowGap * u);
  const contentHeight = Math.max(2 * outer, listHeight);
  const pivot = { x: pivot0, y: centre.y };
  const title = wholeWordBlock({ text: field(input, "title").text, font: c.title, sizePx: CYCLE.title * u, minSizePx: CYCLE.titleMin * u, maxWidth: 2 * inner * 0.78, maxLines: 3, lineHeight: 1.12 }, measure);

  const pieces: Piece[] = [card(c, cardWidth, contentHeight + 2 * PAD * u)];
  pieces.push(chartShape(c, "track", Z.track, pivot, ringPath(0, 0, outer, inner), c.idle, introSpan(ph, 0.08, 0.36)));
  const groups: TextGroup[] = [];
  const titleBeat = introSpan(ph, 0.2, 0.46);
  groups.push({ pieces: blockPieces(c, title, "title", pivot.x - inner, pivot.x + inner, pivot.y - title.height / 2 + 0.06 * title.sizePx, c.ink, "center", titleBeat), beat: titleBeat });
  const all = spans(c, 270);
  // A head only where the next sector can take its notch, so a short neighbour never leaves a gap or an overlap.
  const room = arrowRoom(all, (outer + inner) / 2, CYCLE.head * u);
  const headed = all.map((_, index) => room[index]! && room[(index + 1) % all.length]!);
  const numbers: Piece[] = [];
  all.forEach((span, index) => {
    const beat = introSpan(ph, 0.22 + 0.1 * index, 0.52 + 0.1 * index);
    const track = moveTrack(pivot, { move: GROW, beat }, { move: shrinkOpaque(), beat: c.shapeExit });
    pieces.push({
      id: `sector${span.share.slot}`,
      kind: "shape",
      z: Z.fill,
      fromMs: beat.startMs,
      toMs: input.toMs,
      track: { ...track, rz: [[beat.startMs, CYCLE.turn], [beat.startMs + beat.durMs, 0, "outQuint"]] },
      path: arrowSectorPath(outer, inner, span.startDeg, span.endDeg, CYCLE.head * u, headed[index]!, headed[(index + all.length - 1) % all.length]!),
      fill: { colour: span.share.colour },
    });
    // The step number sits on its sector where the sector is long enough to hold it.
    const midRadius = (outer + inner) / 2;
    const digit = textBlock({ text: String(span.share.slot), font: c.title, sizePx: CYCLE.number * u, maxWidth: 2 * CYCLE.number * u }, measure);
    const length = ((span.endDeg - span.startDeg) * Math.PI * midRadius) / 180;
    if (length >= 2.6 * CYCLE.number * u) {
      const at = polar(pivot.x, pivot.y, midRadius, (span.startDeg + span.endDeg) / 2);
      const cap = c.title.capHeight * digit.sizePx;
      numbers.push(blockTextPiece(digit, { id: `sector${span.share.slot}:number`, z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: String(span.share.slot), fill: contrastText(span.share.colour), anchor: "baseline-center", track: moveTrack({ x: at.x, y: at.y + cap / 2 }, { move: rise(8 * u), beat: introSpan(ph, 0.52 + 0.08 * index, 0.7 + 0.08 * index) }, c.textExit), language: input.language }));
    }
  });
  if (numbers.length > 0) groups.push({ pieces: numbers, beat: introSpan(ph, 0.52, 0.86) });
  const placed = placeRows(c, rows, centre.y - listHeight / 2, x1, right, CYCLE.rowGap * u, 0.62, 0.1);
  pieces.push(...placed.shapes, ...inTurns(c, [...groups, ...placed.groups]));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── share-chart-two-shares-one-whole ──────────────────────────────────────

/**
 * A wide card: one ring split from the top, the first share sweeping counter-clockwise down the left,
 * the second clockwise down the right, the title in the open centre and each share's readout and
 * caption on its own side. A populated third share sweeps into the remaining arc afterwards and adds
 * its legend row under the ring.
 */
const SPLIT = { width: 880, radius: 160, band: 52, title: 30, titleMin: 22, side: 36, value: 78, valueMin: 40, label: 28, row: 28, rowWidth: 520, rowGap: 34 } as const;

function twoSharesOneWhole(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const left = centre.x - (SPLIT.width / 2 - PAD) * u;
  const right = centre.x + (SPLIT.width / 2 - PAD) * u;
  const outer = SPLIT.radius * u;
  const inner = outer - SPLIT.band * u;
  const [first, second, third] = [1, 2, 3].map((slot) => c.rows.find((share) => share.slot === slot) ?? null);
  const sideWidth = centre.x - outer - SPLIT.side * u - left;
  const side = (share: Share | null) => {
    if (!share) return null;
    const value = textBlock({ text: share.readout, font: c.title, sizePx: SPLIT.value * u, minSizePx: SPLIT.valueMin * u, maxWidth: sideWidth }, measure);
    const label = wholeWordBlock({ text: share.caption, font: c.body, sizePx: SPLIT.label * u, minSizePx: SPLIT.label * 0.78 * u, maxWidth: sideWidth, maxLines: 2, lineHeight: 1.18 }, measure);
    const cap = value.lines.length > 0 ? c.title.capHeight * value.sizePx : 0;
    const gap = cap > 0 ? 24 * u : 0;
    return { share, value, label, cap, gap, height: cap + gap + label.height };
  };
  const sides = [side(first ?? null), side(second ?? null)];
  const rowWidth = Math.min(right - left, SPLIT.rowWidth * u);
  const thirdRow = third ? legendRow(c, third, rowWidth, SPLIT.row) : null;
  const rowRoom = thirdRow ? SPLIT.rowGap * u + thirdRow.height : 0;
  const contentHeight = Math.max(2 * outer + rowRoom, ...sides.map((entry) => entry?.height ?? 0));
  const top = centre.y - contentHeight / 2;
  const pivot = { x: centre.x, y: top + outer };
  const title = wholeWordBlock({ text: field(input, "title").text, font: c.title, sizePx: SPLIT.title * u, minSizePx: SPLIT.titleMin * u, maxWidth: 2 * inner * 0.8, maxLines: 3, lineHeight: 1.12 }, measure);

  const pieces: Piece[] = [card(c, SPLIT.width * u, contentHeight + 2 * PAD * u)];
  pieces.push(chartShape(c, "track", Z.track, pivot, ringPath(0, 0, outer, inner), c.idle, introSpan(ph, 0.08, 0.36)));
  const still = moveTrack(pivot, null, { move: shrinkOpaque(), beat: c.shapeExit });
  const r1 = first?.ratio ?? 0;
  const r2 = second?.ratio ?? 0;
  const r3 = third?.ratio ?? 0;
  const apart = introSpan(ph, 0.3, 0.78);
  if (r1 > 0) pieces.push(...sweep(c, "sector1", still, apart, (p) => arcBandPath(0, 0, outer, inner, 270 - 360 * r1 * p, 270), first!.colour, 18));
  if (r2 > 0) pieces.push(...sweep(c, "sector2", still, apart, (p) => arcBandPath(0, 0, outer, inner, 270, 270 + 360 * r2 * p), second!.colour, 18));
  if (r3 > 0) pieces.push(...sweep(c, "sector3", still, introSpan(ph, 0.62, 0.92), (p) => arcBandPath(0, 0, outer, inner, 270 + 360 * r2, 270 + 360 * (r2 + r3 * p)), third!.colour, 12));

  const groups: TextGroup[] = [];
  const titleBeat = introSpan(ph, 0.2, 0.46);
  groups.push({ pieces: blockPieces(c, title, "title", pivot.x - inner, pivot.x + inner, pivot.y - title.height / 2 + 0.06 * title.sizePx, c.ink, "center", titleBeat), beat: titleBeat });
  sides.forEach((entry, index) => {
    if (!entry) return;
    const x1 = index === 0 ? left : centre.x + outer + SPLIT.side * u;
    const x2 = x1 + sideWidth;
    const y = pivot.y - entry.height / 2;
    const beat = introSpan(ph, 0.56 + 0.08 * index, 0.82 + 0.08 * index);
    groups.push({ pieces: [...blockPieces(c, entry.value, `side${entry.share.slot}:value`, x1, x2, y, readoutInk(c, entry.share), "center", beat), ...blockPieces(c, entry.label, `side${entry.share.slot}:label`, x1, x2, y + entry.cap + entry.gap, c.muted, "center", beat)], beat });
  });
  if (thirdRow) {
    const placed = placeRows(c, [thirdRow], pivot.y + outer + SPLIT.rowGap * u, centre.x - rowWidth / 2, centre.x + rowWidth / 2, 0, 0.7, 0);
    pieces.push(...placed.shapes);
    groups.push(...placed.groups);
  }
  pieces.push(...inTurns(c, groups));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── share-chart-where-the-budget-goes ─────────────────────────────────────

/**
 * A tall card: the title and the total over three budget lanes. Each lane's segment starts where the
 * previous lane's ended and runs exactly its share of the track, so the lanes read as the whole split in
 * order; each lane's caption and share arrive alongside its segment.
 */
const BUDGET = { width: 760, title: 36, titleMin: 26, total: 112, totalMin: 48, totalGap: 22, lanesGap: 40, label: 30, labelGap: 14, bar: 28, laneGap: 30 } as const;

function whereTheBudgetGoes(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const { measure } = input;
  const left = centre.x - (BUDGET.width / 2 - PAD) * u;
  const right = centre.x + (BUDGET.width / 2 - PAD) * u;
  const width = right - left;
  const title = titleBlock(c, width, BUDGET.title, BUDGET.titleMin, 2);
  const total = textBlock({ text: c.total ?? "", font: c.title, sizePx: BUDGET.total * u, minSizePx: BUDGET.totalMin * u, maxWidth: width }, measure);
  const totalCap = total.lines.length > 0 ? c.title.capHeight * total.sizePx : 0;
  const px = BUDGET.label * u;
  const labelCap = c.body.capHeight * px;
  const lane = labelCap + 0.24 * px + BUDGET.labelGap * u + BUDGET.bar * u;
  const lanesHeight = c.rows.length > 0 ? c.rows.length * lane + (c.rows.length - 1) * BUDGET.laneGap * u : 0;
  const totalGap = title.height > 0 && totalCap > 0 ? BUDGET.totalGap * u : 0;
  const head = title.height + totalGap + totalCap;
  const lanesGap = head > 0 && lanesHeight > 0 ? BUDGET.lanesGap * u : 0;
  const contentHeight = Math.max(head + lanesGap + lanesHeight, 60 * u);
  const top = centre.y - contentHeight / 2;

  const pieces: Piece[] = [card(c, BUDGET.width * u, contentHeight + 2 * PAD * u)];
  const groups: TextGroup[] = [];
  const titleBeat = introSpan(ph, 0.2, 0.42);
  groups.push({ pieces: blockPieces(c, title, "title", left, right, top, c.muted, "start", titleBeat), beat: titleBeat });
  const totalBeat = introSpan(ph, 0.24, 0.5);
  groups.push({ pieces: blockPieces(c, total, "total", left, right, top + title.height + totalGap, c.ink, "start", totalBeat), beat: totalBeat });
  const radius = (BUDGET.bar / 2) * u;
  let before = 0;
  let y = top + head + lanesGap;
  c.rows.forEach((share, index) => {
    const value = textBlock({ text: share.readout, font: c.title, sizePx: px, minSizePx: px * 0.8, maxWidth: 160 * u }, measure);
    const valueRoom = value.width > 0 ? value.width + 20 * u : 0;
    const label = textBlock({ text: share.caption, font: c.body, sizePx: px, minSizePx: px * 0.78, maxWidth: width - valueRoom }, measure);
    const rtl = label.direction === "rtl";
    const baseline = y + labelCap;
    const barTop = y + labelCap + 0.24 * px + BUDGET.labelGap * u;
    const barMid = barTop + radius;
    const grow = introSpan(ph, 0.36 + 0.13 * index, 0.7 + 0.1 * index);
    pieces.push(chartShape(c, `lane${share.slot}`, Z.track, { x: centre.x, y: barMid }, roundedRectPath(-width / 2, -radius, width, 2 * radius, radius), c.idle, introSpan(ph, 0.16 + 0.06 * index, 0.42 + 0.06 * index)));
    if (share.percent > 0) {
      // Exactly its share of the track, from where the previous share ended; its corners never lengthen it.
      const x1 = left + width * before;
      const segment = width * share.ratio;
      const box = { x1, y1: barTop, x2: x1 + segment, y2: barTop + 2 * radius };
      pieces.push({
        id: `segment${share.slot}`,
        kind: "shape",
        z: Z.fill,
        fromMs: input.fromMs,
        toMs: input.toMs,
        track: { x: [[input.fromMs, x1]], y: [[input.fromMs, barTop]] },
        path: roundedRectPath(0, 0, segment, 2 * radius, Math.min(radius, segment / 2)),
        fill: { colour: share.colour },
        clip: growClip(box, "left", grow, c.shapeExit),
      });
    }
    before += share.ratio;
    const beat = introSpan(ph, 0.32 + 0.13 * index, 0.6 + 0.12 * index);
    const enter = { move: rise(10 * u), beat };
    const texts: Piece[] = [];
    // The share prints as its segment lands (the segment ends at 0.7 + 0.1 × index).
    const landedBeat = introSpan(ph, 0.66 + 0.1 * index, Math.min(0.82 + 0.09 * index, 1));
    const landed: Piece[] = [];
    const line = label.lines[0];
    if (line) {
      const at = lineAnchor(line, "start", rtl ? left + valueRoom : left, rtl ? right : right - valueRoom);
      texts.push(blockTextPiece(label, { id: `row${share.slot}:label`, z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill: c.ink, anchor: at.anchor, track: moveTrack({ x: at.x, y: baseline }, enter, c.textExit), language: input.language }));
    }
    const valueLine = value.lines[0];
    if (valueLine) {
      landed.push(blockTextPiece(value, { id: `row${share.slot}:value`, z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: valueLine.text, fill: c.ink, anchor: "baseline-left", track: moveTrack({ x: rtl ? left : right - value.width, y: baseline }, { move: rise(10 * u), beat: landedBeat }, c.textExit), language: input.language }));
    }
    groups.push({ pieces: texts, beat });
    if (landed.length > 0) groups.push({ pieces: landed, beat: landedBeat });
    y += lane + BUDGET.laneGap * u;
  });
  pieces.push(...inTurns(c, groups));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "share-chart-open-donut-summary": openDonutSummary,
  "share-chart-pie-with-one-answer": pieWithOneAnswer,
  "share-chart-slice-pulled-out": slicePulledOut,
  "share-chart-nested-share-tracks": nestedShareTracks,
  "share-chart-circular-process": circularProcess,
  "share-chart-two-shares-one-whole": twoSharesOneWhole,
  "share-chart-where-the-budget-goes": whereTheBudgetGoes,
};

export const shareChartProgram: GraphicProgram = {
  family: "share-chart",
  build: (input) => (VARIANTS[input.variant] ?? openDonutSummary)(input),
};
