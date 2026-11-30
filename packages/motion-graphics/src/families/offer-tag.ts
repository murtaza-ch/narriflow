import { arcPath, type Clip, type Ease, ellipsePath, type Measure, type PathCmd, type Piece, roundedRectPath, type ShapePiece, type TextPiece, type Track } from "@narriflow/caption-scene";
import { captionTextDirection, type ParsedGraphicNumber, parseGraphicNumber, type ResolvedGraphicField } from "@narriflow/validators";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  arcStates,
  type Beat,
  blockTextPiece,
  breaksWord,
  capsuleArcPath,
  capsulePath,
  combine,
  contrastRatio,
  contrastText,
  countUp,
  drawableText,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  introSpan,
  lineAnchor,
  mirrorPieces,
  mixColour,
  moveTrack,
  mutedText,
  neutralTrack,
  originFor,
  outlineRingPath,
  outroSpan,
  panelPath,
  type Phases,
  phases,
  polar,
  popOpaque,
  receiptPath,
  restBox,
  rise,
  ringPath,
  roundedPolygonPath,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  softShadow,
  type TextAlign,
  type TextBlock,
  textBlock,
  type TextState,
  wholeWordBlock,
  wipeClip,
} from "../kit";

/**
 * offer-tag: an offer with its current and previous price, a detail line, a coupon code, a deadline
 * and up to three itemized rows (families.md §37). Every string is shown as typed: a price change is
 * text animation (a count from 0, or from the previous price to the current one, through the number
 * kit), never a calculation. Entered line items appear in every layout: in a compact footer, or as
 * the main body of the two receipts.
 *
 * - `offer-tag-pocket-percent`: an accent speech pocket expands around the offer value; the headline
 *   strip, the code strip and the deadline strip then pop onto its edges like stickers.
 * - `offer-tag-price-drop-pennant`: an accent pennant unfolds down from its top edge around the price,
 *   which counts down from the previous price; the previous price is struck, the chips follow below.
 * - `offer-tag-fresh-arrival-hanger`: a loop and string drop first, then the luggage tag swings in
 *   from its eyelet and settles; headline and price reveal, the coupon and deadline sit on its footer.
 * - `offer-tag-coupon-stack`: two coupon slips slide apart, uncovering the headline and code on the
 *   back slip; price, detail and deadline then appear on the front slip.
 * - `offer-tag-offer-receipt`: a torn receipt unrolls downward and prints row by row (clip wipes, never
 *   fades) before its accent price band and coupon footer settle.
 * - `offer-tag-launch-switch`: a switch travels to its active end, then a strip opens beneath it with
 *   the headline and the offer.
 * - `offer-tag-deadline-square`: a square card; the broad value wipes up, a compact deadline block
 *   pops beneath it, then pricing and code settle at the base.
 * - `offer-tag-new-stamp`: a framed stamp lands from larger with one rotation settle; an info card
 *   with the detail, price and deadline footer reveals below.
 * - `offer-tag-sold-seal`: a scalloped seal turns in, two rings draw on around it, the headline
 *   appears at its centre and the restock context on a card below.
 * - `offer-tag-show-the-receipt`: a narrow receipt rises; its cost rows wipe on, the total rule
 *   extends and the total counts up; code and deadline sit in its footer.
 *
 * Content on a plate fades in turn (`fadeGroups`: no two fading pieces are partly transparent at
 * once) after its plate is opaque, and leaves before it; pieces that cross a plate's edge pop by
 * scale at full opacity. Layouts are built left to right and reflected whole (`mirrorPieces`) for
 * right-to-left text.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

export const OFFER_TAG_TIMING = { introMs: 760, outroMs: 300 } as const;

type Pt = { readonly x: number; readonly y: number };

export interface OfferItem {
  readonly n: number;
  /** The entered label, or a neutral numbered caption when only a value is entered. */
  readonly label: string;
  readonly value: string;
}

const has = (text: string): boolean => drawableText(text).trim() !== "";

/** The entered line items in slot order: a row collapses only when both its slots are empty. */
export function offerItems(fields: Readonly<Record<string, ResolvedGraphicField>>): OfferItem[] {
  return [1, 2, 3].flatMap((n) => {
    const label = fields[`item${n}Label`]?.text ?? "";
    const value = fields[`item${n}Value`]?.text ?? "";
    if (!has(label) && !has(value)) return [];
    return [{ n, label: has(label) ? label : `Item ${n}`, value: has(value) ? value : "" }];
  });
}

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: Measure;
  readonly ph: Phases;
  readonly centre: Pt;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  /** Text on the accent. */
  readonly onAccent: string;
  readonly onAccentMuted: string;
  readonly muted: string;
  /** A quiet rule on the panel. */
  readonly rule: string;
  /** The accent where it reads on the panel, else the text colour. */
  readonly accentInk: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly headline: string;
  readonly value: string;
  readonly previous: string;
  readonly detail: string;
  readonly code: string;
  readonly deadline: string;
  readonly items: readonly OfferItem[];
  readonly rtl: boolean;
  readonly language: string | null;
  /** Content leaves over the first part of the outro. */
  readonly exit: Beat;
}

function context(input: GraphicBuildInput): Ctx {
  const { u, colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, OFFER_TAG_TIMING);
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const read = (key: string) => fields[key]?.text ?? "";
  const items = offerItems(fields);
  const probe = [read("headline"), read("detail"), read("deadline"), ...items.map((item) => item.label)].find(has) ?? "";
  const onAccent = contrastText(accent);
  return {
    input,
    u,
    measure: input.measure,
    ph,
    centre: input.centerPx,
    panel: panelColour,
    ink,
    accent,
    onAccent,
    onAccentMuted: mixColour(onAccent, accent, 0.2),
    muted: mutedText(ink, panelColour, 0.42),
    rule: neutralTrack(panelColour, ink, 0.16),
    accentInk: contrastRatio(accent, panelColour) >= 3 ? accent : ink,
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    headline: read("headline"),
    value: read("value"),
    previous: read("previous"),
    detail: read("detail"),
    code: read("code"),
    deadline: read("deadline"),
    items,
    rtl: has(probe) && captionTextDirection(drawableText(probe)) === "rtl",
    language: input.language,
    exit: outroSpan(ph, 0, 0.45),
  };
}

/** Done: reflected whole for right-to-left text, with its rest box. */
function finish(c: Ctx, pieces: Piece[]): GraphicBuildResult {
  const placed = c.rtl ? mirrorPieces(pieces, c.centre.x, c.measure) : pieces;
  return { pieces: placed, box: restBox(placed, c.measure, c.ph, c.centre) };
}

// ─── Text ──────────────────────────────────────────────────────────────────

interface Fit {
  readonly size: number;
  readonly min?: number;
  readonly lines?: number;
  readonly lineHeight?: number;
  readonly spacing?: number;
}

function fit(c: Ctx, text: string, face: GraphicFace, maxWidth: number, f: Fit): TextBlock {
  return textBlock(
    { text, font: face, sizePx: f.size * c.u, minSizePx: (f.min ?? f.size * 0.72) * c.u, maxWidth: Math.max(maxWidth, 1), maxLines: f.lines ?? 1, lineHeight: f.lineHeight ?? 1.16, letterSpacingEm: f.spacing ?? 0 },
    c.measure,
  );
}

const capOf = (block: TextBlock): number => block.font.capHeight * block.sizePx;
const heightOf = (block: TextBlock): number => (block.lines.length > 0 ? block.height : 0);
const still = (c: Ctx, at: Pt): Track => ({ x: [[c.ph.fromMs, at.x]], y: [[c.ph.fromMs, at.y]] });

function textPiece(c: Ctx, id: string, block: TextBlock, text: string, at: Pt, fill: string, anchor: TextPiece["anchor"], z: number, extra: { readonly track?: Track; readonly origin?: { dx: number; dy: number }; readonly fromMs?: number; readonly toMs?: number } = {}): TextPiece {
  return blockTextPiece(block, {
    id,
    z,
    fromMs: extra.fromMs ?? c.ph.fromMs,
    toMs: extra.toMs ?? c.ph.toMs,
    text,
    fill,
    anchor,
    track: extra.track ?? still(c, at),
    ...(extra.origin ? { origin: extra.origin } : {}),
    language: c.language,
  });
}

/** One unit per line of `block` from `top` between `x1` and `x2`. */
function lineUnits(c: Ctx, id: string, block: TextBlock, x1: number, x2: number, top: number, align: TextAlign, fill: string, z: number): Piece[][] {
  return block.lines.map((line, index) => {
    const at = lineAnchor(line, align, x1, x2);
    return [textPiece(c, `${id}:${index}`, block, line.text, { x: at.x, y: top + line.baseline }, fill, at.anchor, z)];
  });
}

function shape(c: Ctx, id: string, z: number, path: PathCmd[], fill: string, track: Track, extra: Partial<Pick<ShapePiece, "clip" | "shadows" | "origin" | "fromMs" | "toMs">> = {}): ShapePiece {
  return { id, kind: "shape", z, fromMs: c.ph.fromMs, toMs: c.ph.toMs, track, path, fill: { colour: fill }, ...extra };
}

/** Rows stacked from 0 with `gap` (design units) only between two non-empty rows. */
function stack(c: Ctx, rows: readonly { readonly height: number; readonly gap: number }[]): { tops: number[]; height: number } {
  const tops: number[] = [];
  let y = 0;
  let any = false;
  for (const row of rows) {
    if (row.height > 0 && any) y += row.gap * c.u;
    tops.push(y);
    if (row.height > 0) {
      y += row.height;
      any = true;
    }
  }
  return { tops, height: y };
}

// ─── Fades in turn ─────────────────────────────────────────────────────────

/** Pieces that fade as one (count-up states, which never coexist). */
type Unit = readonly Piece[];

interface Group {
  readonly units: readonly Unit[];
  readonly enter: Beat;
  /** Rise into place over the group, design units (default 12; 0 keeps the piece's own geometry). */
  readonly rise?: number;
}

/**
 * Units fade in one after another inside their group's window and out one after another, in reverse,
 * over `exit`: no two of them are ever partly transparent at once, so their extents may meet. Group
 * windows follow each other. A unit at rest rises into place while its group arrives.
 */
function fadeGroups(c: Ctx, groups: readonly Group[], exit: Beat = c.exit): Piece[] {
  const total = groups.reduce((sum, group) => sum + group.units.length, 0);
  if (total === 0) return [];
  const outs = sequentialFades(exit, exit, total);
  const out: Piece[] = [];
  let k = 0;
  for (const group of groups) {
    const ins = sequentialFades(group.enter, group.enter, Math.max(1, group.units.length));
    const groupEnd = group.enter.startMs + group.enter.durMs;
    group.units.forEach((unit, index) => {
      const fadeIn = ins[index]!.fadeIn;
      const fadeOut = outs[k++]!.fadeOut;
      const o = fadeFrames(fadeIn, fadeOut);
      const lift = (group.rise ?? 12) * c.u;
      for (const piece of unit) {
        const y = piece.track.y;
        const moving = lift > 0 && y !== undefined && y.length === 1;
        const rest = moving ? y[0]![1] : 0;
        const track: Track = moving
          ? { ...piece.track, y: [[fadeIn.startMs, rest + lift], [Math.max(groupEnd, fadeIn.startMs + fadeIn.durMs), rest, "outQuint"], [fadeOut.startMs, rest], [fadeOut.startMs + fadeOut.durMs, rest + 6 * c.u, "in"]], o }
          : { ...piece.track, o };
        out.push({ ...piece, track } as Piece);
      }
    });
  }
  return out;
}

// ─── Opaque motion ─────────────────────────────────────────────────────────

/** Pops in from nothing and shrinks away at full opacity about `at`, optionally turned `rz` degrees. */
function popTrack(at: Pt, enter: Beat, exit: Beat, rz = 0): Track {
  const track = moveTrack(at, { move: popOpaque(), beat: enter }, { move: shrinkOpaque(), beat: exit });
  return rz === 0 ? track : { ...track, rz: [[enter.startMs, rz]] };
}

/** `box` grows down from its top edge over `enter` and closes back up into it over `exit`. */
function dropClip(box: { x1: number; y1: number; x2: number; y2: number }, enter: Beat, exit: Beat, ease: Ease = "out", exitEase: Ease = "in"): Clip {
  return {
    x1: [[enter.startMs, box.x1]],
    y1: [[enter.startMs, box.y1]],
    x2: [[enter.startMs, box.x2]],
    y2: [[enter.startMs, box.y1], [enter.startMs + enter.durMs, box.y2, ease], [exit.startMs, box.y2], [exit.startMs + exit.durMs, box.y1, exitEase]],
  };
}

/** `box` grows up from its bottom edge over `enter` and retreats back into it over `exit`. */
function upClip(box: { x1: number; y1: number; x2: number; y2: number }, enter: Beat, exit: Beat): Clip {
  return {
    x1: [[enter.startMs, box.x1]],
    y1: [[enter.startMs, box.y2], [enter.startMs + enter.durMs, box.y1, "outQuint"], [exit.startMs, box.y1], [exit.startMs + exit.durMs, box.y2, "in"]],
    x2: [[enter.startMs, box.x2]],
    y2: [[enter.startMs, box.y2]],
  };
}

