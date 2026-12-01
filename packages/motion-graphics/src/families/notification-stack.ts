import { type Clip, type Ease, type Frames, type PathCmd, type Piece, roundedRectPath, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram, ImageSlotSource } from "../contract";
import {
  avatar,
  type Beat,
  blockTextPiece,
  contrastText,
  drawableText,
  dotPath,
  fadeFrames,
  type GraphicFace,
  graphicFace,
  icon,
  introSpan,
  type Move,
  moveTrack,
  mutedText,
  neutralTrack,
  originFor,
  outroSpan,
  panelPath,
  type Phases,
  phases,
  restBox,
  sequentialFades,
  type TextBlock,
  type TextBlockLine,
  textBlock,
  wholeWordBlock,
} from "../kit";

/**
 * notification-stack: three sender messages revealed as push banners, live comments or a pinned
 * thread (families.md §48). Exactly three message slots, each with a sender, a body, a metadata line
 * and an optional avatar upload; a slot with nothing typed and nothing uploaded collapses, and with
 * every slot empty the layout keeps three quiet skeleton rows (an initials-free avatar disc and two
 * soft bars), so it still reads as a stack and every avatar slot stays reachable. The title (thread
 * or app name) heads every layout.
 *
 * One row model serves every variant: the avatar at the reading start (topmost, the image slot),
 * the sender in the title face with its metadata at the line's end, the body in the body face below.
 * Right-to-left text mirrors the whole layout.
 *
 * Timing: every arrival, push, unfold and text fade finishes inside the intro (fractions of it, so a
 * one-second graphic compresses them together) and the reading hold is still. Nothing translucent
 * stacks: plates and cards fade alone over empty space or unfold opaque through clips, avatars and
 * glyphs pop and leave opaque by scale, text fades in turn on a settled plate, and on the way out
 * content leaves before the shapes it sits on.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const Z = { card: 0, bar: 1, plate: 2, highlight: 3, rule: 4, glyph: 6, mark: 7, text: 8, cursor: 12, avatar: 20 } as const;

const TIMING = {
  live: { introMs: 1600, outroMs: 340 },
  hook: { introMs: 1000, outroMs: 320 },
  discussion: { introMs: 1200, outroMs: 320 },
} as const;

const end = (beat: Beat) => beat.startMs + beat.durMs;
/** The part `a`..`b` (fractions) of `beat`. */
const sub = (beat: Beat, a: number, b: number): Beat => ({ startMs: beat.startMs + beat.durMs * a, durMs: beat.durMs * (b - a) });
const field = (input: GraphicBuildInput, key: string) => input.fields[key]?.text ?? "";
const still = (t: number) => (rest: number): Frames => [[t, rest]];
/** Grows from `from` to rest over `enter` (one overshoot) and shrinks away over `exit`, opaque throughout. */
const popFrames = (enter: Beat, exit: Beat, from = 0, ease: Ease = "outBack"): Frames => [[enter.startMs, from], [end(enter), 1, ease], [exit.startMs, 1], [end(exit), 0, "in"]];
const translate = (path: readonly PathCmd[], dx: number, dy: number): PathCmd[] =>
  path.map((command): PathCmd => {
    switch (command[0]) {
      case "Z": return command;
      case "C": return ["C", command[1] + dx, command[2] + dy, command[3] + dx, command[4] + dy, command[5] + dx, command[6] + dy];
      default: return [command[0], command[1] + dx, command[2] + dy];
    }
  });

/** A clip that is `box` with its bottom edge moving through `y2` frames. */
const dropClip = (box: { x1: number; y1: number; x2: number }, from: number, y2: Frames): Clip => ({ x1: [[from, box.x1]], y1: [[from, box.y1]], x2: [[from, box.x2]], y2 });

// ─── Context ────────────────────────────────────────────────────────────────

interface Row {
  readonly slot: number;
  readonly sender: string;
  readonly body: string;
  readonly meta: string;
  readonly image: ImageSlotSource | null;
  /** A stand-in row of a stack with nothing typed at all. */
  readonly skeleton: boolean;
}

interface Faces {
  readonly title: GraphicFace;
  readonly sender: GraphicFace;
  readonly body: GraphicFace;
  readonly initials: GraphicFace;
}

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly ph: Phases;
  readonly faces: Faces;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly accentInk: string;
  readonly muted: string;
  readonly soft: string;
  readonly avatarSoft: string;
  readonly rtl: boolean;
  readonly title: string;
  readonly rows: readonly Row[];
  /** Text, glyphs and avatars leave over `textOut`; shapes on a card over `innerOut`; cards over `cardOut`. */
  readonly textOut: Beat;
  readonly innerOut: Beat;
  readonly cardOut: Beat;
}

function rowsOf(input: GraphicBuildInput): Row[] {
  const all = [0, 1, 2].map((slot): Row => ({
    slot,
    sender: field(input, `message${slot + 1}Sender`),
    body: field(input, `message${slot + 1}Body`),
    meta: field(input, `message${slot + 1}Meta`),
    image: input.images[`avatar${slot + 1}`] ?? null,
    skeleton: false,
  }));
  const present = all.filter((row) => [row.sender, row.body, row.meta].some((text) => text.trim() !== "") || row.image !== null);
  return present.length > 0 ? present : all.map((row) => ({ ...row, skeleton: true }));
}

