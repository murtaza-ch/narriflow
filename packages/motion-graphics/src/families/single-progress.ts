import { type Frames, type Piece, roundedRectPath, type ShapePiece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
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
  introSpan,
  layeredTracks,
  lineAnchor,
  moveTrack,
  mutedText,
  neutralTrack,
  originFor,
  outroSpan,
  panel,
  phases,
  restBox,
  rise,
  sequentialFades,
  shrink,
  sink,
  softShadow,
  type TextAlign,
  type TextBlock,
  type TextState,
  textBlock,
} from "../kit";

/**
 * single-progress: one proportion fills a track (families.md §6). The percent is clamped to 0..100
 * and shown as typed decimals plus "%"; a value with no number shows as typed over an empty track.
 *
 * `percent-bar-vertical` (OpusClip's Percent bar): a tall card with the percentage above one tracked
 * column that fills upward as the percentage counts up, the label and detail below.
 *
 * `single-progress-endpoint-tag` (D048): a wide card with a capsule rail; the fill runs along it
 * carrying a compact percentage tag on its moving endpoint, the tag passing the end by a few units
 * and settling back. Label and detail sit under the rail.
 *
 * Fills reveal through clips (never fades), so they sit on their tracks without translucent
 * stacking; the card fades only while nothing is on it. Layout in design units (1 u = 1 px on a
 * 1080-wide 9:16 canvas at scale 1).
 */

const Z = { card: 0, track: 1, fill: 2, tag: 3, text: 4 } as const;
const TIMING = { introMs: 760, outroMs: 300 } as const;

const VERTICAL = { width: 460, radius: 36, padTop: 46, padBottom: 52, padX: 44 } as const;
const READOUT = { size: 108, min: 56 } as const;
const COLUMN = { gap: 30, width: 128, height: 430, radius: 22 } as const;
const V_LABEL = { gap: 34, size: 38, min: 30, lines: 2, lineHeight: 1.18 } as const;
const V_DETAIL = { gap: 12, size: 32, min: 26, lines: 2, lineHeight: 1.2 } as const;

const WIDE = { width: 760, radius: 32, padTop: 40, padBottom: 44, padX: 56 } as const;
const TAG = { size: 44, min: 30, maxWidth: 220, padX: 20, padY: 16, radius: 14, pointerWidth: 22, pointerHeight: 13, gap: 8, overshoot: 9 } as const;
const RAIL = { height: 22 } as const;
const W_LABEL = { gap: 36, size: 40, min: 32, lines: 2, lineHeight: 1.18 } as const;
const W_DETAIL = { gap: 10, size: 32, min: 26 } as const;

type Phases = ReturnType<typeof phases>;

/** The readout text and the count-up states of the clamped percent (or the typed text, still, when it holds no number). */
function readout(input: GraphicBuildInput, startMs: number, durMs: number): { ratio: number; text: string; states: (block: TextBlock) => TextState[] } {
  const field = input.fields.value ?? { kind: "number" as const, text: "", number: null };
  const parsed = field.number;
  if (!parsed) return { ratio: 0, text: field.text, states: () => [{ text: field.text, fromMs: startMs, toMs: input.toMs }] };
  const clamped = Math.min(100, Math.max(0, parsed.value));
  const percent = { prefix: "", value: clamped, decimals: parsed.decimals, grouping: false, suffix: "%" };
  const text = `${formatGraphicNumber(clamped, parsed.decimals, false)}%`;
  return {
    ratio: clamped / 100,
    text,
    // A readout cut to fit shows as cut; a count-up would print digits the user did not type.
    states: (block) => (block.truncated
      ? [{ text: block.lines[0]?.text ?? "", fromMs: startMs, toMs: input.toMs }]
      : countUp(text, percent, { startMs, durMs, endMs: input.toMs })),
  };
}

function card(input: GraphicBuildInput, ph: Phases, width: number, height: number, radius: number, fill: string): Piece {
  const { u } = input;
  return panel({
    id: "card",
    z: Z.card,
    fromMs: input.fromMs,
    toMs: input.toMs,
    width: width * u,
    height,
    radius: radius * u,
    fill,
    shadow: softShadow(u),
    // Scales in about its centre without moving: the fills' clips are in canvas px.
    track: moveTrack(input.centerPx, { move: { ...fadeScale(0.94), fadeShare: 0.45 }, beat: introSpan(ph, 0, 0.4) }, { move: shrink(0.94), beat: outroSpan(ph, 0.6, 1) }),
  });
}

