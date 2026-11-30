import { ellipsePath, type Frames, type Piece, polygonPath, roundedRectPath, type ShapePiece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  type ChartSample,
  type ChartScale,
  chartSamples,
  chartScale,
  combine,
  contrastText,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  gridFractions,
  growClip,
  introSpan,
  layeredTracks,
  type LinePoint,
  lineAnchor,
  linePoints,
  mixColour,
  moveTrack,
  mutedText,
  neutralTrack,
  originFor,
  outroSpan,
  panel,
  type Phases,
  phases,
  plottedPoints,
  pop,
  popOpaque,
  restBox,
  revealedArea,
  revealedLine,
  rise,
  rule,
  sampleReadout,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  softShadow,
  spreadLabels,
  strongestIndexes,
  type TextBlock,
  textBlock,
  wipeClip,
} from "../kit";

/**
 * area-trend: five labelled samples, each with an optional comparison sample, drawn as paired
 * lines, an area, peaks or a sparkline (families.md §25).
 *
 * - `area-trend-crossing-trends`: a title header, two lines that draw together over a faint grid
 *   (the primary thick, the comparison thin) with each series' last value tagged at its end in the
 *   right gutter, the labels under the plot and the summary chip in a footer under a divider.
 * - `area-trend-area-under-the-story`: a quiet title over a large summary with a marker underline;
 *   beneath it a tinted area and its outline wipe across together and the last value lands in a
 *   bubble at the endpoint.
 * - `area-trend-peak-sequence`: five flat triangular peaks rise from one zero baseline at staggered
 *   starts, tinted by height, in fixed overlap order; the tallest carries its value.
 * - `area-trend-sparkline-result`: a compact card whose upper part is the summary, with a small
 *   sparkline revealing underneath and its last value at its end.
 *
 * The comparison series, when any comparison value is entered, is always a second thin line with
 * small dots, drawn in the Comparison colour over the primary geometry. The summary is the creator's
 * statement, never computed. Its marker (chip, underline or bar) is drawn in the Comparison colour
 * when no comparison is drawn, and in the accent when one is, so the comparison colour only ever
 * stands for one thing on screen.
 *
 * A row collapses only when its label and both values are blank; a label with no values stays on the
 * axis; a value with no label gets a neutral `#n`. Lines use the values' own range over both series
 * (shared scale); peaks stand on an honest zero baseline (a negative value is a valley). Charts keep a
 * left-to-right time axis in every language; text aligns by its own direction. On the way out text and
 * nodes go first, lines wipe away and peaks sink into the baseline, then rules, then the card.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const SLOTS = [1, 2, 3, 4, 5].map((n) => ({ label: `point${n}Label`, value: `point${n}Value`, compare: `point${n}Compare` }));
const TIMING = { introMs: 800, outroMs: 320 } as const;
const Z = { card: 0, area: 1, grid: 2, peak: 3, compare: 4, line: 5, node: 6, text: 8, pill: 9, pillText: 10 } as const;
const AXIS_LABEL = { size: 28, min: 20, gap: 22, spare: 12 } as const;
const CHIP = { size: 30, min: 22, padX: 20, padY: 14, gap: 20 } as const;
const TAG = { size: 30, min: 18, padX: 16, padY: 12, gap: 14 } as const;

interface Row {
  readonly primary: ChartSample;
  readonly compare: ChartSample;
}

interface Frame {
  readonly input: GraphicBuildInput;
  readonly ph: Phases;
  readonly u: number;
  readonly panelColour: string;
  readonly ink: string;
  readonly muted: string;
  readonly accent: string;
  readonly secondary: string;
  /** The summary marker's colour: the Comparison colour unless a comparison series is drawn. */
  readonly highlight: string;
  readonly titleBold: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly rows: readonly Row[];
  readonly hasCompare: boolean;
  readonly unit: string;
  readonly left: number;
  readonly right: number;
  readonly textExit: { readonly move: ReturnType<typeof combine>; readonly beat: Beat };
}

const blankSample = (index: number, label: string): ChartSample => ({ index, label, caption: label === "" ? `#${index + 1}` : label, text: "", value: null });

/** The rows: a slot is drawn when its label or either value is entered. */
function rowsOf(input: GraphicBuildInput): Row[] {
  const primary = chartSamples(input, SLOTS.map((slot) => ({ label: slot.label, value: slot.value })));
  const compare = chartSamples(input, SLOTS.map((slot) => ({ label: slot.label, value: slot.compare })));
  const indexes = [...new Set([...primary, ...compare].map((sample) => sample.index))].sort((a, b) => a - b);
  return indexes.map((index) => {
    const label = (input.fields[SLOTS[index]!.label]?.text ?? "").trim();
    return {
      primary: primary.find((sample) => sample.index === index) ?? blankSample(index, label),
      compare: compare.find((sample) => sample.index === index) ?? blankSample(index, label),
    };
  });
}

function frame(input: GraphicBuildInput, cardWidth: number, padX: number): Frame {
  const { u, colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const rows = rowsOf(input);
  const hasCompare = rows.some((row) => row.compare.value !== null);
  const inner = (cardWidth - 2 * padX) * u;
  const panelColour = colours.panel!;
  const ink = colours.text!;
  return {
    input,
    ph,
    u,
    panelColour,
    ink,
    muted: mutedText(ink, panelColour, 0.4),
    accent: colours.accent!,
    secondary: colours.secondary!,
    highlight: hasCompare ? colours.accent! : colours.secondary!,
    titleBold: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    rows,
    hasCompare,
    unit: fields.unit?.text ?? "",
    left: input.centerPx.x - inner / 2,
    right: input.centerPx.x + inner / 2,
    textExit: { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.36) },
  };
}

const text = (f: Frame, key: string) => f.input.fields[key]?.text ?? "";
const capOf = (block: TextBlock) => block.font.capHeight * block.sizePx;
/** Height of a one-line block from its cap top to just under its baseline (descenders included). */
const lineHeightOf = (block: TextBlock) => (block.lines.length > 0 ? capOf(block) + 0.24 * block.sizePx : 0);

