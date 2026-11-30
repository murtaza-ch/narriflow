import { type Clip, ellipsePath, type Frames, mixColour, type PathCmd, type Piece, polygonPath, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import { captionTextDirection, type ResolvedGraphicField } from "@narriflow/validators";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  capsulePath,
  combine,
  contrastText,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  growClip,
  introSpan,
  layeredTracks,
  mirrorPieces,
  type Move,
  moveTrack,
  outlineRingPath,
  outroSpan,
  panel,
  panelPath,
  type Phases,
  phases,
  popOpaque,
  restBox,
  rise,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  softShadow,
  splitBeat,
  type TextBlock,
  type TextBlockLine,
  textBlock,
  wholeWordBlock,
  wipeClip,
} from "../kit";

/**
 * checklist: three actions with completion states, active detail and sequential reveals (families.md §27).
 *
 * Exactly three item slots. A state reads done / pending / no (any case); anything else is pending and
 * its text shows in a tag beside the row's indicator. A row collapses only when its label, detail and
 * state are all blank; a row without a label gets a neutral "Item N" caption. `activeItem` is rounded
 * and clamped to 1..3 (blank: no active row): the active row's detail expands, every other nonempty
 * detail stays a one-line subtitle, and every layout marks the active row.
 *
 * - `tick-the-essentials` (D073): a card rises, its rows reveal, each done box draws a two-stroke tick.
 * - `checklist-complete` (D074): a ruled sheet checks its rows in order, then stamps a large completion
 *   mark on its corner (the done count when the list is unfinished).
 * - `write-the-list` (D075): a numbered note; each line wipes in as a vector pencil travels down and
 *   marks the row; the pencil leaves after the last row settles.
 * - `notes-that-stack` (D076): three note cards slide out from behind one another into a stepped stack.
 * - `three-numbered-moves` (D077): connected number discs; rows enter in turn, then the active row's
 *   label is underlined.
 * - `survey-result-list` (D078): check, dash or cross verdicts stamp in; the done fraction settles in a
 *   corner tab.
 * - `settings-checklist` (D079): switch rows whose thumbs slide to the authored states in turn.
 * - `open-the-steps` (D081): numbered panels assemble, then the active panel opens to show its detail.
 * - `feedback-checklist` (S052): a sheet opens from a strip under a header band; verdict rings draw,
 *   then the active detail appears in a callout.
 * - `checklist-answer-card` (S076): an answer panel drops open under a question bubble.
 * - `checklist-completion` (P088): completed rows reveal, a large check replaces the progress dot and a
 *   DONE tab slides out beneath the card.
 *
 * Marks and plates are opaque (they pop by scale or arrive through clips); text fades only on an opaque
 * card that is not fading (`stacking.ts`). Every track settles by the intro's end. A right-to-left list
 * is laid out once and reflected (`mirrorPieces`). Layout in design units (1 u = 1 px on a 1080-wide 9:16
 * canvas at scale 1).
 */

const TIMING = { introMs: 800, outroMs: 300 } as const;
const ITEMS = 3;

const CARD = { radius: 32, padX: 48, padTop: 44, padBottom: 46, minHeight: 140 } as const;
const TITLE = { size: 48, min: 34, lines: 2, lineHeight: 1.12, gap: 32 } as const;
const LABEL = { size: 40, min: 28, lines: 2, lineHeight: 1.14 } as const;
const DETAIL_ACTIVE = { size: 30, min: 23, lines: 2, lineHeight: 1.22 } as const;
const DETAIL_COMPACT = { size: 27, min: 21, lines: 1, lineHeight: 1.2 } as const;
const DETAIL_GAP = 10;
const TAG = { size: 23, min: 18, padX: 14, height: 40, maxWidth: 190, gap: 16 } as const;
const ROW_GAP = 30;

/** Paint order. A tab tucked under the card sits below it; stamps and tabs that cross an edge sit above. */
const Z = { under: 0, underText: 1, card: 2, band: 3, plate: 4, rule: 5, mark: 6, glyph: 7, text: 8, over: 9, overText: 10, overGlyph: 11 } as const;

// ─── Items ───────────────────────────────────────────────────────────────────

export type ChecklistState = "done" | "pending" | "no";

export interface ChecklistItem {
  /** The slot, 1..3. */
  readonly n: number;
  readonly label: string;
  readonly detail: string;
  readonly state: ChecklistState;
  /** The entered state text when it is not done/pending/no, shown beside the indicator; else "". */
  readonly tag: string;
}

/** The present items in slot order: a row collapses only when its label, detail and state are all blank. */
export function checklistItems(fields: Readonly<Record<string, ResolvedGraphicField>>): ChecklistItem[] {
  const items: ChecklistItem[] = [];
  for (let n = 1; n <= ITEMS; n++) {
    const label = (fields[`item${n}Label`]?.text ?? "").trim();
    const detail = (fields[`item${n}Detail`]?.text ?? "").trim();
    const raw = (fields[`item${n}State`]?.text ?? "").trim();
    if (!label && !detail && !raw) continue;
    const key = raw.toLowerCase();
    const state: ChecklistState = key === "done" || key === "no" ? key : "pending";
    items.push({ n, label, detail, state, tag: key === "done" || key === "no" || key === "pending" ? "" : raw });
  }
  return items;
}

/** `activeItem` rounded and clamped to 1..3, or 0 when blank. */
export function activeItemNumber(fields: Readonly<Record<string, ResolvedGraphicField>>): number {
  const parsed = fields.activeItem?.number;
  if (!parsed) return 0;
  return Math.max(1, Math.min(ITEMS, Math.round(parsed.value)));
}

// ─── Context ─────────────────────────────────────────────────────────────────

interface Pt {
  readonly x: number;
  readonly y: number;
}

/** The colours a mark is drawn with on a surface (the card, or an accent note). */
interface Surface {
  readonly bg: string;
  readonly fg: string;
  readonly accent: string;
  readonly onAccent: string;
}

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly ph: Phases;
  readonly u: number;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly onAccent: string;
  /** Secondary text. */
  readonly muted: string;
  /** Pending marks, empty tracks. */
  readonly quiet: string;
  /** Hairlines and tag pills. */
  readonly faint: string;
  /** The active row's plate. */
  readonly tint: string;
  readonly surface: Surface;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly items: readonly ChecklistItem[];
  /** Index into `items` of the active row, or -1. */
  readonly active: number;
  /** The list reads right to left: it is laid out left to right and reflected. */
  readonly mirrored: boolean;
  readonly textExit: Beat;
  readonly markExit: Beat;
  readonly plateExit: Beat;
  readonly cardExit: Beat;
}

function context(input: GraphicBuildInput): Ctx {
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const panelColour = input.colours.panel!;
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  const items = checklistItems(input.fields);
  const activeNumber = activeItemNumber(input.fields);
  const directions = items.filter((item) => item.label).map((item) => captionTextDirection(item.label));
  const rtl = directions.filter((direction) => direction === "rtl").length;
  const ltr = directions.length - rtl;
  const title = (input.fields.title?.text ?? "").trim();
  const mirrored = rtl > ltr || (rtl === ltr && title !== "" && captionTextDirection(title) === "rtl");
  return {
    input,
    ph,
    u: input.u,
    panel: panelColour,
    ink,
    accent,
    onAccent: contrastText(accent),
    muted: mixColour(ink, panelColour, 0.42),
    quiet: mixColour(panelColour, ink, 0.24),
    faint: mixColour(panelColour, ink, 0.08),
    tint: mixColour(panelColour, accent, 0.11),
    surface: { bg: panelColour, fg: ink, accent, onAccent: contrastText(accent) },
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    items,
    active: items.findIndex((item) => item.n === activeNumber),
    mirrored,
    textExit: outroSpan(ph, 0, 0.4),
    markExit: outroSpan(ph, 0.1, 0.5),
    plateExit: outroSpan(ph, 0.15, 0.5),
    cardExit: outroSpan(ph, 0.5, 1),
  };
}

const endOf = (beat: Beat) => beat.startMs + beat.durMs;
const still = (fromMs: number, at: Pt): Track => ({ x: [[fromMs, at.x]], y: [[fromMs, at.y]] });
const capOf = (block: TextBlock) => (block.lines.length > 0 ? block.font.capHeight * block.sizePx : 0);

/** The done count over the present rows, "2/3". */
const doneFraction = (ctx: Ctx) => `${ctx.items.filter((item) => item.state === "done").length}/${ctx.items.length}`;
const allDone = (ctx: Ctx) => ctx.items.length > 0 && ctx.items.every((item) => item.state === "done");

// ─── Text ────────────────────────────────────────────────────────────────────

/** One line of text, placed; its pieces are made once every line of the graphic is known (one exit order). */
interface LineSpec {
  readonly id: string;
  readonly block: TextBlock;
  readonly line: TextBlockLine;
  readonly x: number;
  readonly anchor: "baseline-left" | "baseline-center";
  readonly y: number;
  readonly fill: string;
  readonly z: number;
  /** Rises into place over this beat (null: still). */
  readonly rise: Beat | null;
  /** Fades in over this beat (null: opaque, revealed by `clip`). */
  readonly fadeIn: Beat | null;
  readonly clip?: Clip;
  /** Moves down by `dy` over `beat` (a panel above it opened). */
  readonly shift?: Shift;
}

interface Shift {
  readonly beat: Beat;
  readonly dy: number;
}

interface Run {
  readonly id: string;
  readonly block: TextBlock;
  readonly x1: number;
  readonly x2: number;
  readonly top: number;
  readonly fill: string;
  readonly align?: "start" | "center";
  readonly z?: number;
}

/** Where a line sits between x1 and x2: `start` follows the line's direction, in the reflected layout too. */
function placeLine(ctx: Ctx, line: TextBlockLine, align: "start" | "center", x1: number, x2: number): { x: number; anchor: "baseline-left" | "baseline-center" } {
  if (align === "center") return { x: (x1 + x2) / 2, anchor: "baseline-center" };
  const right = (line.direction === "rtl") !== ctx.mirrored;
  return { x: right ? x2 - line.width : x1, anchor: "baseline-left" };
}

/** `runs` fading in line after line over `window` (no two lines partly transparent at once), rising over `riseBeat`. */
function addRuns(ctx: Ctx, lines: LineSpec[], runs: readonly Run[], window: Beat, riseBeat: Beat | null, shift?: Shift): void {
  const all = runs.flatMap((run) => run.block.lines.map((line, index) => ({ run, line, index })));
  const fades = splitBeat(window, all.map(() => 1));
  all.forEach(({ run, line, index }, k) => {
    const at = placeLine(ctx, line, run.align ?? "start", run.x1, run.x2);
    lines.push({ id: `${run.id}:${index}`, block: run.block, line, x: at.x, anchor: at.anchor, y: run.top + line.baseline, fill: run.fill, z: run.z ?? Z.text, rise: riseBeat, fadeIn: fades[k]!, ...(shift ? { shift } : {}) });
  });
}

