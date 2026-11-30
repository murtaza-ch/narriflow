import { ellipsePath, type Frames, type PathCmd, type Piece, roundedRectPath, type ShapePiece, type TextPiece, type Track } from "@narriflow/caption-scene";
import type { ParsedGraphicNumber, ResolvedGraphicField } from "@narriflow/validators";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  actionGlyph,
  type Beat,
  blockTextPiece,
  capsulePath,
  combine,
  contrastRatio,
  contrastText,
  countUp,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  icon,
  introSpan,
  lineAnchor,
  moveTrack,
  mutedText,
  neutralTrack,
  numberText,
  originFor,
  outlineRingPath,
  outroSpan,
  panel,
  panelPath,
  type Phases,
  phases,
  popOpaque,
  restBox,
  reversedPath,
  rise,
  type Step,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  slide,
  softShadow,
  type Tail,
  type TextAlign,
  type TextBlock,
  textBlock,
  wipeClip,
} from "../kit";

/**
 * stat-counter: icon-led counts, a three-metric rail and creator milestones (families.md §20).
 *
 * Every variant counts its main value up (`countUp`, at most 24 text states) and shows the label and
 * context under or beside it. The optional second and third metrics sit in a compact footer under a
 * hairline on the single-count layouts, or become equal peer cells on the Three metrics rail; empty
 * metrics collapse. A metric with a value and no label gets a neutral `#n` caption.
 *
 * Choreography is written in fractions of the intro and outro (`phases`), so a one-second graphic
 * keeps its order. Text fades in disjoint windows (value, then the label column, then the footer; out
 * in reverse), so no two partly transparent texts ever overlap; icons, badges, rays and tags pop by
 * scale at full opacity, so they may cross a card's edge and its shadow.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const TIMING = { introMs: 800, outroMs: 300 } as const;
const SIZE = { value: 132, valueMin: 30, label: 42, labelMin: 30, detail: 34, detailMin: 26, foot: 32, footMin: 22 } as const;
const COLUMN = { labelGap: 16, detailGap: 10, labelLines: 2, detailLines: 2, lineHeight: 1.18 } as const;
const FOOTER = { gap: 28, cellGap: 44, innerGap: 12, rule: 3, dot: 4 } as const;
const MAX_STATES = 24;

/** Intro and outro windows, as fractions of each phase. Text windows never overlap one another. */
const IN = { card: [0, 0.35], icon: [0.1, 0.48], value: [0.26, 0.42], count: [0.26, 0.9], column: [0.46, 0.8], footer: [0.8, 1] } as const;
const OUT = { footer: [0, 0.14], column: [0.14, 0.34], value: [0.34, 0.5], icon: [0.28, 0.55], card: [0.55, 1] } as const;

// ─── Shared context ─────────────────────────────────────────────────────────

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: GraphicBuildInput["measure"];
  readonly ph: Phases;
  readonly centre: { readonly x: number; readonly y: number };
  readonly fromMs: number;
  readonly toMs: number;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  /** Text on an accent plate. */
  readonly onAccent: string;
  /** The accent as text on the panel, or the ink where the accent would not read. */
  readonly accentText: string;
  readonly muted: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
}

