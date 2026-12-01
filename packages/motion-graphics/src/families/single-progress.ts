import { type Frames, type Piece, roundedRectPath, type ShapePiece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  blockTextPiece,
  combine,
  countUp,
  fade,
  fadeFrames,
  fadeScale,
  formatGraphicNumber,
  graphicFace,
  growClip,
  introSpan,
  lineAnchor,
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
 * Fills reveal through clips (never fades), so they sit on their tracks without translucent
 * stacking; the card fades only while nothing is on it. Layout in design units (1 u = 1 px on a
 * 1080-wide 9:16 canvas at scale 1).
 */

const Z = { card: 0, track: 1, fill: 2, text: 4 } as const;
const TIMING = { introMs: 760, outroMs: 300 } as const;

const VERTICAL = { width: 460, radius: 36, padTop: 46, padBottom: 52, padX: 44 } as const;
const READOUT = { size: 108, min: 56 } as const;
const COLUMN = { gap: 30, width: 128, height: 430, radius: 22 } as const;
const V_LABEL = { gap: 34, size: 38, min: 30, lines: 2, lineHeight: 1.18 } as const;
const V_DETAIL = { gap: 12, size: 32, min: 26, lines: 2, lineHeight: 1.2 } as const;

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

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "percent-bar-vertical": percentBarVertical,
};

export const singleProgressProgram: GraphicProgram = {
  family: "single-progress",
  build: (input) => (VARIANTS[input.variant] ?? percentBarVertical)(input),
};
