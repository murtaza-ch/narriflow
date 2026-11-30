import { type Clip, type Ease, ellipsePath, type Frames, type PathCmd, type Piece, roundedRectPath, type ShapePiece, type TextPiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  cursorPath,
  fadeScale,
  type GraphicFace,
  graphicFace,
  icon,
  type IconName,
  inTurn,
  introSpan,
  layeredTracks,
  lineAnchor,
  type Move,
  moveTrack,
  mutedText,
  neutralTrack,
  outlineRingPath,
  outroSpan,
  type Phases,
  phases,
  popOpaque,
  restBox,
  rise,
  shrinkOpaque,
  softShadow,
  type TextAlign,
  type TextBlock,
  textBlock,
} from "../kit";

/**
 * device-frame: an editable vector browser or phone demo with a title, two content rows and one
 * action (families.md §34). Two layouts, one program; every string slot is drawn as vector UI (no
 * screenshot upload):
 *
 * - `tiny-browser-demo`: a browser window scales in, its top bar with the address field wipes
 *   across, the title and the two rows reveal and the action button pops; a cursor then glides onto
 *   the button, presses it and leaves a focus ring on it, all before the reading hold.
 * - `phone-feature-frame`: a compact phone rises, its two feature cards slide in from opposite edges
 *   of the screen, the action pops at the bottom of the screen; the address sits in a separate strip
 *   under the phone.
 *
 * Each row puts its icon on the side its text starts (right for right-to-left text). Stacking
 * (kit/stacking.ts): the window or phone casts the only shadow; parts on it are revealed by clips or
 * opaque pops, text fades only on opaque plates, and lines that may touch fade in turn. Every track
 * settles by the intro's end and holds still until the outro. Layout in design units, within 900u.
 */

type Pt = { readonly x: number; readonly y: number };
type Rect = { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number };

export const DEVICE_FRAME_TIMING = { introMs: 900, outroMs: 320 } as const;
const Z = { body: 0, screen: 1, bar: 2, plate: 3, plateMark: 4, text: 10, ring: 14, cursor: 15 } as const;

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
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly text: (key: string) => string;
}

function context(input: GraphicBuildInput): Ctx {
  const panel = input.colours.panel!;
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  const body = input.fonts.body ?? "Inter";
  return {
    input,
    u: input.u,
    ph: phases(input.fromMs, input.toMs, DEVICE_FRAME_TIMING),
    c: input.centerPx,
    panel,
    ink,
    accent,
    onAccent: contrastText(accent),
    muted: mutedText(ink, panel, 0.4),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(body),
    bodyBold: graphicFace(body, "bold"),
    text: (key) => input.fields[key]?.text ?? "",
  };
}

const span = (ctx: Ctx, start: number, end: number): Beat => introSpan(ctx.ph, start, Math.min(1, end));
const out = (ctx: Ctx, start: number, end: number): Beat => outroSpan(ctx.ph, start * 0.94, Math.min(1, end) * 0.94);
const endOf = (beat: Beat) => beat.startMs + beat.durMs;
const has = (block: TextBlock) => block.lines.length > 0;
const capOf = (block: TextBlock) => block.font.capHeight * block.sizePx;
const rowHeight = (block: TextBlock) => (has(block) ? block.lines[block.lines.length - 1]!.baseline : 0);
const rectPath = (r: Rect, radius: number | [number, number, number, number]) => roundedRectPath(r.x1, r.y1, r.x2 - r.x1, r.y2 - r.y1, radius);
const centreOf = (r: Rect): Pt => ({ x: (r.x1 + r.x2) / 2, y: (r.y1 + r.y2) / 2 });

function block(ctx: Ctx, key: string, face: GraphicFace, size: number, min: number, maxWidth: number, lines = 1): TextBlock {
  return textBlock({ text: ctx.text(key), font: face, sizePx: size * ctx.u, minSizePx: min * ctx.u, maxWidth: Math.max(maxWidth, 40 * ctx.u), maxLines: lines, lineHeight: 1.18 }, ctx.input.measure);
}