function context(input: GraphicBuildInput): Ctx {
  const panelColour = input.colours.panel!;
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  return {
    input,
    u: input.u,
    measure: input.measure,
    ph: phases(input.fromMs, input.toMs, TIMING),
    centre: input.centerPx,
    fromMs: input.fromMs,
    toMs: input.toMs,
    panel: panelColour,
    ink,
    accent,
    onAccent: contrastText(accent),
    accentText: contrastRatio(accent, panelColour) >= 3 ? accent : ink,
    muted: mutedText(ink, panelColour, 0.34),
    title: graphicFace(input.fonts.title ?? "Space Grotesk", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
  };
}

const span = (c: Ctx, window: readonly [number, number]): Beat => introSpan(c.ph, window[0], window[1]);
const outSpan = (c: Ctx, window: readonly [number, number]): Beat => outroSpan(c.ph, window[0], window[1]);
const text = (c: Ctx, key: string): string => c.input.fields[key]?.text ?? "";
const still = (c: Ctx, value: number): Frames => [[c.fromMs, value]];

/** Content leaves: sinks a little while it fades. */
const leave = (c: Ctx, window: readonly [number, number]): Step => ({ move: combine(sink(10 * c.u), fade()), beat: outSpan(c, window) });

// ─── Numbers ────────────────────────────────────────────────────────────────

/** A number field as drawn: four or more integer digits get thousands separators ("120000" reads "120,000"). */
interface Num {
  readonly text: string;
  readonly parsed: ParsedGraphicNumber | null;
}

function readNumber(field: ResolvedGraphicField | undefined): Num {
  const parsed = field?.number ?? null;
  if (!parsed) return { text: field?.text ?? "", parsed: null };
  const grouped = !parsed.grouping && Math.abs(parsed.value) >= 1000 ? { ...parsed, grouping: true } : parsed;
  return { text: numberText(grouped, grouped.value), parsed: grouped };
}

interface MainValue {
  readonly num: Num;
  readonly wrap: (value: string) => string;
  /** The final text: prefix, number, suffix. */
  readonly full: string;
}

function mainValue(c: Ctx): MainValue {
  const num = readNumber(c.input.fields.value);
  const prefix = text(c, "prefix");
  const suffix = text(c, "suffix");
  const wrap = (value: string) => `${prefix}${value}${suffix}`;
  return { num, wrap, full: num.text.trim() === "" ? `${prefix}${suffix}` : wrap(num.text) };
}

const valueBlock = (c: Ctx, full: string, sizeU: number, maxWidth: number, face = c.title): TextBlock =>
  textBlock({ text: full, font: face, sizePx: sizeU * c.u, minSizePx: Math.min(sizeU, SIZE.valueMin) * c.u, maxWidth }, c.input.measure);

interface CountOptions {
  readonly id: string;
  readonly z: number;
  readonly block: TextBlock;
  readonly value: MainValue;
  readonly x: number;
  readonly baseline: number;
  readonly anchor: TextPiece["anchor"];
  readonly enter: Step;
  readonly exit: Step;
  readonly count: Beat;
  readonly fill: string;
  readonly stroke?: TextPiece["stroke"];
  readonly maxStates?: number;
  /** One small scale punch on the final value (about its cap middle). */
  readonly punch?: Beat;
  /** One small hop of the final value. */
  readonly bounce?: Beat;
}

/** The count-up of a value: one text piece per state, sharing one track. A cut value shows as cut (a count would print digits the user did not type). */
function countPieces(c: Ctx, o: CountOptions): TextPiece[] {
  const line = o.block.lines[0];
  if (!line) return [];
  const states = countUp(o.value.num.text, o.block.truncated ? null : o.value.num.parsed, {
    startMs: o.count.startMs,
    durMs: o.count.durMs,
    endMs: c.toMs,
    wrap: o.value.wrap,
    maxStates: o.maxStates ?? MAX_STATES,
  });
  const cap = o.block.font.capHeight * o.block.sizePx;
  const pivot = { x: o.x, y: o.baseline - cap / 2 };
  const track = moveTrack(pivot, o.enter, o.exit);
  const origin = originFor(pivot, { x: o.x, y: o.baseline });
  return states.map((state, index) => {
    const last = index === states.length - 1;
    let pieceTrack: Track = track;
    if (last && o.punch) {
      const p = o.punch;
      const frames: Frames = [[p.startMs, 1], [p.startMs + p.durMs * 0.4, 1.1, "out"], [p.startMs + p.durMs, 1, "inOut"]];
      pieceTrack = { ...track, sx: frames, sy: frames };
    }
    if (last && o.bounce) {
      const b = o.bounce;
      const hop = 12 * c.u;
      const exitY = track.y!.length > 1 ? track.y! : [];
      pieceTrack = { ...pieceTrack, y: [[b.startMs, pivot.y], [b.startMs + b.durMs * 0.4, pivot.y - hop, "out"], [b.startMs + b.durMs, pivot.y, "outBack"], ...exitY] };
    }
    const piece = blockTextPiece(o.block, {
      id: `${o.id}:${index}`,
      z: o.z,
      fromMs: state.fromMs,
      toMs: state.toMs,
      text: last && o.block.truncated ? line.text : state.text,
      fill: o.fill,
      anchor: o.anchor,
      track: pieceTrack,
      origin,
      language: c.input.language,
    });
    return o.stroke ? { ...piece, stroke: o.stroke } : piece;
  });
}

// ─── Text columns ───────────────────────────────────────────────────────────

interface ColumnEntry {
  readonly id: string;
  readonly block: TextBlock;
  readonly fill: string;
  /** Space above this entry when an entry precedes it. */
  readonly gap: number;
}

function columnHeight(entries: readonly ColumnEntry[]): number {
  let height = 0;
  let first = true;
  for (const entry of entries) {
    if (entry.block.lines.length === 0) continue;
    height += (first ? 0 : entry.gap) + entry.block.height;
    first = false;
  }
  return height;
}

/** Label and context blocks for a column `width` wide. */
function labelColumn(c: Ctx, width: number, options: { readonly labelFont?: GraphicFace; readonly labelFill?: string; readonly scale?: number; readonly detailLines?: number } = {}): ColumnEntry[] {
  const k = options.scale ?? 1;
  const measure = c.input.measure;
  const label = textBlock(
    { text: text(c, "label"), font: options.labelFont ?? c.bodyBold, sizePx: SIZE.label * k * c.u, minSizePx: SIZE.labelMin * k * c.u, maxWidth: width, maxLines: COLUMN.labelLines, lineHeight: COLUMN.lineHeight },
    measure,
  );
  const detail = textBlock(
    { text: text(c, "detail"), font: c.body, sizePx: SIZE.detail * k * c.u, minSizePx: SIZE.detailMin * k * c.u, maxWidth: width, maxLines: options.detailLines ?? COLUMN.detailLines, lineHeight: COLUMN.lineHeight },
    measure,
  );
  return [
    { id: "label", block: label, fill: options.labelFill ?? c.ink, gap: COLUMN.labelGap * c.u },
    { id: "detail", block: detail, fill: c.muted, gap: COLUMN.detailGap * c.u },
  ];
}

interface ColumnPlacement {
  readonly x1: number;
  readonly x2: number;
  readonly top: number;
  readonly align: TextAlign;
  readonly z: number;
  readonly enter?: Beat;
  readonly exit?: Step;
}

/** Every line of the column, rising in and fading one after another (their ink boxes may meet). */
function columnPieces(c: Ctx, entries: readonly ColumnEntry[], at: ColumnPlacement): TextPiece[] {
  const lines: { entry: ColumnEntry; index: number; top: number }[] = [];
  let y = at.top;
  let first = true;
  for (const entry of entries) {
    if (entry.block.lines.length === 0) continue;
    if (!first) y += entry.gap;
    for (let index = 0; index < entry.block.lines.length; index++) lines.push({ entry, index, top: y });
    y += entry.block.height;
    first = false;
  }
  const enter = at.enter ?? span(c, IN.column);
  const exit = at.exit ?? leave(c, OUT.column);
  const turns = sequentialFades(enter, exit.beat, lines.length);
  return lines.map(({ entry, index, top }, order) => {
    const line = entry.block.lines[index]!;
    const anchor = lineAnchor(line, at.align, at.x1, at.x2);
    return blockTextPiece(entry.block, {
      id: `${entry.id}:${index}`,
      z: at.z,
      fromMs: c.fromMs,
      toMs: c.toMs,
      text: line.text,
      fill: entry.fill,
      anchor: anchor.anchor,
      track: { ...moveTrack({ x: anchor.x, y: top + line.baseline }, { move: rise(14 * c.u), beat: enter }, exit), o: fadeFrames(turns[order]!.fadeIn, turns[order]!.fadeOut) },
      language: c.input.language,
    });
  });
}

// ─── Footer metrics ─────────────────────────────────────────────────────────

interface FooterCell {
  readonly value: TextBlock;
  readonly label: TextBlock;
  readonly gap: number;
  readonly width: number;
}

interface Footer {
  readonly cells: readonly FooterCell[];
  readonly width: number;
  readonly height: number;
  readonly cap: number;
}

interface Metric {
  readonly value: Num;
  readonly label: string;
}

/** The second and third metrics that hold anything; a value with no label gets a neutral `#n` caption. */
function secondaryMetrics(c: Ctx): Metric[] {
  return [2, 3].flatMap((n) => {
    const label = text(c, `metric${n}Label`).trim();
    const value = readNumber(c.input.fields[`metric${n}Value`]);
    const hasValue = value.text.trim() !== "";
    if (!label && !hasValue) return [];
    return [{ value, label: label || `#${n}` }];
  });
}

function footerLayout(c: Ctx, metrics: readonly Metric[], maxWidth: number): Footer | null {
  if (metrics.length === 0) return null;
  const measure = c.input.measure;
  const size = SIZE.foot * c.u;
  const min = SIZE.footMin * c.u;
  const cellGap = FOOTER.cellGap * c.u;
  const build = (cellMax: number | null): FooterCell[] =>
    metrics.map((metric) => {
      const value = textBlock({ text: metric.value.text, font: c.title, sizePx: size, minSizePx: min, maxWidth: cellMax === null ? maxWidth : cellMax * 0.5 }, measure);
      const gap = value.width > 0 && metric.label ? FOOTER.innerGap * c.u : 0;
      const label = textBlock({ text: metric.label, font: c.body, sizePx: size, minSizePx: min, maxWidth: cellMax === null ? maxWidth : Math.max(1, cellMax - value.width - gap) }, measure);
      return { value, label, gap, width: value.width + gap + label.width };
    });
  const total = (cells: readonly FooterCell[]) => cells.reduce((sum, cell) => sum + cell.width, 0) + cellGap * (cells.length - 1);
  let cells = build(null);
  if (total(cells) > maxWidth) cells = build((maxWidth - cellGap * (cells.length - 1)) / cells.length);
  const cap = c.title.capHeight * size;
  const height = Math.max(...cells.map((cell) => Math.max(cell.value.height, cell.label.height)));
  return { cells, width: total(cells), height, cap };
}

/** Height a footer adds under content: gap, hairline, gap, row. */
const footerBlockHeight = (c: Ctx, footer: Footer | null): number => (footer ? 2 * FOOTER.gap * c.u + FOOTER.rule * c.u + footer.height : 0);

interface FooterPlacement {
  readonly centreX: number;
  readonly top: number;
  readonly z: number;
  readonly valueFill: string;
  readonly labelFill: string;
  /** The hairline above the row, spanning these x. */
  readonly rule?: { readonly x1: number; readonly x2: number; readonly colour: string };
}

/** The footer row (and its hairline when given) whose row's cap top sits at `top` (or under the hairline). */
function footerPieces(c: Ctx, footer: Footer, at: FooterPlacement): Piece[] {
  const pieces: Piece[] = [];
  const enter = span(c, IN.footer);
  const exit = leave(c, OUT.footer);
  let rowTop = at.top;
  if (at.rule) {
    const y = at.top + FOOTER.gap * c.u + (FOOTER.rule * c.u) / 2;
    const thickness = FOOTER.rule * c.u;
    const box = { x1: at.rule.x1, y1: y - thickness, x2: at.rule.x2, y2: y + thickness };
    pieces.push({
      id: "footer:rule",
      kind: "shape",
      z: at.z,
      fromMs: c.fromMs,
      toMs: c.toMs,
      track: { x: still(c, (at.rule.x1 + at.rule.x2) / 2), y: still(c, y) },
      clip: wipeClip(box, "left", introSpan(c.ph, IN.column[0], IN.footer[1]), exit.beat),
      path: roundedRectPath(-(at.rule.x2 - at.rule.x1) / 2, -thickness / 2, at.rule.x2 - at.rule.x1, thickness, thickness / 2),
      fill: { colour: at.rule.colour },
    } satisfies ShapePiece);
    rowTop = y + thickness / 2 + FOOTER.gap * c.u;
  }
  const baseline = rowTop + footer.cap;
  type Item = { kind: "text"; id: string; block: TextBlock; x: number; fill: string } | { kind: "dot"; id: string; x: number };
  const items: Item[] = [];
  let x = at.centreX - footer.width / 2;
  footer.cells.forEach((cell, index) => {
    if (index > 0) {
      items.push({ kind: "dot", id: `footer:dot:${index}`, x: x - (FOOTER.cellGap * c.u) / 2 });
    }
    if (cell.value.lines.length > 0) items.push({ kind: "text", id: `footer:value:${index}`, block: cell.value, x, fill: at.valueFill });
    if (cell.label.lines.length > 0) items.push({ kind: "text", id: `footer:label:${index}`, block: cell.label, x: x + cell.value.width + cell.gap, fill: at.labelFill });
    x += cell.width + FOOTER.cellGap * c.u;
  });
  const turns = sequentialFades(enter, exit.beat, items.length);
  items.forEach((item, order) => {
    const o = fadeFrames(turns[order]!.fadeIn, turns[order]!.fadeOut);
    if (item.kind === "dot") {
      pieces.push({
        id: item.id,
        kind: "shape",
        z: at.z,
        fromMs: c.fromMs,
        toMs: c.toMs,
        track: { ...moveTrack({ x: item.x, y: baseline - footer.cap / 2 }, { move: rise(10 * c.u), beat: enter }, exit), o },
        path: ellipsePath(0, 0, FOOTER.dot * c.u, FOOTER.dot * c.u),
        fill: { colour: at.labelFill },
      });
      return;
    }
    const line = item.block.lines[0]!;
    pieces.push(blockTextPiece(item.block, {
      id: item.id,
      z: at.z,
      fromMs: c.fromMs,
      toMs: c.toMs,
      text: line.text,
      fill: item.fill,
      anchor: "baseline-left",
      track: { ...moveTrack({ x: item.x, y: baseline }, { move: rise(10 * c.u), beat: enter }, exit), o },
      language: c.input.language,
    }));
  });
  return pieces;
}

// ─── Containers and marks ───────────────────────────────────────────────────

/** A card that rises and settles before anything lands on it, and leaves after its content. */
function cardTrack(c: Ctx, centre: { readonly x: number; readonly y: number }): Track {
  return moveTrack(centre, { move: { ...combine(rise(40 * c.u), fadeScale(0.95)), fadeShare: 0.4 }, beat: span(c, IN.card) }, { move: shrink(0.95), beat: outSpan(c, OUT.card) });
}

/** A mark that pops in at full opacity and shrinks away (it may cross a card's edge and shadow). */
function popTrack(c: Ctx, pivot: { readonly x: number; readonly y: number }, window: readonly [number, number] = IN.icon, from = 0): Track {
  return moveTrack(pivot, { move: popOpaque(from), beat: span(c, window) }, { move: shrinkOpaque(), beat: outSpan(c, OUT.icon) });
}

function shape(c: Ctx, id: string, z: number, path: PathCmd[], colour: string, track: Track, extra: Partial<ShapePiece> = {}): ShapePiece {
  return { id, kind: "shape", z, fromMs: c.fromMs, toMs: c.toMs, track, path, fill: { colour }, ...extra };
}

/** An eye on the 24-unit grid scaled to `size`: almond outline with its opening cut out, and a pupil. One path. */
function eyePath(size: number): PathCmd[] {
  const k = size / 24;
  const almond = (w: number, h: number): PathCmd[] => [["M", -w * k, 0], ["C", -w * 0.7 * k, -h * k, w * 0.7 * k, -h * k, w * k, 0], ["C", w * 0.7 * k, h * k, -w * 0.7 * k, h * k, -w * k, 0], ["Z"]];
  return [...almond(11.5, 8.2), ...reversedPath(almond(8.6, 5.4)), ...ellipsePath(0, 0, 3.3 * k, 3.3 * k)];
}

/** A rounded square badge with a play triangle cut out of it. */
function playBadgePath(size: number): PathCmd[] {
  return [...roundedRectPath(-size / 2, -size / 2, size, size, size * 0.26), ...reversedPath(actionGlyph("play", size * 0.62).map((command): PathCmd => (command[0] === "Z" ? command : command[0] === "C" ? command : [command[0], command[1] + size * 0.03, command[2]])))];
}

/** Three dots in a row, `size` wide. */
function dotsPath(size: number): PathCmd[] {
  const r = size * 0.11;
  return [-1, 0, 1].flatMap((i) => ellipsePath(i * size * 0.32, 0, r, r));
}

/**
 * Eight short rays around a rounded rectangle `halfW` × `halfH` (corner `radius`) centred on (0, 0): one
 * off each edge's middle and one off each corner at 45°, each starting `margin` clear of the outline.
 * Each path is local to the ray's middle, so it pops about itself.
 */
function raysAroundRect(halfW: number, halfH: number, radius: number, margin: number, length: number, width: number): { path: PathCmd[]; angle: number; at: { x: number; y: number } }[] {
  const d = Math.SQRT1_2;
  const starts: { x: number; y: number; dx: number; dy: number }[] = [
    { x: 0, y: -halfH, dx: 0, dy: -1 },
    { x: halfW - radius + radius * d, y: -(halfH - radius + radius * d), dx: d, dy: -d },
    { x: halfW, y: 0, dx: 1, dy: 0 },
    { x: halfW - radius + radius * d, y: halfH - radius + radius * d, dx: d, dy: d },
    { x: 0, y: halfH, dx: 0, dy: 1 },
    { x: -(halfW - radius + radius * d), y: halfH - radius + radius * d, dx: -d, dy: d },
    { x: -halfW, y: 0, dx: -1, dy: 0 },
    { x: -(halfW - radius + radius * d), y: -(halfH - radius + radius * d), dx: -d, dy: -d },
  ];
  return starts.map((start) => {
    const x1 = start.x + start.dx * margin;
    const y1 = start.y + start.dy * margin;
    const x2 = x1 + start.dx * length;
    const y2 = y1 + start.dy * length;
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    return { path: capsulePath(x1 - mx, y1 - my, x2 - mx, y2 - my, width), angle: Math.atan2(start.dy, start.dx), at: { x: mx, y: my } };
  });
}

// ─── Icon card: an icon beside a left-aligned value column ──────────────────

interface IconCardSpec {
  /** Widest the card grows; it hugs narrower content. */
  readonly width: number;
  readonly radius: number;
  readonly padX: number;
  readonly padY: number;
  /** From the card's left edge: the icon's centre and the column's start. */
  readonly iconX: number;
  readonly columnX: number;
  readonly iconSize: number;
  readonly valueSize: number;
  /** Centre the icon on the value row, or on the whole column. */
  readonly iconAlign: "value" | "column";
  /** The card's motion: rise and settle, or slide out from behind the icon. */
  readonly motion: "rise" | "slide";
  readonly icon: (c: Ctx, at: IconCardFrame) => Piece[];
  /** Extra pieces once the value is placed (sparkles, a check). */
  readonly extra?: (c: Ctx, at: IconCardFrame) => Piece[];
  readonly punch?: boolean;
}

interface IconCardFrame {
  readonly cardLeft: number;
  readonly cardTop: number;
  readonly cardWidth: number;
  readonly cardHeight: number;
  readonly icon: { readonly x: number; readonly y: number };
  readonly valueBaseline: number;
  readonly valueCap: number;
  readonly valueX: number;
  readonly valueWidth: number;
}

/** Narrowest an icon card hugs its content. */
const ICON_CARD_MIN = 470;

const Z = { back: 0, card: 1, rule: 2, mark: 3, text: 4, markTop: 5, top: 6 } as const;

function iconCard(input: GraphicBuildInput, spec: IconCardSpec): GraphicBuildResult {
  const c = context(input);
  const { u, centre } = c;
  const maxColumn = (spec.width - spec.columnX - spec.padX) * u;
  const value = mainValue(c);
  const vBlock = valueBlock(c, value.full, spec.valueSize, maxColumn);
  const entries = labelColumn(c, maxColumn);
  const metrics = secondaryMetrics(c);
  const footerProbe = footerLayout(c, metrics, (spec.width - 2 * spec.padX) * u);
  // The card hugs its content (a chip, not a fixed slab), between ICON_CARD_MIN and the spec's width.
  const contentWidth = Math.max(vBlock.width, ...entries.map((entry) => entry.block.width));
  const width = Math.min(spec.width * u, Math.max(ICON_CARD_MIN * u, (spec.columnX + spec.padX) * u + contentWidth, (footerProbe?.width ?? 0) + 2 * spec.padX * u));
  const columnWidth = width - (spec.columnX + spec.padX) * u;
  const valueCap = vBlock.lines.length > 0 ? c.title.capHeight * vBlock.sizePx : 0;
  const valueRow = vBlock.lines.length > 0 ? valueCap + 0.12 * vBlock.sizePx : 0;
  const rest = columnHeight(entries);
  const colHeight = valueRow + (valueRow > 0 && rest > 0 ? COLUMN.labelGap * u : 0) + rest;
  const iconSize = spec.iconSize * u;
  // An icon on the card stands as tall as the content; one hung on the card's edge reaches past it.
  const contentHeight = Math.max(colHeight, iconSize * (spec.iconX > 0 ? 1 : 0.7));
  const footer = footerLayout(c, metrics, width - 2 * spec.padX * u);
  const height = 2 * spec.padY * u + contentHeight + footerBlockHeight(c, footer);
  const top = centre.y - height / 2;
  // An icon hung over the card's left edge: card and icon are centred together.
  const overhang = Math.max(0, iconSize / 2 - spec.iconX * u);
  const left = centre.x - width / 2 + overhang / 2;
  const contentTop = top + spec.padY * u;
  const colTop = contentTop + (contentHeight - colHeight) / 2;
  const valueBaseline = colTop + valueCap;
  const iconY = spec.iconAlign === "value" && valueRow > 0 ? colTop + valueCap / 2 : contentTop + contentHeight / 2;
  const frame: IconCardFrame = {
    cardLeft: left,
    cardTop: top,
    cardWidth: width,
    cardHeight: height,
    icon: { x: left + spec.iconX * u, y: iconY },
    valueBaseline,
    valueCap,
    valueX: left + spec.columnX * u,
    valueWidth: vBlock.width,
  };

  const pieces: Piece[] = [];
  const cardCentre = { x: left + width / 2, y: centre.y };
  if (spec.motion === "rise") {
    pieces.push(panel({ id: "card", z: Z.card, fromMs: c.fromMs, toMs: c.toMs, width, height, radius: spec.radius * u, fill: c.panel, shadow: softShadow(u), track: cardTrack(c, cardCentre) }));
  } else {
    // Slides out from behind the icon, masked at the icon's centre, at full opacity; once out, an unmasked twin
    // with the card's shadow takes over (a masked piece is no cover for the text that lands on it).
    const out = span(c, [0.16, 0.46]);
    const landMs = out.startMs + out.durMs;
    const exit = outSpan(c, OUT.card);
    const maskX = frame.icon.x;
    const hiddenDx = -(cardCentre.x + width / 2 - maskX) - 2 * u;
    pieces.push({
      ...panel({ id: "card:slide", z: Z.card, fromMs: out.startMs, toMs: landMs, width, height, radius: spec.radius * u, fill: c.panel, track: { x: [[out.startMs, cardCentre.x + hiddenDx], [landMs, cardCentre.x, "outQuint"]], y: still(c, centre.y) } }),
      clip: { x1: still(c, maskX), y1: still(c, top - 4 * u), x2: still(c, cardCentre.x + width), y2: still(c, top + height + 4 * u) },
    });
    pieces.push(panel({
      id: "card",
      z: Z.card,
      fromMs: landMs,
      toMs: c.toMs,
      width,
      height,
      radius: spec.radius * u,
      fill: c.panel,
      shadow: softShadow(u),
      track: moveTrack(cardCentre, null, { move: shrink(0.95), beat: exit }),
    }));
  }
  pieces.push(...spec.icon(c, frame));

  if (vBlock.lines.length > 0) {
    pieces.push(...countPieces(c, {
      id: "value",
      z: Z.text,
      block: vBlock,
      value,
      x: frame.valueX,
      baseline: valueBaseline,
      anchor: "baseline-left",
      enter: { move: rise(20 * u), beat: span(c, IN.value) },
      exit: leave(c, OUT.value),
      count: span(c, IN.count),
      fill: c.ink,
      ...(spec.punch ? { punch: introSpan(c.ph, 0.88, 1) } : {}),
    }));
  }
  const labelTop = colTop + valueRow + (valueRow > 0 ? COLUMN.labelGap * u : 0);
  pieces.push(...columnPieces(c, entries, { x1: frame.valueX, x2: frame.valueX + columnWidth, top: labelTop, align: "start", z: Z.text }));
  if (spec.extra) pieces.push(...spec.extra(c, frame));
  if (footer) {
    pieces.push(...footerPieces(c, footer, {
      centreX: cardCentre.x,
      top: contentTop + contentHeight,
      z: Z.rule,
      valueFill: c.ink,
      labelFill: c.muted,
      rule: { x1: left + spec.padX * u, x2: left + width - spec.padX * u, colour: neutralTrack(c.panel, c.ink, 0.12) },
    }));
  }
  return { pieces, box: restBox(pieces, input.measure, c.ph, centre) };
}

// ─── stat-counter-heart-tally ──────────────────────────────────────────────

/** A heart pops beside the count in a rounded chip; the count advances before the context rises. */
const heartTally = (input: GraphicBuildInput) =>
  iconCard(input, {
    width: 820,
    radius: 56,
    padX: 56,
    padY: 50,
    iconX: 56 + 52,
    columnX: 56 + 104 + 36,
    iconSize: 104,
    valueSize: 120,
    iconAlign: "value",
    motion: "rise",
    icon: (c, at) => [shape(c, "heart", Z.mark, icon("heart", 104 * c.u).body, c.accent, popTrack(c, at.icon))],
  });

// ─── stat-counter-share-burst ──────────────────────────────────────────────

/** A share-arrow disc overlaps the counter panel's left edge; the arrow leans forward once as the count rises. */
const shareBurst = (input: GraphicBuildInput) =>
  iconCard(input, {
    width: 800,
    radius: 36,
    padX: 56,
    padY: 54,
    iconX: 0,
    columnX: 84 + 40,
    iconSize: 168,
    valueSize: 124,
    iconAlign: "column",
    motion: "rise",
    icon: (c, at) => {
      const r = 84 * c.u;
      const disc = shape(c, "disc", Z.mark, ellipsePath(0, 0, r, r), c.accent, popTrack(c, at.icon, [0.12, 0.5]));
      const lean = introSpan(c.ph, 0.5, 0.9);
      const glyph = shape(c, "arrow", Z.markTop, icon("share", 96 * c.u).body, c.onAccent, {
        ...popTrack(c, at.icon, [0.22, 0.56]),
        rz: [[lean.startMs, 0], [lean.startMs + lean.durMs * 0.45, -14, "out"], [lean.startMs + lean.durMs, 0, "outBack"]],
      });
      return [disc, glyph];
    },
  });

// ─── stat-counter-audience-milestone ───────────────────────────────────────

/** A play badge lands beside a large milestone, tilted, and levels as the label rises under the count. */
const audienceMilestone = (input: GraphicBuildInput) =>
  iconCard(input, {
    width: 820,
    radius: 40,
    padX: 56,
    padY: 58,
    iconX: 56 + 70,
    columnX: 56 + 140 + 40,
    iconSize: 140,
    valueSize: 140,
    iconAlign: "column",
    motion: "rise",
    icon: (c, at) => {
      const land = span(c, [0.15, 0.45]);
      const level = span(c, [0.78, 1]);
      // It fades in only over the settled, opaque card (the drop starts inside it), before the value's text
      // arrives; it leaves by scale at full opacity.
      const base = moveTrack(at.icon, { move: { pose: { dy: -34 * c.u, scale: 0.7 }, ease: "outBack", fadeShare: 0.3 }, beat: land }, { move: shrinkOpaque(), beat: outSpan(c, OUT.icon) });
      return [shape(c, "badge", Z.mark, playBadgePath(140 * c.u), c.accent, { ...base, rz: [[land.startMs, -16], [land.startMs + land.durMs, -9, "out"], [level.startMs, -9], [level.startMs + level.durMs, 0, "outBack"]] })];
    },
  });

// ─── stat-counter-shooting-star-count ──────────────────────────────────────

/** A star travels a short diagonal and lands beside the count; small stars spread once and vanish. */
const shootingStarCount = (input: GraphicBuildInput) =>
  iconCard(input, {
    width: 820,
    radius: 40,
    padX: 56,
    padY: 54,
    iconX: 56 + 56,
    columnX: 56 + 112 + 36,
    iconSize: 112,
    valueSize: 120,
    iconAlign: "value",
    motion: "rise",
    icon: (c, at) => {
      const travel = span(c, [0.14, 0.56]);
      const end = travel.startMs + travel.durMs;
      const from = { x: at.icon.x - 150 * c.u, y: at.icon.y - 120 * c.u };
      const exit = outSpan(c, OUT.icon);
      const star = shape(c, "star", Z.mark, icon("star", 116 * c.u).body, c.accent, {
        x: [[travel.startMs, from.x], [end, at.icon.x, "outQuint"]],
        y: [[travel.startMs, from.y], [end, at.icon.y, "outQuint"]],
        sx: [[travel.startMs, 0], [travel.startMs + travel.durMs * 0.35, 0.7, "out"], [end, 1, "outBack"], [exit.startMs, 1], [exit.startMs + exit.durMs, 0, "in"]],
        sy: [[travel.startMs, 0], [travel.startMs + travel.durMs * 0.35, 0.7, "out"], [end, 1, "outBack"], [exit.startMs, 1], [exit.startMs + exit.durMs, 0, "in"]],
        rz: [[travel.startMs, -72], [end, 0, "outQuint"]],
      });
      // Small stars burst from the landing point and shrink away before the hold.
      const burst = introSpan(c.ph, 0.5, 1);
      const sparks = [-150, -80, 40, 120].map((deg, index) => {
        const a = (deg * Math.PI) / 180;
        const reach = (index % 2 === 0 ? 92 : 76) * c.u;
        const size = (index % 2 === 0 ? 30 : 24) * c.u;
        const to = { x: at.icon.x + Math.cos(a) * reach, y: at.icon.y + Math.sin(a) * reach };
        const b0 = burst.startMs;
        const b1 = burst.startMs + burst.durMs;
        const scale: Frames = [[b0, 0], [b0 + burst.durMs * 0.35, 1, "outBack"], [b1, 0, "in"]];
        return shape(c, `spark:${index}`, Z.mark, icon("star", size).body, c.accent, {
          x: [[b0, at.icon.x], [b1, to.x, "out"]],
          y: [[b0, at.icon.y], [b1, to.y, "out"]],
          sx: scale,
          sy: scale,
        }, { fromMs: b0, toMs: b1 });
      });
      return [star, ...sparks];
    },
  });

// ─── stat-counter-conversation-count ───────────────────────────────────────

/** A speech balloon pops first, then the number tab slides out from behind it while the count advances. */
const conversationCount = (input: GraphicBuildInput) =>
  iconCard(input, {
    width: 780,
    radius: 32,
    padX: 52,
    padY: 50,
    iconX: 0,
    columnX: 96 + 36,
    iconSize: 176,
    valueSize: 124,
    iconAlign: "column",
    motion: "slide",
    icon: (c, at) => {
      const w = 192 * c.u;
      const h = 156 * c.u;
      const tail: Tail = { side: "bottom-left", inset: 30 * c.u, width: 40 * c.u, height: 30 * c.u };
      const pivot = { x: at.icon.x, y: at.icon.y };
      const balloon = shape(c, "balloon", Z.mark + 2, panelPath(w, h, 56 * c.u, tail), c.accent, popTrack(c, pivot, [0, 0.3]));
      const dots = shape(c, "balloon:dots", Z.markTop + 2, dotsPath(96 * c.u), c.onAccent, popTrack(c, pivot, [0.14, 0.4]));
      return [balloon, dots];
    },
  });

// ─── stat-counter-seen-by ──────────────────────────────────────────────────

const RAIL = { width: 860, padX: 40, padY: 36, disc: 132, gap: 34, valueSize: 120, minColumn: 220, underline: 10, radius: 40 } as const;

/** An eye opens in a disc beside a narrow count rail; the rail's underline draws before the value counts up. */
function seenBy(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, centre } = c;
  const width = RAIL.width * u;
  const inner = (RAIL.width - 2 * RAIL.padX - RAIL.disc - RAIL.gap) * u;
  const value = mainValue(c);
  const hasColumn = text(c, "label").trim() !== "" || text(c, "detail").trim() !== "";
  const vBlock = valueBlock(c, value.full, RAIL.valueSize, hasColumn ? inner - RAIL.minColumn * u - RAIL.gap * u : inner);
  const columnWidth = Math.max(1, inner - (vBlock.width > 0 ? vBlock.width + RAIL.gap * u : 0));
  const entries = labelColumn(c, columnWidth, { scale: 0.9, detailLines: 1 });
  const valueCap = vBlock.lines.length > 0 ? c.title.capHeight * vBlock.sizePx : 0;
  const colHeight = columnHeight(entries);
  const rowHeight = Math.max(RAIL.disc * u, valueCap + 0.2 * vBlock.sizePx, colHeight);
  const footer = footerLayout(c, secondaryMetrics(c), width - 2 * RAIL.padX * u);
  const underlineSpace = (RAIL.underline + 14) * u;
  const height = 2 * RAIL.padY * u + rowHeight + footerBlockHeight(c, footer) + underlineSpace;
  const top = centre.y - height / 2;
  const left = centre.x - width / 2;
  const rowMid = top + RAIL.padY * u + rowHeight / 2;
  const disc = { x: left + RAIL.padX * u + (RAIL.disc / 2) * u, y: rowMid };
  const valueX = left + (RAIL.padX + RAIL.disc + RAIL.gap) * u;
  const pieces: Piece[] = [];
  pieces.push(panel({ id: "rail", z: Z.card, fromMs: c.fromMs, toMs: c.toMs, width, height, radius: RAIL.radius * u, fill: c.panel, shadow: softShadow(u), track: cardTrack(c, centre) }));

  // The disc pops; the eye inside opens by its height.
  pieces.push(shape(c, "disc", Z.mark, ellipsePath(0, 0, (RAIL.disc / 2) * u, (RAIL.disc / 2) * u), c.accent, popTrack(c, disc, [0.1, 0.42])));
  const open = span(c, [0.3, 0.6]);
  const eyeExit = outSpan(c, OUT.icon);
  pieces.push(shape(c, "eye", Z.markTop, eyePath(84 * u), c.onAccent, {
    x: still(c, disc.x),
    y: still(c, disc.y),
    sx: [[open.startMs, 1], [eyeExit.startMs, 1], [eyeExit.startMs + eyeExit.durMs, 0, "in"]],
    sy: [[open.startMs, 0], [open.startMs + open.durMs, 1, "outBack"], [eyeExit.startMs, 1], [eyeExit.startMs + eyeExit.durMs, 0, "in"]],
  }, { fromMs: open.startMs }));

  // The underline along the rail's bottom, drawn left to right.
  const ulY = top + height - RAIL.padY * u * 0.6 - (RAIL.underline / 2) * u - (footer ? 0 : 0);
  const ulX1 = left + RAIL.padX * u;
  const ulX2 = left + width - RAIL.padX * u;
  const thick = RAIL.underline * u;
  pieces.push(shape(c, "underline", Z.rule, roundedRectPath(-(ulX2 - ulX1) / 2, -thick / 2, ulX2 - ulX1, thick, thick / 2), c.accent, { x: still(c, (ulX1 + ulX2) / 2), y: still(c, ulY) }, {
    clip: wipeClip({ x1: ulX1 - thick, y1: ulY - thick, x2: ulX2 + thick, y2: ulY + thick }, "left", span(c, [0.2, 0.55]), outSpan(c, OUT.icon)),
  }));

  if (vBlock.lines.length > 0) {
    pieces.push(...countPieces(c, {
      id: "value",
      z: Z.text,
      block: vBlock,
      value,
      x: valueX,
      baseline: rowMid + valueCap / 2,
      anchor: "baseline-left",
      enter: { move: rise(18 * u), beat: span(c, [0.44, 0.58]) },
      exit: leave(c, OUT.value),
      count: span(c, [0.44, 0.96]),
      fill: c.ink,
    }));
  }
  const colX = valueX + (vBlock.width > 0 ? vBlock.width + RAIL.gap * u : 0);
  // Column text waits for the count to start, then fades in turn.
  pieces.push(...columnPieces(c, entries, { x1: colX, x2: colX + columnWidth, top: rowMid - colHeight / 2, align: "start", z: Z.text, enter: span(c, [0.62, 0.86]) }));
  if (footer) {
    pieces.push(...footerPieces(c, footer, {
      centreX: centre.x,
      top: top + RAIL.padY * u + rowHeight,
      z: Z.rule,
      valueFill: c.ink,
      labelFill: c.muted,
      rule: { x1: left + RAIL.padX * u, x2: left + width - RAIL.padX * u, colour: neutralTrack(c.panel, c.ink, 0.12) },
    }));
  }
  return { pieces, box: restBox(pieces, input.measure, c.ph, centre) };
}