function context(input: GraphicBuildInput, timing: { readonly introMs: number; readonly outroMs: number }): Ctx {
  const { u, colours } = input;
  const ph = phases(input.fromMs, input.toMs, timing);
  const faces: Faces = {
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    sender: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    initials: graphicFace(input.fonts.body ?? "Inter", "bold"),
  };
  const panel = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const rows = rowsOf(input);
  const title = field(input, "title");
  // The stack reads in the direction of its first message (or sender, or title).
  const lead = [...rows.map((row) => row.body), ...rows.map((row) => row.sender), title].find((text) => text.trim() !== "") ?? "";
  const rtl = lead !== "" && textBlock({ text: lead, font: faces.body, sizePx: 30 * u, maxWidth: 1e6 }, input.measure).direction === "rtl";
  return {
    input,
    u,
    ph,
    faces,
    panel,
    ink,
    accent,
    accentInk: contrastText(accent, "#111111", "#FFFFFF"),
    muted: mutedText(ink, panel, 0.42),
    soft: neutralTrack(panel, ink, 0.09),
    avatarSoft: neutralTrack(panel, ink, 0.24),
    rtl,
    title,
    rows,
    textOut: outroSpan(ph, 0, 0.4),
    innerOut: outroSpan(ph, 0.4, 0.7),
    cardOut: outroSpan(ph, 0.7, 1),
  };
}

/**
 * `count` arrival beats inside the intro window `from`..`to` (fractions): each `len` long, `step`
 * apart, both shrunk by one factor when they would overrun the window.
 */
function staggered(ph: Phases, count: number, from: number, to: number, len: number, step: number): Beat[] {
  const need = len + step * Math.max(0, count - 1);
  const k = need > to - from ? (to - from) / need : 1;
  return Array.from({ length: count }, (_, index) => introSpan(ph, from + index * step * k, from + index * step * k + len * k));
}

// ─── Rows ───────────────────────────────────────────────────────────────────

interface RowStyle {
  readonly avatar: number;
  readonly avatarGap: number;
  readonly sender: number;
  readonly senderMin: number;
  readonly meta: number;
  readonly metaMin: number;
  readonly body: number;
  readonly bodyMin: number;
  readonly lines: number;
  readonly lineHeight: number;
  readonly lineGap: number;
}

interface RowInk {
  readonly sender: string;
  readonly body: string;
  readonly meta: string;
}

interface RowOptions {
  /** "space" keeps the avatar's room without drawing it (its identity shows elsewhere). */
  readonly avatar?: "draw" | "space" | "none";
  readonly sender?: boolean;
  readonly meta?: boolean;
  readonly avatarFill?: string;
  readonly ink?: Partial<RowInk>;
}

interface RowLayout {
  readonly row: Row;
  readonly style: RowStyle;
  /** Drawn avatar diameter, px (0: none). */
  readonly avatar: number;
  /** Room before the text column at the reading start, px. */
  readonly lead: number;
  readonly avatarFill: string;
  readonly ink: RowInk;
  readonly sender: TextBlock;
  readonly meta: TextBlock;
  readonly body: TextBlock;
  /** The sender line's baseline below the text top, px. */
  readonly baseline: number;
  readonly bodyTop: number;
  readonly textHeight: number;
  readonly height: number;
  readonly column: number;
  /** No sender line: the metadata sits at the end of the body's first line. */
  readonly metaBeside: boolean;
  /** Height of the sender line, px (0 without one). */
  readonly line: number;
}

const SKELETON = { first: 18, second: 16, gap: 14, firstShare: 0.42, secondShare: 0.78 } as const;

function layoutRow(ctx: Ctx, row: Row, style: RowStyle, width: number, options: RowOptions = {}): RowLayout {
  const { u, faces } = ctx;
  const { measure } = ctx.input;
  const mode = options.avatar ?? "draw";
  const D = style.avatar * u;
  const lead = mode === "none" ? 0 : D + style.avatarGap * u;
  const column = Math.max(1, width - lead);
  const ink: RowInk = { sender: ctx.ink, body: mutedText(ctx.ink, ctx.panel, 0.1), meta: ctx.muted, ...options.ink };
  const empty = textBlock({ text: "", font: faces.body, sizePx: style.body * u, maxWidth: column }, measure);
  const base = { row, style, avatar: mode === "draw" ? D : 0, lead, avatarFill: options.avatarFill ?? ctx.avatarSoft, ink, column, metaBeside: false, line: 0 };
  if (row.skeleton) {
    const textHeight = (SKELETON.first + SKELETON.gap + SKELETON.second) * u;
    return { ...base, sender: empty, meta: empty, body: empty, baseline: 0, bodyTop: 0, textHeight, height: Math.max(base.avatar, textHeight) };
  }
  const meta = options.meta === false ? empty : textBlock({ text: row.meta, font: faces.body, sizePx: style.meta * u, minSizePx: style.metaMin * u, maxWidth: column * 0.42 }, measure);
  const metaRoom = meta.lines.length > 0 ? meta.width + 16 * u : 0;
  const sender = options.sender === false ? empty : textBlock({ text: row.sender, font: faces.sender, sizePx: style.sender * u, minSizePx: style.senderMin * u, maxWidth: Math.max(1, column - metaRoom) }, measure);
  const metaBeside = sender.lines.length === 0 && meta.lines.length > 0 && drawableText(row.body).trim() !== "";
  const body = wholeWordBlock({ text: row.body, font: faces.body, sizePx: style.body * u, minSizePx: style.bodyMin * u, maxWidth: Math.max(1, column - (metaBeside ? metaRoom : 0)), maxLines: style.lines, lineHeight: style.lineHeight }, measure);
  const hasSender = sender.lines.length > 0;
  const hasMeta = meta.lines.length > 0 && !metaBeside;
  const baseline = Math.max(hasSender ? sender.font.capHeight * sender.sizePx : 0, hasMeta ? meta.font.capHeight * meta.sizePx : 0);
  const line = hasSender || hasMeta ? baseline + 0.24 * Math.max(hasSender ? sender.sizePx : 0, hasMeta ? meta.sizePx : 0) : 0;
  const bodyTop = line > 0 && body.lines.length > 0 ? line + style.lineGap * u : 0;
  const textHeight = body.lines.length > 0 ? bodyTop + body.height : line;
  return { ...base, sender, meta, body, baseline, bodyTop, textHeight, height: Math.max(base.avatar, textHeight), metaBeside, line };
}