// ─── Shared parts ──────────────────────────────────────────────────────────

/** The card: opaque before content arrives, leaving only after the content has gone. */
function card(f: Frame, width: number, height: number, radius: number): ShapePiece {
  const { u, ph, input } = f;
  return panel({
    id: "card",
    z: Z.card,
    fromMs: input.fromMs,
    toMs: input.toMs,
    width: width * u,
    height,
    radius: radius * u,
    fill: f.panelColour,
    shadow: softShadow(u),
    track: moveTrack(input.centerPx, { move: { ...combine(rise(40 * u), fadeScale(0.95)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.45) }, { move: shrink(0.95), beat: outroSpan(ph, 0.6, 1) }),
  });
}

/** A block's lines from `top`, start-aligned, rising in together and fading in turn (their ink boxes may meet). */
function pushBlock(f: Frame, id: string, block: TextBlock, top: number, fill: string, enter: Beat, pieces: Piece[], exit: Beat = f.textExit.beat): void {
  const fades = sequentialFades(enter, exit, block.lines.length);
  const [x1, x2] = [f.left, f.right];
  block.lines.forEach((line, index) => {
    const at = lineAnchor(line, "start", x1, x2);
    pieces.push(blockTextPiece(block, {
      id: `${id}:${index}`,
      z: Z.text,
      fromMs: f.input.fromMs,
      toMs: f.input.toMs,
      text: line.text,
      fill,
      anchor: at.anchor,
      track: { ...moveTrack({ x: at.x, y: top + line.baseline }, { move: rise(16 * f.u), beat: enter }, { move: f.textExit.move, beat: exit }), o: fadeFrames(fades[index]!.fadeIn, fades[index]!.fadeOut) },
      language: f.input.language,
    }));
  });
}

/** A pill (backing + one line of text) centred on `centre`, popping in at `at` (intro fraction). */
function pill(f: Frame, id: string, block: TextBlock, centre: { x: number; y: number }, fill: string, padX: number, padY: number, at: number, pieces: Piece[]): void {
  const line = block.lines[0];
  if (!line) return;
  const { u, ph, input } = f;
  const cap = capOf(block);
  const width = line.width + 2 * padX * u;
  const height = cap + 2 * padY * u;
  const enter = introSpan(ph, at, Math.min(1, at + 0.2));
  const { backing, foreground } = layeredTracks(moveTrack(centre, { move: pop(0.5), beat: enter }, f.textExit), introSpan(ph, at, Math.min(1, at + 0.16)), f.textExit.beat);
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
    origin: originFor(centre, { x: centre.x, y: centre.y + cap / 2 }),
    language: input.language,
  }));
}

const pillSize = (f: Frame, block: TextBlock, padX: number, padY: number) =>
  block.lines[0] ? { width: block.lines[0].width + 2 * padX * f.u, height: capOf(block) + 2 * padY * f.u } : { width: 0, height: 0 };

/** The summary chip, start-aligned in `[x1, x2]` with its top at `top`. */
function summaryChip(f: Frame, block: TextBlock, top: number, at: number, pieces: Piece[]): void {
  const line = block.lines[0];
  if (!line) return;
  const { width, height } = pillSize(f, block, CHIP.padX, CHIP.padY);
  const anchor = lineAnchor(line, "start", f.left, f.right);
  const x = anchor.anchor === "baseline-center" ? anchor.x : anchor.x === f.left ? f.left + width / 2 : f.right - width / 2;
  pill(f, "summary", block, { x, y: top + height / 2 }, f.highlight, CHIP.padX, CHIP.padY, at, pieces);
}

const chipBlock = (f: Frame, maxWidth: number) =>
  textBlock({ text: text(f, "summary"), font: f.bodyBold, sizePx: CHIP.size * f.u, minSizePx: CHIP.min * f.u, maxWidth: maxWidth - 2 * CHIP.padX * f.u }, f.input.measure);

/** Axis labels, one per row, each at most `maxWidth` wide. */
const axisLabels = (f: Frame, maxWidth: number, size: number = AXIS_LABEL.size, min: number = AXIS_LABEL.min): TextBlock[] =>
  f.rows.map((row) => textBlock({ text: row.primary.caption, font: f.body, sizePx: size * f.u, minSizePx: min * f.u, maxWidth }, f.input.measure));

const labelRowHeight = (labels: readonly TextBlock[]) => Math.max(0, ...labels.map(lineHeightOf));

/**
 * Axis labels centred on `xs`, baselines one cap under `top`. Neighbours' ink boxes can meet, so
 * their fades never overlap: each fades in from its start until the next label's, and they leave in turn.
 */
function pushAxisLabels(f: Frame, labels: readonly TextBlock[], xs: readonly number[], top: number, startAt: (order: number) => number, pieces: Piece[]): void {
  const shown = labels.flatMap((block, order) => (block.lines[0] ? [order] : []));
  const exits = sequentialFades(f.textExit.beat, f.textExit.beat, shown.length);
  let free = 0;
  shown.forEach((order, k) => {
    const block = labels[order]!;
    const line = block.lines[0]!;
    const start = startAt(order);
    const next = k + 1 < shown.length ? startAt(shown[k + 1]!) : Number.POSITIVE_INFINITY;
    const fadeFrom = Math.min(1, Math.max(start, free));
    const fadeTo = Math.min(1, fadeFrom + Math.min(0.3, Math.max(0.06, next - fadeFrom)));
    free = fadeTo;
    pieces.push(blockTextPiece(block, {
      id: `label:${order}`,
      z: Z.text,
      fromMs: f.input.fromMs,
      toMs: f.input.toMs,
      text: line.text,
      fill: f.muted,
      anchor: "baseline-center",
      track: {
        ...moveTrack({ x: xs[order]!, y: top + capOf(block) }, { move: rise(12 * f.u), beat: introSpan(f.ph, start, start + 0.3) }, f.textExit),
        o: fadeFrames(introSpan(f.ph, fadeFrom, fadeTo), exits[k]!.fadeOut),
      },
      language: f.input.language,
    }));
  });
}