/** `runs` written on line after line by a wipe in reading order over `window`, opaque throughout. */
function addWipedRuns(ctx: Ctx, lines: LineSpec[], runs: readonly Run[], window: Beat): void {
  const all = runs.flatMap((run) => run.block.lines.map((line, index) => ({ run, line, index })));
  const beats = splitBeat(window, all.map(({ line }) => Math.max(line.width, 1)));
  all.forEach(({ run, line, index }, k) => {
    const at = placeLine(ctx, line, run.align ?? "start", run.x1, run.x2);
    const size = run.block.sizePx;
    const y = run.top + line.baseline;
    const left = at.anchor === "baseline-center" ? at.x - line.width / 2 : at.x;
    const box = { x1: left - 0.3 * size, y1: y - 1.1 * size, x2: left + line.width + 0.3 * size, y2: y + 0.4 * size + 10 * ctx.u };
    const side = (line.direction === "rtl") !== ctx.mirrored ? "right" : "left";
    lines.push({ id: `${run.id}:${index}`, block: run.block, line, x: at.x, anchor: at.anchor, y, fill: run.fill, z: run.z ?? Z.text, rise: null, fadeIn: null, clip: wipeClip(box, side, beats[k]!, null, "inOut") });
  });
}

/** Frames moved by `shift.dy` from its beat on (the frames must hold still across the beat). */
function shifted(frames: Frames, shift: Shift): Frames {
  const start = shift.beat.startMs;
  const end = endOf(shift.beat);
  const before = frames.filter((frame) => frame[0] <= start);
  const value = (before[before.length - 1] ?? frames[0]!)[1];
  const after = frames.filter((frame) => frame[0] >= end).map(([t, v, ease]): readonly [number, number, Frames[number][2]?] => (ease ? [t, v + shift.dy, ease] : [t, v + shift.dy]));
  return [...before.filter((frame) => frame[0] < start), [start, value], [end, value + shift.dy, "inOut"], ...after] as Frames;
}

/** Every line's piece: fades in as placed, then the lines leave over the text exit, last line first. */
function textPieces(ctx: Ctx, lines: readonly LineSpec[]): Piece[] {
  const { input, u } = ctx;
  const turns = sequentialFades(ctx.textExit, ctx.textExit, lines.length);
  return lines.map((spec, index) => {
    const out = turns[index]!.fadeOut;
    const rest = { x: spec.x, y: spec.y };
    let track = moveTrack(rest, spec.rise ? { move: rise(12 * u), beat: spec.rise } : null, { move: combine(sink(8 * u), fade()), beat: ctx.textExit });
    if (spec.shift) track = { ...track, y: shifted(track.y!, spec.shift) };
    track = { ...track, o: spec.fadeIn ? fadeFrames(spec.fadeIn, out) : [[out.startMs, 1], [endOf(out), 0]] };
    const piece = blockTextPiece(spec.block, { id: spec.id, z: spec.z, fromMs: input.fromMs, toMs: input.toMs, text: spec.line.text, fill: spec.fill, anchor: spec.anchor, track, language: input.language });
    return spec.clip ? { ...piece, clip: spec.shift ? shiftedClip(spec.clip, spec.shift) : spec.clip } : piece;
  });
}

const shiftedClip = (clip: Clip, shift: Shift): Clip => ({ ...clip, y1: shifted(clip.y1, shift), y2: shifted(clip.y2, shift) });

// ─── Marks ───────────────────────────────────────────────────────────────────

type Glyph = "check" | "cross" | "dash";
/** box: a checkbox; disc: a filled verdict disc; outline: a ring; bare: the glyph alone (a small ring when pending). */
type MarkShape = "box" | "disc" | "outline" | "bare";

/** A glyph's pen strokes for a mark `s` px across, centred on (0, 0), in drawing order. */
function glyphStrokes(glyph: Glyph, s: number): (readonly [number, number, number, number])[] {
  switch (glyph) {
    case "check":
      return [[-0.25 * s, 0.02 * s, -0.07 * s, 0.2 * s], [-0.07 * s, 0.2 * s, 0.27 * s, -0.19 * s]];
    case "cross":
      return [[-0.17 * s, -0.17 * s, 0.17 * s, 0.17 * s], [0.17 * s, -0.17 * s, -0.17 * s, 0.17 * s]];
    case "dash":
      return [[-0.18 * s, 0, 0.18 * s, 0]];
  }
}

interface GlyphOptions {
  readonly id: string;
  readonly z: number;
  readonly centre: Pt;
  readonly size: number;
  readonly glyph: Glyph;
  readonly colour: string;
  /** The strokes draw on one after another over this beat. */
  readonly draw: Beat;
  readonly exit: Beat;
  /** A still turn, degrees (a stamp). */
  readonly rz?: number;
  readonly shift?: Shift;
}

/**
 * A glyph drawn as pen strokes, each a round-capped capsule written on by a wipe along its direction,
 * opaque throughout; it shrinks away into its centre. A check reads left to right in the reflected
 * layout too (its strokes are reflected in advance).
 */
function glyphPieces(ctx: Ctx, options: GlyphOptions): ShapePiece[] {
  const { input } = ctx;
  const flip = options.glyph === "check" && ctx.mirrored ? -1 : 1;
  const width = 0.13 * options.size;
  const strokes = glyphStrokes(options.glyph, options.size).map(([ax, ay, bx, by]) => [ax * flip, ay, bx * flip, by] as const);
  const weights = options.glyph === "check" ? [0.4, 0.6] : strokes.map(() => 1);
  const beats = splitBeat(options.draw, weights);
  const angle = ((options.rz ?? 0) * Math.PI) / 180;
  const turn = (x: number, y: number): Pt => ({ x: options.centre.x + x * Math.cos(angle) - y * Math.sin(angle), y: options.centre.y + x * Math.sin(angle) + y * Math.cos(angle) });
  const side = options.glyph === "cross" ? "top" : flip === -1 ? "right" : "left";
  const base = moveTrack(options.centre, null, { move: shrinkOpaque(), beat: options.exit });
  const track: Track = { ...base, ...(options.rz ? { rz: [[input.fromMs, options.rz]] as Frames } : {}), ...(options.shift ? { y: shifted(base.y!, options.shift) } : {}) };
  return strokes.map(([ax, ay, bx, by], index) => {
    const a = turn(ax, ay);
    const b = turn(bx, by);
    const pad = width / 2 + ctx.u;
    const box = { x1: Math.min(a.x, b.x) - pad, y1: Math.min(a.y, b.y) - pad, x2: Math.max(a.x, b.x) + pad, y2: Math.max(a.y, b.y) + pad };
    const clip = wipeClip(box, side, beats[index]!, null, "out");
    return {
      id: `${options.id}:${index}`,
      kind: "shape",
      z: options.z,
      fromMs: input.fromMs,
      toMs: input.toMs,
      track,
      clip: options.shift ? shiftedClip(clip, options.shift) : clip,
      path: capsulePath(ax, ay, bx, by, width),
      fill: { colour: options.colour },
    };
  });
}

interface MarkOptions {
  readonly id: string;
  readonly centre: Pt;
  readonly size: number;
  readonly shape: MarkShape;
  readonly state: ChecklistState;
  /** The mark's base pops in over this beat; its glyph then draws over `draw`. */
  readonly pop: Beat;
  readonly draw: Beat;
  readonly exit: Beat;
  readonly surface: Surface;
  readonly z?: number;
  /** Pop with a stamp: from a little larger, settling turned. */
  readonly move?: Move;
  readonly shift?: Shift;
}

const discRing = (s: number, thickness: number): PathCmd[] => outlineRingPath(s, s, s / 2, thickness);

/** A row's indicator: its base (box, disc, ring) and its state glyph (check, dash or cross). */
function markPieces(ctx: Ctx, options: MarkOptions): ShapePiece[] {
  const { input } = ctx;
  const { size: s, surface, state } = options;
  const quiet = mixColour(surface.bg, surface.fg, 0.24);
  const muted = mixColour(surface.fg, surface.bg, 0.42);
  const z = options.z ?? Z.mark;
  let base: { path: PathCmd[]; colour: string } | null = null;
  let glyph: { glyph: Glyph; colour: string; size: number } | null = null;
  switch (options.shape) {
    case "box":
      if (state === "done") {
        base = { path: roundedRectPath(-s / 2, -s / 2, s, s, 0.26 * s), colour: surface.accent };
        glyph = { glyph: "check", colour: surface.onAccent, size: s };
      } else {
        base = { path: outlineRingPath(s, s, 0.26 * s, 0.085 * s), colour: state === "no" ? muted : quiet };
        if (state === "no") glyph = { glyph: "cross", colour: muted, size: s };
      }
      break;
    case "disc":
      base = { path: ellipsePath(0, 0, s / 2), colour: state === "done" ? surface.accent : state === "no" ? muted : quiet };
      glyph = state === "done" ? { glyph: "check", colour: surface.onAccent, size: s } : state === "no" ? { glyph: "cross", colour: contrastText(muted), size: s } : { glyph: "dash", colour: muted, size: s };
      break;
    case "outline":
      base = { path: discRing(s, 0.085 * s), colour: state === "done" ? surface.accent : state === "no" ? muted : quiet };
      glyph = { glyph: state === "done" ? "check" : state === "no" ? "cross" : "dash", colour: state === "done" ? surface.accent : muted, size: s };
      break;
    case "bare":
      if (state === "pending") base = { path: discRing(0.62 * s, 0.1 * s), colour: mixColour(surface.bg, surface.fg, 0.34) };
      else glyph = { glyph: state === "done" ? "check" : "cross", colour: state === "done" ? surface.accent : muted, size: state === "done" ? 1.15 * s : 0.95 * s };
      break;
  }
  const pieces: ShapePiece[] = [];
  if (base) {
    const track = moveTrack(options.centre, { move: options.move ?? popOpaque(0), beat: options.pop }, { move: shrinkOpaque(), beat: options.exit });
    pieces.push({ id: options.id, kind: "shape", z, fromMs: input.fromMs, toMs: input.toMs, track: options.shift ? { ...track, y: shifted(track.y!, options.shift) } : track, path: base.path, fill: { colour: base.colour } });
  }
  if (glyph) {
    pieces.push(...glyphPieces(ctx, { id: `${options.id}:glyph`, z: z + 1, centre: options.centre, size: glyph.size, glyph: glyph.glyph, colour: glyph.colour, draw: options.draw, exit: options.exit, ...(options.shift ? { shift: options.shift } : {}) }));
  }
  return pieces;
}

