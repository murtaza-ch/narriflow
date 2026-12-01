import { type Clip, type Ease, ellipsePath, type Frames, type PathCmd, type Piece, rectPath, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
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
  type GraphicFace,
  graphicFace,
  growClip,
  introSpan,
  lineAnchor,
  mixColour,
  moveTrack,
  mutedText,
  neutralTrack,
  outlineRingPath,
  outroSpan,
  panel,
  type Phases,
  phases,
  popOpaque,
  restBox,
  rise,
  roundedPolygonPath,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  slide,
  softShadow,
  splitBeat,
  type TextAlign,
  type TextBlock,
  type TextState,
  textBlock,
  wipeClip,
} from "../kit";

/**
 * progress-track: one completion value drawn as a capsule, cells, chevrons, hatches or dots
 * (families.md §22). The percent is clamped to 0..100 and its readout keeps the typed precision;
 * discrete marks (cells, chevrons, dots) light by threshold (a mark lights once the percent reaches
 * its share). A value with no number shows as typed beside an empty track. Label and status render in
 * every layout.
 *
 * - `label-inside-the-fill` (D049): a wide capsule extends from a dot, then its fill passes beneath
 *   the status word, drawn twice with paired clips (panel-ink on the track, contrast ink on the fill).
 * - `ten-slot-goal` (D050): ten square cells light in turn inside a thin frame; the percent sits at
 *   the frame's end.
 * - `chevron-momentum` (D051): six chevrons slide onto an open rail; the lit run turns accent and its
 *   last chevron nudges forward once.
 * - `hatched-loading-ticket` (D052): a notched ticket; diagonal hatching grows through a rectangular
 *   mask inside an outlined slot, a perforation above the status.
 * - `percent-above-the-rail` (D053): an oversized percent counts up and settles, then a squared rail
 *   fills.
 * - `dot-ladder` (D054): twelve oval dots pop in, then light in sequence above a value and status
 *   footer.
 *
 * Fills reveal through clips, marks through scale or a colour change on an opaque piece; text fades on
 * the opaque card, which itself fades only while nothing is on it (`stacking.ts`). Layout in design
 * units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const Z = { card: 0, track: 1, mark: 2, fill: 3, text: 4, cover: 5 } as const;
const TIMING = { introMs: 800, outroMs: 300 } as const;
/** Text starts once the card is opaque (it fades over the first 18% of the intro). */
const TEXT_START = 0.22;

const CARD = { width: 780, radius: 34, padTop: 44, padBottom: 48, padX: 52 } as const;
const LABEL = { size: 40, min: 30, lines: 2, lineHeight: 1.16 } as const;
const STATUS = { size: 32, min: 26, lines: 2, lineHeight: 1.2 } as const;
const HEADER_READOUT = { size: 46, min: 30, maxWidth: 230, gap: 24 } as const;

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly ph: Phases;
  readonly u: number;
  readonly panel: string;
  readonly ink: string;
  readonly muted: string;
  readonly accent: string;
  readonly track: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  /** Every text line leaves over this beat, sinking. */
  readonly textExit: Beat;
}

function context(input: GraphicBuildInput): Ctx {
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const panelColour = input.colours.panel!;
  const ink = input.colours.text!;
  return {
    input,
    ph,
    u: input.u,
    panel: panelColour,
    ink,
    muted: mutedText(ink, panelColour, 0.4),
    accent: input.colours.accent!,
    track: neutralTrack(panelColour, ink, 0.1),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    textExit: outroSpan(ph, 0, 0.4),
  };
}

// ─── Value ──────────────────────────────────────────────────────────────────

interface Readout {
  /** The clamped percent as 0..1 (0 when the field holds no number). */
  readonly ratio: number;
  readonly text: string;
  /** The count-up states over `beat` (a readout cut to fit shows as cut, still). */
  states(block: TextBlock, beat: Beat, ease?: Ease): TextState[];
}

function readout(input: GraphicBuildInput): Readout {
  const field = input.fields.value ?? { kind: "number" as const, text: "", number: null };
  const parsed = field.number;
  if (!parsed) return { ratio: 0, text: field.text, states: (_block, beat) => [{ text: field.text, fromMs: beat.startMs, toMs: input.toMs }] };
  const clamped = Math.min(100, Math.max(0, parsed.value));
  const text = `${formatGraphicNumber(clamped, parsed.decimals, false)}%`;
  const percent = { prefix: "", value: clamped, decimals: parsed.decimals, grouping: false, suffix: "%" };
  return {
    ratio: clamped / 100,
    text,
    states: (block, beat, ease) => (block.truncated
      ? [{ text: block.lines[0]?.text ?? "", fromMs: beat.startMs, toMs: input.toMs }]
      : countUp(text, percent, { startMs: beat.startMs, durMs: beat.durMs, endMs: input.toMs, ...(ease ? { ease } : {}) })),
  };
}

/**
 * When each lit mark lights during a linear count-up over `beat`: the moment the count passes the
 * mark's share, so the readout and the marks agree at every instant. Each light takes `durMs` and
 * ends on its threshold.
 */
function markLights(ratio: number, count: number, beat: Beat, durMs: number): Beat[] {
  const lit = litMarks(ratio, count);
  return Array.from({ length: lit }, (_, index) => {
    const at = beat.startMs + (beat.durMs * (index + 1)) / (count * ratio);
    return { startMs: Math.max(beat.startMs, at - durMs), durMs: Math.min(durMs, at - beat.startMs) || durMs };
  });
}

/** How many of `count` marks a ratio lights: a mark lights once the percent reaches its share. */
export const litMarks = (ratio: number, count: number): number => Math.max(0, Math.min(count, Math.floor(ratio * count + 1e-9)));

