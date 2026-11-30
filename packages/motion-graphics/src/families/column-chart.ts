import { ellipsePath, type Frames, type PathCmd, type Piece, polygonPath, roundedRectPath, type ShapePiece, starPath, type Track } from "@narriflow/caption-scene";
import type { ParsedGraphicNumber, ResolvedGraphicField } from "@narriflow/validators";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  along,
  arrowheadPath,
  type Beat,
  blockTextPiece,
  type ChartScale,
  chartScale,
  combine,
  contrastText,
  drawnPath,
  fade,
  fadeFrames,
  fadeScale,
  flattenCubics,
  type GraphicFace,
  graphicFace,
  growingBar,
  introSpan,
  layeredTracks,
  lineAnchor,
  mixColour,
  type Move,
  moveTrack,
  mutedText,
  neutralTrack,
  numberText,
  originFor,
  outroSpan,
  panel,
  pathEnd,
  type Phases,
  phases,
  pop,
  popOpaque,
  restBox,
  rise,
  rule,
  sequentialFades,
  shiftFrames,
  shrink,
  shrinkOpaque,
  sink,
  softShadow,
  type TextBlock,
  textBlock,
  wholeWordBlock,
  wipeClip,
} from "../kit";

/**
 * column-chart: four labelled results, each with a primary value, an optional comparison and an
 * optional third series, drawn as columns, rows, ranges or contribution steps (families.md §45).
 *
 * - `column-chart-soft-column-chart`: broad soft columns on one zero baseline, values riding their
 *   tops (the strongest in a highlight pill); comparison and third series add thin companion columns.
 * - `column-chart-stacked-totals`: the entered series stack bottom to top (primary, comparison,
 *   third; values below zero stack downwards) and the computed total lands above each column.
 * - `column-chart-funnel-steps`: centred stage capsules, widths by value, open from their centres top
 *   to bottom; comparisons are thin companion capsules, the third series a pair of end markers.
 * - `column-chart-grouped-mini-columns`: adjacent primary/comparison columns rise cluster by cluster,
 *   both values riding their tops, and a star lands over the strongest result.
 * - `column-chart-contribution-staircase`: a start column, floating contribution steps joined by
 *   connector rules, and the last entered value as its own total column from zero.
 * - `column-chart-capsule-score-rows`: label, visible track and a growing rounded fill per row; the
 *   comparison is a thin companion track under it, the third series a marker on the track.
 * - `column-chart-distribution-skyline`: four broad adjacent bins grow centre-out, with label and
 *   value captions under the baseline; companions are level marks on the bins.
 * - `column-chart-growth-sweep`: columns rise in sequence, then a broad arrow sweeps above them to
 *   the endpoint result, which settles in a badge.
 * - `column-chart-floating-capsule-range`: vertical tracks hold capsules stretched between the
 *   primary and comparison values; the third series is a marker on the track.
 * - `column-chart-left-versus-right`: label chips on a central spine, primary bars growing left and
 *   comparison bars growing right; the third series is a marker on the primary side.
 *
 * Numbers: every geometry reads exactly the number its readout prints. Columns, steps, bins and rows
 * share one scale with an honest zero baseline (a negative value goes the other way); funnel widths
 * and mirrored bar lengths cannot be negative, so they clamp at zero and print the clamped value.
 * Fills keep their true scaled length. A comparison or third-series value nobody can read off a
 * geometry is printed in a swatch line under its category, so every entered value stays labelled;
 * nothing is invented (the stacked total is the sum of the entered segments, nothing else is computed).
 *
 * Colours: Accent is the primary series, Comparison the comparison series, and the third series a
 * grey derived from Text. A layout's one highlighted result (the strongest value, the funnel's last
 * stage, the staircase total, the growth endpoint) takes the Comparison colour while no comparison is
 * drawn, and the accent once one is, so the Comparison colour only ever means one thing on screen.
 *
 * A row collapses only when its label and all three values are blank; a value with no label gets a
 * neutral `#n`. Motion: the card rises, the title and the baseline or tracks follow, the geometry
 * grows in turn with its readouts riding along, a secondary mark lands last, all inside the intro;
 * nothing moves in the hold. On the way out text and marks go first, geometry shrinks back to its
 * baseline, then rules and tracks, then the card, so no two translucent pieces ever stack.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const SLOTS = [1, 2, 3, 4].map((n) => ({ label: `bar${n}Label`, primary: `bar${n}Value`, compare: `bar${n}Compare`, extra: `bar${n}Extra` }));

const TIMING = { introMs: 800, outroMs: 320 } as const;
const CARD = { width: 820, radius: 32, padX: 50, padTop: 50, padBottom: 52, minHeight: 200 } as const;
const TITLE = { size: 44, min: 32, lines: 2, lineHeight: 1.2, gap: 40 } as const;
const Z = { card: 0, track: 1, rule: 2, bar: 3, companion: 4, connector: 5, marker: 6, text: 8, pill: 9, pillText: 10 } as const;
/** Caption lines under a category: nominal sizes keep every slot's baselines aligned. */
const CAPTION = { label: 28, value: 30, legend: 22, min: 15, spacing: 12, gap: 24 } as const;
const SWATCH = { size: 14, radius: 4, gap: 10 } as const;
const READOUT = { size: 30, small: 26, min: 15, gap: 12 } as const;
const PILL = { padX: 16, padY: 11 } as const;
const PLOT_H = 360;
const RULE_W = 3;
const DIAMOND = 11;

// ─── Data ──────────────────────────────────────────────────────────────────

type Series = "primary" | "compare" | "extra";

interface Entry {
  readonly parsed: ParsedGraphicNumber | null;
  readonly value: number | null;
}

interface Row {
  /** The row's slot, 0-based. */
  readonly index: number;
  /** The typed label, or `#n` when only values were entered. */
  readonly caption: string;
  readonly primary: Entry;
  readonly compare: Entry;
  readonly extra: Entry;
}

function entryOf(field: ResolvedGraphicField | undefined): Entry {
  const parsed = field && field.text.trim() !== "" ? field.number : null;
  return { parsed, value: parsed ? parsed.value : null };
}

/** The rows in slot order: a slot is drawn when its label or any of its three values is entered. */
function rowsOf(input: GraphicBuildInput): Row[] {
  return SLOTS.flatMap((slot, index) => {
    const label = (input.fields[slot.label]?.text ?? "").trim();
    const row: Row = { index, caption: label === "" ? `#${index + 1}` : label, primary: entryOf(input.fields[slot.primary]), compare: entryOf(input.fields[slot.compare]), extra: entryOf(input.fields[slot.extra]) };
    return label === "" && row.primary.value === null && row.compare.value === null && row.extra.value === null ? [] : [row];
  });
}

const CURRENCY = /^\p{Sc}+$/u;

/** A number with the unit: a currency symbol leads (`-$15`), a symbol or letter follows tight (`64%`), a word follows spaced. */
function withUnit(core: string, unit: string): string {
  const trimmed = unit.trim();
  if (core === "" || trimmed === "") return core;
  if (CURRENCY.test(trimmed)) {
    const sign = /^[+\-−]/u.exec(core)?.[0] ?? "";
    return `${sign}${trimmed}${core.slice(sign.length)}`;
  }
  return `${core}${/^\p{L}{2}/u.test(trimmed) ? " " : ""}${trimmed}`;
}

/** An entry's readout at `value` (its geometry's value: the entered one, or a clamped one); "" when unset. */
function readout(f: Frame, entry: Entry, value: number | null = entry.value, signed = false): string {
  if (!entry.parsed || value === null) return "";
  const core = numberText(entry.parsed, value);
  return withUnit(`${signed && value > 0 && !core.trimStart().startsWith("+") ? "+" : ""}${core}`, f.unit);
}

/** The sum of the entered entries, formatted with their widest precision (shared affixes kept); "" when none. */
function totalReadout(f: Frame, entries: readonly Entry[]): string {
  const parts = entries.flatMap((entry) => (entry.parsed ? [entry.parsed] : []));
  const first = parts[0];
  if (!first) return "";
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  const shared = parts.every((part) => part.prefix === first.prefix && part.suffix === first.suffix);
  const parsed: ParsedGraphicNumber = {
    prefix: shared ? first.prefix : "",
    suffix: shared ? first.suffix : "",
    value: total,
    decimals: Math.max(...parts.map((part) => part.decimals)),
    grouping: parts.some((part) => part.grouping),
  };
  return withUnit(numberText(parsed, total), f.unit);
}

const clampZero = (value: number | null): number | null => (value === null ? null : Math.max(0, value));

/** The row indexes holding the largest primary value (every tied row). */
function strongest(rows: readonly Row[]): ReadonlySet<number> {
  const values = rows.flatMap((row) => (row.primary.value === null ? [] : [row.primary.value]));
  if (values.length === 0) return new Set();
  const top = Math.max(...values);
  return new Set(rows.filter((row) => row.primary.value === top).map((row) => row.index));
}

// ─── Frame ─────────────────────────────────────────────────────────────────

interface Frame {
  readonly input: GraphicBuildInput;
  readonly ph: Phases;
  readonly u: number;
  readonly panelColour: string;
  readonly ink: string;
  readonly muted: string;
  readonly accent: string;
  readonly secondary: string;
  /** The third series: a grey derived from the text colour. */
  readonly third: string;
  /** The one highlighted result: the Comparison colour unless a comparison is drawn. */
  readonly highlight: string;
  readonly hasCompare: boolean;
  readonly hasExtra: boolean;
  readonly titleBold: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly rows: readonly Row[];
  readonly unit: string;
  readonly left: number;
  readonly right: number;
  readonly inner: number;
  readonly textMove: Move;
  readonly textExit: Beat;
}

function frame(input: GraphicBuildInput): Frame {
  const { u, colours } = input;
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const rows = rowsOf(input);
  const hasCompare = rows.some((row) => row.compare.value !== null);
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const inner = (CARD.width - 2 * CARD.padX) * u;
  return {
    input,
    ph,
    u,
    panelColour,
    ink,
    muted: mutedText(ink, panelColour, 0.4),
    accent: colours.accent!,
    secondary: colours.secondary!,
    third: mixColour(ink, panelColour, 0.42),
    highlight: hasCompare ? colours.accent! : colours.secondary!,
    hasCompare,
    hasExtra: rows.some((row) => row.extra.value !== null),
    titleBold: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    rows,
    unit: input.fields.unit?.text ?? "",
    left: input.centerPx.x - inner / 2,
    right: input.centerPx.x + inner / 2,
    inner,
    textMove: combine(sink(10 * u), fade()),
    textExit: outroSpan(ph, 0, 0.36),
  };
}