// ─── stat-counter-live-audience-tab ────────────────────────────────────────

const LIVE = { tabHeight: 96, tabPadX: 30, dot: 11, dotGap: 14, size: 40, tuck: 28, boxPadX: 44, boxPadY: 40, eye: 64, eyeGap: 22, valueSize: 108, minBox: 420, maxWidth: 880, radius: 32 } as const;

/** A LIVE tab slides in, then the viewer box beside it widens; the count updates inside the stationary box. */
function liveAudienceTab(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, centre, measure } = c;
  const liveBlock = textBlock({ text: "LIVE", font: c.bodyBold, sizePx: LIVE.size * u, maxWidth: 400 * u, letterSpacingEm: 0.08 }, measure);
  const tabWidth = (2 * LIVE.tabPadX + 2 * LIVE.dot + LIVE.dotGap) * u + liveBlock.width + LIVE.tuck * u;
  const tabHeight = LIVE.tabHeight * u;
  const boxMaxInner = (LIVE.maxWidth - 2 * LIVE.boxPadX) * u - tabWidth + LIVE.tuck * u;
  const value = mainValue(c);
  const vBlock = valueBlock(c, value.full, LIVE.valueSize, boxMaxInner - (LIVE.eye + LIVE.eyeGap) * u);
  const metrics = secondaryMetrics(c);
  // The box is as wide as its widest row (fixed while the count runs).
  const probe = labelColumn(c, boxMaxInner, { scale: 0.9 });
  const footerProbe = footerLayout(c, metrics, boxMaxInner);
  const valueRowWidth = (LIVE.eye + LIVE.eyeGap) * u + vBlock.width;
  const innerWidth = Math.min(boxMaxInner, Math.max((LIVE.minBox - 2 * LIVE.boxPadX) * u, valueRowWidth, ...probe.map((entry) => entry.block.width), footerProbe?.width ?? 0));
  const entries = labelColumn(c, innerWidth, { scale: 0.9 });
  const footer = footerLayout(c, metrics, innerWidth);
  const boxWidth = innerWidth + 2 * LIVE.boxPadX * u;
  const valueCap = vBlock.lines.length > 0 ? c.title.capHeight * vBlock.sizePx : 0;
  const valueRow = Math.max(LIVE.eye * u, valueCap + 0.14 * vBlock.sizePx);
  const rest = columnHeight(entries);
  const contentHeight = valueRow + (rest > 0 ? COLUMN.labelGap * u + rest : 0);
  const boxHeight = Math.max(tabHeight + 24 * u, 2 * LIVE.boxPadY * u + contentHeight + footerBlockHeight(c, footer));
  const total = tabWidth - LIVE.tuck * u + boxWidth;
  const left = centre.x - total / 2;
  const boxLeft = left + tabWidth - LIVE.tuck * u;
  const boxCentre = { x: boxLeft + boxWidth / 2, y: centre.y };
  const top = centre.y - boxHeight / 2;
  const contentTop = top + LIVE.boxPadY * u;
  const tabCentre = { x: left + tabWidth / 2, y: contentTop + valueRow / 2 };
  const pieces: Piece[] = [];

  // The tab: slides in alone, fully opaque before the box's shadow reaches it; leaves last.
  pieces.push(panel({
    id: "tab",
    z: Z.back,
    fromMs: c.fromMs,
    toMs: c.toMs,
    width: tabWidth,
    height: tabHeight,
    radius: tabHeight / 2,
    fill: c.accent,
    track: moveTrack(tabCentre, { move: slide(-60 * u, 0), beat: span(c, [0, 0.3]) }, { move: combine(sink(0), fade(), slide(-40 * u, 0)), beat: outSpan(c, [0.8, 1]) }),
  }));
  const dotX = left + (LIVE.tabPadX + LIVE.dot) * u;
  pieces.push(shape(c, "tab:dot", Z.mark, ellipsePath(0, 0, LIVE.dot * u, LIVE.dot * u), c.onAccent, moveTrack({ x: dotX, y: tabCentre.y }, { move: popOpaque(), beat: span(c, [0.3, 0.55]) }, { move: shrinkOpaque(), beat: outSpan(c, [0.72, 0.8]) })));
  const liveLine = liveBlock.lines[0]!;
  pieces.push(blockTextPiece(liveBlock, {
    id: "tab:live",
    z: Z.text,
    fromMs: c.fromMs,
    toMs: c.toMs,
    text: liveLine.text,
    fill: c.onAccent,
    anchor: "baseline-left",
    track: moveTrack({ x: dotX + (LIVE.dot + LIVE.dotGap) * u, y: tabCentre.y + (c.bodyBold.capHeight * liveBlock.sizePx) / 2 }, { move: fade(), beat: span(c, [0.16, 0.3]) }, leave(c, [0.72, 0.8])),
    language: c.input.language,
  }));

  // The box widens from its left edge at full opacity (its shadow lands on the opaque tab).
  const grow = span(c, [0.3, 0.58]);
  const collapse = outSpan(c, [0.5, 0.72]);
  const pivot = { x: boxLeft, y: boxCentre.y };
  pieces.push(panel({
    id: "box",
    z: Z.card,
    fromMs: c.fromMs,
    toMs: c.toMs,
    width: boxWidth,
    height: boxHeight,
    radius: LIVE.radius * u,
    fill: c.panel,
    shadow: softShadow(u),
    origin: originFor(pivot, boxCentre),
    track: { x: still(c, pivot.x), y: still(c, pivot.y), sx: [[grow.startMs, 0], [grow.startMs + grow.durMs, 1, "outQuint"], [collapse.startMs, 1], [collapse.startMs + collapse.durMs, 0, "in"]] },
  }));
  const innerLeft = boxLeft + LIVE.boxPadX * u;
  const rowMid = contentTop + valueRow / 2;
  pieces.push(shape(c, "eye", Z.mark, eyePath(LIVE.eye * u), c.accentText, popTrack(c, { x: innerLeft + (LIVE.eye / 2) * u, y: rowMid }, [0.5, 0.76])));
  if (vBlock.lines.length > 0) {
    pieces.push(...countPieces(c, {
      id: "value",
      z: Z.text,
      block: vBlock,
      value,
      x: innerLeft + (LIVE.eye + LIVE.eyeGap) * u,
      baseline: rowMid + valueCap / 2,
      anchor: "baseline-left",
      enter: { move: fade(), beat: span(c, [0.52, 0.64]) },
      exit: leave(c, OUT.value),
      count: span(c, [0.52, 1]),
      fill: c.ink,
    }));
  }
  pieces.push(...columnPieces(c, entries, { x1: innerLeft, x2: innerLeft + innerWidth, top: contentTop + valueRow + COLUMN.labelGap * u, align: "start", z: Z.text, enter: span(c, [0.66, 0.9]) }));
  if (footer) {
    pieces.push(...footerPieces(c, footer, {
      centreX: innerLeft + innerWidth / 2,
      top: contentTop + contentHeight,
      z: Z.rule,
      valueFill: c.ink,
      labelFill: c.muted,
      rule: { x1: innerLeft, x2: innerLeft + innerWidth, colour: neutralTrack(c.panel, c.ink, 0.12) },
    }));
  }
  return { pieces, box: restBox(pieces, input.measure, c.ph, centre) };
}