// ─── Rows ────────────────────────────────────────────────────────────────────

interface RowOptions {
  /** Leading column width (a mark or number), 0 for none, and the gap after it. */
  readonly lead: number;
  readonly leadGap: number;
  /** Trailing column width (a mark or switch), 0 for none, and the gap before it. */
  readonly trail: number;
  readonly trailGap: number;
  /** The indicator's height: the first label line centres on it. */
  readonly indicator: number;
  readonly labelSize?: number;
  /** The active label in the bold body face. */
  readonly boldActive?: boolean;
  /** Extra room between the active label and its detail (an underline). */
  readonly activeGap?: number;
  readonly fg?: string;
  readonly mutedFg?: string;
}

interface Row {
  readonly item: ChecklistItem;
  /** Index among the present rows. */
  readonly r: number;
  readonly active: boolean;
  readonly label: TextBlock;
  readonly detail: TextBlock;
  readonly tag: TextBlock;
  readonly tagWidth: number;
  readonly leadX: number;
  readonly trailX: number;
  readonly textX1: number;
  readonly textX2: number;
  readonly tagX: number;
  /** From the row's top: the indicator's centre, the label's top, the detail's top. */
  readonly markY: number;
  readonly textTop: number;
  readonly detailTop: number;
  readonly height: number;
  readonly labelFill: string;
  readonly detailFill: string;
}

/** The present rows measured between x1 and x2 (heights only; the caller stacks them). */
function measureRows(ctx: Ctx, x1: number, x2: number, options: RowOptions): Row[] {
  const { u, input } = ctx;
  const fg = options.fg ?? ctx.ink;
  const mutedFg = options.mutedFg ?? ctx.muted;
  return ctx.items.map((item, r): Row => {
    const active = r === ctx.active;
    const textX1 = x1 + (options.lead > 0 ? options.lead + options.leadGap : 0);
    const right = x2 - (options.trail > 0 ? options.trail + options.trailGap : 0);
    const tag = textBlock({ text: item.tag, font: ctx.bodyBold, sizePx: TAG.size * u, minSizePx: TAG.min * u, maxWidth: (TAG.maxWidth - 2 * TAG.padX) * u }, input.measure);
    const tagWidth = tag.lines.length > 0 ? tag.width + 2 * TAG.padX * u : 0;
    const textX2 = tagWidth > 0 ? right - tagWidth - TAG.gap * u : right;
    const width = Math.max(40 * u, textX2 - textX1);
    const size = (options.labelSize ?? LABEL.size) * u;
    const font = active && options.boldActive ? ctx.bodyBold : ctx.body;
    const label = wholeWordBlock({ text: item.label || `Item ${item.n}`, font, sizePx: size, minSizePx: Math.min(size, LABEL.min * u), maxWidth: width, maxLines: LABEL.lines, lineHeight: LABEL.lineHeight }, input.measure);
    const style = active ? DETAIL_ACTIVE : DETAIL_COMPACT;
    const detail = wholeWordBlock({ text: item.detail, font: ctx.body, sizePx: style.size * u, minSizePx: style.min * u, maxWidth: width, maxLines: style.lines, lineHeight: style.lineHeight }, input.measure);
    const cap = capOf(label);
    const markY = Math.max(options.indicator / 2, cap / 2, tagWidth > 0 ? (TAG.height * u) / 2 : 0);
    const textTop = markY - cap / 2;
    const detailTop = textTop + label.height + (DETAIL_GAP + (active ? (options.activeGap ?? 0) : 0)) * u;
    const textBottom = detail.lines.length > 0 ? detailTop + detail.height : textTop + label.height;
    return {
      item,
      r,
      active,
      label,
      detail,
      tag,
      tagWidth,
      leadX: x1 + options.lead / 2,
      trailX: x2 - options.trail / 2,
      textX1,
      textX2,
      tagX: right - tagWidth / 2,
      markY,
      textTop,
      detailTop,
      height: Math.max(options.indicator, textBottom, markY + (tagWidth > 0 ? (TAG.height * u) / 2 : 0)),
      labelFill: item.label ? fg : mutedFg,
      detailFill: active ? mixColour(fg, options.mutedFg ? mutedFg : ctx.panel, options.mutedFg ? 0.4 : 0.26) : mutedFg,
    };
  });
}

/** A row's label, detail and tag text, added to `lines`. */
function rowRuns(row: Row, top: number, tagFill: string): Run[] {
  const runs: Run[] = [
    { id: `label:${row.item.n}`, block: row.label, x1: row.textX1, x2: row.textX2, top: top + row.textTop, fill: row.labelFill },
    { id: `detail:${row.item.n}`, block: row.detail, x1: row.textX1, x2: row.textX2, top: top + row.detailTop, fill: row.detailFill },
  ];
  if (row.tagWidth > 0) runs.push({ id: `tag:${row.item.n}`, block: row.tag, x1: row.tagX - row.tagWidth / 2, x2: row.tagX + row.tagWidth / 2, top: top + row.markY - capOf(row.tag) / 2, fill: tagFill, align: "center" });
  return runs;
}

/** A row's tag pill, popping opaque with the row. */
function tagPill(ctx: Ctx, row: Row, top: number, pop: Beat, fill: string, shift?: Shift): ShapePiece[] {
  if (row.tagWidth === 0) return [];
  const { u, input } = ctx;
  const h = TAG.height * u;
  const track = moveTrack({ x: row.tagX, y: top + row.markY }, { move: popOpaque(0), beat: pop }, { move: shrinkOpaque(), beat: ctx.markExit });
  return [{ id: `tag:${row.item.n}:pill`, kind: "shape", z: Z.plate, fromMs: input.fromMs, toMs: input.toMs, track: shift ? { ...track, y: shifted(track.y!, shift) } : track, path: roundedRectPath(-row.tagWidth / 2, -h / 2, row.tagWidth, h, h / 2), fill: { colour: fill } }];
}

/** The beats of row `r`: its text fades in turn, rises, its mark pops, its glyph draws. */
interface RowBeats {
  readonly window: Beat;
  readonly rise: Beat;
  readonly pop: Beat;
  readonly draw: Beat;
}

const rowBeats = (ph: Phases, r: number): RowBeats => ({
  window: introSpan(ph, 0.3 + 0.1 * r, 0.4 + 0.1 * r),
  rise: introSpan(ph, 0.3 + 0.1 * r, 0.58 + 0.1 * r),
  pop: introSpan(ph, 0.32 + 0.1 * r, 0.5 + 0.1 * r),
  draw: introSpan(ph, 0.54 + 0.14 * r, 0.72 + 0.14 * r),
});

// ─── Card ────────────────────────────────────────────────────────────────────