const capOf = (block: TextBlock) => block.font.capHeight * block.sizePx;
/** A one-line block's height: cap top to just under the baseline. */
const lineHeightOf = (block: TextBlock) => (block.lines.length > 0 ? capOf(block) + 0.24 * block.sizePx : 0);
const seriesColour = (f: Frame, series: Series) => (series === "primary" ? f.accent : series === "compare" ? f.secondary : f.third);
const entryOfRow = (row: Row, series: Series) => row[series];
const exitShrink = (f: Frame) => outroSpan(f.ph, 0.1, 0.5);
const markExit = (f: Frame) => outroSpan(f.ph, 0, 0.3);
const ruleExit = (f: Frame) => outroSpan(f.ph, 0.4, 0.6);
const trackExit = (f: Frame) => outroSpan(f.ph, 0.42, 0.6);

/** One line of text, at most `maxWidth` wide (shrinking to the floor, then cut). */
const oneLine = (f: Frame, text: string, font: GraphicFace, size: number, maxWidth: number, min: number = CAPTION.min): TextBlock =>
  textBlock({ text, font, sizePx: size * f.u, minSizePx: Math.min(size, min) * f.u, maxWidth: Math.max(1, maxWidth) }, f.input.measure);

/** The width a readout may take beside a neighbour: its slot less the text extent's side padding (0.35 em each side) and a hair. */
const fitWidth = (f: Frame, slot: number, size: number) => slot - 0.8 * size * f.u - 6 * f.u;

// ─── Card and title ────────────────────────────────────────────────────────

