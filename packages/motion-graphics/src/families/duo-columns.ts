import { type Frames, type Piece, roundedRectPath, type ShapePiece } from "@narriflow/caption-scene";
import type { ParsedGraphicNumber, ResolvedGraphicField } from "@narriflow/validators";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  countUp,
  fade,
  fadeFrames,
  fadeScale,
  formatGraphicNumber,
  graphicFace,
  growClip,
  introAt,
  introSpan,
  layeredTracks,
  lineAnchor,
  mixColour,
  moveTrack,
  mutedText,
  neutralTrack,
  originFor,
  outroSpan,
  panel,
  phases,
  pop,
  restBox,
  rise,
  sequentialFades,
  shrink,
  sink,
  softShadow,
  type TextBlock,
  textBlock,
} from "../kit";

/**
 * duo-columns: two vertical values compared from the same baseline (families.md §4). Both columns
 * share one scale from zero, and every column is drawn at its true scaled height, however short.
 * families.md defines no signed columns, so a negative value clamps to zero for the geometry (no
 * column; the classic keeps its empty track) while its readout still shows the typed value and the
 * answer badge uses the signed values. A column whose label and value are both empty collapses and
 * the other centres; a value without a label is captioned "Bar n".
 *
 * `duo-bar-chart-classic` (OpusClip's Duo bar chart): two tall tracked columns fill upward from one
 * baseline, values counting up above the tracks and labels below. With a `%` unit and values up to
 * 100, the tracks are the whole 0–100 scale; otherwise the larger value fills its track.
 *
 * `duo-columns-two-bars-one-answer` (D023): two narrow capsules rise together from a baseline rule,
 * each value riding its column's top; then a badge with the derived signed difference (second minus
 * first, in the unit) pops in above, between them. No third field: the badge needs both numbers.
 *
 * Columns reveal through clips (never fades); text and tracks fade only over opaque pieces. Layout in
 * design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const CARD = { width: 640, radius: 36, padTop: 46, padBottom: 50, padX: 48 } as const;
const TITLE = { size: 46, min: 34, lines: 2, lineHeight: 1.24 } as const;
const VALUE = { size: 64, min: 34 } as const;
const LABEL = { gap: 26, size: 34, min: 28, lines: 2, lineHeight: 1.18 } as const;
const CELL = { width: 236, spacing: 256 } as const;
const CLASSIC = { gap: 40, valueGap: 20, width: 120, height: 400, radius: 20 } as const;
const ANSWER = { gap: 26, valueGap: 16, width: 92, height: 360, ruleWidth: 440, rule: 5, badgeGap: 22 } as const;
const BADGE = { size: 38, min: 28, padX: 22, padY: 16, radius: 18, maxWidth: 300 } as const;
const Z = { card: 0, track: 1, fill: 2, badge: 3, text: 4 } as const;
const TIMING = { introMs: 820, outroMs: 300 } as const;

type Phases = ReturnType<typeof phases>;

interface Column {
  /** 1 or 2: the field row. */
  readonly n: 1 | 2;
  readonly value: ResolvedGraphicField;
  readonly label: string;
}

/** The columns that are not empty, each with its caption (a value without a label is "Bar n"). */
function columns(input: GraphicBuildInput): Column[] {
  return ([1, 2] as const).flatMap((n) => {
    const value = input.fields[`bar${n}Value`] ?? { kind: "number" as const, text: "", number: null };
    const label = input.fields[`bar${n}Label`]?.text ?? "";
    if (value.text.trim() === "" && label.trim() === "") return [];
    return [{ n, value, label: label.trim() === "" ? `Bar ${n}` : label }];
  });
}

/** One shared scale from zero: the largest value, or the whole percent scale when `percentScale` and every value fits it. */
function scaleMax(cols: readonly Column[], unit: string, percentScale: boolean): number {
  const top = Math.max(0, ...cols.map((col) => col.value.number?.value ?? 0));
  return percentScale && unit.trim() === "%" && top <= 100 ? 100 : top;
}

/** A column's height as a share of the full track: its value over the scale, negatives clamped to 0. */
const share = (col: Column, max: number): number => (max > 0 ? Math.min(1, Math.max(0, (col.value.number?.value ?? 0) / max)) : 0);