/** The plot's horizontal extent: inset so the first and last centred labels (and nodes) stay inside. */
function plotSpan(f: Frame, labels: readonly TextBlock[], edge: number, right = f.right): { x1: number; x2: number } {
  const first = labels[0]?.width ?? 0;
  const last = labels[labels.length - 1]?.width ?? 0;
  return { x1: f.left + Math.max(first / 2, edge), x2: right - Math.max(last / 2, edge) };
}

/** A dot of a line, popping at full opacity (it may sit on a line or another dot). */
function node(f: Frame, id: string, at: { x: number; y: number }, radius: number, fill: string, ring: { width: number; colour: string } | null, start: number, exit: Beat): ShapePiece {
  return {
    id,
    kind: "shape",
    z: Z.node,
    fromMs: f.input.fromMs,
    toMs: f.input.toMs,
    track: moveTrack(at, { move: popOpaque(0), beat: introSpan(f.ph, start, Math.min(1, start + 0.14)) }, { move: shrinkOpaque(), beat: exit }),
    path: ellipsePath(0, 0, radius, radius),
    fill: { colour: fill },
    ...(ring ? { stroke: { widthPx: ring.width, colour: ring.colour } } : {}),
  };
}

/**
 * The comparison series as a thin line with small dots, drawn over `reveal` (a single entered value
 * is a dot alone). Dots pop as the line reaches them.
 */
function pushCompare(f: Frame, points: readonly LinePoint[], width: number, dot: number, reveal: { start: number; end: number }, conceal: Beat, pieces: Piece[]): void {
  const line = plottedPoints(points);
  if (line.length === 0) return;
  const { fromMs, toMs } = f.input;
  if (line.length >= 2) {
    pieces.push(revealedLine({ id: "compare", z: Z.compare, fromMs, toMs, points: line, width: width * f.u, colour: f.secondary, reveal: introSpan(f.ph, reveal.start, reveal.end), conceal }));
  }
  const x0 = line[0]![0];
  const xN = line[line.length - 1]![0];
  points.forEach((point, order) => {
    if (point.y === null) return;
    const reach = xN > x0 ? (point.x - x0) / (xN - x0) : 1;
    const start = reveal.start + (reveal.end - reveal.start) * reach - 0.02;
    pieces.push(node(f, `compare:dot:${order}`, { x: point.x, y: point.y }, dot * f.u, f.secondary, null, Math.max(0, start), outroSpan(f.ph, 0, 0.3)));
  });
}

/** The primary line (and optionally its area), drawn over `draw`, nodes popping as it reaches them. */
function pushPrimary(
  f: Frame,
  points: readonly LinePoint[],
  o: { width: number; node: number; ring: number; endNode: number; draw: { start: number; end: number }; area?: { baseY: number; fill: string }; conceal: Beat },
  pieces: Piece[],
): void {
  const line = plottedPoints(points);
  if (line.length === 0) return;
  const { fromMs, toMs } = f.input;
  const draw = introSpan(f.ph, o.draw.start, o.draw.end);
  if (line.length >= 2) {
    if (o.area) {
      const area = revealedArea({ id: "area", z: Z.area, fromMs, toMs, points: line, baseY: o.area.baseY, fill: o.area.fill, reveal: draw, conceal: o.conceal });
      if (area) pieces.push(area);
    }
    pieces.push(revealedLine({ id: "line", z: Z.line, fromMs, toMs, points: line, width: o.width * f.u, colour: f.accent, reveal: draw, conceal: o.conceal }));
  }
  const x0 = line[0]![0];
  const xN = line[line.length - 1]![0];
  const lastOrder = points.reduce((last, point, order) => (point.y === null ? last : order), -1);
  points.forEach((point, order) => {
    if (point.y === null) return;
    const end = order === lastOrder;
    const reach = xN > x0 ? (point.x - x0) / (xN - x0) : 1;
    const start = o.draw.start + (o.draw.end - o.draw.start) * reach - (line.length >= 2 ? 0.02 : 0);
    const radius = (end ? o.endNode : o.node) * f.u;
    if (radius <= 0) return;
    pieces.push(node(f, `node:${order}`, { x: point.x, y: point.y }, radius, end ? f.accent : f.panelColour, { width: o.ring * f.u, colour: end ? f.panelColour : f.accent }, Math.max(0, start), outroSpan(f.ph, 0, 0.32)));
  });
}

/** The last entered sample of a series and its plotted point. */
function lastPoint(points: readonly LinePoint[]): LinePoint | null {
  for (let at = points.length - 1; at >= 0; at--) if (points[at]!.y !== null) return points[at]!;
  return null;
}

/** Whether the series comes down into its last point (an endpoint bubble then hangs below it). */
function endsFalling(points: readonly LinePoint[]): boolean {
  const entered = points.filter((point) => point.y !== null);
  const last = entered[entered.length - 1];
  const before = entered[entered.length - 2];
  return last !== undefined && before !== undefined && before.sample.value! > last.sample.value!;
}

const tagBlock = (f: Frame, sample: ChartSample, maxWidth: number) =>
  textBlock({ text: sampleReadout(sample, f.unit), font: f.titleBold, sizePx: TAG.size * f.u, minSizePx: TAG.min * f.u, maxWidth: maxWidth - 2 * TAG.padX * f.u }, f.input.measure);

/** A faint grid across `[x1, x2]` over the plot, its last rule a firmer baseline; in before the lines, out after them. */
function pushGrid(f: Frame, x1: number, x2: number, top: number, height: number, count: number, pieces: Piece[]): void {
  const opacity = fadeFrames(introSpan(f.ph, 0.16, 0.28), outroSpan(f.ph, 0.4, 0.58));
  gridFractions(count).forEach((fraction, index) => {
    const y = top + fraction * height;
    const base = index === count - 1;
    pieces.push(rule({
      id: `grid:${index}`,
      z: Z.grid,
      fromMs: f.input.fromMs,
      toMs: f.input.toMs,
      x1,
      y1: y,
      x2,
      y2: y,
      width: (base ? 3 : 2) * f.u,
      colour: neutralTrack(f.panelColour, f.ink, base ? 0.2 : 0.09),
      opacity,
    }));
  });
}

