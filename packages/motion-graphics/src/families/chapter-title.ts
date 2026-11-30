import { arcPath, type Clip, type Ease, ellipsePath, type Frames, type PathCmd, type Piece, polygonPath, roundedRectPath, type ShapePiece, type TextPiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  combine,
  contrastRatio,
  contrastText,
  fadeScale,
  type GraphicFace,
  graphicFace,
  inTurn,
  introSpan,
  lineAnchor,
  mirrorPieces,
  mixColour,
  type Move,
  moveTrack,
  mutedText,
  neutralTrack,
  outroSpan,
  type Phases,
  phases,
  phraseSpans,
  popOpaque,
  restBox,
  rise,
  shrink,
  shrinkOpaque,
  softShadow,
  type TextAlign,
  type TextBlock,
  textBlock,
} from "../kit";

/**
 * chapter-title: a chapter or episode number with its title and a guest or section footer
 * (families.md §33). Eight layouts, one program:
 *
 * - `chapter-tabs`: an accent tab with the number slides out from the left, a panel tab with the
 *   title and footer from the right; the text rises onto them and a small spark pops on a corner.
 * - `episode-pass`: a cord drops, a tall ticket swings in hanging from its eyelet and settles; the
 *   number and title appear across its perforation and an accent footer strip extends from its base.
 * - `ribbon-headline`: two notched ribbons cross in from opposite sides on one tilt, the title splits
 *   across them, and the number and footer chips pop outside them.
 * - `lesson-border-title`: a poster card draws its inner border edge by edge, a number lozenge pops
 *   on the top edge, and the title and footer wipe up into the centre.
 * - `folder-chapter`: a folder pops up and opens its front flap beside the number; the title extends
 *   to the right and the footer reveals below.
 * - `underline-thesis`: two headline lines rise in stagger, a pen underline and a loose circle around
 *   one keyword draw; the number chip and footer stay clear of the annotations.
 * - `outline-echo-title`: two outlined echoes of the title wipe in at offsets, then the filled title
 *   slides into alignment over them; number and footer settle around it.
 * - `step-slash-divider`: a slash sweeps down, a large number drops beside it, the title strip
 *   extends from the slash and a small footer chip pops below.
 *
 * The number is optional: without it the number's plate or chip is not drawn. Title and footer
 * collapse when blank; the plates keep a minimum size so an empty graphic still shows its frame.
 *
 * Stacking (kit/stacking.ts): at most one plate per layout casts a shadow; every other plate is
 * revealed by a clip, a slide or an opaque scale; text fades only on an opaque plate, and lines that
 * may touch fade in turn (`inTurn`). Every track settles by the intro's end and holds still until the
 * outro. Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1), within 900u.
 */

type Pt = { readonly x: number; readonly y: number };
type Rect = { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number };

export const CHAPTER_TITLE_TIMING = { introMs: 760, outroMs: 320 } as const;
const Z = { shadowed: 0, plate: 2, plate2: 3, mark: 5, echo: 7, text: 10, chip: 12, chipText: 13 } as const;

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly ph: Phases;
  readonly c: Pt;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly onAccent: string;
  readonly muted: string;
  /** The accent where it reads on the panel, else the text colour. */
  readonly accentOnPanel: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly number: string;
  readonly titleText: string;
  readonly footer: string;
}

function context(input: GraphicBuildInput): Ctx {
  const panel = input.colours.panel!;
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  const body = input.fonts.body ?? "Inter";
  return {
    input,
    u: input.u,
    ph: phases(input.fromMs, input.toMs, CHAPTER_TITLE_TIMING),
    c: input.centerPx,
    panel,
    ink,
    accent,
    onAccent: contrastText(accent),
    muted: mutedText(ink, panel, 0.36),
    accentOnPanel: contrastRatio(accent, panel) >= 3 ? accent : ink,
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(body),
    bodyBold: graphicFace(body, "bold"),
    number: input.fields.number?.text ?? "",
    titleText: input.fields.title?.text ?? "",
    footer: input.fields.footer?.text ?? "",
  };
}

// ——— Shared pieces ———

const span = (ctx: Ctx, start: number, end: number): Beat => introSpan(ctx.ph, start, Math.min(1, end));
/** Outro shares, all done by 94% of the outro: a scaled-down piece is gone, not a speck, at the last frame. */
const out = (ctx: Ctx, start: number, end: number): Beat => outroSpan(ctx.ph, start * 0.94, Math.min(1, end) * 0.94);
const endOf = (beat: Beat) => beat.startMs + beat.durMs;
const has = (block: TextBlock) => block.lines.length > 0;
const capOf = (block: TextBlock) => block.font.capHeight * block.sizePx;
/** Cap top of the first line to the last baseline, px: the height a text row reserves (0 when blank). */
const rowHeight = (block: TextBlock) => (has(block) ? block.lines[block.lines.length - 1]!.baseline : 0);

function numberBlock(ctx: Ctx, size: number, min: number, maxWidth: number): TextBlock {
  return textBlock({ text: ctx.number, font: ctx.title, sizePx: size * ctx.u, minSizePx: min * ctx.u, maxWidth: Math.max(maxWidth, 40 * ctx.u) }, ctx.input.measure);
}
function titleBlock(ctx: Ctx, maxWidth: number, size: number, min: number, lines = 3, lineHeight = 1.06): TextBlock {
  return balanced(ctx, textBlock({ text: ctx.titleText, font: ctx.title, sizePx: size * ctx.u, minSizePx: min * ctx.u, maxWidth: Math.max(maxWidth, 60 * ctx.u), maxLines: lines, lineHeight }, ctx.input.measure), lines, lineHeight);
}

/**
 * `block` rewrapped as narrow as it goes on the same number of lines at the same size, so a headline
 * does not leave one short word alone on its last line ("Make the first / cut" → "Make the / first cut").
 */
function balanced(ctx: Ctx, block: TextBlock, lines: number, lineHeight: number): TextBlock {
  if (block.lines.length < 2 || block.truncated) return block;
  let best = block;
  for (let width = block.width * 0.94; width >= block.width * 0.5; width *= 0.94) {
    const narrower = textBlock({ text: ctx.titleText, font: ctx.title, sizePx: block.sizePx, maxWidth: width, maxLines: lines, lineHeight }, ctx.input.measure);
    if (narrower.lines.length !== block.lines.length || narrower.truncated) break;
    best = narrower;
  }
  return best;
}
function footerBlock(ctx: Ctx, maxWidth: number, size = 30, min = 22, lines = 1, face?: GraphicFace): TextBlock {
  return textBlock({ text: ctx.footer, font: face ?? ctx.body, sizePx: size * ctx.u, minSizePx: min * ctx.u, maxWidth: Math.max(maxWidth, 60 * ctx.u), maxLines: lines, lineHeight: 1.2 }, ctx.input.measure);
}

/**
 * The title on at least two lines when it has more than one word: wrapped narrower until a second
 * line appears (balanced headlines read better than one long line and a split needs two).
 */
function twoLineTitle(ctx: Ctx, maxWidth: number, size: number, min: number, lines: number, lineHeight = 1.06): TextBlock {
  const block = titleBlock(ctx, maxWidth, size, min, lines, lineHeight);
  if (block.lines.length !== 1 || !/\s/u.test(ctx.titleText.trim())) return block;
  for (const share of [0.6, 0.7, 0.8]) {
    const narrower = textBlock({ text: ctx.titleText, font: ctx.title, sizePx: block.sizePx, maxWidth: block.width * share, maxLines: lines, lineHeight }, ctx.input.measure);
    if (narrower.lines.length === 2 && !narrower.truncated) return balanced(ctx, narrower, lines, lineHeight);
  }
  return block;
}

/** A track that holds still at `p`. */
const still = (ctx: Ctx, p: Pt): Track => ({ x: [[ctx.input.fromMs, p.x]], y: [[ctx.input.fromMs, p.y]] });
const atOrigin = (ctx: Ctx): Track => still(ctx, { x: 0, y: 0 });
const staticClip = (ctx: Ctx, r: Rect): Clip => ({ x1: [[ctx.input.fromMs, r.x1]], y1: [[ctx.input.fromMs, r.y1]], x2: [[ctx.input.fromMs, r.x2]], y2: [[ctx.input.fromMs, r.y2]] });

/** Moves in from an offset at full opacity (the fade is set separately, `inTurn`). */
const glide = (dx: number, dy: number): Move => ({ pose: { dx, dy, opacity: 1 }, ease: "outQuint", fadeShare: 1 });
/** Moves out to an offset at full opacity. */
const drift = (dx: number, dy: number): Move => ({ pose: { dx, dy, opacity: 1 }, ease: "in", fadeShare: 1 });

type Edge = "left" | "right" | "top" | "bottom" | "centre";