interface LineRow {
  readonly block: TextBlock;
  readonly id: string;
  readonly top: number;
  readonly fill: string;
}

/**
 * The lines of stacked blocks (label, then detail) rise together from `start`; every line fades in
 * turn, across both blocks, since neighbouring lines' ink boxes can overlap (`stacking.ts`).
 */
function lines(input: GraphicBuildInput, ph: Phases, rows: readonly LineRow[], x1: number, x2: number, align: TextAlign, start: number): Piece[] {
  const { u } = input;
  const count = rows.reduce((sum, row) => sum + row.block.lines.length, 0);
  const enter = introSpan(ph, start, Math.min(start + 0.38, 1));
  const exit = { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.4) };
  const fades = sequentialFades(enter, exit.beat, count);
  let next = 0;
  return rows.flatMap((row) =>
    row.block.lines.map((line, index) => {
      const at = lineAnchor(line, align, x1, x2);
      const turn = fades[next++]!;
      return blockTextPiece(row.block, {
        id: `${row.id}:${index}`,
        z: Z.text,
        fromMs: input.fromMs,
        toMs: input.toMs,
        text: line.text,
        fill: row.fill,
        anchor: at.anchor,
        track: { ...moveTrack({ x: at.x, y: row.top + line.baseline }, { move: rise(14 * u), beat: enter }, exit), o: fadeFrames(turn.fadeIn, turn.fadeOut) },
        language: input.language,
      });
    }),
  );
}

function percentBarVertical(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fields, fromMs, toMs, language } = input;
  const ph = phases(fromMs, toMs, TIMING);
  const centre = input.centerPx;
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const title = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const innerWidth = (VERTICAL.width - 2 * VERTICAL.padX) * u;
  const fillSpan = introSpan(ph, 0.42, 1);
  const value = readout(input, fillSpan.startMs, fillSpan.durMs);

  const readoutBlock = textBlock({ text: value.text, font: title, sizePx: READOUT.size * u, minSizePx: READOUT.min * u, maxWidth: innerWidth }, measure);
  const labelBlock = textBlock(
    { text: fields.label?.text ?? "", font: body, sizePx: V_LABEL.size * u, minSizePx: V_LABEL.min * u, maxWidth: innerWidth, maxLines: V_LABEL.lines, lineHeight: V_LABEL.lineHeight },
    measure,
  );
  const detailBlock = textBlock(
    { text: fields.detail?.text ?? "", font: body, sizePx: V_DETAIL.size * u, minSizePx: V_DETAIL.min * u, maxWidth: innerWidth, maxLines: V_DETAIL.lines, lineHeight: V_DETAIL.lineHeight },
    measure,
  );

  // Rows from the content's top: readout, column, label, detail.
  const columnTop = readoutBlock.height > 0 ? readoutBlock.height + COLUMN.gap * u : 0;
  const columnBottom = columnTop + COLUMN.height * u;
  const labelTop = columnBottom + V_LABEL.gap * u;
  const labelBottom = labelBlock.height > 0 ? labelTop + labelBlock.height : columnBottom;
  const detailTop = labelBottom + (labelBlock.height > 0 ? V_DETAIL.gap : V_LABEL.gap) * u;
  const contentHeight = detailBlock.height > 0 ? detailTop + detailBlock.height : labelBottom;
  const cardHeight = contentHeight + (VERTICAL.padTop + VERTICAL.padBottom) * u;
  const top = centre.y - cardHeight / 2 + VERTICAL.padTop * u;
  const left = centre.x - innerWidth / 2;
  const right = centre.x + innerWidth / 2;

  const pieces: Piece[] = [card(input, ph, VERTICAL.width, cardHeight, VERTICAL.radius, panelColour)];
  const width = COLUMN.width * u;
  const height = COLUMN.height * u;
  const radius = COLUMN.radius * u;
  const box = { x1: centre.x - width / 2, y1: top + columnTop, x2: centre.x + width / 2, y2: top + columnBottom };
  const at = (x: number, y: number) => ({ x: [[fromMs, x]] as Frames, y: [[fromMs, y]] as Frames });
  // The track fades in on the opaque card and fades out after the fill has drained.
  pieces.push({
    id: "track",
    kind: "shape",
    z: Z.track,
    fromMs,
    toMs,
    track: { ...at(box.x1, box.y1), o: fadeFrames(introSpan(ph, 0.24, 0.4), outroSpan(ph, 0.3, 0.6)) },
    path: roundedRectPath(0, 0, width, height, radius),
    fill: { colour: neutralTrack(panelColour, ink, 0.16) },
  });
  const fillHeight = height * value.ratio;
  if (fillHeight > 0.5) {
    const fill: ShapePiece = {
      id: "fill",
      kind: "shape",
      z: Z.fill,
      fromMs,
      toMs,
      track: at(box.x1, box.y2 - fillHeight),
      clip: growClip({ x1: box.x1 - 1, y1: box.y2 - fillHeight - 1, x2: box.x2 + 1, y2: box.y2 + 1 }, "bottom", fillSpan, outroSpan(ph, 0, 0.3)),
      path: roundedRectPath(0, 0, width, fillHeight, Math.min(radius, fillHeight / 2)),
      fill: { colour: accent },
    };
    pieces.push(fill);
  }

  if (readoutBlock.lines.length > 0) {
    const line = readoutBlock.lines[0]!;
    const track = moveTrack({ x: centre.x, y: top + line.baseline }, { move: rise(16 * u), beat: introSpan(ph, 0.3, 0.6) }, { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.4) });
    value.states(readoutBlock).forEach((state, index) => {
      pieces.push(blockTextPiece(readoutBlock, { id: `readout:${index}`, z: Z.text, fromMs: index === 0 ? fromMs : state.fromMs, toMs: state.toMs, text: state.text, fill: ink, anchor: "baseline-center", track, language }));
    });
  }
  pieces.push(
    ...lines(
      input,
      ph,
      [
        { block: labelBlock, id: "label", top: top + labelTop, fill: ink },
        { block: detailBlock, id: "detail", top: top + detailTop, fill: mutedText(ink, panelColour, 0.36) },
      ],
      left,
      right,
      "center",
      0.5,
    ),
  );
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** A tag plate centred on (0, 0) with a pointer under its middle, one clockwise outline. */
function tagPath(width: number, height: number, radius: number, pointerWidth: number, pointerHeight: number) {
  const plate = roundedRectPath(-width / 2, -height / 2, width, height, radius);
  const base = height / 2 - 1;
  return [...plate, ["M", -pointerWidth / 2, base], ["L", pointerWidth / 2, base], ["L", 0, height / 2 + pointerHeight], ["Z"]] as ShapePiece["path"];
}