/** The ink box of one line of text at `at` (baseline), generous: for clip wipes. */
function lineBox(block: TextBlock, x1: number, width: number, baseline: number): { x1: number; y1: number; x2: number; y2: number } {
  const size = block.sizePx;
  return { x1: x1 - 0.45 * size, y1: baseline - 1.15 * size, x2: x1 + width + 0.45 * size, y2: baseline + 0.45 * size };
}

// ─── Price ─────────────────────────────────────────────────────────────────

interface PriceRow {
  readonly value: TextBlock;
  /** The value's text states: one, or a count whose every state fits the value's width at the block's size. */
  readonly states: readonly TextState[];
  /** Room the value takes: its widest state. */
  readonly valueWidth: number;
  readonly previous: TextBlock;
  readonly gap: number;
  readonly width: number;
  /** Tallest cap, px; the row's baseline sits this far below its top. */
  readonly cap: number;
  readonly height: number;
}

/** A count of the value: over `beat`, from `from` (else 0). */
interface CountSpec {
  readonly beat: Beat;
  readonly from?: number | null;
}

interface Counted {
  readonly block: TextBlock;
  readonly states: readonly TextState[];
  readonly width: number;
}

/**
 * The value fitted to `maxWidth` with its count: every generated state is measured and one common
 * size makes the widest fit. When the count cannot fit at the minimum size (a far larger starting
 * price), or the value holds no number or was cut, it shows only its final authored text.
 */
function countedValue(c: Ctx, maxWidth: number, f: Fit, count: CountSpec | null): Counted {
  const block = fit(c, c.value, c.title, maxWidth, f);
  const line = block.lines[0];
  const still = (b: TextBlock): Counted => stillValue(c, b);
  const parsed = count && line ? parsedValue(c.value, block) : null;
  if (!count || !parsed) return still(block);
  const generated = countUp(drawableText(c.value).trim(), parsed, { startMs: count.beat.startMs, durMs: count.beat.durMs, endMs: c.ph.toMs, ...(count.from !== undefined && count.from !== null ? { from: count.from } : {}) });
  const states = generated.map((state, index) => (index === 0 ? { ...state, fromMs: c.ph.fromMs } : state));
  const widestAt = (size: number) => Math.max(...states.map((state) => c.measure(state.text, block.font.face, size, block.letterSpacingEm).advance));
  const widest = widestAt(block.sizePx);
  if (widest <= maxWidth) return { block, states, width: Math.max(block.width, widest) };
  const size = ((block.sizePx * maxWidth) / widest) * (1 - 1e-6);
  if (size < (f.min ?? f.size * 0.72) * c.u) return still(block);
  const shrunk = fit(c, c.value, c.title, maxWidth, { ...f, size: size / c.u, min: size / c.u });
  if (shrunk.truncated) return still(block);
  return { block: shrunk, states, width: Math.max(shrunk.width, widestAt(shrunk.sizePx)) };
}

/** The current price (title face) with the previous price beside it on the end side (body face, struck); `count` counts the value. */
function priceRow(c: Ctx, maxWidth: number, valueSize: number, valueMin: number, previousSize: number, count: CountSpec | null = null): PriceRow {
  const previous = fit(c, c.previous, c.body, maxWidth * 0.4, { size: previousSize, min: previousSize * 0.75 });
  const wanted = previous.lines.length > 0 ? previousSize * 0.55 * c.u : 0;
  const value = countedValue(c, maxWidth - previous.width - wanted, { size: valueSize, min: valueMin }, count);
  return rowOf(value, previous, value.block.lines.length > 0 && previous.lines.length > 0 ? wanted : 0);
}

/** A value block shown as its final text only. */
const stillValue = (c: Ctx, block: TextBlock): Counted => ({ block, states: block.lines[0] ? [{ text: block.lines[0].text, fromMs: c.ph.fromMs, toMs: c.ph.toMs }] : [], width: block.width });

/** A price row of the given value and previous price (either may be empty). */
function rowOf(value: Counted, previous: TextBlock, gap: number): PriceRow {
  const block = value.block;
  const cap = Math.max(block.lines.length > 0 ? capOf(block) : 0, previous.lines.length > 0 ? capOf(previous) : 0);
  const descent = Math.max(block.lines.length > 0 ? block.sizePx : 0, previous.lines.length > 0 ? previous.sizePx : 0) * 0.24;
  return { value: block, states: value.states, valueWidth: value.width, previous, gap, width: value.width + gap + previous.width, cap, height: cap > 0 ? cap + descent : 0 };
}

interface PriceDraw {
  /** The value's text states (one piece unless it counts). */
  readonly value: Unit;
  readonly previous: Unit;
  /** The strike through the previous price, drawn on at full opacity (none without a previous price). */
  readonly strike: Piece[];
}

interface PriceOptions {
  readonly id: string;
  readonly z: number;
  readonly valueFill: string;
  readonly previousFill: string;
  readonly strikeFill: string;
  readonly strike: Beat;
  readonly strikeExit: Beat;
  /** A clip every value state shares (a wipe), and the value's own track. */
  readonly valueClip?: Clip;
  readonly valueTrack?: Track;
}

const parsedValue = (text: string, block: TextBlock): ParsedGraphicNumber | null => (block.truncated ? null : parseGraphicNumber(drawableText(text).trim()));

/** The row with its left edge at `x1` and its baseline at `baseline`. */
function drawPrice(c: Ctx, row: PriceRow, x1: number, baseline: number, o: PriceOptions): PriceDraw {
  const value: Piece[] = [];
  const line = row.value.lines[0];
  if (line) {
    const states = row.states;
    states.forEach((state, index) => {
      value.push({
        ...textPiece(c, `${o.id}:value:${index}`, row.value, index === states.length - 1 ? line.text : state.text, { x: x1, y: baseline }, o.valueFill, "baseline-left", o.z, {
          fromMs: index === 0 ? c.ph.fromMs : state.fromMs,
          toMs: state.toMs,
          ...(o.valueTrack ? { track: o.valueTrack } : {}),
        }),
        ...(o.valueClip ? { clip: o.valueClip } : {}),
      });
    });
  }
  const previous: Piece[] = [];
  const strike: Piece[] = [];
  const prevLine = row.previous.lines[0];
  if (prevLine) {
    const px = x1 + row.valueWidth + row.gap;
    previous.push(textPiece(c, `${o.id}:previous`, row.previous, prevLine.text, { x: px, y: baseline }, o.previousFill, "baseline-left", o.z));
    const thick = Math.max(3 * c.u, row.previous.sizePx * 0.085);
    const y = baseline - capOf(row.previous) * 0.45;
    const over = 0.12 * row.previous.sizePx;
    const width = prevLine.width + 2 * over;
    strike.push(shape(c, `${o.id}:strike`, o.z + 1, capsulePath(0, 0, width, 0, thick), o.strikeFill, still(c, { x: px - over, y }), {
      clip: wipeClip({ x1: px - over - thick, y1: y - 2 * thick, x2: px - over + width + thick, y2: y + 2 * thick }, "left", o.strike, o.strikeExit, "out"),
    }));
  }
  return { value, previous, strike };
}

/** The value counted from the previous price when both hold numbers: a price drop as text animation. */
function previousNumber(c: Ctx): number | null {
  return parseGraphicNumber(drawableText(c.previous).trim())?.value ?? null;
}

// ─── Line items ────────────────────────────────────────────────────────────

interface ItemRows {
  readonly rows: readonly { readonly label: TextBlock; readonly value: TextBlock }[];
  readonly pitch: number;
  readonly cap: number;
  readonly height: number;
}

function itemRows(c: Ctx, maxWidth: number, size: number, pitchEm = 1.6): ItemRows {
  const rows = c.items.map((item) => {
    const value = fit(c, item.value, c.bodyBold, maxWidth * 0.42, { size, min: size * 0.8 });
    const gap = value.lines.length > 0 ? size * 0.9 * c.u : 0;
    const label = fit(c, item.label, c.body, maxWidth - value.width - gap, { size, min: size * 0.8 });
    return { label, value };
  });
  const cap = c.body.capHeight * size * c.u;
  const pitch = size * pitchEm * c.u;
  return { rows, pitch, cap, height: rows.length > 0 ? cap + (rows.length - 1) * pitch + 0.24 * size * c.u : 0 };
}

/** Label on the start side, value on the end side; one unit each. */
function itemUnits(c: Ctx, rows: ItemRows, id: string, x1: number, x2: number, top: number, z: number, labelFill: string, valueFill: string): Piece[][] {
  return rows.rows.flatMap((row, index) => {
    const baseline = top + rows.cap + index * rows.pitch;
    const units: Piece[][] = [];
    const label = row.label.lines[0];
    if (label) units.push([textPiece(c, `${id}:${index}:label`, row.label, label.text, { x: x1, y: baseline }, labelFill, "baseline-left", z)]);
    const value = row.value.lines[0];
    if (value) units.push([textPiece(c, `${id}:${index}:value`, row.value, value.text, { x: x2 - value.width, y: baseline }, valueFill, "baseline-left", z)]);
    return units;
  });
}

// ─── Chips ─────────────────────────────────────────────────────────────────

interface Chip {
  readonly block: TextBlock;
  readonly width: number;
  readonly height: number;
}

/** A chip of one line: `padX`/`padY` in em of `size`. Null when the text is blank. */
function chip(c: Ctx, text: string, face: GraphicFace, maxWidth: number, size: number, padX = 0.72, padY = 0.5, spacing = 0): Chip | null {
  if (!has(text)) return null;
  const block = fit(c, text, face, maxWidth - 2 * padX * size * c.u, { size, min: size * 0.72, spacing });
  return { block, width: block.width + 2 * padX * size * c.u, height: capOf(block) + 2 * padY * size * c.u };
}

/** The code's chip: letter-spaced bold body text. */
const codeChip = (c: Ctx, maxWidth: number, size: number): Chip | null => chip(c, c.code, c.bodyBold, maxWidth, size, 0.8, 0.6, 0.08);

/**
 * A dashed outline round a rounded rectangle `width` × `height` centred on (0, 0): short round-capped
 * dashes spaced evenly along the whole outline, corners included, as one path.
 */
function dashedOutlinePath(width: number, height: number, radius: number, dash: number, gap: number, thick: number): PathCmd[] {
  const w = width / 2;
  const h = height / 2;
  const r = Math.max(0, Math.min(radius, w, h));
  const sw = 2 * (w - r);
  const sh = 2 * (h - r);
  const arc = (Math.PI * r) / 2;
  const perimeter = 2 * sw + 2 * sh + 4 * arc;
  const corner = (cx: number, cy: number, from: number, s: number): Pt => {
    const a = ((from + (s / Math.max(arc, 1e-6)) * 90) * Math.PI) / 180;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  };
  const point = (raw: number): Pt => {
    let s = ((raw % perimeter) + perimeter) % perimeter;
    if (s < sw) return { x: -w + r + s, y: -h };
    s -= sw;
    if (s < arc) return corner(w - r, -h + r, -90, s);
    s -= arc;
    if (s < sh) return { x: w, y: -h + r + s };
    s -= sh;
    if (s < arc) return corner(w - r, h - r, 0, s);
    s -= arc;
    if (s < sw) return { x: w - r - s, y: h };
    s -= sw;
    if (s < arc) return corner(-w + r, h - r, 90, s);
    s -= arc;
    if (s < sh) return { x: -w, y: h - r - s };
    s -= sh;
    return corner(-w + r, -h + r, 180, s);
  };
  const count = Math.max(4, Math.round(perimeter / (dash + gap)));
  const step = perimeter / count;
  const length = (step * dash) / (dash + gap);
  const path: PathCmd[] = [];
  for (let index = 0; index < count; index++) {
    const s = index * step + (step - length) / 2;
    const a = point(s);
    const b = point(s + length);
    path.push(...capsulePath(a.x, a.y, b.x, b.y, thick));
  }
  return path;
}

/** The code chip's dashed outline and its text as two units, centred on `at`. */
function codeUnits(c: Ctx, code: Chip, id: string, at: Pt, z: number, outline: string, ink: string): Piece[][] {
  const line = code.block.lines[0]!;
  const dash = shape(c, `${id}:outline`, z, dashedOutlinePath(code.width, code.height, code.height * 0.3, 11 * c.u, 7 * c.u, 3.4 * c.u), outline, still(c, at));
  const text = textPiece(c, `${id}:text`, code.block, line.text, { x: at.x, y: at.y + capOf(code.block) / 2 }, ink, "baseline-center", z);
  return [[dash], [text]];
}

/** A solid chip and its text popping as one sticker at full opacity, centred on `at`. */
function stickerPieces(c: Ctx, sticker: Chip, id: string, at: Pt, z: number, fill: string, ink: string, enter: Beat, exit: Beat, rz = 0, radius = 0.28): Piece[] {
  const track = popTrack(at, enter, exit, rz);
  const line = sticker.block.lines[0]!;
  const cap = capOf(sticker.block);
  return [
    shape(c, id, z, roundedRectPath(-sticker.width / 2, -sticker.height / 2, sticker.width, sticker.height, sticker.height * radius), fill, track),
    textPiece(c, `${id}:text`, sticker.block, line.text, at, ink, "baseline-center", z + 1, { track, origin: originFor(at, { x: at.x, y: at.y + cap / 2 }) }),
  ];
}