interface RowMotion {
  readonly from: number;
  readonly x: (rest: number) => Frames;
  readonly y: (rest: number) => Frames;
  /** The avatar's scale: it pops and leaves opaque. */
  readonly avatar: Frames;
  readonly textIn: Beat;
  readonly textOut: Beat;
}

function rowMotion(beat: Beat, out: Beat, options: { x?: (rest: number) => Frames; y?: (rest: number) => Frames; avatar?: readonly [number, number]; text?: readonly [number, number] } = {}): RowMotion {
  const [a0, a1] = options.avatar ?? [0, 0.6];
  const [t0, t1] = options.text ?? [0.3, 1];
  return { from: beat.startMs, x: options.x ?? still(beat.startMs), y: options.y ?? still(beat.startMs), avatar: popFrames(sub(beat, a0, a1), out), textIn: sub(beat, t0, t1), textOut: out };
}

type Part = "sender" | "meta" | "body" | "skeleton";

interface TextEntry {
  readonly piece: Piece;
  readonly part: Part;
  readonly line: number;
}

interface DrawnRow {
  readonly avatar: Piece[];
  readonly text: TextEntry[];
}

/** A row's pieces resting with its top at `top` between `x1` and `x2` (avatar on the reading start); text not yet faded. */
function drawRow(ctx: Ctx, L: RowLayout, at: { readonly x1: number; readonly x2: number; readonly top: number }, m: RowMotion, id: string): DrawnRow {
  const { u, input } = ctx;
  const cx1 = ctx.rtl ? at.x1 : at.x1 + L.lead;
  const cx2 = ctx.rtl ? at.x2 - L.lead : at.x2;
  const textTop = at.top + (L.height - L.textHeight) / 2;
  const ride = (x: number, y: number): Track => ({ x: m.x(x), y: m.y(y) });
  const startX = (width: number) => (ctx.rtl ? cx2 - width : cx1);
  const endX = (width: number) => (ctx.rtl ? cx1 : cx2 - width);
  const text = (block: TextBlock, line: TextBlockLine, key: string, x: number, y: number, fill: string): Piece =>
    blockTextPiece(block, { id: `${id}:${key}`, z: Z.text, fromMs: m.from, toMs: input.toMs, text: line.text, fill, anchor: "baseline-left", track: ride(x, y), language: input.language });
  const avatarPieces: Piece[] = [];
  if (L.avatar > 0) {
    const x = ctx.rtl ? at.x2 - L.avatar / 2 : at.x1 + L.avatar / 2;
    const y = at.top + L.avatar / 2;
    avatarPieces.push(...avatarDisc(ctx, `${id}:avatar`, L.row, { x, y }, L.avatar, L.avatarFill, { ...ride(x, y), sx: m.avatar, sy: m.avatar }, m.from));
  }
  const entries: TextEntry[] = [];
  if (L.row.skeleton) {
    const w1 = L.column * SKELETON.firstShare;
    const w2 = L.column * SKELETON.secondShare;
    const bar = (width: number, top: number, height: number) => roundedRectPath(ctx.rtl ? -width : 0, top, width, height, height / 2);
    const anchorX = ctx.rtl ? cx2 : cx1;
    entries.push({
      part: "skeleton",
      line: 0,
      piece: {
        id: `${id}:skeleton`,
        kind: "shape",
        z: Z.text,
        fromMs: m.from,
        toMs: input.toMs,
        track: ride(anchorX, textTop),
        path: [...bar(w1, 0, SKELETON.first * u), ...bar(w2, (SKELETON.first + SKELETON.gap) * u, SKELETON.second * u)],
        fill: { colour: neutralTrack(ctx.panel, ctx.ink, 0.2) },
      },
    });
    return { avatar: avatarPieces, text: entries };
  }
  const senderLine = L.sender.lines[0];
  if (senderLine) entries.push({ part: "sender", line: 0, piece: text(L.sender, senderLine, "sender", startX(senderLine.width), textTop + L.baseline, L.ink.sender) });
  const metaLine = L.meta.lines[0];
  if (metaLine) {
    const baseline = L.metaBeside && L.body.lines[0] ? textTop + L.bodyTop + L.body.lines[0].baseline : textTop + L.baseline;
    entries.push({ part: "meta", line: 0, piece: text(L.meta, metaLine, "meta", endX(metaLine.width), baseline, L.ink.meta) });
  }
  L.body.lines.forEach((line, index) => {
    entries.push({ part: "body", line: index, piece: text(L.body, line, `body:${index}`, startX(line.width), textTop + L.bodyTop + line.baseline, L.ink.body) });
  });
  return { avatar: avatarPieces, text: entries };
}

/** An avatar of `row` (its upload, or the initials disc), with its slot's key. */
function avatarDisc(ctx: Ctx, id: string, row: Row, at: { x: number; y: number }, diameter: number, fill: string, track: Track, from: number): Piece[] {
  return avatar({
    id,
    z: Z.avatar,
    fromMs: from,
    toMs: ctx.input.toMs,
    x: at.x,
    y: at.y,
    diameter,
    name: row.skeleton ? "" : row.sender,
    slot: `avatar${row.slot + 1}`,
    image: row.image,
    fill,
    ink: contrastText(fill, "#111111", "#FFFFFF"),
    font: ctx.faces.initials,
    track,
    language: ctx.input.language,
  }, ctx.input.measure).pieces;
}

const shares = (beat: Beat, count: number): Beat[] => Array.from({ length: count }, (_, index) => sub(beat, index / count, (index + 1) / count));