/** The card sized to `chartHeight` under the title, and the title. Returns the chart's top. */
function cardAndTitle(f: Frame, chartHeight: number, pieces: Piece[]): number {
  const { u, ph, input } = f;
  // Whole words first: a word that fits at a smaller allowed size shrinks rather than splitting.
  const titleBlock = wholeWordBlock(
    { text: input.fields.title?.text ?? "", font: f.titleBold, sizePx: TITLE.size * u, minSizePx: TITLE.min * u, maxWidth: f.inner, maxLines: TITLE.lines, lineHeight: TITLE.lineHeight },
    input.measure,
  );
  const titleHeight = titleBlock.lines.length > 0 ? titleBlock.height : 0;
  const gap = titleHeight > 0 && chartHeight > 0 ? TITLE.gap * u : 0;
  const contentHeight = titleHeight + gap + chartHeight;
  const cardHeight = Math.max(CARD.minHeight * u, contentHeight + (CARD.padTop + CARD.padBottom) * u);
  const contentTop = input.centerPx.y - contentHeight / 2;
  pieces.push(panel({
    id: "card",
    z: Z.card,
    fromMs: input.fromMs,
    toMs: input.toMs,
    width: CARD.width * u,
    height: cardHeight,
    radius: CARD.radius * u,
    fill: f.panelColour,
    shadow: softShadow(u),
    track: moveTrack(input.centerPx, { move: { ...combine(rise(40 * u), fadeScale(0.95)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.45) }, { move: shrink(0.95), beat: outroSpan(ph, 0.6, 1) }),
  }));
  const enter = introSpan(ph, 0.18, 0.56);
  const fades = sequentialFades(enter, f.textExit, titleBlock.lines.length);
  titleBlock.lines.forEach((line, index) => {
    const at = lineAnchor(line, "start", f.left, f.right);
    pieces.push(blockTextPiece(titleBlock, {
      id: `title:${index}`,
      z: Z.text,
      fromMs: input.fromMs,
      toMs: input.toMs,
      text: line.text,
      fill: f.ink,
      anchor: at.anchor,
      track: { ...moveTrack({ x: at.x, y: contentTop + line.baseline }, { move: rise(18 * u), beat: enter }, { move: f.textMove, beat: f.textExit }), o: fadeFrames(fades[index]!.fadeIn, fades[index]!.fadeOut) },
      language: input.language,
    }));
  });
  return contentTop + titleHeight + gap;
}

// ─── Caption columns ───────────────────────────────────────────────────────

/** One caption line: a block drawn in `fill`, after a swatch of `swatch` when given. `size` is its nominal size (u). */
interface CaptionLine {
  readonly block: TextBlock;
  readonly size: number;
  readonly fill: string;
  readonly swatch: string | null;
}

/** A column's height from its nominal line sizes (blank lines keep their place, so slots align). */
function columnHeight(f: Frame, lines: readonly CaptionLine[]): number {
  return lines.reduce((sum, line, index) => sum + (index > 0 ? CAPTION.spacing * f.u : 0) + (line.block.font.capHeight + 0.24) * line.size * f.u, 0);
}

/** The label line of a category, fitted to `width`. */
const labelLine = (f: Frame, row: Row, width: number, fill: string = f.muted, size: number = CAPTION.label): CaptionLine => ({
  block: oneLine(f, row.caption, f.body, size, fitWidth(f, width, size)),
  size,
  fill,
  swatch: null,
});

/** A swatch line for one series' readout, fitted to `width` (its swatch included). */
function legendLine(f: Frame, series: Series, text: string, width: number): CaptionLine {
  const room = fitWidth(f, width, CAPTION.legend) - (SWATCH.size + SWATCH.gap) * f.u;
  return { block: oneLine(f, text, f.body, CAPTION.legend, room), size: CAPTION.legend, fill: f.muted, swatch: seriesColour(f, series) };
}

/** Swatch lines for `series` that the chart draws anywhere (blank in this row: an empty line keeps the place). */
const legendLines = (f: Frame, row: Row, series: readonly Series[], width: number, clamped = false): CaptionLine[] =>
  series
    .filter((name) => (name === "compare" ? f.hasCompare : name === "extra" ? f.hasExtra : true))
    .map((name) => legendLine(f, name, readout(f, entryOfRow(row, name), clamped ? clampZero(entryOfRow(row, name).value) : entryOfRow(row, name).value), width));

const swatchPath = (f: Frame) => roundedRectPath((-SWATCH.size / 2) * f.u, (-SWATCH.size / 2) * f.u, SWATCH.size * f.u, SWATCH.size * f.u, SWATCH.radius * f.u);

/**
 * A caption column from `top` between `x1` and `x2`: lines rise in together over `enter` and fade in
 * turn (their extents may meet), leaving in reverse; swatches pop at full opacity with their line.
 */
function pushColumn(f: Frame, id: string, lines: readonly CaptionLine[], x1: number, x2: number, align: "center" | "start", top: number, enter: Beat, pieces: Piece[]): void {
  const { u, input } = f;
  let cursor = top;
  const placed: { line: CaptionLine; baseline: number }[] = [];
  lines.forEach((line, index) => {
    if (index > 0) cursor += CAPTION.spacing * u;
    const baseline = cursor + line.block.font.capHeight * line.size * u;
    cursor = baseline + 0.24 * line.size * u;
    if (line.block.lines[0]) placed.push({ line, baseline });
  });
  const turns = sequentialFades(enter, f.textExit, placed.length);
  placed.forEach(({ line, baseline }, index) => {
    const text = line.block.lines[0]!;
    const swatch = line.swatch ? (SWATCH.size + SWATCH.gap) * u : 0;
    let x: number;
    let anchor: "baseline-left" | "baseline-center";
    if (swatch === 0) {
      ({ x, anchor } = lineAnchor(text, align, x1, x2));
    } else {
      x = align === "center" ? (x1 + x2) / 2 - (swatch + text.width) / 2 + swatch : x1 + swatch;
      anchor = "baseline-left";
    }
    const turn = turns[index]!;
    pieces.push(blockTextPiece(line.block, {
      id: `${id}:${index}`,
      z: Z.text,
      fromMs: input.fromMs,
      toMs: input.toMs,
      text: text.text,
      fill: line.fill,
      anchor,
      track: { ...moveTrack({ x, y: baseline }, { move: rise(10 * u), beat: enter }, { move: f.textMove, beat: f.textExit }), o: fadeFrames(turn.fadeIn, turn.fadeOut) },
      language: input.language,
    }));
    if (line.swatch) {
      const centre = { x: x - SWATCH.gap * u - (SWATCH.size / 2) * u, y: baseline - (line.block.font.capHeight * line.block.sizePx) / 2 };
      pieces.push(markPiece(f, `${id}:swatch:${index}`, centre, swatchPath(f), line.swatch, { startMs: turn.fadeIn.startMs, durMs: Math.max(turn.fadeIn.durMs, enter.durMs * 0.4) }));
    }
  });
}

/** A small opaque mark (swatch, diamond, star, dot) popping in over `enter` and shrinking away first on the way out. */
function markPiece(f: Frame, id: string, centre: { x: number; y: number }, path: PathCmd[], fill: string, enter: Beat, stroke: { widthPx: number; colour: string } | null = null): ShapePiece {
  const end = Math.min(enter.startMs + enter.durMs, f.ph.introEnd);
  return {
    id,
    kind: "shape",
    z: Z.marker,
    fromMs: f.input.fromMs,
    toMs: f.input.toMs,
    track: moveTrack(centre, { move: popOpaque(0), beat: { startMs: enter.startMs, durMs: Math.max(1, end - enter.startMs) } }, { move: shrinkOpaque(), beat: markExit(f) }),
    path,
    fill: { colour: fill },
    ...(stroke ? { stroke } : {}),
  };
}

const diamondPath = (r: number): PathCmd[] => polygonPath([[0, -r], [r, 0], [0, r], [-r, 0]]);
/** The third series' marker: a grey diamond ringed in the panel colour, so it reads on a fill or a track. */
const diamond = (f: Frame, id: string, centre: { x: number; y: number }, enter: Beat) =>
  markPiece(f, id, centre, diamondPath(DIAMOND * f.u), f.third, enter, { widthPx: 3 * f.u, colour: f.panelColour });

// ─── Readouts ──────────────────────────────────────────────────────────────

/**
 * A readout centred on `x` riding a vertical bar end (`endFrames`, canvas y), above it (`up`) or below
 * it, fading in over `[fadeFrom, fadeTo]` of the bar's `beat` and out with the text where it rests.
 */
function riderV(f: Frame, id: string, block: TextBlock, x: number, endFrames: Frames, up: boolean, beat: Beat, fill: string, pieces: Piece[], fadeFrom = 0.3, fadeTo = 0.75): void {
  const line = block.lines[0];
  if (!line) return;
  const offset = up ? -READOUT.gap * f.u - 0.24 * block.sizePx : READOUT.gap * f.u + capOf(block);
  pieces.push(blockTextPiece(block, {
    id,
    z: Z.text,
    fromMs: f.input.fromMs,
    toMs: f.input.toMs,
    text: line.text,
    fill,
    anchor: "baseline-center",
    track: { x: [[f.input.fromMs, x]], y: shiftFrames(endFrames.slice(0, 2), offset), o: fadeFrames({ startMs: beat.startMs + beat.durMs * fadeFrom, durMs: beat.durMs * (fadeTo - fadeFrom) }, f.textExit) },
    language: f.input.language,
  }));
}

/** A readout centred at `x` riding a horizontal bar end (`endFrames`, canvas x) on the side given. */
function riderH(f: Frame, id: string, block: TextBlock, endFrames: Frames, side: "left" | "right", centreY: number, beat: Beat, pieces: Piece[]): void {
  const line = block.lines[0];
  if (!line) return;
  const offset = side === "right" ? READOUT.gap * f.u : -READOUT.gap * f.u - line.width;
  pieces.push(blockTextPiece(block, {
    id,
    z: Z.text,
    fromMs: f.input.fromMs,
    toMs: f.input.toMs,
    text: line.text,
    fill: f.ink,
    anchor: "baseline-left",
    track: { x: shiftFrames(endFrames.slice(0, 2), offset), y: [[f.input.fromMs, centreY + capOf(block) / 2]], o: fadeFrames({ startMs: beat.startMs + beat.durMs * 0.3, durMs: beat.durMs * 0.45 }, f.textExit) },
    language: f.input.language,
  }));
}

/** A pill (backing and one line) whose pivot follows `geometry`; the backing fades in before its text and leaves after it. */
function pillPieces(f: Frame, id: string, block: TextBlock, geometry: Track, fill: string, fadeIn: Beat, pieces: Piece[]): void {
  const line = block.lines[0];
  if (!line) return;
  const { u, input } = f;
  const cap = capOf(block);
  const width = line.width + 2 * PILL.padX * u;
  const height = cap + 2 * PILL.padY * u;
  const { backing, foreground } = layeredTracks(geometry, fadeIn, f.textExit);
  pieces.push(panel({ id, z: Z.pill, fromMs: input.fromMs, toMs: input.toMs, width, height, radius: height / 2, fill, track: backing }));
  pieces.push(blockTextPiece(block, {
    id: `${id}:text`,
    z: Z.pillText,
    fromMs: input.fromMs,
    toMs: input.toMs,
    text: line.text,
    fill: contrastText(fill),
    anchor: "baseline-center",
    track: foreground,
    origin: originFor({ x: 0, y: 0 }, { x: 0, y: cap / 2 }),
    language: input.language,
  }));
}

const pillHeight = (f: Frame, block: TextBlock) => (block.lines[0] ? capOf(block) + 2 * PILL.padY * f.u : 0);
const pillWidth = (f: Frame, block: TextBlock) => (block.lines[0] ? block.lines[0].width + 2 * PILL.padX * f.u : 0);
/** Height a readout takes beyond its bar end, gap included. */
const readoutReach = (f: Frame, block: TextBlock) => (block.lines[0] ? READOUT.gap * f.u + lineHeightOf(block) : 0);

// ─── Vertical plots ────────────────────────────────────────────────────────

/** A vertical value axis in local y: 0 is the plot's top, `PLOT_H × u` its bottom. */
interface VPlot {
  readonly scale: ChartScale | null;
  readonly height: number;
  /** Local y of the zero baseline. */
  readonly zero: number;
  /** Local y of a value (clamped into the plot). */
  at(value: number): number;
}

function vplot(f: Frame, values: readonly (number | null)[]): VPlot {
  const scale = chartScale(values);
  const height = PLOT_H * f.u;
  return {
    scale,
    height,
    zero: scale ? height * (1 - scale.zero) : height,
    at: (value) => (scale ? height * (1 - Math.min(1, Math.max(0, scale.at(value)))) : height),
  };
}

/** Slot centres across the inner width for `n` slots, and the slot width. */
function slotsOf(f: Frame, n: number): { slot: number; centre: (order: number) => number } {
  const slot = f.inner / Math.max(1, n);
  return { slot, centre: (order) => f.left + slot * (order + 0.5) };
}

/**
 * The vertical chart frame: room above the plot for what reaches over its top (`overTop`, local
 * extents above 0) and below it (`underBottom`), the captions under the baseline, the card and the
 * title. Returns the canvas y of the plot's top and of the captions' top.
 */
function placeVertical(f: Frame, plot: VPlot, extents: readonly { y1: number; y2: number }[], captionHeight: number, pieces: Piece[]): { plotTop: number; captionTop: number } {
  const over = Math.max(0, ...extents.map((extent) => -extent.y1));
  const under = Math.max(0, ...extents.map((extent) => extent.y2 - plot.height));
  const chartHeight = f.rows.length > 0 ? over + plot.height + under + (captionHeight > 0 ? CAPTION.gap * f.u + captionHeight : 0) : 0;
  const chartTop = cardAndTitle(f, chartHeight, pieces);
  const plotTop = chartTop + over;
  return { plotTop, captionTop: plotTop + plot.height + under + CAPTION.gap * f.u };
}

/** The zero baseline across the plot, wiped in left to right and away after the geometry. */
function baselineRule(f: Frame, y: number, pieces: Piece[], x1 = f.left, x2 = f.right): void {
  const reach = RULE_W * f.u;
  pieces.push(rule({
    id: "baseline",
    z: Z.rule,
    fromMs: f.input.fromMs,
    toMs: f.input.toMs,
    x1,
    y1: y,
    x2,
    y2: y,
    width: RULE_W * f.u,
    colour: neutralTrack(f.panelColour, f.ink, 0.24),
    clip: wipeClip({ x1: x1 - reach, y1: y - reach, x2: x2 + reach, y2: y + reach }, "left", introSpan(f.ph, 0.16, 0.38), ruleExit(f)),
  }));
}

/** A column from canvas y `base` to `end` (the bar end); returns its end frames (`end` held when it has no length). */
function column(f: Frame, id: string, x: number, width: number, base: number, end: number, radius: number, fill: string, beat: Beat, pieces: Piece[], squareBase = true, z: number = Z.bar): Frames {
  if (Math.abs(end - base) <= 0.5) return [[beat.startMs, base]];
  const bar = growingBar({ id, z, fromMs: f.input.fromMs, toMs: f.input.toMs, orientation: "vertical", base, end, cross: x, thickness: width, radius, squareBase, fill, grow: beat, shrink: exitShrink(f) });
  pieces.push(bar.piece);
  return bar.endFrames;
}

/** A capsule that opens from its centre along x or y over `enter` (rounded clip), and closes back on the way out. */
function spreadingCapsule(f: Frame, id: string, z: number, centre: { x: number; y: number }, axis: "x" | "y", length: number, thickness: number, fill: string, enter: Beat): ShapePiece | null {
  if (length <= 0.5) return null;
  const half = length / 2;
  const t = thickness / 2;
  const exit = exitShrink(f);
  const open = (sign: number): Frames => [[enter.startMs, 0], [enter.startMs + enter.durMs, sign * half, "outQuint"], [exit.startMs, sign * half], [exit.startMs + exit.durMs, 0, "in"]];
  const still = (value: number): Frames => [[enter.startMs, value]];
  return {
    id,
    kind: "shape",
    z,
    fromMs: f.input.fromMs,
    toMs: f.input.toMs,
    track: { x: [[f.input.fromMs, centre.x]], y: [[f.input.fromMs, centre.y]] },
    clip: axis === "x" ? { x1: open(-1), x2: open(1), y1: still(-t), y2: still(t), radius: t } : { x1: still(-t), x2: still(t), y1: open(-1), y2: open(1), radius: t },
    path: axis === "x" ? roundedRectPath(-half, -t, length, thickness, t) : roundedRectPath(-t, -half, thickness, length, t),
    fill: { colour: fill },
  };
}

/** Caption columns under every slot, entering from `startAt(order)` (intro fraction). */
function pushSlotCaptions(f: Frame, columns: readonly (readonly CaptionLine[])[], centre: (order: number) => number, slot: number, top: number, startAt: (order: number) => number, pieces: Piece[]): void {
  columns.forEach((lines, order) => {
    const start = Math.min(startAt(order), 0.7);
    pushColumn(f, `caption:${order}`, lines, centre(order) - slot / 2, centre(order) + slot / 2, "center", top, introSpan(f.ph, start, Math.min(1, start + 0.3)), pieces);
  });
}

// ─── Soft column chart ─────────────────────────────────────────────────────

const SOFT = { width: 0.56, maxWidth: 120, radius: 0.3, companion: 16, gap: 8 } as const;
const growAt = (order: number, first = 0.3, step = 0.08) => first + step * order;

function softColumnChart(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input);
  const { u, ph, rows } = f;
  const pieces: Piece[] = [];
  const { slot, centre } = slotsOf(f, rows.length);
  const plot = vplot(f, rows.flatMap((row) => [row.primary.value, row.compare.value, row.extra.value]));
  const top = strongest(rows);
  const mainW = Math.min(SOFT.width * slot, SOFT.maxWidth * u);
  const companions = [f.hasCompare ? "compare" : null, f.hasExtra ? "extra" : null].filter((name): name is "compare" | "extra" => name !== null);
  const groupW = mainW + companions.length * (SOFT.gap + SOFT.companion) * u;
  const readouts = rows.map((row) => {
    const highlighted = top.has(row.index);
    const width = fitWidth(f, slot, READOUT.size) - (highlighted ? 2 * PILL.padX * u : 0);
    return oneLine(f, readout(f, row.primary), f.titleBold, READOUT.size, width);
  });
  const reach = (order: number) => (top.has(rows[order]!.index) ? (readouts[order]!.lines[0] ? READOUT.gap * u + pillHeight(f, readouts[order]!) : 0) : readoutReach(f, readouts[order]!));
  const extents = rows.map((row, order) => {
    const end = row.primary.value === null ? plot.zero : plot.at(row.primary.value);
    return (row.primary.value ?? 0) < 0 ? { y1: end, y2: end + reach(order) } : { y1: end - reach(order), y2: end };
  });
  const captions = rows.map((row) => [labelLine(f, row, slot), ...legendLines(f, row, companions, slot)]);
  const captionHeight = captions[0] ? columnHeight(f, captions[0]) : 0;
  const { plotTop, captionTop } = placeVertical(f, plot, extents, captionHeight, pieces);
  if (rows.length === 0) return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
  const Y = (local: number) => plotTop + local;
  const zeroY = Y(plot.zero);
  baselineRule(f, zeroY, pieces);

  rows.forEach((row, order) => {
    const beat = introSpan(ph, growAt(order), growAt(order) + 0.4);
    const x0 = centre(order) - groupW / 2;
    const mainX = x0 + mainW / 2;
    const value = row.primary.value;
    const end = value === null ? zeroY : Y(plot.at(value));
    const frames = column(f, `bar:${order}`, mainX, mainW, zeroY, end, mainW * SOFT.radius, f.accent, beat, pieces);
    companions.forEach((name, k) => {
      const entry = row[name];
      const x = x0 + mainW + (SOFT.gap + SOFT.companion / 2) * u + k * (SOFT.gap + SOFT.companion) * u;
      const companionBeat = introSpan(ph, growAt(order) + 0.03 * (k + 1), growAt(order) + 0.4 + 0.03 * (k + 1));
      if (entry.value !== null) column(f, `${name}:${order}`, x, SOFT.companion * u, zeroY, Y(plot.at(entry.value)), (SOFT.companion / 2) * u, seriesColour(f, name), companionBeat, pieces, true, Z.companion);
    });
    const block = readouts[order]!;
    const up = (value ?? 0) >= 0;
    if (top.has(row.index) && block.lines[0]) {
      const half = pillHeight(f, block) / 2;
      const offset = up ? -READOUT.gap * u - half : READOUT.gap * u + half;
      const fadeIn = { startMs: beat.startMs + beat.durMs * 0.3, durMs: beat.durMs * 0.5 };
      pillPieces(f, `pill:${order}`, block, { x: [[input.fromMs, mainX]], y: shiftFrames(frames.slice(0, 2), offset) }, f.highlight, fadeIn, pieces);
    } else {
      riderV(f, `value:${order}`, block, mainX, frames, up, beat, f.ink, pieces);
    }
  });
  pushSlotCaptions(f, captions, centre, slot, captionTop, (order) => 0.3 + 0.06 * order, pieces);
  return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
}