const glide = (dx: number, dy: number): Move => ({ pose: { dx, dy, opacity: 1 }, ease: "outQuint", fadeShare: 1 });

/** A clip revealing `r` from its `from` edge over `enter` and retreating into it over `exit`. */
function sweep(r: Rect, from: "left" | "top", enter: Beat, exit: Beat | null, ease: Ease = "outQuint"): Clip {
  const s = enter.startMs;
  const e = endOf(enter);
  const grow = (a1: number, a2: number): Frames => [[s, a1], [e, a2, ease], ...(exit ? ([[exit.startMs, a2], [endOf(exit), a1, "in"]] as const) : [])];
  return from === "left"
    ? { x1: [[s, r.x1]], x2: grow(r.x1, r.x2), y1: [[s, r.y1]], y2: [[s, r.y2]] }
    : { x1: [[s, r.x1]], x2: [[s, r.x2]], y1: [[s, r.y1]], y2: grow(r.y1, r.y2) };
}

/** A plate clipped while it opens, unclipped while it holds (an opaque cover), clipped again while it closes. */
function swept(piece: ShapePiece, clip: Clip, enter: Beat, exit: Beat): ShapePiece[] {
  const parts: ShapePiece[] = [{ ...piece, id: `${piece.id}:open`, fromMs: enter.startMs, toMs: endOf(enter), clip }];
  if (exit.startMs > endOf(enter)) parts.push({ ...piece, fromMs: endOf(enter), toMs: exit.startMs });
  parts.push({ ...piece, id: `${piece.id}:close`, fromMs: Math.max(exit.startMs, endOf(enter)), toMs: endOf(exit), clip });
  return parts;
}

function popShape(id: string, z: number, pivot: Pt, path: PathCmd[], fill: string, enter: Beat, exit: Beat, extra: Partial<ShapePiece> = {}): ShapePiece {
  return { id, kind: "shape", z, fromMs: enter.startMs, toMs: endOf(exit), track: moveTrack(pivot, { move: popOpaque(0), beat: enter }, { move: shrinkOpaque(), beat: exit }), path, fill: { colour: fill }, ...extra };
}

interface Laid {
  readonly id: string;
  readonly block: TextBlock;
  readonly x1: number;
  readonly x2: number;
  readonly top: number;
  readonly align: TextAlign;
  readonly fill: string;
}

function linePieces(ctx: Ctx, laid: Laid, geometry: (rest: Pt) => Track): TextPiece[] {
  return laid.block.lines.map((line, index) => {
    const at = lineAnchor(line, laid.align, laid.x1, laid.x2);
    return blockTextPiece(laid.block, {
      id: index === 0 ? laid.id : `${laid.id}:${index}`,
      z: Z.text,
      fromMs: ctx.input.fromMs,
      toMs: ctx.input.toMs,
      text: line.text,
      fill: laid.fill,
      anchor: at.anchor,
      track: geometry({ x: at.x, y: laid.top + line.baseline }),
      language: ctx.input.language,
    });
  });
}

/** Rows that rise in by `dy`, fading in reading order over `fadeIn` and out in reverse over `fadeOut`. */
function fadingRows(ctx: Ctx, rows: readonly Laid[], dy: number, fadeIn: Beat, fadeOut: Beat): TextPiece[] {
  const pieces = rows.flatMap((laid) => linePieces(ctx, laid, (rest) => moveTrack(rest, { move: glide(0, dy), beat: fadeIn }, null)));
  return inTurn(pieces, fadeIn, fadeOut).map((piece) => ({ ...piece, toMs: Math.min(piece.toMs, endOf(fadeOut)) }));
}