/** `entries` fading in one after another over their beats, and out in reverse order over `out`: never two partly transparent at once. */
function inOrder(entries: readonly { readonly piece: Piece; readonly fadeIn: Beat }[], out: Beat): Piece[] {
  const outs = sequentialFades(out, out, entries.length);
  return entries.map(({ piece, fadeIn }, index) => ({ ...piece, fromMs: fadeIn.startMs, track: { ...piece.track, o: fadeFrames(fadeIn, outs[index]!.fadeOut) } }));
}

/** A drawn row's pieces: text fades in turn over `m.textIn`; parts matching `late` fade afterwards over its beat. */
function rowPieces(drawn: DrawnRow, m: RowMotion, late?: { readonly beat: Beat; readonly test: (entry: TextEntry) => boolean }): Piece[] {
  const early = drawn.text.filter((entry) => !late?.test(entry));
  const after = late ? drawn.text.filter((entry) => late.test(entry)) : [];
  const ins = [...shares(m.textIn, early.length), ...(late ? shares(late.beat, after.length) : [])];
  return [...drawn.avatar, ...inOrder([...early, ...after].map((entry, index) => ({ piece: entry.piece, fadeIn: ins[index]! })), m.textOut)];
}

// ─── Column ─────────────────────────────────────────────────────────────────

interface Item {
  readonly height: number;
  readonly gap: number;
  readonly draw: (top: number) => Piece[];
}

const finish = (ctx: Ctx, pieces: Piece[]): GraphicBuildResult => ({ pieces, box: restBox(pieces, ctx.input.measure, ctx.ph, ctx.input.centerPx) });

const PILL = { height: 56, padX: 24, dot: 7, dotGap: 12, size: 26, min: 20 } as const;

/** The title in a small panel pill (a dot at its start); null when the title is empty. */
function titlePill(ctx: Ctx, beat: Beat, shapeOut: Beat, x1: number, x2: number, align: "start" | "center", gap: number): Item | null {
  const { u, input } = ctx;
  const dotRoom = (PILL.dot * 2 + PILL.dotGap) * u;
  const block = textBlock({ text: ctx.title, font: ctx.faces.title, sizePx: PILL.size * u, minSizePx: PILL.min * u, maxWidth: Math.max(1, x2 - x1 - 2 * PILL.padX * u - dotRoom) }, input.measure);
  const line = block.lines[0];
  if (!line) return null;
  const width = line.width + 2 * PILL.padX * u + dotRoom;
  const height = PILL.height * u;
  return {
    height,
    gap,
    draw: (top) => {
      const cy = top + height / 2;
      const left = align === "center" ? (x1 + x2) / 2 - width / 2 : ctx.rtl ? x2 - width : x1;
      const cx = left + width / 2;
      const enter = sub(beat, 0, 0.55);
      const rise: Move = { pose: { dy: 10 * u }, ease: "outQuint", fadeShare: 0.7 };
      const dotX = ctx.rtl ? left + width - (PILL.padX + PILL.dot) * u : left + (PILL.padX + PILL.dot) * u;
      const textX = ctx.rtl ? left + PILL.padX * u : left + PILL.padX * u + dotRoom;
      const fixed = (x: number, y: number): Track => ({ x: [[enter.startMs, x]], y: [[enter.startMs, y]] });
      const dotScale = popFrames(sub(beat, 0.5, 0.85), ctx.textOut);
      return [
        { id: "title:pill", kind: "shape", z: Z.plate, fromMs: enter.startMs, toMs: input.toMs, track: moveTrack({ x: cx, y: cy }, { move: rise, beat: enter }, { move: { pose: {}, ease: "linear", fadeShare: 1 }, beat: shapeOut }), path: roundedRectPath(-width / 2, -height / 2, width, height, height / 2), fill: { colour: ctx.panel } },
        { id: "title:dot", kind: "shape", z: Z.glyph, fromMs: sub(beat, 0.5, 1).startMs, toMs: input.toMs, track: { ...fixed(dotX, cy), sx: dotScale, sy: dotScale }, path: dotPath(PILL.dot * u), fill: { colour: ctx.accent } },
        ...inOrder([{ piece: blockTextPiece(block, { id: "title:text", z: Z.text, fromMs: enter.startMs, toMs: input.toMs, text: line.text, fill: ctx.ink, anchor: "baseline-left", track: fixed(textX, cy + (block.font.capHeight * block.sizePx) / 2), language: input.language }), fadeIn: sub(beat, 0.55, 1) }], ctx.textOut),
      ];
    },
  };
}

/** The title as one line of text (no pill), or null when empty. */
function titleLine(ctx: Ctx, size: number, min: number, maxWidth: number): { block: TextBlock; line: TextBlockLine } | null {
  const block = textBlock({ text: ctx.title, font: ctx.faces.title, sizePx: size * ctx.u, minSizePx: min * ctx.u, maxWidth: Math.max(1, maxWidth) }, ctx.input.measure);
  const line = block.lines[0];
  return line ? { block, line } : null;
}

function titlePiece(ctx: Ctx, title: { block: TextBlock; line: TextBlockLine }, x: number, baseline: number, fill: string, fadeIn: Beat, id = "title"): Piece {
  return inOrder([{ piece: blockTextPiece(title.block, { id, z: Z.text, fromMs: fadeIn.startMs, toMs: ctx.input.toMs, text: title.line.text, fill, anchor: "baseline-left", track: { x: [[fadeIn.startMs, x]], y: [[fadeIn.startMs, baseline]] }, language: ctx.input.language }), fadeIn }], ctx.textOut)[0]!;
}

/** A glyph that pops opaque at `at` over `enter` and leaves over `exit`. */
function popGlyph(ctx: Ctx, id: string, z: number, at: { x: number; y: number }, path: PathCmd[], colour: string, enter: Beat, exit: Beat, extra: Partial<Track> = {}): Piece {
  const scale = popFrames(enter, exit);
  return { id, kind: "shape", z, fromMs: enter.startMs, toMs: ctx.input.toMs, track: { x: [[enter.startMs, at.x]], y: [[enter.startMs, at.y]], sx: scale, sy: scale, ...extra }, path, fill: { colour } };
}