interface Rect {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

/** How a card arrives: rises and settles, opens from a horizontal strip, or drops open from its top edge. */
type CardOpen = "rise" | "strip" | "drop";

function cardPiece(ctx: Ctx, rect: Rect, open: CardOpen, options: { id?: string; fill?: string; shadow?: boolean; enter?: Beat; exit?: Beat } = {}): ShapePiece {
  const { input, ph, u } = ctx;
  const centre = { x: (rect.x1 + rect.x2) / 2, y: (rect.y1 + rect.y2) / 2 };
  const width = rect.x2 - rect.x1;
  const height = rect.y2 - rect.y1;
  const enter = options.enter ?? introSpan(ph, 0, 0.4);
  const exit = options.exit ?? ctx.cardExit;
  const base = panel({
    id: options.id ?? "card",
    z: Z.card,
    fromMs: input.fromMs,
    toMs: input.toMs,
    width,
    height,
    radius: CARD.radius * u,
    fill: options.fill ?? ctx.panel,
    ...(options.shadow === false ? {} : { shadow: softShadow(u) }),
    track: moveTrack(centre, { move: { ...combine(rise(36 * u), fadeScale(0.95)), fadeShare: 0.45 }, beat: enter }, { move: shrink(0.95), beat: exit }),
  });
  if (open === "rise") return base;
  // Strip and drop: the height grows from a sliver (about the centre, or about the top edge) while it fades in.
  const pivot = open === "strip" ? centre : { x: centre.x, y: rect.y1 };
  const opaqueAt = enter.startMs + enter.durMs * 0.3;
  const sy: Frames = [[enter.startMs, 0.08], [endOf(enter), 1, "outQuint"], [exit.startMs, 1], [endOf(exit), 0.94, "in"]];
  const sx: Frames = [[exit.startMs, 1], [endOf(exit), 0.94, "in"]];
  return {
    ...base,
    track: { x: [[enter.startMs, pivot.x]], y: [[enter.startMs, pivot.y]], sx, sy, o: [[enter.startMs, 0], [opaqueAt, 1], [exit.startMs, 1], [endOf(exit), 0]] },
    ...(open === "drop" ? { origin: { dx: 0, dy: rect.y1 - centre.y } } : {}),
  };
}

/** The title block for a column `maxWidth` wide. */
const titleBlock = (ctx: Ctx, maxWidth: number, size: number = TITLE.size): TextBlock =>
  textBlock({ text: ctx.input.fields.title?.text ?? "", font: ctx.title, sizePx: size * ctx.u, minSizePx: Math.min(size, TITLE.min) * ctx.u, maxWidth, maxLines: TITLE.lines, lineHeight: TITLE.lineHeight }, ctx.input.measure);

/** A hairline across `x1..x2` at `y`, wiped on from the start side over `enter`, wiped away over the plate exit. */
function hairline(ctx: Ctx, id: string, x1: number, x2: number, y: number, enter: Beat, colour = ctx.faint, thickness = 3): ShapePiece {
  const { input, u } = ctx;
  const t = thickness * u;
  const box = { x1, y1: y - t / 2, x2, y2: y + t / 2 };
  return { id, kind: "shape", z: Z.rule, fromMs: input.fromMs, toMs: input.toMs, track: still(input.fromMs, { x: 0, y: 0 }), clip: growClip(box, "left", enter, ctx.plateExit), path: roundedRectPath(x1, y - t / 2, x2 - x1, t, t / 2), fill: { colour } };
}

/** A tinted plate behind a row, wiped open from the start side and retreating into it on the way out. */
function plate(ctx: Ctx, id: string, rect: Rect, enter: Beat, colour = ctx.tint, radius = 18): ShapePiece {
  const { input, u } = ctx;
  return {
    id,
    kind: "shape",
    z: Z.plate,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: still(input.fromMs, { x: 0, y: 0 }),
    clip: growClip({ x1: rect.x1 - 1, y1: rect.y1 - 1, x2: rect.x2 + 1, y2: rect.y2 + 1 }, "left", enter, ctx.plateExit),
    path: roundedRectPath(rect.x1, rect.y1, rect.x2 - rect.x1, rect.y2 - rect.y1, radius * u),
    fill: { colour },
  };
}

function finish(ctx: Ctx, pieces: Piece[], lines: readonly LineSpec[]): GraphicBuildResult {
  const all = [...pieces, ...textPieces(ctx, lines)];
  const placed = ctx.mirrored ? mirrorPieces(all, ctx.input.centerPx.x, ctx.input.measure) : all;
  return { pieces: placed, box: restBox(placed, ctx.input.measure, ctx.ph, ctx.input.centerPx) };
}

// ─── List card variants ──────────────────────────────────────────────────────

type ListVariant =
  | "tick"
  | "complete"
  | "write"
  | "numbered"
  | "survey"
  | "settings"
  | "feedback"
  | "answer"
  | "completion";

interface ListSpec {
  readonly width: number;
  readonly lead: { readonly kind: MarkShape | "numeral" | "number-disc"; readonly size: number; readonly gap: number } | null;
  readonly trail: { readonly kind: MarkShape | "switch"; readonly size: number; readonly width: number; readonly gap: number } | null;
  readonly open: CardOpen;
  readonly rowGap: number;
  readonly padBottom?: number;
  readonly padLeft?: number;
}

const SPECS: Readonly<Record<ListVariant, ListSpec>> = {
  tick: { width: 800, lead: { kind: "box", size: 52, gap: 26 }, trail: null, open: "rise", rowGap: ROW_GAP },
  complete: { width: 780, lead: { kind: "box", size: 46, gap: 24 }, trail: null, open: "rise", rowGap: 40, padBottom: 92, padLeft: 64 },
  write: { width: 800, lead: { kind: "numeral", size: 44, gap: 30 }, trail: { kind: "bare", size: 44, width: 44, gap: 20 }, open: "rise", rowGap: 34 },
  numbered: { width: 800, lead: { kind: "number-disc", size: 66, gap: 28 }, trail: null, open: "rise", rowGap: 38 },
  survey: { width: 800, lead: null, trail: { kind: "disc", size: 54, width: 54, gap: 24 }, open: "rise", rowGap: ROW_GAP },
  settings: { width: 780, lead: null, trail: { kind: "switch", size: 48, width: 84, gap: 24 }, open: "rise", rowGap: 26 },
  feedback: { width: 800, lead: { kind: "outline", size: 50, gap: 26 }, trail: null, open: "strip", rowGap: ROW_GAP },
  answer: { width: 800, lead: { kind: "numeral", size: 40, gap: 22 }, trail: { kind: "disc", size: 46, width: 46, gap: 22 }, open: "drop", rowGap: ROW_GAP },
  completion: { width: 800, lead: { kind: "bare", size: 44, gap: 24 }, trail: null, open: "rise", rowGap: ROW_GAP },
};

const SWITCH = { width: 84, height: 48, thumb: 38 } as const;
const STAMP = { size: 128, inset: 10, tilt: -8 } as const;
const CORNER_TAB = { size: 40, padX: 26, height: 84 } as const;
const BAND = { padY: 30 } as const;
const BUBBLE = { padX: 36, padY: 28, gap: 30, radius: 30, tail: { inset: 54, width: 40, height: 22 } } as const;
const DOT = { small: 22, big: 88 } as const;
const DONE_TAB = { size: 28, padX: 30, visible: 56, tuck: 22, radius: 16 } as const;
const PENCIL = { length: 120, width: 24 } as const;

/** The pencil of `write-the-list`, tip at (0, 0), lying up and to the right: wood cone, graphite, body and eraser. */
function pencilParts(u: number): { id: string; path: PathCmd[]; role: "wood" | "lead" | "body" | "eraser" }[] {
  const dir = { x: Math.cos(Math.PI / 4), y: -Math.sin(Math.PI / 4) };
  const perp = { x: -dir.y, y: dir.x };
  const at = (a: number, b: number): [number, number] => [a * dir.x * u + b * perp.x * u, a * dir.y * u + b * perp.y * u];
  const h = PENCIL.width / 2;
  return [
    { id: "wood", path: polygonPath([at(0, 0), at(26, -h), at(26, h)]), role: "wood" },
    { id: "lead", path: polygonPath([at(0, 0), at(9, -h * 0.35), at(9, h * 0.35)]), role: "lead" },
    { id: "body", path: polygonPath([at(26, -h), at(100, -h), at(100, h), at(26, h)]), role: "body" },
    { id: "eraser", path: polygonPath([at(100, -h), at(PENCIL.length, -h), at(PENCIL.length, h), at(100, h)]), role: "eraser" },
  ];
}

function listCard(ctx: Ctx, variant: ListVariant): GraphicBuildResult {
  const { input, ph, u } = ctx;
  const spec = SPECS[variant];
  const c = input.centerPx;
  const width = spec.width * u;
  const cardX1 = c.x - width / 2;
  const cardX2 = c.x + width / 2;
  const x1 = cardX1 + (spec.padLeft ?? CARD.padX) * u;
  const x2 = cardX2 - CARD.padX * u;
  const inner = x2 - x1;
  const pieces: Piece[] = [];
  const lines: LineSpec[] = [];

  // Header: what sits above the rows inside the card, and what sits above or below the card.
  const reserve = variant === "survey" && ctx.items.length > 0 ? CORNER_TAB.padX * 2 * u + 70 * u : variant === "completion" ? (DOT.big + 20) * u : 0;
  const bubbleTitle = variant === "answer" ? titleBlock(ctx, width - 2 * BUBBLE.padX * u - 40 * u, 42) : null;
  const title = variant === "answer" ? null : titleBlock(ctx, (variant === "feedback" ? inner : inner - reserve), variant === "settings" ? 42 : TITLE.size);
  const titleH = title ? title.height : 0;
  const bandH = variant === "feedback" && titleH > 0 ? titleH + 2 * BAND.padY * u : 0;
  // The survey's corner tab hangs from the card's top edge: rows start below it even without a title.
  const tabRoom = variant === "survey" && ctx.items.length > 0 ? (CORNER_TAB.height - CARD.padTop - TITLE.gap + 20) * u : 0;
  const headerH = variant === "feedback" ? bandH : variant === "completion" ? Math.max(titleH, ctx.items.length > 0 ? DOT.big * u : 0) : Math.max(titleH, tabRoom);
  const bubbleH = bubbleTitle && bubbleTitle.lines.length > 0 ? bubbleTitle.height + 2 * BUBBLE.padY * u : 0;
  const above = bubbleH > 0 ? bubbleH + BUBBLE.tail.height * u + BUBBLE.gap * u : 0;
  const tabShown = variant === "completion" && allDone(ctx);
  const below = tabShown ? (DONE_TAB.visible - DONE_TAB.tuck) * u : 0;

  const leadWidth = spec.lead ? spec.lead.size * u : 0;
  const trailWidth = spec.trail ? spec.trail.width * u : 0;
  const indicator = Math.max(spec.lead?.size ?? 0, spec.trail?.size ?? 0) * u;
  const rows = measureRows(ctx, x1, x2, {
    lead: leadWidth,
    leadGap: (spec.lead?.gap ?? 0) * u,
    trail: trailWidth,
    trailGap: (spec.trail?.gap ?? 0) * u,
    indicator,
    ...(variant === "settings" ? { labelSize: 36 } : {}),
    ...(variant === "feedback" ? { boldActive: true } : {}),
    ...(variant === "numbered" ? { activeGap: 14 } : {}),
  });
  // The feedback callout pads the active detail.
  const callout = variant === "feedback" ? { padX: 18 * u, padY: 14 * u } : null;
  const calloutExtra = (row: Row) => (callout && row.active && row.detail.lines.length > 0 ? 2 * callout.padY + 6 * u : 0);
  const heights = rows.map((row) => row.height + calloutExtra(row));
  const rowsH = heights.reduce((sum, h) => sum + h, 0) + Math.max(0, rows.length - 1) * spec.rowGap * u;
  const padTop = variant === "feedback" && bandH > 0 ? 0 : CARD.padTop * u;
  const gapAfterHeader = headerH > 0 && rows.length > 0 ? (variant === "feedback" ? 30 : TITLE.gap) * u : 0;
  const padBottom = (spec.padBottom ?? CARD.padBottom) * u;
  const cardH = Math.max(CARD.minHeight * u, padTop + headerH + gapAfterHeader + rowsH + padBottom);
  const cardY1 = c.y + (above - below) / 2 - cardH / 2;
  const cardY2 = cardY1 + cardH;
  const card: Rect = { x1: cardX1, y1: cardY1, x2: cardX2, y2: cardY2 };
  pieces.push(cardPiece(ctx, card, spec.open));

  const headerTop = cardY1 + padTop;
  const titleWindow = introSpan(ph, 0.2, 0.3);
  const titleRise = introSpan(ph, 0.2, 0.5);

  // ── Header ──
  if (variant === "feedback" && bandH > 0) {
    const band = roundedRectPath(cardX1, cardY1, width, bandH, [CARD.radius * u, CARD.radius * u, 0, 0]);
    pieces.push({ id: "band", kind: "shape", z: Z.band, fromMs: input.fromMs, toMs: input.toMs, track: still(input.fromMs, { x: 0, y: 0 }), clip: wipeClip({ x1: cardX1 - 1, y1: cardY1 - 1, x2: cardX2 + 1, y2: cardY1 + bandH + 1 }, "left", introSpan(ph, 0.4, 0.58), ctx.plateExit, "inOut"), path: band, fill: { colour: ctx.accent } });
    addRuns(ctx, lines, [{ id: "title", block: title!, x1, x2, top: cardY1 + BAND.padY * u, fill: ctx.onAccent }], introSpan(ph, 0.5, 0.6), introSpan(ph, 0.5, 0.75));
  } else if (title && titleH > 0) {
    const top = variant === "completion" ? headerTop + (headerH - titleH) / 2 : headerTop;
    addRuns(ctx, lines, [{ id: "title", block: title, x1, x2: x2 - reserve, top, fill: ctx.ink }], titleWindow, titleRise);
  }
  if (variant === "tick" && titleH > 0 && rows.length > 0) {
    pieces.push(hairline(ctx, "title:rule", x1, x2, headerTop + titleH + (TITLE.gap / 2) * u, introSpan(ph, 0.4, 0.62)));
  }
  if (bubbleTitle && bubbleH > 0) {
    // The question bubble pops opaque above the answer panel, its text riding with it.
    const bubbleW = Math.min(width, bubbleTitle.width + 2 * BUBBLE.padX * u);
    const centre = { x: cardX1 + bubbleW / 2, y: cardY1 - BUBBLE.gap * u - BUBBLE.tail.height * u - bubbleH / 2 };
    const pivot = { x: cardX1 + BUBBLE.tail.inset * u, y: centre.y + bubbleH / 2 + BUBBLE.tail.height * u };
    const track = moveTrack(pivot, { move: popOpaque(0), beat: introSpan(ph, 0, 0.32) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.4, 0.75) });
    pieces.push({ id: "bubble", kind: "shape", z: Z.over, fromMs: input.fromMs, toMs: input.toMs, track, origin: { dx: pivot.x - centre.x, dy: pivot.y - centre.y }, path: panelPath(bubbleW, bubbleH, BUBBLE.radius * u, { side: "bottom-left", inset: BUBBLE.tail.inset * u - BUBBLE.tail.width * u * 0.4, width: BUBBLE.tail.width * u, height: BUBBLE.tail.height * u }), fill: { colour: ctx.accent } });
    bubbleTitle.lines.forEach((line, index) => {
      const at = placeLine(ctx, line, "start", centre.x - bubbleW / 2 + BUBBLE.padX * u, centre.x + bubbleW / 2 - BUBBLE.padX * u);
      const y = centre.y - bubbleH / 2 + BUBBLE.padY * u + line.baseline;
      pieces.push(blockTextPiece(bubbleTitle, { id: `question:${index}`, z: Z.overText, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill: ctx.onAccent, anchor: at.anchor, track, origin: { dx: pivot.x - at.x, dy: pivot.y - y }, language: input.language }));
    });
  }