/** A solid rule wiped in from the left and wiped away to the right (opaque throughout). */
function wipedRule(f: Frame, id: string, x1: number, x2: number, y: number, thickness: number, colour: string, enter: Beat, exit: Beat): ShapePiece {
  const width = x2 - x1;
  return {
    id,
    kind: "shape",
    z: Z.grid,
    fromMs: f.input.fromMs,
    toMs: f.input.toMs,
    track: { x: [[f.input.fromMs, (x1 + x2) / 2]], y: [[f.input.fromMs, y]] },
    clip: wipeClip({ x1: x1 - 2 * f.u, y1: y - thickness, x2: x2 + 2 * f.u, y2: y + thickness }, "left", enter, exit),
    path: roundedRectPath(-width / 2, -thickness / 2, width, thickness, thickness / 2),
    fill: { colour },
  };
}

const lineScale = (rows: readonly Row[]): ChartScale | null => chartScale(rows.flatMap((row) => [row.primary.value, row.compare.value]), { zero: false });

// ─── Crossing trends ───────────────────────────────────────────────────────

const CROSS = { width: 860, radius: 32, padX: 52, padTop: 48, padBottom: 46, minHeight: 200, titleSize: 44, titleMin: 34, plot: 320, gap: 38, footerGap: 30 } as const;
const CROSS_LINE = { primary: 8, compare: 4, node: 7, ring: 4, endNode: 12, dot: 6 } as const;
const CROSS_DRAW = { start: 0.3, end: 0.76, land: 0.8 } as const;

function crossingTrends(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input, CROSS.width, CROSS.padX);
  const { u, ph } = f;
  const { measure } = input;
  const innerWidth = f.right - f.left;
  const pieces: Piece[] = [];

  const title = textBlock({ text: text(f, "title"), font: f.titleBold, sizePx: CROSS.titleSize * u, minSizePx: CROSS.titleMin * u, maxWidth: innerWidth, maxLines: 2, lineHeight: 1.22 }, measure);
  const summary = chipBlock(f, innerWidth);
  const scale = lineScale(f.rows);

  // Each series' last value tags its end in a right gutter.
  const provisional = linePoints(f.rows.map((row) => row.primary), scale, { x1: 0, x2: 1, y1: 0, y2: 1 });
  const provisionalCompare = linePoints(f.rows.map((row) => row.compare), scale, { x1: 0, x2: 1, y1: 0, y2: 1 });
  const ends = [
    { key: "end", point: lastPoint(provisional), fill: f.accent },
    { key: "compare:end", point: lastPoint(provisionalCompare), fill: f.secondary },
  ].map((end) => ({ ...end, block: end.point ? tagBlock(f, end.point.sample, innerWidth * 0.36) : null }));
  const tagWidth = Math.max(0, ...ends.map((end) => (end.block ? pillSize(f, end.block, TAG.padX, TAG.padY).width : 0)));
  const tagHeight = Math.max(0, ...ends.map((end) => (end.block ? pillSize(f, end.block, TAG.padX, TAG.padY).height : 0)));
  const gutter = tagWidth > 0 ? tagWidth + TAG.gap * u : 0;
  const labels = axisLabels(f, Math.max(1, (innerWidth - gutter) / Math.max(1, f.rows.length) - AXIS_LABEL.spare * u));
  const span = plotSpan(f, labels, (CROSS_LINE.endNode + 4) * u, f.right - gutter);

  const titleHeight = title.lines.length > 0 ? title.height : 0;
  const showPlot = f.rows.length > 0;
  const labelHeight = labelRowHeight(labels);
  const plotHeight = CROSS.plot * u;
  const chip = pillSize(f, summary, CHIP.padX, CHIP.padY);
  const plotBlock = showPlot ? plotHeight + (labelHeight > 0 ? AXIS_LABEL.gap * u + labelHeight : 0) : 0;
  const footer = chip.height > 0 ? CROSS.footerGap * u * 2 + chip.height : 0;
  const contentHeight = titleHeight + (titleHeight > 0 && plotBlock > 0 ? CROSS.gap * u : 0) + plotBlock + (plotBlock + titleHeight > 0 ? footer : chip.height);
  const cardHeight = Math.max(CROSS.minHeight * u, contentHeight + (CROSS.padTop + CROSS.padBottom) * u);
  const contentTop = input.centerPx.y - contentHeight / 2;
  pieces.push(card(f, CROSS.width, cardHeight, CROSS.radius));
  pushBlock(f, "title", title, contentTop, f.ink, introSpan(ph, 0.16, 0.55), pieces);

  const plotTop = contentTop + titleHeight + (titleHeight > 0 ? CROSS.gap * u : 0);
  const plotBottom = plotTop + plotHeight;
  const reach = Math.max((CROSS_LINE.endNode + CROSS_LINE.ring) * u, tagHeight / 2);
  if (showPlot) {
    const data = { x1: span.x1, x2: span.x2, y1: plotTop + reach, y2: plotBottom - reach };
    const points = linePoints(f.rows.map((row) => row.primary), scale, data);
    const comparePoints = linePoints(f.rows.map((row) => row.compare), scale, data);
    pushGrid(f, f.left, span.x2 + (CROSS_LINE.endNode + 4) * u, plotTop, plotHeight, 4, pieces);
    const conceal = outroSpan(ph, 0.12, 0.48);
    pushCompare(f, comparePoints, CROSS_LINE.compare, CROSS_LINE.dot, CROSS_DRAW, conceal, pieces);
    pushPrimary(f, points, { width: CROSS_LINE.primary, node: CROSS_LINE.node, ring: CROSS_LINE.ring, endNode: CROSS_LINE.endNode, draw: CROSS_DRAW, conceal }, pieces);

    // End tags beside both line ends, spread apart so they never collide.
    const placed = [
      { ...ends[0]!, point: lastPoint(points) },
      { ...ends[1]!, point: lastPoint(comparePoints) },
    ].filter((end) => end.point && end.block && end.block.lines.length > 0);
    const heights = placed.map((end) => pillSize(f, end.block!, TAG.padX, TAG.padY).height);
    const ys = spreadLabels(placed.map((end, k) => ({ centre: end.point!.y!, size: heights[k]! })), { min: plotTop, max: plotBottom, gap: 10 * u });
    const tagX1 = span.x2 + (CROSS_LINE.endNode + 4) * u + TAG.gap * u - 4 * u;
    placed.forEach((end, k) => {
      const width = pillSize(f, end.block!, TAG.padX, TAG.padY).width;
      pill(f, end.key, end.block!, { x: Math.min(f.right - width / 2, tagX1 + width / 2), y: ys[k]! }, end.fill, TAG.padX, TAG.padY, CROSS_DRAW.land + 0.02 * k, pieces);
    });
    pushAxisLabels(f, labels, points.map((point) => point.x), plotBottom + AXIS_LABEL.gap * u, (order) => 0.24 + 0.05 * order, pieces);
  }

  if (chip.height > 0) {
    const plotEnd = plotTop + plotBlock;
    const hasAbove = plotBlock + titleHeight > 0;
    if (hasAbove) {
      const y = plotEnd + CROSS.footerGap * u;
      pieces.push(wipedRule(f, "divider", f.left, f.right, y, 2 * u, neutralTrack(f.panelColour, f.ink, 0.14), introSpan(ph, 0.5, 0.8), outroSpan(ph, 0.3, 0.56)));
    }
    summaryChip(f, summary, hasAbove ? plotEnd + 2 * CROSS.footerGap * u : contentTop, CROSS_DRAW.land + 0.06, pieces);
  }
  return { pieces, box: restBox(pieces, measure, ph, input.centerPx) };
}