/** The count-up pieces of a one-line readout block, rising in over `enter`, sinking out over the text exit. */
function readoutPieces(ctx: Ctx, value: Readout, block: TextBlock, at: { x: number; baseline: number; align: TextAlign; x2?: number }, fill: string, enter: Beat, count: Beat, ease?: Ease): Piece[] {
  const line = block.lines[0];
  if (!line) return [];
  const { input, u } = ctx;
  const anchor = lineAnchor(line, at.align, at.x, at.x2 ?? at.x);
  return value.states(block, count, ease).map((state, index) => {
    // Each state is anchored at its own width, so a right-aligned readout keeps its right edge.
    const width = state.text === line.text ? line.width : input.measure(state.text, block.font.face, block.sizePx, block.letterSpacingEm).advance;
    const x = at.align === "end" && anchor.anchor === "baseline-left" ? (at.x2 ?? at.x) - width : anchor.x;
    const track = moveTrack({ x, y: at.baseline }, { move: rise(16 * u), beat: enter }, { move: combine(sink(10 * u), fade()), beat: ctx.textExit });
    return blockTextPiece(block, { id: `readout:${index}`, z: Z.text, fromMs: index === 0 ? input.fromMs : state.fromMs, toMs: state.toMs, text: state.text, fill, anchor: anchor.anchor, track, language: input.language });
  });
}

/**
 * A continuous fill of its true scaled `length` from `left` (canvas px): the whole rounded bar (at
 * least one end cap long) clipped at the exact endpoint, so a tiny value is the sliver of the bar's
 * rounded start, never a dot-sized minimum, and stays inside its track's rounded end. It grows to the
 * endpoint over `grow` (easing out, as the count-up does) and retreats over `shrink`. `endFrames` is
 * the clip's moving edge: paired clips (the status word over the fill) follow the same endpoint.
 */
export function continuousFill(options: {
  readonly id: string;
  readonly z: number;
  readonly fromMs: number;
  readonly toMs: number;
  readonly left: number;
  readonly top: number;
  readonly length: number;
  readonly height: number;
  readonly radius: number;
  readonly colour: string;
  readonly grow: Beat;
  readonly shrink: Beat;
}): { piece: ShapePiece; endFrames: Frames } {
  const { left, top, length, height, radius } = options;
  const clip = growClip({ x1: left, y1: top - 1, x2: left + length, y2: top + height + 1 }, "left", options.grow, options.shrink, "out");
  return {
    piece: {
      id: options.id,
      kind: "shape",
      z: options.z,
      fromMs: options.fromMs,
      toMs: options.toMs,
      track: still(options.fromMs, left, top),
      clip,
      path: roundedRectPath(0, 0, Math.max(length, 2 * radius), height, radius),
      fill: { colour: options.colour },
    },
    endFrames: clip.x2,
  };
}

// ─── Card and text ──────────────────────────────────────────────────────────

/** The card: one opaque panel scaling in about its centre (fills' clips are in canvas px, so it never moves). */
function card(ctx: Ctx, width: number, height: number, path?: PathCmd[]): ShapePiece {
  const { input, ph, u } = ctx;
  const piece = panel({
    id: "card",
    z: Z.card,
    fromMs: input.fromMs,
    toMs: input.toMs,
    width: width * u,
    height,
    radius: CARD.radius * u,
    fill: ctx.panel,
    shadow: softShadow(u),
    track: moveTrack(input.centerPx, { move: { ...fadeScale(0.94), fadeShare: 0.45 }, beat: introSpan(ph, 0, 0.4) }, { move: shrink(0.94), beat: outroSpan(ph, 0.6, 1) }),
  });
  return path ? { ...piece, path } : piece;
}

interface LineRow {
  readonly block: TextBlock;
  readonly id: string;
  readonly top: number;
  readonly fill: string;
  readonly x1: number;
  readonly x2: number;
  readonly align: TextAlign;
}

/** Stacked blocks rising in together from `start`; every line fades in turn across the blocks (neighbouring ink boxes may overlap). */
function textRows(ctx: Ctx, rows: readonly LineRow[], start: number, span = 0.34): Piece[] {
  const { input, ph, u } = ctx;
  const count = rows.reduce((sum, row) => sum + row.block.lines.length, 0);
  const enter = introSpan(ph, start, Math.min(start + span, 1));
  const fades = sequentialFades(enter, ctx.textExit, count);
  let next = 0;
  return rows.flatMap((row) =>
    row.block.lines.map((line, index) => {
      const at = lineAnchor(line, row.align, row.x1, row.x2);
      const turn = fades[next++]!;
      return blockTextPiece(row.block, {
        id: `${row.id}:${index}`,
        z: Z.text,
        fromMs: input.fromMs,
        toMs: input.toMs,
        text: line.text,
        fill: row.fill,
        anchor: at.anchor,
        track: { ...moveTrack({ x: at.x, y: row.top + line.baseline }, { move: rise(14 * u), beat: enter }, { move: combine(sink(10 * u), fade()), beat: ctx.textExit }), o: fadeFrames(turn.fadeIn, turn.fadeOut) },
        language: input.language,
      });
    }),
  );
}

const labelBlock = (ctx: Ctx, maxWidth: number, face: GraphicFace = ctx.title): TextBlock =>
  textBlock({ text: ctx.input.fields.label?.text ?? "", font: face, sizePx: LABEL.size * ctx.u, minSizePx: LABEL.min * ctx.u, maxWidth, maxLines: LABEL.lines, lineHeight: LABEL.lineHeight }, ctx.input.measure);

const statusBlock = (ctx: Ctx, maxWidth: number, lines: number = STATUS.lines): TextBlock =>
  textBlock({ text: ctx.input.fields.status?.text ?? "", font: ctx.body, sizePx: STATUS.size * ctx.u, minSizePx: STATUS.min * ctx.u, maxWidth, maxLines: lines, lineHeight: STATUS.lineHeight }, ctx.input.measure);