/** Short dashes along a horizontal line from `x1` to `x2` at `y`, as one path (a perforation). */
function dashLinePath(x1: number, x2: number, dash: number, gap: number, thick: number): PathCmd[] {
  const count = Math.max(1, Math.floor((x2 - x1 + gap) / (dash + gap)));
  const span = count * dash + (count - 1) * gap;
  const start = x1 + (x2 - x1 - span) / 2;
  const path: PathCmd[] = [];
  for (let index = 0; index < count; index++) path.push(...roundedRectPath(start + index * (dash + gap), -thick / 2, dash, thick, thick / 2));
  return path;
}

/** A horizontal rule from `x1` to `x2` at `y`, wiped on from the start side and away over `exit`, opaque. */
function ruleWipe(c: Ctx, id: string, z: number, path: PathCmd[], x1: number, x2: number, y: number, fill: string, enter: Beat, exit: Beat, reach = 8): ShapePiece {
  return shape(c, id, z, path, fill, still(c, { x: 0, y }), { clip: wipeClip({ x1: x1 - 4 * c.u, y1: y - reach * c.u, x2: x2 + 4 * c.u, y2: y + reach * c.u }, "left", enter, exit, "out") });
}

// ─── Compact footer ────────────────────────────────────────────────────────

/** Code chip, deadline and line items as a footer block `width` wide: its layout and its units. */
interface Footer {
  readonly height: number;
  units(top: number, x1: number, x2: number, z: number): { codeAndDeadline: Piece[][]; items: Piece[][] };
}

/**
 * The code chip at the start and the deadline at the end of one row (centred when only one is
 * entered, stacked when both do not fit), then the line items below. `withCode`/`withDeadline`
 * leave out what a layout shows elsewhere.
 */
function footer(c: Ctx, width: number, o: { readonly size: number; readonly withCode: boolean; readonly withDeadline: boolean; readonly withItems?: boolean; readonly deadlineFill?: string; readonly codeFill?: string; readonly align?: "start" | "center" }): Footer {
  const code = o.withCode ? codeChip(c, width, o.size) : null;
  const deadline = fit(c, o.withDeadline ? c.deadline : "", c.bodyBold, width, { size: o.size, min: o.size * 0.75 });
  const hasDeadline = deadline.lines.length > 0;
  const gap = 0.9 * o.size * c.u;
  const side = code !== null && hasDeadline && code.width + gap + deadline.width <= width;
  const codeRow = code ? code.height : 0;
  const deadlineRow = hasDeadline ? capOf(deadline) + 0.24 * deadline.sizePx : 0;
  const firstRow = side ? Math.max(codeRow, deadlineRow) : codeRow + (code && hasDeadline ? 0.7 * o.size * c.u : 0) + deadlineRow;
  const rows = o.withItems === false ? itemRows({ ...c, items: [] }, width, o.size) : itemRows(c, width, o.size);
  const between = firstRow > 0 && rows.height > 0 ? 1.0 * o.size * c.u : 0;
  return {
    height: firstRow + between + rows.height,
    units(top, x1, x2, z) {
      const codeAndDeadline: Piece[][] = [];
      const start = o.align === "start";
      const mid = (x1 + x2) / 2;
      if (code) {
        const cx = side || start ? x1 + code.width / 2 : mid;
        const cy = top + (side ? firstRow / 2 : code.height / 2);
        codeAndDeadline.push(...codeUnits(c, code, "code", { x: cx, y: cy }, z, o.codeFill ?? c.accentInk, c.ink));
      }
      if (hasDeadline) {
        const line = deadline.lines[0]!;
        const cap = capOf(deadline);
        const baseline = side ? top + firstRow / 2 + cap / 2 : top + firstRow - deadlineRow + cap;
        const x = side ? x2 - line.width : start ? x1 : mid - line.width / 2;
        codeAndDeadline.push([textPiece(c, "deadline", deadline, line.text, { x, y: baseline }, o.deadlineFill ?? c.ink, "baseline-left", z)]);
      }
      const items = itemUnits(c, rows, "item", x1, x2, top + firstRow + between, z, c.muted, c.ink);
      return { codeAndDeadline, items };
    },
  };
}

// ─── offer-tag-pocket-percent ──────────────────────────────────────────────

const POCKET = { minWidth: 460, maxWidth: 780, padX: 66, padTop: 62, padBottom: 66, radius: 74, minHeight: 250, value: 150, valueMin: 64, previous: 46, detail: 36, gap: 18 } as const;
const POCKET_TAIL = { inset: 62, width: 80, height: 60 } as const;
const STRIP = { size: 36, padX: 0.7, padY: 0.52 } as const;
const POCKET_ITEMS = { size: 30, padX: 40, padY: 30, radius: 28, gap: 30 } as const;

function pocketPercent(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const inner = (POCKET.maxWidth - 2 * POCKET.padX) * u;
  const row = priceRow(c, inner, POCKET.value, POCKET.valueMin, POCKET.previous, { beat: introSpan(ph, 0.2, 0.78) });
  const detail = fit(c, c.detail, c.body, inner, { size: POCKET.detail, min: 28, lines: 2 });
  const width = Math.min(POCKET.maxWidth * u, Math.max(POCKET.minWidth * u, Math.max(row.width, detail.width) + 2 * POCKET.padX * u));
  const body = stack(c, [{ height: row.height, gap: 0 }, { height: heightOf(detail), gap: POCKET.gap }]);
  const height = Math.max(POCKET.minHeight * u, body.height + (POCKET.padTop + POCKET.padBottom) * u);

  // Strips: the headline across the top edge, the code and deadline hanging from the bottom edge on
  // the end side (clear of the tail).
  const headline = chip(c, c.headline, c.title, width - 100 * u, 40, STRIP.padX, STRIP.padY);
  const stripsX2 = width / 2 + 26 * u;
  const stripsMax = width - (POCKET_TAIL.inset + POCKET_TAIL.width + 30) * u + 26 * u;
  const code = chip(c, c.code, c.bodyBold, stripsMax, 34, 0.8, STRIP.padY, 0.07);
  const deadline = chip(c, c.deadline, c.bodyBold, stripsMax - (code ? 54 * u : 0), 32, STRIP.padX, STRIP.padY);
  const items = itemRows(c, width - 2 * POCKET_ITEMS.padX * u, POCKET_ITEMS.size);

  // Vertical layout relative to the pocket's top edge.
  const firstStrip = code ?? deadline;
  const codeCy = height;
  const deadlineCy = code && deadline ? height + code.height / 2 + deadline.height / 2 - 6 * u : height;
  const stripsBottom = firstStrip ? (deadline ? deadlineCy + deadline.height / 2 : codeCy + code!.height / 2) : height;
  const tailBottom = height + POCKET_TAIL.height * u;
  const itemsTop = Math.max(stripsBottom, tailBottom) + POCKET_ITEMS.gap * u;
  const itemsHeight = items.height > 0 ? items.height + 2 * POCKET_ITEMS.padY * u : 0;
  const top = headline ? -headline.height / 2 : 0;
  const bottom = itemsHeight > 0 ? itemsTop + itemsHeight : Math.max(stripsBottom, tailBottom);
  const y0 = c.centre.y - (top + bottom) / 2;
  const pocket = { x: c.centre.x, y: y0 + height / 2 };
  const left = c.centre.x - width / 2;

  const pieces: Piece[] = [];
  const expand = introSpan(ph, 0, 0.42);
  const leave = outroSpan(ph, 0.5, 1);
  pieces.push({
    ...shape(c, "pocket", 0, panelPath(width, height, POCKET.radius * u, { side: "bottom-left", inset: POCKET_TAIL.inset * u, width: POCKET_TAIL.width * u, height: POCKET_TAIL.height * u }), c.accent, still(c, pocket)),
    track: {
      x: [[ph.fromMs, pocket.x]],
      y: [[ph.fromMs, pocket.y]],
      sx: [[expand.startMs, 0.2], [expand.startMs + expand.durMs, 1, "outQuint"], [leave.startMs, 1], [leave.startMs + leave.durMs, 0.9, "in"]],
      sy: [[expand.startMs, 0.62], [expand.startMs + expand.durMs, 1, "outQuint"], [leave.startMs, 1], [leave.startMs + leave.durMs, 0.9, "in"]],
      o: [[expand.startMs, 0], [expand.startMs + expand.durMs * 0.3, 1], [leave.startMs, 1], [leave.startMs + leave.durMs, 0]],
    },
  });

  // Inside: the value (counting up) and the previous price on one row, the detail below, centred.
  const contentTop = y0 + (height - body.height) / 2;
  const rowX1 = c.centre.x - row.width / 2;
  const baseline = contentTop + row.cap;
  const price = drawPrice(c, row, rowX1, baseline, {
    id: "price",
    z: 1,
    valueFill: c.onAccent,
    previousFill: c.onAccentMuted,
    strikeFill: c.onAccent,
        strike: introSpan(ph, 0.62, 0.82),
    strikeExit: outroSpan(ph, 0, 0.2),
  });
  pieces.push(...price.strike);
  const detailUnits = lineUnits(c, "detail", detail, left + POCKET.padX * u, left + width - POCKET.padX * u, contentTop + body.tops[1]!, "center", c.onAccentMuted, 1);

  // Stickers.
  if (headline) pieces.push(...stickerPieces(c, headline, "headline", { x: c.centre.x, y: y0 }, 4, c.panel, c.ink, introSpan(ph, 0.4, 0.7), outroSpan(ph, 0.25, 0.5), -3));
  if (code) pieces.push(...stickerPieces(c, code, "code", { x: c.centre.x + stripsX2 - code.width / 2, y: y0 + codeCy }, 6, c.ink, contrastText(c.ink), introSpan(ph, 0.5, 0.8), outroSpan(ph, 0.2, 0.45), 2));
  if (deadline) pieces.push(...stickerPieces(c, deadline, "deadline", { x: c.centre.x + stripsX2 - deadline.width / 2 - (code ? 54 * u : 0), y: y0 + deadlineCy }, 8, c.panel, c.ink, introSpan(ph, 0.58, 0.88), outroSpan(ph, 0.15, 0.4), code ? -2 : 2));

  const groups: Group[] = [{ units: [price.value, price.previous, ...detailUnits], enter: introSpan(ph, 0.2, 0.5) }];
  if (itemsHeight > 0) {
    const plateTop = y0 + itemsTop;
    pieces.push(shape(c, "items:plate", 10, roundedRectPath(-width / 2, -itemsHeight / 2, width, itemsHeight, POCKET_ITEMS.radius * u), c.panel, moveTrack({ x: c.centre.x, y: plateTop + itemsHeight / 2 }, { move: { ...combine(rise(20 * u), fadeScale(0.96)), fadeShare: 0.5 }, beat: introSpan(ph, 0.55, 0.75) }, { move: combine(sink(8 * u), fade()), beat: leave })));
    groups.push({ units: itemUnits(c, items, "item", left + POCKET_ITEMS.padX * u, left + width - POCKET_ITEMS.padX * u, plateTop + POCKET_ITEMS.padY * u, 11, c.muted, c.ink), enter: introSpan(ph, 0.75, 1) });
  }
  pieces.push(...fadeGroups(c, groups));
  return finish(c, pieces);
}

// ─── offer-tag-price-drop-pennant ──────────────────────────────────────────

const PENNANT = { width: 580, radius: 22, point: 96, padTop: 54, padBottom: 34, padX: 56, eyebrow: 32, value: 172, valueMin: 72, previous: 50, detail: 34 } as const;
const BELOW = { gap: 30, chipGap: 18, size: 32, itemsPadX: 40, itemsPadY: 30, radius: 26, item: 30 } as const;

/** A pennant `width` × (`height` + `point`) whose top edge is at y = 0: rounded top corners, a V point at the bottom. */
function pennantPath(width: number, height: number, point: number, radius: number): PathCmd[] {
  const w = width / 2;
  const r = Math.min(radius, w, height / 2);
  const k = 0.5523 * r;
  return [
    ["M", -w + r, 0],
    ["L", w - r, 0],
    ["C", w - r + k, 0, w, r - k, w, r],
    ["L", w, height],
    ["L", 0, height + point],
    ["L", -w, height],
    ["L", -w, r],
    ["C", -w, r - k, -w + r - k, 0, -w + r, 0],
    ["Z"],
  ];
}