  // ── Rows ──
  const rowsTop = headerTop + headerH + gapAfterHeader;
  const tops: number[] = [];
  {
    let y = rowsTop;
    heights.forEach((h) => {
      tops.push(y);
      y += h + spec.rowGap * u;
    });
  }
  const pencilArrive = (r: number) => 0.34 + 0.2 * r;
  const beatsOf = (r: number): RowBeats => {
    if (variant !== "write") return rowBeats(ph, r);
    const at = pencilArrive(r);
    return { window: introSpan(ph, at - 0.06, at + 0.1), rise: introSpan(ph, at - 0.06, at + 0.1), pop: introSpan(ph, at, at + 0.1), draw: introSpan(ph, at, at + 0.12) };
  };

  rows.forEach((row, r) => {
    const top = tops[r]!;
    const beats = beatsOf(r);
    const markCentreY = top + row.markY;
    const runs = rowRuns(row, top, ctx.muted);
    const plateStart = Math.max(0.42, 0.3 + 0.1 * r);

    // Active row decoration.
    if (row.active) {
      const rect = { x1: x1 - 18 * u, y1: top - 14 * u, x2: x2 + 18 * u, y2: top + heights[r]! + 14 * u };
      if (variant === "tick" || variant === "survey" || variant === "settings" || variant === "answer" || variant === "completion") {
        pieces.push(plate(ctx, "active:plate", rect, introSpan(ph, plateStart, plateStart + 0.24)));
      } else if (variant === "complete") {
        const x = cardX1 + 26 * u;
        const t = 8 * u;
        const box = { x1: x - t, y1: top - 4 * u, x2: x + t, y2: top + row.height + 4 * u };
        pieces.push({ id: "active:bar", kind: "shape", z: Z.plate, fromMs: input.fromMs, toMs: input.toMs, track: still(input.fromMs, { x: 0, y: 0 }), clip: wipeClip(box, "top", introSpan(ph, plateStart, plateStart + 0.24), ctx.plateExit, "out"), path: capsulePath(x, box.y1 + t / 2, x, box.y2 - t / 2, t), fill: { colour: ctx.accent } });
      } else if (variant === "write") {
        // A marker band behind each label line, swept on once the pencil has left.
        row.label.lines.forEach((line, index) => {
          const at = placeLine(ctx, line, "start", row.textX1, row.textX2);
          const baseline = top + row.textTop + line.baseline;
          const cap = capOf(row.label);
          const rect2 = { x1: at.x - 8 * u, y1: baseline - cap * 1.22, x2: at.x + line.width + 8 * u, y2: baseline + cap * 0.3 };
          pieces.push(plate(ctx, `active:marker:${index}`, rect2, introSpan(ph, 0.82 + 0.06 * index, 0.94 + 0.06 * index), mixColour(ctx.panel, ctx.accent, 0.3), 6));
        });
      } else if (variant === "numbered" && row.label.lines.length > 0) {
        const line = row.label.lines[row.label.lines.length - 1]!;
        const at = placeLine(ctx, line, "start", row.textX1, row.textX2);
        const y = top + row.textTop + line.baseline + row.label.sizePx * 0.24 + 10 * u;
        const t = 8 * u;
        const length = Math.max(60 * u, line.width);
        const box = { x1: at.x - t, y1: y - t, x2: at.x + length + t, y2: y + t };
        const side = (line.direction === "rtl") !== ctx.mirrored ? "right" : "left";
        pieces.push({ id: "active:underline", kind: "shape", z: Z.rule, fromMs: input.fromMs, toMs: input.toMs, track: still(input.fromMs, { x: 0, y: 0 }), clip: wipeClip(box, side, introSpan(ph, 0.82, 1), ctx.plateExit, "inOut"), path: capsulePath(at.x + t / 2, y, at.x + length - t / 2, y, t), fill: { colour: ctx.accent } });
      }
    }

    // Text. The feedback callout holds the active detail, which appears last.
    if (callout && row.active && row.detail.lines.length > 0) {
      const detailTop = top + row.detailTop + callout.padY;
      const box = { x1: row.textX1 - 4 * u, y1: top + row.detailTop - 2 * u, x2: row.textX2 + 4 * u, y2: detailTop + row.detail.height + callout.padY };
      pieces.push(plate(ctx, "active:callout", box, introSpan(ph, 0.72, 0.86), ctx.tint, 14));
      addRuns(ctx, lines, runs.filter((run) => !run.id.startsWith("detail")), beats.window, beats.rise);
      addRuns(ctx, lines, [{ ...runs[1]!, x1: row.textX1 + callout.padX - 4 * u, x2: row.textX2 - callout.padX + 4 * u, top: detailTop }], introSpan(ph, 0.86, 1), null);
    } else if (variant === "write") {
      addWipedRuns(ctx, lines, runs, beats.window);
    } else {
      addRuns(ctx, lines, runs, beats.window, beats.rise);
    }
    pieces.push(...tagPill(ctx, row, top, beats.pop, ctx.faint));

    // Dividers and notebook rules.
    if (variant === "complete" && r < rows.length - 1) pieces.push(hairline(ctx, `divider:${r}`, x1, x2, top + heights[r]! + (spec.rowGap / 2) * u, introSpan(ph, 0.4 + 0.1 * r, 0.6 + 0.1 * r)));
    if (variant === "write") pieces.push(hairline(ctx, `ruled:${r}`, x1, x2, top + heights[r]! + (spec.rowGap / 2) * u, beats.window, ctx.faint, 2.5));

    // Leading indicator.
    const lead = spec.lead;
    if (lead) {
      const centre = { x: row.leadX, y: markCentreY };
      if (lead.kind === "numeral") {
        const block = textBlock({ text: `${r + 1}.`, font: ctx.title, sizePx: (variant === "write" ? 40 : 36) * u, maxWidth: leadWidth + 20 * u }, input.measure);
        const runsNum: Run[] = [{ id: `number:${row.item.n}`, block, x1: row.leadX - leadWidth / 2, x2: row.leadX + leadWidth / 2, top: markCentreY - capOf(block) / 2, fill: ctx.accent, align: "center" }];
        if (variant === "write") addWipedRuns(ctx, lines, runsNum, introSpan(ph, pencilArrive(r) - 0.1, pencilArrive(r) - 0.05));
        else addRuns(ctx, lines, runsNum, introSpan(ph, 0.26 + 0.1 * r, 0.3 + 0.1 * r), beats.rise);
      } else if (lead.kind === "number-disc") {
        pieces.push(...numberDisc(ctx, row, centre, lead.size * u, beats));
      } else {
        pieces.push(...markPieces(ctx, { id: `mark:${row.item.n}`, centre, size: lead.size * u, shape: lead.kind, state: row.item.state, pop: beats.pop, draw: beats.draw, exit: ctx.markExit, surface: ctx.surface }));
      }
    }

    // Trailing indicator.
    const trail = spec.trail;
    if (trail) {
      const centre = { x: row.trailX, y: markCentreY };
      if (trail.kind === "switch") pieces.push(...switchPieces(ctx, row, centre, beats));
      else {
        const stamp = variant === "survey" ? { pose: { scale: 1.45, opacity: 0 }, ease: "out" as const, fadeShare: 0.4 } : undefined;
        const pop = variant === "survey" ? introSpan(ph, 0.5 + 0.13 * r, 0.6 + 0.13 * r) : beats.pop;
        const draw = variant === "survey" ? introSpan(ph, 0.6 + 0.13 * r, 0.72 + 0.13 * r) : beats.draw;
        pieces.push(...markPieces(ctx, { id: `verdict:${row.item.n}`, centre, size: trail.size * u, shape: trail.kind, state: row.item.state, pop, draw, exit: ctx.markExit, surface: ctx.surface, ...(stamp ? { move: stamp } : {}) }));
      }
    }
  });

  // Connector between number discs.
  if (variant === "numbered") {
    const s = (spec.lead!.size * u) / 2;
    const t = 6 * u;
    for (let r = 0; r + 1 < rows.length; r++) {
      const x = rows[r]!.leadX;
      const ya = tops[r]! + rows[r]!.markY + s + 6 * u;
      const yb = tops[r + 1]! + rows[r + 1]!.markY - s - 6 * u;
      if (yb - ya < t) continue;
      const box = { x1: x - t, y1: ya - 1, x2: x + t, y2: yb + 1 };
      pieces.push({ id: `connector:${r}`, kind: "shape", z: Z.rule, fromMs: input.fromMs, toMs: input.toMs, track: still(input.fromMs, { x: 0, y: 0 }), clip: wipeClip(box, "top", introSpan(ph, 0.44 + 0.1 * r, 0.56 + 0.1 * r), ctx.plateExit, "inOut"), path: capsulePath(x, ya + t / 2, x, yb - t / 2, t), fill: { colour: rows[r]!.item.state === "done" ? ctx.accent : ctx.quiet } });
    }
  }

