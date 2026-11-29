import { ellipsePath, type Frames, type Piece, roundedRectPath, type ShapePiece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  blockTextPiece,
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
  restBox,
  revealedArea,
  revealedLine,
  revealedSections,
  rise,
  sequentialFades,
  rule,
  sampleReadout,
  shrink,
  shrinkOpaque,
  sink,
  softShadow,
  type TextBlock,
  textBlock,
} from "../kit";

/**
 * trend-line: five labelled values joined into a trend, with an endpoint summary (families.md §5).
 *
 * `trend-line-classic` (OpusClip's Trend line): a card with the title, a restrained grid and the
 * five day labels under it. A tinted area and its line draw left to right, each node popping as the
 * line reaches it; once the line has drawn, the last value lands in a bubble at the endpoint (above
 * it, or below when the line comes down into it) and the summary pill pops under the title.
 *
 * `trend-line-point-by-point`: no grid. A thick line in the text colour joins oversized accent
 * nodes that carry their values; one node pops, then the next segment draws, then the next node.
 *
 * Lines use the values' own range (a line needs no zero baseline); one repeated value sits mid-plot.
 * A blank value keeps its label on the axis and the line joins the entered neighbours; a point with
 * both blank goes. Charts keep a left-to-right time axis in every language; text aligns by its own
 * direction. On the way out the text and nodes go first, the line wipes away, then the grid and the
 * card, so no two translucent pieces ever stack.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const POINTS = [1, 2, 3, 4, 5].map((n) => ({ label: `point${n}Label`, value: `point${n}Value` }));
const TIMING = { introMs: 800, outroMs: 320 } as const;
const TITLE = { size: 44, min: 34, lines: 2, lineHeight: 1.24 } as const;
const AXIS_LABEL = { size: 28, min: 20, gap: 22, spare: 12 } as const;

interface Frame {
  readonly input: GraphicBuildInput;
  readonly ph: Phases;
  readonly u: number;
  readonly panelColour: string;
  readonly ink: string;
  readonly accent: string;
  readonly titleBold: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly points: ReturnType<typeof chartSamples>;
  readonly scale: ReturnType<typeof chartScale>;
  readonly unit: string;
  readonly summary: string;
  readonly left: number;
  readonly right: number;
  readonly textExit: { readonly move: ReturnType<typeof combine>; readonly beat: { startMs: number; durMs: number } };
}

function frame(input: GraphicBuildInput, cardWidth: number, padX: number): Frame {
  const { u, colours, fields } = input;
  const points = chartSamples(input, POINTS);
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const inner = (cardWidth - 2 * padX) * u;
  return {
    input,
    ph,
    u,
    panelColour: colours.panel!,
    ink: colours.text!,
    accent: colours.accent!,
    titleBold: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    points,
    scale: chartScale(points.map((point) => point.value), { zero: false }),
    unit: fields.unit?.text ?? "",
    summary: fields.summary?.text ?? "",
    left: input.centerPx.x - inner / 2,
    right: input.centerPx.x + inner / 2,
    textExit: { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.36) },
  };
}

function titleBlock(f: Frame): TextBlock {
  return textBlock(
    { text: f.input.fields.title?.text ?? "", font: f.titleBold, sizePx: TITLE.size * f.u, minSizePx: TITLE.min * f.u, maxWidth: f.right - f.left, maxLines: TITLE.lines, lineHeight: TITLE.lineHeight },
    f.input.measure,
  );
}

/** The card: opaque before content arrives, leaving only after the content has gone. */
function card(f: Frame, width: number, height: number, radius: number): ShapePiece {
  const { u, ph, input } = f;
  return panel({
    id: "card",
    z: 0,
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

function pushTitle(f: Frame, block: TextBlock, top: number, pieces: Piece[]): void {
  // Lines of one block fade one after another (their ink boxes may overlap); they rise together.
  const enter = introSpan(f.ph, 0.16, 0.55);
  const fades = sequentialFades(enter, f.textExit.beat, block.lines.length);
  block.lines.forEach((line, index) => {
    const at = lineAnchor(line, "start", f.left, f.right);
    pieces.push(blockTextPiece(block, {
      id: `title:${index}`,
      z: 6,
      fromMs: f.input.fromMs,
      toMs: f.input.toMs,
      text: line.text,
      fill: f.ink,
      anchor: at.anchor,
      track: { ...moveTrack({ x: at.x, y: top + line.baseline }, { move: rise(18 * f.u), beat: enter }, f.textExit), o: fadeFrames(fades[index]!.fadeIn, fades[index]!.fadeOut) },
      language: f.input.language,
    }));
  });
}

/** Axis labels, one per point, each at most `maxWidth` wide. */
const axisLabels = (f: Frame, maxWidth: number): TextBlock[] =>
  f.points.map((point) => textBlock({ text: point.caption, font: f.body, sizePx: AXIS_LABEL.size * f.u, minSizePx: AXIS_LABEL.min * f.u, maxWidth }, f.input.measure));

/** The plot's horizontal extent: inset so the first and last centred labels (and nodes) stay inside the card. */
function plotSpan(f: Frame, labels: readonly TextBlock[], edge: number): { x1: number; x2: number } {
  const first = labels[0]?.width ?? 0;
  const last = labels[labels.length - 1]?.width ?? 0;
  return { x1: f.left + Math.max(first / 2, edge), x2: f.right - Math.max(last / 2, edge) };
}

function pushAxisLabels(f: Frame, labels: readonly TextBlock[], points: readonly LinePoint[], baselineTop: number, startAt: (order: number) => number, pieces: Piece[]): void {
  // Neighbouring labels' ink boxes can meet, so their fades never overlap: each fades in from its
  // start until the next label's (at most 0.3 of the intro, at least 0.06), and they leave in turn.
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
      z: 6,
      fromMs: f.input.fromMs,
      toMs: f.input.toMs,
      text: line.text,
      fill: mutedText(f.ink, f.panelColour, 0.4),
      anchor: "baseline-center",
      track: {
        ...moveTrack({ x: points[order]!.x, y: baselineTop + f.body.capHeight * block.sizePx }, { move: rise(12 * f.u), beat: introSpan(f.ph, start, start + 0.3) }, f.textExit),
        o: fadeFrames(introSpan(f.ph, fadeFrom, fadeTo), exits[k]!.fadeOut),
      },
      language: f.input.language,
    }));
  });
}