// ─── Stacked totals ────────────────────────────────────────────────────────

const STACK = { width: 0.5, maxWidth: 110, radius: 12 } as const;
const STACK_SERIES: readonly Series[] = ["primary", "compare", "extra"];

interface Segment {
  readonly series: Series;
  readonly from: number;
  readonly to: number;
}

/** A row's segments in series order: values at or above zero stack upwards from zero, values below stack downwards. */
function segmentsOf(row: Row): { segments: Segment[]; top: number; bottom: number } {
  let top = 0;
  let bottom = 0;
  const segments: Segment[] = [];
  for (const series of STACK_SERIES) {
    const value = row[series].value;
    if (value === null || value === 0) continue;
    if (value > 0) {
      segments.push({ series, from: top, to: top + value });
      top += value;
    } else {
      segments.push({ series, from: bottom, to: bottom + value });
      bottom += value;
    }
  }
  return { segments, top, bottom };
}

function stackedTotals(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input);
  const { u, ph, rows } = f;
  const pieces: Piece[] = [];
  const { slot, centre } = slotsOf(f, rows.length);
  const stacks = rows.map(segmentsOf);
  const plot = vplot(f, stacks.flatMap((stack) => [stack.top, stack.bottom]));
  const width = Math.min(STACK.width * slot, STACK.maxWidth * u);
  const totals = rows.map((row) => oneLine(f, totalReadout(f, [row.primary, row.compare, row.extra]), f.titleBold, READOUT.size, fitWidth(f, slot, READOUT.size)));
  // The total sits over the upward stack, or under the downward one when nothing stacks up.
  const totalUp = stacks.map((stack) => stack.top > 0 || stack.bottom === 0);
  const extents = stacks.map((stack, order) => {
    const end = totalUp[order] ? plot.at(stack.top) : plot.at(stack.bottom);
    const reach = readoutReach(f, totals[order]!);
    return totalUp[order] ? { y1: end - reach, y2: end } : { y1: end, y2: end + reach };
  });
  const series = STACK_SERIES.filter((name) => rows.some((row) => row[name].value !== null));
  const captions = rows.map((row) => [labelLine(f, row, slot), ...legendLines(f, row, series, slot)]);
  const captionHeight = captions[0] ? columnHeight(f, captions[0]) : 0;
  const { plotTop, captionTop } = placeVertical(f, plot, extents, captionHeight, pieces);
  if (rows.length === 0) return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
  const Y = (local: number) => plotTop + local;
  const zeroY = Y(plot.zero);
  baselineRule(f, zeroY, pieces);

  /** Segment beats: the lower series first, then each one above it; categories a little apart. */
  const segmentBeat = (seriesOrder: number, order: number) => {
    const start = 0.26 + 0.18 * seriesOrder + 0.03 * order;
    return introSpan(ph, start, start + 0.26);
  };
  stacks.forEach((stack, order) => {
    const x = centre(order);
    const lastUp = stack.segments.filter((segment) => segment.to > segment.from).pop();
    const lastDown = stack.segments.filter((segment) => segment.to < segment.from).pop();
    stack.segments.forEach((segment) => {
      const outer = segment === lastUp || segment === lastDown;
      column(f, `segment:${order}:${segment.series}`, x, width, Y(plot.at(segment.from)), Y(plot.at(segment.to)), outer ? STACK.radius * u : 0, seriesColour(f, segment.series), segmentBeat(STACK_SERIES.indexOf(segment.series), order), pieces, true);
    });
    const block = totals[order]!;
    const line = block.lines[0];
    if (line) {
      const up = totalUp[order]!;
      const end = Y(up ? plot.at(stack.top) : plot.at(stack.bottom));
      const baseline = up ? end - READOUT.gap * u - 0.24 * block.sizePx : end + READOUT.gap * u + capOf(block);
      const enter = introSpan(ph, 0.8, 1);
      pieces.push(blockTextPiece(block, {
        id: `total:${order}`,
        z: Z.text,
        fromMs: input.fromMs,
        toMs: input.toMs,
        text: line.text,
        fill: f.ink,
        anchor: "baseline-center",
        track: moveTrack({ x, y: baseline }, { move: rise(12 * u), beat: enter }, { move: f.textMove, beat: f.textExit }),
        language: input.language,
      }));
    }
  });
  pushSlotCaptions(f, captions, centre, slot, captionTop, (order) => 0.3 + 0.06 * order, pieces);
  return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
}

// ─── Grouped mini columns ──────────────────────────────────────────────────

const GROUP = { width: 0.36, maxWidth: 66, gap: 8, companion: 14, radius: 0.32, star: 15 } as const;

function groupedMiniColumns(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input);
  const { u, ph, rows } = f;
  const pieces: Piece[] = [];
  const { slot, centre } = slotsOf(f, rows.length);
  const plot = vplot(f, rows.flatMap((row) => [row.primary.value, row.compare.value, row.extra.value]));
  const w = Math.min(GROUP.width * slot, GROUP.maxWidth * u);
  const bars: ("primary" | "compare")[] = f.hasCompare ? ["primary", "compare"] : ["primary"];
  const groupW = bars.length * w + (bars.length - 1) * GROUP.gap * u + (f.hasExtra ? (GROUP.gap + GROUP.companion) * u : 0);
  const pitch = w + GROUP.gap * u;
  const readouts = rows.map((row) => bars.map((name) => oneLine(f, readout(f, row[name]), f.titleBold, READOUT.small, bars.length > 1 ? fitWidth(f, pitch, READOUT.small) : fitWidth(f, slot, READOUT.small))));
  // The strongest result across both series: the first in reading order when tied.
  let best: { readonly order: number; readonly bar: number } | null = null;
  let bestValue = Number.NEGATIVE_INFINITY;
  for (const [order, row] of rows.entries()) {
    for (const [bar, name] of bars.entries()) {
      const value = row[name].value;
      if (value !== null && value > bestValue) {
        best = { order, bar };
        bestValue = value;
      }
    }
  }
  const isBest = (order: number, bar: number) => best !== null && best.order === order && best.bar === bar;
  const starReach = (2 * GROUP.star + 10) * u;
  const extents = rows.flatMap((row, order) => bars.map((name, bar) => {
    const value = row[name].value;
    const end = value === null ? plot.zero : plot.at(value);
    const reach = readoutReach(f, readouts[order]![bar]!) + (isBest(order, bar) ? starReach : 0);
    return (value ?? 0) < 0 ? { y1: end, y2: end + reach } : { y1: end - reach, y2: end };
  }));
  const captions = rows.map((row) => [labelLine(f, row, slot), ...legendLines(f, row, ["extra"], slot)]);
  const captionHeight = captions[0] ? columnHeight(f, captions[0]) : 0;
  const { plotTop, captionTop } = placeVertical(f, plot, extents, captionHeight, pieces);
  if (rows.length === 0) return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
  const Y = (local: number) => plotTop + local;
  const zeroY = Y(plot.zero);
  baselineRule(f, zeroY, pieces);

  rows.forEach((row, order) => {
    const x0 = centre(order) - groupW / 2;
    bars.forEach((name, bar) => {
      const start = 0.28 + 0.1 * order + 0.05 * bar;
      const beat = introSpan(ph, start, start + 0.36);
      const x = x0 + w / 2 + bar * pitch;
      const value = row[name].value;
      const end = value === null ? zeroY : Y(plot.at(value));
      const frames = column(f, `${name}:${order}`, x, w, zeroY, end, w * GROUP.radius, seriesColour(f, name), beat, pieces);
      const block = readouts[order]![bar]!;
      const up = (value ?? 0) >= 0;
      riderV(f, `value:${order}:${name}`, block, x, frames, up, beat, f.ink, pieces);
      if (isBest(order, bar)) {
        const reach = readoutReach(f, block) + (GROUP.star + 8) * u;
        const centreY = up ? end - reach : end + reach;
        pieces.push(markPiece(f, "star", { x, y: centreY }, starPath(5, GROUP.star * u, GROUP.star * 0.45 * u), f.ink, introSpan(ph, 0.82, 1)));
      }
    });
    if (f.hasExtra && row.extra.value !== null) {
      const start = 0.34 + 0.1 * order;
      const x = x0 + bars.length * w + (bars.length - 1) * GROUP.gap * u + (GROUP.gap + GROUP.companion / 2) * u;
      column(f, `extra:${order}`, x, GROUP.companion * u, zeroY, Y(plot.at(row.extra.value)), (GROUP.companion / 2) * u, f.third, introSpan(ph, start, start + 0.36), pieces, true, Z.companion);
    }
  });
  pushSlotCaptions(f, captions, centre, slot, captionTop, (order) => 0.3 + 0.08 * order, pieces);
  return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
}

// ─── Contribution staircase ────────────────────────────────────────────────

const STAIR = { width: 0.5, maxWidth: 104, radius: 10, companion: 14, gap: 8 } as const;

interface Step {
  /** Where the step starts and ends, in values. */
  readonly from: number;
  readonly to: number;
  readonly kind: "start" | "change" | "total";
}

/**
 * The staircase: the first row starts from zero, the middle rows float from the running sum, and the
 * last row (with two or more rows) is the entered total from zero, never a computed one. A blank value
 * is a step of no length.
 */