/**
 * A clip that reveals `r` growing out of its `from` edge (or its vertical centre line) over `enter`
 * and, with `exit`, retreats into that edge again. `pad` opens the clip past the plate on every side
 * once it is in, room for a shadow.
 */
function sweep(r: Rect, from: Edge, enter: Beat, exit: Beat | null, options: { pad?: number; ease?: Ease } = {}): Clip {
  const pad = options.pad ?? 0;
  const ease = options.ease ?? "outQuint";
  const horizontal = from === "left" || from === "right" || from === "centre";
  const [a1, a2] = horizontal ? [r.x1, r.x2] : [r.y1, r.y2];
  const [b1, b2] = horizontal ? [r.y1, r.y2] : [r.x1, r.x2];
  const start = from === "left" || from === "top" ? a1 : from === "centre" ? (a1 + a2) / 2 : a2;
  const s = enter.startMs;
  const e = endOf(enter);
  const lo: [number, number, Ease?][] = [[s, start], [e, a1 - pad, ease]];
  const hi: [number, number, Ease?][] = [[s, start], [e, a2 + pad, ease]];
  if (exit) {
    lo.push([exit.startMs, a1 - pad], [endOf(exit), start, "in"]);
    hi.push([exit.startMs, a2 + pad], [endOf(exit), start, "in"]);
  }
  const fixed1: Frames = [[s, b1 - pad]];
  const fixed2: Frames = [[s, b2 + pad]];
  return horizontal ? { x1: lo, x2: hi, y1: fixed1, y2: fixed2 } : { x1: fixed1, x2: fixed2, y1: lo, y2: hi };
}

/**
 * A plate revealed by `sweep`, as up to three pieces in turn: clipped while it opens, unclipped while
 * it holds (an opaque cover for the text on it, kit/stacking.ts), clipped again while it closes.
 */
function swept(piece: ShapePiece, clip: (enter: Beat, exit: Beat | null) => Clip, enter: Beat, exit: Beat): ShapePiece[] {
  const reveal = clip(enter, exit);
  const parts: ShapePiece[] = [{ ...piece, id: `${piece.id}:open`, fromMs: enter.startMs, toMs: endOf(enter), clip: reveal }];
  if (exit.startMs > endOf(enter)) parts.push({ ...piece, fromMs: endOf(enter), toMs: exit.startMs });
  parts.push({ ...piece, id: `${piece.id}:close`, fromMs: Math.max(exit.startMs, endOf(enter)), toMs: endOf(exit), clip: reveal });
  return parts;
}

/**
 * A shadowed plate: clipped while it opens, then one unclipped piece that holds and, on `exit`,
 * squashes along `axis` into `pivot` (canvas px; its content has already left).
 */
function sweptShadowed(piece: ShapePiece, clip: (enter: Beat, exit: Beat | null) => Clip, enter: Beat, exit: Beat, pivot: Pt, axis: "x" | "y"): ShapePiece[] {
  const squash: Frames = [[exit.startMs, 1], [endOf(exit), 0, "in"]];
  return [
    { ...piece, id: `${piece.id}:open`, fromMs: enter.startMs, toMs: endOf(enter), clip: clip(enter, null) },
    {
      ...piece,
      fromMs: endOf(enter),
      toMs: endOf(exit),
      track: { x: [[enter.startMs, pivot.x]], y: [[enter.startMs, pivot.y]], ...(axis === "x" ? { sx: squash } : { sy: squash }) },
      origin: { dx: pivot.x, dy: pivot.y },
    },
  ];
}

function shape(ctx: Ctx, id: string, z: number, path: PathCmd[], fill: string, extra: Partial<ShapePiece> = {}): ShapePiece {
  return { id, kind: "shape", z, fromMs: ctx.input.fromMs, toMs: ctx.input.toMs, track: atOrigin(ctx), path, fill: { colour: fill }, ...extra };
}

const rectPath = (r: Rect, radius: number | [number, number, number, number]) => roundedRectPath(r.x1, r.y1, r.x2 - r.x1, r.y2 - r.y1, radius);

/** A shape revealed by an opaque pop about `pivot` (path relative to it). */
function popShape(id: string, z: number, pivot: Pt, path: PathCmd[], fill: string, enter: Beat, exit: Beat, extra: Partial<ShapePiece> = {}): ShapePiece {
  return {
    id,
    kind: "shape",
    z,
    fromMs: enter.startMs,
    toMs: endOf(exit),
    track: moveTrack(pivot, { move: popOpaque(0), beat: enter }, { move: shrinkOpaque(), beat: exit }),
    path,
    fill: { colour: fill },
    ...extra,
  };
}

/** A shadowed card that rises and settles, opaque before anything lands on it, and leaves last. */
function card(ctx: Ctx, r: Rect, radius: number, enter: Beat, exit: Beat): ShapePiece {
  const centre = { x: (r.x1 + r.x2) / 2, y: (r.y1 + r.y2) / 2 };
  return {
    id: "card",
    kind: "shape",
    z: Z.shadowed,
    fromMs: ctx.input.fromMs,
    toMs: ctx.input.toMs,
    track: moveTrack(centre, { move: { ...combine(rise(40 * ctx.u), fadeScale(0.95)), fadeShare: 0.35 }, beat: enter }, { move: shrink(0.94), beat: exit }),
    path: roundedRectPath(-(r.x2 - r.x1) / 2, -(r.y2 - r.y1) / 2, r.x2 - r.x1, r.y2 - r.y1, radius),
    fill: { colour: ctx.panel },
    shadows: [softShadow(ctx.u, 0.2)],
  };
}

interface Laid {
  readonly id: string;
  readonly block: TextBlock;
  /** The column the lines sit in: aligned between x1 and x2. */
  readonly x1: number;
  readonly x2: number;
  /** Cap top of the first line. */
  readonly top: number;
  /**
   * `left` sets every line at x1 whatever its direction: for layouts drawn left to right and then
   * mirrored whole (`finish`), where the mirror puts a right-to-left line against the right edge.
   */
  readonly align: TextAlign | "left";
  readonly fill: string;
  readonly z?: number;
}

/** One text piece per line of `laid`, its pivot at the line's anchor, moved by `geometry(rest, index)`. */
function linePieces(ctx: Ctx, laid: Laid, geometry: (rest: Pt, index: number) => Track, extra: (rest: Pt, index: number) => Partial<TextPiece> = () => ({})): TextPiece[] {
  return laid.block.lines.map((line, index) => {
    const at = laid.align === "left" ? { x: laid.x1, anchor: "baseline-left" as const } : lineAnchor(line, laid.align, laid.x1, laid.x2);
    const rest = { x: at.x, y: laid.top + line.baseline };
    return {
      ...blockTextPiece(laid.block, {
        id: index === 0 ? laid.id : `${laid.id}:${index}`,
        z: laid.z ?? Z.text,
        fromMs: ctx.input.fromMs,
        toMs: ctx.input.toMs,
        text: line.text,
        fill: laid.fill,
        anchor: at.anchor,
        track: geometry(rest, index),
        language: ctx.input.language,
      }),
      ...extra(rest, index),
    };
  });
}

/** Rows that glide in by (dx, dy) and leave by (ox, oy), fading in reading order over `fadeIn` and out in reverse over `fadeOut`. */
function fadingRows(ctx: Ctx, rows: readonly Laid[], move: { dx?: number; dy?: number; ox?: number; oy?: number }, fadeIn: Beat, fadeOut: Beat): TextPiece[] {
  const pieces = rows.flatMap((laid) =>
    linePieces(ctx, laid, (rest) => moveTrack(rest, { move: glide(move.dx ?? 0, move.dy ?? 0), beat: fadeIn }, move.ox || move.oy ? { move: drift(move.ox ?? 0, move.oy ?? 0), beat: fadeOut } : null)),
  );
  return inTurn(pieces, fadeIn, fadeOut).map((piece) => ({ ...piece, toMs: Math.min(piece.toMs, endOf(fadeOut)) }));
}

/** The box a line's glyphs can paint in (cap top − room for accents to descenders), px. */
function lineBox(block: TextBlock, index: number, x1: number, x2: number, top: number): Rect {
  const baseline = top + block.lines[index]!.baseline;
  return { x1, y1: baseline - capOf(block) - 0.34 * block.sizePx, x2, y2: baseline + 0.3 * block.sizePx };
}

/**
 * Lines that slide in by (dx, dy) from behind their own line box (a fixed clip) at full opacity, and
 * slide back out by (ox, oy) on the way out: masked text, never translucent.
 */