// ─── Area under the story ──────────────────────────────────────────────────

const AREA = { width: 820, radius: 34, padX: 56, padTop: 50, padBottom: 46, minHeight: 200, titleSize: 30, titleMin: 24, summarySize: 104, summaryMin: 52, plot: 300, gap: 40, underline: 12, underlineGap: 4 } as const;
const AREA_LINE = { width: 6, compare: 4, node: 0, ring: 5, endNode: 13, dot: 6 } as const;
const AREA_DRAW = { start: 0.28, end: 0.74, land: 0.8 } as const;
const BUBBLE = { size: 32, min: 22, padX: 18, padY: 14, gap: 14 } as const;

function areaUnderTheStory(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input, AREA.width, AREA.padX);
  const { u, ph } = f;
  const { fromMs, toMs, measure } = input;
  const innerWidth = f.right - f.left;
  const pieces: Piece[] = [];

  const title = textBlock({ text: text(f, "title"), font: f.bodyBold, sizePx: AREA.titleSize * u, minSizePx: AREA.titleMin * u, maxWidth: innerWidth, maxLines: 2, lineHeight: 1.3 }, measure);
  const summary = textBlock({ text: text(f, "summary"), font: f.titleBold, sizePx: AREA.summarySize * u, minSizePx: AREA.summaryMin * u, maxWidth: innerWidth }, measure);
  const scale = lineScale(f.rows);
  const labels = axisLabels(f, Math.max(1, innerWidth / Math.max(1, f.rows.length) - AXIS_LABEL.spare * u));
  const nodeReach = (AREA_LINE.endNode + AREA_LINE.ring) * u;
  const span = plotSpan(f, labels, nodeReach);

  const provisional = linePoints(f.rows.map((row) => row.primary), scale, { x1: 0, x2: 1, y1: 0, y2: 1 });
  const last = lastPoint(provisional);
  const below = endsFalling(provisional);
  const bubble = last ? textBlock({ text: sampleReadout(last.sample, f.unit), font: f.titleBold, sizePx: BUBBLE.size * u, minSizePx: BUBBLE.min * u, maxWidth: innerWidth / 2 }, measure) : null;
  const bubbleHeight = bubble && bubble.lines.length > 0 ? capOf(bubble) + 2 * BUBBLE.padY * u : 0;
  const band = bubbleHeight > 0 ? nodeReach + BUBBLE.gap * u + bubbleHeight : nodeReach;

  const titleHeight = title.lines.length > 0 ? title.height : 0;
  const summaryLine = summary.lines[0];
  const summaryHeight = summaryLine ? capOf(summary) + AREA.underlineGap * u + AREA.underline * u + 0.3 * summary.sizePx : 0;
  const headGap = titleHeight > 0 && summaryHeight > 0 ? 18 * u : 0;
  const headHeight = titleHeight + headGap + summaryHeight;
  const showPlot = f.rows.length > 0;
  const labelHeight = labelRowHeight(labels);
  const plotHeight = AREA.plot * u;
  const contentHeight = headHeight + (showPlot ? (headHeight > 0 ? AREA.gap * u : 0) + plotHeight + (labelHeight > 0 ? AXIS_LABEL.gap * u + labelHeight : 0) : 0);
  const cardHeight = Math.max(AREA.minHeight * u, contentHeight + (AREA.padTop + AREA.padBottom) * u);
  const contentTop = input.centerPx.y - contentHeight / 2;
  pieces.push(card(f, AREA.width, cardHeight, AREA.radius));

  // The result lands first, then the chart draws beneath it.
  pushBlock(f, "title", title, contentTop, f.muted, introSpan(ph, 0.4, 0.72), pieces, outroSpan(ph, 0, 0.18));
  if (summaryLine) {
    const top = contentTop + titleHeight + headGap;
    const at = lineAnchor(summaryLine, "start", f.left, f.right);
    const baseline = top + capOf(summary);
    pieces.push(blockTextPiece(summary, {
      id: "summary",
      z: Z.text,
      fromMs,
      toMs,
      text: summaryLine.text,
      fill: f.ink,
      anchor: at.anchor,
      track: moveTrack({ x: at.x, y: baseline }, { move: rise(22 * u), beat: introSpan(ph, 0.16, 0.5) }, { move: f.textExit.move, beat: outroSpan(ph, 0.18, 0.36) }),
      language: input.language,
    }));
    // The marker underline wipes in along the summary's reading direction, just under its descenders.
    const x1 = at.anchor === "baseline-left" ? at.x : at.x - summaryLine.width / 2;
    const y = baseline + 0.3 * summary.sizePx + AREA.underlineGap * u + (AREA.underline * u) / 2;
    const width = summaryLine.width;
    const rtl = summaryLine.direction === "rtl";
    pieces.push({
      id: "summary:mark",
      kind: "shape",
      z: Z.text,
      fromMs,
      toMs,
      track: { x: [[fromMs, x1 + width / 2]], y: [[fromMs, y]] },
      clip: wipeClip({ x1: x1 - 2 * u, y1: y - AREA.underline * u, x2: x1 + width + 2 * u, y2: y + AREA.underline * u }, rtl ? "right" : "left", introSpan(ph, 0.34, 0.66), outroSpan(ph, 0.1, 0.4), "out"),
      path: roundedRectPath(-width / 2, (-AREA.underline * u) / 2, width, AREA.underline * u, (AREA.underline * u) / 2),
      fill: { colour: f.highlight },
    });
  }
  if (!showPlot) return { pieces, box: restBox(pieces, measure, ph, input.centerPx) };

  const plotTop = contentTop + headHeight + (headHeight > 0 ? AREA.gap * u : 0);
  const plotBottom = plotTop + plotHeight;
  const data = { x1: span.x1, x2: span.x2, y1: plotTop + (below ? nodeReach : band), y2: plotBottom - (below ? band : nodeReach) };
  const points = linePoints(f.rows.map((row) => row.primary), scale, data);
  const comparePoints = linePoints(f.rows.map((row) => row.compare), scale, data);
  const conceal = outroSpan(ph, 0.12, 0.48);
  pieces.push(wipedRule(f, "base", f.left, f.right, plotBottom, 3 * u, neutralTrack(f.panelColour, f.ink, 0.2), introSpan(ph, 0.14, 0.4), outroSpan(ph, 0.4, 0.58)));
  pushPrimary(f, points, { width: AREA_LINE.width, node: AREA_LINE.node, ring: AREA_LINE.ring, endNode: AREA_LINE.endNode, draw: AREA_DRAW, area: { baseY: plotBottom - 1.5 * u, fill: mixColour(f.panelColour, f.accent, 0.16) }, conceal }, pieces);
  pushCompare(f, comparePoints, AREA_LINE.compare, AREA_LINE.dot, AREA_DRAW, conceal, pieces);

  const end = lastPoint(points);
  if (end && bubble && bubble.lines.length > 0) {
    const width = bubble.lines[0]!.width + 2 * BUBBLE.padX * u;
    const x = Math.min(f.right - width / 2, Math.max(f.left + width / 2, end.x));
    const offset = nodeReach + BUBBLE.gap * u + bubbleHeight / 2;
    pill(f, "end", bubble, { x, y: end.y! + (below ? offset : -offset) }, f.ink, BUBBLE.padX, BUBBLE.padY, AREA_DRAW.land, pieces);
  }
  pushAxisLabels(f, labels, points.map((point) => point.x), plotBottom + AXIS_LABEL.gap * u, (order) => 0.26 + 0.05 * order, pieces);
  return { pieces, box: restBox(pieces, measure, ph, input.centerPx) };
}