/** Column centre x for `index` of `count` columns. */
const columnX = (centreX: number, u: number, index: number, count: number): number => (count === 1 ? centreX : centreX + (index === 0 ? -1 : 1) * (CELL.spacing / 2) * u);

/** Value text states: counting up with the unit when the value holds a number (and fits), else the typed text with the unit. */
function valueStates(field: ResolvedGraphicField, unit: string, block: TextBlock, beat: Beat, endMs: number) {
  const wrap = (text: string) => `${text}${unit}`;
  if (block.truncated || !field.number) return [{ text: block.truncated ? block.lines[0]!.text : wrap(field.text), fromMs: beat.startMs, toMs: endMs }];
  return countUp(field.text, field.number, { startMs: beat.startMs, durMs: beat.durMs, endMs, wrap });
}

function card(input: GraphicBuildInput, ph: Phases, height: number): Piece {
  const { u } = input;
  return panel({
    id: "card",
    z: Z.card,
    fromMs: input.fromMs,
    toMs: input.toMs,
    width: CARD.width * u,
    height,
    radius: CARD.radius * u,
    fill: input.colours.panel!,
    shadow: softShadow(u),
    // Scales in about its centre without moving: the columns' clips are in canvas px.
    track: moveTrack(input.centerPx, { move: { ...fadeScale(0.94), fadeShare: 0.45 }, beat: introSpan(ph, 0, 0.36) }, { move: shrink(0.94), beat: outroSpan(ph, 0.6, 1) }),
  });
}

const textExit = (ph: Phases, u: number) => ({ move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.4) });

function centredLines(input: GraphicBuildInput, ph: Phases, block: TextBlock, id: string, top: number, x: number, halfWidth: number, fill: string, start: number): Piece[] {
  const { u } = input;
  const from = Math.min(start, 0.8);
  const enter = introSpan(ph, from, Math.min(from + 0.3, 1));
  const exit = textExit(ph, u);
  // Lines of one block fade one after another (their ink boxes may overlap); they rise together.
  const fades = sequentialFades(enter, exit.beat, block.lines.length);
  return block.lines.map((line, index) => {
    const at = lineAnchor(line, "center", x - halfWidth, x + halfWidth);
    return blockTextPiece(block, {
      id: `${id}:${index}`,
      z: Z.text,
      fromMs: input.fromMs,
      toMs: input.toMs,
      text: line.text,
      fill,
      anchor: at.anchor,
      track: { ...moveTrack({ x: at.x, y: top + line.baseline }, { move: rise(14 * u), beat: enter }, exit), o: fadeFrames(fades[index]!.fadeIn, fades[index]!.fadeOut) },
      language: input.language,
    });
  });
}

interface Blocks {
  readonly title: TextBlock;
  readonly values: TextBlock[];
  readonly labels: TextBlock[];
  readonly cols: Column[];
  readonly unit: string;
}

/** Sibling blocks at one size: when one has to shrink to fit its cell, the other matches it. */
function matched(layout: (sizePx: number) => TextBlock[], sizePx: number): TextBlock[] {
  const first = layout(sizePx);
  const smallest = Math.min(sizePx, ...first.filter((block) => block.lines.length > 0).map((block) => block.sizePx));
  return smallest < sizePx ? layout(smallest) : first;
}

function blocks(input: GraphicBuildInput): Blocks {
  const { u, measure, fields } = input;
  const title = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const unit = fields.unit?.text ?? "";
  const cols = columns(input);
  const cellWidth = CELL.width * u;
  return {
    title: textBlock(
      { text: fields.title?.text ?? "", font: title, sizePx: TITLE.size * u, minSizePx: TITLE.min * u, maxWidth: (CARD.width - 2 * CARD.padX) * u, maxLines: TITLE.lines, lineHeight: TITLE.lineHeight },
      measure,
    ),
    values: matched((sizePx) => cols.map((col) => textBlock({ text: col.value.text === "" ? "" : `${col.value.text}${unit}`, font: title, sizePx, minSizePx: VALUE.min * u, maxWidth: cellWidth }, measure)), VALUE.size * u),
    labels: matched((sizePx) => cols.map((col) => textBlock({ text: col.label, font: body, sizePx, minSizePx: LABEL.min * u, maxWidth: cellWidth, maxLines: LABEL.lines, lineHeight: LABEL.lineHeight }, measure)), LABEL.size * u),
    cols,
    unit,
  };
}