function maskedRows(ctx: Ctx, laid: Laid, enter: (index: number) => Beat, exit: (index: number) => Beat, move: { dx: number; dy: number; ox: number; oy: number }, box: { x1: number; x2: number }): TextPiece[] {
  return linePieces(
    ctx,
    laid,
    (rest, index) => moveTrack(rest, { move: glide(move.dx, move.dy), beat: enter(index) }, { move: drift(move.ox, move.oy), beat: exit(index) }),
    (_rest, index) => ({ clip: staticClip(ctx, lineBox(laid.block, index, box.x1, box.x2, laid.top)), fromMs: enter(index).startMs, toMs: endOf(exit(index)) }),
  );
}

function finish(ctx: Ctx, pieces: Piece[], mirror: boolean): GraphicBuildResult {
  const placed = mirror ? mirrorPieces(pieces, ctx.c.x, ctx.input.measure) : pieces;
  return { pieces: placed, box: restBox(placed, ctx.input.measure, ctx.ph, ctx.c) };
}

const rtl = (block: TextBlock) => has(block) && block.direction === "rtl";

/** A four-point spark `size` across, centred on (0, 0). */
function sparkPath(size: number): PathCmd[] {
  const r = size / 2;
  const w = r * 0.34;
  return [["M", 0, -r], ["C", w * 0.3, -w, w, -w * 0.3, r, 0], ["C", w, w * 0.3, w * 0.3, w, 0, r], ["C", -w * 0.3, w, -w, w * 0.3, -r, 0], ["C", -w, -w * 0.3, -w * 0.3, -w, 0, -r], ["Z"]];
}

/** A pill chip with one line of text: the plate pops at full opacity, the text fades on it after. */
function chip(ctx: Ctx, id: string, block: TextBlock, centre: Pt, size: { w: number; h: number }, fill: string, ink: string, enter: Beat, exit: Beat, zBase: number = Z.chip): Piece[] {
  if (!has(block)) return [];
  const pieces: Piece[] = [popShape(id, zBase, centre, roundedRectPath(-size.w / 2, -size.h / 2, size.w, size.h, size.h / 2), fill, enter, exit)];
  const line = block.lines[0]!;
  const textIn: Beat = { startMs: enter.startMs + enter.durMs * 0.55, durMs: enter.durMs * 0.45 };
  const textOut: Beat = { startMs: exit.startMs, durMs: exit.durMs * 0.4 };
  const piece = blockTextPiece(block, {
    id: `${id}:text`,
    z: zBase + 1,
    fromMs: textIn.startMs,
    toMs: endOf(textOut),
    text: line.text,
    fill: ink,
    anchor: "baseline-center",
    track: { x: [[textIn.startMs, centre.x]], y: [[textIn.startMs, centre.y + capOf(block) / 2]], o: [[textIn.startMs, 0], [endOf(textIn), 1], [textOut.startMs, 1], [endOf(textOut), 0]] },
    language: ctx.input.language,
  });
  pieces.push(piece);
  return pieces;
}

// ——— 1. Chapter tabs ———

function chapterTabs(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const PX = 52 * u;
  const PT = 48 * u;
  const PB = 46 * u;
  const OFFSET = 44 * u;
  const OVERLAP = 24 * u;
  const title = titleBlock(ctx, 620 * u, 74, 42, 3);
  const footer = footerBlock(ctx, 620 * u, 30, 22, 2);
  const num = numberBlock(ctx, 52, 32, 300 * u);
  const titleH = rowHeight(title);
  const gap = has(title) && has(footer) ? 26 * u : 0;
  const innerW = Math.max(300 * u, title.width, footer.width);
  const wB = innerW + 2 * PX;
  const hB = Math.max(150 * u, PT + titleH + gap + rowHeight(footer) + PB);
  const hasTab = has(num);
  const wA = hasTab ? Math.max(120 * u, num.width + 68 * u) : 0;
  const hA = hasTab ? capOf(num) + 48 * u : 0;
  const groupW = Math.max(wB + OFFSET, wA);
  const groupH = hB + (hasTab ? hA - OVERLAP : 0);
  const gx1 = c.x - groupW / 2;
  const gy1 = c.y - groupH / 2;
  const B: Rect = { x1: gx1 + OFFSET, y1: gy1 + (hasTab ? hA - OVERLAP : 0), x2: gx1 + OFFSET + wB, y2: gy1 + groupH };
  const A: Rect = { x1: gx1, y1: gy1, x2: gx1 + wA, y2: gy1 + hA };

  const pieces: Piece[] = [];
  const bIn = span(ctx, 0, 0.46);
  const bOut = out(ctx, 0.46, 1);
  pieces.push(...sweptShadowed(shape(ctx, "tab:title", Z.shadowed, rectPath(B, 24 * u), ctx.panel, { shadows: [softShadow(u, 0.2)] }), (a, b) => sweep(B, "right", a, b, { pad: 110 * u }), bIn, bOut, { x: B.x2, y: (B.y1 + B.y2) / 2 }, "x"));
  if (hasTab) {
    pieces.push(...swept(shape(ctx, "tab:number", Z.plate, rectPath(A, 20 * u), ctx.accent), (a, b) => sweep(A, "left", a, b, { pad: u }), span(ctx, 0.08, 0.5), out(ctx, 0.36, 0.74)));
  }
  // The spark pops on the title tab's lower corner after the text.
  const spark = 72 * u;
  pieces.push(popShape("spark", Z.mark, { x: B.x2 - 2 * u, y: B.y2 - 2 * u }, sparkPath(spark), ctx.accent, span(ctx, 0.74, 1), out(ctx, 0, 0.3)));

  // The number fades in place on its tab (rising, it would cross the tab's edge over the title tab's shadow).
  if (hasTab) pieces.push(...fadingRows(ctx, [{ id: "number", block: num, x1: A.x1, x2: A.x2, top: (A.y1 + A.y2) / 2 - capOf(num) / 2, align: "center", fill: ctx.onAccent }], {}, span(ctx, 0.5, 0.74), out(ctx, 0, 0.3)));
  const rows: Laid[] = [];
  const top = B.y1 + (hB - (titleH + gap + rowHeight(footer))) / 2;
  rows.push({ id: "title", block: title, x1: B.x1 + PX, x2: B.x2 - PX, top, align: "left", fill: ctx.ink });
  rows.push({ id: "footer", block: footer, x1: B.x1 + PX, x2: B.x2 - PX, top: top + titleH + gap, align: "left", fill: ctx.muted });
  pieces.push(...fadingRows(ctx, rows, { dy: 26 * u }, span(ctx, 0.54, 0.96), out(ctx, 0, 0.34)));
  return finish(ctx, pieces, rtl(title));
}

// ——— 2. Episode pass ———

/** The ticket outline centred on (0, 0): a rounded rectangle with a semicircular notch bitten from each side at `notchY`. */
function ticketPath(width: number, height: number, radius: number, notchY: number, notch: number): PathCmd[] {
  const x1 = -width / 2;
  const x2 = width / 2;
  const y1 = -height / 2;
  const y2 = height / 2;
  const r = Math.min(radius, height / 4);
  const K = 0.5522847498307936;
  const bite = (cx: number, from: number, to: number): PathCmd[] => arcPath(cx, notchY, notch, from, to).slice(1);
  return [
    ["M", x1 + r, y1],
    ["L", x2 - r, y1],
    ["C", x2 - r + r * K, y1, x2, y1 + r - r * K, x2, y1 + r],
    ["L", x2, notchY - notch],
    ...bite(x2, 270, 90),
    ["L", x2, y2 - r],
    ["C", x2, y2 - r + r * K, x2 - r + r * K, y2, x2 - r, y2],
    ["L", x1 + r, y2],
    ["C", x1 + r - r * K, y2, x1, y2 - r + r * K, x1, y2 - r],
    ["L", x1, notchY + notch],
    ...bite(x1, 90, -90),
    ["L", x1, y1 + r],
    ["C", x1, y1 + r - r * K, x1 + r - r * K, y1, x1 + r, y1],
    ["Z"],
  ];
}

