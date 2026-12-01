import { type Frames, type Measure, type Piece, roundedRectPath, type ShapePiece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import { type Beat, contrastText, type GraphicFace, graphicFace, introSpan, mixColour, moveTrack, outroSpan, type Phases, phases, readableOn, rise, roundedPolygonPath, shrink, type TextAlign, type TextBlock, textBlock, wipeClip } from "../kit";
import { blockLines, centredLines, centreOnRestBox, connector, type DiagramRect, type DiagramWindow, diagramTitle, nodeCard, rectAround } from "../kit/diagram";
import { physicalAlign } from "../kit/diagram-layout";
import { wholeWordBlock } from "../kit/fit";

/**
 * funnel-stages: three narrowing stages with optional values (families-2.md §64). Widths narrow by a
 * fixed ratio, never by the values, which are authored text (no count-up, no computed conversion).
 * Every stage keeps its band or bar when blank, so the funnel stays; a blank value draws nothing, and
 * a value whose stage is blank gets a neutral `#n` caption.
 *
 * - `funnel-stages-stacked-bands`: three trapezoid bands (accent and two tints of it) dropping in top
 *   to bottom, the stage label inside each, its value on a secondary chip on the band's right edge.
 * - `funnel-stages-side-values`: a panel card with a slim outlined funnel on the left that fills band
 *   by band; the values (title font, accent) and stage labels in a column to its right, reached by
 *   leader ticks (secondary).
 * - `funnel-stages-step-bars`: three centred rounded bars of shrinking width opening from their
 *   centres, the values on them in the title font, each label on a chip under its bar, small down
 *   chevrons (secondary) between the stages.
 *
 * Bands, bars, chips and cards are opaque or fade alone (each band lands before the next starts);
 * text fades on its card in its own turn. Every reveal finishes inside the intro, the hold is still.
 * Right-to-left text mirrors the layout.
 *
 * Layout in design units.
 */

export const FUNNEL_STAGES_TIMING = { introMs: 800, outroMs: 320 } as const;

interface Stage {
  /** The label drawn: the stage, `#n` for a value without one, or blank. */
  readonly label: string;
  readonly value: string;
}

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: Measure;
  readonly ph: Phases;
  readonly win: DiagramWindow;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly secondary: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly titleText: string;
  readonly stages: readonly [Stage, Stage, Stage];
  /** Stage i's fill: the accent, then two tints of it towards the panel. */
  readonly fills: readonly [string, string, string];
  readonly rtl: boolean;
  readonly textExit: Beat;
}

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, FUNNEL_STAGES_TIMING);
  const text = (key: string) => fields[key]?.text ?? "";
  const stage = (n: number): Stage => {
    const label = text(`stage${n}`);
    const value = text(`value${n}`).trim() === "" ? "" : text(`value${n}`);
    return { label: label.trim() === "" && value !== "" ? `#${n}` : label, value };
  };
  const stages = [stage(1), stage(2), stage(3)] as const;
  const first = [...stages.map((s) => s.label), text("title")].find((value) => value.trim() !== "" && !value.startsWith("#")) ?? "";
  const probe = textBlock({ text: first, font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  const accent = colours.accent!;
  const panel = colours.panel!;
  return {
    input,
    u: input.u,
    measure: input.measure,
    ph,
    win: { fromMs: ph.fromMs, toMs: ph.toMs },
    panel,
    ink: colours.text!,
    accent,
    secondary: colours.secondary!,
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    titleText: text("title"),
    stages,
    fills: [accent, mixColour(accent, panel, 0.32), mixColour(accent, panel, 0.58)],
    rtl: probe.direction === "rtl",
    textExit: outroSpan(ph, 0, 0.35),
  };
}

const lines = (c: Ctx, id: string, z: number, block: TextBlock, x1: number, x2: number, top: number, align: TextAlign, fill: string, fadeIn: Beat, fadeOut: Beat = c.textExit): Piece[] =>
  blockLines({ id, z, window: c.win, block, x1, x2, top, align: physicalAlign(block, align), fill, fadeIn, fadeOut, language: c.input.language });

const centred = (c: Ctx, id: string, z: number, block: TextBlock, cx: number, cy: number, fill: string, fadeIn: Beat): Piece[] =>
  centredLines({ id, z, window: c.win, block, cx, cy, fill, fadeIn, fadeOut: c.textExit, language: c.input.language });

const titleChip = (c: Ctx, above: number, z: number, cx = 0): Piece[] =>
  diagramTitle({ text: c.titleText, font: c.title, u: c.u, measure: c.measure, window: c.win, z, cx, above, panel: c.panel, ink: c.ink, enter: introSpan(c.ph, 0, 0.3), textIn: introSpan(c.ph, 0.26, 0.46), textOut: c.textExit, exit: outroSpan(c.ph, 0.4, 0.9), language: c.input.language });

const valueBlock = (c: Ctx, text: string, size: number, maxWidth: number): TextBlock => textBlock({ text, font: c.title, sizePx: size * c.u, minSizePx: 0.7 * size * c.u, maxWidth, maxLines: 1 }, c.measure);

// ─── funnel-stages-stacked-bands ───────────────────────────────────────────

/** Band widths at the funnel's top, its band edges and its bottom (fixed ratio), u. */
const BANDS = { widths: [720, 300], gap: 10, minH: 108, padY: 22, padX: 26, chipH: 54, chipPadX: 20, drop: 30 } as const;
const BANDS_Z = { band: 0, text: 2, chip: 3, title: 6 } as const;

function stackedBands(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = BANDS;
  const pieces: Piece[] = [];
  const [top, bottom] = [P.widths[0] * u, P.widths[1] * u];
  // Values first: each chip straddles its band's right edge at mid height.
  const chips = c.stages.map((stage) => (stage.value === "" ? null : valueBlock(c, stage.value, 30, 200 * u)));
  // Labels wrap inside the band, left of the chip; one band height for all three.
  const labelRegion = (index: number, bandTop: number, h: number, H: number) => {
    const widthAt = (y: number) => top + ((bottom - top) * y) / H;
    const narrow = widthAt(bandTop + h) / 2;
    const chip = chips[index];
    const edgeMid = widthAt(bandTop + h / 2) / 2;
    const right = chip ? edgeMid - (chip.width / 2 + P.chipPadX * u) - 16 * u : narrow - P.padX * u;
    return { x1: -narrow + P.padX * u, x2: Math.min(right, narrow - P.padX * u), edgeMid, narrow };
  };
  // A first pass at the minimum height sizes the labels; the bands then take the tallest.
  const draft = (index: number) => labelRegion(index, index * (P.minH + P.gap) * u, P.minH * u, (3 * P.minH + 2 * P.gap) * u);
  const blocks = c.stages.map((stage, index) => {
    const region = draft(index);
    return wholeWordBlock({ text: stage.label, font: c.bodyBold, sizePx: 30 * u, minSizePx: 20 * u, maxWidth: Math.max(60 * u, region.x2 - region.x1), maxLines: 2, lineHeight: 1.1 }, c.measure);
  });
  const h = Math.max(P.minH * u, ...blocks.map((block) => block.height + 2 * P.padY * u));
  const H = 3 * h + 2 * P.gap * u;
  const widthAt = (y: number) => top + ((bottom - top) * y) / H;
  blocks.forEach((block, index) => {
    const y1 = index * (h + P.gap * u);
    const y2 = y1 + h;
    const fill = c.fills[index]!;
    const ink = readableOn(c.ink, fill, 7);
    const points: [number, number][] = [[-widthAt(y1) / 2, y1], [widthAt(y1) / 2, y1], [widthAt(y2) / 2, y2], [-widthAt(y2) / 2, y2]];
    // After the title chip has faded in; each band drops in and has landed opaque before the next one starts over it.
    const at = 0.12 + 0.12 * index;
    pieces.push({ id: `band${index + 1}`, kind: "shape", z: BANDS_Z.band, fromMs: ph.fromMs, toMs: ph.toMs, track: moveTrack({ x: 0, y: 0 }, { move: { ...rise(-P.drop * u), fadeShare: 0.45 }, beat: introSpan(ph, at, at + 0.24) }, { move: shrink(0.96), beat: outroSpan(ph, 0.45 + 0.08 * (2 - index), 0.79 + 0.08 * (2 - index)) }), path: roundedPolygonPath(points, 14 * u), fill: { colour: fill } });
    const region = labelRegion(index, y1, h, H);
    const cx = Math.max(region.x1 + block.width / 2, Math.min(0, region.x2 - block.width / 2));
    pieces.push(...centred(c, `band${index + 1}:text`, BANDS_Z.text, block, cx, (y1 + y2) / 2, ink, introSpan(ph, 0.5 + 0.06 * index, 0.66 + 0.06 * index)));
    const chip = chips[index];
    if (chip) {
      const chipW = chip.width + 2 * P.chipPadX * u;
      const chipH = Math.max(P.chipH * u, chip.height + 22 * u);
      const rect = rectAround(region.edgeMid, (y1 + y2) / 2, chipW, chipH);
      pieces.push(nodeCard({ id: `value${index + 1}`, z: BANDS_Z.chip, window: c.win, rect, radius: chipH / 2, fill: c.secondary, enter: introSpan(ph, 0.5 + 0.07 * index, 0.66 + 0.07 * index), exit: outroSpan(ph, 0.25, 0.55), motion: "pop" }));
      pieces.push(...centred(c, `value${index + 1}:text`, BANDS_Z.chip + 1, chip, region.edgeMid, (y1 + y2) / 2, contrastText(c.secondary), introSpan(ph, 0.66 + 0.07 * index, 0.8 + 0.07 * index)));
    }
  });
  pieces.push(...titleChip(c, 0, BANDS_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

// ─── funnel-stages-side-values ─────────────────────────────────────────────

const SIDE = { top: 190, bottom: 64, pad: 40, colGap: 58, colW: 400, minRow: 104, rowPad: 14, stroke: 4, inset: 9, divider: 6, valueSize: 44, labelSize: 28, lineGap: 10 } as const;
const SIDE_Z = { card: 0, fill: 1, outline: 2, tick: 2, text: 3, title: 6 } as const;

function sideValues(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = SIDE;
  const pieces: Piece[] = [];
  const colW = P.colW * u;
  const rows = c.stages.map((stage) => ({
    value: stage.value === "" ? null : valueBlock(c, stage.value, P.valueSize, colW),
    label: wholeWordBlock({ text: stage.label, font: c.body, sizePx: P.labelSize * u, minSizePx: 20 * u, maxWidth: colW, maxLines: 2, lineHeight: 1.12 }, c.measure),
  }));
  const content = (row: (typeof rows)[number]) => (row.value ? row.value.height + P.lineGap * u : 0) + row.label.height;
  const rowH = Math.max(P.minRow * u, ...rows.map((row) => content(row) + 2 * P.rowPad * u));
  const H = 3 * rowH;
  const [topW, bottomW] = [P.top * u, P.bottom * u];
  const widthAt = (y: number) => topW + ((bottomW - topW) * y) / H;
  const funnelX = 0;
  const colX = topW / 2 + P.colGap * u;
  const textW = Math.max(...rows.map((row) => Math.max(row.value?.width ?? 0, row.label.width)), 120 * u);
  const card: DiagramRect = { x1: -topW / 2 - P.pad * u, y1: -P.pad * u, x2: colX + textW + P.pad * u, y2: H + P.pad * u };
  pieces.push(nodeCard({ id: "card", z: SIDE_Z.card, window: c.win, rect: card, radius: 32 * u, fill: c.panel, enter: introSpan(ph, 0, 0.26), exit: outroSpan(ph, 0.5, 0.95), motion: "rise", riseBy: 20 * u }));
  // The outline, wiping down; the band fills inside it, each wiping down in turn.
  const outlinePoints: [number, number][] = [[funnelX - topW / 2, 0], [funnelX + topW / 2, 0], [funnelX + bottomW / 2, H], [funnelX - bottomW / 2, H]];
  const outlineBox = { x1: -topW / 2 - 6 * u, y1: -6 * u, x2: topW / 2 + 6 * u, y2: H + 6 * u };
  pieces.push({ id: "outline", kind: "shape", z: SIDE_Z.outline, fromMs: ph.fromMs, toMs: ph.toMs, track: { x: [[ph.fromMs, 0]], y: [[ph.fromMs, 0]] }, path: roundedPolygonPath(outlinePoints, 10 * u), stroke: { widthPx: P.stroke * u, colour: c.ink }, clip: wipeClip(outlineBox, "top", introSpan(ph, 0.18, 0.4), outroSpan(ph, 0.4, 0.8)) });
  const inset = P.inset * u;
  rows.forEach((row, index) => {
    const y1 = index * rowH + (index === 0 ? inset : P.divider * u / 2);
    const y2 = (index + 1) * rowH - (index === 2 ? inset : P.divider * u / 2);
    // The fill follows the outline's sides, `inset` inside them.
    const half = (y: number) => widthAt(y) / 2 - inset * 1.1;
    const fill: [number, number][] = [[-half(y1), y1], [half(y1), y1], [half(y2), y2], [-half(y2), y2]];
    const box = { x1: -topW / 2, y1, x2: topW / 2, y2 };
    const at = 0.36 + 0.1 * index;
    pieces.push({ id: `band${index + 1}`, kind: "shape", z: SIDE_Z.fill, fromMs: ph.fromMs, toMs: ph.toMs, track: { x: [[ph.fromMs, 0]], y: [[ph.fromMs, 0]] }, path: roundedPolygonPath(fill, 6 * u), fill: { colour: c.fills[index]! }, clip: wipeClip(box, "top", introSpan(ph, at, at + 0.14), outroSpan(ph, 0.3 + 0.08 * (2 - index), 0.46 + 0.08 * (2 - index))) });
    // The tick from the funnel's edge to the row.
    const mid = (index + 0.5) * rowH;
    pieces.push(...connector({ id: `tick${index + 1}`, z: SIDE_Z.tick, window: c.win, points: [[widthAt(mid) / 2 + 12 * u, mid], [colX - 16 * u, mid]], colour: c.secondary, width: 4 * u, chunks: 3, reveal: introSpan(ph, at + 0.06, at + 0.2), conceal: outroSpan(ph, 0.15, 0.4) }));
    // The value above the label, both starting at the column.
    const top = mid - content(row) / 2;
    const fadeAt = 0.5 + 0.1 * index;
    if (row.value) pieces.push(...lines(c, `value${index + 1}:text`, SIDE_Z.text, row.value, colX, colX + textW, top, "start", c.accent, introSpan(ph, fadeAt, fadeAt + 0.12), outroSpan(ph, 0.17, 0.35)));
    const labelTop = row.value ? top + row.value.height + P.lineGap * u : top;
    pieces.push(...lines(c, `stage${index + 1}:text`, SIDE_Z.text, row.label, colX, colX + textW, labelTop, "start", c.ink, introSpan(ph, fadeAt + 0.12, fadeAt + 0.26), outroSpan(ph, 0, 0.17)));
  });
  pieces.push(...titleChip(c, card.y1, SIDE_Z.title, (card.x1 + card.x2) / 2));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

// ─── funnel-stages-step-bars ───────────────────────────────────────────────

const STEPS = { widths: [700, 520, 360], barH: 92, chipH: 52, chipGap: 10, between: 60, chevW: 38, chevH: 18, line: 7, casing: 5 } as const;
const STEPS_Z = { line: 0, bar: 1, chip: 1, text: 3, title: 6 } as const;

/** A rounded bar opening from its centre over `enter` and closing back to it over `exit`. */
function openingBar(c: Ctx, id: string, rect: DiagramRect, fill: string, enter: Beat, exit: Beat): ShapePiece {
  const cx = (rect.x1 + rect.x2) / 2;
  const width = rect.x2 - rect.x1;
  const height = rect.y2 - rect.y1;
  const still = (value: number): Frames => [[c.ph.fromMs, value]];
  const grow = (to: number): Frames => [
    [enter.startMs, cx],
    [enter.startMs + enter.durMs, to, "inOut"],
    [exit.startMs, to],
    [exit.startMs + exit.durMs, cx, "in"],
  ];
  return {
    id,
    kind: "shape",
    z: STEPS_Z.bar,
    fromMs: c.ph.fromMs,
    toMs: c.ph.toMs,
    track: { x: still(cx), y: still((rect.y1 + rect.y2) / 2) },
    path: roundedRectPath(-width / 2, -height / 2, width, height, height / 2),
    fill: { colour: fill },
    clip: { x1: grow(rect.x1 - 2), y1: still(rect.y1 - 2), x2: grow(rect.x2 + 2), y2: still(rect.y2 + 2) },
  };
}

function stepBars(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = STEPS;
  const pieces: Piece[] = [];
  let y = 0;
  c.stages.forEach((stage, index) => {
    const width = P.widths[index]! * u;
    const bar: DiagramRect = rectAround(0, y + (P.barH * u) / 2, width, P.barH * u);
    const fill = c.fills[index]!;
    const at = 0.16 * index;
    pieces.push(openingBar(c, `bar${index + 1}`, bar, fill, introSpan(ph, at, at + 0.3), outroSpan(ph, 0.4 + 0.08 * (2 - index), 0.74 + 0.08 * (2 - index))));
    const barCy = (bar.y1 + bar.y2) / 2;
    const textIn = introSpan(ph, at + 0.28, at + 0.44);
    // The value on the bar, its label on a chip below; with no value, the label sits on the bar.
    const onBar = stage.value !== "" ? valueBlock(c, stage.value, 44, width - 64 * u) : wholeWordBlock({ text: stage.label, font: c.bodyBold, sizePx: 30 * u, minSizePx: 20 * u, maxWidth: width - 64 * u, maxLines: 1 }, c.measure);
    pieces.push(...centred(c, `bar${index + 1}:text`, STEPS_Z.text, onBar, 0, barCy, contrastText(fill), textIn));
    y = bar.y2;
    if (stage.value !== "" && stage.label.trim() !== "") {
      const label = textBlock({ text: stage.label, font: c.body, sizePx: 26 * u, minSizePx: 20 * u, maxWidth: Math.max(width, 420 * u) - 40 * u, maxLines: 1 }, c.measure);
      const chipH = Math.max(P.chipH * u, label.height + 22 * u);
      const chip = rectAround(0, y + P.chipGap * u + chipH / 2, label.width + 40 * u, chipH);
      pieces.push(nodeCard({ id: `stage${index + 1}`, z: STEPS_Z.chip, window: c.win, rect: chip, radius: chipH / 2, fill: c.panel, enter: introSpan(ph, at + 0.24, at + 0.42), exit: outroSpan(ph, 0.3, 0.6), motion: "pop" }));
      pieces.push(...centred(c, `stage${index + 1}:text`, STEPS_Z.text, label, 0, (chip.y1 + chip.y2) / 2, c.ink, introSpan(ph, at + 0.4, at + 0.56)));
      y = chip.y2;
    }
    if (index < 2) {
      // A small open chevron pointing down, centred in the gap to the next bar.
      const cy = y + (P.between * u) / 2;
      const w = (P.chevW * u) / 2;
      const h = (P.chevH * u) / 2;
      pieces.push(...connector({ id: `chevron${index + 1}`, z: STEPS_Z.line, window: c.win, points: [[-w, cy - h], [0, cy + h], [w, cy - h]], colour: c.secondary, width: P.line * u, casing: P.casing * u, casingColour: c.panel, chunks: 4, reveal: introSpan(ph, at + 0.22, at + 0.34), conceal: outroSpan(ph, 0.15, 0.4) }));
      y += P.between * u;
    }
  });
  pieces.push(...titleChip(c, 0, STEPS_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "funnel-stages-stacked-bands": stackedBands,
  "funnel-stages-side-values": sideValues,
  "funnel-stages-step-bars": stepBars,
};

export const funnelStagesProgram: GraphicProgram = {
  family: "funnel-stages",
  build: (input) => (VARIANTS[input.variant] ?? stackedBands)(input),
};