function stepsOf(rows: readonly Row[]): Step[] {
  let running = 0;
  return rows.map((row, order) => {
    const value = row.primary.value ?? 0;
    const kind = order === 0 ? "start" : order === rows.length - 1 ? "total" : "change";
    if (kind === "change") {
      const step = { from: running, to: running + value, kind } as const;
      running += value;
      return step;
    }
    if (kind === "start") running = value;
    return { from: 0, to: value, kind };
  });
}

function contributionStaircase(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input);
  const { u, ph, rows } = f;
  const pieces: Piece[] = [];
  const { slot, centre } = slotsOf(f, rows.length);
  const steps = stepsOf(rows);
  const companions = [f.hasCompare ? "compare" : null, f.hasExtra ? "extra" : null].filter((name): name is "compare" | "extra" => name !== null);
  const companionEnds = rows.flatMap((row, order) => companions.flatMap((name) => (row[name].value === null ? [] : [steps[order]!.from + row[name].value!])));
  const plot = vplot(f, [...steps.flatMap((step) => [step.from, step.to]), ...companionEnds]);
  const mainW = Math.min(STAIR.width * slot, STAIR.maxWidth * u);
  const groupW = mainW + companions.length * (STAIR.gap + STAIR.companion) * u;
  const readouts = rows.map((row, order) => oneLine(f, readout(f, row.primary, row.primary.value, steps[order]!.kind === "change"), f.titleBold, READOUT.small, fitWidth(f, slot, READOUT.small)));
  const up = (step: Step) => step.to >= step.from;
  const extents = steps.map((step, order) => {
    const end = plot.at(step.to);
    const reach = readoutReach(f, readouts[order]!);
    return up(step) ? { y1: end - reach, y2: end } : { y1: end, y2: end + reach };
  });
  const captions = rows.map((row) => [labelLine(f, row, slot), ...legendLines(f, row, companions, slot)]);
  const captionHeight = captions[0] ? columnHeight(f, captions[0]) : 0;
  const { plotTop, captionTop } = placeVertical(f, plot, extents, captionHeight, pieces);
  if (rows.length === 0) return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
  const Y = (local: number) => plotTop + local;
  baselineRule(f, Y(plot.zero), pieces);
  const loss = neutralTrack(f.panelColour, f.ink, 0.34);
  const connectorColour = neutralTrack(f.panelColour, f.ink, 0.3);
  const stepStart = (order: number) => 0.26 + 0.12 * order;

  steps.forEach((step, order) => {
    const row = rows[order]!;
    const beat = introSpan(ph, stepStart(order), stepStart(order) + 0.32);
    const x0 = centre(order) - groupW / 2;
    const mainX = x0 + mainW / 2;
    const fill = step.kind === "total" ? f.highlight : step.kind === "change" && step.to < step.from ? loss : f.accent;
    const fromZero = step.kind !== "change";
    const frames = column(f, `step:${order}`, mainX, mainW, Y(plot.at(step.from)), Y(plot.at(step.to)), STAIR.radius * u, fill, beat, pieces, fromZero);
    companions.forEach((name, k) => {
      const value = row[name].value;
      if (value === null) return;
      const x = x0 + mainW + (STAIR.gap + STAIR.companion / 2) * u + k * (STAIR.gap + STAIR.companion) * u;
      const companionBeat = introSpan(ph, stepStart(order) + 0.03 * (k + 1), stepStart(order) + 0.32 + 0.03 * (k + 1));
      column(f, `${name}:${order}`, x, STAIR.companion * u, Y(plot.at(step.from)), Y(plot.at(step.from + value)), (STAIR.companion / 2) * u, seriesColour(f, name), companionBeat, pieces, fromZero, Z.companion);
    });
    riderV(f, `value:${order}`, readouts[order]!, mainX, frames, up(step), beat, f.ink, pieces);
    // A connector carries the running level from this step to the next one's column.
    const next = steps[order + 1];
    if (next) {
      const y = Y(plot.at(step.to));
      const x1 = mainX + mainW / 2;
      const x2 = centre(order + 1) - groupW / 2;
      if (x2 - x1 > 2 * u) {
        const reach = 2 * u;
        const start = stepStart(order) + 0.28;
        pieces.push(rule({
          id: `connector:${order}`,
          z: Z.connector,
          fromMs: input.fromMs,
          toMs: input.toMs,
          x1,
          y1: y,
          x2,
          y2: y,
          width: 2 * u,
          colour: connectorColour,
          clip: wipeClip({ x1: x1 - reach, y1: y - reach, x2: x2 + reach, y2: y + reach }, "left", introSpan(ph, start, start + 0.12), outroSpan(ph, 0, 0.2)),
        }));
      }
    }
  });
  pushSlotCaptions(f, captions, centre, slot, captionTop, (order) => 0.3 + 0.08 * order, pieces);
  return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
}

// ─── Distribution skyline ──────────────────────────────────────────────────

const SKY = { gap: 6, radius: 10, level: 8, inset: 28 } as const;

function distributionSkyline(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input);
  const { u, ph, rows } = f;
  const pieces: Piece[] = [];
  const { slot, centre } = slotsOf(f, rows.length);
  const plot = vplot(f, rows.flatMap((row) => [row.primary.value, row.compare.value, row.extra.value]));
  const binW = Math.min(slot - SKY.gap * u, 260 * u);
  const top = strongest(rows);
  const markReach = (DIAMOND + 4) * u;
  const extents = rows.flatMap((row) => [row.primary.value, row.compare.value, row.extra.value].flatMap((value) => (value === null ? [] : [{ y1: plot.at(value) - markReach, y2: plot.at(value) + markReach }])));
  const captions = rows.map((row) => [
    labelLine(f, row, slot),
    { block: oneLine(f, readout(f, row.primary), f.titleBold, CAPTION.value, fitWidth(f, slot, CAPTION.value)), size: CAPTION.value, fill: f.ink, swatch: null },
    ...legendLines(f, row, ["compare", "extra"], slot),
  ]);
  const captionHeight = captions[0] ? columnHeight(f, captions[0]) : 0;
  const { plotTop, captionTop } = placeVertical(f, plot, extents, captionHeight, pieces);
  if (rows.length === 0) return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
  const Y = (local: number) => plotTop + local;
  const zeroY = Y(plot.zero);
  baselineRule(f, zeroY, pieces);
  // Bins grow from the centre outwards: the middle pair first, then each pair further out.
  const mid = (rows.length - 1) / 2;
  const ring = (order: number) => Math.floor(Math.abs(order - mid) + 0.01);
  const binStart = (order: number) => 0.28 + 0.16 * ring(order);
  const quiet = mixColour(f.accent, f.panelColour, 0.38);

  rows.forEach((row, order) => {
    const x = centre(order);
    const beat = introSpan(ph, binStart(order), binStart(order) + 0.38);
    const value = row.primary.value;
    column(f, `bin:${order}`, x, binW, zeroY, value === null ? zeroY : Y(plot.at(value)), SKY.radius * u, top.has(row.index) ? f.highlight : quiet, beat, pieces);
    const markAt = introSpan(ph, binStart(order) + 0.34, binStart(order) + 0.5);
    if (row.compare.value !== null) {
      const levelW = Math.max(SKY.level * u, binW - 2 * SKY.inset * u);
      const h = SKY.level * u;
      pieces.push(markPiece(f, `level:${order}`, { x, y: Y(plot.at(row.compare.value)) }, roundedRectPath(-levelW / 2, -h / 2, levelW, h, h / 2), f.secondary, markAt));
    }
    if (row.extra.value !== null) pieces.push(diamond(f, `extra:${order}`, { x, y: Y(plot.at(row.extra.value)) }, markAt));
  });
  pushSlotCaptions(f, captions, centre, slot, captionTop, (order) => 0.34 + 0.1 * ring(order), pieces);
  return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
}

// ─── Growth sweep ──────────────────────────────────────────────────────────

const GROWTH = { width: 0.5, maxWidth: 100, radius: 12, arrow: 10, head: 30, clear: 26, badge: 34, bow: 0.1 } as const;

/** A box the growth arrow passes above: its x extent and its top, local y. */
interface Obstacle {
  readonly x1: number;
  readonly x2: number;
  readonly top: number;
}

/** The curve's y at `x` (it runs left to right), or null outside its span. */
function curveYAt(points: readonly (readonly [number, number])[], x: number): number | null {
  for (let k = 1; k < points.length; k++) {
    const [ax, ay] = points[k - 1]!;
    const [bx, by] = points[k]!;
    if ((x - ax) * (x - bx) <= 0) return bx === ax ? Math.max(ay, by) : along(ay, by, (x - ax) / (bx - ax));
  }
  return null;
}

/**
 * How far the arrow (`points`, its head at the end) must rise so that its stroke stays `GROWTH.clear`
 * above every obstacle and its head clear of them too. The stroke is probed every 2 u across each
 * obstacle widened by the stroke's half width; the head by its three corners and its edge midpoints.
 */
function arrowLift(f: Frame, points: readonly (readonly [number, number])[], obstacles: readonly Obstacle[]): number {
  const { u } = f;
  const half = (GROWTH.arrow / 2) * u;
  let lift = 0;
  for (const box of obstacles) {
    for (let x = box.x1 - half; x <= box.x2 + half; x += 2 * u) {
      const y = curveYAt(points, x);
      if (y !== null) lift = Math.max(lift, y + GROWTH.clear * u - box.top);
    }
  }
  const end = pathEnd(points, 24 * u);
  const angle = (end.angleDeg * Math.PI) / 180;
  const length = GROWTH.head * u;
  const along2 = (back: number, side: number): [number, number] => [end.x - Math.cos(angle) * back - Math.sin(angle) * side, end.y - Math.sin(angle) * back + Math.cos(angle) * side];
  const corners = [along2(0, 0), along2(length, -length / 2), along2(length, length / 2)];
  const head = [...corners, along2(length / 2, -length / 4), along2(length / 2, length / 4), along2(length, 0)];
  for (const box of obstacles) {
    for (const [x, y] of head) if (x >= box.x1 - 4 * u && x <= box.x2 + 4 * u) lift = Math.max(lift, y + 8 * u - box.top);
  }
  return lift;
}