function episodePass(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const W = 540 * u;
  const PX = 52 * u;
  const inner = W - 2 * PX;
  const CORD = 70 * u;
  const EYELET = 44 * u;
  const NOTCH = 18 * u;
  const num = numberBlock(ctx, 84, 40, inner);
  const title = titleBlock(ctx, inner, 64, 32, 4, 1.06);
  const footer = footerBlock(ctx, inner - 56 * u, 30, 20, 2, ctx.bodyBold);
  const numTop = EYELET + 46 * u;
  const numH = has(num) ? capOf(num) : 0;
  const perfY = (has(num) ? numTop + numH : EYELET + 14 * u) + 46 * u;
  const titleTop = perfY + 50 * u;
  const H = Math.max(perfY + 160 * u, titleTop + rowHeight(title) + 0.3 * title.sizePx + 46 * u);
  const stripH = has(footer) ? rowHeight(footer) + 48 * u : 0;
  const total = CORD + H + stripH;
  const top = c.y - total / 2 + CORD;
  const ticket: Rect = { x1: c.x - W / 2, y1: top, x2: c.x + W / 2, y2: top + H };
  const centre = { x: c.x, y: top + H / 2 };
  const eyelet = { x: c.x, y: top + EYELET };

  const pieces: Piece[] = [];
  // The cord drops from its anchor to the eyelet; the ticket swings in hanging from it.
  const cordRect: Rect = { x1: c.x - 3 * u, y1: top - CORD, x2: c.x + 3 * u, y2: eyelet.y };
  pieces.push(...swept(shape(ctx, "cord", Z.mark, [...rectPath(cordRect, 3 * u), ...ellipsePath(c.x, top - CORD, 11 * u, 11 * u)], ctx.accent), (a, b) => sweep({ ...cordRect, x1: c.x - 12 * u, x2: c.x + 12 * u, y1: top - CORD - 12 * u }, "top", a, b), span(ctx, 0, 0.26), out(ctx, 0.62, 1)));
  const swing = span(ctx, 0.1, 0.62);
  const leave = out(ctx, 0.48, 1);
  pieces.push({
    id: "ticket",
    kind: "shape",
    z: Z.shadowed,
    fromMs: ctx.input.fromMs,
    toMs: ctx.input.toMs,
    track: {
      x: [[swing.startMs, eyelet.x]],
      y: [[swing.startMs, eyelet.y], [leave.startMs, eyelet.y], [endOf(leave), eyelet.y - 46 * u, "in"]],
      rz: [[swing.startMs, -11], [endOf(swing), 0, "outBack"]],
      o: [[swing.startMs, 0], [swing.startMs + swing.durMs * 0.3, 1], [leave.startMs, 1], [endOf(leave), 0]],
    },
    origin: { dx: eyelet.x - centre.x, dy: eyelet.y - centre.y },
    path: ticketPath(W, H, 30 * u, top + perfY - centre.y, NOTCH),
    fill: { colour: ctx.panel },
    shadows: [softShadow(u, 0.22)],
  });
  pieces.push(popShape("eyelet", Z.chip, eyelet, ellipsePath(0, 0, 13 * u, 13 * u), ctx.accent, span(ctx, 0.04, 0.24), out(ctx, 0.3, 0.52)));

  // The perforation between the notches.
  const DASH = { length: 16 * u, gap: 12 * u, thickness: 4 * u };
  const from = ticket.x1 + NOTCH + 20 * u;
  const to = ticket.x2 - NOTCH - 20 * u;
  const count = Math.max(1, Math.floor((to - from + DASH.gap) / (DASH.length + DASH.gap)));
  const spanW = count * DASH.length + (count - 1) * DASH.gap;
  const dashes: PathCmd[] = [];
  for (let i = 0; i < count; i++) dashes.push(...roundedRectPath(from + (to - from - spanW) / 2 + i * (DASH.length + DASH.gap), top + perfY - DASH.thickness / 2, DASH.length, DASH.thickness, DASH.thickness / 2));
  const perfBox: Rect = { x1: ticket.x1, y1: top + perfY - 4 * u, x2: ticket.x2, y2: top + perfY + 4 * u };
  pieces.push(...swept(shape(ctx, "perforation", Z.plate, dashes, neutralTrack(ctx.panel, ctx.ink, 0.22)), (a, b) => sweep(perfBox, "left", a, b), span(ctx, 0.6, 0.86), out(ctx, 0, 0.3)));

  // The footer strip extends from under the ticket's base.
  if (has(footer)) {
    const strip: Rect = { x1: ticket.x1 + 30 * u, y1: ticket.y2, x2: ticket.x2 - 30 * u, y2: ticket.y2 + stripH };
    pieces.push(...swept(shape(ctx, "strip", Z.plate2, rectPath(strip, [0, 0, 22 * u, 22 * u]), ctx.accent), (a, b) => sweep(strip, "top", a, b), span(ctx, 0.64, 0.88), out(ctx, 0.22, 0.5)));
    pieces.push(...fadingRows(ctx, [{ id: "footer", block: footer, x1: strip.x1, x2: strip.x2, top: strip.y1 + 24 * u, align: "center", fill: ctx.onAccent }], {}, span(ctx, 0.88, 1), out(ctx, 0, 0.2)));
  }
  pieces.push(...fadingRows(ctx, [
    { id: "number", block: num, x1: ticket.x1 + PX, x2: ticket.x2 - PX, top: top + numTop, align: "center", fill: ctx.accentOnPanel },
    { id: "title", block: title, x1: ticket.x1 + PX, x2: ticket.x2 - PX, top: top + titleTop, align: "center", fill: ctx.ink },
  ], { dy: 18 * u }, span(ctx, 0.6, 0.98), out(ctx, 0, 0.36)));
  return finish(ctx, pieces, false);
}

// ——— 3. Ribbon headline ———

/** A ribbon `w` × `h` centred on (0, 0) with a V notch cut into its `notch` end. */
function ribbonPath(w: number, h: number, notch: "left" | "right", depth: number): PathCmd[] {
  const x1 = -w / 2;
  const x2 = w / 2;
  const y1 = -h / 2;
  const y2 = h / 2;
  return notch === "left"
    ? polygonPath([[x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1 + depth, 0]])
    : polygonPath([[x1, y1], [x2, y1], [x2 - depth, 0], [x2, y2], [x1, y2]]);
}