const CLASSIC = { width: 820, radius: 32, padX: 52, padTop: 50, padBottom: 48, minHeight: 200 } as const;
const PILL = { size: 30, min: 22, padX: 20, padY: 14, gap: 20, radius: 999 } as const;
const PLOT = { height: 300, gap: 40, rules: 4, rule: 2, baseRule: 3 } as const;
const LINE = { width: 7, node: 9, nodeRing: 5, endNode: 14, endRing: 5 } as const;
const BUBBLE = { size: 32, min: 22, padX: 18, padY: 14, gap: 14, radius: 16 } as const;
/** The line draws over this share of the intro; the endpoint lands after it. */
const DRAW = { start: 0.3, end: 0.76, nodePop: 0.14, land: 0.8 } as const;

/** A pill (backing + text, one shared pop) — the summary under the title, the value bubble at the endpoint. */
function pill(f: Frame, id: string, block: TextBlock, centre: { x: number; y: number }, fill: string, ink: string, radius: number, padX: number, padY: number, at: number, pieces: Piece[]): void {
  const line = block.lines[0];
  if (!line) return;
  const { u, ph, input } = f;
  const cap = block.font.capHeight * block.sizePx;
  const width = line.width + 2 * padX * u;
  const height = cap + 2 * padY * u;
  const enter = introSpan(ph, at, Math.min(1, at + 0.2));
  const { backing, foreground } = layeredTracks(moveTrack(centre, { move: pop(0.5), beat: enter }, f.textExit), introSpan(ph, at, Math.min(1, at + 0.16)), f.textExit.beat);
  pieces.push(panel({ id, z: 7, fromMs: input.fromMs, toMs: input.toMs, width, height, radius: Math.min(radius * u, height / 2), fill, track: backing }));
  pieces.push(blockTextPiece(block, {
    id: `${id}:text`,
    z: 8,
    fromMs: input.fromMs,
    toMs: input.toMs,
    text: line.text,
    fill: ink,
    anchor: "baseline-center",
    track: foreground,
    origin: originFor(centre, { x: centre.x, y: centre.y + cap / 2 }),
    language: input.language,
  }));
}