function endpointTag(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fields, fromMs, toMs, language } = input;
  const ph = phases(fromMs, toMs, TIMING);
  const centre = input.centerPx;
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const title = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const bodyBold = graphicFace(input.fonts.body ?? "Inter", "bold");
  const cardWidth = WIDE.width * u;
  const innerLeft = centre.x - cardWidth / 2 + WIDE.padX * u;
  const innerRight = centre.x + cardWidth / 2 - WIDE.padX * u;
  const fillSpan = introSpan(ph, 0.46, 1);
  const reach = { startMs: fillSpan.startMs, durMs: fillSpan.durMs * 0.8 };
  const value = readout(input, reach.startMs, reach.durMs);

  const tagBlock = textBlock({ text: value.text, font: title, sizePx: TAG.size * u, minSizePx: TAG.min * u, maxWidth: (TAG.maxWidth - 2 * TAG.padX) * u }, measure);

  const hasTag = tagBlock.lines.length > 0;
  const cap = title.capHeight * tagBlock.sizePx;
  const plateWidth = tagBlock.width + 2 * TAG.padX * u;
  const plateHeight = cap + 2 * TAG.padY * u;
  // The rail keeps half a tag of room at both ends, so the tag never leaves the card.
  const inset = hasTag ? Math.max(0, plateWidth / 2 + TAG.overshoot * u - WIDE.padX * u * 0.6) : 0;
  const railLeft = innerLeft + inset;
  const railRight = innerRight - inset;
  const railLength = railRight - railLeft;
  const labelBlock = textBlock(
    { text: fields.label?.text ?? "", font: bodyBold, sizePx: W_LABEL.size * u, minSizePx: W_LABEL.min * u, maxWidth: railLength, maxLines: W_LABEL.lines, lineHeight: W_LABEL.lineHeight },
    measure,
  );
  const detailBlock = textBlock({ text: fields.detail?.text ?? "", font: body, sizePx: W_DETAIL.size * u, minSizePx: W_DETAIL.min * u, maxWidth: railLength }, measure);

  // Rows from the content's top: tag, rail, label, detail.
  const railTop = hasTag ? plateHeight + (TAG.pointerHeight + TAG.gap) * u : 0;
  const railHeight = RAIL.height * u;
  const railBottom = railTop + railHeight;
  const labelTop = railBottom + W_LABEL.gap * u;
  const labelBottom = labelBlock.height > 0 ? labelTop + labelBlock.height : railBottom;
  const detailTop = labelBottom + (labelBlock.height > 0 ? W_DETAIL.gap : W_LABEL.gap) * u;
  const contentHeight = detailBlock.height > 0 ? detailTop + detailBlock.height : labelBottom;
  const cardHeight = contentHeight + (WIDE.padTop + WIDE.padBottom) * u;
  const top = centre.y - cardHeight / 2 + WIDE.padTop * u;
  const railY = top + railTop;

  const pieces: Piece[] = [card(input, ph, WIDE.width, cardHeight, WIDE.radius, panelColour)];
  const at = (x: number, y: number) => ({ x: [[fromMs, x]] as Frames, y: [[fromMs, y]] as Frames });
  const railBox = { x1: railLeft - 1, y1: railY - 1, x2: railRight + 1, y2: railY + railHeight + 1 };
  pieces.push({
    id: "rail",
    kind: "shape",
    z: Z.track,
    fromMs,
    toMs,
    track: at(railLeft, railY),
    clip: growClip(railBox, "left", introSpan(ph, 0.26, 0.5), outroSpan(ph, 0.25, 0.55), "inOut"),
    path: roundedRectPath(0, 0, railLength, railHeight, railHeight / 2),
    fill: { colour: neutralTrack(panelColour, ink, 0.12) },
  });
  const endX = railLeft + railLength * value.ratio;
  const fillLength = endX - railLeft;
  if (fillLength > 0.5) {
    pieces.push({
      id: "fill",
      kind: "shape",
      z: Z.fill,
      fromMs,
      toMs,
      track: at(railLeft, railY),
      clip: growClip({ ...railBox, x2: endX + 1 }, "left", reach, outroSpan(ph, 0, 0.25)),
      // At least a dot, so a small percent still reads as a rounded fill.
      path: roundedRectPath(0, 0, Math.max(fillLength, railHeight), railHeight, railHeight / 2),
      fill: { colour: accent },
    });
  }

  if (hasTag) {
    const plateY = railY - (TAG.pointerHeight + TAG.gap) * u - plateHeight / 2;
    const overshoot = fillLength > 0.5 ? Math.min(TAG.overshoot * u, fillLength * 0.08) : 0;
    const x: Frames = fillLength > 0.5
      ? [[reach.startMs, railLeft], [reach.startMs + reach.durMs, endX + overshoot, "out"], [fillSpan.startMs + fillSpan.durMs, endX, "inOut"]]
      : [[fromMs, railLeft]];
    const pop = introSpan(ph, 0.34, 0.56);
    const leave = outroSpan(ph, 0, 0.4);
    const geometry = {
      x,
      y: [[fromMs, plateY]] as Frames,
      sx: [[pop.startMs, 0.6], [pop.startMs + pop.durMs, 1, "outBack"], [leave.startMs, 1], [leave.startMs + leave.durMs, 0.86, "in"]] as Frames,
    };
    const { backing, foreground } = layeredTracks({ ...geometry, sy: geometry.sx }, pop, leave);
    pieces.push({
      id: "tag",
      kind: "shape",
      z: Z.tag,
      fromMs,
      toMs,
      track: backing,
      path: tagPath(plateWidth, plateHeight, TAG.radius * u, TAG.pointerWidth * u, TAG.pointerHeight * u),
      fill: { colour: accent },
    });
    const origin = originFor({ x: 0, y: plateY }, { x: 0, y: plateY + cap / 2 });
    value.states(tagBlock).forEach((state, index) => {
      pieces.push(blockTextPiece(tagBlock, {
        id: `tag:${index}`,
        z: Z.text,
        fromMs: index === 0 ? fromMs : state.fromMs,
        toMs: state.toMs,
        text: state.text,
        fill: contrastText(accent),
        anchor: "baseline-center",
        track: foreground,
        origin,
        language,
      }));
    });
  }
  // Label and detail share the rail's edges, so the card reads as one column.
  pieces.push(
    ...lines(
      input,
      ph,
      [
        { block: labelBlock, id: "label", top: top + labelTop, fill: ink },
        { block: detailBlock, id: "detail", top: top + detailTop, fill: mutedText(ink, panelColour, 0.4) },
      ],
      railLeft,
      railRight,
      "start",
      0.3,
    ),
  );
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "percent-bar-vertical": percentBarVertical,
  "single-progress-endpoint-tag": endpointTag,
};

export const singleProgressProgram: GraphicProgram = {
  family: "single-progress",
  build: (input) => (VARIANTS[input.variant] ?? percentBarVertical)(input),
};