function ribbonHeadline(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const TILT = -4;
  const PX = 50 * u;
  const PY = 30 * u;
  const NOTCH = 30 * u;
  const SHIFT = 34 * u;
  const GAP = 18 * u;
  const block = twoLineTitle(ctx, 680 * u, 84, 46, 4, 1.04);
  const split = Math.ceil(block.lines.length / 2);
  const groups = [block.lines.slice(0, split), block.lines.slice(split)];
  const cap = capOf(block);
  const pitch = block.lines.length > 1 ? block.lines[1]!.baseline - block.lines[0]!.baseline : 1.04 * block.sizePx;
  const ribbonH = (lines: number) => cap + Math.max(0, lines - 1) * pitch + 2 * PY + 0.12 * block.sizePx;
  const widths = groups.map((lines) => Math.max(280 * u, ...lines.map((line) => line.width)) + 2 * PX + NOTCH);
  const heights = groups.map((lines) => ribbonH(Math.max(1, lines.length)));
  const num = numberBlock(ctx, 40, 28, 300 * u);
  const footer = footerBlock(ctx, 560 * u, 28, 20, 1, ctx.bodyBold);
  const numChip = { w: num.width + 48 * u, h: capOf(num) + 36 * u };
  const footChip = { w: footer.width + 48 * u, h: capOf(footer) + 34 * u };
  const CHIP_GAP = 16 * u;
  const stackH = (has(num) ? numChip.h + CHIP_GAP : 0) + heights[0]! + GAP + heights[1]! + (has(footer) ? CHIP_GAP + footChip.h : 0);
  // Laid out level about the centre, then the whole group turned by TILT (each piece keeps its place on the tilted axes).
  let y = c.y - stackH / 2 + (has(num) ? numChip.h + CHIP_GAP : 0);
  const r1 = { x: c.x - SHIFT, y: y + heights[0]! / 2, w: widths[0]!, h: heights[0]! };
  y += heights[0]! + GAP;
  const r2 = { x: c.x + SHIFT, y: y + heights[1]! / 2, w: widths[1]!, h: heights[1]! };
  const theta = (TILT * Math.PI) / 180;
  const turn = (p: Pt): Pt => ({ x: c.x + (p.x - c.x) * Math.cos(theta) - (p.y - c.y) * Math.sin(theta), y: c.y + (p.x - c.x) * Math.sin(theta) + (p.y - c.y) * Math.cos(theta) });
  const rz: Frames = [[ctx.input.fromMs, TILT]];
  /** A track along the tilted axes: rest at local `p`, entering from local offset `dx`, leaving to `ox`. */
  const along = (p: Pt, dx: number, enter: Beat, ox: number, exit: Beat, fade: { in: Beat; out: Beat } | null): Track => {
    const at = (offset: number) => turn({ x: p.x + offset, y: p.y });
    const a = at(dx);
    const r = at(0);
    const b = at(ox);
    return {
      x: [[enter.startMs, a.x], [endOf(enter), r.x, "outQuint"], [exit.startMs, r.x], [endOf(exit), b.x, "in"]],
      y: [[enter.startMs, a.y], [endOf(enter), r.y, "outQuint"], [exit.startMs, r.y], [endOf(exit), b.y, "in"]],
      rz,
      ...(fade ? { o: [[fade.in.startMs, 0], [endOf(fade.in), 1], [fade.out.startMs, 1], [endOf(fade.out), 0]] as Frames } : {}),
    };
  };

  const pieces: Piece[] = [];
  const ribbons = [
    { id: "ribbon:1", r: r1, fill: ctx.accent, ink: ctx.onAccent, notch: "left" as const, from: -90 * u, enter: span(ctx, 0, 0.46), exit: out(ctx, 0.46, 1) },
    { id: "ribbon:2", r: r2, fill: ctx.panel, ink: ctx.ink, notch: "right" as const, from: 90 * u, enter: span(ctx, 0.1, 0.56), exit: out(ctx, 0.5, 1) },
  ];
  ribbons.forEach((ribbon) => {
    const fadeIn = { startMs: ribbon.enter.startMs, durMs: ribbon.enter.durMs * 0.4 };
    const fadeOut = { startMs: ribbon.exit.startMs + ribbon.exit.durMs * 0.3, durMs: ribbon.exit.durMs * 0.7 };
    pieces.push({
      id: ribbon.id,
      kind: "shape",
      z: Z.plate,
      fromMs: ctx.input.fromMs,
      toMs: ctx.input.toMs,
      track: along(ribbon.r, ribbon.from, ribbon.enter, ribbon.from, ribbon.exit, { in: fadeIn, out: fadeOut }),
      path: ribbonPath(ribbon.r.w, ribbon.r.h, ribbon.notch, NOTCH),
      fill: { colour: ribbon.fill },
    });
  });

  // The title's lines settle onto their ribbons, in reading order.
  const textPieces: TextPiece[] = [];
  groups.forEach((lines, g) => {
    const ribbon = ribbons[g]!;
    const r = ribbon.r;
    const innerX1 = r.x - r.w / 2 + PX + (ribbon.notch === "left" ? NOTCH : 0);
    const innerX2 = r.x + r.w / 2 - PX - (ribbon.notch === "right" ? NOTCH : 0);
    const firstBaseline = r.y - (cap + (lines.length - 1) * pitch) / 2 + cap;
    lines.forEach((line, index) => {
      const at = lineAnchor(line, "center", innerX1, innerX2);
      const local = { x: at.x, y: firstBaseline + index * pitch };
      const enter = span(ctx, 0.5, 0.94);
      const exit = out(ctx, 0, 0.4);
      const p = turn(local);
      const from = turn({ x: local.x, y: local.y + 14 * u });
      textPieces.push(blockTextPiece(block, {
        id: `title:${g}:${index}`,
        z: Z.text,
        fromMs: ctx.input.fromMs,
        toMs: endOf(exit),
        text: line.text,
        fill: ribbon.ink,
        anchor: at.anchor,
        track: { x: [[enter.startMs, from.x], [endOf(enter), p.x, "outQuint"]], y: [[enter.startMs, from.y], [endOf(enter), p.y, "outQuint"]], rz },
        language: ctx.input.language,
      }));
    });
  });
  pieces.push(...inTurn(textPieces, span(ctx, 0.5, 0.94), out(ctx, 0, 0.4)));

  // Number and footer chips outside the ribbons: above the first ribbon's start, below the second's end.
  const chipIn = span(ctx, 0.6, 0.92);
  const chipOut = out(ctx, 0.2, 0.5);
  const chipPieces = (id: string, block: TextBlock, local: Pt, size: { w: number; h: number }, fill: string, ink: string): Piece[] => {
    if (!has(block)) return [];
    const p = turn(local);
    const plate = popShape(id, Z.chip, p, roundedRectPath(-size.w / 2, -size.h / 2, size.w, size.h, size.h / 2), fill, chipIn, chipOut);
    plate.track = { ...plate.track, rz };
    const textIn: Beat = { startMs: chipIn.startMs + chipIn.durMs * 0.55, durMs: chipIn.durMs * 0.45 };
    const textOut: Beat = { startMs: chipOut.startMs, durMs: chipOut.durMs * 0.4 };
    const baseline = turn({ x: local.x, y: local.y + capOf(block) / 2 });
    return [plate, blockTextPiece(block, {
      id: `${id}:text`,
      z: Z.chipText,
      fromMs: textIn.startMs,
      toMs: endOf(textOut),
      text: block.lines[0]!.text,
      fill: ink,
      anchor: "baseline-center",
      track: { x: [[textIn.startMs, baseline.x]], y: [[textIn.startMs, baseline.y]], rz, o: [[textIn.startMs, 0], [endOf(textIn), 1], [textOut.startMs, 1], [endOf(textOut), 0]] },
      language: ctx.input.language,
    })];
  };
  pieces.push(...chipPieces("number", num, { x: r1.x - r1.w / 2 + NOTCH + 10 * u + numChip.w / 2, y: r1.y - r1.h / 2 - CHIP_GAP - numChip.h / 2 }, numChip, ctx.panel, ctx.accentOnPanel));
  pieces.push(...chipPieces("footer", footer, { x: r2.x + r2.w / 2 - NOTCH - 10 * u - footChip.w / 2, y: r2.y + r2.h / 2 + CHIP_GAP + footChip.h / 2 }, footChip, ctx.ink, contrastText(ctx.ink)));
  return finish(ctx, pieces, rtl(block));
}

// ——— 4. Lesson border title ———

function lessonBorderTitle(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const INSET = 24 * u;
  const LINE = 5 * u;
  const PX = 76 * u;
  const title = titleBlock(ctx, 600 * u, 70, 40, 3, 1.08);
  const footer = footerBlock(ctx, 600 * u, 30, 22, 2);
  const num = numberBlock(ctx, 34, 24, 260 * u);
  const loz = { w: num.width + 52 * u, h: capOf(num) + 34 * u };
  const DIV = { w: 64 * u, h: 6 * u, gap: 30 * u };
  const titleH = rowHeight(title);
  const footH = rowHeight(footer);
  const both = has(title) && has(footer);
  const contentH = titleH + (has(title) ? 0.24 * title.sizePx : 0) + (both ? DIV.gap * 2 + DIV.h : 0) + footH;
  const W = Math.max(500 * u, Math.max(title.width, footer.width, loz.w) + 2 * PX);
  const PT = INSET + (has(num) ? loz.h / 2 : 0) + 58 * u;
  const H = Math.max(360 * u, PT + contentH + INSET + 58 * u);
  const R: Rect = { x1: c.x - W / 2, y1: c.y - H / 2, x2: c.x + W / 2, y2: c.y + H / 2 };
  const B: Rect = { x1: R.x1 + INSET, y1: R.y1 + INSET, x2: R.x2 - INSET, y2: R.y2 - INSET };

  const pieces: Piece[] = [card(ctx, R, 22 * u, span(ctx, 0, 0.42), out(ctx, 0.6, 1))];
  // The border's edges draw one after another, clockwise from the top-left corner, and retract in reverse.
  const edges: { id: string; r: Rect; from: Edge }[] = [
    { id: "edge:top", r: { x1: B.x1, y1: B.y1, x2: B.x2, y2: B.y1 + LINE }, from: "left" },
    { id: "edge:right", r: { x1: B.x2 - LINE, y1: B.y1, x2: B.x2, y2: B.y2 }, from: "top" },
    { id: "edge:bottom", r: { x1: B.x1, y1: B.y2 - LINE, x2: B.x2, y2: B.y2 }, from: "right" },
    { id: "edge:left", r: { x1: B.x1, y1: B.y1, x2: B.x1 + LINE, y2: B.y2 }, from: "bottom" },
  ];
  edges.forEach((edge, index) => {
    const enter = span(ctx, 0.18 + index * 0.1, 0.32 + index * 0.1);
    const exit = out(ctx, 0.3 + (3 - index) * 0.07, 0.4 + (3 - index) * 0.07);
    pieces.push(...swept(shape(ctx, edge.id, Z.plate, rectPath(edge.r, 0), ctx.accent), (a, b) => sweep(edge.r, edge.from, a, b, { ease: "inOut" }), enter, exit));
  });
  if (has(num)) {
    const at = { x: c.x, y: B.y1 + LINE / 2 };
    pieces.push(...chip(ctx, "lozenge", num, at, loz, ctx.accent, ctx.onAccent, span(ctx, 0.56, 0.84), out(ctx, 0.2, 0.46)));
  }
  // Title and footer slide up from behind their own line boxes, in the centre.
  const top = B.y1 + (has(num) ? loz.h / 2 : 0) + (B.y2 - B.y1 - (has(num) ? loz.h / 2 : 0) - contentH) / 2;
  const column = { x1: R.x1 + PX - 30 * u, x2: R.x2 - PX + 30 * u };
  const titleLaid: Laid = { id: "title", block: title, x1: R.x1 + PX, x2: R.x2 - PX, top, align: "center", fill: ctx.ink };
  const lineIn = (index: number) => span(ctx, 0.6 + index * 0.08, 0.86 + index * 0.06);
  const lineOut = (index: number) => out(ctx, 0.04 * (title.lines.length - 1 - index), 0.36);
  pieces.push(...maskedRows(ctx, titleLaid, lineIn, lineOut, { dx: 0, dy: 1.2 * title.sizePx, ox: 0, oy: 1.2 * title.sizePx }, column));
  const footTop = top + titleH + (has(title) ? 0.24 * title.sizePx : 0) + (both ? DIV.gap * 2 + DIV.h : 0);
  if (both) {
    const div: Rect = { x1: c.x - DIV.w / 2, y1: footTop - DIV.gap - DIV.h, x2: c.x + DIV.w / 2, y2: footTop - DIV.gap };
    pieces.push(...swept(shape(ctx, "divider", Z.plate, rectPath(div, DIV.h / 2), ctx.accent), (a, b) => sweep(div, "centre", a, b), span(ctx, 0.72, 0.92), out(ctx, 0, 0.3)));
  }
  pieces.push(...maskedRows(ctx, { id: "footer", block: footer, x1: R.x1 + PX, x2: R.x2 - PX, top: footTop, align: "center", fill: ctx.muted }, (index) => span(ctx, 0.76 + index * 0.06, 0.98), () => out(ctx, 0, 0.3), { dx: 0, dy: 1.3 * footer.sizePx, ox: 0, oy: 1.3 * footer.sizePx }, column));
  return finish(ctx, pieces, false);
}