// ─── Peak sequence ─────────────────────────────────────────────────────────

const PEAK = { width: 860, radius: 32, padX: 52, padTop: 48, padBottom: 46, minHeight: 200, titleSize: 44, titleMin: 34, plot: 340, gap: 40, base: 4, foot: 0.66, outline: 3 } as const;
const PEAK_RISE = { start: 0.24, step: 0.09, dur: 0.4 } as const;
const PEAK_COMPARE = { start: 0.62, end: 0.9 } as const;

function peakSequence(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input, PEAK.width, PEAK.padX);
  const { u, ph } = f;
  const { fromMs, toMs, measure } = input;
  const innerWidth = f.right - f.left;
  const pieces: Piece[] = [];

  const title = textBlock({ text: text(f, "title"), font: f.titleBold, sizePx: PEAK.titleSize * u, minSizePx: PEAK.titleMin * u, maxWidth: innerWidth, maxLines: 2, lineHeight: 1.22 }, measure);
  const summary = chipBlock(f, innerWidth);
  const n = f.rows.length;
  const slot = innerWidth / Math.max(1, n);
  const labels = axisLabels(f, Math.max(1, slot - AXIS_LABEL.spare * u));
  const scale = chartScale(f.rows.flatMap((row) => [row.primary.value, row.compare.value]), { zero: true });

  // The tallest peak carries its value in a tag above its apex.
  const strongest = strongestIndexes(f.rows.map((row) => row.primary));
  const topRow = f.rows.find((row) => strongest.has(row.primary.index));
  const topTag = topRow ? tagBlock(f, topRow.primary, innerWidth * 0.5) : null;
  const topTagSize = topTag ? pillSize(f, topTag, TAG.padX, TAG.padY) : { width: 0, height: 0 };
  const band = topTagSize.height > 0 ? topTagSize.height + TAG.gap * u : 0;

  const titleHeight = title.lines.length > 0 ? title.height : 0;
  const chip = pillSize(f, summary, CHIP.padX, CHIP.padY);
  const headHeight = titleHeight + (titleHeight > 0 && chip.height > 0 ? CHIP.gap * u : 0) + chip.height;
  const showPlot = n > 0;
  const labelHeight = labelRowHeight(labels);
  const plotHeight = PEAK.plot * u;
  const contentHeight = headHeight + (showPlot ? (headHeight > 0 ? PEAK.gap * u : 0) + plotHeight + (labelHeight > 0 ? AXIS_LABEL.gap * u + labelHeight : 0) : 0);
  const cardHeight = Math.max(PEAK.minHeight * u, contentHeight + (PEAK.padTop + PEAK.padBottom) * u);
  const contentTop = input.centerPx.y - contentHeight / 2;
  pieces.push(card(f, PEAK.width, cardHeight, PEAK.radius));
  pushBlock(f, "title", title, contentTop, f.ink, introSpan(ph, 0.16, 0.54), pieces);
  if (chip.height > 0) summaryChip(f, summary, contentTop + titleHeight + (titleHeight > 0 ? CHIP.gap * u : 0), 0.78, pieces);
  if (!showPlot) return { pieces, box: restBox(pieces, measure, ph, input.centerPx) };

  const plotTop = contentTop + headHeight + (headHeight > 0 ? PEAK.gap * u : 0);
  const plotBottom = plotTop + plotHeight;
  const valueTop = plotTop + band;
  const yOf = (value: number) => (scale ? plotBottom - scale.at(value) * (plotBottom - valueTop) : plotBottom);
  const baseY = scale ? yOf(0) : plotBottom;
  const xs = f.rows.map((_, order) => f.left + (order + 0.5) * slot);
  const foot = slot * PEAK.foot;

  // Peaks, tinted by height (the tallest in the accent), overlapping in fixed slot order.
  const entered = f.rows.map((row) => row.primary.value).filter((value): value is number => value !== null).sort((a, b) => a - b);
  const exit = outroSpan(ph, 0.08, 0.5);
  f.rows.forEach((row, order) => {
    const value = row.primary.value;
    if (value === null || !scale || value === 0) return;
    const rank = entered.length > 1 ? entered.indexOf(value) / (entered.length - 1) : 1;
    const tint = strongest.has(row.primary.index) ? 1 : 0.32 + 0.4 * rank;
    const cx = xs[order]!;
    const apex = yOf(value) - baseY;
    const leftFoot = Math.max(f.left, cx - foot) - cx;
    const rightFoot = Math.min(f.right, cx + foot) - cx;
    const start = PEAK_RISE.start + PEAK_RISE.step * order;
    const enter = introSpan(ph, start, Math.min(1, start + PEAK_RISE.dur));
    const sy: Frames = [[enter.startMs, 0], [enter.startMs + enter.durMs, 1, "outQuint"], [exit.startMs, 1], [exit.startMs + exit.durMs, 0, "in"]];
    pieces.push({
      id: `peak:${order}`,
      kind: "shape",
      z: Z.peak,
      fromMs,
      toMs,
      track: { x: [[fromMs, cx]], y: [[fromMs, baseY]], sy },
      path: polygonPath([[leftFoot, 0], [0, apex], [rightFoot, 0]]),
      fill: { colour: mixColour(f.panelColour, f.accent, tint) },
      stroke: { widthPx: PEAK.outline * u, colour: f.panelColour },
    });
  });
  const lastRise = PEAK_RISE.start + PEAK_RISE.step * Math.max(0, n - 1) + PEAK_RISE.dur * 0.6;
  pieces.push(wipedRule(f, "base", f.left, f.right, baseY, PEAK.base * u, neutralTrack(f.panelColour, f.ink, 0.24), introSpan(ph, 0.12, 0.34), outroSpan(ph, 0.5, 0.62)));

  // The comparison runs over the peaks once they have risen.
  const comparePoints: LinePoint[] = f.rows.map((row, order) => ({ sample: row.compare, x: xs[order]!, y: row.compare.value === null || !scale ? null : yOf(row.compare.value) }));
  pushCompare(f, comparePoints, 4, 7, { start: Math.min(0.7, Math.max(PEAK_COMPARE.start, lastRise - 0.1)), end: PEAK_COMPARE.end }, outroSpan(ph, 0.04, 0.3), pieces);

  if (topRow && topTag && topTag.lines.length > 0) {
    const order = f.rows.indexOf(topRow);
    const value = topRow.primary.value!;
    const apexY = value > 0 ? yOf(value) : baseY;
    const x = Math.min(f.right - topTagSize.width / 2, Math.max(f.left + topTagSize.width / 2, xs[order]!));
    pill(f, "top", topTag, { x, y: apexY - TAG.gap * u - topTagSize.height / 2 }, f.ink, TAG.padX, TAG.padY, Math.min(0.8, lastRise), pieces);
  }
  pushAxisLabels(f, labels, xs, plotBottom + AXIS_LABEL.gap * u, (order) => PEAK_RISE.start + PEAK_RISE.step * order, pieces);
  return { pieces, box: restBox(pieces, measure, ph, input.centerPx) };
}