function duoBarChartClassic(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fromMs, toMs, language } = input;
  const ph = phases(fromMs, toMs, TIMING);
  const centre = input.centerPx;
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const b = blocks(input);
  const max = scaleMax(b.cols, b.unit, true);

  const valueHeight = Math.max(0, ...b.values.map((block) => block.height));
  const labelHeight = Math.max(0, ...b.labels.map((block) => block.height));
  // Rows from the content's top: title, values, tracks, labels.
  const valuesTop = b.title.height > 0 ? b.title.height + CLASSIC.gap * u : 0;
  const trackTop = valuesTop + (valueHeight > 0 ? valueHeight + CLASSIC.valueGap * u : 0);
  const trackBottom = trackTop + (b.cols.length > 0 ? CLASSIC.height * u : 0);
  const labelTop = trackBottom + LABEL.gap * u;
  const contentHeight = labelHeight > 0 ? labelTop + labelHeight : trackBottom;
  const cardHeight = contentHeight + (CARD.padTop + CARD.padBottom) * u;
  const top = centre.y - cardHeight / 2 + CARD.padTop * u;

  const pieces: Piece[] = [card(input, ph, cardHeight)];
  pieces.push(...centredLines(input, ph, b.title, "title", top, centre.x, (CARD.width / 2 - CARD.padX) * u, ink, 0.18));
  const width = CLASSIC.width * u;
  const height = CLASSIC.height * u;
  const radius = CLASSIC.radius * u;
  const at = (x: number, y: number) => ({ x: [[fromMs, x]] as Frames, y: [[fromMs, y]] as Frames });
  b.cols.forEach((col, index) => {
    const x = columnX(centre.x, u, index, b.cols.length);
    const y1 = top + trackTop;
    const y2 = top + trackBottom;
    const grow = introSpan(ph, 0.4 + 0.06 * index, 0.94 + 0.06 * index);
    pieces.push({
      id: `track:${col.n}`,
      kind: "shape",
      z: Z.track,
      fromMs,
      toMs,
      track: { ...at(x - width / 2, y1), o: fadeFrames(introSpan(ph, 0.22, 0.38), outroSpan(ph, 0.3, 0.6)) },
      path: roundedRectPath(0, 0, width, height, radius),
      fill: { colour: neutralTrack(panelColour, ink, 0.16) },
    });
    const fillHeight = height * share(col, max);
    if (fillHeight > 0.5) {
      const fill: ShapePiece = {
        id: `fill:${col.n}`,
        kind: "shape",
        z: Z.fill,
        fromMs,
        toMs,
        track: at(x - width / 2, y2 - fillHeight),
        clip: growClip({ x1: x - width / 2 - 1, y1: y2 - fillHeight - 1, x2: x + width / 2 + 1, y2: y2 + 1 }, "bottom", grow, outroSpan(ph, 0, 0.3)),
        path: roundedRectPath(0, 0, width, fillHeight, Math.min(radius, fillHeight / 2)),
        fill: { colour: accent },
      };
      pieces.push(fill);
    }
    const valueBlock = b.values[index]!;
    if (valueBlock.lines.length > 0) {
      const line = valueBlock.lines[0]!;
      // The two values sit side by side (their ink boxes can meet): they fade in turn.
      const fades = sequentialFades(introSpan(ph, 0.32, 0.68), textExit(ph, u).beat, b.cols.length)[index]!;
      const track = { ...moveTrack({ x, y: top + valuesTop + line.baseline }, { move: rise(14 * u), beat: introSpan(ph, 0.32 + 0.06 * index, 0.62 + 0.06 * index) }, textExit(ph, u)), o: fadeFrames(fades.fadeIn, fades.fadeOut) };
      valueStates(col.value, b.unit, valueBlock, grow, toMs).forEach((state, k) => {
        pieces.push(blockTextPiece(valueBlock, { id: `value:${col.n}:${k}`, z: Z.text, fromMs: k === 0 ? fromMs : state.fromMs, toMs: state.toMs, text: state.text, fill: ink, anchor: "baseline-center", track, language }));
      });
    }
    pieces.push(...centredLines(input, ph, b.labels[index]!, `label:${col.n}`, top + labelTop, x, (CELL.width / 2) * u, mutedText(ink, panelColour, 0.22), 0.5 + 0.06 * index));
  });
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** The signed difference of the two numbers in the unit, at the finer of their precisions; null without both. */
function differenceText(a: ParsedGraphicNumber | null, b: ParsedGraphicNumber | null, unit: string): string | null {
  if (!a || !b) return null;
  const decimals = Math.max(a.decimals, b.decimals);
  const difference = b.value - a.value;
  const text = formatGraphicNumber(difference, decimals, a.grouping || b.grouping);
  return `${difference > 0 && Number(text) !== 0 ? "+" : ""}${text}${unit}`;
}