  // Notebook margin rule.
  if (variant === "write" && rows.length > 0) {
    const x = x1 + leadWidth + (spec.lead!.gap / 2) * u;
    const t = 3 * u;
    const y1 = rowsTop - 12 * u;
    const y2 = rowsTop + rowsH + 12 * u;
    pieces.push({ id: "margin", kind: "shape", z: Z.rule, fromMs: input.fromMs, toMs: input.toMs, track: still(input.fromMs, { x: 0, y: 0 }), clip: wipeClip({ x1: x - t, y1, x2: x + t, y2 }, "top", introSpan(ph, 0.36, 0.7), ctx.plateExit, "inOut"), path: roundedRectPath(x - t / 2, y1, t, y2 - y1, t / 2), fill: { colour: mixColour(ctx.panel, ctx.accent, 0.5) } });
  }

  // The pencil: pops in at the first row, steps down to each row's mark, then leaves.
  if (variant === "write" && rows.length > 0) {
    const tipAt = (r: number) => ({ x: rows[r]!.trailX + 6 * u, y: tops[r]! + rows[r]!.markY + 4 * u });
    const first = tipAt(0);
    const x: [number, number, ("inOut" | "out")?][] = [[introAt(ph, pencilArrive(0) - 0.1), first.x]];
    const y: [number, number, ("inOut" | "out")?][] = [[introAt(ph, pencilArrive(0) - 0.1), first.y]];
    for (let r = 1; r < rows.length; r++) {
      const from = tipAt(r - 1);
      const to = tipAt(r);
      const start = introAt(ph, pencilArrive(r - 1) + 0.1);
      const end = introAt(ph, pencilArrive(r));
      x.push([start, from.x], [end, to.x, "inOut"]);
      y.push([start, from.y], [end, to.y, "inOut"]);
    }
    const last = rows.length - 1;
    const leaveStart = introAt(ph, Math.min(0.86, pencilArrive(last) + 0.14));
    const leaveEnd = introAt(ph, 1);
    const lastTip = tipAt(last);
    x.push([leaveStart, lastTip.x], [leaveEnd, lastTip.x + 40 * u, "inOut"]);
    y.push([leaveStart, lastTip.y], [leaveEnd, lastTip.y - 40 * u, "inOut"]);
    const appear = introSpan(ph, pencilArrive(0) - 0.12, pencilArrive(0) - 0.02);
    const scale: Frames = [[appear.startMs, 0], [endOf(appear), 1, "outBack"], [leaveStart, 1], [leaveEnd, 0, "in"]];
    const colours = { wood: mixColour(ctx.panel, ctx.accent, 0.22), lead: ctx.ink, body: ctx.accent, eraser: mixColour(ctx.accent, ctx.ink, 0.45) };
    for (const part of pencilParts(u)) {
      if (part.path.length === 0) continue;
      pieces.push({ id: `pencil:${part.id}`, kind: "shape", z: Z.over, fromMs: input.fromMs, toMs: input.toMs, track: { x, y, sx: scale, sy: scale }, path: part.path, fill: { colour: colours[part.role] } });
    }
  }

  // Completion stamp (sheet) and big check (completion card).
  if ((variant === "complete" || variant === "completion") && ctx.items.length > 0) {
    const complete = allDone(ctx);
    const size = (variant === "complete" ? STAMP.size : DOT.big) * u;
    const centre = variant === "complete"
      ? { x: cardX2 - size / 2 + STAMP.inset * u + 24 * u, y: cardY2 - size / 2 + STAMP.inset * u + 24 * u }
      : { x: x2 - size / 2, y: headerTop + headerH / 2 };
    const pop = introSpan(ph, 0.74, 0.88);
    const rz = variant === "complete" ? STAMP.tilt : 0;
    const z = variant === "complete" ? Z.over : Z.mark;
    if (variant === "completion") {
      // The small progress dot, replaced by the big mark.
      const dotTrack: Track = { ...still(input.fromMs, centre), sx: [[introAt(ph, 0.24), 0], [introAt(ph, 0.4), 1, "outBack"], [pop.startMs, 1], [pop.startMs + pop.durMs * 0.5, 0, "in"]] };
      dotTrack.sy = dotTrack.sx;
      pieces.push({ id: "progress:dot", kind: "shape", z: Z.mark, fromMs: input.fromMs, toMs: input.toMs, track: dotTrack, path: ellipsePath(0, 0, (DOT.small * u) / 2), fill: { colour: ctx.accent } });
    }
    const stampMove: Move = { pose: { scale: 0, opacity: 1 }, ease: "outBack", fadeShare: 1 };
    const baseTrack = moveTrack(centre, { move: stampMove, beat: variant === "completion" ? { startMs: pop.startMs + pop.durMs * 0.3, durMs: pop.durMs * 0.7 } : pop }, { move: shrinkOpaque(), beat: ctx.markExit });
    const track: Track = rz ? { ...baseTrack, rz: [[pop.startMs, rz - 14], [endOf(pop), rz, "out"]] } : baseTrack;
    pieces.push({ id: "big", kind: "shape", z, fromMs: input.fromMs, toMs: input.toMs, track, path: ellipsePath(0, 0, size / 2), fill: { colour: complete ? ctx.accent : ctx.faint } });
    if (complete) {
      pieces.push(...glyphPieces(ctx, { id: "big:check", z: z + 1, centre, size: size * 0.92, glyph: "check", colour: ctx.onAccent, draw: introSpan(ph, 0.88, 1), exit: ctx.markExit, ...(rz ? { rz } : {}) }));
    } else {
      const block = textBlock({ text: doneFraction(ctx), font: ctx.title, sizePx: size * 0.34, maxWidth: size * 0.8 }, input.measure);
      const line = block.lines[0]!;
      const baseline = centre.y + capOf(block) / 2;
      pieces.push(blockTextPiece(block, { id: "big:count", z: z + 1, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill: ctx.ink, anchor: "baseline-center", track, origin: { dx: 0, dy: centre.y - baseline }, language: input.language }));
    }
  }

  // Survey corner tab with the done fraction.
  if (variant === "survey" && ctx.items.length > 0) {
    const block = textBlock({ text: doneFraction(ctx), font: ctx.title, sizePx: CORNER_TAB.size * u, maxWidth: 200 * u }, input.measure);
    const tabW = block.width + 2 * CORNER_TAB.padX * u;
    const tabH = CORNER_TAB.height * u;
    const r = CARD.radius * u;
    const centre = { x: cardX2 - tabW / 2, y: cardY1 + tabH / 2 };
    const track = moveTrack({ x: cardX2, y: cardY1 }, { move: popOpaque(0), beat: introSpan(ph, 0.8, 1) }, { move: shrinkOpaque(), beat: ctx.markExit });
    const origin = { dx: cardX2 - centre.x, dy: cardY1 - centre.y };
    pieces.push({ id: "fraction:tab", kind: "shape", z: Z.band, fromMs: input.fromMs, toMs: input.toMs, track, origin, path: roundedRectPath(-tabW / 2, -tabH / 2, tabW, tabH, [0, r, 0, r * 0.75]), fill: { colour: ctx.accent } });
    const line = block.lines[0]!;
    const baseline = centre.y + capOf(block) / 2;
    pieces.push(blockTextPiece(block, { id: "fraction", z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill: ctx.onAccent, anchor: "baseline-center", track, origin: { dx: cardX2 - centre.x, dy: cardY1 - baseline }, language: input.language }));
  }

  // DONE tab sliding out from under the card.
  if (tabShown) {
    const block = textBlock({ text: "DONE", font: ctx.title, sizePx: DONE_TAB.size * u, maxWidth: 300 * u, letterSpacingEm: 0.14 }, input.measure);
    const tabW = block.width + 2 * DONE_TAB.padX * u;
    const tabH = (DONE_TAB.visible + DONE_TAB.tuck) * u;
    const restCentre = { x: c.x, y: cardY2 - DONE_TAB.tuck * u + tabH / 2 };
    // Hidden: wholly behind the (opaque, settled) card. It exists only while the card covers its hidden place.
    const hidden = cardY2 - tabH / 2 - 6 * u;
    const slide = introSpan(ph, 0.86, 1);
    const back = outroSpan(ph, 0, 0.45);
    const y: Frames = [[slide.startMs, hidden], [endOf(slide), restCentre.y, "outQuint"], [back.startMs, restCentre.y], [endOf(back), hidden, "in"]];
    const track: Track = { x: [[slide.startMs, restCentre.x]], y };
    const window = { fromMs: slide.startMs, toMs: endOf(back) };
    pieces.push({ id: "done:tab", kind: "shape", z: Z.under, ...window, track, path: roundedRectPath(-tabW / 2, -tabH / 2, tabW, tabH, [0, 0, DONE_TAB.radius * u, DONE_TAB.radius * u]), fill: { colour: ctx.accent } });
    const line = block.lines[0]!;
    const baseline = restCentre.y + (DONE_TAB.tuck * u) / 2 + capOf(block) / 2;
    pieces.push(blockTextPiece(block, { id: "done", z: Z.underText, ...window, text: line.text, fill: ctx.onAccent, anchor: "baseline-center", track, origin: { dx: 0, dy: restCentre.y - baseline }, language: input.language }));
  }

  return finish(ctx, pieces, lines);
}

const introAt = (ph: Phases, fraction: number) => ph.fromMs + ph.introMs * fraction;