function growthSweep(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input);
  const { u, ph, rows } = f;
  const pieces: Piece[] = [];
  const { slot, centre } = slotsOf(f, rows.length);
  const companions = [f.hasCompare ? "compare" : null, f.hasExtra ? "extra" : null].filter((name): name is "compare" | "extra" => name !== null);
  const plot = vplot(f, rows.flatMap((row) => [row.primary.value, row.compare.value, row.extra.value]));
  const mainW = Math.min(GROWTH.width * slot, GROWTH.maxWidth * u);
  const groupW = mainW + companions.length * (SOFT.gap + SOFT.companion) * u;
  const last = rows.length - 1;
  const readouts = rows.map((row, order) => (order === last ? oneLine(f, "", f.titleBold, READOUT.small, 1) : oneLine(f, readout(f, row.primary), f.titleBold, READOUT.small, fitWidth(f, slot, READOUT.small))));
  const badgeBlock = rows[last] ? oneLine(f, readout(f, rows[last]!.primary), f.titleBold, GROWTH.badge, Math.min(0.46 * f.inner, f.inner) - 2 * PILL.padX * u, 18) : null;
  const mainX = (order: number) => centre(order) - groupW / 2 + mainW / 2;
  // Local geometry (plot top = 0): each column's top (or the baseline), the readout above it.
  const topOf = (order: number) => Math.min(plot.zero, rows[order]!.primary.value === null ? plot.zero : plot.at(rows[order]!.primary.value!));
  const bottomOf = (order: number) => Math.max(plot.zero, rows[order]!.primary.value === null ? plot.zero : plot.at(rows[order]!.primary.value!));
  const negative = (order: number) => (rows[order]!.primary.value ?? 0) < 0;
  /** The highest point of a category's columns, companions included. */
  const groupTop = (order: number) => Math.min(topOf(order), ...companions.flatMap((name) => (rows[order]![name].value === null ? [] : [plot.at(rows[order]![name].value!)])));
  /** Where the arrow's tail starts above column `order`: over its columns and its readout. */
  const ceiling = (order: number) => Math.min(groupTop(order), topOf(order) - (negative(order) ? 0 : readoutReach(f, readouts[order]!))) - GROWTH.clear * u;
  const badgeH = badgeBlock ? pillHeight(f, badgeBlock) : 0;
  const badgeW = badgeBlock ? pillWidth(f, badgeBlock) : 0;
  const badgeX = rows[last] ? Math.min(f.right - badgeW / 2, Math.max(f.left + badgeW / 2, mainX(last))) : 0;
  let badgeY = rows[last] ? groupTop(last) - READOUT.gap * u - badgeH / 2 : 0;
  // A wide badge reaching over the previous column's readout settles above it instead.
  const previous = last - 1;
  const previousLine = previous >= 0 ? readouts[previous]!.lines[0] : undefined;
  if (previousLine && !negative(previous)) {
    const pad = 0.35 * readouts[previous]!.sizePx + 8 * u;
    const reachesOver = badgeX - badgeW / 2 < mainX(previous) + previousLine.width / 2 + pad;
    if (reachesOver) badgeY = Math.min(badgeY, topOf(previous) - readoutReach(f, readouts[previous]!) - READOUT.gap * u - badgeH / 2);
  }
  /** What the arrow must pass above (local y): each readout's painted box and each category's columns. */
  const arrowObstacles = (): Obstacle[] =>
    rows.flatMap((_, order) => {
      const block = readouts[order]!;
      const line = block.lines[0];
      const groupRight = mainX(order) + mainW / 2 + companions.length * (SOFT.gap + SOFT.companion) * u;
      const columns: Obstacle = { x1: mainX(order) - mainW / 2, x2: groupRight, top: groupTop(order) };
      if (!line || negative(order)) return [columns];
      const pad = 0.35 * block.sizePx;
      return [columns, { x1: mainX(order) - line.width / 2 - pad, x2: mainX(order) + line.width / 2 + pad, top: topOf(order) - readoutReach(f, block) - 0.15 * block.sizePx }];
    });
  // The arrow runs from above the first column to just short of the badge, bowed upwards. It is then
  // lifted as a whole until its stroke and head clear every painted readout and every column group,
  // the first and last categories included, checked along the curve that is actually drawn.
  let arrow: [number, number][] = [];
  if (rows.length >= 2 && badgeBlock?.lines[0]) {
    const tail: [number, number] = [mainX(0), ceiling(0)];
    const headX = badgeX - badgeW / 2 - 16 * u;
    const build = (lift: number): [number, number][] => {
      const a: [number, number] = [tail[0], tail[1] - lift];
      const b: [number, number] = [headX, badgeY - lift];
      const bow = GROWTH.bow * Math.hypot(b[0] - a[0], b[1] - a[1]);
      return flattenCubics(a, [[[along(a[0], b[0], 0.35), along(a[1], b[1], 0.35) - bow], [along(a[0], b[0], 0.7), along(a[1], b[1], 0.7) - bow], b]], 24);
    };
    if (headX > tail[0] + 40 * u) {
      const probe = build(0);
      const lift = arrowLift(f, probe, arrowObstacles());
      arrow = build(lift);
      badgeY -= lift;
    }
  }
  const extents = [
    ...rows.map((_, order) => ({ y1: ceiling(order) + GROWTH.clear * u, y2: bottomOf(order) + (negative(order) && order !== last ? readoutReach(f, readouts[order]!) : 0) })),
    ...(badgeBlock?.lines[0] ? [{ y1: badgeY - badgeH / 2, y2: badgeY + badgeH / 2 }] : []),
    ...arrow.map(([, y]) => ({ y1: y - GROWTH.head * u * 0.6, y2: y + GROWTH.head * u * 0.6 })),
  ];
  const captions = rows.map((row) => [labelLine(f, row, slot), ...legendLines(f, row, companions, slot)]);
  const captionHeight = captions[0] ? columnHeight(f, captions[0]) : 0;
  const { plotTop, captionTop } = placeVertical(f, plot, extents, captionHeight, pieces);
  if (rows.length === 0) return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
  const Y = (local: number) => plotTop + local;
  const zeroY = Y(plot.zero);
  baselineRule(f, zeroY, pieces);
  const columnStart = (order: number) => 0.18 + 0.09 * order;

  rows.forEach((row, order) => {
    const beat = introSpan(ph, columnStart(order), columnStart(order) + 0.34);
    const x = mainX(order);
    const value = row.primary.value;
    const frames = column(f, `bar:${order}`, x, mainW, zeroY, value === null ? zeroY : Y(plot.at(value)), GROWTH.radius * u, f.accent, beat, pieces);
    companions.forEach((name, k) => {
      const entry = row[name];
      if (entry.value === null) return;
      const cx = x + mainW / 2 + (SOFT.gap + SOFT.companion / 2) * u + k * (SOFT.gap + SOFT.companion) * u;
      column(f, `${name}:${order}`, cx, SOFT.companion * u, zeroY, Y(plot.at(entry.value)), (SOFT.companion / 2) * u, seriesColour(f, name), introSpan(ph, columnStart(order) + 0.04 * (k + 1), columnStart(order) + 0.34 + 0.04 * (k + 1)), pieces, true, Z.companion);
    });
    riderV(f, `value:${order}`, readouts[order]!, x, frames, !negative(order), beat, f.ink, pieces);
  });
  if (arrow.length >= 2) {
    const points = arrow.map(([x, y]) => [x, Y(y)] as [number, number]);
    const reveal = introSpan(ph, 0.66, 0.88);
    pieces.push(...drawnPath({ id: "arrow", z: Z.connector, points, chunks: 14, width: GROWTH.arrow * u, colour: f.highlight, reveal, conceal: outroSpan(ph, 0, 0.3) }));
    const end = pathEnd(points, 24 * u);
    const head = markPiece(f, "arrow:head", { x: end.x, y: end.y }, arrowheadPath(GROWTH.head * u, GROWTH.head * u, 0.18), f.highlight, introSpan(ph, 0.84, 0.96));
    pieces.push({ ...head, track: { ...head.track, rz: [[input.fromMs, end.angleDeg]] } });
  }
  if (badgeBlock?.lines[0]) {
    const centreBadge = { x: badgeX, y: Y(badgeY) };
    const enter = introSpan(ph, 0.8, 1);
    pillPieces(f, "badge", badgeBlock, moveTrack(centreBadge, { move: pop(0.6), beat: enter }, null), f.highlight, introSpan(ph, 0.8, 0.98), pieces);
  }
  pushSlotCaptions(f, captions, centre, slot, captionTop, (order) => 0.26 + 0.07 * order, pieces);
  return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
}

// ─── Floating capsule range ────────────────────────────────────────────────

const RANGE = { track: 0.36, maxTrack: 56, inset: 8 } as const;