function priceDropPennant(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const width = PENNANT.width * u;
  const inner = width - 2 * PENNANT.padX * u;
  const eyebrow = fit(c, c.headline, c.bodyBold, inner, { size: PENNANT.eyebrow, min: 26, lines: 2, spacing: 0.12 });
  const previous = fit(c, c.previous, c.body, inner, { size: PENNANT.previous, min: 34 });
  // The price counts down from the previous price: only from a whole, uncut previous price, with one size that fits every state.
  const from = previous.truncated ? null : previousNumber(c);
  const counted = countedValue(c, inner, { size: PENNANT.value, min: PENNANT.valueMin }, from === null ? null : { beat: introSpan(ph, 0.38, 0.86), from });
  const value = counted.block;
  const detail = fit(c, c.detail, c.body, inner, { size: PENNANT.detail, min: 28, lines: 2 });
  const valueRow = value.lines.length > 0 ? capOf(value) + 0.2 * value.sizePx : 0;
  const previousRow = previous.lines.length > 0 ? capOf(previous) + 0.24 * previous.sizePx : 0;
  const body = stack(c, [
    { height: heightOf(eyebrow), gap: 0 },
    { height: valueRow, gap: 30 },
    { height: previousRow, gap: 22 },
    { height: heightOf(detail), gap: 18 },
  ]);
  const height = Math.max(200 * u, body.height + (PENNANT.padTop + PENNANT.padBottom) * u);
  const point = PENNANT.point * u;

  // Below the tip: the code and deadline stickers (side by side, or stacked), then the items card.
  const code = chip(c, c.code, c.bodyBold, width, BELOW.size, 0.7, 0.55, 0.1);
  const deadline = chip(c, c.deadline, c.bodyBold, width, BELOW.size, 0.7, 0.55);
  const side = code !== null && deadline !== null && code.width + deadline.width + BELOW.chipGap * u <= width;
  const chipsHeight = code && deadline ? (side ? Math.max(code.height, deadline.height) : code.height + deadline.height + BELOW.chipGap * u) : (code ?? deadline)?.height ?? 0;
  const items = itemRows(c, width - 2 * BELOW.itemsPadX * u, BELOW.item);
  const itemsHeight = items.height > 0 ? items.height + 2 * BELOW.itemsPadY * u : 0;
  const tip = height + point;
  const chipsTop = tip + BELOW.gap * u;
  const itemsTop = (chipsHeight > 0 ? chipsTop + chipsHeight : tip) + BELOW.gap * u;
  const bottom = itemsHeight > 0 ? itemsTop + itemsHeight : chipsHeight > 0 ? chipsTop + chipsHeight : tip;
  const y0 = c.centre.y - bottom / 2;
  const cx = c.centre.x;

  const pieces: Piece[] = [];
  const unfold = introSpan(ph, 0, 0.42);
  const retract = outroSpan(ph, 0.5, 1);
  pieces.push(shape(c, "pennant", 0, pennantPath(width, height, point, PENNANT.radius * u), c.accent, {
    x: [[ph.fromMs, cx]],
    y: [[ph.fromMs, y0]],
    sy: [[unfold.startMs, 0], [unfold.startMs + unfold.durMs, 1, "outBack"], [retract.startMs, 1], [retract.startMs + retract.durMs, 0, "in"]],
    o: [[retract.startMs + retract.durMs * 0.5, 1], [retract.startMs + retract.durMs, 0]],
  }, { shadows: [softShadow(u, 0.2)] }));

  const contentTop = y0 + PENNANT.padTop * u + (height - (PENNANT.padTop + PENNANT.padBottom) * u - body.height) / 2;
  const x1 = cx - inner / 2;
  const x2 = cx + inner / 2;
  const units: Unit[] = [...lineUnits(c, "eyebrow", eyebrow, x1, x2, contentTop + body.tops[0]!, "center", c.onAccent, 1)];
  const valueUnits: Unit[] = [];
  if (value.lines.length > 0) {
    const line = value.lines[0]!;
    const states = counted.states;
    const baseline = contentTop + body.tops[1]! + capOf(value);
    valueUnits.push(states.map((state, index) => textPiece(c, `value:${index}`, value, index === states.length - 1 ? line.text : state.text, { x: cx, y: baseline }, c.onAccent, "baseline-center", 1, { fromMs: index === 0 ? ph.fromMs : state.fromMs, toMs: state.toMs })));
  }
  if (previous.lines.length > 0) {
    const line = previous.lines[0]!;
    const baseline = contentTop + body.tops[2]! + capOf(previous);
    const px = cx - line.width / 2;
    valueUnits.push([textPiece(c, "previous", previous, line.text, { x: px, y: baseline }, c.onAccentMuted, "baseline-left", 1)]);
    const thick = Math.max(3 * u, previous.sizePx * 0.085);
    const over = 0.12 * previous.sizePx;
    const y = baseline - capOf(previous) * 0.45;
    pieces.push(shape(c, "strike", 2, capsulePath(0, 0, line.width + 2 * over, 0, thick), c.onAccent, still(c, { x: px - over, y }), {
      clip: wipeClip({ x1: px - over - thick, y1: y - 2 * thick, x2: px + line.width + over + thick, y2: y + 2 * thick }, "left", introSpan(ph, 0.62, 0.84), outroSpan(ph, 0, 0.2), "out"),
    }));
  }
  const detailUnits = lineUnits(c, "detail", detail, x1, x2, contentTop + body.tops[3]!, "center", c.onAccentMuted, 1);

  // Stickers below the tip pop at full opacity (they sit inside the pennant's shadow).
  const chipsY = y0 + chipsTop;
  if (code && deadline && side) {
    const total = code.width + BELOW.chipGap * u + deadline.width;
    pieces.push(...stickerPieces(c, code, "code", { x: cx - total / 2 + code.width / 2, y: chipsY + chipsHeight / 2 }, 4, c.ink, contrastText(c.ink), introSpan(ph, 0.66, 0.9), outroSpan(ph, 0.2, 0.45)));
    pieces.push(...stickerPieces(c, deadline, "deadline", { x: cx + total / 2 - deadline.width / 2, y: chipsY + chipsHeight / 2 }, 4, c.panel, c.ink, introSpan(ph, 0.72, 0.96), outroSpan(ph, 0.15, 0.4)));
  } else {
    if (code) pieces.push(...stickerPieces(c, code, "code", { x: cx, y: chipsY + code.height / 2 }, 4, c.ink, contrastText(c.ink), introSpan(ph, 0.66, 0.9), outroSpan(ph, 0.2, 0.45)));
    if (deadline) pieces.push(...stickerPieces(c, deadline, "deadline", { x: cx, y: chipsY + chipsHeight - deadline.height / 2 }, 4, c.panel, c.ink, introSpan(ph, 0.72, 0.96), outroSpan(ph, 0.15, 0.4)));
  }

  const groups: Group[] = [{ units, enter: introSpan(ph, 0.3, 0.4) }, { units: [...valueUnits, ...detailUnits], enter: introSpan(ph, 0.4, 0.62) }];
  if (itemsHeight > 0) {
    const plateCentre = { x: cx, y: y0 + itemsTop + itemsHeight / 2 };
    pieces.push(shape(c, "items:plate", 6, roundedRectPath(-width / 2, -itemsHeight / 2, width, itemsHeight, BELOW.radius * u), c.panel, popTrack(plateCentre, introSpan(ph, 0.7, 0.92), outroSpan(ph, 0.45, 0.7))));
    groups.push({ units: itemUnits(c, items, "item", cx - width / 2 + BELOW.itemsPadX * u, cx + width / 2 - BELOW.itemsPadX * u, y0 + itemsTop + BELOW.itemsPadY * u, 7, c.muted, c.ink), enter: introSpan(ph, 0.86, 1), rise: 0 });
  }
  pieces.push(...fadeGroups(c, groups));
  return finish(c, pieces);
}

// ─── offer-tag-fresh-arrival-hanger ────────────────────────────────────────

const HANGER = { width: 540, radius: 26, chamfer: 96, hole: 18, holeY: 72, padTop: 126, padX: 50, padBottom: 46, headline: 66, headlineMin: 42, value: 96, valueMin: 52, previous: 40, detail: 32, foot: 30, swing: 11 } as const;
const STRING = { length: 118, thick: 5, loop: 24, loopThick: 7, eyelet: 9 } as const;

/** A luggage tag `width` × `height` centred on (0, 0): chamfered top corners, a round hole at `holeY` below its top. */
function tagPath(width: number, height: number, chamfer: number, radius: number, hole: number, holeY: number): PathCmd[] {
  const w = width / 2;
  const h = height / 2;
  const outline = roundedPolygonPath([[-w + chamfer, -h], [w - chamfer, -h], [w, -h + chamfer], [w, h], [-w, h], [-w, -h + chamfer]], radius);
  return [...outline, ...arcPath(0, -h + holeY, hole, 360, 0), ["Z"]];
}

function freshArrivalHanger(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const width = HANGER.width * u;
  const inner = width - 2 * HANGER.padX * u;
  const headline = fit(c, c.headline, c.title, inner, { size: HANGER.headline, min: HANGER.headlineMin, lines: 2, lineHeight: 1.08 });
  const row = priceRow(c, inner, HANGER.value, HANGER.valueMin, HANGER.previous);
  const detail = fit(c, c.detail, c.body, inner, { size: HANGER.detail, min: 26, lines: 2 });
  const foot = footer(c, inner, { size: HANGER.foot, withCode: true, withDeadline: true });
  const perforation = foot.height > 0 ? 2 * 26 * u : 0;
  const body = stack(c, [
    { height: heightOf(headline), gap: 0 },
    { height: row.height, gap: 24 },
    { height: heightOf(detail), gap: 18 },
    { height: perforation + foot.height, gap: 8 },
  ]);
  const height = Math.max(HANGER.padTop * u + 120 * u, body.height + (HANGER.padTop + HANGER.padBottom) * u);
  const stringTop = STRING.length * u + STRING.loop * u;
  const total = stringTop + height;
  const top = c.centre.y - total / 2 + stringTop;
  const cx = c.centre.x;
  const tagCentre = { x: cx, y: top + height / 2 };
  const hole = { x: cx, y: top + HANGER.holeY * u };
  const pin = { x: cx, y: top - STRING.length * u };

  const pieces: Piece[] = [];
  // The loop pops first, the string runs down from it, then the tag swings in about its hole.
  pieces.push(shape(c, "loop", 0, ringPath(0, 0, STRING.loop * u, (STRING.loop - STRING.loopThick) * u), c.ink, popTrack({ x: pin.x, y: pin.y - (STRING.loop - STRING.loopThick / 2) * u }, introSpan(ph, 0, 0.2), outroSpan(ph, 0.62, 0.94))));
  const stringBox = { x1: cx - 10 * u, y1: pin.y - 4 * u, x2: cx + 10 * u, y2: hole.y + 4 * u };
  pieces.push(shape(c, "string", 1, capsulePath(0, 0, 0, hole.y - pin.y, STRING.thick * u), c.ink, still(c, pin), {
    clip: dropClip(stringBox, introSpan(ph, 0.06, 0.26), outroSpan(ph, 0.55, 0.85)),
  }));
  const swing = introSpan(ph, 0.12, 0.58);
  const fadeIn = introSpan(ph, 0.12, 0.24);
  const lift = outroSpan(ph, 0.45, 0.8);
  const tagOrigin = originFor(hole, tagCentre);
  const tagTrack: Track = {
    x: [[ph.fromMs, hole.x]],
    y: [[swing.startMs, hole.y - 30 * u], [swing.startMs + swing.durMs * 0.6, hole.y, "outQuint"], [lift.startMs, hole.y], [lift.startMs + lift.durMs, hole.y - 24 * u, "in"]],
    rz: [[swing.startMs, HANGER.swing], [swing.startMs + swing.durMs, 0, "outBack"]],
    o: [[fadeIn.startMs, 0], [fadeIn.startMs + fadeIn.durMs, 1], [lift.startMs, 1], [lift.startMs + lift.durMs, 0]],
  };
  pieces.push(shape(c, "tag", 0, tagPath(width, height, HANGER.chamfer * u, HANGER.radius * u, HANGER.hole * u, HANGER.holeY * u), c.panel, tagTrack, { origin: tagOrigin, shadows: [softShadow(u, 0.2)] }));
  // The eyelet: an accent ring round the hole, swinging with the tag. It pops at full opacity: its outline's hull spans the hole, where the tag covers nothing.
  const eyeletIn = introSpan(ph, 0.24, 0.4);
  const { o: _tagFade, ...tagGeometry } = tagTrack;
  const eyeletScale = [[eyeletIn.startMs, 0], [eyeletIn.startMs + eyeletIn.durMs, 1, "outBack"], [lift.startMs, 1], [lift.startMs + lift.durMs * 0.5, 0, "in"]] as const;
  const eyeletTrack: Track = { ...tagGeometry, sx: eyeletScale, sy: eyeletScale };
  pieces.push(shape(c, "eyelet", 2, ringPath(0, 0, (HANGER.hole + STRING.eyelet) * u, HANGER.hole * u), c.accent, eyeletTrack));

  const contentTop = top + HANGER.padTop * u + (height - (HANGER.padTop + HANGER.padBottom) * u - body.height) / 2;
  const x1 = cx - inner / 2;
  const x2 = cx + inner / 2;
  const headUnits = lineUnits(c, "headline", headline, x1, x2, contentTop + body.tops[0]!, "center", c.ink, 3);
  const price = drawPrice(c, row, cx - row.width / 2, contentTop + body.tops[1]! + row.cap, {
    id: "price",
    z: 3,
    valueFill: c.accentInk,
    previousFill: c.muted,
    strikeFill: c.ink,
    strike: introSpan(ph, 0.8, 0.96),
    strikeExit: outroSpan(ph, 0, 0.2),
  });
  pieces.push(...price.strike);
  const detailUnits = lineUnits(c, "detail", detail, x1, x2, contentTop + body.tops[2]!, "center", c.muted, 3);
  const groups: Group[] = [{ units: [...headUnits, price.value, price.previous, ...detailUnits], enter: introSpan(ph, 0.56, 0.8) }];
  if (foot.height > 0) {
    const perfY = contentTop + body.tops[3]! + perforation / 2;
    pieces.push(ruleWipe(c, "perforation", 3, dashLinePath(x1, x2, 14 * u, 10 * u, 4 * u), x1, x2, perfY, c.rule, introSpan(ph, 0.62, 0.82), outroSpan(ph, 0, 0.3)));
    const parts = foot.units(contentTop + body.tops[3]! + perforation, x1, x2, 3);
    groups.push({ units: [...parts.codeAndDeadline, ...parts.items], enter: introSpan(ph, 0.8, 1) });
  }
  pieces.push(...fadeGroups(c, groups));
  return finish(c, pieces);
}