// ─── Centred card: million reached, follower balloon ───────────────────────

interface CentredSpec {
  readonly width: number;
  readonly radius: number;
  readonly padX: number;
  readonly padTop: number;
  readonly padBottom: number;
  readonly valueSize: number;
  readonly tail?: (u: number) => Tail;
  /** A badge after the value (a check), its diameter, design units. */
  readonly badge?: number;
  readonly decorate: (c: Ctx, frame: CentredFrame) => Piece[];
  readonly cardMotion: (c: Ctx, frame: CentredFrame) => { readonly track: Track; readonly pivot: { readonly x: number; readonly y: number } };
  readonly punch?: boolean;
}

interface CentredFrame {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly centre: { readonly x: number; readonly y: number };
  readonly valueRight: number;
  readonly valueBaseline: number;
  readonly valueCap: number;
}

function centredCard(input: GraphicBuildInput, spec: CentredSpec): GraphicBuildResult {
  const c = context(input);
  const { u } = c;
  const width = spec.width * u;
  const inner = (spec.width - 2 * spec.padX) * u;
  const badge = spec.badge ? spec.badge * u : 0;
  const badgeGap = badge > 0 ? 22 * u : 0;
  const value = mainValue(c);
  const vBlock = valueBlock(c, value.full, spec.valueSize, inner - badge - badgeGap);
  const entries = labelColumn(c, inner, { labelFont: c.bodyBold });
  const valueCap = vBlock.lines.length > 0 ? c.title.capHeight * vBlock.sizePx : 0;
  const valueRow = vBlock.lines.length > 0 ? valueCap + 0.14 * vBlock.sizePx : 0;
  const rest = columnHeight(entries);
  const contentHeight = valueRow + (valueRow > 0 && rest > 0 ? (COLUMN.labelGap + 8) * u : 0) + rest;
  const footer = footerLayout(c, secondaryMetrics(c), inner);
  const tail = spec.tail?.(u);
  const height = (spec.padTop + spec.padBottom) * u + contentHeight + footerBlockHeight(c, footer);
  // A tail hangs below the card: centre card and tail together.
  const centre = { x: c.centre.x, y: c.centre.y - (tail ? tail.height / 2 : 0) };
  const top = centre.y - height / 2;
  const left = centre.x - width / 2;
  const contentTop = top + spec.padTop * u;
  const rowWidth = vBlock.width + (badge > 0 && vBlock.width > 0 ? badgeGap + badge : 0);
  const valueLeft = centre.x - rowWidth / 2;
  const frame: CentredFrame = { left, top, width, height, centre, valueRight: valueLeft + vBlock.width, valueBaseline: contentTop + valueCap, valueCap };
  const motion = spec.cardMotion(c, frame);
  const pieces: Piece[] = [];
  pieces.push({ ...panel({ id: "card", z: Z.card, fromMs: c.fromMs, toMs: c.toMs, width, height, radius: spec.radius * u, fill: c.panel, shadow: softShadow(u), track: motion.track, origin: originFor(motion.pivot, centre), ...(tail ? { tail } : {}) }) });
  pieces.push(...spec.decorate(c, frame));
  if (vBlock.lines.length > 0) {
    pieces.push(...countPieces(c, {
      id: "value",
      z: Z.text,
      block: vBlock,
      value,
      x: valueLeft,
      baseline: frame.valueBaseline,
      anchor: "baseline-left",
      enter: { move: rise(20 * u), beat: span(c, IN.value) },
      exit: leave(c, OUT.value),
      count: span(c, [0.26, 0.8]),
      fill: c.ink,
      ...(spec.punch ? { punch: introSpan(c.ph, 0.8, 1) } : {}),
    }));
  }
  const labelTop = contentTop + valueRow + (valueRow > 0 ? (COLUMN.labelGap + 8) * u : 0);
  pieces.push(...columnPieces(c, entries, { x1: centre.x - inner / 2, x2: centre.x + inner / 2, top: labelTop, align: "center", z: Z.text }));
  if (footer) {
    pieces.push(...footerPieces(c, footer, {
      centreX: centre.x,
      top: contentTop + contentHeight,
      z: Z.rule,
      valueFill: c.ink,
      labelFill: c.muted,
      rule: { x1: centre.x - inner / 2, x2: centre.x + inner / 2, colour: neutralTrack(c.panel, c.ink, 0.12) },
    }));
  }
  return { pieces, box: restBox(pieces, input.measure, c.ph, c.centre) };
}