const fadeOnly: Move = { pose: {}, ease: "linear", fadeShare: 1 };

// ─── Three incoming notes ───────────────────────────────────────────────────

// ─── Notify preferences ─────────────────────────────────────────────────────

// ─── Live comment stack ─────────────────────────────────────────────────────

const LIVE_ROW: RowStyle = { avatar: 58, avatarGap: 18, sender: 28, senderMin: 22, meta: 22, metaMin: 18, body: 30, bodyMin: 24, lines: 2, lineHeight: 1.22, lineGap: 6 };
const LIVE = { width: 760, padX: 30, padY: 28, radius: 32, header: 40, headerGap: 24, dot: 8, titleSize: 28, titleMin: 22, rowGap: 22, rise: 22 } as const;

/** Comment rows arrive one by one at the bottom of a fixed live-thread box, pushing older rows up. */
function liveCommentStack(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, TIMING.live);
  const { u, ph } = ctx;
  const L0 = LIVE;
  const cx = input.centerPx.x;
  const width = L0.width * u;
  const inner = width - 2 * L0.padX * u;
  const layouts = ctx.rows.map((row, index) => layoutRow(ctx, row, LIVE_ROW, inner, { avatarFill: index === 0 ? ctx.accent : ctx.avatarSoft }));
  const gap = L0.rowGap * u;
  const listHeight = layouts.reduce((sum, L) => sum + L.height, 0) + gap * (layouts.length - 1);
  const height = 2 * L0.padY * u + L0.header * u + L0.headerGap * u + listHeight;
  const top = input.centerPx.y - height / 2;
  const x1 = cx - inner / 2;
  const x2 = cx + inner / 2;
  const pieces: Piece[] = [];
  const boxIn = introSpan(ph, 0, 0.14);
  // On the way out: header first, then the rows oldest first, then the box.
  const outs = shares(outroSpan(ph, 0, 0.55), layouts.length + 1);
  const boxOut = outroSpan(ph, 0.55, 1);
  pieces.push({ id: "box", kind: "shape", z: Z.card, fromMs: boxIn.startMs, toMs: input.toMs, track: moveTrack({ x: cx, y: top + height / 2 }, { move: { pose: { dy: 14 * u }, ease: "outQuint", fadeShare: 0.7 }, beat: boxIn }, { move: fadeOnly, beat: boxOut }), path: roundedRectPath(-width / 2, -height / 2, width, height, L0.radius * u), fill: { colour: ctx.panel } });
  const headerY = top + L0.padY * u + (L0.header * u) / 2;
  const dotAt = { x: ctx.rtl ? x2 - L0.dot * u : x1 + L0.dot * u, y: headerY };
  pieces.push(popGlyph(ctx, "live:dot", Z.glyph, dotAt, dotPath(L0.dot * u), ctx.accent, introSpan(ph, 0.08, 0.18), outs[0]!));
  const title = titleLine(ctx, L0.titleSize, L0.titleMin, inner - (2 * L0.dot + 14) * u);
  if (title) {
    const tx = ctx.rtl ? x2 - (2 * L0.dot + 14) * u - title.line.width : x1 + (2 * L0.dot + 14) * u;
    const fadeIn = introSpan(ph, 0.1, 0.2);
    pieces.push(inOrder([{ piece: blockTextPiece(title.block, { id: "title", z: Z.text, fromMs: fadeIn.startMs, toMs: input.toMs, text: title.line.text, fill: ctx.ink, anchor: "baseline-left", track: { x: [[fadeIn.startMs, tx]], y: [[fadeIn.startMs, headerY + (title.block.font.capHeight * title.block.sizePx) / 2]] }, language: input.language }), fadeIn }], outs[0]!)[0]!);
  }
  const listTop = top + L0.padY * u + L0.header * u + L0.headerGap * u;
  const beats = staggered(ph, layouts.length, 0.2, 1, 0.27, 0.27);
  const pushes = beats.map((beat, index) => ({ beat: sub(beat, 0, 0.32), by: layouts[index]!.height + gap }));
  let rowTop = listTop;
  layouts.forEach((L, index) => {
    const beat = beats[index]!;
    const arrive = sub(beat, 0.32, 1);
    const later = pushes.slice(index + 1);
    const y = (rest: number): Frames => {
      let current = rest + later.reduce((sum, push) => sum + push.by, 0);
      const frames: [number, number, Ease?][] = [[arrive.startMs, current + L0.rise * u], [arrive.startMs + arrive.durMs * 0.6, current, "outQuint"]];
      for (const push of later) {
        frames.push([push.beat.startMs, current], [end(push.beat), current - push.by, "outQuint"]);
        current -= push.by;
      }
      return frames;
    };
    const m = rowMotion(arrive, outs[index + 1]!, { y, avatar: [0, 0.6], text: [0.2, 1] });
    pieces.push(...rowPieces(drawRow(ctx, L, { x1, x2, top: rowTop }, m, `comment:${index}`), m));
    rowTop += L.height + gap;
  });
  return finish(ctx, pieces);
}

// ─── Saved comment window ───────────────────────────────────────────────────

const REPLY_ROW: RowStyle = { avatar: 46, avatarGap: 16, sender: 26, senderMin: 21, meta: 21, metaMin: 18, body: 28, bodyMin: 23, lines: 2, lineHeight: 1.2, lineGap: 4 };

// ─── Pinned comment card ────────────────────────────────────────────────────

// ─── New message banner ─────────────────────────────────────────────────────

// ─── Incoming guest call ────────────────────────────────────────────────────

// ─── Comment speech hook ────────────────────────────────────────────────────