const still = (fromMs: number, x: number, y: number): Track => ({ x: [[fromMs, x]], y: [[fromMs, y]] });

/**
 * A header row: the label at the start, the percent readout at the end, first lines on one baseline.
 * Returns its pieces' layout (the caller places it at `top`).
 */
function headerRow(ctx: Ctx, value: Readout, innerWidth: number) {
  const { u, input } = ctx;
  const readoutBlock = textBlock({ text: value.text, font: ctx.title, sizePx: HEADER_READOUT.size * u, minSizePx: HEADER_READOUT.min * u, maxWidth: HEADER_READOUT.maxWidth * u }, input.measure);
  const reserved = readoutBlock.lines.length > 0 ? readoutBlock.width + HEADER_READOUT.gap * u : 0;
  const label = labelBlock(ctx, innerWidth - reserved);
  const labelCap = label.lines[0]?.baseline ?? 0;
  const readoutCap = readoutBlock.lines[0]?.baseline ?? 0;
  const baseline = Math.max(labelCap, readoutCap);
  const height = Math.max(label.height + baseline - labelCap, readoutBlock.height + baseline - readoutCap);
  return {
    readoutBlock,
    label,
    height,
    pieces(top: number, x1: number, x2: number, start: number, count: Beat): Piece[] {
      const enter = introSpan(ctx.ph, start, start + 0.3);
      const labelTop = top + baseline - labelCap;
      return [
        ...textRows(ctx, [{ block: label, id: "label", top: labelTop, fill: ctx.ink, x1, x2: x2 - reserved, align: "start" }], start),
        ...readoutPieces(ctx, value, readoutBlock, { x: x1, x2, baseline: top + baseline, align: "end" }, ctx.ink, enter, count),
      ];
    },
  };
}

/** Rows stacked from the top with gaps that collapse around empty rows: the top of each row, and the total height. */
function stack(heights: readonly number[], gaps: readonly number[]): { tops: number[]; height: number } {
  const tops: number[] = [];
  let cursor = 0;
  let any = false;
  heights.forEach((height, index) => {
    if (height > 0 && any) cursor += gaps[index - 1] ?? 0;
    tops.push(cursor);
    if (height > 0) {
      cursor += height;
      any = true;
    }
  });
  return { tops, height: cursor };
}

// ─── label-inside-the-fill ──────────────────────────────────────────────────

const CAPSULE = { height: 100, inset: 9, gap: 30, statusSize: 36, statusMin: 26, statusPad: 44 } as const;

function labelInsideTheFill(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input);
  const { u, measure, fromMs, toMs } = input;
  const { ph } = ctx;
  const value = readout(input);
  const innerWidth = (CARD.width - 2 * CARD.padX) * u;
  const header = headerRow(ctx, value, innerWidth);
  const capsuleHeight = CAPSULE.height * u;
  const status = textBlock({ text: input.fields.status?.text ?? "", font: ctx.bodyBold, sizePx: CAPSULE.statusSize * u, minSizePx: CAPSULE.statusMin * u, maxWidth: innerWidth - 2 * CAPSULE.statusPad * u }, measure);
  const rows = stack([header.height, capsuleHeight], [CAPSULE.gap * u]);
  const cardHeight = rows.height + (CARD.padTop + CARD.padBottom) * u;
  const centre = input.centerPx;
  const top = centre.y - cardHeight / 2 + CARD.padTop * u;
  const x1 = centre.x - innerWidth / 2;
  const x2 = centre.x + innerWidth / 2;
  const capsuleY = top + rows.tops[1]!;
  const midY = capsuleY + capsuleHeight / 2;
  const fillSpan = introSpan(ph, 0.55, 1);

  const pieces: Piece[] = [card(ctx, CARD.width, cardHeight)];
  // The capsule extends from a dot at its centre: a rounded clip about its pivot widens.
  const extend = introSpan(ph, 0.2, 0.55);
  const half = innerWidth / 2;
  const r = capsuleHeight / 2;
  const leave = outroSpan(ph, 0.45, 0.6);
  pieces.push({
    id: "track",
    kind: "shape",
    z: Z.track,
    fromMs,
    toMs,
    track: { ...still(fromMs, centre.x, midY), o: fadeFrames({ startMs: extend.startMs, durMs: extend.durMs * 0.3 }, leave) },
    clip: {
      x1: [[extend.startMs, -r], [extend.startMs + extend.durMs, -half, "outQuint"]],
      x2: [[extend.startMs, r], [extend.startMs + extend.durMs, half, "outQuint"]],
      y1: [[fromMs, -r - 1]],
      y2: [[fromMs, r + 1]],
      radius: r,
    },
    path: roundedRectPath(-half, -r, innerWidth, capsuleHeight, r),
    fill: { colour: ctx.track },
  });
  const inset = CAPSULE.inset * u;
  const fillLeft = x1 + inset;
  const fillHeight = capsuleHeight - 2 * inset;
  const fillLength = (innerWidth - 2 * inset) * value.ratio;
  let endFrames: Frames = [[fromMs, fillLeft]];
  if (fillLength > 0) {
    const fill = continuousFill({ id: "fill", z: Z.fill, fromMs, toMs, left: fillLeft, top: midY - fillHeight / 2, length: fillLength, height: fillHeight, radius: fillHeight / 2, colour: ctx.accent, grow: fillSpan, shrink: outroSpan(ph, 0.2, 0.45) });
    pieces.push(fill.piece);
    endFrames = fill.endFrames;
  }

  // The status word, twice: panel ink outside the fill, contrast ink over it (paired clips on the fill's moving edge).
  const line = status.lines[0];
  if (line) {
    const baseline = midY + (ctx.bodyBold.capHeight * status.sizePx) / 2;
    const cover: Clip = { x1: [[fromMs, fillLeft]], x2: endFrames, y1: [[fromMs, capsuleY]], y2: [[fromMs, capsuleY + capsuleHeight]] };
    const enter = introSpan(ph, 0.45, 0.6);
    const textPiece = (id: string, z: number, fill: string, o: Frames, clip: Clip) => ({
      ...blockTextPiece(status, { id, z, fromMs, toMs, text: line.text, fill, anchor: "baseline-center", track: { ...still(fromMs, centre.x, baseline), o }, language: input.language }),
      clip,
    });
    pieces.push(textPiece("status", Z.text, ctx.ink, fadeFrames(enter, outroSpan(ph, 0.1, 0.2)), { ...cover, inverse: true }));
    const coverOut = outroSpan(ph, 0, 0.1);
    if (fillLength > 0) pieces.push(textPiece("status:fill", Z.cover, contrastText(ctx.accent), [[fromMs, 1], [coverOut.startMs, 1], [coverOut.startMs + coverOut.durMs, 0]], cover));
  }
  pieces.push(...header.pieces(top + rows.tops[0]!, x1, x2, TEXT_START, fillSpan));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── ten-slot-goal ──────────────────────────────────────────────────────────