function twoBarsOneAnswer(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fromMs, toMs, language } = input;
  const ph = phases(fromMs, toMs, TIMING);
  const centre = input.centerPx;
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const b = blocks(input);
  const max = scaleMax(b.cols, b.unit, false);
  const bodyBold = graphicFace(input.fonts.body ?? "Inter", "bold");
  const both = b.cols.length === 2 ? differenceText(b.cols[0]!.value.number, b.cols[1]!.value.number, b.unit) : null;
  const badgeBlock = textBlock({ text: both ?? "", font: bodyBold, sizePx: BADGE.size * u, minSizePx: BADGE.min * u, maxWidth: (BADGE.maxWidth - 2 * BADGE.padX) * u }, measure);
  const badgeCap = bodyBold.capHeight * badgeBlock.sizePx;
  const badgeHeight = badgeBlock.lines.length > 0 ? badgeCap + 2 * BADGE.padY * u : 0;

  const valueHeight = Math.max(0, ...b.values.map((block) => block.height));
  const labelHeight = Math.max(0, ...b.labels.map((block) => block.height));
  // Rows from the content's top: title, badge, values (riding the tops), columns, rule, labels.
  const badgeTop = b.title.height > 0 ? b.title.height + ANSWER.gap * u : 0;
  const valuesTop = badgeTop + (badgeHeight > 0 ? badgeHeight + ANSWER.badgeGap * u : 0);
  const columnTop = valuesTop + (valueHeight > 0 ? valueHeight + ANSWER.valueGap * u : 0);
  const baseline = columnTop + (b.cols.length > 0 ? ANSWER.height * u : 0);
  const labelTop = baseline + ANSWER.rule * u + LABEL.gap * u;
  const contentHeight = labelHeight > 0 ? labelTop + labelHeight : baseline + ANSWER.rule * u;
  const cardHeight = contentHeight + (CARD.padTop + CARD.padBottom) * u;
  const top = centre.y - cardHeight / 2 + CARD.padTop * u;
  const baseY = top + baseline;

  const pieces: Piece[] = [card(input, ph, cardHeight)];
  pieces.push(...centredLines(input, ph, b.title, "title", top, centre.x, (CARD.width / 2 - CARD.padX) * u, ink, 0.18));
  const at = (x: number, y: number) => ({ x: [[fromMs, x]] as Frames, y: [[fromMs, y]] as Frames });
  // The baseline rule draws out from the middle, under both columns.
  if (b.cols.length > 0) {
    const ruleWidth = ANSWER.ruleWidth * u;
    const rule = ANSWER.rule * u;
    pieces.push({
      id: "rule",
      kind: "shape",
      z: Z.track,
      fromMs,
      toMs,
      track: { ...at(centre.x, baseY + rule / 2), sx: [[introAt(ph, 0.24), 0.2], [introAt(ph, 0.5), 1, "out"]], o: fadeFrames(introSpan(ph, 0.24, 0.36), outroSpan(ph, 0.3, 0.6)) },
      path: roundedRectPath(-ruleWidth / 2, -rule / 2, ruleWidth, rule, rule / 2),
      fill: { colour: neutralTrack(panelColour, ink, 0.18) },
    });
  }
  const width = ANSWER.width * u;
  const fullHeight = ANSWER.height * u;
  const grow = introSpan(ph, 0.36, 0.84);
  b.cols.forEach((col, index) => {
    const x = columnX(centre.x, u, index, b.cols.length);
    const height = fullHeight * share(col, max);
    const tip = baseY - height;
    if (height > 0.5) {
      // Rounded on top, nearly square where it stands on the rule. The column keeps its data height:
      // a short one shrinks its corners to fit, so its top is the tip the value rides.
      const foot = Math.min(8 * u, height / 2);
      const cap = Math.min(width / 2, height - foot);
      pieces.push({
        id: `bar:${col.n}`,
        kind: "shape",
        z: Z.fill,
        fromMs,
        toMs,
        track: at(x - width / 2, tip),
        clip: growClip({ x1: x - width / 2 - 1, y1: tip - 1, x2: x + width / 2 + 1, y2: baseY }, "bottom", grow, outroSpan(ph, 0, 0.3)),
        path: roundedRectPath(0, 0, width, height, [cap, cap, foot, foot]),
        fill: { colour: index === b.cols.length - 1 && b.cols.length === 2 ? accent : mixColour(accent, panelColour, 0.5) },
      });
    }
    const valueBlock = b.values[index]!;
    if (valueBlock.lines.length > 0) {
      const line = valueBlock.lines[0]!;
      const restY = Math.max(top + valuesTop, tip - ANSWER.valueGap * u - valueBlock.height) + line.baseline;
      const startY = baseY - ANSWER.valueGap * u - valueBlock.height + line.baseline;
      // The value rides its column's top, on the same ease.
      const track = moveTrack({ x, y: restY }, null, textExit(ph, u));
      track.y = [[grow.startMs, startY], [grow.startMs + grow.durMs, restY, "out"], ...(track.y!.length > 1 ? track.y! : [])];
      // It fades in as it leaves the baseline; the two values (side by side) fade in turn.
      const fades = sequentialFades({ startMs: grow.startMs, durMs: grow.durMs * 0.5 }, textExit(ph, u).beat, b.cols.length)[index]!;
      track.o = fadeFrames(fades.fadeIn, fades.fadeOut);
      valueStates(col.value, b.unit, valueBlock, grow, toMs).forEach((state, k) => {
        pieces.push(blockTextPiece(valueBlock, { id: `value:${col.n}:${k}`, z: Z.text, fromMs: k === 0 ? fromMs : state.fromMs, toMs: state.toMs, text: state.text, fill: ink, anchor: "baseline-center", track, language }));
      });
    }
    pieces.push(...centredLines(input, ph, b.labels[index]!, `label:${col.n}`, top + labelTop, x, (CELL.width / 2) * u, mutedText(ink, panelColour, 0.3), 0.3 + 0.06 * index));
  });

  if (badgeBlock.lines.length > 0) {
    const line = badgeBlock.lines[0]!;
    const plateWidth = line.width + 2 * BADGE.padX * u;
    const plateCentre = { x: centre.x, y: top + badgeTop + badgeHeight / 2 };
    const exit = { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.4) };
    const { backing, foreground } = layeredTracks(moveTrack(plateCentre, { move: pop(0.4), beat: introSpan(ph, 0.8, 1) }, exit), introSpan(ph, 0.8, 0.96), exit.beat);
    pieces.push(panel({ id: "badge", z: Z.badge, fromMs, toMs, width: plateWidth, height: badgeHeight, radius: BADGE.radius * u, fill: ink, track: backing }));
    pieces.push(blockTextPiece(badgeBlock, {
      id: "badge:text",
      z: Z.text,
      fromMs,
      toMs,
      text: line.text,
      fill: contrastText(ink),
      anchor: "baseline-center",
      track: foreground,
      origin: originFor(plateCentre, { x: plateCentre.x, y: plateCentre.y + badgeCap / 2 }),
      language,
    }));
  }
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "duo-bar-chart-classic": duoBarChartClassic,
  "duo-columns-two-bars-one-answer": twoBarsOneAnswer,
};

export const duoColumnsProgram: GraphicProgram = {
  family: "duo-columns",
  build: (input) => (VARIANTS[input.variant] ?? duoBarChartClassic)(input),
};