// ─── offer-tag-coupon-stack ────────────────────────────────────────────────

const COUPON = { front: 640, back: 600, radius: 28, notch: 20, padX: 52, padTop: 48, padBottom: 44, minHeight: 270, eyebrow: 32, code: 84, codeMin: 40, value: 120, valueMin: 48, previous: 46, detail: 34, foot: 30, tilt: -3.5, overlap: 120, drop: 36 } as const;

/** A coupon `width` × `height` centred on (0, 0) with a semicircular bite from each side at `notchY` (none when null). */
function couponPath(width: number, height: number, radius: number, notchY: number | null, notch: number): PathCmd[] {
  if (notchY === null) return roundedRectPath(-width / 2, -height / 2, width, height, radius);
  const x1 = -width / 2;
  const x2 = width / 2;
  const y1 = -height / 2;
  const y2 = height / 2;
  const r = Math.min(radius, height / 4);
  const K = 0.5522847498307936;
  return [
    ["M", x1 + r, y1],
    ["L", x2 - r, y1],
    ["C", x2 - r + r * K, y1, x2, y1 + r - r * K, x2, y1 + r],
    ["L", x2, notchY - notch],
    ...arcPath(x2, notchY, notch, 270, 90).slice(1),
    ["L", x2, y2 - r],
    ["C", x2, y2 - r + r * K, x2 - r + r * K, y2, x2 - r, y2],
    ["L", x1 + r, y2],
    ["C", x1 + r - r * K, y2, x1, y2 - r + r * K, x1, y2 - r],
    ["L", x1, notchY + notch],
    ...arcPath(x1, notchY, notch, 90, -90).slice(1),
    ["L", x1, y1 + r],
    ["C", x1, y1 + r - r * K, x1 + r - r * K, y1, x1 + r, y1],
    ["Z"],
  ];
}

function couponStack(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const frontWidth = COUPON.front * u;
  const backWidth = COUPON.back * u;
  const inner = frontWidth - 2 * COUPON.padX * u;
  const backInner = backWidth - 2 * COUPON.padX * u;

  // The back slip's uncovered band: headline over the code.
  const eyebrow = fit(c, c.headline, c.bodyBold, backInner, { size: COUPON.eyebrow, min: 26, spacing: 0.12 });
  const codeText = fit(c, c.code, c.title, backInner, { size: COUPON.code, min: COUPON.codeMin, spacing: 0.06 });
  const band = stack(c, [{ height: eyebrow.lines.length > 0 ? capOf(eyebrow) : 0, gap: 0 }, { height: codeText.lines.length > 0 ? capOf(codeText) : 0, gap: 22 }]);
  const exposed = Math.max(96 * u, band.height + 2 * 40 * u);

  // The front slip: price, detail, then a torn-off footer with the deadline and the items.
  const row = priceRow(c, inner, COUPON.value, COUPON.valueMin, COUPON.previous, { beat: introSpan(ph, 0.6, 0.94) });
  const detail = fit(c, c.detail, c.body, inner, { size: COUPON.detail, min: 28, lines: 2 });
  const foot = footer(c, inner, { size: COUPON.foot, withCode: false, withDeadline: true, deadlineFill: c.accentInk });
  const head = stack(c, [{ height: row.height, gap: 0 }, { height: heightOf(detail), gap: 18 }]);
  const tear = foot.height > 0 ? 2 * 30 * u : 0;
  const content = head.height + tear + foot.height;
  const frontHeight = Math.max(COUPON.minHeight * u, content + (COUPON.padTop + COUPON.padBottom) * u);
  const backHeight = Math.min(frontHeight - 10 * u, exposed + COUPON.overlap * u);

  const total = exposed + frontHeight;
  const frontTop = c.centre.y - total / 2 + exposed;
  const front = { x: c.centre.x, y: frontTop + frontHeight / 2 };
  const frontStart = { x: front.x, y: front.y - COUPON.drop * u };
  const back = { x: c.centre.x - 14 * u, y: frontTop - exposed + backHeight / 2 };

  const pieces: Piece[] = [];
  const frontIn = introSpan(ph, 0, 0.2);
  const apart = introSpan(ph, 0.22, 0.6);
  const together = outroSpan(ph, 0.3, 0.62);
  const frontOut = outroSpan(ph, 0.62, 1);
  const headBottom = frontTop + COUPON.padTop * u + head.height + (frontHeight - (COUPON.padTop + COUPON.padBottom) * u - content) / 2;
  const notchY = foot.height > 0 ? headBottom + tear / 2 - front.y : null;
  pieces.push(shape(c, "front", 4, couponPath(frontWidth, frontHeight, COUPON.radius * u, notchY, COUPON.notch * u), c.panel, {
    x: [[ph.fromMs, front.x]],
    y: [[apart.startMs, frontStart.y], [apart.startMs + apart.durMs, front.y, "outQuint"], [together.startMs, front.y], [together.startMs + together.durMs, frontStart.y, "inOut"]],
    o: [[frontIn.startMs, 0], [frontIn.startMs + frontIn.durMs, 1], [frontOut.startMs, 1], [frontOut.startMs + frontOut.durMs, 0]],
  }, { shadows: [softShadow(u, 0.22)] }));

  // The back slip hides wholly behind the opaque front until they part, and returns there before the front fades.
  const backFrom = frontIn.startMs + frontIn.durMs;
  const backTo = together.startMs + together.durMs;
  const backTrack: Track = {
    x: [[apart.startMs, frontStart.x], [apart.startMs + apart.durMs, back.x, "outQuint"], [together.startMs, back.x], [together.startMs + together.durMs, frontStart.x, "inOut"]],
    y: [[apart.startMs, frontStart.y], [apart.startMs + apart.durMs, back.y, "outQuint"], [together.startMs, back.y], [together.startMs + together.durMs, frontStart.y, "inOut"]],
    rz: [[apart.startMs, 0], [apart.startMs + apart.durMs, COUPON.tilt, "outQuint"], [together.startMs, COUPON.tilt], [together.startMs + together.durMs, 0, "inOut"]],
  };
  pieces.push(shape(c, "back", 0, couponPath(backWidth, backHeight, COUPON.radius * u, null, 0), c.accent, backTrack, { fromMs: backFrom, toMs: backTo }));
  const bandTop = back.y - backHeight / 2 + (exposed - band.height) / 2;
  const eyebrowLine = eyebrow.lines[0];
  if (eyebrowLine) {
    const anchor = { x: back.x, y: bandTop + band.tops[0]! + capOf(eyebrow) };
    pieces.push(textPiece(c, "headline", eyebrow, eyebrowLine.text, anchor, c.onAccentMuted, "baseline-center", 1, { track: backTrack, origin: originFor(back, anchor), fromMs: backFrom, toMs: backTo }));
  }
  const codeLine = codeText.lines[0];
  if (codeLine) {
    const anchor = { x: back.x, y: bandTop + band.tops[1]! + capOf(codeText) };
    pieces.push(textPiece(c, "code", codeText, codeLine.text, anchor, c.onAccent, "baseline-center", 1, { track: backTrack, origin: originFor(back, anchor), fromMs: backFrom, toMs: backTo }));
  }

  const contentTop = headBottom - head.height;
  const x1 = c.centre.x - inner / 2;
  const x2 = c.centre.x + inner / 2;
  const price = drawPrice(c, row, c.centre.x - row.width / 2, contentTop + row.cap, {
    id: "price",
    z: 5,
    valueFill: c.ink,
    previousFill: c.muted,
    strikeFill: c.accentInk,
        strike: introSpan(ph, 0.8, 0.98),
    strikeExit: outroSpan(ph, 0, 0.2),
  });
  pieces.push(...price.strike);
  const detailUnits = lineUnits(c, "detail", detail, x1, x2, contentTop + head.tops[1]!, "center", c.muted, 5);
  const groups: Group[] = [{ units: [price.value, price.previous, ...detailUnits], enter: introSpan(ph, 0.6, 0.8) }];
  if (foot.height > 0) {
    const perfY = headBottom + tear / 2;
    pieces.push(ruleWipe(c, "perforation", 5, dashLinePath(c.centre.x - frontWidth / 2 + (COUPON.notch + 14) * u, c.centre.x + frontWidth / 2 - (COUPON.notch + 14) * u, 14 * u, 10 * u, 4 * u), x1, x2 + 40 * u, perfY, c.rule, introSpan(ph, 0.66, 0.84), outroSpan(ph, 0, 0.3)));
    const parts = foot.units(headBottom + tear, x1, x2, 5);
    groups.push({ units: [...parts.codeAndDeadline, ...parts.items], enter: introSpan(ph, 0.8, 1) });
  }
  pieces.push(...fadeGroups(c, groups, outroSpan(ph, 0, 0.3)));
  return finish(c, pieces);
}

// ─── offer-tag-offer-receipt ───────────────────────────────────────────────

const RECEIPT = { width: 620, radius: 24, tooth: 34, depth: 16, padX: 52, padTop: 54, padBottom: 60, headline: 54, headlineMin: 36, detail: 30, item: 30, band: 96, bandMin: 52, previous: 40, bandPadY: 28, bandRadius: 18, foot: 30 } as const;

/** Each line's clip-wiped text piece: printed on from the start side at full opacity. */
function printLine(c: Ctx, id: string, block: TextBlock, index: number, x: number, baseline: number, fill: string, z: number, enter: Beat, exit: Beat): Piece {
  const line = block.lines[index]!;
  return { ...textPiece(c, id, block, line.text, { x, y: baseline }, fill, "baseline-left", z), clip: wipeClip(lineBox(block, x, line.width, baseline), "left", enter, exit, "out") };
}

function offerReceipt(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const width = RECEIPT.width * u;
  const inner = width - 2 * RECEIPT.padX * u;
  const headline = fit(c, c.headline, c.title, inner, { size: RECEIPT.headline, min: RECEIPT.headlineMin, lines: 2, lineHeight: 1.1 });
  const detail = fit(c, c.detail, c.body, inner, { size: RECEIPT.detail, min: 26, lines: 2 });
  const items = itemRows(c, inner, RECEIPT.item, 1.7);
  const bandInner = inner - 2 * 30 * u;
  const row = priceRow(c, bandInner, RECEIPT.band, RECEIPT.bandMin, RECEIPT.previous, { beat: introSpan(ph, 0.6, 0.92) });
  const bandHeight = row.height > 0 ? row.cap + 2 * RECEIPT.bandPadY * u : 0;
  const foot = footer(c, inner, { size: RECEIPT.foot, withCode: true, withDeadline: true, withItems: false, align: "start" });
  const perforation = foot.height > 0 ? 2 * 26 * u : 0;
  const body = stack(c, [
    { height: heightOf(headline), gap: 0 },
    { height: heightOf(detail), gap: 16 },
    { height: items.height, gap: 30 },
    { height: bandHeight, gap: 30 },
    { height: perforation + foot.height, gap: 10 },
  ]);
  const height = Math.max(240 * u, body.height + (RECEIPT.padTop + RECEIPT.padBottom) * u);
  const top = c.centre.y - height / 2;
  const cx = c.centre.x;
  const x1 = cx - inner / 2;
  const x2 = cx + inner / 2;
  const contentTop = top + RECEIPT.padTop * u;
  const at = (y: number) => Math.min(0.62, 0.12 + 0.5 * ((y - top) / height));

  const pieces: Piece[] = [];
  const unroll = introSpan(ph, 0, 0.55);
  const close = outroSpan(ph, 0.45, 1);
  const textExit = outroSpan(ph, 0, 0.45);
  pieces.push(shape(c, "receipt", 0, receiptPath(width, height, RECEIPT.radius * u, RECEIPT.tooth * u, RECEIPT.depth * u), c.panel, still(c, { x: cx, y: c.centre.y }), {
    shadows: [softShadow(u, 0.2)],
    clip: dropClip({ x1: cx - width / 2 - 90 * u, y1: top - 60 * u, x2: cx + width / 2 + 90 * u, y2: top + height + 110 * u }, unroll, close, "outQuint", "inOut"),
  }));
  const print = (id: string, block: TextBlock, blockTop: number, fill: string, z = 2) =>
    block.lines.map((line, index) => {
      const baseline = blockTop + line.baseline;
      const start = at(baseline);
      return printLine(c, `${id}:${index}`, block, index, lineAnchor(line, "start", x1, x2).x, baseline, fill, z, introSpan(ph, start, start + 0.22), textExit);
    });
  pieces.push(...print("headline", headline, contentTop + body.tops[0]!, c.ink));
  pieces.push(...print("detail", detail, contentTop + body.tops[1]!, c.muted));
  items.rows.forEach((item, index) => {
    const baseline = contentTop + body.tops[2]! + items.cap + index * items.pitch;
    const start = at(baseline);
    const enter = introSpan(ph, start, start + 0.22);
    if (item.label.lines[0]) pieces.push(printLine(c, `item:${index}:label`, item.label, 0, x1, baseline, c.muted, 2, enter, textExit));
    if (item.value.lines[0]) pieces.push(printLine(c, `item:${index}:value`, item.value, 0, x2 - item.value.width, baseline, c.ink, 2, enter, textExit));
  });
  if (bandHeight > 0) {
    const bandTop = contentTop + body.tops[3]!;
    const bandCentre = { x: cx, y: bandTop + bandHeight / 2 };
    pieces.push(shape(c, "band", 1, roundedRectPath(-inner / 2, -bandHeight / 2, inner, bandHeight, RECEIPT.bandRadius * u), c.accent, still(c, bandCentre), {
      clip: wipeClip({ x1: x1 - 2 * u, y1: bandTop - 2 * u, x2: x2 + 2 * u, y2: bandTop + bandHeight + 2 * u }, "left", introSpan(ph, 0.5, 0.72), outroSpan(ph, 0.2, 0.5), "outQuint"),
    }));
    const baseline = bandTop + RECEIPT.bandPadY * u + row.cap;
    const rowX1 = x1 + 30 * u;
    const valueLine = row.value.lines[0];
    const valueBox = lineBox(row.value, rowX1, row.valueWidth, baseline);
    const price = drawPrice(c, row, rowX1, baseline, {
      id: "price",
      z: 2,
      valueFill: c.onAccent,
      previousFill: c.onAccentMuted,
      strikeFill: c.onAccent,
            strike: introSpan(ph, 0.8, 0.96),
      strikeExit: outroSpan(ph, 0, 0.15),
      ...(valueLine ? { valueClip: wipeClip({ ...valueBox, x2: x2 }, "left", introSpan(ph, 0.6, 0.78), outroSpan(ph, 0, 0.3), "out") } : {}),
    });
    pieces.push(...price.value, ...price.strike);
    const prevLine = row.previous.lines[0];
    if (prevLine) {
      const px = rowX1 + row.valueWidth + row.gap;
      pieces.push({ ...price.previous[0]!, clip: wipeClip(lineBox(row.previous, px, prevLine.width, baseline), "left", introSpan(ph, 0.66, 0.8), outroSpan(ph, 0, 0.3), "out") });
    }
  }
  if (foot.height > 0) {
    const footTop = contentTop + body.tops[4]!;
    pieces.push(ruleWipe(c, "perforation", 2, dashLinePath(x1, x2, 12 * u, 9 * u, 4 * u), x1, x2, footTop + perforation / 2, c.rule, introSpan(ph, 0.66, 0.82), outroSpan(ph, 0, 0.3)));
    const parts = foot.units(footTop + perforation, x1, x2, 2);
    // Printed on at full opacity like the rest of the receipt: each part wipes from the start side.
    [...parts.codeAndDeadline, ...parts.items].forEach((unit, index) => {
      const start = Math.min(0.86, 0.76 + 0.04 * index);
      for (const piece of unit) {
        const box = piece.kind === "text"
          ? (() => {
              const m = c.measure(piece.text, piece.face, piece.sizePx, piece.letterSpacingEm);
              const x = piece.track.x![0]![1] - (piece.anchor === "baseline-center" ? m.advance / 2 : 0);
              return { x1: x - 0.45 * piece.sizePx, y1: piece.track.y![0]![1] - 1.15 * piece.sizePx, x2: x + m.advance + 0.45 * piece.sizePx, y2: piece.track.y![0]![1] + 0.45 * piece.sizePx };
            })()
          : { x1: x1 - 10 * u, y1: piece.track.y![0]![1] - 80 * u, x2: x2 + 10 * u, y2: piece.track.y![0]![1] + 80 * u };
        pieces.push({ ...piece, clip: wipeClip(box, "left", introSpan(ph, start, Math.min(1, start + 0.16)), textExit, "out") } as Piece);
      }
    });
  }
  return finish(c, pieces);
}

