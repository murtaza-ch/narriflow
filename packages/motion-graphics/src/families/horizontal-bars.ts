import { type Frames, type Piece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  along,
  barSpan,
  blockTextPiece,
  type ChartSample,
  chartSamples,
  chartScale,
  combine,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  growingBar,
  introSpan,
  lineAnchor,
  mixColour,
  moveTrack,
  mutedText,
  neutralTrack,
  outroSpan,
  panel,
  type Phases,
  phases,
  restBox,
  rise,
  sequentialFades,
  rule,
  sampleReadout,
  shiftFrames,
  shrink,
  sink,
  softShadow,
  strongestIndexes,
  type TextBlock,
  textBlock,
  wipeClip,
} from "../kit";

/**
 * horizontal-bars: three labelled horizontal value bars on one scale (families.md §3).
 *
 * `bar-chart-classic` (OpusClip's Bar chart): a white card, the title top left, three rows whose
 * labels sit in a left column; the bars stand on one zero axis, values ride just past the moving bar
 * ends, and the strongest row is the only one in the accent colour.
 *
 * Every row shares one scale with an honest zero baseline: a negative value grows the other way from
 * zero, an all-zero chart draws no fills. A blank value keeps its label; a row with both blank goes.
 * Motion: the card rises, title and labels follow, bars grow in turn; nothing moves in the hold. On
 * the way out the text fades, the bars shrink back to the baseline, then the rules and the card go,
 * so no two translucent pieces ever stack.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const ROWS = [
  { label: "bar1Label", value: "bar1Value" },
  { label: "bar2Label", value: "bar2Value" },
  { label: "bar3Label", value: "bar3Value" },
] as const;

const CARD = { width: 780, radius: 32, padX: 52, padTop: 50, padBottom: 54, minHeight: 180 } as const;
const TITLE = { size: 44, min: 34, lines: 2, lineHeight: 1.24, gap: 46 } as const;
const TIMING = { introMs: 760, outroMs: 320 } as const;
/** Bars grow in turn: the first starts at `start`, each `step` later, each over `dur` (fractions of the intro). */
const GROW = { start: 0.34, step: 0.1, dur: 0.46 } as const;

/** What both variants share: palette, faces, rows, scale, and the card with its title. */
interface Frame {
  readonly input: GraphicBuildInput;
  readonly ph: Phases;
  readonly u: number;
  readonly panelColour: string;
  readonly ink: string;
  readonly accent: string;
  readonly title: GraphicFace;
  readonly titleBold: GraphicFace;
  readonly body: GraphicFace;
  readonly samples: readonly ChartSample[];
  readonly scale: ReturnType<typeof chartScale>;
  readonly unit: string;
  readonly titleBlock: TextBlock;
  readonly left: number;
  readonly right: number;
  /** Text leaves over the first part of the outro, sinking a little. */
  readonly textExit: { readonly move: ReturnType<typeof combine>; readonly beat: { startMs: number; durMs: number } };
}

function frame(input: GraphicBuildInput): Frame {
  const { u, colours, fields } = input;
  const titleFamily = input.fonts.title ?? "Inter Tight";
  const samples = chartSamples(input, ROWS);
  const innerWidth = (CARD.width - 2 * CARD.padX) * u;
  const title = graphicFace(titleFamily);
  const titleBold = graphicFace(titleFamily, "bold");
  const ph = phases(input.fromMs, input.toMs, TIMING);
  return {
    input,
    ph,
    u,
    panelColour: colours.panel!,
    ink: colours.text!,
    accent: colours.accent!,
    title,
    titleBold,
    body: graphicFace(input.fonts.body ?? "Inter"),
    samples,
    scale: chartScale(samples.map((sample) => sample.value)),
    unit: fields.unit?.text ?? "",
    titleBlock: textBlock(
      { text: fields.title?.text ?? "", font: titleBold, sizePx: TITLE.size * u, minSizePx: TITLE.min * u, maxWidth: innerWidth, maxLines: TITLE.lines, lineHeight: TITLE.lineHeight },
      input.measure,
    ),
    left: input.centerPx.x - innerWidth / 2,
    right: input.centerPx.x + innerWidth / 2,
    textExit: { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.4) },
  };
}

/**
 * The card (sized to `rowsHeight` under the title) and the title's pieces. Returns where the rows
 * start. The card is opaque before any content arrives and starts leaving only after it has gone.
 */