/** A number disc of `three-numbered-moves`: done fills with the accent, pending is a ring, no is a ring with a cross badge. */
function numberDisc(ctx: Ctx, row: Row, centre: Pt, size: number, beats: RowBeats): Piece[] {
  const { input } = ctx;
  const state = row.item.state;
  const track = moveTrack(centre, { move: popOpaque(0), beat: beats.pop }, { move: shrinkOpaque(), beat: ctx.markExit });
  const pieces: Piece[] = [];
  const muted = ctx.muted;
  if (state === "done") pieces.push({ id: `disc:${row.item.n}`, kind: "shape", z: Z.mark, fromMs: input.fromMs, toMs: input.toMs, track, path: ellipsePath(0, 0, size / 2), fill: { colour: ctx.accent } });
  else {
    pieces.push({ id: `disc:${row.item.n}`, kind: "shape", z: Z.mark, fromMs: input.fromMs, toMs: input.toMs, track, path: ellipsePath(0, 0, size / 2), fill: { colour: ctx.panel } });
    pieces.push({ id: `disc:${row.item.n}:ring`, kind: "shape", z: Z.glyph, fromMs: input.fromMs, toMs: input.toMs, track, path: discRing(size, 0.08 * size), fill: { colour: state === "no" ? muted : ctx.quiet } });
  }
  const block = textBlock({ text: String(row.r + 1), font: ctx.title, sizePx: size * 0.46, maxWidth: size }, input.measure);
  const baseline = centre.y + capOf(block) / 2;
  pieces.push(blockTextPiece(block, { id: `disc:${row.item.n}:number`, z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: block.lines[0]!.text, fill: state === "done" ? ctx.onAccent : state === "no" ? muted : ctx.ink, anchor: "baseline-center", track, origin: { dx: 0, dy: centre.y - baseline }, language: input.language }));
  if (state === "no") {
    const badge = { x: centre.x + size * 0.36, y: centre.y + size * 0.36 };
    const s = size * 0.42;
    const badgeTrack = moveTrack(badge, { move: popOpaque(0), beat: beats.draw }, { move: shrinkOpaque(), beat: ctx.markExit });
    pieces.push({ id: `disc:${row.item.n}:badge`, kind: "shape", z: Z.over, fromMs: input.fromMs, toMs: input.toMs, track: badgeTrack, path: ellipsePath(0, 0, s / 2), fill: { colour: muted } });
    pieces.push(...glyphStrokes("cross", s).map(([ax, ay, bx, by], index): ShapePiece => ({ id: `disc:${row.item.n}:badge:${index}`, kind: "shape", z: Z.overGlyph, fromMs: input.fromMs, toMs: input.toMs, track: badgeTrack, path: capsulePath(ax, ay, bx, by, 0.14 * s), fill: { colour: contrastText(muted) } })));
  }
  return pieces;
}

/** A settings switch: a track and a thumb; done slides the thumb across and fills the track with the accent. */
function switchPieces(ctx: Ctx, row: Row, centre: Pt, beats: RowBeats): Piece[] {
  const { input, u } = ctx;
  const w = SWITCH.width * u;
  const h = SWITCH.height * u;
  const d = SWITCH.thumb * u;
  const travel = (w - h) / 2;
  const state = row.item.state;
  const offColour = state === "no" ? mixColour(ctx.panel, ctx.ink, 0.45) : ctx.quiet;
  const slide = beats.draw;
  const trackGeometry = moveTrack(centre, { move: popOpaque(0), beat: beats.pop }, { move: shrinkOpaque(), beat: ctx.markExit });
  const switchTrack: Track = state === "done" ? { ...trackGeometry, colour: [[slide.startMs, offColour], [endOf(slide), ctx.accent, "inOut"]] } : trackGeometry;
  const pieces: Piece[] = [{ id: `switch:${row.item.n}`, kind: "shape", z: Z.mark, fromMs: input.fromMs, toMs: input.toMs, track: switchTrack, path: roundedRectPath(-w / 2, -h / 2, w, h, h / 2), fill: { colour: offColour } }];
  // The thumb grows with the track about the track's centre, then slides.
  const off = { x: centre.x - travel, y: centre.y };
  const on = { x: centre.x + travel, y: centre.y };
  const scale: Frames = [[beats.pop.startMs, 0], [endOf(beats.pop), 1, "outBack"], [ctx.markExit.startMs, 1], [endOf(ctx.markExit), 0, "in"]];
  const x: Frames = state === "done" ? [[slide.startMs, off.x], [endOf(slide), on.x, "inOut"]] : [[input.fromMs, off.x]];
  const thumbTrack: Track = { x, y: [[input.fromMs, centre.y]], sx: scale, sy: scale };
  pieces.push({ id: `switch:${row.item.n}:thumb`, kind: "shape", z: Z.glyph, fromMs: input.fromMs, toMs: input.toMs, track: thumbTrack, path: ellipsePath(0, 0, d / 2), fill: { colour: ctx.panel } });
  // Its state glyph rides on the thumb, growing in as the thumb settles.
  if (state !== "pending") {
    const s = d * 0.9;
    const glyphScale: Frames = [[slide.startMs, 0], [endOf(slide), 1, "outBack"], [ctx.markExit.startMs, 1], [endOf(ctx.markExit), 0, "in"]];
    const glyphTrack: Track = { x, y: [[input.fromMs, centre.y]], sx: glyphScale, sy: glyphScale };
    const flip = state === "done" && ctx.mirrored ? -1 : 1;
    glyphStrokes(state === "done" ? "check" : "cross", s).forEach(([ax, ay, bx, by], index) => {
      pieces.push({ id: `switch:${row.item.n}:glyph:${index}`, kind: "shape", z: Z.text, fromMs: input.fromMs, toMs: input.toMs, track: glyphTrack, path: capsulePath(ax * flip, ay, bx * flip, by, 0.13 * s), fill: { colour: state === "done" ? ctx.accent : mixColour(ctx.panel, ctx.ink, 0.45) } });
    });
  }
  return pieces;
}

// ─── notes-that-stack ────────────────────────────────────────────────────────

const NOTES = { width: 720, step: 18, overlap: 24, slab: 12, padX: 34, padY: 26, minHeight: 112, mark: 48, radius: 24, tabGap: 16 } as const;

function notesThatStack(ctx: Ctx): GraphicBuildResult {
  const { input, ph, u } = ctx;
  const c = input.centerPx;
  const pieces: Piece[] = [];
  const lines: LineSpec[] = [];
  const width = NOTES.width * u;
  // Measured at the stack's own x (cards shift right in steps); every card is the same height.
  const rows = measureRows(ctx, -width / 2 + NOTES.padX * u, width / 2 - NOTES.padX * u, { lead: NOTES.mark * u, leadGap: 22 * u, trail: 0, trailGap: 0, indicator: NOTES.mark * u });
  const n = Math.max(1, rows.length);
  const step = NOTES.step * u;
  const hiddenTop = NOTES.overlap * u + NOTES.slab * u;
  const shiftX = (r: number) => r * step - ((n - 1) * step) / 2;
  const contentH = Math.max(0, ...rows.map((row) => row.height));
  const cardH = Math.max(NOTES.minHeight * u, contentH + 2 * NOTES.padY * u + (n > 1 ? hiddenTop : 0));
  const title = textBlock({ text: input.fields.title?.text ?? "", font: ctx.title, sizePx: 36 * u, minSizePx: 26 * u, maxWidth: width - 60 * u, lineHeight: 1.1 }, input.measure);
  const tabH = title.lines.length > 0 ? capOf(title) + 44 * u : 0;
  const tabGap = tabH > 0 ? NOTES.tabGap * u : 0;
  const stackH = cardH + (n - 1) * (cardH - hiddenTop) + NOTES.slab * u;
  const top = c.y - (tabH + tabGap + stackH) / 2;
  const stackTop = top + tabH + tabGap;
  const stackCentre = { x: c.x, y: stackTop + stackH / 2 };
  const cardsExit = outroSpan(ph, 0.45, 0.94);

  if (tabH > 0) {
    const tabW = title.width + 48 * u;
    const centre = { x: c.x - width / 2 + shiftX(0) + tabW / 2, y: top + tabH / 2 };
    const track = moveTrack(centre, { move: popOpaque(0), beat: introSpan(ph, 0.04, 0.3) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.2, 0.5) });
    pieces.push({ id: "tab", kind: "shape", z: 15, fromMs: input.fromMs, toMs: input.toMs, track, path: roundedRectPath(-tabW / 2, -tabH / 2, tabW, tabH, tabH / 2), fill: { colour: ctx.accent } });
    const line = title.lines[0]!;
    const baseline = centre.y + capOf(title) / 2;
    pieces.push(blockTextPiece(title, { id: "title", z: 16, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill: ctx.onAccent, anchor: "baseline-center", track, origin: { dx: 0, dy: centre.y - baseline }, language: input.language }));
  }

  const cardCentre = (r: number): Pt => ({ x: c.x + shiftX(r), y: stackTop + cardH / 2 + r * (cardH - hiddenTop) });
  // Card 1 rises in; each later card slides out from behind the one before once that card is opaque and settled.
  // A later card exists only from then on (before, the card hiding it is not there yet).
  const slides = [introSpan(ph, 0, 0.3), introSpan(ph, 0.3, 0.52), introSpan(ph, 0.52, 0.74)];
  const windows = [introSpan(ph, 0.3, 0.42), introSpan(ph, 0.52, 0.64), introSpan(ph, 0.74, 0.86)];
  for (let r = 0; r < n; r++) {
    const row = rows[r] ?? null;
    const z = 10 - 5 * r;
    const centre = cardCentre(r);
    const active = row?.active ?? false;
    const fill = active ? ctx.accent : ctx.panel;
    const fg = active ? ctx.onAccent : ctx.ink;
    const slabColour = active ? mixColour(ctx.accent, ctx.ink, 0.35) : mixColour(ctx.panel, ctx.ink, 0.2);
    const exit = { move: aboutStack(shrinkOpaque(), centre, stackCentre), beat: cardsExit };
    let slabTrack: Track;
    let cardTrack: Track;
    if (r === 0) {
      const geometry = moveTrack(centre, { move: rise(30 * u), beat: slides[0]! }, exit);
      const layered = layeredTracks(geometry, slides[0]!, { startMs: input.toMs, durMs: 0 });
      slabTrack = { ...layered.backing, o: layered.backing.o!.slice(0, 2) };
      cardTrack = { ...layered.foreground, o: layered.foreground.o!.slice(0, 2) };
    } else {
      const prev = cardCentre(r - 1);
      cardTrack = moveTrack(centre, { move: { pose: { dx: prev.x - centre.x, dy: prev.y - centre.y, scale: 0.96, opacity: 1 }, ease: "outQuint", fadeShare: 1 }, beat: slides[r]! }, exit);
      slabTrack = cardTrack;
    }
    const fromMs = r === 0 ? input.fromMs : slides[r]!.startMs;
    pieces.push({ id: `note:${r + 1}:slab`, kind: "shape", z, fromMs, toMs: input.toMs, track: slabTrack, path: roundedRectPath(-width / 2, -cardH / 2 + NOTES.slab * u, width, cardH, NOTES.radius * u), fill: { colour: slabColour } });
    pieces.push({ id: `note:${r + 1}`, kind: "shape", z: z + 1, fromMs, toMs: input.toMs, track: cardTrack, path: roundedRectPath(-width / 2, -cardH / 2, width, cardH, NOTES.radius * u), fill: { colour: fill } });
    if (!row) continue;

    // Content in the card's visible part (a later card hides its top behind the card before).
    const visibleTop = centre.y - cardH / 2 + (r > 0 ? hiddenTop : 0);
    const rowTop = (visibleTop + centre.y + cardH / 2) / 2 - row.height / 2;
    const dx = centre.x;
    const soft = mixColour(fg, fill, 0.4);
    const placed: Row = { ...row, leadX: row.leadX + dx, trailX: row.trailX + dx, textX1: row.textX1 + dx, textX2: row.textX2 + dx, tagX: row.tagX + dx, labelFill: row.item.label ? fg : soft, detailFill: active ? mixColour(fg, fill, 0.2) : soft };
    const window = windows[r]!;
    const first = lines.length;
    addRuns(ctx, lines, rowRuns(placed, rowTop, soft), window, { startMs: window.startMs, durMs: window.durMs * 1.5 });
    for (let k = first; k < lines.length; k++) lines[k] = { ...lines[k]!, z: z + 4 };
    const surface: Surface = { bg: fill, fg, accent: active ? ctx.onAccent : ctx.accent, onAccent: active ? ctx.accent : ctx.onAccent };
    const pop = { startMs: window.startMs, durMs: window.durMs * 1.2 };
    const draw = { startMs: endOf(window), durMs: ph.introMs * 0.13 };
    pieces.push(...markPieces(ctx, { id: `mark:${row.item.n}`, centre: { x: placed.leadX, y: rowTop + row.markY }, size: NOTES.mark * u, shape: "box", state: row.item.state, pop, draw, exit: ctx.markExit, surface, z: z + 2 }));
    pieces.push(...tagPill(ctx, placed, rowTop, pop, mixColour(fill, fg, 0.1)).map((piece) => ({ ...piece, z: z + 2 })));
  }

  return finish(ctx, pieces, lines);
}