const SLOTS = { count: 10, gap: 8, pad: 9, frame: 4, frameRadius: 18, cellRadius: 7, readoutSize: 60, readoutMin: 34, readoutMax: 210, readoutGap: 28, rowGap: 30, statusGap: 26 } as const;

function tenSlotGoal(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input);
  const { u, measure, fromMs, toMs } = input;
  const { ph } = ctx;
  const value = readout(input);
  const innerWidth = (CARD.width - 2 * CARD.padX) * u;
  const readoutBlock = textBlock({ text: value.text, font: ctx.title, sizePx: SLOTS.readoutSize * u, minSizePx: SLOTS.readoutMin * u, maxWidth: SLOTS.readoutMax * u }, measure);
  const reserved = readoutBlock.lines.length > 0 ? readoutBlock.width + SLOTS.readoutGap * u : 0;
  const frameWidth = innerWidth - reserved;
  const frame = SLOTS.frame * u;
  const pad = SLOTS.pad * u;
  const gap = SLOTS.gap * u;
  const cell = (frameWidth - 2 * (frame + pad) - (SLOTS.count - 1) * gap) / SLOTS.count;
  const frameHeight = cell + 2 * (frame + pad);
  const label = labelBlock(ctx, innerWidth);
  const status = statusBlock(ctx, innerWidth);
  const rows = stack([label.height, frameHeight, status.height], [SLOTS.rowGap * u, SLOTS.statusGap * u]);
  const cardHeight = rows.height + (CARD.padTop + CARD.padBottom) * u;
  const centre = input.centerPx;
  const top = centre.y - cardHeight / 2 + CARD.padTop * u;
  const x1 = centre.x - innerWidth / 2;
  const x2 = centre.x + innerWidth / 2;
  const frameY = top + rows.tops[1]!;
  const lightSpan = introSpan(ph, 0.55, 1);

  const pieces: Piece[] = [card(ctx, CARD.width, cardHeight)];
  const frameBox = { x1: x1 - 1, y1: frameY - 1, x2: x1 + frameWidth + 1, y2: frameY + frameHeight + 1 };
  pieces.push({
    id: "frame",
    kind: "shape",
    z: Z.track,
    fromMs,
    toMs,
    track: still(fromMs, x1 + frameWidth / 2, frameY + frameHeight / 2),
    clip: wipeClip(frameBox, "left", introSpan(ph, 0.2, 0.45), outroSpan(ph, 0.3, 0.55)),
    path: outlineRingPath(frameWidth, frameHeight, SLOTS.frameRadius * u, frame),
    fill: { colour: mixColour(ctx.ink, ctx.panel, 0.55) },
  });
  const lightBeats = markLights(value.ratio, SLOTS.count, lightSpan, lightSpan.durMs * 0.18);
  for (let index = 0; index < SLOTS.count; index++) {
    const cx = x1 + frame + pad + cell / 2 + index * (cell + gap);
    const cy = frameY + frameHeight / 2;
    const appear = introSpan(ph, 0.3 + 0.02 * index, 0.42 + 0.02 * index);
    const exit = { move: shrink(0.6), beat: outroSpan(ph, 0, 0.3) };
    const track: Track = moveTrack({ x: cx, y: cy }, { move: fadeScale(0.6), beat: appear }, exit);
    const light = lightBeats[index];
    if (light) {
      // Lights with a quick pop; the colour turns while the cell is opaque.
      track.colour = [[light.startMs, ctx.track], [light.startMs + light.durMs, ctx.accent, "out"]];
      track.sx = [...(track.sx ?? []).filter((frame) => frame[0] < light.startMs), [light.startMs, 1], [light.startMs + light.durMs * 0.45, 1.12, "out"], [light.startMs + light.durMs, 1, "inOut"], ...(track.sx ?? []).filter((frame) => frame[0] >= exit.beat.startMs)];
      track.sy = track.sx;
    }
    pieces.push({ id: `cell:${index}`, kind: "shape", z: Z.mark, fromMs, toMs, track, path: roundedRectPath(-cell / 2, -cell / 2, cell, cell, SLOTS.cellRadius * u), fill: { colour: ctx.track } });
  }
  if (readoutBlock.lines.length > 0) {
    const baseline = frameY + frameHeight / 2 + (ctx.title.capHeight * readoutBlock.sizePx) / 2;
    pieces.push(...readoutPieces(ctx, value, readoutBlock, { x: x1, x2, baseline, align: "end" }, ctx.ink, introSpan(ph, 0.4, 0.62), lightSpan, "linear"));
  }
  pieces.push(
    ...textRows(ctx, [{ block: label, id: "label", top: top + rows.tops[0]!, fill: ctx.ink, x1, x2, align: "start" }], TEXT_START),
    ...textRows(ctx, [{ block: status, id: "status", top: top + rows.tops[2]!, fill: ctx.muted, x1, x2, align: "start" }], 0.5),
  );
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── chevron-momentum ───────────────────────────────────────────────────────