const HOOK = { width: 760, minWidth: 420, padX: 40, padY: 34, radius: 40, tail: { inset: 70, width: 54, height: 40 }, size: 46, min: 34, lines: 3, lineHeight: 1.18, author: { avatar: 56, height: 76, padX: 12, gap: 16, size: 28, min: 22, metaSize: 22, metaMin: 18 }, authorGap: 12, rowIndent: 60, rowPadX: 24, rowPadY: 18, rowRadius: 26, rowGap: 12 } as const;

/** A speech-shaped lead message springs from its tail; its author and two smaller comments attach below; the thread title reveals last. */
function commentSpeechHook(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, TIMING.hook);
  const { u, ph } = ctx;
  const H = HOOK;
  const { measure, language } = input;
  const cx = input.centerPx.x;
  const width = H.width * u;
  const [leadRow, ...restRows] = ctx.rows;
  const lead = leadRow!;
  const bubbleText = lead.skeleton ? "" : lead.body.trim() !== "" ? lead.body : lead.sender;
  const block = wholeWordBlock({ text: bubbleText, font: ctx.faces.title, sizePx: H.size * u, minSizePx: H.min * u, maxWidth: width - 2 * H.padX * u, maxLines: H.lines, lineHeight: H.lineHeight }, measure);
  const bubbleH = Math.max(110 * u, block.height + 2 * H.padY * u);
  // The bubble hugs its text from the reading start.
  const bubbleW = Math.min(width, Math.max(H.minWidth * u, block.width + 2 * H.padX * u));
  const authorRow: Row = { ...lead, sender: lead.body.trim() !== "" ? lead.sender : "", body: "" };
  const A = H.author;
  const authorStyle: RowStyle = { avatar: A.avatar, avatarGap: A.gap, sender: A.size, senderMin: A.min, meta: A.metaSize, metaMin: A.metaMin, body: 20, bodyMin: 20, lines: 1, lineHeight: 1.2, lineGap: 0 };
  const authorL = layoutRow(ctx, { ...authorRow, skeleton: false }, authorStyle, width * 0.62, { avatarFill: ctx.accent });
  // The author pill hugs its row.
  const authorTextW = Math.max(authorL.sender.width + (authorL.meta.lines.length > 0 ? authorL.meta.width + 16 * u : 0), 0);
  const pillW = 2 * A.padX * u + A.avatar * u + (authorTextW > 0 ? A.gap * u + authorTextW + 10 * u : 0);
  const pillH = A.height * u;
  const rows = restRows.map((row) => layoutRow(ctx, row, REPLY_ROW, width - H.rowIndent * u - 2 * H.rowPadX * u));
  const rowHeights = rows.map((L) => L.height + 2 * H.rowPadY * u);
  const pillGap = 18 * u;
  const titleItem = titlePill(ctx, introSpan(ph, 0.84, 1), ctx.innerOut, cx - width / 2, cx + width / 2, "start", 0);
  const titleH = titleItem ? titleItem.height + pillGap : 0;
  const tailH = H.tail.height * u;
  const total = titleH + bubbleH + tailH + H.authorGap * u + pillH + rowHeights.reduce((sum, h) => sum + h + H.rowGap * u, 0);
  const top = input.centerPx.y - total / 2;
  const left = cx - width / 2;
  const right = cx + width / 2;
  const pieces: Piece[] = [];
  if (titleItem) pieces.push(...titleItem.draw(top));
  const bubbleTop = top + titleH;
  const tail = { side: ctx.rtl ? "bottom-right" as const : "bottom-left" as const, inset: H.tail.inset * u, width: H.tail.width * u, height: tailH };
  const tipX = ctx.rtl ? right - H.tail.inset * u + H.tail.width * u * 0.18 : left + H.tail.inset * u - H.tail.width * u * 0.18;
  const tip = { x: tipX, y: bubbleTop + bubbleH + tailH };
  const spring = introSpan(ph, 0, 0.36);
  const scale: Frames = [[spring.startMs, 0.6], [end(spring), 1, "spring"], [ctx.cardOut.startMs, 1], [end(ctx.cardOut), 0.6, "in"]];
  pieces.push({
    id: "bubble",
    kind: "shape",
    z: Z.plate,
    fromMs: spring.startMs,
    toMs: input.toMs,
    track: { x: [[spring.startMs, tip.x]], y: [[spring.startMs, tip.y]], sx: scale, sy: scale, rz: [[spring.startMs, ctx.rtl ? 8 : -8], [end(spring), 0, "outQuint"]], o: fadeFrames(sub(spring, 0, 0.4), ctx.cardOut) },
    origin: originFor(tip, { x: ctx.rtl ? right - bubbleW / 2 : left + bubbleW / 2, y: bubbleTop + bubbleH / 2 }),
    path: panelPath(bubbleW, bubbleH, H.radius * u, tail),
    fill: { colour: ctx.accent },
  });
  const textIn = introSpan(ph, 0.3, 0.5);
  const textTop = bubbleTop + (bubbleH - block.height) / 2;
  const lineShares = shares(textIn, block.lines.length);
  pieces.push(...inOrder(block.lines.map((line, index) => {
    const x = ctx.rtl ? right - H.padX * u - line.width : left + H.padX * u;
    return { piece: blockTextPiece(block, { id: `hook:${index}`, z: Z.text, fromMs: textIn.startMs, toMs: input.toMs, text: line.text, fill: ctx.accentInk, anchor: "baseline-left", track: { x: [[textIn.startMs, x]], y: [[textIn.startMs, textTop + line.baseline]] }, language }), fadeIn: lineShares[index]! };
  }), ctx.textOut));
  if (block.lines.length === 0) {
    // Nothing to say yet: three still dots in the bubble.
    const dots = [-1, 0, 1].flatMap((n) => translate(dotPath(9 * u), n * 30 * u, 0));
    pieces.push(...inOrder([{ piece: { id: "hook:dots", kind: "shape", z: Z.text, fromMs: textIn.startMs, toMs: input.toMs, track: { x: [[textIn.startMs, ctx.rtl ? right - bubbleW / 2 : left + bubbleW / 2]], y: [[textIn.startMs, bubbleTop + bubbleH / 2]] }, path: dots, fill: { colour: ctx.accentInk } }, fadeIn: textIn }], ctx.textOut));
  }
  // The author pill under the tail: the avatar sits right below the tip.
  const pillTop = tip.y + H.authorGap * u;
  const pillX1 = ctx.rtl ? tip.x + (A.padX + A.avatar / 2) * u - pillW : tip.x - (A.padX + A.avatar / 2) * u;
  const authorIn = introSpan(ph, 0.42, 0.62);
  const pillIn = sub(authorIn, 0, 0.45);
  pieces.push({ id: "author:pill", kind: "shape", z: Z.plate, fromMs: pillIn.startMs, toMs: input.toMs, track: moveTrack({ x: pillX1 + pillW / 2, y: pillTop + pillH / 2 }, { move: { pose: { dy: -8 * u }, ease: "outQuint", fadeShare: 0.8 }, beat: pillIn }, { move: fadeOnly, beat: ctx.innerOut }), path: roundedRectPath(-pillW / 2, -pillH / 2, pillW, pillH, pillH / 2), fill: { colour: ctx.panel } });
  const authorM = rowMotion(authorIn, ctx.textOut, { avatar: [0.4, 0.8], text: [0.45, 1] });
  pieces.push(...rowPieces(drawRow(ctx, authorL, { x1: pillX1 + A.padX * u, x2: pillX1 + pillW - A.padX * u, top: pillTop + (pillH - authorL.height) / 2 }, authorM, "author"), authorM));
  // Two comment rows attach below.
  const rx1 = ctx.rtl ? left : left + H.rowIndent * u;
  const rx2 = ctx.rtl ? right - H.rowIndent * u : right;
  const beats = staggered(ph, rows.length, 0.56, 0.86, 0.22, 0.12);
  let rowTop = pillTop + pillH + H.rowGap * u;
  rows.forEach((L, index) => {
    const h = rowHeights[index]!;
    const beat = beats[index]!;
    const plateIn = sub(beat, 0, 0.45);
    pieces.push({ id: `comment:${index}:plate`, kind: "shape", z: Z.plate, fromMs: plateIn.startMs, toMs: input.toMs, track: moveTrack({ x: (rx1 + rx2) / 2, y: rowTop + h / 2 }, { move: { pose: { dy: -12 * u }, ease: "outQuint", fadeShare: 0.8 }, beat: plateIn }, { move: fadeOnly, beat: ctx.innerOut }), path: roundedRectPath(-(rx2 - rx1) / 2, -h / 2, rx2 - rx1, h, H.rowRadius * u), fill: { colour: ctx.panel } });
    const m = rowMotion(beat, ctx.textOut, { avatar: [0.42, 0.85], text: [0.45, 1] });
    pieces.push(...rowPieces(drawRow(ctx, L, { x1: rx1 + H.rowPadX * u, x2: rx2 - H.rowPadX * u, top: rowTop + H.rowPadY * u }, m, `comment:${index}`), m));
    rowTop += h + H.rowGap * u;
  });
  return finish(ctx, pieces);
}