// ——— 5. Folder chapter ———

function folderChapter(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const PAD = 52 * u;
  const FW = 190 * u;
  const FH = 152 * u;
  const GAP = 44 * u;
  const colMax = 860 * u - 2 * PAD - FW - GAP;
  const num = numberBlock(ctx, 46, 30, colMax);
  const title = titleBlock(ctx, colMax, 62, 36, 3, 1.06);
  const footer = footerBlock(ctx, colMax, 28, 22, 2);
  const rows = [num, title, footer];
  const gaps = [0, 22 * u, 22 * u];
  let colH = 0;
  let any = false;
  const tops = rows.map((block, index) => {
    if (!has(block)) return colH;
    if (any) colH += gaps[index]!;
    const at = colH;
    colH += rowHeight(block) + (block === title ? 0.22 * block.sizePx : 0);
    any = true;
    return at;
  });
  const colW = Math.max(240 * u, num.width, title.width, footer.width);
  const W = 2 * PAD + FW + GAP + colW;
  const H = Math.max(FH + 2 * PAD + 20 * u, colH + 2 * PAD);
  const R: Rect = { x1: c.x - W / 2, y1: c.y - H / 2, x2: c.x + W / 2, y2: c.y + H / 2 };
  const colX = R.x1 + PAD + FW + GAP;
  const colTop = c.y - colH / 2;

  const pieces: Piece[] = [card(ctx, R, 28 * u, span(ctx, 0, 0.4), out(ctx, 0.62, 1))];

  // The folder, drawn about its bottom centre: back with tab, a sheet, and the front flap that opens.
  const pivot = { x: R.x1 + PAD + FW / 2, y: c.y + FH / 2 };
  const popIn = span(ctx, 0.16, 0.5);
  const popOut = out(ctx, 0.44, 0.7);
  const openIn = span(ctx, 0.5, 0.8);
  const closeOut = out(ctx, 0.2, 0.44);
  const scale: Frames = [[popIn.startMs, 0], [endOf(popIn), 1, "outBack"], [popOut.startMs, 1], [endOf(popOut), 0, "in"]];
  const folderTrack: Track = { x: [[popIn.startMs, pivot.x]], y: [[popIn.startMs, pivot.y]], sx: scale, sy: scale };
  const back = mixColour(ctx.accent, ctx.ink, 0.22);
  const front = mixColour(ctx.accent, ctx.panel, 0.18);
  const folderPiece = (id: string, z: number, path: PathCmd[], fill: string, track: Track = folderTrack): ShapePiece => ({ id, kind: "shape", z, fromMs: popIn.startMs, toMs: endOf(popOut), track, path, fill: { colour: fill } });
  pieces.push(folderPiece("folder:back", Z.plate, [...roundedRectPath(-FW / 2, -FH + 22 * u, FW, FH - 22 * u, 16 * u), ...roundedRectPath(-FW / 2, -FH, 80 * u, 44 * u, 12 * u)], back));
  const sheet = [...roundedRectPath(-FW / 2 + 18 * u, -FH + 36 * u, FW - 36 * u, FH - 60 * u, 8 * u)];
  pieces.push(folderPiece("folder:sheet", Z.plate2, sheet, ctx.panel));
  const lines: PathCmd[] = [0, 1].flatMap((k) => roundedRectPath(-FW / 2 + 38 * u, -FH + 58 * u + k * 20 * u, (k === 0 ? 96 : 66) * u, 8 * u, 4 * u));
  pieces.push(folderPiece("folder:lines", Z.plate2 + 1, lines, neutralTrack(ctx.panel, ctx.ink, 0.2)));
  const openSy: Frames = [[popIn.startMs, 0], [endOf(popIn), 1, "outBack"], [openIn.startMs, 1], [endOf(openIn), 0.86, "outBack"], [closeOut.startMs, 0.86], [endOf(closeOut), 1, "in"], [popOut.startMs, 1], [endOf(popOut), 0, "in"]];
  pieces.push(folderPiece("folder:front", Z.mark, roundedRectPath(-FW / 2, -FH + 58 * u, FW, FH - 58 * u, 16 * u), front, {
    ...folderTrack,
    sy: openSy,
    skx: [[openIn.startMs, 0], [endOf(openIn), -16, "outBack"], [closeOut.startMs, -16], [endOf(closeOut), 0, "in"]],
  }));

  // Number, then the title extending to the right from behind its own line box, then the footer.
  const numLaid: Laid = { id: "number", block: num, x1: colX, x2: colX + colW, top: colTop + tops[0]!, align: "left", fill: ctx.accentOnPanel };
  const footLaid: Laid = { id: "footer", block: footer, x1: colX, x2: colX + colW, top: colTop + tops[2]!, align: "left", fill: ctx.muted };
  pieces.push(...fadingRows(ctx, [numLaid], { dy: 16 * u }, span(ctx, 0.44, 0.7), out(ctx, 0, 0.3)));
  const titleLaid: Laid = { id: "title", block: title, x1: colX, x2: colX + colW, top: colTop + tops[1]!, align: "left", fill: ctx.ink };
  const box = { x1: colX - 4 * u, x2: R.x2 - 8 * u };
  pieces.push(...linePieces(ctx, titleLaid, (rest) => still(ctx, rest), (_rest, index) => {
    const r = lineBox(title, index, box.x1, box.x2, titleLaid.top);
    return { clip: sweep(r, "left", span(ctx, 0.56 + 0.08 * index, 0.86 + 0.06 * index), out(ctx, 0, 0.36), { ease: "outQuint" }), fromMs: span(ctx, 0.56 + 0.08 * index, 1).startMs, toMs: endOf(out(ctx, 0, 0.36)) };
  }));
  pieces.push(...fadingRows(ctx, [footLaid], { dy: 14 * u }, span(ctx, 0.78, 1), out(ctx, 0, 0.3)));
  return finish(ctx, pieces, rtl(title));
}

// ——— 6. Underline thesis ———

/** A pen underline `width` wide centred on (0, 0): a filled crescent, thick in the middle, tapering at both ends. */
function underlinePath(width: number, thickness: number): PathCmd[] {
  const h = width / 2;
  const t = thickness;
  return [["M", -h, t * 0.55], ["C", -h * 0.5, -t * 0.15, h * 0.35, -t * 0.55, h, -t * 0.6], ["C", h * 0.4, -t * 0.05, -h * 0.45, t * 0.75, -h, t * 0.55], ["Z"]];
}

/** Points of a loose hand-drawn loop around (cx, cy): a little over one turn, its radius drifting so the ends do not meet. */
function loopPoints(cx: number, cy: number, rx: number, ry: number, samples: number): [number, number][] {
  const start = 200;
  const sweepDeg = 390;
  return Array.from({ length: samples + 1 }, (_, k) => {
    const s = k / samples;
    const deg = start + sweepDeg * s;
    const drift = 1 - 0.07 + 0.14 * s;
    const a = (deg * Math.PI) / 180;
    return [cx + Math.cos(a) * rx * drift, cy + Math.sin(a) * ry * drift - s * ry * 0.12] as [number, number];
  });
}
const polyline = (points: readonly (readonly [number, number])[]): PathCmd[] => [["M", points[0]![0], points[0]![1]], ...points.slice(1).map(([x, y]): PathCmd => ["L", x, y])];