// ─── Sparkline result ──────────────────────────────────────────────────────

const SPARK = { width: 680, radius: 40, padX: 52, padTop: 50, padBottom: 46, minHeight: 200, titleSize: 30, titleMin: 24, summarySize: 132, summaryMin: 56, bar: 14, barGap: 26, plot: 130, gap: 40 } as const;
const SPARK_LINE = { width: 6, compare: 3, node: 0, ring: 4, endNode: 10, dot: 5 } as const;
const SPARK_DRAW = { start: 0.4, end: 0.82, land: 0.84 } as const;
const SPARK_LABEL = { size: 22, min: 16, gap: 18 } as const;

function sparklineResult(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input, SPARK.width, SPARK.padX);
  const { u, ph } = f;
  const { fromMs, toMs, measure } = input;
  const innerWidth = f.right - f.left;
  const pieces: Piece[] = [];

  const title = textBlock({ text: text(f, "title"), font: f.bodyBold, sizePx: SPARK.titleSize * u, minSizePx: SPARK.titleMin * u, maxWidth: innerWidth, maxLines: 2, lineHeight: 1.3 }, measure);
  const barRoom = (SPARK.bar + SPARK.barGap) * u;
  const summary = textBlock({ text: text(f, "summary"), font: f.titleBold, sizePx: SPARK.summarySize * u, minSizePx: SPARK.summaryMin * u, maxWidth: innerWidth - barRoom }, measure);
  const scale = lineScale(f.rows);

  // The last value sits at the sparkline's end, in a right gutter.
  const provisional = linePoints(f.rows.map((row) => row.primary), scale, { x1: 0, x2: 1, y1: 0, y2: 1 });
  const last = lastPoint(provisional);
  const endBlock = last ? textBlock({ text: sampleReadout(last.sample, f.unit), font: f.titleBold, sizePx: 32 * u, minSizePx: 18 * u, maxWidth: innerWidth * 0.4 }, measure) : null;
  const endWidth = endBlock?.lines[0] ? endBlock.lines[0].width : 0;
  const gutter = endWidth > 0 ? endWidth + 22 * u : 0;
  const labels = axisLabels(f, Math.max(1, (innerWidth - gutter) / Math.max(1, f.rows.length) - 8 * u), SPARK_LABEL.size, SPARK_LABEL.min);
  const nodeReach = (SPARK_LINE.endNode + SPARK_LINE.ring) * u;
  const span = plotSpan(f, labels, nodeReach, f.right - gutter);

  const titleHeight = title.lines.length > 0 ? title.height : 0;
  const summaryLine = summary.lines[0];
  const summaryHeight = summaryLine ? capOf(summary) : 0;
  const headGap = titleHeight > 0 && summaryHeight > 0 ? 28 * u : 0;
  const headHeight = titleHeight + headGap + summaryHeight;
  const showPlot = f.rows.length > 0;
  const labelHeight = labelRowHeight(labels);
  const plotHeight = SPARK.plot * u;
  const contentHeight = headHeight + (showPlot ? (headHeight > 0 ? SPARK.gap * u : 0) + plotHeight + (labelHeight > 0 ? SPARK_LABEL.gap * u + labelHeight : 0) : 0);
  const cardHeight = Math.max(SPARK.minHeight * u, contentHeight + (SPARK.padTop + SPARK.padBottom) * u);
  const contentTop = input.centerPx.y - contentHeight / 2;
  pieces.push(card(f, SPARK.width, cardHeight, SPARK.radius));
  pushBlock(f, "title", title, contentTop, f.muted, introSpan(ph, 0.4, 0.72), pieces, outroSpan(ph, 0, 0.18));

  if (summaryLine) {
    // A marker bar on the summary's start side grows up beside it.
    const rtl = summaryLine.direction === "rtl";
    const top = contentTop + titleHeight + headGap;
    const x1 = rtl ? f.left : f.left + barRoom;
    const x2 = rtl ? f.right - barRoom : f.right;
    const at = lineAnchor(summaryLine, "start", x1, x2);
    const baseline = top + capOf(summary);
    pieces.push(blockTextPiece(summary, {
      id: "summary",
      z: Z.text,
      fromMs,
      toMs,
      text: summaryLine.text,
      fill: f.ink,
      anchor: at.anchor,
      track: moveTrack({ x: at.x, y: baseline }, { move: rise(24 * u), beat: introSpan(ph, 0.16, 0.5) }, { move: f.textExit.move, beat: outroSpan(ph, 0.18, 0.36) }),
      language: input.language,
    }));
    const barX = rtl ? f.right - (SPARK.bar * u) / 2 : f.left + (SPARK.bar * u) / 2;
    const barHeight = capOf(summary);
    pieces.push({
      id: "summary:mark",
      kind: "shape",
      z: Z.text,
      fromMs,
      toMs,
      track: { x: [[fromMs, barX]], y: [[fromMs, top + barHeight / 2]] },
      clip: growClip({ x1: barX - SPARK.bar * u, y1: top - 2 * u, x2: barX + SPARK.bar * u, y2: top + barHeight + 2 * u }, "bottom", introSpan(ph, 0.2, 0.5), outroSpan(ph, 0.1, 0.4)),
      path: roundedRectPath((-SPARK.bar * u) / 2, -barHeight / 2, SPARK.bar * u, barHeight, (SPARK.bar * u) / 2),
      fill: { colour: f.highlight },
    });
  }
  if (!showPlot) return { pieces, box: restBox(pieces, measure, ph, input.centerPx) };

  const plotTop = contentTop + headHeight + (headHeight > 0 ? SPARK.gap * u : 0);
  const plotBottom = plotTop + plotHeight;
  const data = { x1: span.x1, x2: span.x2, y1: plotTop + nodeReach, y2: plotBottom - nodeReach };
  const points = linePoints(f.rows.map((row) => row.primary), scale, data);
  const comparePoints = linePoints(f.rows.map((row) => row.compare), scale, data);
  const conceal = outroSpan(ph, 0.12, 0.48);
  pushPrimary(f, points, { width: SPARK_LINE.width, node: SPARK_LINE.node, ring: SPARK_LINE.ring, endNode: SPARK_LINE.endNode, draw: SPARK_DRAW, area: { baseY: plotBottom, fill: mixColour(f.panelColour, f.accent, 0.12) }, conceal }, pieces);
  pushCompare(f, comparePoints, SPARK_LINE.compare, SPARK_LINE.dot, SPARK_DRAW, conceal, pieces);

  const end = lastPoint(points);
  const endLine = endBlock?.lines[0];
  if (end && endBlock && endLine) {
    const x = Math.min(f.right - endLine.width, end.x + nodeReach + 12 * u);
    const cap = capOf(endBlock);
    const y = Math.min(plotBottom, Math.max(plotTop + cap, end.y! + cap / 2));
    pieces.push(blockTextPiece(endBlock, {
      id: "end",
      z: Z.text,
      fromMs,
      toMs,
      text: endLine.text,
      fill: f.ink,
      anchor: "baseline-left",
      track: moveTrack({ x, y }, { move: rise(10 * u), beat: introSpan(ph, SPARK_DRAW.land - 0.04, 1) }, f.textExit),
      language: input.language,
    }));
  }
  pushAxisLabels(f, labels, points.map((point) => point.x), plotBottom + SPARK_LABEL.gap * u, (order) => 0.4 + 0.05 * order, pieces);
  return { pieces, box: restBox(pieces, measure, ph, input.centerPx) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "area-trend-crossing-trends": crossingTrends,
  "area-trend-area-under-the-story": areaUnderTheStory,
  "area-trend-peak-sequence": peakSequence,
  "area-trend-sparkline-result": sparklineResult,
};

export const areaTrendProgram: GraphicProgram = {
  family: "area-trend",
  build: (input) => (VARIANTS[input.variant] ?? crossingTrends)(input),
};