const CHEVRONS = { count: 6, height: 86, gap: 14, point: 0.36, radius: 7, nudge: 10, statusGap: 14, rowGap: 34, rail: 6, railGap: 18 } as const;

/** A chevron `width` × `height` with its point to the right; `notched` cuts the matching notch into its left side. */
function chevronPath(width: number, height: number, point: number, notched: boolean, radius: number): PathCmd[] {
  const h = height / 2;
  const corners: [number, number][] = [[-width / 2, -h], [width / 2 - point, -h], [width / 2, 0], [width / 2 - point, h], [-width / 2, h]];
  if (notched) corners.push([-width / 2 + point, 0]);
  return roundedPolygonPath(corners, radius);
}

function chevronMomentum(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input);
  const { u, measure, fromMs, toMs } = input;
  const { ph } = ctx;
  const value = readout(input);
  const innerWidth = (CARD.width - 2 * CARD.padX) * u;
  const header = headerRow(ctx, value, innerWidth);
  const status = statusBlock(ctx, innerWidth, 1);
  const height = CHEVRONS.height * u;
  const point = height * CHEVRONS.point;
  const gap = CHEVRONS.gap * u;
  const count = CHEVRONS.count;
  const width = (innerWidth - (count - 1) * (gap - point)) / count;
  const pitch = width + gap - point;
  const rowHeight = height + (CHEVRONS.railGap + CHEVRONS.rail) * u;
  const rows = stack([header.height, status.height, rowHeight], [CHEVRONS.statusGap * u, CHEVRONS.rowGap * u]);
  const cardHeight = rows.height + (CARD.padTop + CARD.padBottom) * u;
  const centre = input.centerPx;
  const top = centre.y - cardHeight / 2 + CARD.padTop * u;
  const x1 = centre.x - innerWidth / 2;
  const x2 = centre.x + innerWidth / 2;
  const rowY = top + rows.tops[2]!;
  const cy = rowY + height / 2;
  const revealSpan = introSpan(ph, 0.3, 0.84);

  const pieces: Piece[] = [card(ctx, CARD.width, cardHeight)];
  // The open rail under the chevrons draws on first.
  const railY = rowY + height + CHEVRONS.railGap * u;
  const rail = CHEVRONS.rail * u;
  pieces.push({
    id: "rail",
    kind: "shape",
    z: Z.track,
    fromMs,
    toMs,
    track: still(fromMs, x1, railY),
    clip: growClip({ x1: x1 - 1, y1: railY - 1, x2: x2 + 1, y2: railY + rail + 1 }, "left", introSpan(ph, 0.2, 0.5), outroSpan(ph, 0.3, 0.55), "inOut"),
    path: roundedRectPath(0, 0, innerWidth, rail, rail / 2),
    fill: { colour: ctx.track },
  });
  const lit = litMarks(value.ratio, count);
  const exits = splitBeat(outroSpan(ph, 0, 0.3), Array.from({ length: count }, () => 1));
  for (let index = 0; index < count; index++) {
    const cx = x1 + width / 2 + index * pitch;
    const appear = { startMs: revealSpan.startMs + ((revealSpan.durMs * 0.7) * index) / (count - 1), durMs: revealSpan.durMs * 0.3 };
    // Neighbours' outlines interlock, so they fade one at a time: in from the left, out from the right.
    const exit = { move: combine(slide(10 * u, 0), fade()), beat: exits[count - 1 - index]! };
    const track = moveTrack({ x: cx, y: cy }, { move: { ...slide(-22 * u, 0), fadeShare: 0.4 }, beat: appear }, exit);
    if (lit > 0 && index === lit - 1) {
      // The last lit chevron nudges forward once, after the run has landed.
      const nudgeAt = revealSpan.startMs + revealSpan.durMs;
      const nudge = Math.min(ph.introMs * 0.3, 240);
      track.x = [...track.x!.filter((frame) => frame[0] < exit.beat.startMs), [nudgeAt, cx], [nudgeAt + nudge * 0.4, cx + CHEVRONS.nudge * u, "out"], [nudgeAt + nudge, cx, "inOut"], ...track.x!.filter((frame) => frame[0] >= exit.beat.startMs)];
    }
    pieces.push({
      id: `chevron:${index}`,
      kind: "shape",
      z: Z.mark,
      fromMs,
      toMs,
      track,
      path: chevronPath(width, height, point, index > 0, CHEVRONS.radius * u),
      fill: { colour: index < lit ? ctx.accent : ctx.track },
    });
  }
  pieces.push(
    ...header.pieces(top + rows.tops[0]!, x1, x2, TEXT_START, revealSpan),
    ...textRows(ctx, [{ block: status, id: "status", top: top + rows.tops[1]!, fill: ctx.muted, x1, x2, align: "start" }], 0.26),
  );
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── hatched-loading-ticket ─────────────────────────────────────────────────

const TICKET = { width: 760, notch: 18, slotHeight: 92, slotRing: 4, slotRadius: 12, slotPad: 9, stripe: 16, spacing: 34, slant: 0.7, rowGap: 26, perfGap: 30, dash: 14, dashGap: 10, dashHeight: 3, readoutSize: 54, readoutMin: 32, readoutMax: 230 } as const;

const K = 0.5522847498307936;