// ─── offer-tag-launch-switch ───────────────────────────────────────────────

const SWITCH = { width: 620, header: 128, headerRadius: 40, gap: 14, padX: 34, track: 132, trackHeight: 72, knob: 58, status: 34, stripRadius: 34, stripPadX: 46, stripPadTop: 42, stripPadBottom: 44, headline: 72, headlineMin: 42, value: 92, valueMin: 50, previous: 40, detail: 32, foot: 30 } as const;

function launchSwitch(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const width = SWITCH.width * u;
  const header = SWITCH.header * u;
  const trackW = SWITCH.track * u;
  const trackH = SWITCH.trackHeight * u;
  const statusMax = width - 2 * SWITCH.padX * u - trackW - 26 * u;
  const status = fit(c, c.deadline, c.bodyBold, statusMax, { size: SWITCH.status, min: 26 });
  const stripInner = width - 2 * SWITCH.stripPadX * u;
  const headline = fit(c, c.headline, c.title, stripInner, { size: SWITCH.headline, min: SWITCH.headlineMin, lines: 2, lineHeight: 1.06 });
  const row = priceRow(c, stripInner, SWITCH.value, SWITCH.valueMin, SWITCH.previous);
  const detail = fit(c, c.detail, c.body, stripInner, { size: SWITCH.detail, min: 26, lines: 2 });
  const foot = footer(c, stripInner, { size: SWITCH.foot, withCode: true, withDeadline: false, align: "start" });
  const body = stack(c, [
    { height: heightOf(headline), gap: 0 },
    { height: row.height, gap: 22 },
    { height: heightOf(detail), gap: 16 },
    { height: foot.height, gap: 30 },
  ]);
  const stripHeight = body.height > 0 ? body.height + (SWITCH.stripPadTop + SWITCH.stripPadBottom) * u : 0;
  const total = header + (stripHeight > 0 ? SWITCH.gap * u + stripHeight : 0);
  const top = c.centre.y - total / 2;
  const cx = c.centre.x;
  const headerCentre = { x: cx, y: top + header / 2 };
  const left = cx - width / 2;

  const pieces: Piece[] = [];
  pieces.push(shape(c, "header", 0, roundedRectPath(-width / 2, -header / 2, width, header, SWITCH.headerRadius * u), c.panel, moveTrack(headerCentre, { move: { ...combine(rise(30 * u), fadeScale(0.96)), fadeShare: 0.4 }, beat: introSpan(ph, 0, 0.3) }, { move: combine(sink(8 * u), fade()), beat: outroSpan(ph, 0.72, 1) })));

  // The switch: off track, knob; the accent track wipes on behind the knob as it travels to its active end.
  const hasStatus = status.lines.length > 0;
  const rowWidth = trackW + (hasStatus ? 26 * u + status.width : 0);
  const trackX1 = hasStatus ? left + SWITCH.padX * u : cx - rowWidth / 2;
  const trackCentre = { x: trackX1 + trackW / 2, y: headerCentre.y };
  const travel = introSpan(ph, 0.38, 0.62);
  const back = outroSpan(ph, 0.18, 0.44);
  const knobR = (SWITCH.knob * u) / 2;
  const offX = trackX1 + trackH / 2;
  const onX = trackX1 + trackW - trackH / 2;
  const trackPath = roundedRectPath(-trackW / 2, -trackH / 2, trackW, trackH, trackH / 2);
  const offTrack = shape(c, "track:off", 1, trackPath, mixColour(c.panel, c.ink, 0.24), still(c, trackCentre));
  pieces.push(shape(c, "track:on", 2, trackPath, c.accent, still(c, trackCentre), {
    clip: {
      x1: [[ph.fromMs, trackX1 - 2 * u]],
      y1: [[ph.fromMs, trackCentre.y - trackH / 2 - 2 * u]],
      x2: [[travel.startMs, trackX1 - 2 * u], [travel.startMs + travel.durMs, trackX1 + trackW + 2 * u, "outQuint"], [back.startMs, trackX1 + trackW + 2 * u], [back.startMs + back.durMs, trackX1 - 2 * u, "inOut"]],
      y2: [[ph.fromMs, trackCentre.y + trackH / 2 + 2 * u]],
    },
  }));
  const knob = shape(c, "knob", 3, ellipsePath(0, 0, knobR, knobR), c.panel, {
    x: [[travel.startMs, offX], [travel.startMs + travel.durMs, onX, "outQuint"], [back.startMs, onX], [back.startMs + back.durMs, offX, "inOut"]],
    y: [[ph.fromMs, trackCentre.y]],
  });
  const headerUnits: Unit[] = [[offTrack], [knob]];
  if (hasStatus) headerUnits.push([textPiece(c, "status", status, status.lines[0]!.text, { x: trackX1 + trackW + 26 * u, y: headerCentre.y + capOf(status) / 2 }, c.ink, "baseline-left", 1)]);
  pieces.push(...fadeGroups(c, [{ units: headerUnits, enter: introSpan(ph, 0.16, 0.38), rise: 0 }], outroSpan(ph, 0.46, 0.7)));

  if (stripHeight > 0) {
    const stripTop = top + header + SWITCH.gap * u;
    const stripCentre = { x: cx, y: stripTop + stripHeight / 2 };
    pieces.push(shape(c, "strip", 0, roundedRectPath(-width / 2, -stripHeight / 2, width, stripHeight, SWITCH.stripRadius * u), c.panel, still(c, stripCentre), {
      clip: dropClip({ x1: left - 4 * u, y1: stripTop - 2 * u, x2: left + width + 4 * u, y2: stripTop + stripHeight + 4 * u }, introSpan(ph, 0.5, 0.78), outroSpan(ph, 0.4, 0.75), "outQuint"),
    }));
    const contentTop = stripTop + SWITCH.stripPadTop * u;
    const x1 = left + SWITCH.stripPadX * u;
    const x2 = left + width - SWITCH.stripPadX * u;
    const headUnits = lineUnits(c, "headline", headline, x1, x2, contentTop + body.tops[0]!, "start", c.ink, 1);
    const price = drawPrice(c, row, x1, contentTop + body.tops[1]! + row.cap, {
      id: "price",
      z: 1,
      valueFill: c.accentInk,
      previousFill: c.muted,
      strikeFill: c.ink,
      strike: introSpan(ph, 0.86, 1),
      strikeExit: outroSpan(ph, 0, 0.18),
    });
    pieces.push(...price.strike);
    const detailUnits = lineUnits(c, "detail", detail, x1, x2, contentTop + body.tops[2]!, "start", c.muted, 1);
    const parts = foot.units(contentTop + body.tops[3]!, x1, x2, 1);
    pieces.push(...fadeGroups(c, [{ units: [...headUnits, price.value, price.previous, ...detailUnits, ...parts.codeAndDeadline, ...parts.items], enter: introSpan(ph, 0.66, 1) }], outroSpan(ph, 0, 0.38)));
  }
  return finish(c, pieces);
}

// ─── offer-tag-deadline-square ─────────────────────────────────────────────

const SQUARE = { side: 640, radius: 40, padX: 56, padTop: 58, padBottom: 54, eyebrow: 32, value: 210, valueMin: 80, block: 38, previous: 40, detail: 32, foot: 30, tilt: 3 } as const;