function underlineThesis(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const PX = 64 * u;
  const PT = 56 * u;
  const PB = 54 * u;
  const title = twoLineTitle(ctx, 680 * u, 82, 44, 3, 1.04);
  const footer = footerBlock(ctx, 680 * u, 30, 22, 2);
  const num = numberBlock(ctx, 32, 24, 260 * u);
  const chipSize = { w: num.width + 44 * u, h: capOf(num) + 32 * u };
  const UL = { gap: 0.3 * title.sizePx, thickness: 15 * u };
  const titleH = rowHeight(title);
  const underlineY = has(title) ? titleH + UL.gap : 0;
  const footGap = has(footer) ? (has(title) ? UL.gap + 38 * u : 0) : 0;
  const chipH = has(num) ? chipSize.h + 34 * u : 0;
  const contentH = chipH + (has(title) ? underlineY + UL.thickness / 2 : 0) + footGap + rowHeight(footer);
  const innerW = Math.max(380 * u, title.width, footer.width, chipSize.w);
  const W = innerW + 2 * PX;
  const H = Math.max(260 * u, contentH + PT + PB + (has(footer) ? 0.24 * footer.sizePx : 0));
  const R: Rect = { x1: c.x - W / 2, y1: c.y - H / 2, x2: c.x + W / 2, y2: c.y + H / 2 };
  const left = R.x1 + PX;
  const right = R.x2 - PX;
  const top = R.y1 + (H - contentH) / 2 - (has(footer) ? 0.12 * footer.sizePx : 0);
  const titleTop = top + chipH;
  // Right-to-left titles start at the right: the chip and the underline's wipe follow.
  const fromRight = rtl(title);

  const pieces: Piece[] = [card(ctx, R, 26 * u, span(ctx, 0, 0.38), out(ctx, 0.6, 1))];
  if (has(num)) {
    const at = { x: fromRight ? right - chipSize.w / 2 : left + chipSize.w / 2, y: top + chipSize.h / 2 };
    pieces.push(...chip(ctx, "number", num, at, chipSize, ctx.accent, ctx.onAccent, span(ctx, 0.18, 0.46), out(ctx, 0.3, 0.56)));
  }

  // Headline lines rise in stagger (each from its own small offset), fading one after another.
  const lineCount = title.lines.length;
  const titlePieces = linePieces(ctx, { id: "title", block: title, x1: left, x2: right, top: titleTop, align: "start", fill: ctx.ink }, (rest, index) =>
    moveTrack(rest, { move: glide(0, 30 * u), beat: span(ctx, 0.24 + index * 0.12, 0.6 + index * 0.1) }, { move: drift(0, 22 * u), beat: out(ctx, 0.22, 0.52) }));
  pieces.push(...inTurn(titlePieces, span(ctx, 0.24, Math.min(0.96, 0.6 + 0.1 * Math.max(0, lineCount - 1))), out(ctx, 0.22, 0.52)));

  // The annotations leave before the headline starts to fade (the underline meets the last line's descenders).
  const annotationsOut = out(ctx, 0, 0.2);
  if (has(title)) {
    // The underline under the last line, wiped in from the line's start.
    const last = title.lines[lineCount - 1]!;
    const at = lineAnchor(last, "start", left, right);
    const x1 = at.x - 10 * u;
    const width = Math.min(innerW + 20 * u, last.width + 20 * u);
    const y = titleTop + underlineY;
    const reach = UL.thickness;
    const box: Rect = { x1: x1 - reach, y1: y - reach, x2: x1 + width + reach, y2: y + reach };
    const enter = span(ctx, 0.56, 0.84);
    pieces.push({
      id: "underline",
      kind: "shape",
      z: Z.mark,
      fromMs: enter.startMs,
      toMs: endOf(annotationsOut),
      track: { x: [[enter.startMs, x1 + width / 2]], y: [[enter.startMs, y]], o: [[annotationsOut.startMs, 1], [endOf(annotationsOut), 0]] },
      clip: sweep(box, last.direction === "rtl" ? "right" : "left", enter, null, { ease: "inOut" }),
      path: last.direction === "rtl" ? underlinePath(width, UL.thickness).map((cmd): PathCmd => (cmd[0] === "M" || cmd[0] === "L" ? [cmd[0], -cmd[1], cmd[2]] : cmd[0] === "C" ? ["C", -cmd[1], cmd[2], -cmd[3], cmd[4], -cmd[5], cmd[6]] : cmd)) : underlinePath(width, UL.thickness),
      fill: { colour: ctx.accent },
    });

    // A loose circle around the longest word of the first line, when the headline has two lines or more.
    if (lineCount >= 2) {
      const first = title.lines[0]!;
      const words = first.text.split(/\s+/u).filter((word) => word.length > 0);
      const graphemeCount = (word: string) => Array.from(word).length;
      const keyword = words.reduce((best, word) => (graphemeCount(word) > graphemeCount(best) ? word : best), words[0] ?? "");
      const spanOnLine = phraseSpans(title, keyword, ctx.input.measure).find((found) => found.line === 0);
      if (spanOnLine) {
        const anchor = lineAnchor(first, "start", left, right);
        const lineLeft = anchor.x;
        const cx = lineLeft + (spanOnLine.x1 + spanOnLine.x2) / 2;
        const cap = capOf(title);
        const cy = titleTop + first.baseline - cap / 2;
        // Narrow and tall: a word's neighbours are only a space away, so the loop gains its room above and below.
        const rx = Math.min((spanOnLine.x2 - spanOnLine.x1) / 2 + 9 * u, (right - left) / 2 + 30 * u);
        const ry = cap / 2 + 22 * u;
        const points = loopPoints(cx, cy, rx, ry, 40);
        const STATES = 12;
        const draw = span(ctx, 0.62, 0.96);
        for (let k = 1; k <= STATES; k++) {
          const fromMs = k === 1 ? draw.startMs : draw.startMs + (draw.durMs * (k - 1)) / STATES;
          const last = k === STATES;
          const toMs = last ? endOf(annotationsOut) : draw.startMs + (draw.durMs * k) / STATES;
          const count = Math.max(2, Math.round((points.length - 1) * (k / STATES)) + 1);
          pieces.push({
            id: `circle:${k}`,
            kind: "shape",
            z: Z.mark,
            fromMs,
            toMs,
            track: { x: [[fromMs, 0]], y: [[fromMs, 0]], ...(last ? { o: [[annotationsOut.startMs, 1], [endOf(annotationsOut), 0]] as Frames } : {}) },
            path: polyline(points.slice(0, count)),
            stroke: { widthPx: 6 * u, colour: ctx.accent },
          });
        }
      }
    }
  }
  if (has(footer)) {
    const footTop = titleTop + (has(title) ? underlineY + UL.thickness / 2 : 0) + footGap;
    pieces.push(...fadingRows(ctx, [{ id: "footer", block: footer, x1: left, x2: right, top: footTop, align: "start", fill: ctx.muted }], { dy: 14 * u }, span(ctx, 0.72, 0.98), out(ctx, 0.04, 0.3)));
  }
  return finish(ctx, pieces, false);
}

// ——— 7. Outline echo title ———