function cardAndTitle(f: Frame, rowsHeight: number, pieces: Piece[]): { rowsTop: number } {
  const { u, ph, input, titleBlock } = f;
  const titleHeight = titleBlock.lines.length > 0 ? titleBlock.height : 0;
  const gap = titleHeight > 0 && rowsHeight > 0 ? TITLE.gap * u : 0;
  const contentHeight = titleHeight + gap + rowsHeight;
  const cardHeight = Math.max(CARD.minHeight * u, contentHeight + (CARD.padTop + CARD.padBottom) * u);
  const centre = input.centerPx;
  const contentTop = centre.y - cardHeight / 2 + (cardHeight - contentHeight) / 2;
  pieces.push(panel({
    id: "card",
    z: 0,
    fromMs: input.fromMs,
    toMs: input.toMs,
    width: CARD.width * u,
    height: cardHeight,
    radius: CARD.radius * u,
    fill: f.panelColour,
    shadow: softShadow(u),
    track: moveTrack(centre, { move: { ...combine(rise(40 * u), fadeScale(0.95)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.5) }, { move: shrink(0.95), beat: outroSpan(ph, 0.6, 1) }),
  }));
  // Lines of one block fade one after another (their ink boxes may overlap); they rise together.
  const enter = introSpan(ph, 0.18, 0.6);
  const fades = sequentialFades(enter, f.textExit.beat, titleBlock.lines.length);
  titleBlock.lines.forEach((line, index) => {
    const at = lineAnchor(line, "start", f.left, f.right);
    pieces.push(blockTextPiece(titleBlock, {
      id: `title:${index}`,
      z: 3,
      fromMs: input.fromMs,
      toMs: input.toMs,
      text: line.text,
      fill: f.ink,
      anchor: at.anchor,
      track: { ...moveTrack({ x: at.x, y: contentTop + line.baseline }, { move: rise(18 * u), beat: enter }, f.textExit), o: fadeFrames(fades[index]!.fadeIn, fades[index]!.fadeOut) },
      language: input.language,
    }));
  });
  return { rowsTop: contentTop + titleHeight + gap };
}

/** The grow beat of the `order`th bar. */
const growBeat = (ph: Phases, order: number) => introSpan(ph, GROW.start + GROW.step * order, GROW.start + GROW.step * order + GROW.dur);

/** A readout that rides the growing end at `offset` px, fading in over `[fadeFrom, fadeTo]` of its bar's beat and out with the text. */
function riderTrack(f: Frame, endFrames: Frames, offset: number, baseline: number, beat: { startMs: number; durMs: number }, fadeFrom: number, fadeTo: number) {
  // Only the growth: on the way out the readout fades where it rests while the bar shrinks away from it.
  const grow = endFrames.slice(0, 2);
  return {
    x: shiftFrames(grow, offset),
    y: [[f.input.fromMs, baseline]] as Frames,
    o: fadeFrames({ startMs: beat.startMs + beat.durMs * fadeFrom, durMs: beat.durMs * (fadeTo - fadeFrom) }, f.textExit.beat),
  };
}

const LABEL = { size: 34, min: 24, maxShare: 0.32, gap: 26 } as const;
const BAR = { thickness: 46, radius: 12, gap: 38 } as const;
const VALUE = { size: 34, min: 24, maxShare: 0.42, gap: 16 } as const;
const AXIS = { width: 4, overshoot: 14 } as const;

function barChartClassic(input: GraphicBuildInput): GraphicBuildResult {
  const f = frame(input);
  const { u, ph, samples, scale } = f;
  const { fromMs, toMs, language, measure } = input;
  const innerWidth = f.right - f.left;
  const pieces: Piece[] = [];

  const labels = samples.map((sample) => textBlock({ text: sample.caption, font: f.body, sizePx: LABEL.size * u, minSizePx: LABEL.min * u, maxWidth: LABEL.maxShare * innerWidth }, measure));
  const labelColumn = Math.max(0, ...labels.map((block) => block.width));
  const plotX1 = f.left + (labelColumn > 0 ? labelColumn + LABEL.gap * u : 0);
  const plotWidth = f.right - plotX1;
  const values = samples.map((sample) => textBlock({ text: sampleReadout(sample, f.unit), font: f.titleBold, sizePx: VALUE.size * u, minSizePx: VALUE.min * u, maxWidth: VALUE.maxShare * plotWidth }, measure));
  // Readouts sit past the bar ends: reserve the widest on each side that has bars growing towards it.
  const reach = (negative: boolean) => Math.max(0, ...samples.map((sample, index) => ((sample.value ?? 0) < 0 === negative && values[index]!.width > 0 ? values[index]!.width + VALUE.gap * u : 0)));
  const barX1 = plotX1 + reach(true);
  const barX2 = f.right - reach(false);
  const zeroX = scale ? along(barX1, barX2, scale.zero) : barX1;

  const rowsHeight = samples.length > 0 ? samples.length * BAR.thickness * u + (samples.length - 1) * BAR.gap * u : 0;
  const { rowsTop } = cardAndTitle(f, rowsHeight, pieces);
  const rowCentre = (order: number) => rowsTop + (BAR.thickness / 2 + order * (BAR.thickness + BAR.gap)) * u;
  const strongest = strongestIndexes(samples);
  const quiet = mixColour(f.panelColour, f.ink, 0.2);

  if (samples.length > 0) {
    // The zero axis draws down with the first labels and lifts away after the bars have shrunk.
    const y1 = rowsTop - AXIS.overshoot * u;
    const y2 = rowsTop + rowsHeight + AXIS.overshoot * u;
    const reachPx = AXIS.width * u;
    pieces.push(rule({
      id: "axis",
      z: 1,
      fromMs,
      toMs,
      x1: zeroX,
      y1,
      x2: zeroX,
      y2,
      width: AXIS.width * u,
      colour: neutralTrack(f.panelColour, f.ink, 0.32),
      clip: wipeClip({ x1: zeroX - reachPx, y1: y1 - reachPx, x2: zeroX + reachPx, y2: y2 + reachPx }, "top", introSpan(ph, 0.24, 0.62), outroSpan(ph, 0.36, 0.6)),
    }));
  }

  samples.forEach((sample, order) => {
    const centreY = rowCentre(order);
    const label = labels[order]!;
    const labelLine = label.lines[0];
    if (labelLine) {
      pieces.push(blockTextPiece(label, {
        id: `label:${order}`,
        z: 3,
        fromMs,
        toMs,
        text: labelLine.text,
        fill: mutedText(f.ink, f.panelColour, 0.22),
        anchor: "baseline-left",
        track: moveTrack({ x: f.left, y: centreY + (f.body.capHeight * label.sizePx) / 2 }, { move: rise(16 * u), beat: introSpan(ph, 0.26 + 0.06 * order, 0.62 + 0.06 * order) }, f.textExit),
        language,
      }));
    }

    const beat = growBeat(ph, order);
    const end = scale && sample.value !== null ? along(barX1, barX2, barSpan(scale, sample.value).to) : zeroX;
    let endFrames: Frames = [[beat.startMs, zeroX], [beat.startMs + beat.durMs, end, "outQuint"]];
    if (Math.abs(end - zeroX) > 0.5) {
      const bar = growingBar({
        id: `bar:${order}`,
        z: 2,
        fromMs,
        toMs,
        orientation: "horizontal",
        base: zeroX,
        end,
        cross: centreY,
        thickness: BAR.thickness * u,
        radius: BAR.radius * u,
        squareBase: true,
        fill: strongest.has(sample.index) ? f.accent : quiet,
        grow: beat,
        shrink: outroSpan(ph, 0.08, 0.5),
      });
      pieces.push(bar.piece);
      endFrames = bar.endFrames;
    }

    const value = values[order]!;
    const valueLine = value.lines[0];
    if (valueLine) {
      const negative = (sample.value ?? 0) < 0;
      const offset = negative ? -VALUE.gap * u - valueLine.width : VALUE.gap * u;
      pieces.push(blockTextPiece(value, {
        id: `value:${order}`,
        z: 3,
        fromMs,
        toMs,
        text: valueLine.text,
        fill: f.ink,
        anchor: "baseline-left",
        track: riderTrack(f, endFrames, offset, centreY + (f.titleBold.capHeight * value.sizePx) / 2, beat, 0.12, 0.5),
        language,
      }));
    }
  });

  return { pieces, box: restBox(pieces, measure, ph, input.centerPx) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "bar-chart-classic": barChartClassic,
};

export const horizontalBarsProgram: GraphicProgram = {
  family: "horizontal-bars",
  build: (input) => (VARIANTS[input.variant] ?? barChartClassic)(input),
};