function deadlineSquare(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const side = SQUARE.side * u;
  const inner = side - 2 * SQUARE.padX * u;
  const eyebrow = fit(c, c.headline, c.bodyBold, inner, { size: SQUARE.eyebrow, min: 26, lines: 2, spacing: 0.1 });
  const counted = countedValue(c, inner, { size: SQUARE.value, min: SQUARE.valueMin }, { beat: introSpan(ph, 0.36, 0.84) });
  const value = counted.block;
  const deadline = chip(c, c.deadline, c.bodyBold, inner, SQUARE.block, 0.62, 0.5);
  // The base: previous price and detail share a row when they fit, the code chip on the end side.
  const previous = fit(c, c.previous, c.body, inner * 0.45, { size: SQUARE.previous, min: 30 });
  const detailMax = inner - (previous.lines.length > 0 ? previous.width + 22 * u : 0);
  const detail = fit(c, c.detail, c.body, detailMax, { size: SQUARE.detail, min: 26, lines: 2 });
  const code = codeChip(c, inner, SQUARE.foot);
  const pricing = Math.max(previous.lines.length > 0 ? capOf(previous) + 0.24 * previous.sizePx : 0, heightOf(detail));
  const items = itemRows(c, inner, SQUARE.foot);
  const valueRow = value.lines.length > 0 ? capOf(value) + 0.12 * value.sizePx : 0;
  const upper = stack(c, [{ height: heightOf(eyebrow), gap: 0 }, { height: valueRow, gap: 26 }, { height: deadline?.height ?? 0, gap: 24 }]);
  const lowerRows = stack(c, [{ height: pricing, gap: 0 }, { height: code?.height ?? 0, gap: 22 }, { height: items.height, gap: 26 }]);
  const ruleGap = lowerRows.height > 0 ? 2 * 24 * u : 0;
  const content = upper.height + ruleGap + lowerRows.height;
  const height = Math.max(side, content + (SQUARE.padTop + SQUARE.padBottom) * u);
  const top = c.centre.y - height / 2;
  const cx = c.centre.x;
  const x1 = cx - inner / 2;
  const x2 = cx + inner / 2;
  const upperTop = top + SQUARE.padTop * u;
  // The base sits at the card's bottom; the space between the two groups absorbs a short offer.
  const lowerTop = top + height - SQUARE.padBottom * u - lowerRows.height;

  const pieces: Piece[] = [];
  const cardIn = introSpan(ph, 0, 0.32);
  pieces.push(shape(c, "card", 0, roundedRectPath(-side / 2, -height / 2, side, height, SQUARE.radius * u), c.panel, {
    ...moveTrack(c.centre, { move: { ...combine(rise(60 * u), fadeScale(0.94)), fadeShare: 0.32 }, beat: cardIn }, { move: combine(sink(16 * u), shrink(0.96)), beat: outroSpan(ph, 0.5, 1) }),
    rz: [[cardIn.startMs, SQUARE.tilt], [cardIn.startMs + cardIn.durMs, 0, "outBack"]],
  }, { shadows: [softShadow(u)] }));

  const groups: Group[] = [{ units: lineUnits(c, "eyebrow", eyebrow, x1, x2, upperTop + upper.tops[0]!, "start", c.accentInk, 1), enter: introSpan(ph, 0.32, 0.42) }];
  const valueLine = value.lines[0];
  if (valueLine) {
    const baseline = upperTop + upper.tops[1]! + capOf(value);
    const wipe = introSpan(ph, 0.36, 0.64);
    const box = { x1: x1 - 20 * u, y1: baseline - 1.05 * value.sizePx, x2: x2 + 20 * u, y2: baseline + 0.3 * value.sizePx };
    const states = counted.states;
    const track: Track = { x: [[ph.fromMs, x1]], y: [[wipe.startMs, baseline + 0.5 * value.sizePx], [wipe.startMs + wipe.durMs, baseline, "outQuint"]] };
    states.forEach((state, index) => {
      pieces.push({
        ...textPiece(c, `value:${index}`, value, index === states.length - 1 ? valueLine.text : state.text, { x: x1, y: baseline }, c.ink, "baseline-left", 1, { track, fromMs: index === 0 ? ph.fromMs : state.fromMs, toMs: state.toMs }),
        clip: upClip(box, wipe, outroSpan(ph, 0, 0.3)),
      });
    });
  }
  if (deadline) {
    const at = { x: x1 + deadline.width / 2, y: upperTop + upper.tops[2]! + deadline.height / 2 };
    pieces.push(...stickerPieces(c, deadline, "deadline", at, 2, c.accent, c.onAccent, introSpan(ph, 0.56, 0.8), outroSpan(ph, 0.2, 0.45), 0, 0.24));
  }
  if (lowerRows.height > 0) {
    const ruleY = lowerTop - ruleGap / 2;
    pieces.push(ruleWipe(c, "rule", 1, roundedRectPath(x1, -1.5 * u, inner, 3 * u, 1.5 * u), x1, x2, ruleY, c.rule, introSpan(ph, 0.6, 0.8), outroSpan(ph, 0, 0.3)));
    const units: Unit[] = [];
    const prevLine = previous.lines[0];
    if (prevLine) {
      const baseline = lowerTop + capOf(previous);
      units.push([textPiece(c, "previous", previous, prevLine.text, { x: x1, y: baseline }, c.muted, "baseline-left", 1)]);
      const thick = Math.max(3 * u, previous.sizePx * 0.085);
      const over = 0.12 * previous.sizePx;
      const y = baseline - capOf(previous) * 0.45;
      pieces.push(shape(c, "strike", 2, capsulePath(0, 0, prevLine.width + 2 * over, 0, thick), c.accentInk, still(c, { x: x1 - over, y }), {
        clip: wipeClip({ x1: x1 - over - thick, y1: y - 2 * thick, x2: x1 + prevLine.width + over + thick, y2: y + 2 * thick }, "left", introSpan(ph, 0.84, 1), outroSpan(ph, 0, 0.2), "out"),
      }));
    }
    const detailX1 = prevLine ? x1 + previous.width + 22 * u : x1;
    units.push(...lineUnits(c, "detail", detail, detailX1, x2, lowerTop + (prevLine ? capOf(previous) - capOf(detail) : 0), "start", c.ink, 1));
    if (code) units.push(...codeUnits(c, code, "code", { x: x1 + code.width / 2, y: lowerTop + lowerRows.tops[1]! + code.height / 2 }, 1, c.accentInk, c.ink));
    units.push(...itemUnits(c, items, "item", x1, x2, lowerTop + lowerRows.tops[2]!, 1, c.muted, c.ink));
    groups.push({ units, enter: introSpan(ph, 0.66, 1) });
  }
  pieces.push(...fadeGroups(c, groups));
  return finish(c, pieces);
}

// ─── offer-tag-new-stamp ───────────────────────────────────────────────────

const STAMP = { padX: 62, padY: 52, minWidth: 380, maxWidth: 760, radius: 16, inset: 16, frame: 7, slab: 18, headline: 96, headlineMin: 52, tilt: -4, land: 1.24, fromTilt: -12 } as const;
const INFO = { width: 660, radius: 30, padX: 48, padTop: 40, padBottom: 40, gap: 46, detail: 38, value: 84, valueMin: 46, previous: 38, foot: 30 } as const;

function newStamp(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const headline = fit(c, c.headline, c.title, (STAMP.maxWidth - 2 * STAMP.padX) * u, { size: STAMP.headline, min: STAMP.headlineMin, lines: 2, lineHeight: 1.02, spacing: 0.02 });
  const stampW = Math.min(STAMP.maxWidth * u, Math.max(STAMP.minWidth * u, headline.width + 2 * STAMP.padX * u));
  const stampH = Math.max(150 * u, heightOf(headline) - 0.24 * headline.sizePx + 2 * STAMP.padY * u);
  const infoWidth = INFO.width * u;
  const inner = infoWidth - 2 * INFO.padX * u;
  const detail = fit(c, c.detail, c.body, inner, { size: INFO.detail, min: 30, lines: 2 });
  const row = priceRow(c, inner, INFO.value, INFO.valueMin, INFO.previous);
  const foot = footer(c, inner, { size: INFO.foot, withCode: true, withDeadline: true });
  const rule = foot.height > 0 && (heightOf(detail) > 0 || row.height > 0) ? 2 * 22 * u : 0;
  const body = stack(c, [{ height: heightOf(detail), gap: 0 }, { height: row.height, gap: 20 }, { height: rule + foot.height, gap: 4 }]);
  const infoHeight = body.height > 0 ? body.height + (INFO.padTop + INFO.padBottom) * u : 0;
  // The stamp's turned footprint: its tilt lifts one bottom corner and drops the other.
  const drop = (stampW / 2) * Math.sin((Math.abs(STAMP.tilt) * Math.PI) / 180);
  const stampBlock = stampH + STAMP.slab * u + drop;
  const total = stampBlock + (infoHeight > 0 ? INFO.gap * u + infoHeight : 0);
  const top = c.centre.y - total / 2;
  const cx = c.centre.x;
  const stamp = { x: cx - (STAMP.slab * u) / 2, y: top + drop / 2 + stampH / 2 };

  const pieces: Piece[] = [];
  const land = introSpan(ph, 0, 0.4);
  const geometry: Track = {
    x: [[ph.fromMs, stamp.x]],
    y: [[ph.fromMs, stamp.y]],
    sx: [[land.startMs, STAMP.land], [land.startMs + land.durMs, 1, "outQuint"]],
    sy: [[land.startMs, STAMP.land], [land.startMs + land.durMs, 1, "outQuint"]],
    rz: [[land.startMs, STAMP.fromTilt], [land.startMs + land.durMs, STAMP.tilt, "outBack"]],
  };
  const plateIn = introSpan(ph, 0, 0.1);
  const plateOut = outroSpan(ph, 0.75, 1);
  pieces.push(shape(c, "plate", 1, roundedRectPath(-stampW / 2, -stampH / 2, stampW, stampH, STAMP.radius * u), c.panel, { ...geometry, o: fadeFrames(plateIn, plateOut) }));
  const slab = shape(c, "slab", 0, roundedRectPath(-stampW / 2 + STAMP.slab * u, -stampH / 2 + STAMP.slab * u, stampW, stampH, STAMP.radius * u), c.accent, geometry);
  const frame = shape(c, "frame", 2, outlineRingPath(stampW - 2 * STAMP.inset * u, stampH - 2 * STAMP.inset * u, (STAMP.radius - 6) * u, STAMP.frame * u), c.accent, geometry);
  const headTop = stamp.y - (heightOf(headline) - 0.24 * headline.sizePx) / 2;
  const headUnits: Unit[] = headline.lines.map((line, index) => {
    const anchor = { x: stamp.x, y: headTop + line.baseline };
    return [textPiece(c, `headline:${index}`, headline, line.text, anchor, c.ink, "baseline-center", 3, { track: geometry, origin: originFor(stamp, anchor) })];
  });
  const stampExit = outroSpan(ph, 0.5, 0.75);
  pieces.push(...fadeGroups(c, [{ units: [[slab], [frame]], enter: introSpan(ph, 0.1, 0.22), rise: 0 }, { units: headUnits, enter: introSpan(ph, 0.22, 0.34), rise: 0 }], stampExit));

  if (infoHeight > 0) {
    const infoTop = top + stampBlock + INFO.gap * u;
    const infoCentre = { x: cx, y: infoTop + infoHeight / 2 };
    pieces.push(shape(c, "info", 4, roundedRectPath(-infoWidth / 2, -infoHeight / 2, infoWidth, infoHeight, INFO.radius * u), c.panel, moveTrack(infoCentre, { move: { ...combine(rise(36 * u), fadeScale(0.96)), fadeShare: 0.4 }, beat: introSpan(ph, 0.36, 0.66) }, { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0.25, 0.5) }), { shadows: [softShadow(u, 0.2)] }));
    const contentTop = infoTop + INFO.padTop * u;
    const x1 = cx - inner / 2;
    const x2 = cx + inner / 2;
    const detailUnits = lineUnits(c, "detail", detail, x1, x2, contentTop + body.tops[0]!, "center", c.ink, 5);
    const price = drawPrice(c, row, cx - row.width / 2, contentTop + body.tops[1]! + row.cap, {
      id: "price",
      z: 5,
      valueFill: c.accentInk,
      previousFill: c.muted,
      strikeFill: c.ink,
      strike: introSpan(ph, 0.84, 1),
      strikeExit: outroSpan(ph, 0, 0.12),
    });
    pieces.push(...price.strike);
    const units: Unit[] = [...detailUnits, price.value, price.previous];
    if (foot.height > 0) {
      const footTop = contentTop + body.tops[2]!;
      if (rule > 0) pieces.push(ruleWipe(c, "rule", 5, roundedRectPath(x1, -1.5 * u, inner, 3 * u, 1.5 * u), x1, x2, footTop + rule / 2, c.rule, introSpan(ph, 0.64, 0.82), outroSpan(ph, 0, 0.2)));
      const parts = foot.units(footTop + rule, x1, x2, 5);
      units.push(...parts.codeAndDeadline, ...parts.items);
    }
    pieces.push(...fadeGroups(c, [{ units, enter: introSpan(ph, 0.58, 1) }], outroSpan(ph, 0, 0.24)));
  }
  return finish(c, pieces);
}

// ─── offer-tag-sold-seal ───────────────────────────────────────────────────

const SEAL = { budget: 900, radius: 250, bumps: 22, depth: 16, ring1: 224, ring1Thick: 6, ring2: 206, ring2Thick: 3, text: 186, headline: 84, headlineMin: 44, value: 56, valueMin: 34, previous: 34, states: 14 } as const;
const CONTEXT = { width: 620, radius: 28, padX: 44, padTop: 36, padBottom: 38, gap: 34, detail: 36, deadline: 32, foot: 30 } as const;

/** A scalloped disc centred on (0, 0): `bumps` rounded lobes reaching `radius`, notched `depth` deep between them, clockwise. */
function scallopPath(radius: number, bumps: number, depth: number): PathCmd[] {
  const valley = radius - depth;
  const step = 360 / bumps;
  const start = polar(0, 0, valley, -90);
  const path: PathCmd[] = [["M", start.x, start.y]];
  for (let index = 0; index < bumps; index++) {
    const a0 = -90 + index * step;
    const a1 = a0 + step;
    const reach = radius + depth * 0.32;
    const p1 = polar(0, 0, reach, a0 + step * 0.12);
    const p2 = polar(0, 0, reach, a1 - step * 0.12);
    const end = polar(0, 0, valley, a1);
    path.push(["C", p1.x, p1.y, p2.x, p2.y, end.x, end.y]);
  }
  path.push(["Z"]);
  return path;
}