/** A glyph on a disc or tile: two opaque pops about the same pivot. */
function iconMark(id: string, name: IconName, at: Pt, size: number, plate: PathCmd[], plateFill: string, glyphFill: string, enter: Beat, exit: Beat): Piece[] {
  return [
    popShape(id, Z.plate, at, plate, plateFill, enter, exit),
    popShape(`${id}:glyph`, Z.plateMark, at, icon(name, size).body, glyphFill, enter, exit),
  ];
}

interface Row {
  readonly key: string;
  readonly block: TextBlock;
  readonly rtl: boolean;
}

// ——— 1. Tiny browser demo ———

function tinyBrowserDemo(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const W = 720 * u;
  const PX = 52 * u;
  const BAR = 76 * u;
  const inner = W - 2 * PX;
  const ROW = { icon: 40 * u, gap: 22 * u, padX: 24 * u, padY: 22 * u, space: 16 * u };
  const title = block(ctx, "title", ctx.title, 50, 34, inner, 2);
  const address = block(ctx, "address", ctx.body, 24, 18, W - 236 * u);
  const rowText = inner - 2 * ROW.padX - ROW.icon - ROW.gap;
  const rows: Row[] = ["row1", "row2"].map((key) => {
    const b = block(ctx, key, ctx.body, 30, 22, rowText, 2);
    return { key, block: b, rtl: has(b) && b.direction === "rtl" };
  });
  const action = block(ctx, "action", ctx.bodyBold, 30, 22, inner - 80 * u);
  const rowH = (row: Row) => Math.max(ROW.icon, rowHeight(row.block) + 0.24 * row.block.sizePx) + 2 * ROW.padY;
  const titleH = has(title) ? rowHeight(title) + 0.24 * title.sizePx : 0;
  const button = { w: Math.max(240 * u, action.width + 80 * u), h: 76 * u };
  const bodyH = titleH + (has(title) ? 30 * u : 0) + rowH(rows[0]!) + ROW.space + rowH(rows[1]!) + 34 * u + button.h;
  const H = BAR + 44 * u + bodyH + 50 * u;
  const win: Rect = { x1: c.x - W / 2, y1: c.y - H / 2, x2: c.x + W / 2, y2: c.y + H / 2 };

  const pieces: Piece[] = [];
  const winIn = span(ctx, 0, 0.32);
  const winOut = out(ctx, 0.5, 1);
  // The window settles from smaller, opaque before anything lands on it; it leaves by folding up into its top bar.
  const squash: Frames = [[winOut.startMs, 1], [endOf(winOut), 0.12, "in"]];
  const winTrack = moveTrack({ x: c.x, y: win.y1 }, { move: { ...combine(rise(36 * u), fadeScale(0.9)), fadeShare: 0.4 }, beat: winIn }, null);
  pieces.push({
    id: "window",
    kind: "shape",
    z: Z.body,
    fromMs: ctx.input.fromMs,
    toMs: ctx.input.toMs,
    track: { ...winTrack, sy: [...(winTrack.sy ?? [[winIn.startMs, 1]]), ...squash], o: [...(winTrack.o ?? []), [winOut.startMs + winOut.durMs * 0.3, 1], [endOf(winOut), 0]] },
    origin: { dx: 0, dy: -H / 2 },
    path: roundedRectPath(-W / 2, -H / 2, W, H, 26 * u),
    fill: { colour: ctx.panel },
    shadows: [softShadow(u, 0.22)],
  });

  // The top bar wipes across, its dots pop, the address field opens and its text fades in.
  const bar: Rect = { x1: win.x1, y1: win.y1, x2: win.x2, y2: win.y1 + BAR };
  const barIn = span(ctx, 0.32, 0.5);
  const barOut = out(ctx, 0.3, 0.5);
  pieces.push(...swept({ id: "bar", kind: "shape", z: Z.screen, fromMs: ctx.input.fromMs, toMs: ctx.input.toMs, track: { x: [[ctx.input.fromMs, 0]], y: [[ctx.input.fromMs, 0]] }, path: rectPath(bar, [26 * u, 26 * u, 0, 0]), fill: { colour: neutralTrack(ctx.panel, ctx.ink, 0.08) } }, sweep(bar, "left", barIn, barOut), barIn, barOut));
  [0, 1, 2].forEach((index) => {
    pieces.push(popShape(`dot:${index}`, Z.bar, { x: win.x1 + 38 * u + index * 26 * u, y: bar.y1 + BAR / 2 }, ellipsePath(0, 0, 8 * u, 8 * u), neutralTrack(ctx.panel, ctx.ink, 0.3), span(ctx, 0.4 + index * 0.04, 0.56 + index * 0.04), out(ctx, 0.16, 0.32)));
  });
  const field: Rect = { x1: win.x1 + 136 * u, y1: bar.y1 + 18 * u, x2: win.x2 - 36 * u, y2: bar.y2 - 18 * u };
  const fieldIn = span(ctx, 0.42, 0.6);
  const fieldOut = out(ctx, 0.12, 0.32);
  pieces.push(...swept({ id: "address-field", kind: "shape", z: Z.bar, fromMs: ctx.input.fromMs, toMs: ctx.input.toMs, track: { x: [[ctx.input.fromMs, 0]], y: [[ctx.input.fromMs, 0]] }, path: rectPath(field, (field.y2 - field.y1) / 2), fill: { colour: ctx.panel } }, sweep(field, "left", fieldIn, fieldOut), fieldIn, fieldOut));

  // Title and rows below the bar; each row a soft card with its icon on the text's starting side.
  const left = win.x1 + PX;
  const right = win.x2 - PX;
  let y = bar.y2 + 44 * u;
  const titleTop = y;
  y += titleH + (has(title) ? 30 * u : 0);
  const rowRects: Rect[] = rows.map((row, index) => {
    const r = { x1: left, y1: y, x2: right, y2: y + rowH(row) };
    y = r.y2 + (index === 0 ? ROW.space : 0);
    return r;
  });
  y += 34 * u;
  const buttonRect: Rect = { x1: left, y1: y, x2: left + button.w, y2: y + button.h };
  const texts: Laid[] = [
    { id: "address", block: address, x1: field.x1 + 20 * u, x2: field.x2 - 20 * u, top: (field.y1 + field.y2) / 2 - capOf(address) / 2, align: "center", fill: ctx.muted },
    { id: "title", block: title, x1: left, x2: right, top: titleTop, align: "start", fill: ctx.ink },
  ];
  const cardFill = neutralTrack(ctx.panel, ctx.ink, 0.06);
  rows.forEach((row, index) => {
    const r = rowRects[index]!;
    const enter = span(ctx, 0.46 + index * 0.08, 0.66 + index * 0.08);
    const exit = out(ctx, 0.2 + (1 - index) * 0.06, 0.4 + (1 - index) * 0.06);
    pieces.push(...swept({ id: `row:${index + 1}`, kind: "shape", z: Z.screen, fromMs: ctx.input.fromMs, toMs: ctx.input.toMs, track: { x: [[ctx.input.fromMs, 0]], y: [[ctx.input.fromMs, 0]] }, path: rectPath(r, 18 * u), fill: { colour: cardFill } }, sweep(r, "top", enter, exit), enter, exit));
    const iconAt = { x: row.rtl ? r.x2 - ROW.padX - ROW.icon / 2 : r.x1 + ROW.padX + ROW.icon / 2, y: (r.y1 + r.y2) / 2 };
    pieces.push(...iconMark(`row:${index + 1}:icon`, "check", iconAt, ROW.icon * 0.62, roundedRectPath(-ROW.icon / 2, -ROW.icon / 2, ROW.icon, ROW.icon, 11 * u), ctx.accent, ctx.onAccent, span(ctx, 0.56 + index * 0.08, 0.76 + index * 0.08), out(ctx, 0.08, 0.3)));
    const textX1 = row.rtl ? r.x1 + ROW.padX : r.x1 + ROW.padX + ROW.icon + ROW.gap;
    const textX2 = row.rtl ? r.x2 - ROW.padX - ROW.icon - ROW.gap : r.x2 - ROW.padX;
    texts.push({ id: `row:${index + 1}:text`, block: row.block, x1: textX1, x2: textX2, top: (r.y1 + r.y2) / 2 - (rowHeight(row.block) + 0.24 * row.block.sizePx) / 2, align: "start", fill: ctx.ink });
  });
  pieces.push(...fadingRows(ctx, texts, 12 * u, span(ctx, 0.5, 0.84), out(ctx, 0, 0.26)));

  // The action button pops; the cursor glides onto it, presses it and leaves a focus ring.
  const buttonIn = span(ctx, 0.6, 0.76);
  const buttonOut = out(ctx, 0.36, 0.58);
  const press = span(ctx, 0.84, 0.94);
  const bc = centreOf(buttonRect);
  const dip: Frames = [[buttonIn.startMs, 0], [endOf(buttonIn), 1, "outBack"], [press.startMs, 1], [press.startMs + press.durMs * 0.35, 0.93, "out"], [endOf(press), 1, "outBack"], [buttonOut.startMs, 1], [endOf(buttonOut), 0, "in"]];
  const buttonTrack: Track = { x: [[buttonIn.startMs, bc.x]], y: [[buttonIn.startMs, bc.y]], sx: dip, sy: dip };
  pieces.push({ id: "action", kind: "shape", z: Z.plate, fromMs: buttonIn.startMs, toMs: endOf(buttonOut), track: buttonTrack, path: roundedRectPath(-button.w / 2, -button.h / 2, button.w, button.h, button.h / 2), fill: { colour: ctx.accent } });
  if (has(action)) {
    const labelIn: Beat = { startMs: endOf(buttonIn) - buttonIn.durMs * 0.3, durMs: buttonIn.durMs * 0.3 };
    // After the cursor has gone: the cursor's tip rests over the label.
    const labelOut = out(ctx, 0.24, 0.36);
    pieces.push(blockTextPiece(action, {
      id: "action:text",
      z: Z.text,
      fromMs: labelIn.startMs,
      toMs: endOf(labelOut),
      text: action.lines[0]!.text,
      fill: ctx.onAccent,
      anchor: "baseline-center",
      track: { ...buttonTrack, o: [[labelIn.startMs, 0], [endOf(labelIn), 1], [labelOut.startMs, 1], [endOf(labelOut), 0]] },
      origin: { dx: 0, dy: -capOf(action) / 2 },
      language: ctx.input.language,
    }));
  }
  const RING = 9 * u;
  const ringW = button.w + 2 * RING;
  const ringH = button.h + 2 * RING;
  pieces.push(popShape("focus", Z.ring, bc, outlineRingPath(ringW, ringH, ringH / 2, 4 * u), ctx.accent, span(ctx, 0.88, 1), out(ctx, 0.2, 0.4)));
  // The tip rests at the button's end, clear of its label.
  const tip = { x: buttonRect.x2 - 30 * u, y: bc.y + 12 * u };
  const glideIn = span(ctx, 0.62, 0.86);
  const cursorOut = out(ctx, 0, 0.22);
  const cursorSize = 52 * u;
  const tap: Frames = [[press.startMs, 1], [press.startMs + press.durMs * 0.35, 0.86, "out"], [endOf(press), 1, "outBack"]];
  pieces.push({
    id: "cursor",
    kind: "shape",
    z: Z.cursor,
    fromMs: glideIn.startMs,
    toMs: endOf(cursorOut),
    track: {
      // From up and to the right, over the rows: it fades in over the opaque window, never over its shadow.
      x: [[glideIn.startMs, Math.min(tip.x + 150 * u, win.x2 - 70 * u)], [endOf(glideIn), tip.x, "outQuint"]],
      y: [[glideIn.startMs, tip.y - 120 * u], [endOf(glideIn), tip.y, "outQuint"]],
      sx: tap,
      sy: tap,
      o: [[glideIn.startMs, 0], [glideIn.startMs + glideIn.durMs * 0.4, 1], [cursorOut.startMs, 1], [endOf(cursorOut), 0]],
    },
    path: cursorPath(cursorSize),
    fill: { colour: ctx.ink },
    stroke: { widthPx: cursorSize * 0.07, colour: ctx.panel },
  });
  return { pieces, box: restBox(pieces, ctx.input.measure, ctx.ph, c) };
}