// ─── Discussion card ────────────────────────────────────────────────────────

const DISCUSSION_LEAD: RowStyle = { avatar: 76, avatarGap: 22, sender: 32, senderMin: 25, meta: 23, metaMin: 19, body: 34, bodyMin: 27, lines: 3, lineHeight: 1.24, lineGap: 8 };
const DISCUSSION_REPLY: RowStyle = { avatar: 50, avatarGap: 16, sender: 28, senderMin: 22, meta: 22, metaMin: 18, body: 28, bodyMin: 23, lines: 2, lineHeight: 1.2, lineGap: 4 };
const DISCUSSION = { width: 800, radius: 30, padX: 34, padTop: 30, padBottom: 32, header: 40, glyph: 32, titleSize: 30, titleMin: 23, ruleGap: 22, rule: 2, leadGap: 34, replyGap: 22, line: 4 } as const;

/** A discussion window opens on its main message first, then grows to show two indented replies on a connector. */
function discussionCard(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, TIMING.discussion);
  const { u, ph } = ctx;
  const D = DISCUSSION;
  const cx = input.centerPx.x;
  const width = D.width * u;
  const inner = width - 2 * D.padX * u;
  const [leadRow, ...replyRows] = ctx.rows;
  const lead = layoutRow(ctx, leadRow!, DISCUSSION_LEAD, inner, { avatarFill: ctx.accent });
  const indent = (DISCUSSION_LEAD.avatar + DISCUSSION_LEAD.avatarGap) * u;
  const replies = replyRows.map((row) => layoutRow(ctx, row, DISCUSSION_REPLY, inner - indent, { ink: { meta: ctx.accent } }));
  const repliesH = replies.reduce((sum, L) => sum + L.height, 0) + D.replyGap * u * Math.max(0, replies.length - 1);
  const headH = D.padTop * u + D.header * u + (2 * D.ruleGap + D.rule) * u + lead.height;
  const height = headH + (replies.length > 0 ? D.leadGap * u + repliesH : 0) + D.padBottom * u;
  const top = input.centerPx.y - height / 2;
  const left = cx - width / 2;
  const right = cx + width / 2;
  const x1 = left + D.padX * u;
  const x2 = right - D.padX * u;
  const s = (offset: number) => (ctx.rtl ? x2 - offset : x1 + offset);
  const pieces: Piece[] = [];
  const cardIn = introSpan(ph, 0, 0.12);
  const first = introSpan(ph, 0, 0.3);
  const second = introSpan(ph, 0.5, 0.68);
  const margin = 80 * u;
  const y2: Frames = replies.length > 0
    ? [[first.startMs, top], [end(first), top + headH + D.padBottom * u, "outQuint"], [second.startMs, top + headH + D.padBottom * u], [end(second), top + height + margin, "inOut"]]
    : [[first.startMs, top], [end(first), top + height + margin, "outQuint"]];
  pieces.push({ id: "card", kind: "shape", z: Z.card, fromMs: cardIn.startMs, toMs: input.toMs, track: { x: [[cardIn.startMs, cx]], y: [[cardIn.startMs, top + height / 2]], o: fadeFrames(cardIn, ctx.cardOut) }, path: roundedRectPath(-width / 2, -height / 2, width, height, D.radius * u), fill: { colour: ctx.panel }, clip: dropClip({ x1: left - margin, y1: top - margin, x2: right + margin }, cardIn.startMs, y2) });
  const headerY = top + D.padTop * u + (D.header * u) / 2;
  pieces.push(popGlyph(ctx, "glyph", Z.glyph, { x: s((D.glyph / 2) * u), y: headerY }, icon("comment", D.glyph * u).body, ctx.accent, introSpan(ph, 0.12, 0.26), ctx.textOut));
  const title = titleLine(ctx, D.titleSize, D.titleMin, inner - (D.glyph + 16) * u);
  if (title) pieces.push(titlePiece(ctx, title, ctx.rtl ? x2 - (D.glyph + 16) * u - title.line.width : x1 + (D.glyph + 16) * u, headerY + (title.block.font.capHeight * title.block.sizePx) / 2, ctx.ink, introSpan(ph, 0.16, 0.28)));
  const ruleY = top + D.padTop * u + D.header * u + D.ruleGap * u;
  const ruleIn = introSpan(ph, 0.18, 0.32);
  pieces.push({ id: "rule", kind: "shape", z: Z.rule, fromMs: ruleIn.startMs, toMs: input.toMs, track: { x: [[ruleIn.startMs, cx]], y: [[ruleIn.startMs, ruleY]], sx: [[ruleIn.startMs, 0], [end(ruleIn), 1, "outQuint"]], o: fadeFrames({ startMs: ruleIn.startMs, durMs: 0 }, ctx.innerOut) }, path: roundedRectPath(-inner / 2, 0, inner, D.rule * u, (D.rule / 2) * u), fill: { colour: neutralTrack(ctx.panel, ctx.ink, 0.14) } });
  const leadTop = ruleY + (D.rule + D.ruleGap) * u;
  const leadM = rowMotion(introSpan(ph, 0.26, 0.52), ctx.textOut);
  pieces.push(...rowPieces(drawRow(ctx, lead, { x1, x2, top: leadTop }, leadM, "lead"), leadM));
  if (replies.length > 0) {
    const avatarX = s((DISCUSSION_LEAD.avatar / 2) * u);
    const lineTop = leadTop + DISCUSSION_LEAD.avatar * u + 10 * u;
    const beats = staggered(ph, replies.length, 0.62, 1, 0.24, 0.14);
    let replyTop = leadTop + lead.height + D.leadGap * u;
    const stubs: { y: number; edge: number }[] = [];
    replies.forEach((L, index) => {
      const m = rowMotion(beats[index]!, ctx.textOut);
      pieces.push(...rowPieces(drawRow(ctx, L, { x1: ctx.rtl ? x1 : x1 + indent, x2: ctx.rtl ? x2 - indent : x2, top: replyTop }, m, `reply:${index}`), m));
      const avatarEdge = ctx.rtl ? x2 - indent + 8 * u : x1 + indent - 8 * u;
      stubs.push({ y: replyTop + (DISCUSSION_REPLY.avatar / 2) * u, edge: avatarEdge });
      replyTop += L.height + D.replyGap * u;
    });
    const lineW = D.line * u;
    const lastY = stubs[stubs.length - 1]!.y;
    const stubLen = Math.abs(stubs[0]!.edge - avatarX);
    const path = [
      ...roundedRectPath(-lineW / 2, 0, lineW, lastY - lineTop + lineW / 2, lineW / 2),
      ...stubs.flatMap((stub) => roundedRectPath(ctx.rtl ? -stubLen : -lineW / 2, stub.y - lineTop - lineW / 2, stubLen + lineW / 2, lineW, lineW / 2)),
    ];
    const grow = introSpan(ph, 0.56, 0.78);
    pieces.push({ id: "connector", kind: "shape", z: Z.rule, fromMs: grow.startMs, toMs: end(ctx.innerOut), track: { x: [[grow.startMs, avatarX]], y: [[grow.startMs, lineTop]] }, path, fill: { colour: ctx.accent }, clip: dropClip({ x1: Math.min(avatarX, stubs[0]!.edge) - 10 * u, y1: lineTop - 2 * u, x2: Math.max(avatarX, stubs[0]!.edge) + 10 * u }, grow.startMs, [[grow.startMs, lineTop - 2 * u], [end(grow), lastY + 10 * u, "inOut"], [ctx.innerOut.startMs, lastY + 10 * u], [end(ctx.innerOut), lineTop - 2 * u, "in"]]) });
  }
  return finish(ctx, pieces);
}

/** Each template's intro and outro (its `phases` timing). */
export const NOTIFICATION_STACK_TIMING: Readonly<Record<string, { readonly introMs: number; readonly outroMs: number }>> = {
  "notification-stack-live-comment-stack": TIMING.live,
  "notification-stack-comment-speech-hook": TIMING.hook,
  "notification-stack-discussion-card": TIMING.discussion,
};

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "notification-stack-live-comment-stack": liveCommentStack,
  "notification-stack-comment-speech-hook": commentSpeechHook,
  "notification-stack-discussion-card": discussionCard,
};

export const notificationStackProgram: GraphicProgram = {
  family: "notification-stack",
  build(input) {
    const variant = VARIANTS[input.variant] ?? liveCommentStack;
    return variant(input);
  },
};