function trendLineClassic(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input, CLASSIC.width, CLASSIC.padX);
  const { u, ph, scale } = f;
  const { fromMs, toMs, measure } = input;
  const innerWidth = f.right - f.left;
  const pieces: Piece[] = [];

  const title = titleBlock(f);
  const summary = textBlock({ text: f.summary, font: f.bodyBold, sizePx: PILL.size * u, minSizePx: PILL.min * u, maxWidth: innerWidth - 2 * PILL.padX * u }, measure);
  const labels = axisLabels(f, Math.max(1, innerWidth / Math.max(1, f.points.length) - AXIS_LABEL.spare * u));
  const span = plotSpan(f, labels, (LINE.endNode + LINE.endRing) * u);

  // The endpoint bubble's side: above the last node unless the line comes down into it.
  const entered = f.points.filter((point) => point.value !== null);
  const last = entered[entered.length - 1];
  const before = entered[entered.length - 2];
  const below = last !== undefined && before !== undefined && before.value! > last.value!;
  const bubble = last ? textBlock({ text: sampleReadout(last, f.unit), font: f.titleBold, sizePx: BUBBLE.size * u, minSizePx: BUBBLE.min * u, maxWidth: innerWidth / 2 }, measure) : null;
  const bubbleHeight = bubble && bubble.lines.length > 0 ? f.titleBold.capHeight * bubble.sizePx + 2 * BUBBLE.padY * u : 0;
  const nodeReach = (LINE.endNode + LINE.endRing) * u;
  const band = bubbleHeight > 0 ? nodeReach + BUBBLE.gap * u + bubbleHeight : nodeReach;

  // Rows: title, summary pill, plot, axis labels.
  const titleHeight = title.lines.length > 0 ? title.height : 0;
  const pillHeight = summary.lines.length > 0 ? f.bodyBold.capHeight * summary.sizePx + 2 * PILL.padY * u : 0;
  const headHeight = titleHeight + (titleHeight > 0 && pillHeight > 0 ? PILL.gap * u : 0) + pillHeight;
  const plotHeight = PLOT.height * u;
  const labelHeight = Math.max(0, ...labels.map((block) => (block.lines.length > 0 ? f.body.capHeight * block.sizePx + 0.24 * block.sizePx : 0)));
  const showPlot = f.points.length > 0;
  const contentHeight = headHeight + (showPlot ? (headHeight > 0 ? PLOT.gap * u : 0) + plotHeight + (labelHeight > 0 ? AXIS_LABEL.gap * u + labelHeight : 0) : 0);
  const cardHeight = Math.max(CLASSIC.minHeight * u, contentHeight + (CLASSIC.padTop + CLASSIC.padBottom) * u);
  const contentTop = input.centerPx.y - contentHeight / 2;
  pieces.push(card(f, CLASSIC.width, cardHeight, CLASSIC.radius));
  pushTitle(f, title, contentTop, pieces);

  if (pillHeight > 0) {
    const line = summary.lines[0]!;
    const width = line.width + 2 * PILL.padX * u;
    const at = lineAnchor(line, "start", f.left, f.right);
    const x = at.anchor === "baseline-center" ? at.x : at.x === f.left ? f.left + width / 2 : f.right - width / 2;
    const top = contentTop + titleHeight + (titleHeight > 0 ? PILL.gap * u : 0);
    pill(f, "summary", summary, { x, y: top + pillHeight / 2 }, f.accent, contrastText(f.accent), PILL.radius, PILL.padX, PILL.padY, DRAW.land + 0.04, pieces);
  }
  if (!showPlot) return { pieces, box: restBox(pieces, measure, ph, input.centerPx) };

  const plotTop = contentTop + headHeight + (headHeight > 0 ? PLOT.gap * u : 0);
  const plotBottom = plotTop + plotHeight;
  const data = { x1: span.x1, x2: span.x2, y1: plotTop + (below ? nodeReach : band), y2: plotBottom - (below ? band : nodeReach) };
  const points = linePoints(f.points, scale, data);
  const line = plottedPoints(points);

  // A restrained grid: faint rules, a firmer baseline. In before the line draws, out after it has gone.
  const gridFade = fadeFrames(introSpan(ph, 0.16, 0.28), outroSpan(ph, 0.4, 0.58));
  gridFractions(PLOT.rules).forEach((fraction, index) => {
    const y = plotTop + fraction * plotHeight;
    const base = index === PLOT.rules - 1;
    pieces.push(rule({
      id: `grid:${index}`,
      z: 2,
      fromMs,
      toMs,
      x1: f.left,
      y1: y,
      x2: f.right,
      y2: y,
      width: (base ? PLOT.baseRule : PLOT.rule) * u,
      colour: neutralTrack(f.panelColour, f.ink, base ? 0.2 : 0.09),
      opacity: gridFade,
    }));
  });

  const x0 = line[0]?.[0] ?? data.x1;
  const xN = line[line.length - 1]?.[0] ?? data.x2;
  const draw = introSpan(ph, DRAW.start, DRAW.end);
  const conceal = outroSpan(ph, 0.12, 0.48);
  /** When the drawing point reaches `x` (the wipe is linear in x). */
  const reachAt = (x: number) => (xN > x0 ? (x - x0) / (xN - x0) : 1);
  if (line.length >= 2) {
    const area = revealedArea({ id: "area", z: 1, fromMs, toMs, points: line, baseY: plotBottom, fill: mixColour(f.panelColour, f.accent, 0.13), reveal: draw, conceal });
    if (area) pieces.push(area);
    pieces.push(revealedLine({ id: "line", z: 3, fromMs, toMs, points: line, width: LINE.width * u, colour: f.accent, reveal: draw, conceal }));
  }

  points.forEach((point, order) => {
    if (point.y === null) return;
    const end = point.sample === last;
    const radius = (end ? LINE.endNode : LINE.node) * u;
    const start = DRAW.start + (DRAW.end - DRAW.start) * reachAt(point.x) - (line.length >= 2 ? 0.02 : 0);
    const node: ShapePiece = {
      id: `node:${order}`,
      kind: "shape",
      z: 4,
      fromMs,
      toMs,
      track: moveTrack({ x: point.x, y: point.y }, { move: pop(0.3), beat: introSpan(ph, start, Math.min(1, start + DRAW.nodePop)) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0, 0.32) }),
      path: ellipsePath(0, 0, radius, radius),
      fill: { colour: end ? f.accent : f.panelColour },
      stroke: { widthPx: (end ? LINE.endRing : LINE.nodeRing) * u, colour: end ? f.panelColour : f.accent },
    };
    pieces.push(node);
  });

  if (last && bubble && bubble.lines.length > 0) {
    const point = points.find((candidate) => candidate.sample === last)!;
    const width = bubble.lines[0]!.width + 2 * BUBBLE.padX * u;
    const x = Math.min(f.right - width / 2, Math.max(f.left + width / 2, point.x));
    const offset = nodeReach + BUBBLE.gap * u + bubbleHeight / 2;
    pill(f, "end", bubble, { x, y: point.y! + (below ? offset : -offset) }, f.ink, contrastText(f.ink), BUBBLE.radius, BUBBLE.padX, BUBBLE.padY, DRAW.land, pieces);
  }

  pushAxisLabels(f, labels, points, plotBottom + AXIS_LABEL.gap * u, (order) => 0.24 + 0.05 * order, pieces);
  return { pieces, box: restBox(pieces, measure, ph, input.centerPx) };
}