/** A quarter circle about (cx, cy) from angle `a0` to `a1` (degrees, screen axes: 90 points down), as one cubic. */
function quarter(cx: number, cy: number, r: number, a0: number, a1: number): PathCmd {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const s = Math.sign(a1 - a0);
  const p = (deg: number) => [cx + r * Math.cos(rad(deg)), cy + r * Math.sin(rad(deg))] as const;
  const t = (deg: number) => [-Math.sin(rad(deg)) * s, Math.cos(rad(deg)) * s] as const;
  const [x0, y0] = p(a0);
  const [x3, y3] = p(a1);
  const [tx0, ty0] = t(a0);
  const [tx1, ty1] = t(a1);
  return ["C", x0 + tx0 * r * K, y0 + ty0 * r * K, x3 - tx1 * r * K, y3 - ty1 * r * K, x3, y3];
}

/** A ticket centred on (0, 0): a rounded plate with a round notch bitten from each side at `notchY`, one clockwise outline. */
export function ticketPath(width: number, height: number, radius: number, notch: number, notchY: number): PathCmd[] {
  const w = width / 2;
  const h = height / 2;
  const r = Math.min(radius, w, h);
  const n = Math.max(0, Math.min(notch, h - r - 1));
  const y = Math.max(-h + r + n, Math.min(h - r - n, notchY));
  return [
    ["M", -w + r, -h],
    ["L", w - r, -h],
    quarter(w - r, -h + r, r, 270, 360),
    ["L", w, y - n],
    quarter(w, y, n, 270, 180),
    quarter(w, y, n, 180, 90),
    ["L", w, h - r],
    quarter(w - r, h - r, r, 0, 90),
    ["L", -w + r, h],
    quarter(-w + r, h - r, r, 90, 180),
    ["L", -w, y + n],
    quarter(-w, y, n, 90, 0),
    quarter(-w, y, n, 0, -90),
    ["L", -w, -h + r],
    quarter(-w + r, -h + r, r, 180, 270),
    ["Z"],
  ];
}

/** Diagonal stripes, one subpath each, covering `width` × `height` from (0, 0) (they overhang both ends: clip them). */
function hatchPath(width: number, height: number, stripe: number, spacing: number, slant: number): PathCmd[] {
  const lean = height * slant;
  const path: PathCmd[] = [];
  for (let x = -lean; x < width; x += spacing) path.push(["M", x, height], ["L", x + lean, 0], ["L", x + lean + stripe, 0], ["L", x + stripe, height], ["Z"]);
  return path;
}

function hatchedLoadingTicket(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input);
  const { u, measure, fromMs, toMs } = input;
  const { ph } = ctx;
  const value = readout(input);
  const cardWidth = TICKET.width * u;
  const innerWidth = cardWidth - 2 * CARD.padX * u;
  const readoutBlock = textBlock({ text: value.text, font: ctx.title, sizePx: TICKET.readoutSize * u, minSizePx: TICKET.readoutMin * u, maxWidth: TICKET.readoutMax * u }, measure);
  const reserved = readoutBlock.lines.length > 0 ? readoutBlock.width + HEADER_READOUT.gap * u : 0;
  const label = textBlock({ text: input.fields.label?.text ?? "", font: ctx.bodyBold, sizePx: 34 * u, minSizePx: 26 * u, maxWidth: innerWidth - reserved, maxLines: 2, lineHeight: 1.16 }, measure);
  const status = statusBlock(ctx, innerWidth - 2 * TICKET.notch * u);
  const labelCap = label.lines[0]?.baseline ?? 0;
  const readoutCap = readoutBlock.lines[0]?.baseline ?? 0;
  const baseline = Math.max(labelCap, readoutCap);
  const headerHeight = Math.max(label.height + baseline - labelCap, readoutBlock.height + baseline - readoutCap);
  const slotHeight = TICKET.slotHeight * u;
  // Header, slot, perforation (only above a status), status.
  const perf = status.height > 0 ? TICKET.dashHeight * u : 0;
  const rows = stack([headerHeight, slotHeight, perf, status.height], [TICKET.rowGap * u, TICKET.perfGap * u, TICKET.perfGap * u]);
  const cardHeight = rows.height + (CARD.padTop + CARD.padBottom) * u;
  const centre = input.centerPx;
  const top = centre.y - cardHeight / 2 + CARD.padTop * u;
  const x1 = centre.x - innerWidth / 2;
  const x2 = centre.x + innerWidth / 2;
  const slotY = top + rows.tops[1]!;
  const perfY = top + rows.tops[2]!;
  const notchY = status.height > 0 ? perfY + perf / 2 - centre.y : slotY + slotHeight / 2 - centre.y;
  const fillSpan = introSpan(ph, 0.5, 1);

  const pieces: Piece[] = [card(ctx, TICKET.width, cardHeight, ticketPath(cardWidth, cardHeight, CARD.radius * u, TICKET.notch * u, notchY))];
  const slotBox = { x1: x1 - 1, y1: slotY - 1, x2: x2 + 1, y2: slotY + slotHeight + 1 };
  pieces.push({
    id: "slot",
    kind: "shape",
    z: Z.track,
    fromMs,
    toMs,
    track: still(fromMs, centre.x, slotY + slotHeight / 2),
    clip: wipeClip(slotBox, "left", introSpan(ph, 0.22, 0.5), outroSpan(ph, 0.25, 0.55)),
    path: outlineRingPath(innerWidth, slotHeight, TICKET.slotRadius * u, TICKET.slotRing * u),
    fill: { colour: ctx.ink },
  });
  const hatchInset = (TICKET.slotRing + TICKET.slotPad) * u;
  const hatchWidth = innerWidth - 2 * hatchInset;
  const hatchHeight = slotHeight - 2 * hatchInset;
  const hatchX = x1 + hatchInset;
  const hatchY = slotY + hatchInset;
  if (value.ratio > 0) {
    pieces.push({
      id: "hatch",
      kind: "shape",
      z: Z.fill,
      fromMs,
      toMs,
      track: still(fromMs, hatchX, hatchY),
      clip: growClip({ x1: hatchX, y1: hatchY, x2: hatchX + hatchWidth * value.ratio, y2: hatchY + hatchHeight }, "left", fillSpan, outroSpan(ph, 0, 0.3), "out"),
      path: hatchPath(hatchWidth, hatchHeight, TICKET.stripe * u, TICKET.spacing * u, TICKET.slant),
      fill: { colour: ctx.accent },
    });
  }
  if (perf > 0) {
    // The perforation: a dashed rule between the notches.
    const left = centre.x - cardWidth / 2 + (TICKET.notch + 18) * u;
    const right = centre.x + cardWidth / 2 - (TICKET.notch + 18) * u;
    const dash = TICKET.dash * u;
    const pitch = dash + TICKET.dashGap * u;
    const dashes = Math.max(1, Math.floor((right - left + TICKET.dashGap * u) / pitch));
    const start = (left + right) / 2 - (dashes * pitch - TICKET.dashGap * u) / 2;
    const path: PathCmd[] = [];
    for (let index = 0; index < dashes; index++) path.push(...rectPath(start + index * pitch - centre.x, 0, dash, perf));
    pieces.push({
      id: "perforation",
      kind: "shape",
      z: Z.track,
      fromMs,
      toMs,
      track: { ...still(fromMs, centre.x, perfY), o: fadeFrames(introSpan(ph, 0.3, 0.5), outroSpan(ph, 0.3, 0.55)) },
      path,
      fill: { colour: neutralTrack(ctx.panel, ctx.ink, 0.28) },
    });
  }
  pieces.push(
    ...textRows(ctx, [{ block: label, id: "label", top: top + rows.tops[0]! + baseline - labelCap, fill: ctx.ink, x1, x2: x2 - reserved, align: "start" }], TEXT_START),
    ...readoutPieces(ctx, value, readoutBlock, { x: x1, x2, baseline: top + rows.tops[0]! + baseline, align: "end" }, ctx.ink, introSpan(ph, TEXT_START, 0.5), fillSpan),
    ...textRows(ctx, [{ block: status, id: "status", top: top + rows.tops[3]!, fill: ctx.muted, x1, x2, align: "center" }], 0.5),
  );
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── percent-above-the-rail ─────────────────────────────────────────────────