function floatingCapsuleRange(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input);
  const { u, ph, rows } = f;
  const pieces: Piece[] = [];
  const { slot, centre } = slotsOf(f, rows.length);
  const plot = vplot(f, rows.flatMap((row) => [row.primary.value, row.compare.value, row.extra.value]));
  const trackW = Math.min(RANGE.track * slot, RANGE.maxTrack * u);
  const capsuleW = trackW - 2 * RANGE.inset * u;
  const dotR = Math.max(3 * u, capsuleW / 2 - 7 * u);
  const ends = rows.map((row) => {
    const p = row.primary.value;
    const c = row.compare.value;
    const hiIsPrimary = p !== null && (c === null || p >= c);
    const hi = hiIsPrimary ? row.primary : row.compare;
    const lo = hiIsPrimary ? row.compare : row.primary;
    return { hi, lo, hiSeries: hiIsPrimary ? "primary" : "compare", loSeries: hiIsPrimary ? "compare" : "primary" } as const;
  });
  const text = (entry: Entry) => oneLine(f, readout(f, entry), f.titleBold, READOUT.small, fitWidth(f, slot, READOUT.small));
  const his = ends.map((end) => text(end.hi));
  const los = ends.map((end) => text(end.lo));
  const half = capsuleW / 2;
  const extents = ends.flatMap((end, order) => [
    ...(end.hi.value !== null ? [{ y1: plot.at(end.hi.value) - half - readoutReach(f, his[order]!), y2: plot.at(end.hi.value) }] : []),
    ...(end.lo.value !== null ? [{ y1: plot.at(end.lo.value), y2: plot.at(end.lo.value) + half + readoutReach(f, los[order]!) }] : []),
  ]);
  const captions = rows.map((row) => [labelLine(f, row, slot), ...legendLines(f, row, ["extra"], slot)]);
  const captionHeight = captions[0] ? columnHeight(f, captions[0]) : 0;
  const { plotTop, captionTop } = placeVertical(f, plot, extents, captionHeight, pieces);
  if (rows.length === 0) return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
  const Y = (local: number) => plotTop + local;
  const trackColour = neutralTrack(f.panelColour, f.ink, 0.08);
  const trackLength = plot.height + capsuleW;

  rows.forEach((row, order) => {
    const x = centre(order);
    pieces.push({
      id: `track:${order}`,
      kind: "shape",
      z: Z.track,
      fromMs: input.fromMs,
      toMs: input.toMs,
      track: { x: [[input.fromMs, x]], y: [[input.fromMs, Y(plot.height / 2)]], o: fadeFrames(introSpan(ph, 0.16 + 0.03 * order, 0.3 + 0.03 * order), trackExit(f)) },
      path: roundedRectPath(-trackW / 2, -trackLength / 2, trackW, trackLength, trackW / 2),
      fill: { colour: trackColour },
    });
    const end = ends[order]!;
    const start = 0.34 + 0.1 * order;
    const beat = introSpan(ph, start, start + 0.34);
    const hiY = end.hi.value === null ? null : Y(plot.at(end.hi.value));
    const loY = end.lo.value === null ? null : Y(plot.at(end.lo.value));
    const a = hiY ?? loY;
    const b = loY ?? hiY;
    if (a !== null && b !== null) {
      // The capsule spans both endpoints, capped half a width beyond each so the dots sit inside its ends.
      const capsule = spreadingCapsule(f, `range:${order}`, Z.bar, { x, y: (a + b) / 2 }, "y", b - a + capsuleW, capsuleW, f.accent, beat);
      if (capsule) pieces.push(capsule);
      const dotsAt = introSpan(ph, start + 0.26, start + 0.42);
      const dot = (y: number | null, series: Series, id: string) => {
        if (y === null) return;
        pieces.push(markPiece(f, id, { x, y }, ellipsePath(0, 0, dotR, dotR), series === "primary" ? f.panelColour : f.secondary, dotsAt));
      };
      dot(hiY, end.hiSeries, `dot:${order}:hi`);
      dot(loY, end.loSeries, `dot:${order}:lo`);
    }
    const fadeAt = (share: number) => ({ startMs: beat.startMs + beat.durMs * share, durMs: beat.durMs * 0.4 });
    const pushReadout = (block: TextBlock, id: string, baseline: number) => {
      const line = block.lines[0];
      if (!line) return;
      pieces.push(blockTextPiece(block, {
        id,
        z: Z.text,
        fromMs: input.fromMs,
        toMs: input.toMs,
        text: line.text,
        fill: f.ink,
        anchor: "baseline-center",
        track: { ...moveTrack({ x, y: baseline }, null, { move: f.textMove, beat: f.textExit }), o: fadeFrames(fadeAt(0.55), f.textExit) },
        language: input.language,
      }));
    };
    if (hiY !== null) pushReadout(his[order]!, `value:${order}:hi`, hiY - half - READOUT.gap * u - 0.24 * his[order]!.sizePx);
    if (loY !== null) pushReadout(los[order]!, `value:${order}:lo`, loY + half + READOUT.gap * u + capOf(los[order]!));
    if (row.extra.value !== null) pieces.push(diamond(f, `extra:${order}`, { x, y: Y(plot.at(row.extra.value)) }, introSpan(ph, start + 0.3, start + 0.46)));
  });
  pushSlotCaptions(f, captions, centre, slot, captionTop, (order) => 0.3 + 0.08 * order, pieces);
  return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
}

// ─── Rows: funnel, capsule scores, left versus right ───────────────────────

/** Stacks `rows` of `heights` from `top` with `gap` between: each row's top. */
const stackRows = (heights: readonly number[], gap: number): { tops: number[]; total: number } => {
  const tops: number[] = [];
  let cursor = 0;
  heights.forEach((height, index) => {
    if (index > 0) cursor += gap;
    tops.push(cursor);
    cursor += height;
  });
  return { tops, total: cursor };
};

const FUNNEL = { height: 60, rowGap: 22, companion: 12, companionGap: 8, labelShare: 0.27, valueShare: 0.24, columnGap: 22 } as const;

function funnelSteps(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input);
  const { u, ph, rows } = f;
  const pieces: Piece[] = [];
  const labelRoom = FUNNEL.labelShare * f.inner;
  const values = rows.map((row) => oneLine(f, readout(f, row.primary, clampZero(row.primary.value)), f.titleBold, 32, FUNNEL.valueShare * f.inner - 8 * u, 18));
  const valueW = Math.max(0, ...values.map((block) => block.width));
  const columns = rows.map((row) => [labelLine(f, row, labelRoom + 0.8 * CAPTION.label * u + 6 * u, f.ink, 28), ...legendLines(f, row, ["compare", "extra"], labelRoom + 0.8 * CAPTION.legend * u + 6 * u, true)]);
  // The label column is as wide as its widest line (up to its share), so short labels leave the funnel room.
  const labelW = Math.max(0, ...columns.flatMap((lines) => lines.map((line) => (line.block.lines[0] ? line.block.width + (line.swatch ? (SWATCH.size + SWATCH.gap) * u : 0) : 0))));
  const x1 = f.left + (labelW > 0 ? labelW + FUNNEL.columnGap * u : 0);
  const x2 = f.right - (valueW > 0 ? valueW + FUNNEL.columnGap * u : 0);
  const midX = (x1 + x2) / 2;
  const maxW = x2 - x1;
  const scaleMax = Math.max(0, ...rows.flatMap((row) => [row.primary.value, row.compare.value, row.extra.value].map((value) => clampZero(value) ?? 0)));
  const widthOf = (value: number | null) => (value === null || scaleMax <= 0 ? 0 : (maxW * Math.max(0, value)) / scaleMax);
  const capsuleStack = (FUNNEL.height + (f.hasCompare ? FUNNEL.companionGap + FUNNEL.companion : 0)) * u;
  const heights = rows.map((_, order) => Math.max(capsuleStack, columnHeight(f, columns[order]!)));
  const { tops, total } = stackRows(heights, FUNNEL.rowGap * u);
  const rowsTop = cardAndTitle(f, total, pieces);

  rows.forEach((row, order) => {
    const top = rowsTop + tops[order]!;
    const centreY = top + (FUNNEL.height * u) / 2;
    const start = 0.28 + 0.1 * order;
    const beat = introSpan(ph, start, start + 0.36);
    const fill = order === rows.length - 1 && rows.length > 1 ? f.highlight : mixColour(f.accent, f.panelColour, 0.14 * order);
    const capsule = spreadingCapsule(f, `stage:${order}`, Z.bar, { x: midX, y: centreY }, "x", widthOf(row.primary.value), FUNNEL.height * u, fill, beat);
    if (capsule) pieces.push(capsule);
    if (row.compare.value !== null) {
      const thin = spreadingCapsule(f, `compare:${order}`, Z.companion, { x: midX, y: top + (FUNNEL.height + FUNNEL.companionGap + FUNNEL.companion / 2) * u }, "x", widthOf(row.compare.value), FUNNEL.companion * u, f.secondary, introSpan(ph, start + 0.06, start + 0.42));
      if (thin) pieces.push(thin);
    }
    if (row.extra.value !== null) {
      const half = widthOf(row.extra.value) / 2;
      const at = introSpan(ph, start + 0.3, start + 0.46);
      pieces.push(diamond(f, `extra:${order}:l`, { x: midX - half, y: centreY }, at));
      if (half > DIAMOND * u) pieces.push(diamond(f, `extra:${order}:r`, { x: midX + half, y: centreY }, at));
    }
    const value = values[order]!;
    const line = value.lines[0];
    if (line) {
      pieces.push(blockTextPiece(value, {
        id: `value:${order}`,
        z: Z.text,
        fromMs: input.fromMs,
        toMs: input.toMs,
        text: line.text,
        fill: f.ink,
        anchor: "baseline-left",
        track: { ...moveTrack({ x: f.right - line.width, y: centreY + capOf(value) / 2 }, { move: rise(10 * u), beat: introSpan(ph, start + 0.18, start + 0.4) }, { move: f.textMove, beat: f.textExit }) },
        language: input.language,
      }));
    }
    const lines = columns[order]!;
    const columnTop = centreY - (f.body.capHeight * 28 * u) / 2;
    pushColumn(f, `caption:${order}`, lines, f.left, f.left + labelW, "start", columnTop, introSpan(ph, Math.min(0.7, 0.24 + 0.08 * order), Math.min(1, 0.54 + 0.08 * order)), pieces);
  });
  return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
}

const SCORE = { thickness: 40, companion: 12, companionGap: 10, rowGap: 30, labelShare: 0.28, valueShare: 0.24, columnGap: 22, tick: 4 } as const;