function soldSeal(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const cardWidth = CONTEXT.width * u;
  const inner = cardWidth - 2 * CONTEXT.padX * u;
  const detail = fit(c, c.detail, c.body, inner, { size: CONTEXT.detail, min: 28, lines: 2 });
  const foot = footer(c, inner, { size: CONTEXT.foot, withCode: true, withDeadline: true, deadlineFill: c.accentInk });
  const body = stack(c, [{ height: heightOf(detail), gap: 0 }, { height: foot.height, gap: 18 }]);
  const cardHeight = body.height > 0 ? body.height + (CONTEXT.padTop + CONTEXT.padBottom) * u : 0;
  // A tall card shrinks the seal (to 80% at most), keeping the whole graphic within 900 u.
  const room = (SEAL.budget * u - (cardHeight > 0 ? CONTEXT.gap * u + cardHeight : 0)) / 2;
  const k = Math.max(0.8, Math.min(1, room / (SEAL.radius * u)));
  const radius = SEAL.radius * k * u;
  const textR = SEAL.text * k * u;
  // The value and the previous price share a row when neither is cut, else the previous price goes under the value.
  const side = priceRow(c, 1.55 * textR, SEAL.value * k, SEAL.valueMin, SEAL.previous * k);
  const split = side.value.truncated || side.previous.truncated;
  const empty = fit(c, "", c.body, 1, { size: SEAL.previous });
  const row = split ? rowOf(stillValue(c, fit(c, c.value, c.title, 1.5 * textR, { size: SEAL.value * k, min: 26 })), empty, 0) : side;
  const under = split ? rowOf(stillValue(c, empty), fit(c, c.previous, c.body, 1.3 * textR, { size: SEAL.previous * k, min: 22 }), 0) : rowOf(stillValue(c, empty), empty, 0);
  const headline = fit(c, c.headline, c.title, (row.height > 0 ? 1.62 : 1.68) * textR, { size: SEAL.headline * k, min: SEAL.headlineMin * k, lines: 2, lineHeight: 1.04 });
  const sealBody = stack(c, [{ height: heightOf(headline) - (headline.lines.length > 0 ? 0.24 * headline.sizePx : 0), gap: 0 }, { height: row.height, gap: 22 * k }, { height: under.height, gap: 10 * k }]);
  const total = 2 * radius + (cardHeight > 0 ? CONTEXT.gap * u + cardHeight : 0);
  const top = c.centre.y - total / 2;
  const cx = c.centre.x;
  const seal = { x: cx, y: top + radius };

  const pieces: Piece[] = [];
  const turnIn = introSpan(ph, 0, 0.42);
  const sealExit = outroSpan(ph, 0.5, 0.94);
  pieces.push(shape(c, "seal", 0, scallopPath(radius, SEAL.bumps, SEAL.depth * k * u), c.accent, { ...popTrack(seal, turnIn, sealExit), rz: [[turnIn.startMs, 20], [turnIn.startMs + turnIn.durMs, 0, "outQuint"]] }));
  // Two rings draw on round the settled seal (bounded arc states), then leave with it.
  const rings = [
    { id: "ring1", r: SEAL.ring1, thick: SEAL.ring1Thick, beat: introSpan(ph, 0.4, 0.74) },
    { id: "ring2", r: SEAL.ring2, thick: SEAL.ring2Thick, beat: introSpan(ph, 0.5, 0.86) },
  ];
  for (const ring of rings) {
    const outer = (ring.r * k + ring.thick / 2) * u;
    const innerR = (ring.r * k - ring.thick / 2) * u;
    const states = arcStates({ startMs: ring.beat.startMs, durMs: ring.beat.durMs, endMs: ph.toMs, maxStates: SEAL.states, ease: "inOut" });
    states.forEach((state, index) => {
      const last = index === states.length - 1;
      pieces.push(shape(c, `${ring.id}:${index}`, 1, last ? ringPath(0, 0, outer, innerR) : capsuleArcPath(0, 0, outer, innerR, -90, -90 + 360 * state.progress), c.onAccent, last ? moveTrack(seal, null, { move: shrinkOpaque(), beat: sealExit }) : still(c, seal), {
        fromMs: state.fromMs,
        toMs: last ? ph.toMs : state.toMs,
      }));
    });
  }
  const sealTop = seal.y - sealBody.height / 2;
  const units: Unit[] = lineUnits(c, "headline", headline, cx - textR, cx + textR, sealTop, "center", c.onAccent, 2);
  const price = drawPrice(c, row, cx - row.width / 2, sealTop + sealBody.tops[1]! + row.cap, {
    id: "price",
    z: 2,
    valueFill: c.onAccent,
    previousFill: c.onAccentMuted,
    strikeFill: c.onAccent,
    strike: introSpan(ph, 0.84, 1),
    strikeExit: outroSpan(ph, 0, 0.15),
  });
  const below = drawPrice(c, under, cx - under.width / 2, sealTop + sealBody.tops[2]! + under.cap, {
    id: "under",
    z: 2,
    valueFill: c.onAccent,
    previousFill: c.onAccentMuted,
    strikeFill: c.onAccent,
    strike: introSpan(ph, 0.84, 1),
    strikeExit: outroSpan(ph, 0, 0.15),
  });
  pieces.push(...price.strike, ...below.strike);
  units.push(price.value, price.previous, below.previous);
  const groups: Group[] = [{ units, enter: introSpan(ph, 0.44, 0.66) }];
  if (cardHeight > 0) {
    const cardTop = top + 2 * radius + CONTEXT.gap * u;
    const cardCentre = { x: cx, y: cardTop + cardHeight / 2 };
    pieces.push(shape(c, "card", 4, roundedRectPath(-cardWidth / 2, -cardHeight / 2, cardWidth, cardHeight, CONTEXT.radius * u), c.panel, moveTrack(cardCentre, { move: { ...combine(rise(30 * u), fadeScale(0.96)), fadeShare: 0.4 }, beat: introSpan(ph, 0.46, 0.72) }, { move: combine(sink(8 * u), fade()), beat: outroSpan(ph, 0.3, 0.6) }), { shadows: [softShadow(u, 0.18)] }));
    const contentTop = cardTop + CONTEXT.padTop * u;
    const x1 = cx - inner / 2;
    const x2 = cx + inner / 2;
    const cardUnits: Unit[] = lineUnits(c, "detail", detail, x1, x2, contentTop + body.tops[0]!, "center", c.ink, 5);
    if (foot.height > 0) {
      const parts = foot.units(contentTop + body.tops[1]!, x1, x2, 5);
      cardUnits.push(...parts.codeAndDeadline, ...parts.items);
    }
    groups.push({ units: cardUnits, enter: introSpan(ph, 0.68, 1) });
  }
  pieces.push(...fadeGroups(c, groups, outroSpan(ph, 0, 0.3)));
  return finish(c, pieces);
}

// ─── offer-tag-show-the-receipt ────────────────────────────────────────────

const SLIP = { width: 540, radius: 20, tooth: 30, depth: 14, padX: 46, padTop: 46, padBottom: 58, coin: 30, headline: 44, headlineMin: 30, item: 32, total: 34, value: 76, valueMin: 42, previous: 34, foot: 28 } as const;

function showTheReceipt(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const width = SLIP.width * u;
  const inner = width - 2 * SLIP.padX * u;
  const coin = SLIP.coin * u;
  const headline = fit(c, c.headline, c.title, inner - 2 * coin - 20 * u, { size: SLIP.headline, min: SLIP.headlineMin, lines: 2, lineHeight: 1.1 });
  const headerHeight = Math.max(2 * coin, heightOf(headline) - (headline.lines.length > 0 ? 0.24 * headline.sizePx : 0));
  const items = itemRows(c, inner, SLIP.item, 1.75);
  // The total row: its label (the detail) on the start side, the struck previous price and the value on the end side.
  const total = { beat: introSpan(ph, 0.64, 0.95) };
  const sideRow = priceRow(c, inner * 0.7, SLIP.value, SLIP.valueMin, SLIP.previous, total);
  const beside = wholeWordBlock({ text: c.detail, font: c.bodyBold, sizePx: SLIP.total * u, minSizePx: 26 * u, maxWidth: Math.max(1, inner - sideRow.width - (sideRow.width > 0 ? 24 * u : 0)), maxLines: 2, lineHeight: 1.16 }, c.measure);
  // A label that needs more than one line, or would be cut or broken mid-word, beside the price takes its own row above it.
  const stacked = sideRow.height > 0 && (beside.lines.length > 1 || beside.truncated || breaksWord(beside));
  const row = stacked ? priceRow(c, inner, SLIP.value, SLIP.valueMin, SLIP.previous, total) : sideRow;
  const label = stacked ? fit(c, c.detail, c.bodyBold, inner, { size: SLIP.total, min: 26, lines: 2 }) : beside;
  const labelHeight = heightOf(label);
  const totalRow = stacked ? labelHeight + 14 * u + row.height : Math.max(row.height, labelHeight);
  const foot = footer(c, inner, { size: SLIP.foot, withCode: true, withDeadline: true, withItems: false });
  const perforation = foot.height > 0 ? 2 * 24 * u : 0;
  const totalRule = totalRow > 0 ? 2 * 24 * u : 0;
  const body = stack(c, [
    { height: headerHeight, gap: 0 },
    { height: items.height, gap: 40 },
    { height: totalRule + totalRow, gap: 8 },
    { height: perforation + foot.height, gap: 8 },
  ]);
  const height = body.height + (SLIP.padTop + SLIP.padBottom) * u;
  const top = c.centre.y - height / 2;
  const cx = c.centre.x;
  const x1 = cx - inner / 2;
  const x2 = cx + inner / 2;
  const contentTop = top + SLIP.padTop * u;

  const pieces: Piece[] = [];
  pieces.push(shape(c, "receipt", 0, receiptPath(width, height, SLIP.radius * u, SLIP.tooth * u, SLIP.depth * u), c.panel, moveTrack(c.centre, { move: { ...combine(rise(44 * u), fadeScale(0.95)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.32) }, { move: combine(sink(12 * u), fade()), beat: outroSpan(ph, 0.5, 1) }), { shadows: [softShadow(u, 0.2)] }));

  // Header: a small vector coin and the headline beside it.
  const headerCy = contentTop + headerHeight / 2;
  const coinAt = { x: x1 + coin, y: headerCy };
  const coinDisc = shape(c, "coin", 1, ellipsePath(0, 0, coin, coin), c.accent, still(c, coinAt));
  const coinMark = shape(c, "coin:mark", 2, [...ringPath(0, 0, coin * 0.66, coin * 0.5), ...roundedRectPath(-coin * 0.09, -coin * 0.34, coin * 0.18, coin * 0.68, coin * 0.09)], c.onAccent, still(c, coinAt));
  const headTop = headerCy - (heightOf(headline) - (headline.lines.length > 0 ? 0.24 * headline.sizePx : 0)) / 2;
  const groups: Group[] = [{ units: [[coinDisc], [coinMark], ...lineUnits(c, "headline", headline, x1 + 2 * coin + 20 * u, x2, headTop, "start", c.ink, 1)], enter: introSpan(ph, 0.2, 0.34) }];

  // Cost rows wipe on one after another at full opacity.
  const rowsExit = outroSpan(ph, 0, 0.35);
  items.rows.forEach((item, index) => {
    const baseline = contentTop + body.tops[1]! + items.cap + index * items.pitch;
    const start = Math.min(0.5, 0.32 + 0.09 * index);
    const enter = introSpan(ph, start, start + 0.18);
    if (item.label.lines[0]) pieces.push(printLine(c, `item:${index}:label`, item.label, 0, x1, baseline, c.muted, 1, enter, rowsExit));
    if (item.value.lines[0]) pieces.push(printLine(c, `item:${index}:value`, item.value, 0, x2 - item.value.width, baseline, c.ink, 1, enter, rowsExit));
  });

  if (totalRow > 0) {
    const ruleY = contentTop + body.tops[2]! + totalRule / 2;
    pieces.push(ruleWipe(c, "total:rule", 1, roundedRectPath(x1, -2.5 * u, inner, 5 * u, 2.5 * u), x1, x2, ruleY, c.ink, introSpan(ph, 0.56, 0.74), outroSpan(ph, 0, 0.3)));
    const rowTop = contentTop + body.tops[2]! + totalRule;
    const baseline = stacked ? rowTop + labelHeight + 14 * u + row.cap : rowTop + Math.max(row.cap, label.lines.length > 0 ? capOf(label) : 0);
    const labelTop = stacked ? rowTop : baseline - (label.lines.length > 0 ? capOf(label) : 0);
    const labelUnits = label.lines.map((line, index): Unit => [textPiece(c, `total:label:${index}`, label, line.text, { x: x1, y: labelTop + line.baseline }, c.ink, "baseline-left", 1)]);
    const price = drawPrice(c, row, x2 - row.width, baseline, {
      id: "price",
      z: 1,
      valueFill: c.ink,
      previousFill: c.muted,
      strikeFill: c.accentInk,
            strike: introSpan(ph, 0.84, 1),
      strikeExit: outroSpan(ph, 0, 0.15),
    });
    pieces.push(...price.strike);
    groups.push({ units: [...labelUnits, price.value, price.previous], enter: introSpan(ph, 0.64, 0.8) });
  }
  if (foot.height > 0) {
    const footTop = contentTop + body.tops[3]!;
    pieces.push(ruleWipe(c, "perforation", 1, dashLinePath(x1, x2, 12 * u, 9 * u, 4 * u), x1, x2, footTop + perforation / 2, c.rule, introSpan(ph, 0.72, 0.88), outroSpan(ph, 0, 0.3)));
    const parts = foot.units(footTop + perforation, x1, x2, 1);
    groups.push({ units: [...parts.codeAndDeadline, ...parts.items], enter: introSpan(ph, 0.82, 1) });
  }
  pieces.push(...fadeGroups(c, groups));
  return finish(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "offer-tag-pocket-percent": pocketPercent,
  "offer-tag-price-drop-pennant": priceDropPennant,
  "offer-tag-fresh-arrival-hanger": freshArrivalHanger,
  "offer-tag-coupon-stack": couponStack,
  "offer-tag-offer-receipt": offerReceipt,
  "offer-tag-launch-switch": launchSwitch,
  "offer-tag-deadline-square": deadlineSquare,
  "offer-tag-new-stamp": newStamp,
  "offer-tag-sold-seal": soldSeal,
  "offer-tag-show-the-receipt": showTheReceipt,
};

export const offerTagProgram: GraphicProgram = {
  family: "offer-tag",
  build: (input) => (VARIANTS[input.variant] ?? pocketPercent)(input),
};