function outlineEchoTitle(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  // Echo offsets: mostly sideways, a little down, so a line's echoes stay clear of the next line.
  const ECHO = { x: 15 * u, y: 5 * u };
  const PX = 66 * u;
  const PT = 56 * u;
  const PB = 54 * u;
  const title = titleBlock(ctx, 640 * u, 84, 46, 3, 1.12);
  const footer = footerBlock(ctx, 640 * u, 30, 22, 2);
  const num = numberBlock(ctx, 32, 24, 260 * u);
  const chipSize = { w: num.width + 44 * u, h: capOf(num) + 32 * u };
  const titleH = rowHeight(title);
  const chipH = has(num) ? chipSize.h + 36 * u : 0;
  const titleBlockH = has(title) ? titleH + 0.24 * title.sizePx + 2 * ECHO.y : 0;
  const footGap = has(footer) && has(title) ? 30 * u : 0;
  const contentH = chipH + titleBlockH + footGap + rowHeight(footer);
  const innerW = Math.max(380 * u, title.width + 2 * ECHO.x, footer.width, chipSize.w);
  const W = innerW + 2 * PX;
  const H = Math.max(260 * u, contentH + PT + PB);
  const R: Rect = { x1: c.x - W / 2, y1: c.y - H / 2, x2: c.x + W / 2, y2: c.y + H / 2 };
  const top = R.y1 + (H - contentH) / 2;
  // The filled title sits a step up-left of centre so it and its two echoes balance in the card.
  const titleTop = top + chipH;
  const col = { x1: R.x1 + PX - ECHO.x, x2: R.x2 - PX - ECHO.x };

  const pieces: Piece[] = [card(ctx, R, 26 * u, span(ctx, 0, 0.36), out(ctx, 0.62, 1))];
  if (has(num)) pieces.push(...chip(ctx, "number", num, { x: c.x, y: top + chipSize.h / 2 }, chipSize, ctx.accent, ctx.onAccent, span(ctx, 0.16, 0.42), out(ctx, 0.34, 0.6)));

  // Two hollow echoes wipe in at their offsets (the far one first), then the filled title slides over them.
  const echoes = [
    { id: "echo:2", step: 2, colour: mixColour(ctx.accent, ctx.panel, 0.5), enter: 0.2, exit: 0.44 },
    { id: "echo:1", step: 1, colour: ctx.accent, enter: 0.32, exit: 0.3 },
  ];
  echoes.forEach((echo) => {
    const laid: Laid = { id: echo.id, block: title, x1: col.x1 + echo.step * ECHO.x, x2: col.x2 + echo.step * ECHO.x, top: titleTop + echo.step * ECHO.y, align: "center", fill: ctx.panel, z: Z.echo };
    pieces.push(...linePieces(ctx, laid, (rest) => still(ctx, rest), (_rest, index) => {
      const box = lineBox(title, index, R.x1 + 8 * u, R.x2 - 8 * u, laid.top);
      const enter = span(ctx, echo.enter + 0.04 * index, echo.enter + 0.3 + 0.04 * index);
      const exit = out(ctx, echo.exit, echo.exit + 0.26);
      return { fillAlpha: 0, stroke: { widthPx: 2.6 * u, colour: echo.colour }, clip: sweep(box, "left", enter, exit, { ease: "outQuint" }), fromMs: enter.startMs, toMs: endOf(exit) };
    }));
  });
  const fillIn = span(ctx, 0.52, 0.96);
  const fillOut = out(ctx, 0, 0.3);
  const fillLaid: Laid = { id: "title", block: title, x1: col.x1, x2: col.x2, top: titleTop, align: "center", fill: ctx.ink };
  const rows: Laid[] = [fillLaid];
  if (has(footer)) rows.push({ id: "footer", block: footer, x1: R.x1 + PX, x2: R.x2 - PX, top: titleTop + titleBlockH + footGap, align: "center", fill: ctx.muted });
  // The filled title wears a thin panel-coloured outline: the echoes stop short of its letters instead of running through their gaps.
  const knockout = (piece: TextPiece): TextPiece => (piece.id.startsWith("title") && !piece.stroke ? { ...piece, stroke: { widthPx: 5 * u, colour: ctx.panel } } : piece);
  pieces.push(...fadingRows(ctx, rows, { dx: -2 * ECHO.x, dy: -2 * ECHO.y, oy: -26 * u }, fillIn, fillOut).map(knockout));
  return finish(ctx, pieces, false);
}

// ——— 8. Step slash divider ———

function stepSlashDivider(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const GAP = 34 * u;
  const SLASH_W = 22 * u;
  // The number shrinks before the title strip does: a long label ("Part 128") must not squeeze the title out.
  const num = numberBlock(ctx, 230, 56, 280 * u);
  const numW = has(num) ? num.width : 0;
  const numStroke = 7 * u;
  const SPX = 34 * u;
  const SPY = 28 * u;
  // The title strip takes the width the number and the slash leave inside 860u.
  const slantFor = (h: number) => 0.26 * h;
  const guessH = Math.max(has(num) ? capOf(num) * 1.2 : 0, 240 * u);
  const stripMax = Math.min(460 * u, 860 * u - numW - (numW > 0 ? GAP : 0) - SLASH_W - slantFor(guessH) - GAP - 2 * SPX);
  const title = titleBlock(ctx, Math.max(220 * u, stripMax), 60, 30, 4, 1.06);
  const footer = footerBlock(ctx, Math.max(220 * u, stripMax + 2 * SPX - 40 * u), 26, 18, 2, ctx.bodyBold);
  const stripW = Math.max(240 * u, title.width) + 2 * SPX;
  const stripH = Math.max(110 * u, rowHeight(title) + 0.24 * title.sizePx + 2 * SPY);
  const foot = { w: footer.width + 40 * u, h: rowHeight(footer) + 30 * u };
  const FOOT_GAP = 16 * u;
  const rightH = stripH + (has(footer) ? FOOT_GAP + foot.h : 0);
  const slashH = Math.max(has(num) ? capOf(num) * 1.3 : 0, rightH + 30 * u);
  const slant = slantFor(slashH);
  const totalW = numW + (numW > 0 ? GAP : 0) + SLASH_W + slant + GAP + stripW;
  const x0 = c.x - totalW / 2;
  const slashX = x0 + numW + (numW > 0 ? GAP : 0);
  const slashTop = c.y - slashH / 2;
  const stripX = slashX + SLASH_W + slant + GAP;
  const strip: Rect = { x1: stripX, y1: c.y - rightH / 2, x2: stripX + stripW, y2: c.y - rightH / 2 + stripH };

  const pieces: Piece[] = [];
  // The slash sweeps down its length, slanting right towards the top.
  const slashPath = polygonPath([[slashX + slant, slashTop], [slashX + slant + SLASH_W, slashTop], [slashX + SLASH_W, slashTop + slashH], [slashX, slashTop + slashH]]);
  const slashBox: Rect = { x1: slashX - 2 * u, y1: slashTop, x2: slashX + slant + SLASH_W + 2 * u, y2: slashTop + slashH };
  pieces.push(...swept(shape(ctx, "slash", Z.plate, slashPath, ctx.accent), (a, b) => sweep(slashBox, "top", a, b, { ease: "inOut" }), span(ctx, 0, 0.36), out(ctx, 0.44, 0.84)));

  if (has(num)) {
    const line = num.lines[0]!;
    const rest = { x: x0 + numW / 2, y: c.y + capOf(num) / 2 };
    const enter = span(ctx, 0.14, 0.52);
    const exit = out(ctx, 0.16, 0.56);
    pieces.push({
      ...blockTextPiece(num, {
        id: "number",
        z: Z.text,
        fromMs: ctx.input.fromMs,
        toMs: endOf(exit),
        text: line.text,
        fill: ctx.accent,
        anchor: "baseline-center",
        track: { ...moveTrack(rest, { move: { pose: { dy: -70 * u }, ease: "outBack", fadeShare: 0.45 }, beat: enter }, { move: { pose: { dx: -40 * u }, ease: "in", fadeShare: 1 }, beat: exit }) },
        language: ctx.input.language,
      }),
      stroke: { widthPx: numStroke, colour: ctx.panel },
    });
  }

  // The strip extends from the slash; the title fades onto it; the footer chip pops below.
  pieces.push(...swept(shape(ctx, "strip", Z.plate, rectPath(strip, 20 * u), ctx.ink), (a, b) => sweep(strip, "left", a, b), span(ctx, 0.34, 0.7), out(ctx, 0.3, 0.66)));
  const onStrip = contrastRatio(ctx.panel, ctx.ink) >= 3 ? ctx.panel : contrastText(ctx.ink);
  const top = strip.y1 + (stripH - rowHeight(title)) / 2 - 0.06 * title.sizePx;
  pieces.push(...fadingRows(ctx, [{ id: "title", block: title, x1: strip.x1 + SPX, x2: strip.x2 - SPX, top, align: "left", fill: onStrip }], { dx: 30 * u, ox: 30 * u }, span(ctx, 0.58, 0.94), out(ctx, 0, 0.32)));
  if (has(footer)) {
    // A chip of one or two lines: the plate pops at full opacity, the lines fade on it in turn.
    const centre = { x: strip.x1 + foot.w / 2, y: strip.y2 + FOOT_GAP + foot.h / 2 };
    const enter = span(ctx, 0.7, 0.9);
    const exit = out(ctx, 0.14, 0.42);
    pieces.push(popShape("footer:plate", Z.chip, centre, roundedRectPath(-foot.w / 2, -foot.h / 2, foot.w, foot.h, Math.min(foot.h / 2, capOf(footer) / 2 + 15 * u)), ctx.panel, enter, exit));
    pieces.push(...fadingRows(ctx, [{ id: "footer", block: footer, x1: strip.x1 + 20 * u, x2: strip.x1 + foot.w - 20 * u, top: strip.y2 + FOOT_GAP + 15 * u, align: "left", fill: ctx.ink, z: Z.chipText }], {}, span(ctx, 0.86, 1), out(ctx, 0, 0.12)));
  }
  return finish(ctx, pieces, rtl(title));
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (ctx: Ctx) => GraphicBuildResult>> = {
  "chapter-title-chapter-tabs": chapterTabs,
  "chapter-title-episode-pass": episodePass,
  "chapter-title-ribbon-headline": ribbonHeadline,
  "chapter-title-lesson-border-title": lessonBorderTitle,
  "chapter-title-folder-chapter": folderChapter,
  "chapter-title-underline-thesis": underlineThesis,
  "chapter-title-outline-echo-title": outlineEchoTitle,
  "chapter-title-step-slash-divider": stepSlashDivider,
};

export const chapterTitleProgram: GraphicProgram = {
  family: "chapter-title",
  build: (input) => (VARIANTS[input.variant] ?? chapterTabs)(context(input)),
};