function capsuleScoreRows(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input);
  const { u, ph, rows } = f;
  const pieces: Piece[] = [];
  const labels = rows.map((row) => oneLine(f, row.caption, f.body, 30, SCORE.labelShare * f.inner, 18));
  const labelW = Math.max(0, ...labels.map((block) => block.width));
  const valueRoom = SCORE.valueShare * f.inner;
  const columns = rows.map((row) => [
    { block: oneLine(f, readout(f, row.primary), f.titleBold, 32, valueRoom - 0.8 * 32 * u, 18), size: 32, fill: f.ink, swatch: null },
    ...legendLines(f, row, ["compare", "extra"], valueRoom),
  ]);
  const columnW = Math.max(0, ...columns.flatMap((lines) => lines.map((line) => (line.block.lines[0] ? line.block.width + (line.swatch ? (SWATCH.size + SWATCH.gap) * u : 0) : 0))));
  const tx1 = f.left + (labelW > 0 ? labelW + SCORE.columnGap * u : 0);
  const tx2 = f.right - (columnW > 0 ? columnW + SCORE.columnGap * u : 0);
  const scale = chartScale(rows.flatMap((row) => [row.primary.value, row.compare.value, row.extra.value]));
  const xAt = (value: number) => (scale ? along(tx1, tx2, Math.min(1, Math.max(0, scale.at(value)))) : tx1);
  const zeroX = scale ? along(tx1, tx2, scale.zero) : tx1;
  const stack = (SCORE.thickness + (f.hasCompare ? SCORE.companionGap + SCORE.companion : 0)) * u;
  const heights = rows.map((_, order) => Math.max(stack, columnHeight(f, columns[order]!)));
  const { tops, total } = stackRows(heights, SCORE.rowGap * u);
  const rowsTop = cardAndTitle(f, total, pieces);
  const top = strongest(rows);
  const trackColour = neutralTrack(f.panelColour, f.ink, 0.09);
  const half = (SCORE.thickness / 2) * u;

  rows.forEach((row, order) => {
    const rowTop = rowsTop + tops[order]!;
    const centreY = rowTop + half;
    const start = 0.3 + 0.08 * order;
    const beat = introSpan(ph, start, start + 0.42);
    const trackFade = fadeFrames(introSpan(ph, 0.16 + 0.03 * order, 0.28 + 0.03 * order), trackExit(f));
    const trackPiece = (id: string, y: number, thickness: number): ShapePiece => ({
      id,
      kind: "shape",
      z: Z.track,
      fromMs: input.fromMs,
      toMs: input.toMs,
      track: { x: [[input.fromMs, tx1]], y: [[input.fromMs, y]], o: trackFade },
      path: roundedRectPath(0, -thickness / 2, tx2 - tx1, thickness, thickness / 2),
      fill: { colour: trackColour },
    });
    pieces.push(trackPiece(`track:${order}`, centreY, 2 * half));
    if (scale && scale.zero > 0) {
      pieces.push(rule({ id: `zero:${order}`, z: Z.rule, fromMs: input.fromMs, toMs: input.toMs, x1: zeroX, y1: centreY - half + 8 * u, x2: zeroX, y2: centreY + half - 8 * u, width: SCORE.tick * u, colour: mutedText(f.ink, f.panelColour, 0.55), opacity: fadeFrames(introSpan(ph, 0.4, 0.44), outroSpan(ph, 0.36, 0.42)) }));
    }
    const value = row.primary.value;
    if (value !== null && Math.abs(xAt(value) - zeroX) > 0.5) {
      pieces.push(growingBar({ id: `fill:${order}`, z: Z.bar, fromMs: input.fromMs, toMs: input.toMs, orientation: "horizontal", base: zeroX, end: xAt(value), cross: centreY, thickness: 2 * half, radius: half, fill: top.has(row.index) ? f.highlight : f.accent, grow: beat, shrink: exitShrink(f) }).piece);
    }
    if (f.hasCompare) {
      const y = centreY + half + (SCORE.companionGap + SCORE.companion / 2) * u;
      pieces.push(trackPiece(`companion-track:${order}`, y, SCORE.companion * u));
      const compare = row.compare.value;
      if (compare !== null && Math.abs(xAt(compare) - zeroX) > 0.5) {
        pieces.push(growingBar({ id: `compare:${order}`, z: Z.companion, fromMs: input.fromMs, toMs: input.toMs, orientation: "horizontal", base: zeroX, end: xAt(compare), cross: y, thickness: SCORE.companion * u, radius: (SCORE.companion / 2) * u, fill: f.secondary, grow: introSpan(ph, start + 0.04, start + 0.44), shrink: exitShrink(f) }).piece);
      }
    }
    if (row.extra.value !== null) pieces.push(diamond(f, `extra:${order}`, { x: xAt(row.extra.value), y: centreY }, introSpan(ph, start + 0.36, start + 0.52)));
    const label = labels[order]!;
    const labelLineText = label.lines[0];
    if (labelLineText) {
      const at = lineAnchor(labelLineText, "start", f.left, f.left + labelW);
      pieces.push(blockTextPiece(label, {
        id: `label:${order}`,
        z: Z.text,
        fromMs: input.fromMs,
        toMs: input.toMs,
        text: labelLineText.text,
        fill: f.ink,
        anchor: at.anchor,
        track: moveTrack({ x: at.x, y: centreY + capOf(label) / 2 }, { move: rise(12 * u), beat: introSpan(ph, 0.24 + 0.06 * order, 0.54 + 0.06 * order) }, { move: f.textMove, beat: f.textExit }),
        language: input.language,
      }));
    }
    const columnTop = centreY - (f.titleBold.capHeight * 32 * u) / 2;
    pushColumn(f, `score:${order}`, columns[order]!, f.right - columnW, f.right, "start", columnTop, introSpan(ph, Math.min(0.66, start + 0.24), Math.min(1, start + 0.58)), pieces);
  });
  return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
}

const MIRROR = { thickness: 38, rowGap: 26, chipH: 50, chipPadX: 20, chipMax: 0.3, chipMin: 96, gap: 14, label: 26 } as const;

function leftVersusRight(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input);
  const { u, ph, rows } = f;
  const pieces: Piece[] = [];
  const chipRoom = MIRROR.chipMax * f.inner;
  const chips = rows.map((row) => oneLine(f, row.caption, f.bodyBold, MIRROR.label, chipRoom - 2 * MIRROR.chipPadX * u, 16));
  const chipW = Math.min(chipRoom, Math.max(MIRROR.chipMin * u, ...chips.map((block) => block.width + 2 * MIRROR.chipPadX * u)));
  const cx = f.input.centerPx.x;
  const sideRoom = f.inner / 2 - chipW / 2 - MIRROR.gap * u;
  const readoutRoom = 0.42 * sideRoom;
  const lefts = rows.map((row) => oneLine(f, readout(f, row.primary, clampZero(row.primary.value)), f.titleBold, READOUT.small, readoutRoom));
  const rights = rows.map((row) => oneLine(f, readout(f, row.compare, clampZero(row.compare.value)), f.titleBold, READOUT.small, readoutRoom));
  const reach = (blocks: readonly TextBlock[]) => Math.max(0, ...blocks.map((block) => (block.lines[0] ? block.width + READOUT.gap * u : 0)));
  // The primary readout may sit past a third-series diamond beyond its bar: reserve the diamond too.
  const length = Math.max(0, sideRoom - Math.max(reach(lefts) + (f.hasExtra ? (DIAMOND + 4) * u : 0), reach(rights)));
  const scaleMax = Math.max(0, ...rows.flatMap((row) => [row.primary.value, row.compare.value, row.extra.value].map((value) => clampZero(value) ?? 0)));
  const lengthOf = (value: number | null) => (value === null || scaleMax <= 0 ? 0 : (length * Math.max(0, value)) / scaleMax);
  const baseL = cx - chipW / 2 - MIRROR.gap * u;
  const baseR = cx + chipW / 2 + MIRROR.gap * u;
  const legends = rows.map((row) => legendLines(f, row, ["extra"], chipW + 2 * MIRROR.gap * u, true));
  const legendH = legends[0] && legends[0].length > 0 ? CAPTION.spacing * u + columnHeight(f, legends[0]) : 0;
  const rowH = Math.max(MIRROR.thickness, MIRROR.chipH) * u + legendH;
  const { tops, total } = stackRows(rows.map(() => rowH), MIRROR.rowGap * u);
  const rowsTop = cardAndTitle(f, total, pieces);
  const chipFill = neutralTrack(f.panelColour, f.ink, 0.08);
  const half = (MIRROR.thickness / 2) * u;

  if (rows.length > 0) {
    const y1 = rowsTop - 12 * u;
    const y2 = rowsTop + total + 12 * u;
    const w = RULE_W * u;
    pieces.push(rule({ id: "spine", z: Z.rule, fromMs: input.fromMs, toMs: input.toMs, x1: cx, y1, x2: cx, y2, width: w, colour: neutralTrack(f.panelColour, f.ink, 0.26), clip: wipeClip({ x1: cx - w, y1: y1 - w, x2: cx + w, y2: y2 + w }, "top", introSpan(ph, 0.16, 0.4), ruleExit(f)) }));
  }
  rows.forEach((row, order) => {
    const rowTop = rowsTop + tops[order]!;
    const centreY = rowTop + (Math.max(MIRROR.thickness, MIRROR.chipH) * u) / 2;
    const chip = chips[order]!;
    const chipEnter = introSpan(ph, 0.24 + 0.06 * order, 0.5 + 0.06 * order);
    const { backing, foreground } = layeredTracks(moveTrack({ x: cx, y: centreY }, { move: pop(0.7), beat: chipEnter }, null), chipEnter, f.textExit);
    pieces.push(panel({ id: `chip:${order}`, z: Z.pill, fromMs: input.fromMs, toMs: input.toMs, width: chipW, height: MIRROR.chipH * u, radius: (MIRROR.chipH / 2) * u, fill: chipFill, track: backing }));
    const chipLine = chip.lines[0];
    if (chipLine) {
      pieces.push(blockTextPiece(chip, { id: `chip:${order}:text`, z: Z.pillText, fromMs: input.fromMs, toMs: input.toMs, text: chipLine.text, fill: f.ink, anchor: "baseline-center", track: foreground, origin: originFor({ x: 0, y: 0 }, { x: 0, y: capOf(chip) / 2 }), language: input.language }));
    }
    const start = 0.34 + 0.08 * order;
    const beat = introSpan(ph, start, start + 0.4);
    const side = (id: string, base: number, sign: number, value: number | null, fill: string, block: TextBlock, z: number, marker: number | null = null) => {
      const end = base + sign * lengthOf(value);
      let frames: Frames = [[beat.startMs, base]];
      if (Math.abs(end - base) > 0.5) {
        const bar = growingBar({ id, z, fromMs: input.fromMs, toMs: input.toMs, orientation: "horizontal", base, end, cross: centreY, thickness: 2 * half, radius: half, squareBase: true, fill, grow: beat, shrink: exitShrink(f) });
        pieces.push(bar.piece);
        frames = bar.endFrames;
      }
      // Past the diamond when it lies beyond the bar end: the readout travels with the bar to there.
      const clear = marker === null ? 0 : lengthOf(marker) + (DIAMOND + 4) * f.u - lengthOf(value);
      if (clear > 0) frames = [[beat.startMs, base], [beat.startMs + beat.durMs, end + sign * clear, "outQuint"]];
      riderH(f, `${id}:value`, block, frames, sign < 0 ? "left" : "right", centreY, beat, pieces);
    };
    side(`left:${order}`, baseL, -1, row.primary.value, f.accent, lefts[order]!, Z.bar, row.extra.value);
    side(`right:${order}`, baseR, 1, row.compare.value, f.secondary, rights[order]!, Z.bar);
    if (row.extra.value !== null) pieces.push(diamond(f, `extra:${order}`, { x: baseL - lengthOf(row.extra.value), y: centreY }, introSpan(ph, start + 0.34, start + 0.5)));
    const legend = legends[order]!;
    if (legend.length > 0) {
      pushColumn(f, `legend:${order}`, legend, cx - chipW / 2 - MIRROR.gap * u, cx + chipW / 2 + MIRROR.gap * u, "center", centreY + (MIRROR.chipH / 2) * u + CAPTION.spacing * u, introSpan(ph, Math.min(0.7, start + 0.2), Math.min(1, start + 0.5)), pieces);
    }
  });
  return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "column-chart-soft-column-chart": softColumnChart,
  "column-chart-stacked-totals": stackedTotals,
  "column-chart-funnel-steps": funnelSteps,
  "column-chart-grouped-mini-columns": groupedMiniColumns,
  "column-chart-contribution-staircase": contributionStaircase,
  "column-chart-capsule-score-rows": capsuleScoreRows,
  "column-chart-distribution-skyline": distributionSkyline,
  "column-chart-growth-sweep": growthSweep,
  "column-chart-floating-capsule-range": floatingCapsuleRange,
  "column-chart-left-versus-right": leftVersusRight,
};

export const columnChartProgram: GraphicProgram = {
  family: "column-chart",
  build: (input) => (VARIANTS[input.variant] ?? softColumnChart)(input),
};