/** `move` for a piece pivoting at `pivot` that shrinks with a group about `centre` (`aboutCentre`). */
function aboutStack(move: Move, pivot: Pt, centre: Pt): Move {
  const scale = move.pose.scale ?? 1;
  return { ...move, pose: { ...move.pose, dx: (move.pose.dx ?? 0) + (scale - 1) * (pivot.x - centre.x), dy: (move.pose.dy ?? 0) + (scale - 1) * (pivot.y - centre.y) } };
}

// ─── open-the-steps ──────────────────────────────────────────────────────────

const STEPS_LAYOUT = { width: 820, padX: 40, panelPadX: 24, panelPadY: 22, gap: 16, number: 72, mark: 40, radius: 22 } as const;

function openTheSteps(ctx: Ctx): GraphicBuildResult {
  const { input, ph, u } = ctx;
  const c = input.centerPx;
  const pieces: Piece[] = [];
  const lines: LineSpec[] = [];
  const width = STEPS_LAYOUT.width * u;
  const x1 = c.x - width / 2 + STEPS_LAYOUT.padX * u;
  const x2 = c.x + width / 2 - STEPS_LAYOUT.padX * u;
  const px = STEPS_LAYOUT.panelPadX * u;
  const py = STEPS_LAYOUT.panelPadY * u;
  const title = titleBlock(ctx, x2 - x1);
  const plain = measureRows(ctx, x1 + px, x2 - px, { lead: STEPS_LAYOUT.number * u, leadGap: 16 * u, trail: STEPS_LAYOUT.mark * u, trailGap: 16 * u, indicator: STEPS_LAYOUT.mark * u });
  const onActive = { fg: ctx.onAccent, mutedFg: mixColour(ctx.onAccent, ctx.accent, 0.22) };
  const activeRows = ctx.active >= 0 ? measureRows(ctx, x1 + px, x2 - px, { lead: STEPS_LAYOUT.number * u, leadGap: 16 * u, trail: STEPS_LAYOUT.mark * u, trailGap: 16 * u, indicator: STEPS_LAYOUT.mark * u, ...onActive }) : plain;
  const rows = plain.map((row, r) => (row.active ? activeRows[r]! : row));
  const full = rows.map((row) => row.height + 2 * py);
  // The active panel's height before it opens: its row without the detail.
  const compact = rows.map((row, r) => (row.active && row.detail.lines.length > 0 ? Math.max(STEPS_LAYOUT.mark * u, row.textTop + row.label.height, row.tagWidth > 0 ? row.markY + (TAG.height * u) / 2 : 0) + 2 * py : full[r]!));
  const panelsH = full.reduce((sum, h) => sum + h, 0) + Math.max(0, rows.length - 1) * STEPS_LAYOUT.gap * u;
  const titleH = title.height;
  const gap = titleH > 0 && rows.length > 0 ? TITLE.gap * u : 0;
  const cardH = Math.max(CARD.minHeight * u, CARD.padTop * u + titleH + gap + panelsH + CARD.padTop * u);
  const card: Rect = { x1: c.x - width / 2, y1: c.y - cardH / 2, x2: c.x + width / 2, y2: c.y + cardH / 2 };
  // Panels fade out after the last line has gone, and the card after the panels.
  const panelExit = outroSpan(ph, 0.42, 0.62);
  pieces.push(cardPiece(ctx, card, "rise", { exit: outroSpan(ph, 0.62, 1) }));
  if (titleH > 0) addRuns(ctx, lines, [{ id: "title", block: title, x1, x2, top: card.y1 + CARD.padTop * u, fill: ctx.ink }], introSpan(ph, 0.2, 0.3), introSpan(ph, 0.2, 0.5));

  const activeIndex = rows.findIndex((row) => row.active);
  const delta = activeIndex >= 0 ? full[activeIndex]! - compact[activeIndex]! : 0;
  const expand = introSpan(ph, 0.72, 0.88);
  let y = card.y1 + CARD.padTop * u + titleH + gap;
  rows.forEach((row, r) => {
    const panelTop = y;
    y += full[r]! + STEPS_LAYOUT.gap * u;
    const shift = activeIndex >= 0 && r > activeIndex && delta > 0 ? { beat: expand, dy: delta } : undefined;
    // Rows below the opening panel start higher by the amount it opens.
    const startTop = shift ? panelTop - delta : panelTop;
    const active = row.active;
    const fill = active ? ctx.accent : mixColour(ctx.panel, ctx.ink, 0.05);
    const panelEnter = introSpan(ph, 0.24 + 0.1 * r, 0.42 + 0.1 * r);
    const fadeIn = introSpan(ph, 0.24 + 0.1 * r, 0.3 + 0.1 * r);
    const centre = { x: c.x, y: startTop + full[r]! / 2 };
    const geometry = moveTrack(centre, { move: rise(14 * u), beat: panelEnter }, { move: combine(shrink(0.97), fade()), beat: panelExit });
    const track: Track = { ...geometry, o: fadeFrames(fadeIn, panelExit), ...(shift ? { y: shifted(geometry.y!, shift) } : {}) };
    const panelW = x2 - x1;
    const panelPiece: ShapePiece = { id: `panel:${row.item.n}`, kind: "shape", z: Z.plate, fromMs: input.fromMs, toMs: input.toMs, track, path: roundedRectPath(-panelW / 2, -full[r]! / 2, panelW, full[r]!, STEPS_LAYOUT.radius * u), fill: { colour: fill } };
    if (active && delta > 0) {
      // The active panel opens: a clip holds it at its compact height, then grows to its full height.
      pieces.push({ ...panelPiece, clip: { x1: [[input.fromMs, x1 - 2]], y1: [[input.fromMs, panelTop - 30 * u]], x2: [[input.fromMs, x2 + 2]], y2: [[input.fromMs, panelTop + compact[r]!], [expand.startMs, panelTop + compact[r]!], [endOf(expand), panelTop + full[r]! + 2, "inOut"]] } });
    } else pieces.push(panelPiece);

    const beats = { window: introSpan(ph, 0.3 + 0.1 * r, 0.4 + 0.1 * r), rise: introSpan(ph, 0.3 + 0.1 * r, 0.48 + 0.1 * r) };
    const top = startTop + py;
    const runs: Run[] = rowRuns(row, top, active ? onActive.mutedFg : ctx.muted);
    const number = textBlock({ text: String(r + 1), font: ctx.title, sizePx: 60 * u, maxWidth: STEPS_LAYOUT.number * u }, input.measure);
    runs.unshift({ id: `number:${row.item.n}`, block: number, x1: row.leadX - (STEPS_LAYOUT.number * u) / 2, x2: row.leadX + (STEPS_LAYOUT.number * u) / 2, top: top + row.markY - capOf(number) / 2, fill: active ? ctx.onAccent : ctx.accent, align: "center" });
    if (active && delta > 0) {
      addRuns(ctx, lines, runs.filter((run) => !run.id.startsWith("detail")), beats.window, beats.rise, shift);
      addRuns(ctx, lines, runs.filter((run) => run.id.startsWith("detail")), introSpan(ph, 0.88, 1), null);
    } else addRuns(ctx, lines, runs, beats.window, beats.rise, shift);
    const surface: Surface = active ? { bg: fill, fg: ctx.onAccent, accent: ctx.onAccent, onAccent: ctx.accent } : { ...ctx.surface, bg: fill };
    pieces.push(...markPieces(ctx, { id: `mark:${row.item.n}`, centre: { x: row.trailX, y: top + row.markY }, size: STEPS_LAYOUT.mark * u, shape: "bare", state: row.item.state, pop: introSpan(ph, 0.32 + 0.1 * r, 0.48 + 0.1 * r), draw: introSpan(ph, 0.44 + 0.08 * r, 0.56 + 0.08 * r), exit: ctx.markExit, surface, ...(shift ? { shift } : {}) }));
    pieces.push(...tagPill(ctx, row, top, introSpan(ph, 0.32 + 0.1 * r, 0.48 + 0.1 * r), active ? mixColour(ctx.accent, ctx.onAccent, 0.18) : mixColour(fill, ctx.ink, 0.07), shift));
  });

  return finish(ctx, pieces, lines);
}

// ─── Program ─────────────────────────────────────────────────────────────────

const LIST_VARIANTS: Readonly<Record<string, ListVariant>> = {
  "checklist-tick-the-essentials": "tick",
  "checklist-checklist-complete": "complete",
  "checklist-write-the-list": "write",
  "checklist-three-numbered-moves": "numbered",
  "checklist-survey-result-list": "survey",
  "checklist-settings-checklist": "settings",
  "checklist-feedback-checklist": "feedback",
  "checklist-checklist-answer-card": "answer",
  "checklist-checklist-completion": "completion",
};

export const checklistProgram: GraphicProgram = {
  family: "checklist",
  build(input) {
    const ctx = context(input);
    if (input.variant === "checklist-notes-that-stack") return notesThatStack(ctx);
    if (input.variant === "checklist-open-the-steps") return openTheSteps(ctx);
    return listCard(ctx, LIST_VARIANTS[input.variant] ?? "tick");
  },
};