// ——— 2. Phone feature frame ———

function phoneFeatureFrame(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const W = 440 * u;
  const BEZEL = 16 * u;
  const PX = 28 * u;
  const screenW = W - 2 * BEZEL;
  const inner = screenW - 2 * PX;
  const CARD = { icon: 46 * u, gap: 18 * u, padX: 20 * u, padY: 22 * u, space: 18 * u };
  const title = block(ctx, "title", ctx.title, 44, 30, inner, 2);
  const rowText = inner - 2 * CARD.padX - CARD.icon - CARD.gap;
  const rows: Row[] = ["row1", "row2"].map((key) => {
    const b = block(ctx, key, ctx.body, 28, 20, rowText, 3);
    return { key, block: b, rtl: has(b) && b.direction === "rtl" };
  });
  const action = block(ctx, "action", ctx.bodyBold, 28, 20, inner - 48 * u);
  const address = block(ctx, "address", ctx.body, 26, 18, W - 40 * u);
  const cardH = (row: Row) => Math.max(CARD.icon, rowHeight(row.block) + 0.24 * row.block.sizePx) + 2 * CARD.padY;
  const titleH = has(title) ? rowHeight(title) + 0.24 * title.sizePx : 0;
  const button = { w: inner, h: 70 * u };
  const NOTCH_SPACE = 70 * u;
  const contentH = titleH + (has(title) ? 30 * u : 0) + cardH(rows[0]!) + CARD.space + cardH(rows[1]!);
  const screenH = Math.max(560 * u, NOTCH_SPACE + contentH + 60 * u + button.h + 40 * u);
  const H = screenH + 2 * BEZEL;
  const strip = { w: Math.min(W, Math.max(200 * u, address.width + 56 * u)), h: capOf(address) + 36 * u };
  const STRIP_GAP = 24 * u;
  const total = H + (has(address) ? STRIP_GAP + strip.h : 0);
  const phone: Rect = { x1: c.x - W / 2, y1: c.y - total / 2, x2: c.x + W / 2, y2: c.y - total / 2 + H };
  const screen: Rect = { x1: phone.x1 + BEZEL, y1: phone.y1 + BEZEL, x2: phone.x2 - BEZEL, y2: phone.y2 - BEZEL };
  const pc = centreOf(phone);

  const pieces: Piece[] = [];
  // The phone rises: its body fades in, then its screen on the same geometry; on the way out the screen goes first.
  const geometry = moveTrack(pc, { move: { ...rise(70 * u), fadeShare: 1 }, beat: span(ctx, 0, 0.42) }, { move: { pose: { dy: 70 * u }, ease: "in", fadeShare: 1 }, beat: out(ctx, 0.46, 1) });
  const { backing, foreground } = layeredTracks(geometry, span(ctx, 0, 0.38), out(ctx, 0.46, 1));
  pieces.push({ id: "phone", kind: "shape", z: Z.body, fromMs: ctx.input.fromMs, toMs: ctx.input.toMs, track: backing, path: roundedRectPath(-W / 2, -H / 2, W, H, 66 * u), fill: { colour: ctx.ink }, shadows: [softShadow(u, 0.26)] });
  pieces.push({ id: "screen", kind: "shape", z: Z.screen, fromMs: ctx.input.fromMs, toMs: ctx.input.toMs, track: foreground, path: roundedRectPath(-screenW / 2, -screenH / 2, screenW, screenH, 50 * u), fill: { colour: ctx.panel } });
  pieces.push(popShape("notch", Z.bar, { x: c.x, y: screen.y1 + 30 * u }, roundedRectPath(-62 * u, -15 * u, 124 * u, 30 * u, 15 * u), ctx.ink, span(ctx, 0.4, 0.56), out(ctx, 0.3, 0.46)));

  const left = screen.x1 + PX;
  const right = screen.x2 - PX;
  let y = screen.y1 + NOTCH_SPACE;
  const titleTop = y;
  y += titleH + (has(title) ? 30 * u : 0);
  const texts: Laid[] = [{ id: "title", block: title, x1: left, x2: right, top: titleTop, align: "start", fill: ctx.ink }];
  pieces.push(...fadingRows(ctx, texts, 14 * u, span(ctx, 0.44, 0.66), out(ctx, 0, 0.24)));

  // The feature cards slide in from opposite screen edges, behind the screen's edge (a fixed clip), carrying their icon and text.
  const screenClip: Clip = { x1: [[ctx.input.fromMs, screen.x1]], y1: [[ctx.input.fromMs, screen.y1]], x2: [[ctx.input.fromMs, screen.x2]], y2: [[ctx.input.fromMs, screen.y2]] };
  const cardFills = [ctx.accent, neutralTrack(ctx.panel, ctx.ink, 0.07)];
  const cardInks = [ctx.onAccent, ctx.ink];
  rows.forEach((row, index) => {
    const r: Rect = { x1: left, y1: y, x2: right, y2: y + cardH(row) };
    y = r.y2 + CARD.space;
    const from = index === 0 ? -(screenW + 20 * u) : screenW + 20 * u;
    const enter = span(ctx, 0.5 + index * 0.1, 0.84 + index * 0.08);
    const exit = out(ctx, 0.04 + (1 - index) * 0.08, 0.36 + (1 - index) * 0.08);
    const slideTo = -from;
    const slideTrack = (rest: Pt): Track => ({
      x: [[enter.startMs, rest.x + from], [endOf(enter), rest.x, "outQuint"], [exit.startMs, rest.x], [endOf(exit), rest.x + slideTo, "in"]],
      y: [[enter.startMs, rest.y]],
    });
    const window = { fromMs: enter.startMs, toMs: endOf(exit), clip: screenClip };
    const rc = centreOf(r);
    pieces.push({ id: `card:${index + 1}`, kind: "shape", z: Z.plate, ...window, track: slideTrack(rc), path: roundedRectPath(-(r.x2 - r.x1) / 2, -(r.y2 - r.y1) / 2, r.x2 - r.x1, r.y2 - r.y1, 20 * u), fill: { colour: cardFills[index]! } });
    const iconAt = { x: row.rtl ? r.x2 - CARD.padX - CARD.icon / 2 : r.x1 + CARD.padX + CARD.icon / 2, y: rc.y };
    const disc = index === 0 ? ctx.panel : ctx.accent;
    pieces.push({ id: `card:${index + 1}:icon`, kind: "shape", z: Z.plateMark, ...window, track: slideTrack(iconAt), path: ellipsePath(0, 0, CARD.icon / 2, CARD.icon / 2), fill: { colour: disc } });
    pieces.push({ id: `card:${index + 1}:glyph`, kind: "shape", z: Z.plateMark + 1, ...window, track: slideTrack(iconAt), path: icon(index === 0 ? "check" : "star", CARD.icon * 0.56).body, fill: { colour: index === 0 ? ctx.accent : ctx.onAccent } });
    const textX1 = row.rtl ? r.x1 + CARD.padX : r.x1 + CARD.padX + CARD.icon + CARD.gap;
    const textX2 = row.rtl ? r.x2 - CARD.padX - CARD.icon - CARD.gap : r.x2 - CARD.padX;
    const textTop = rc.y - (rowHeight(row.block) + 0.24 * row.block.sizePx) / 2;
    pieces.push(...linePieces(ctx, { id: `card:${index + 1}:text`, block: row.block, x1: textX1, x2: textX2, top: textTop, align: "start", fill: cardInks[index]! }, slideTrack).map((piece) => ({ ...piece, ...window })));
  });

  // The action button pops at the bottom of the screen.
  const buttonRect: Rect = { x1: left, y1: screen.y2 - 40 * u - button.h, x2: right, y2: screen.y2 - 40 * u };
  const bc = centreOf(buttonRect);
  const buttonIn = span(ctx, 0.72, 0.94);
  const buttonOut = out(ctx, 0.2, 0.44);
  pieces.push(popShape("action", Z.plate, bc, roundedRectPath(-button.w / 2, -button.h / 2, button.w, button.h, button.h / 2), ctx.accent, buttonIn, buttonOut));
  if (has(action)) {
    const labelIn: Beat = { startMs: endOf(buttonIn) - buttonIn.durMs * 0.3, durMs: buttonIn.durMs * 0.3 };
    const labelOut = out(ctx, 0.1, 0.2);
    pieces.push(blockTextPiece(action, {
      id: "action:text",
      z: Z.text,
      fromMs: labelIn.startMs,
      toMs: endOf(labelOut),
      text: action.lines[0]!.text,
      fill: ctx.onAccent,
      anchor: "baseline-center",
      track: { x: [[labelIn.startMs, bc.x]], y: [[labelIn.startMs, bc.y + capOf(action) / 2]], o: [[labelIn.startMs, 0], [endOf(labelIn), 1], [labelOut.startMs, 1], [endOf(labelOut), 0]] },
      language: ctx.input.language,
    }));
  }

  // The address in its own strip under the phone: the strip pops (it sits over the phone's shadow), its text fades on it.
  if (has(address)) {
    const sc = { x: c.x, y: phone.y2 + STRIP_GAP + strip.h / 2 };
    const stripIn = span(ctx, 0.62, 0.84);
    const stripOut = out(ctx, 0.12, 0.4);
    pieces.push(popShape("address-strip", Z.plate, sc, roundedRectPath(-strip.w / 2, -strip.h / 2, strip.w, strip.h, strip.h / 2), ctx.panel, stripIn, stripOut));
    const textIn: Beat = { startMs: endOf(stripIn) - stripIn.durMs * 0.3, durMs: stripIn.durMs * 0.3 };
    const textOut = out(ctx, 0.04, 0.14);
    pieces.push(blockTextPiece(address, {
      id: "address",
      z: Z.text,
      fromMs: textIn.startMs,
      toMs: endOf(textOut),
      text: address.lines[0]!.text,
      fill: ctx.muted,
      anchor: "baseline-center",
      track: { x: [[textIn.startMs, sc.x]], y: [[textIn.startMs, sc.y + capOf(address) / 2]], o: [[textIn.startMs, 0], [endOf(textIn), 1], [textOut.startMs, 1], [endOf(textOut), 0]] },
      language: ctx.input.language,
    }));
  }
  return { pieces, box: restBox(pieces, ctx.input.measure, ctx.ph, c) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (ctx: Ctx) => GraphicBuildResult>> = {
  "device-frame-tiny-browser-demo": tinyBrowserDemo,
  "device-frame-phone-feature-frame": phoneFeatureFrame,
};

export const deviceFrameProgram: GraphicProgram = {
  family: "device-frame",
  build: (input) => (VARIANTS[input.variant] ?? tinyBrowserDemo)(context(input)),
};