// ─── stat-counter-million-reached ──────────────────────────────────────────

/** A rounded milestone frame reveals before the count grows; the final value punches once and eight rays settle around it. */
const millionReached = (input: GraphicBuildInput) =>
  centredCard(input, {
    width: 700,
    radius: 52,
    padX: 76,
    padTop: 70,
    padBottom: 66,
    valueSize: 132,
    punch: true,
    cardMotion: (c, frame) => ({ track: cardTrack(c, frame.centre), pivot: frame.centre }),
    decorate: (c, frame) => {
      const inset = 16 * c.u;
      const ring = shape(c, "frame", Z.rule, outlineRingPath(frame.width - 2 * inset, frame.height - 2 * inset, (52 - 16) * c.u, 7 * c.u), c.accent, moveTrack(frame.centre, { move: fade(), beat: span(c, [0.17, 0.26]) }, { move: fade(), beat: outSpan(c, [0.5, 0.55]) }));
      // The rays: eight short capsules around the card, popping out from it as the value lands.
      const rays = raysAroundRect(frame.width / 2, frame.height / 2, 52 * c.u, 26 * c.u, 42 * c.u, 12 * c.u).map((ray, index) => {
        const at = { x: frame.centre.x + ray.at.x, y: frame.centre.y + ray.at.y };
        const pop = introSpan(c.ph, Math.min(0.94, 0.8 + index * 0.012), 1);
        const out = outSpan(c, OUT.icon);
        const scale: Frames = [[pop.startMs, 0], [pop.startMs + pop.durMs, 1, "outBack"], [out.startMs, 1], [out.startMs + out.durMs, 0, "in"]];
        const push = 18 * c.u;
        return shape(c, `ray:${index}`, Z.mark, ray.path, c.accent, {
          x: [[pop.startMs, at.x - Math.cos(ray.angle) * push], [pop.startMs + pop.durMs, at.x, "out"]],
          y: [[pop.startMs, at.y - Math.sin(ray.angle) * push], [pop.startMs + pop.durMs, at.y, "out"]],
          sx: scale,
          sy: scale,
        });
      });
      return [ring, ...rays];
    },
  });