const STRIP = { width: 860, radius: 40, padX: 48, padTop: 48, padBottom: 46, minHeight: 200 } as const;
const STRIP_SUMMARY = { size: 32, min: 24, gap: 14 } as const;
const STEPS = { gap: 48, labelGap: 32, range: 200, line: 12, node: 92, valuePad: 20, valueSize: 34, valueMin: 20, apart: 16 } as const;
/** The first node pops at `start`; each later node `span / (n - 1)` after it; a segment draws between two pops. */
const SEQUENCE = { start: 0.28, span: 0.52, pop: 0.2, segmentFrom: 0.3 } as const;

function pointByPoint(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input, STRIP.width, STRIP.padX);
  const { u, ph, scale } = f;
  const { fromMs, toMs, measure, language } = input;
  const innerWidth = f.right - f.left;
  const pieces: Piece[] = [];

  const title = titleBlock(f);
  const summary = textBlock({ text: f.summary, font: f.body, sizePx: STRIP_SUMMARY.size * u, minSizePx: STRIP_SUMMARY.min * u, maxWidth: innerWidth, maxLines: 1 }, measure);
  const n = f.points.length;
  const slot = innerWidth / Math.max(1, n);
  const labels = axisLabels(f, Math.max(1, slot - AXIS_LABEL.spare * u));
  // Oversized nodes: a disc, widening to a capsule for a long value, never into its neighbour.
  const maxNode = Math.max(STEPS.node * u, slot - STEPS.apart * u);
  const values = f.points.map((point) =>
    textBlock({ text: sampleReadout(point, f.unit), font: f.titleBold, sizePx: STEPS.valueSize * u, minSizePx: STEPS.valueMin * u, maxWidth: maxNode - 2 * STEPS.valuePad * u }, measure));
  const nodeWidths = values.map((block) => Math.max(STEPS.node * u, block.width + 2 * STEPS.valuePad * u));
  const span = plotSpan(f, labels.map((block, order) => ({ ...block, width: Math.max(block.width, nodeWidths[order]!) })), (STEPS.node / 2) * u);

  const titleHeight = title.lines.length > 0 ? title.height : 0;
  const summaryHeight = summary.lines.length > 0 ? summary.height : 0;
  const headHeight = titleHeight + (titleHeight > 0 && summaryHeight > 0 ? STRIP_SUMMARY.gap * u : 0) + summaryHeight;
  const plotHeight = (STEPS.range + STEPS.node) * u;
  const labelHeight = Math.max(0, ...labels.map((block) => (block.lines.length > 0 ? f.body.capHeight * block.sizePx + 0.24 * block.sizePx : 0)));
  const showPlot = n > 0;
  const contentHeight = headHeight + (showPlot ? (headHeight > 0 ? STEPS.gap * u : 0) + plotHeight + (labelHeight > 0 ? STEPS.labelGap * u + labelHeight : 0) : 0);
  const cardHeight = Math.max(STRIP.minHeight * u, contentHeight + (STRIP.padTop + STRIP.padBottom) * u);
  const contentTop = input.centerPx.y - contentHeight / 2;
  pieces.push(card(f, STRIP.width, cardHeight, STRIP.radius));
  pushTitle(f, title, contentTop, pieces);

  // The summary lands once the last node has popped.
  const summaryLine = summary.lines[0];
  if (summaryLine) {
    const at = lineAnchor(summaryLine, "start", f.left, f.right);
    const top = contentTop + titleHeight + (titleHeight > 0 ? STRIP_SUMMARY.gap * u : 0);
    pieces.push(blockTextPiece(summary, {
      id: "summary",
      z: 6,
      fromMs,
      toMs,
      text: summaryLine.text,
      fill: mutedText(f.ink, f.panelColour, 0.3),
      anchor: at.anchor,
      track: moveTrack({ x: at.x, y: top + summaryLine.baseline }, { move: rise(14 * u), beat: introSpan(ph, 0.66, 1) }, f.textExit),
      language,
    }));
  }
  if (!showPlot) return { pieces, box: restBox(pieces, measure, ph, input.centerPx) };

  const plotTop = contentTop + headHeight + (headHeight > 0 ? STEPS.gap * u : 0);
  const plotBottom = plotTop + plotHeight;
  const half = (STEPS.node / 2) * u;
  const points = linePoints(f.points, scale, { x1: span.x1, x2: span.x2, y1: plotTop + half, y2: plotBottom - half });

  // The sequence: node, segment, node, … over the entered points.
  const entered = points.flatMap((point, order) => (point.y === null ? [] : [{ point, order }]));
  const step = entered.length > 1 ? SEQUENCE.span / (entered.length - 1) : 0;
  const popAt = (k: number) => SEQUENCE.start + step * k;
  const segments = entered.slice(1).map((_, k) => introSpan(ph, popAt(k) + step * SEQUENCE.segmentFrom, popAt(k + 1) + step * 0.15));
  if (entered.length >= 2) {
    pieces.push(...revealedSections({
      idPrefix: "segment:",
      z: 1,
      fromMs,
      toMs,
      points: entered.map(({ point }) => [point.x, point.y!] as [number, number]),
      width: STEPS.line * u,
      colour: f.ink,
      reveals: segments,
      conceal: outroSpan(ph, 0.3, 0.58),
    }));
  }

  // On the way out the value goes first, then the node shrinks away fully opaque (a translucent node
  // would show the line through it).
  const valueExit = outroSpan(ph, 0, 0.12);
  const nodeShrink = outroSpan(ph, 0.1, 0.46);
  entered.forEach(({ point, order }, k) => {
    const centre = { x: point.x, y: point.y! };
    const width = nodeWidths[order]!;
    const enter = introSpan(ph, popAt(k), Math.min(1, popAt(k) + SEQUENCE.pop));
    const fadeIn = introSpan(ph, popAt(k), Math.min(1, popAt(k) + SEQUENCE.pop * 0.8));
    const halfIn = (second: boolean) => ({ startMs: fadeIn.startMs + (second ? fadeIn.durMs / 2 : 0), durMs: fadeIn.durMs / 2 });
    const geometry = moveTrack(centre, { move: pop(0.35), beat: enter }, { move: shrinkOpaque(), beat: nodeShrink });
    const settle = halfIn(false);
    const backing = { ...geometry, o: [[settle.startMs, 0], [settle.startMs + settle.durMs, 1]] as Frames };
    const foreground = { ...geometry, o: fadeFrames(halfIn(true), valueExit) };
    pieces.push({
      id: `node:${order}`,
      kind: "shape",
      z: 3,
      fromMs,
      toMs,
      track: backing,
      path: roundedRectPath(-width / 2, -half, width, 2 * half, half),
      fill: { colour: f.accent },
    });
    const value = values[order]!;
    const valueLine = value.lines[0];
    if (valueLine) {
      const cap = f.titleBold.capHeight * value.sizePx;
      pieces.push(blockTextPiece(value, {
        id: `value:${order}`,
        z: 4,
        fromMs,
        toMs,
        text: valueLine.text,
        fill: contrastText(f.accent),
        anchor: "baseline-center",
        track: foreground,
        origin: originFor(centre, { x: centre.x, y: centre.y + cap / 2 }),
        language,
      }));
    }
  });

  // Each label arrives with its node (a label whose value is blank arrives in slot order).
  const enteredAt = new Map(entered.map(({ order }, k) => [order, popAt(k)]));
  pushAxisLabels(f, labels, points, plotBottom + STEPS.labelGap * u, (order) => Math.min(0.7, enteredAt.get(order) ?? SEQUENCE.start + (SEQUENCE.span * order) / Math.max(1, n - 1)), pieces);
  return { pieces, box: restBox(pieces, measure, ph, input.centerPx) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "trend-line-classic": trendLineClassic,
  "trend-line-point-by-point": pointByPoint,
};

export const trendLineProgram: GraphicProgram = {
  family: "trend-line",
  build: (input) => (VARIANTS[input.variant] ?? trendLineClassic)(input),
};