const RAIL = { width: 720, padX: 66, padTop: 58, readoutSize: 150, readoutMin: 72, height: 24, radius: 4, readoutGap: 26, labelGap: 32, statusGap: 10 } as const;

function percentAboveTheRail(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input);
  const { u, measure, fromMs, toMs } = input;
  const { ph } = ctx;
  const value = readout(input);
  // Wider side padding: a text piece's ink box reaches 0.35 em past its advance, and it must stay on the card.
  const innerWidth = (RAIL.width - 2 * RAIL.padX) * u;
  const readoutBlock = textBlock({ text: value.text, font: ctx.title, sizePx: RAIL.readoutSize * u, minSizePx: RAIL.readoutMin * u, maxWidth: innerWidth, letterSpacingEm: -0.03 }, measure);
  const label = labelBlock(ctx, innerWidth);
  const status = statusBlock(ctx, innerWidth);
  const railHeight = RAIL.height * u;
  const rows = stack([readoutBlock.height, railHeight, label.height, status.height], [RAIL.readoutGap * u, RAIL.labelGap * u, RAIL.statusGap * u]);
  const cardHeight = rows.height + (RAIL.padTop + CARD.padBottom) * u;
  const centre = input.centerPx;
  const top = centre.y - cardHeight / 2 + RAIL.padTop * u;
  const x1 = centre.x - innerWidth / 2;
  const x2 = centre.x + innerWidth / 2;
  const railY = top + rows.tops[1]!;
  // The numeral counts and settles first; only then does the rail fill.
  // The oversized numeral's ink box reaches past the card edge, so it fades only on the settled card.
  const countSpan = introSpan(ph, 0.4, 0.66);
  const fillSpan = introSpan(ph, 0.66, 1);

  const pieces: Piece[] = [card(ctx, RAIL.width, cardHeight)];
  pieces.push({
    id: "rail",
    kind: "shape",
    z: Z.track,
    fromMs,
    toMs,
    track: still(fromMs, x1, railY),
    clip: growClip({ x1: x1 - 1, y1: railY - 1, x2: x2 + 1, y2: railY + railHeight + 1 }, "left", introSpan(ph, 0.25, 0.55), outroSpan(ph, 0.3, 0.55), "inOut"),
    path: roundedRectPath(0, 0, innerWidth, railHeight, RAIL.radius * u),
    fill: { colour: ctx.track },
  });
  const fillLength = innerWidth * value.ratio;
  if (fillLength > 0) {
    pieces.push(continuousFill({ id: "fill", z: Z.fill, fromMs, toMs, left: x1, top: railY, length: fillLength, height: railHeight, radius: RAIL.radius * u, colour: ctx.accent, grow: fillSpan, shrink: outroSpan(ph, 0, 0.3) }).piece);
  }
  const readoutLine = readoutBlock.lines[0];
  if (readoutLine) {
    pieces.push(...readoutPieces(ctx, value, readoutBlock, { x: x1, x2, baseline: top + rows.tops[0]! + readoutLine.baseline, align: "start" }, ctx.ink, introSpan(ph, 0.4, 0.62), countSpan));
  }
  pieces.push(
    ...textRows(
      ctx,
      [
        { block: label, id: "label", top: top + rows.tops[2]!, fill: ctx.ink, x1, x2, align: "start" },
        { block: status, id: "status", top: top + rows.tops[3]!, fill: ctx.muted, x1, x2, align: "start" },
      ],
      0.45,
    ),
  );
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── dot-ladder ─────────────────────────────────────────────────────────────