// ─── stat-counter-follower-count-balloon ───────────────────────────────────

/** A follower balloon expands from its tail around a large count; a small check appears at the final value. */
const followerCountBalloon = (input: GraphicBuildInput) =>
  centredCard(input, {
    width: 700,
    radius: 60,
    padX: 60,
    padTop: 62,
    padBottom: 60,
    valueSize: 140,
    badge: 64,
    tail: (u) => ({ side: "bottom-left", inset: 92 * u, width: 66 * u, height: 50 * u }),
    cardMotion: (c, frame) => {
      // Grows about the tail's tip, so the balloon inflates out of it.
      const tip = { x: frame.left + 92 * c.u - 66 * c.u * 0.18, y: frame.top + frame.height + 50 * c.u };
      // Settled (overshoot included) before the value's text arrives on it.
      const track = moveTrack(tip, { move: { pose: { scale: 0.1 }, ease: "outBack", fadeShare: 0.4 }, beat: span(c, [0, 0.25]) }, { move: shrink(0.95), beat: outSpan(c, OUT.card) });
      return { track, pivot: tip };
    },
    decorate: (c, frame) => {
      const r = 32 * c.u;
      const at = { x: frame.valueRight + 22 * c.u + r, y: frame.valueBaseline - frame.valueCap / 2 };
      if (frame.valueCap === 0) return [];
      const window = [0.82, 1] as const;
      return [
        shape(c, "check:disc", Z.mark, ellipsePath(0, 0, r, r), c.accent, popTrack(c, at, window)),
        shape(c, "check", Z.markTop, icon("check", 40 * c.u).body, c.onAccent, popTrack(c, at, window)),
      ];
    },
  });

// ─── stat-counter-three-metrics-rail ───────────────────────────────────────

const TRIO = { width: 880, padX: 28, padTop: 40, padBottom: 44, headGap: 26, valueSize: 96, labelSize: 32, labelGap: 14, divider: 3, radius: 36, states: 18 } as const;

/** Three equal cells share one rail and count in staggered starts; empty metrics collapse into wider peers. */
function threeMetricsRail(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, centre, measure } = c;
  const width = TRIO.width * u;
  const inner = (TRIO.width - 2 * TRIO.padX) * u;
  const main = mainValue(c);
  type Cell = { value: MainValue; label: string };
  const cells: Cell[] = [{ value: main, label: text(c, "label") }];
  for (const metric of secondaryMetrics(c)) cells.push({ value: { num: metric.value, wrap: (v) => v, full: metric.value.text }, label: metric.label });
  const cellWidth = inner / cells.length;
  const cellInner = cellWidth - 36 * u;
  const blocks = cells.map((cell) => ({
    value: valueBlock(c, cell.value.full, TRIO.valueSize, cellInner),
    label: textBlock({ text: cell.label, font: c.body, sizePx: TRIO.labelSize * u, minSizePx: 24 * u, maxWidth: cellInner, maxLines: 2, lineHeight: COLUMN.lineHeight }, measure),
  }));
  // Every cell's value shares one size: the smallest any cell needed.
  const size = Math.min(...blocks.map((block) => (block.value.lines.length > 0 ? block.value.sizePx : TRIO.valueSize * u)));
  const values = cells.map((cell) => valueBlock(c, cell.value.full, size / u, cellInner));
  const head = textBlock({ text: text(c, "detail"), font: c.bodyBold, sizePx: 30 * u, minSizePx: 24 * u, maxWidth: inner - 40 * u, letterSpacingEm: 0.02 }, measure);
  const valueCap = c.title.capHeight * size;
  const valueRow = valueCap + 0.14 * size;
  const labelHeight = Math.max(0, ...blocks.map((block) => block.label.height));
  const cellHeight = valueRow + (labelHeight > 0 ? TRIO.labelGap * u + labelHeight : 0);
  const headHeight = head.lines.length > 0 ? head.height + TRIO.headGap * u : 0;
  const height = (TRIO.padTop + TRIO.padBottom) * u + headHeight + cellHeight;
  const top = centre.y - height / 2;
  const left = centre.x - inner / 2;
  const cellsTop = top + TRIO.padTop * u + headHeight;
  const pieces: Piece[] = [];

  // The rail widens from its centre, fading in first; it leaves after every cell.
  const widen = span(c, [0, 0.34]);
  const exit = outSpan(c, OUT.card);
  pieces.push(panel({
    id: "rail",
    z: Z.card,
    fromMs: c.fromMs,
    toMs: c.toMs,
    width,
    height,
    radius: TRIO.radius * u,
    fill: c.panel,
    shadow: softShadow(u),
    track: {
      x: still(c, centre.x),
      y: still(c, centre.y),
      sx: [[widen.startMs, 0.55], [widen.startMs + widen.durMs, 1, "outQuint"], [exit.startMs, 1], [exit.startMs + exit.durMs, 0.95, "in"]],
      sy: [[exit.startMs, 1], [exit.startMs + exit.durMs, 0.95, "in"]],
      o: [[widen.startMs, 0], [widen.startMs + widen.durMs * 0.4, 1], [exit.startMs, 1], [exit.startMs + exit.durMs, 0]],
    },
  }));
  if (head.lines.length > 0) {
    const line = head.lines[0]!;
    pieces.push(blockTextPiece(head, {
      id: "detail",
      z: Z.text,
      fromMs: c.fromMs,
      toMs: c.toMs,
      text: line.text,
      fill: c.accentText,
      anchor: "baseline-center",
      track: moveTrack({ x: centre.x, y: top + TRIO.padTop * u + line.baseline }, { move: rise(10 * u), beat: span(c, [0.22, 0.36]) }, leave(c, OUT.value)),
      language: c.input.language,
    }));
  }
  // Hairlines between cells grow from their middle.
  for (let index = 1; index < cells.length; index++) {
    const x = left + cellWidth * index;
    const h = cellHeight;
    const grow = span(c, [0.3, 0.6]);
    const out = outSpan(c, OUT.icon);
    pieces.push(shape(c, `divider:${index}`, Z.rule, roundedRectPath(-(TRIO.divider * u) / 2, -h / 2, TRIO.divider * u, h, (TRIO.divider * u) / 2), neutralTrack(c.panel, c.ink, 0.14), {
      x: still(c, x),
      y: still(c, cellsTop + h / 2),
      sy: [[grow.startMs, 0], [grow.startMs + grow.durMs, 1, "outQuint"], [out.startMs, 1], [out.startMs + out.durMs, 0, "in"]],
    }));
  }
  // Each cell rises and counts on its own start; values fade in one window, labels in the next.
  cells.forEach((cell, index) => {
    const cx = left + cellWidth * (index + 0.5);
    const shift = index * 0.08;
    const block = values[index]!;
    if (block.lines.length > 0) {
      pieces.push(...countPieces(c, {
        id: `cell:${index}:value`,
        z: Z.text,
        block,
        value: cell.value,
        x: cx,
        baseline: cellsTop + valueCap,
        anchor: "baseline-center",
        enter: { move: rise(22 * u), beat: span(c, [0.36 + shift, 0.5 + shift]) },
        exit: leave(c, OUT.value),
        count: span(c, [0.36 + shift, 0.84 + shift * 0.5]),
        fill: c.ink,
        maxStates: TRIO.states,
      }));
    }
    const label = blocks[index]!.label;
    pieces.push(...columnPieces(c, [{ id: `cell:${index}:label`, block: label, fill: c.muted, gap: 0 }], {
      x1: cx - cellInner / 2,
      x2: cx + cellInner / 2,
      top: cellsTop + valueRow + TRIO.labelGap * u,
      align: "center",
      z: Z.text,
      enter: span(c, [0.66 + shift, 0.82 + shift]),
    }));
  });
  return { pieces, box: restBox(pieces, measure, c.ph, centre) };
}