const DOTS = { count: 12, rx: 22, ry: 31, maxShare: 0.36, rowGap: 34, ruleGap: 30, rule: 3, footerGap: 26, readoutSize: 58, readoutMin: 34, readoutMax: 260, statusGap: 28 } as const;

function dotLadder(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input);
  const { u, measure, fromMs, toMs } = input;
  const { ph } = ctx;
  const value = readout(input);
  const innerWidth = (CARD.width - 2 * CARD.padX) * u;
  const label = labelBlock(ctx, innerWidth);
  const readoutBlock = textBlock({ text: value.text, font: ctx.title, sizePx: DOTS.readoutSize * u, minSizePx: DOTS.readoutMin * u, maxWidth: DOTS.readoutMax * u }, measure);
  const reserved = readoutBlock.lines.length > 0 ? readoutBlock.width + DOTS.statusGap * u : 0;
  const status = statusBlock(ctx, innerWidth - reserved, 1);
  const pitch = innerWidth / DOTS.count;
  const rx = Math.min(DOTS.rx * u, pitch * DOTS.maxShare);
  const ry = rx * (DOTS.ry / DOTS.rx);
  const readoutCap = readoutBlock.lines[0]?.baseline ?? 0;
  const statusCap = status.lines[0]?.baseline ?? 0;
  const footerBaseline = Math.max(readoutCap, statusCap);
  const footerHeight = readoutBlock.lines.length + status.lines.length > 0 ? Math.max(readoutBlock.height + footerBaseline - readoutCap, status.height + footerBaseline - statusCap) : 0;
  const rule = footerHeight > 0 ? DOTS.rule * u : 0;
  const rows = stack([label.height, 2 * ry, rule, footerHeight], [DOTS.rowGap * u, DOTS.ruleGap * u, DOTS.footerGap * u]);
  const cardHeight = rows.height + (CARD.padTop + CARD.padBottom) * u;
  const centre = input.centerPx;
  const top = centre.y - cardHeight / 2 + CARD.padTop * u;
  const x1 = centre.x - innerWidth / 2;
  const x2 = centre.x + innerWidth / 2;
  const cy = top + rows.tops[1]! + ry;
  const lightSpan = introSpan(ph, 0.5, 1);

  const pieces: Piece[] = [card(ctx, CARD.width, cardHeight)];
  const lights = markLights(value.ratio, DOTS.count, lightSpan, lightSpan.durMs * 0.2);
  for (let index = 0; index < DOTS.count; index++) {
    const cx = x1 + pitch / 2 + index * pitch;
    const appear = introSpan(ph, 0.22 + 0.022 * index, 0.42 + 0.022 * index);
    const lag = (0.16 * (DOTS.count - 1 - index)) / (DOTS.count - 1);
    const exit = { move: shrinkOpaque(), beat: outroSpan(ph, lag, lag + 0.2) };
    const track = moveTrack({ x: cx, y: cy }, { move: popOpaque(0), beat: appear }, exit);
    const light = lights[index];
    if (light) {
      const at = light.startMs;
      const dur = light.durMs;
      track.colour = [[at, ctx.track], [at + dur * 0.5, ctx.accent, "out"]];
      track.sx = [...track.sx!.filter((frame) => frame[0] < at), [at, 1], [at + dur * 0.45, 1.16, "out"], [at + dur, 1, "inOut"], ...track.sx!.filter((frame) => frame[0] >= exit.beat.startMs)];
      track.sy = track.sx;
    }
    pieces.push({ id: `dot:${index}`, kind: "shape", z: Z.mark, fromMs, toMs, track, path: ellipsePath(0, 0, rx, ry), fill: { colour: ctx.track } });
  }
  if (rule > 0) {
    const ruleY = top + rows.tops[2]!;
    pieces.push({
      id: "rule",
      kind: "shape",
      z: Z.track,
      fromMs,
      toMs,
      track: still(fromMs, x1, ruleY),
      clip: growClip({ x1: x1 - 1, y1: ruleY - 1, x2: x2 + 1, y2: ruleY + rule + 1 }, "left", introSpan(ph, 0.35, 0.7), outroSpan(ph, 0.3, 0.55), "inOut"),
      path: rectPath(0, 0, innerWidth, rule),
      fill: { colour: ctx.track },
    });
  }
  const footerTop = top + rows.tops[3]!;
  pieces.push(
    ...textRows(ctx, [{ block: label, id: "label", top: top + rows.tops[0]!, fill: ctx.ink, x1, x2, align: "start" }], TEXT_START),
    ...readoutPieces(ctx, value, readoutBlock, { x: x1, x2, baseline: footerTop + footerBaseline, align: "start" }, ctx.accent, introSpan(ph, 0.42, 0.66), lightSpan, "linear"),
    ...textRows(ctx, [{ block: status, id: "status", top: footerTop + footerBaseline - statusCap, fill: ctx.muted, x1: x1 + reserved, x2, align: "end" }], 0.5),
  );
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "progress-track-label-inside-the-fill": labelInsideTheFill,
  "progress-track-ten-slot-goal": tenSlotGoal,
  "progress-track-chevron-momentum": chevronMomentum,
  "progress-track-hatched-loading-ticket": hatchedLoadingTicket,
  "progress-track-percent-above-the-rail": percentAboveTheRail,
  "progress-track-dot-ladder": dotLadder,
};

export const progressTrackProgram: GraphicProgram = {
  family: "progress-track",
  build: (input) => (VARIANTS[input.variant] ?? labelInsideTheFill)(input),
};