// ─── stat-counter-mint-view-counter ────────────────────────────────────────

const MINT = { height: 148, padX: 48, eye: 76, eyeGap: 22, valueSize: 108, border: 6, offset: { x: 12, y: 14 }, tagSize: 32, tagPadX: 28, tagPadY: 20, tagGap: 26, maxWidth: 820, stripPadX: 32, stripPadY: 22 } as const;

/** A rounded count pill lands above a hard offset shadow; the value advances and hops once; a context tag pops beneath. */
function mintViewCounter(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, centre, measure } = c;
  const value = mainValue(c);
  const maxInner = (MINT.maxWidth - 2 * MINT.padX - MINT.eye - MINT.eyeGap) * u;
  const vBlock = valueBlock(c, value.full, MINT.valueSize, maxInner);
  const pillHeight = MINT.height * u;
  const pillWidth = Math.max(pillHeight * 2, 2 * MINT.padX * u + MINT.eye * u + (vBlock.width > 0 ? MINT.eyeGap * u + vBlock.width : 0));
  const tagText = [text(c, "label").trim(), text(c, "detail").trim()].filter(Boolean);
  const tagMax = (MINT.maxWidth - 2 * MINT.tagPadX) * u;
  const labelBlock = textBlock({ text: tagText.length > 0 ? text(c, "label") : "", font: c.bodyBold, sizePx: MINT.tagSize * u, minSizePx: 24 * u, maxWidth: tagMax * 0.6 }, measure);
  const sepWidth = labelBlock.width > 0 && text(c, "detail").trim() !== "" ? 30 * u : 0;
  const detailBlock = textBlock({ text: text(c, "detail"), font: c.body, sizePx: MINT.tagSize * u, minSizePx: 24 * u, maxWidth: tagMax - labelBlock.width - sepWidth }, measure);
  const hasTag = labelBlock.width + detailBlock.width > 0;
  const tagCap = c.bodyBold.capHeight * MINT.tagSize * u;
  const tagHeight = tagCap + 2 * MINT.tagPadY * u + 0.2 * MINT.tagSize * u;
  const tagWidth = labelBlock.width + sepWidth + detailBlock.width + 2 * MINT.tagPadX * u;
  const footer = footerLayout(c, secondaryMetrics(c), (MINT.maxWidth - 2 * MINT.stripPadX) * u);
  const stripHeight = footer ? footer.height + 2 * MINT.stripPadY * u : 0;
  const stack = pillHeight + MINT.offset.y * u + (hasTag ? MINT.tagGap * u + tagHeight : 0) + (footer ? MINT.tagGap * u + stripHeight : 0);
  const top = centre.y - stack / 2;
  const pillCentre = { x: centre.x - (MINT.offset.x * u) / 2, y: top + pillHeight / 2 };
  const pieces: Piece[] = [];

  // Dark slab (the border) and the panel pill on it drop in together at full opacity (a fade would show the
  // slab through the pill as grey) and shrink away together after their content.
  const drop = span(c, [0, 0.32]);
  // Gone a moment before the window ends (a shrink reaches nothing only at its very end).
  const exit = outSpan(c, [0.5, 0.92]);
  const dropTrack = moveTrack(pillCentre, { move: { pose: { dy: -50 * u, scale: 0, opacity: 1 }, ease: "outBack", fadeShare: 1 }, beat: drop }, { move: shrinkOpaque(), beat: exit });
  const border = MINT.border * u;
  pieces.push(shape(c, "slab", Z.back + 1, roundedRectPath(-pillWidth / 2 - border, -pillHeight / 2 - border, pillWidth + 2 * border, pillHeight + 2 * border, pillHeight / 2 + border), c.ink, dropTrack));
  pieces.push(shape(c, "pill", Z.card, roundedRectPath(-pillWidth / 2, -pillHeight / 2, pillWidth, pillHeight, pillHeight / 2), c.panel, dropTrack));
  // The hard shadow slides out from under the landed pill and back under it before the pill leaves.
  const land = drop.startMs + drop.durMs;
  const slideOut = span(c, [0.32, 0.5]);
  const back = outSpan(c, [0.34, 0.5]);
  const sx0 = pillCentre.x;
  const sy0 = pillCentre.y;
  pieces.push(shape(c, "shadow", Z.back, roundedRectPath(-pillWidth / 2 - border, -pillHeight / 2 - border, pillWidth + 2 * border, pillHeight + 2 * border, pillHeight / 2 + border), c.ink, {
    x: [[slideOut.startMs, sx0], [slideOut.startMs + slideOut.durMs, sx0 + MINT.offset.x * u, "outBack"], [back.startMs, sx0 + MINT.offset.x * u], [back.startMs + back.durMs, sx0, "in"]],
    y: [[slideOut.startMs, sy0], [slideOut.startMs + slideOut.durMs, sy0 + MINT.offset.y * u, "outBack"], [back.startMs, sy0 + MINT.offset.y * u], [back.startMs + back.durMs, sy0, "in"]],
  }, { fromMs: Math.max(c.fromMs, land), toMs: back.startMs + back.durMs }));

  const left = pillCentre.x - pillWidth / 2 + MINT.padX * u;
  const valueCap = vBlock.lines.length > 0 ? c.title.capHeight * vBlock.sizePx : 0;
  pieces.push(shape(c, "eye", Z.mark, eyePath(MINT.eye * u), c.accentText, popTrack(c, { x: left + (MINT.eye / 2) * u, y: pillCentre.y }, [0.3, 0.56])));
  if (vBlock.lines.length > 0) {
    pieces.push(...countPieces(c, {
      id: "value",
      z: Z.text,
      block: vBlock,
      value,
      x: left + (MINT.eye + MINT.eyeGap) * u,
      baseline: pillCentre.y + valueCap / 2,
      anchor: "baseline-left",
      enter: { move: fade(), beat: span(c, [0.34, 0.46]) },
      exit: leave(c, OUT.value),
      count: span(c, [0.34, 0.82]),
      fill: c.ink,
      bounce: introSpan(c.ph, 0.82, 1),
    }));
  }

  let y = top + pillHeight + MINT.offset.y * u;
  if (hasTag) {
    const tagCentre = { x: centre.x, y: y + MINT.tagGap * u + tagHeight / 2 };
    pieces.push(panel({ id: "tag", z: Z.card, fromMs: c.fromMs, toMs: c.toMs, width: tagWidth, height: tagHeight, radius: tagHeight / 2, fill: c.accent, track: popTrack(c, tagCentre, [0.5, 0.78]) }));
    const baseline = tagCentre.y + tagCap / 2;
    const rowLeft = tagCentre.x - tagWidth / 2 + MINT.tagPadX * u;
    const items: { block: TextBlock; x: number; id: string }[] = [];
    const rtl = labelBlock.direction === "rtl";
    const labelX = rtl ? rowLeft + detailBlock.width + sepWidth : rowLeft;
    const detailX = rtl ? rowLeft : rowLeft + labelBlock.width + sepWidth;
    if (labelBlock.lines.length > 0) items.push({ block: labelBlock, x: labelX, id: "label:0" });
    if (detailBlock.lines.length > 0) items.push({ block: detailBlock, x: detailX, id: "detail:0" });
    const turns = sequentialFades(span(c, [0.7, 0.9]), outSpan(c, OUT.column), items.length);
    items.forEach((item, index) => {
      pieces.push(blockTextPiece(item.block, {
        id: item.id,
        z: Z.text,
        fromMs: c.fromMs,
        toMs: c.toMs,
        text: item.block.lines[0]!.text,
        fill: c.onAccent,
        anchor: "baseline-left",
        track: { ...moveTrack({ x: item.x, y: baseline }, null, null), o: fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut) },
        language: c.input.language,
      }));
    });
    if (sepWidth > 0) {
      const dotX = rtl ? rowLeft + detailBlock.width + sepWidth / 2 : rowLeft + labelBlock.width + sepWidth / 2;
      pieces.push(shape(c, "tag:dot", Z.mark, ellipsePath(0, 0, 4 * u, 4 * u), c.onAccent, popTrack(c, { x: dotX, y: baseline - tagCap / 2 }, [0.7, 0.9])));
    }
    y = tagCentre.y + tagHeight / 2;
  }
  if (footer) pieces.push(...footerStrip(c, footer, { x: centre.x, y: y + MINT.tagGap * u + stripHeight / 2 }, stripHeight, MINT.stripPadX * u));
  return { pieces, box: restBox(pieces, measure, c.ph, centre) };
}

/** A footer on its own small panel strip (for layouts with no card under the metrics): the strip pops, then its row fades in. */
function footerStrip(c: Ctx, footer: Footer, at: { readonly x: number; readonly y: number }, height: number, padX: number): Piece[] {
  const width = footer.width + 2 * padX;
  return [
    panel({ id: "strip", z: Z.card, fromMs: c.fromMs, toMs: c.toMs, width, height, radius: height / 2, fill: c.panel, track: popTrack(c, at, [0.62, 0.86]) }),
    // The row's cap is centred on the strip.
    ...footerPieces(c, footer, { centreX: at.x, top: at.y - footer.cap / 2, z: Z.text, valueFill: c.ink, labelFill: c.muted }),
  ];
}

// ─── stat-counter-view-gain-pop ────────────────────────────────────────────

const GAIN = { valueSize: 200, maxWidth: 820, stroke: 0.06, tagSize: 34, tagPadX: 30, tagPadY: 20, tagGap: 22, plus: 72, stripPadX: 32, stripPadY: 22 } as const;

/** An unenclosed gain number rises, a context tag slides in beneath it, and four plus marks drift up once. */
function viewGainPop(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, centre, measure } = c;
  const value = mainValue(c);
  const vBlock = valueBlock(c, value.full, GAIN.valueSize, (GAIN.maxWidth - 80) * u);
  const strokeWidth = GAIN.stroke * vBlock.sizePx;
  const valueCap = vBlock.lines.length > 0 ? c.title.capHeight * vBlock.sizePx : 0;
  const valueRow = vBlock.lines.length > 0 ? valueCap + 0.14 * vBlock.sizePx + strokeWidth : 0;
  const tagMax = (GAIN.maxWidth - 2 * GAIN.tagPadX) * u;
  const labelBlock = textBlock({ text: text(c, "label"), font: c.bodyBold, sizePx: GAIN.tagSize * u, minSizePx: 24 * u, maxWidth: tagMax * 0.6 }, measure);
  const sepWidth = labelBlock.width > 0 && text(c, "detail").trim() !== "" ? 30 * u : 0;
  const detailBlock = textBlock({ text: text(c, "detail"), font: c.body, sizePx: GAIN.tagSize * u, minSizePx: 24 * u, maxWidth: tagMax - labelBlock.width - sepWidth }, measure);
  const hasTag = labelBlock.width + detailBlock.width > 0;
  const tagCap = c.bodyBold.capHeight * GAIN.tagSize * u;
  const tagHeight = tagCap + 2 * GAIN.tagPadY * u + 0.2 * GAIN.tagSize * u;
  const tagWidth = labelBlock.width + sepWidth + detailBlock.width + 2 * GAIN.tagPadX * u;
  const footer = footerLayout(c, secondaryMetrics(c), (GAIN.maxWidth - 2 * GAIN.stripPadX) * u);
  const stripHeight = footer ? footer.height + 2 * GAIN.stripPadY * u : 0;
  const stack = valueRow + (hasTag ? (valueRow > 0 ? GAIN.tagGap * u : 0) + tagHeight : 0) + (footer ? GAIN.tagGap * u + stripHeight : 0);
  const top = centre.y - stack / 2;
  const pieces: Piece[] = [];

  if (vBlock.lines.length > 0) {
    const baseline = top + strokeWidth + valueCap;
    pieces.push(...countPieces(c, {
      id: "value",
      z: Z.text,
      block: vBlock,
      value,
      x: centre.x,
      baseline,
      anchor: "baseline-center",
      enter: { move: { ...rise(60 * u), ease: "outBack" }, beat: span(c, [0, 0.4]) },
      exit: leave(c, OUT.value),
      count: span(c, [0.06, 0.8]),
      fill: c.ink,
      stroke: { widthPx: strokeWidth, colour: c.panel },
    }));
    // Plus marks drift up from the number's edges once, and are gone before the hold.
    const halfWidth = vBlock.width / 2;
    const spots = [
      { dx: -halfWidth - 40 * u, dy: -valueCap * 0.2, size: 1 },
      { dx: halfWidth + 34 * u, dy: -valueCap * 0.55, size: 0.8 },
      { dx: -halfWidth + 30 * u, dy: -valueCap - 30 * u, size: 0.7 },
      { dx: halfWidth - 10 * u, dy: -valueCap * 0.05, size: 0.9 },
    ];
    spots.forEach((spot, index) => {
      const drift = introSpan(c.ph, 0.3 + index * 0.08, 0.86 + index * 0.035);
      const end = drift.startMs + drift.durMs;
      const x = centre.x + Math.max(-GAIN.maxWidth * u * 0.5 + 30 * u, Math.min(GAIN.maxWidth * u * 0.5 - 30 * u, spot.dx));
      const y0 = baseline + spot.dy;
      const scale: Frames = [[drift.startMs, 0], [drift.startMs + drift.durMs * 0.3, 1, "outBack"], [drift.startMs + drift.durMs * 0.7, 1], [end, 0, "in"]];
      // Outlined in the panel colour, like the number, so they read on any footage.
      pieces.push(shape(c, `plus:${index}`, Z.mark, actionGlyph("plus", GAIN.plus * spot.size * u), c.accent, {
        x: still(c, x),
        y: [[drift.startMs, y0], [end, y0 - 70 * u, "out"]],
        sx: scale,
        sy: scale,
      }, { fromMs: drift.startMs, toMs: end, stroke: { widthPx: 5 * u, colour: c.panel } }));
    });
  }

  let y = top + valueRow;
  if (hasTag) {
    const tagCentre = { x: centre.x, y: y + (valueRow > 0 ? GAIN.tagGap * u : 0) + tagHeight / 2 };
    // The tag slides in from the left at full opacity, masked at its own box (no fade near the number).
    const slideIn = span(c, [0.42, 0.72]);
    const out = outSpan(c, OUT.icon);
    const box = { x1: tagCentre.x - tagWidth / 2, y1: tagCentre.y - tagHeight / 2 - 2 * u, x2: tagCentre.x + tagWidth / 2, y2: tagCentre.y + tagHeight / 2 + 2 * u };
    pieces.push({
      ...panel({
        id: "tag",
        z: Z.card,
        fromMs: c.fromMs,
        toMs: c.toMs,
        width: tagWidth,
        height: tagHeight,
        radius: tagHeight / 2,
        fill: c.accent,
        track: { x: [[slideIn.startMs, tagCentre.x - tagWidth], [slideIn.startMs + slideIn.durMs, tagCentre.x, "outQuint"], [out.startMs, tagCentre.x], [out.startMs + out.durMs, tagCentre.x + tagWidth, "in"]], y: still(c, tagCentre.y) },
      }),
      clip: { x1: still(c, box.x1), y1: still(c, box.y1), x2: still(c, box.x2), y2: still(c, box.y2) },
    });
    const baseline = tagCentre.y + tagCap / 2;
    const rowLeft = box.x1 + GAIN.tagPadX * u;
    const rtl = labelBlock.direction === "rtl";
    const items: { block: TextBlock; x: number; id: string }[] = [];
    if (labelBlock.lines.length > 0) items.push({ block: labelBlock, x: rtl ? rowLeft + detailBlock.width + sepWidth : rowLeft, id: "label:0" });
    if (detailBlock.lines.length > 0) items.push({ block: detailBlock, x: rtl ? rowLeft : rowLeft + labelBlock.width + sepWidth, id: "detail:0" });
    const turns = sequentialFades(span(c, [0.72, 0.92]), outSpan(c, OUT.column), items.length);
    items.forEach((item, index) => {
      pieces.push(blockTextPiece(item.block, {
        id: item.id,
        z: Z.text,
        fromMs: c.fromMs,
        toMs: c.toMs,
        text: item.block.lines[0]!.text,
        fill: c.onAccent,
        anchor: "baseline-left",
        track: { ...moveTrack({ x: item.x, y: baseline }, null, null), o: fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut) },
        language: c.input.language,
      }));
    });
    if (sepWidth > 0) {
      const dotX = rtl ? rowLeft + detailBlock.width + sepWidth / 2 : rowLeft + labelBlock.width + sepWidth / 2;
      pieces.push(shape(c, "tag:dot", Z.mark, ellipsePath(0, 0, 4 * u, 4 * u), c.onAccent, popTrack(c, { x: dotX, y: baseline - tagCap / 2 }, [0.72, 0.92])));
    }
    y = tagCentre.y + tagHeight / 2;
  }
  if (footer) pieces.push(...footerStrip(c, footer, { x: centre.x, y: y + GAIN.tagGap * u + stripHeight / 2 }, stripHeight, GAIN.stripPadX * u));
  // With every field blank, the gain mark alone holds the graphic's place (and its handles).
  if (pieces.length === 0) pieces.push(shape(c, "plus", Z.mark, actionGlyph("plus", 120 * u), c.accent, popTrack(c, centre, [0, 0.5])));
  return { pieces, box: restBox(pieces, measure, c.ph, centre) };
}

// ─── Program ───────────────────────────────────────────────────────────────

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "stat-counter-heart-tally": heartTally,
  "stat-counter-conversation-count": conversationCount,
  "stat-counter-seen-by": seenBy,
  "stat-counter-share-burst": shareBurst,
  "stat-counter-live-audience-tab": liveAudienceTab,
  "stat-counter-audience-milestone": audienceMilestone,
  "stat-counter-three-metrics-rail": threeMetricsRail,
  "stat-counter-million-reached": millionReached,
  "stat-counter-follower-count-balloon": followerCountBalloon,
  "stat-counter-shooting-star-count": shootingStarCount,
  "stat-counter-mint-view-counter": mintViewCounter,
  "stat-counter-view-gain-pop": viewGainPop,
};

export const statCounterProgram: GraphicProgram = {
  family: "stat-counter",
  build: (input) => (VARIANTS[input.variant] ?? heartTally)(input),
};

