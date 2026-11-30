import { type Clip, type Ease, ellipsePath, type Frames, type PathCmd, type Piece, roundedRectPath, type ShapePiece, type TextPiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  arcStates,
  type Beat,
  blockTextPiece,
  capsuleArcPath,
  capsulePath,
  combine,
  contrastText,
  cursorPath,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  handCursorPath,
  introAt,
  introSpan,
  mirrorPieces,
  mixColour,
  moveTrack,
  mutedText,
  neutralTrack,
  originFor,
  outlineRingPath,
  outroSpan,
  type Phases,
  phases,
  popOpaque,
  restBox,
  ringPath,
  rise,
  sequentialFades,
  shrink,
  shrinkOpaque,
  softShadow,
  type TextBlock,
  wholeWordBlock,
} from "../kit";

/**
 * cursor-action: a pointer demonstrates a click, drag, hover or next action on an editable action
 * label, with the instruction beside it (families.md §44). Six layouts, one program:
 *
 * - `click-ripple-pointer`: the action on a panel pill and the instruction on a dark strip under it;
 *   an arrow pointer slides in level from the right (clear of every line and plate), presses just
 *   past the action's last word and emits one expanding ring.
 * - `drag-to-reveal-handle`: on a card, an arrow pointer grabs an accent handle at the start of a rail
 *   and drags it across; the rail fills behind it and a mask tied to the handle opens the action
 *   above the rail; the instruction then appears under the rail.
 * - `hand-tap-target`: an accent target disc pops above a card; a vector hand slides in onto it from
 *   the right (above the card), presses and two short ripples leave the disc's edge; the card holds
 *   the action over the instruction.
 * - `double-click-label`: an arrow pointer arrives past the action's last word on a card and pulses
 *   twice; a selection wipes behind the action in reading order, its two caret handles pop and the
 *   instruction reveals beneath.
 * - `hover-reveal-action`: a pointer enters a rounded button on a card from one side; the accent hover
 *   fill grows from that side (the label turns to the contrast colour exactly where the fill has
 *   reached) and the instruction appears below the button.
 * - `next-step-icon`: a circular next-arrow mark: its ring draws on in twelve states, the arrow's shaft
 *   extends and its head pops; the action and the instruction then extend out of the mark in two strips.
 *
 * Every pointer demonstration finishes inside the intro and the pointer rests on its target through
 * the reading hold; it never covers the copy. Both texts stay visible wherever they are entered; a
 * blank one removes its own plate or rows and the rest re-centre. Stacking (kit/stacking.ts): at most
 * one shadow per layout, pointers, handles and marks are opaque and pop by scale, text fades only on
 * an opaque plate and in turn, rings fade only where nothing else is partly transparent. Right-to-left
 * copy runs the drag, the selection, the hover and the next-step mark from the right; the pointer's
 * arrow keeps its shape. Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

export const CURSOR_ACTION_TIMING = { introMs: 800, outroMs: 320 } as const;

type Pt = { readonly x: number; readonly y: number };
type Rect = { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number };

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
  readonly action: string;
  readonly detail: string;
  readonly rtl: boolean;
}

function context(input: GraphicBuildInput): Ctx {
  const panel = input.colours.panel!;
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  const action = input.fields.action?.text ?? "";
  const detail = input.fields.detail?.text ?? "";
  const first = [action, detail].find((value) => value.trim() !== "") ?? "";
  const probe = wholeWordBlock({ text: first, font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  return {
    input,
    u: input.u,
    ph: phases(input.fromMs, input.toMs, CURSOR_ACTION_TIMING),
    c: input.centerPx,
    panel,
    ink,
    accent,
    onAccent: contrastText(accent),
    muted: mutedText(ink, panel, 0.36),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    action,
    detail,
    rtl: probe.direction === "rtl",
  };
}

// ─── Shared parts ──────────────────────────────────────────────────────────

const end = (beat: Beat): number => beat.startMs + beat.durMs;
const at = (ctx: Ctx, fraction: number): number => introAt(ctx.ph, Math.min(1, fraction));
const span = (ctx: Ctx, start: number, stop: number): Beat => introSpan(ctx.ph, start, Math.min(1, stop));
const out = (ctx: Ctx, start: number, stop: number): Beat => outroSpan(ctx.ph, start, Math.min(1, stop));
const has = (block: TextBlock): boolean => block.lines.length > 0;
const capOf = (block: TextBlock): number => block.font.capHeight * block.sizePx;
/** From the block's top to its last baseline (0 when blank). */
const inkHeight = (block: TextBlock): number => (has(block) ? block.lines[block.lines.length - 1]!.baseline : 0);
const still = (ms: number, value: number): Frames => [[ms, value]];
const rectClip = (r: Rect, ms: number, x1: Frames = still(ms, r.x1), x2: Frames = still(ms, r.x2)): Clip => ({ x1, y1: still(ms, r.y1), x2, y2: still(ms, r.y2) });

function block(ctx: Ctx, text: string, face: GraphicFace, size: number, min: number, maxWidth: number, lines = 2): TextBlock {
  return wholeWordBlock({ text, font: face, sizePx: size * ctx.u, minSizePx: min * ctx.u, maxWidth: Math.max(maxWidth, 60 * ctx.u), maxLines: lines, lineHeight: 1.16 }, ctx.input.measure);
}

/** A plate's height around a block: its cap height (one line) or its lines, plus even pads. */
const plateHeight = (block: TextBlock, padY: number): number => (block.lines.length > 1 ? inkHeight(block) : capOf(block)) + 2 * padY;

interface Lines {
  readonly id: string;
  readonly z: number;
  readonly block: TextBlock;
  /** Centre of every line (centred), or the left edge of every line (`left`). */
  readonly x: number;
  readonly align: "center" | "left";
  readonly top: number;
  readonly fill: string;
  readonly fromMs: number;
  readonly toMs: number;
  /** The track of a line resting with its anchor at `rest`. */
  readonly track: (rest: Pt) => Track;
  readonly origin?: (rest: Pt) => { dx: number; dy: number };
  readonly clip?: Clip;
}

function lines(ctx: Ctx, o: Lines): TextPiece[] {
  return o.block.lines.map((line, index) => {
    const rest = { x: o.x, y: o.top + line.baseline };
    const piece = blockTextPiece(o.block, {
      id: `${o.id}:${index}`,
      z: o.z,
      fromMs: o.fromMs,
      toMs: o.toMs,
      text: line.text,
      fill: o.fill,
      anchor: o.align === "center" ? "baseline-center" : "baseline-left",
      track: o.track(rest),
      ...(o.origin ? { origin: o.origin(rest) } : {}),
      language: ctx.input.language,
    });
    return o.clip ? { ...piece, clip: o.clip } : piece;
  });
}

/** Text lines on an opaque plate: each rises a little and fades in turn over `fadeIn`, out in reverse over `fadeOut`. */
function fadingLines(ctx: Ctx, groups: readonly Omit<Lines, "track" | "fromMs" | "toMs">[], fadeIn: Beat, fadeOut: Beat): TextPiece[] {
  const pieces = groups.flatMap((group) => lines(ctx, { ...group, fromMs: ctx.ph.fromMs, toMs: ctx.ph.toMs, track: (rest) => moveTrack(rest, { move: rise(12 * ctx.u), beat: fadeIn }, null) }));
  const turns = sequentialFades(fadeIn, fadeOut, pieces.length);
  return pieces.map((piece, index) => ({ ...piece, toMs: end(turns[index]!.fadeOut), track: { ...piece.track, o: fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut) } }));
}

/** Lines already drawn (no fade in) that fade out in turn over `fadeOut`, the last line first. */
function leavingInTurn(pieces: readonly TextPiece[], fadeOut: Beat): TextPiece[] {
  const turns = sequentialFades(fadeOut, fadeOut, pieces.length);
  return pieces.map((piece, index) => ({ ...piece, toMs: end(turns[index]!.fadeOut), track: { ...piece.track, o: [[turns[index]!.fadeOut.startMs, 1], [end(turns[index]!.fadeOut), 0]] } }));
}

/** A card that rises and settles (opaque after a third of its beat) and shrinks away after its content. */
function card(ctx: Ctx, o: { id: string; r: Rect; radius: number; enter: Beat; exit: Beat; shadow: boolean }): ShapePiece {
  const w = o.r.x2 - o.r.x1;
  const h = o.r.y2 - o.r.y1;
  return {
    id: o.id,
    kind: "shape",
    z: 0,
    fromMs: ctx.ph.fromMs,
    toMs: ctx.ph.toMs,
    track: moveTrack({ x: (o.r.x1 + o.r.x2) / 2, y: (o.r.y1 + o.r.y2) / 2 }, { move: { ...combine(rise(28 * ctx.u), fadeScale(0.94)), fadeShare: 0.35 }, beat: o.enter }, { move: shrink(0.94), beat: o.exit }),
    path: roundedRectPath(-w / 2, -h / 2, w, h, o.radius),
    fill: { colour: ctx.panel },
    ...(o.shadow ? { shadows: [softShadow(ctx.u, 0.2)] } : {}),
  };
}

/** A shape that pops opaque about `pivot` and shrinks away opaque. `path` is drawn about `anchor` (default: the pivot). */
function popShape(id: string, z: number, pivot: Pt, path: PathCmd[], fill: string, enter: Beat, exit: Beat, anchor: Pt = pivot): ShapePiece {
  return {
    id,
    kind: "shape",
    z,
    fromMs: enter.startMs,
    toMs: end(exit),
    track: moveTrack(pivot, { move: popOpaque(0), beat: enter }, { move: shrinkOpaque(), beat: exit }),
    ...(anchor === pivot ? {} : { origin: originFor(pivot, anchor) }),
    path,
    fill: { colour: fill },
  };
}

/** A press: a quick dip to `depth` and a spring back, as scale frames from `startMs` over `durMs`. */
const press = (startMs: number, durMs: number, depth = 0.84): [number, number, Ease?][] => [[startMs, 1], [startMs + durMs * 0.3, depth, "out"], [startMs + durMs, 1, "outBack"]];

interface Pointer {
  readonly id: string;
  readonly z: number;
  readonly kind: "arrow" | "hand";
  /** Height, design units. */
  readonly size: number;
  /** When it pops in (at the first x/y frame's position). */
  readonly appearMs: number;
  readonly x: Frames;
  readonly y: Frames;
  /** Scale frames after the pop: its presses. Every frame lies inside the intro. */
  readonly presses: readonly (readonly [number, number, Ease?])[];
  readonly exit: Beat;
}

/**
 * The pointer, always opaque: pops in at its approach point, glides and presses, then rests on its
 * target through the hold and shrinks away about its tip at the start of the outro.
 */
function pointer(ctx: Ctx, o: Pointer): ShapePiece {
  const size = o.size * ctx.u;
  const popEnd = o.appearMs + ctx.ph.introMs * 0.08;
  const scale: Frames = [[o.appearMs, 0], [popEnd, 1, "outBack"], ...o.presses, [o.exit.startMs, 1], [end(o.exit), 0, "in"]];
  return {
    id: o.id,
    kind: "shape",
    z: o.z,
    fromMs: o.appearMs,
    toMs: end(o.exit),
    track: { x: o.x, y: o.y, sx: scale, sy: scale },
    path: o.kind === "hand" ? handCursorPath(size) : cursorPath(size),
    fill: { colour: ctx.ink },
    stroke: { widthPx: size * (o.kind === "hand" ? 0.045 : 0.07), colour: ctx.panel },
  };
}

/** Width of the arrow pointer's drawing right of its tip, px (cursorPath: 14 of 24 units). */
const arrowWidth = (size: number): number => (size * 14) / 24;

/** A glide from `from` to `to`, arriving at `arriveMs`. */
const glide = (appearMs: number, from: number, arriveMs: number, to: number): Frames => [[appearMs, from], [arriveMs, to, "outQuint"]];

/**
 * An expanding ring about `centre`: it grows from `fromScale` and fades out from `fadeFromMs` (holding
 * `opacity` until then) to nothing at the end of its beat.
 */
function ripple(o: { id: string; z: number; centre: Pt; radius: number; width: number; colour: string; beat: Beat; fromScale: number; opacity: number; fadeFromMs: number }): ShapePiece {
  const s = o.beat.startMs;
  const e = end(o.beat);
  return {
    id: o.id,
    kind: "shape",
    z: o.z,
    fromMs: s,
    toMs: e,
    track: {
      x: still(s, o.centre.x),
      y: still(s, o.centre.y),
      sx: [[s, o.fromScale], [e, 1, "outQuint"]],
      sy: [[s, o.fromScale], [e, 1, "outQuint"]],
      o: o.fadeFromMs > s ? [[s, o.opacity], [o.fadeFromMs, o.opacity], [e, 0]] : [[s, o.opacity], [e, 0]],
    },
    path: ringPath(0, 0, o.radius, o.radius - o.width),
    fill: { colour: o.colour },
  };
}

const result = (ctx: Ctx, pieces: Piece[]): GraphicBuildResult => ({ pieces, box: restBox(pieces, ctx.input.measure, ctx.ph, ctx.c) });

/** The pointer's tip just past the end of a block's last line (visually right), at its mid cap height. */
function pastLastLine(ctx: Ctx, b: TextBlock, centreX: number, top: number, gap: number): Pt {
  const last = b.lines[b.lines.length - 1]!;
  return { x: centreX + last.width / 2 + gap * ctx.u, y: top + last.baseline - capOf(b) / 2 + 4 * ctx.u };
}

// ─── 1. Click ripple pointer ───────────────────────────────────────────────

function clickRipplePointer(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const CURSOR = 60;
  const PILL = { padX: 58 * u, padY: 36 * u, room: 62 * u };
  const STRIP = { padX: 38 * u, padY: 24 * u };
  const MAX_W = 760 * u;
  const action = block(ctx, ctx.action, ctx.title, 64, 44, MAX_W - 2 * PILL.padX - PILL.room);
  // The instruction strip is the target when the action is blank, so it then keeps room for the pointer.
  const detailRoom = has(action) ? 0 : PILL.room;
  const detail = block(ctx, ctx.detail, ctx.body, 34, 26, 860 * u - 2 * STRIP.padX - detailRoom);
  const GAP = 30 * u;
  const pillH = has(action) ? plateHeight(action, PILL.padY) : 0;
  const pillW = has(action) ? action.width + 2 * PILL.padX + PILL.room : 0;
  const stripH = has(detail) ? plateHeight(detail, STRIP.padY) : 0;
  const stripW = has(detail) ? detail.width + 2 * STRIP.padX + detailRoom : 0;
  const total = pillH + stripH + (has(action) && has(detail) ? GAP : 0);
  const top = c.y - total / 2;

  const pieces: Piece[] = [];
  const pillIn = span(ctx, 0, 0.3);
  const stripIn = span(ctx, 0.12, 0.42);
  const pointerOut = out(ctx, 0, 0.36);
  let tip: Pt = { x: c.x, y: c.y };
  let rightEdge = c.x;
  /** A plate with its lines, popping and shrinking as one about the plate's centre (opaque throughout). */
  const plate = (id: string, b: TextBlock, r: Rect, room: number, padX: number, fill: string, ink: string, enter: Beat, exit: Beat) => {
    const centre = { x: (r.x1 + r.x2) / 2, y: (r.y1 + r.y2) / 2 };
    const h = r.y2 - r.y1;
    rightEdge = Math.max(rightEdge, r.x2);
    const w = r.x2 - r.x1;
    const radius = b.lines.length > 1 ? Math.min(h / 2, 40 * u) : h / 2;
    pieces.push(popShape(id, 1, centre, roundedRectPath(-w / 2, -h / 2, w, h, radius), fill, enter, exit));
    // The clicked plate keeps an accent focus ring: it pops just after the press.
    if (room > 0) {
      const RING = 9 * u;
      pieces.push(popShape("focus", 1, centre, outlineRingPath(w + 2 * RING, h + 2 * RING, radius + RING, 5 * u), ctx.accent, span(ctx, 0.66, 0.9), exit));
    }
    const textX = (r.x1 + padX + (r.x2 - padX - room)) / 2;
    const textTop = centre.y - (b.lines.length > 1 ? inkHeight(b) : capOf(b)) / 2;
    const track = moveTrack(centre, { move: popOpaque(0), beat: enter }, { move: shrinkOpaque(), beat: exit });
    pieces.push(...lines(ctx, { id: `${id}:text`, z: 2, block: b, x: textX, align: "center", top: textTop, fill: ink, fromMs: enter.startMs, toMs: end(exit), track: () => track, origin: (rest) => originFor(centre, rest) }));
    if (room > 0) tip = pastLastLine(ctx, b, textX, textTop, 24);
  };
  if (has(action)) plate("pill", action, { x1: c.x - pillW / 2, y1: top, x2: c.x + pillW / 2, y2: top + pillH }, PILL.room, PILL.padX, ctx.panel, ctx.ink, pillIn, out(ctx, 0.36, 0.9));
  if (has(detail)) {
    const y1 = top + total - stripH;
    plate("strip", detail, { x1: c.x - stripW / 2, y1, x2: c.x + stripW / 2, y2: y1 + stripH }, detailRoom, STRIP.padX, ctx.ink, ctx.panel, has(action) ? stripIn : pillIn, out(ctx, 0.16, 0.7));
  }

  // The pointer pops in over the video right of every plate and slides in level with its tip, presses and
  // emits one ring, all before the hold. Level is what keeps it off the copy: the tip sits past the end of
  // the target's last line at that line's mid cap height, so every earlier line lies wholly above the
  // pointer's top (a line pitch up, less its descent) and the rest of the last line lies left of the tip;
  // the pointer's lower end clears the target plate's bottom by a few units, well above the strip under it.
  const appear = at(ctx, 0.28);
  const arrive = at(ctx, 0.58);
  const tap = at(ctx, 0.6);
  pieces.push(ripple({ id: "ring", z: 3, centre: tip, radius: 46 * u, width: 7 * u, colour: ctx.accent, beat: { startMs: at(ctx, 0.64), durMs: at(ctx, 1) - at(ctx, 0.64) }, fromScale: 0.3, opacity: 0.9, fadeFromMs: at(ctx, 0.64) }));
  pieces.push(pointer(ctx, { id: "cursor", z: 4, kind: "arrow", size: CURSOR, appearMs: appear, x: glide(appear, Math.max(tip.x + 150 * u, rightEdge + 40 * u), arrive, tip.x), y: still(appear, tip.y), presses: press(tap, at(ctx, 0.8) - tap), exit: pointerOut }));
  return result(ctx, pieces);
}

// ─── 2. Drag-to-reveal handle ──────────────────────────────────────────────

function dragToRevealHandle(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const PAD = { x: 56 * u, top: 52 * u, bottom: 50 * u };
  const HANDLE = 50 * u;
  const RAIL = 14 * u;
  const MAX_INNER = 700 * u;
  const action = block(ctx, ctx.action, ctx.title, 60, 42, MAX_INNER);
  const detail = block(ctx, ctx.detail, ctx.body, 32, 24, MAX_INNER);
  const inner = Math.min(MAX_INNER, Math.max(440 * u, action.width, detail.width));
  const W = inner + 2 * PAD.x;
  const actionH = has(action) ? inkHeight(action) + 0.22 * action.sizePx : 0;
  const detailH = has(detail) ? inkHeight(detail) + 0.22 * detail.sizePx : 0;
  // The instruction starts clear of the pointer resting on the handle.
  const DETAIL_GAP = 46 * u;
  const H = PAD.top + actionH + (has(action) ? 30 * u : 0) + HANDLE + (has(detail) ? DETAIL_GAP : 0) + detailH + PAD.bottom;
  const r: Rect = { x1: c.x - W / 2, y1: c.y - H / 2, x2: c.x + W / 2, y2: c.y + H / 2 };
  const actionTop = r.y1 + PAD.top;
  const railY = actionTop + actionH + (has(action) ? 30 * u : 0) + HANDLE / 2;
  const detailTop = railY + HANDLE / 2 + DETAIL_GAP;
  const rail: Rect = { x1: r.x1 + PAD.x, y1: railY - RAIL / 2, x2: r.x2 - PAD.x, y2: railY + RAIL / 2 };
  const hx0 = rail.x1 + HANDLE / 2;
  const hx1 = rail.x2 - HANDLE / 2;

  const pieces: Piece[] = [];
  const contentOut = out(ctx, 0, 0.36);
  pieces.push(card(ctx, { id: "card", r, radius: 36 * u, enter: span(ctx, 0, 0.3), exit: out(ctx, 0.42, 0.92), shadow: true }));

  // The rail wipes in from its start; it and its fill collapse back into the start on the way out.
  const railIn = span(ctx, 0.16, 0.34);
  const drag = span(ctx, 0.46, 0.8);
  const railPath = roundedRectPath(rail.x1, rail.y1, rail.x2 - rail.x1, RAIL, RAIL / 2);
  const collapse = (from: number): [number, number, Ease?][] => [[contentOut.startMs, from], [end(contentOut), rail.x1, "in"]];
  pieces.push({ id: "rail", kind: "shape", z: 1, fromMs: railIn.startMs, toMs: end(contentOut), track: { x: still(railIn.startMs, 0), y: still(railIn.startMs, 0) }, path: railPath, fill: { colour: neutralTrack(ctx.panel, ctx.ink, 0.12) }, clip: rectClip({ ...rail, y1: rail.y1 - 2 * u, y2: rail.y2 + 2 * u }, railIn.startMs, undefined, [[railIn.startMs, rail.x1], [end(railIn), rail.x2, "outQuint"], ...collapse(rail.x2)]) });
  // The fill: the whole rounded rail, cut exactly at the handle's centre.
  const follow = (from: number, to: number): [number, number, Ease?][] => [[drag.startMs, from], [end(drag), to, "inOut"]];
  pieces.push({ id: "rail:fill", kind: "shape", z: 2, fromMs: end(railIn), toMs: end(contentOut), track: { x: still(end(railIn), 0), y: still(end(railIn), 0) }, path: railPath, fill: { colour: ctx.accent }, clip: rectClip({ ...rail, y1: rail.y1 - 2 * u, y2: rail.y2 + 2 * u }, end(railIn), undefined, [...follow(hx0, hx1), ...collapse(hx1)]) });

  // The handle (with two grip bars) pops at the rail's start and travels with the pointer.
  const handleIn = span(ctx, 0.24, 0.36);
  const handleX: Frames = [[handleIn.startMs, hx0], ...follow(hx0, hx1)];
  const handleScale: Frames = [[handleIn.startMs, 0], [end(handleIn), 1, "outBack"], [contentOut.startMs, 1], [end(contentOut), 0, "in"]];
  const handleTrack: Track = { x: handleX, y: still(handleIn.startMs, railY), sx: handleScale, sy: handleScale };
  pieces.push({ id: "handle", kind: "shape", z: 3, fromMs: handleIn.startMs, toMs: end(contentOut), track: handleTrack, path: roundedRectPath(-HANDLE / 2, -HANDLE / 2, HANDLE, HANDLE, 14 * u), fill: { colour: ctx.accent } });
  pieces.push({ id: "handle:grip", kind: "shape", z: 4, fromMs: handleIn.startMs, toMs: end(contentOut), track: handleTrack, path: [...roundedRectPath(-9 * u, -10 * u, 5 * u, 20 * u, 2.5 * u), ...roundedRectPath(4 * u, -10 * u, 5 * u, 20 * u, 2.5 * u)], fill: { colour: ctx.onAccent } });

  // The action opens through a mask whose edge runs from the label's start to its end while the handle crosses the rail.
  if (has(action)) {
    const left = c.x - action.width / 2 - 0.12 * action.sizePx;
    const right = c.x + action.width / 2 + 0.2 * action.sizePx;
    const clip = rectClip({ x1: r.x1, y1: r.y1, x2: r.x2, y2: railY - HANDLE / 2 }, drag.startMs, undefined, follow(left, right));
    pieces.push(...leavingInTurn(lines(ctx, { id: "action", z: 5, block: action, x: c.x, align: "center", top: actionTop, fill: ctx.ink, fromMs: drag.startMs, toMs: end(contentOut), track: (rest) => ({ x: still(drag.startMs, rest.x), y: still(drag.startMs, rest.y) }), clip }), out(ctx, 0, 0.3)));
  }
  if (has(detail)) pieces.push(...fadingLines(ctx, [{ id: "detail", z: 5, block: detail, x: c.x, align: "center", top: detailTop, fill: ctx.muted }], span(ctx, 0.76, 0.98), contentOut));

  // Mirror for right-to-left copy (the drag then runs right to left); the pointer keeps its arrow, its tip on the handle.
  const laid = ctx.rtl ? mirrorPieces(pieces, c.x, ctx.input.measure) : pieces;
  const tipX = (hx: number) => (ctx.rtl ? 2 * c.x - hx : hx) + 2 * u;
  const tipY = railY + 6 * u;
  const appear = at(ctx, 0.26);
  const arrive = at(ctx, 0.4);
  const startX = tipX(hx0);
  const fromX = startX + (ctx.rtl ? -120 : 120) * u;
  laid.push(pointer(ctx, {
    id: "cursor",
    z: 6,
    kind: "arrow",
    size: 56,
    appearMs: appear,
    x: [[appear, fromX], [arrive, startX, "outQuint"], [drag.startMs, startX], [end(drag), tipX(hx1), "inOut"]],
    y: glide(appear, tipY + 90 * u, arrive, tipY),
    // Pressed through the drag, released at its end.
    presses: [[at(ctx, 0.42), 1], [drag.startMs, 0.86, "out"], [end(drag), 0.86], [at(ctx, 0.92), 1, "outBack"]],
    exit: contentOut,
  }));
  return result(ctx, laid);
}

// ─── 3. Hand tap target ────────────────────────────────────────────────────

function handTapTarget(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const R = 72 * u;
  const HAND = 112;
  const PAD = { x: 46 * u, y: 40 * u };
  const MAX_INNER = 660 * u;
  const action = block(ctx, ctx.action, ctx.title, 56, 40, MAX_INNER);
  const detail = block(ctx, ctx.detail, ctx.body, 32, 24, MAX_INNER);
  const GAP = has(action) && has(detail) ? 16 * u : 0;
  const actionH = has(action) ? inkHeight(action) + 0.22 * action.sizePx : 0;
  const detailH = has(detail) ? inkHeight(detail) + 0.22 * detail.sizePx : 0;
  const hasCard = has(action) || has(detail);
  const cardW = Math.max(action.width, detail.width, 300 * u) + 2 * PAD.x;
  const cardH = hasCard ? actionH + GAP + detailH + 2 * PAD.y : 0;
  // The hand's tip rests on the target's centre; the card starts clear below its wrist.
  const tipDrop = 6 * u;
  const CARD_GAP = tipDrop + HAND * u + 24 * u;
  const total = R + (hasCard ? CARD_GAP + cardH : R);
  const T: Pt = { x: c.x, y: c.y - total / 2 + R };

  const pieces: Piece[] = [];
  const targetIn = span(ctx, 0, 0.28);
  const markIn = span(ctx, 0.08, 0.34);
  const targetOut = out(ctx, 0.3, 0.86);
  pieces.push(popShape("target", 2, T, ellipsePath(0, 0, R, R), ctx.accent, targetIn, targetOut));
  pieces.push(popShape("target:ring", 3, T, ringPath(0, 0, 48 * u, 40 * u), ctx.panel, markIn, targetOut));
  pieces.push(popShape("target:dot", 3, T, ellipsePath(0, 0, 15 * u, 15 * u), ctx.panel, markIn, targetOut));

  if (hasCard) {
    const top = T.y + CARD_GAP;
    const r: Rect = { x1: c.x - cardW / 2, y1: top, x2: c.x + cardW / 2, y2: top + cardH };
    pieces.push(card(ctx, { id: "card", r, radius: 34 * u, enter: span(ctx, 0.12, 0.42), exit: out(ctx, 0.4, 0.9), shadow: false }));
    pieces.push(...fadingLines(ctx, [
      { id: "action", z: 1, block: action, x: c.x, align: "center", top: top + PAD.y, fill: ctx.ink },
      { id: "detail", z: 1, block: detail, x: c.x, align: "center", top: top + PAD.y + actionH + GAP, fill: ctx.muted },
    ], span(ctx, 0.28, 0.52), out(ctx, 0, 0.34)));
  }

  // Two ripples leave the disc's edge, behind everything: the outer one fades first, the second only once it has gone.
  const tap = at(ctx, 0.58);
  const ring = (id: string, startMs: number, endMs: number, fadeFromMs: number) => ripple({ id, z: 0, centre: T, radius: 128 * u, width: 8 * u, colour: ctx.accent, beat: { startMs, durMs: endMs - startMs }, fromScale: R / (128 * u), opacity: 1, fadeFromMs });
  const firstEnd = at(ctx, 0.84);
  pieces.push(ring("ripple:1", at(ctx, 0.6), firstEnd, at(ctx, 0.7)));
  pieces.push(ring("ripple:2", at(ctx, 0.68), at(ctx, 1), firstEnd));

  // The hand slides in from the right at the target's height, above the card: it never crosses the copy.
  const tip = { x: T.x, y: T.y + tipDrop };
  const appear = at(ctx, 0.26);
  const arrive = at(ctx, 0.56);
  pieces.push(pointer(ctx, { id: "hand", z: 4, kind: "hand", size: HAND, appearMs: appear, x: glide(appear, tip.x + 190 * u, arrive, tip.x), y: glide(appear, tip.y + 16 * u, arrive, tip.y), presses: press(tap, at(ctx, 0.78) - tap, 0.88), exit: out(ctx, 0, 0.36) }));
  return result(ctx, pieces);
}

// ─── 4. Double-click label ─────────────────────────────────────────────────

function doubleClickLabel(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const PAD = { x: 84 * u, top: 50 * u, bottom: 48 * u };
  const MAX_INNER = 700 * u;
  const action = block(ctx, ctx.action, ctx.title, 62, 44, MAX_INNER);
  const detail = block(ctx, ctx.detail, ctx.body, 34, 26, MAX_INNER);
  const inner = Math.max(action.width, detail.width, 320 * u);
  // Clear of the end caret's knob under the selection.
  const GAP = has(action) && has(detail) ? 40 * u : 0;
  const actionH = has(action) ? inkHeight(action) + 0.22 * action.sizePx : 0;
  const detailH = has(detail) ? inkHeight(detail) + 0.22 * detail.sizePx : 0;
  const W = inner + 2 * PAD.x;
  const H = PAD.top + actionH + GAP + detailH + PAD.bottom;
  const r: Rect = { x1: c.x - W / 2, y1: c.y - H / 2, x2: c.x + W / 2, y2: c.y + H / 2 };
  const actionTop = r.y1 + PAD.top;
  const detailTop = actionTop + actionH + GAP;
  const dir = ctx.rtl ? -1 : 1;

  const pieces: Piece[] = [];
  const contentOut = out(ctx, 0, 0.38);
  pieces.push(card(ctx, { id: "card", r, radius: 34 * u, enter: span(ctx, 0, 0.3), exit: out(ctx, 0.42, 0.92), shadow: true }));
  pieces.push(...fadingLines(ctx, [{ id: "action", z: 3, block: action, x: c.x, align: "center", top: actionTop, fill: ctx.ink }], span(ctx, 0.16, 0.42), out(ctx, 0, 0.34)));
  pieces.push(...fadingLines(ctx, [{ id: "detail", z: 3, block: detail, x: c.x, align: "center", top: detailTop, fill: ctx.muted }], span(ctx, 0.8, 1), out(ctx, 0, 0.3)));

  // The pointer arrives just past the action's last word (or the instruction's, or the card's centre) and pulses twice.
  const target = has(action) ? pastLastLine(ctx, action, c.x, actionTop, 34) : has(detail) ? pastLastLine(ctx, detail, c.x, detailTop, 28) : { x: c.x, y: c.y };
  const appear = at(ctx, 0.28);
  const arrive = at(ctx, 0.48);
  const pulse = 0.14;
  const p1 = 0.52;
  const p2 = p1 + pulse * 0.6;
  const pulseRing = (id: string, start: number, fadeFrom: number) => ripple({ id, z: 4, centre: target, radius: 34 * u, width: 6 * u, colour: ctx.accent, beat: span(ctx, start, start + pulse), fromScale: 0.3, opacity: 1, fadeFromMs: at(ctx, fadeFrom) });
  pieces.push(pulseRing("pulse:1", p1, p1 + pulse * 0.4));
  pieces.push(pulseRing("pulse:2", p2, p1 + pulse));
  pieces.push(pointer(ctx, {
    id: "cursor",
    z: 5,
    kind: "arrow",
    size: 58,
    appearMs: appear,
    x: glide(appear, target.x + 150 * u, arrive, target.x),
    y: glide(appear, target.y + 110 * u, arrive, target.y),
    presses: [...press(at(ctx, p1), at(ctx, p1 + 0.07) - at(ctx, p1)), ...press(at(ctx, p2), at(ctx, p2 + 0.08) - at(ctx, p2))],
    exit: contentOut,
  }));

  // The selection wipes behind each line in reading order; it closes back towards its start on the way out.
  if (has(action)) {
    const selection = mixColour(ctx.accent, ctx.panel, 0.7);
    const wipe = span(ctx, 0.7, 0.88);
    const count = action.lines.length;
    const rows = action.lines.map((line) => {
      const baseline = actionTop + line.baseline;
      return { x1: c.x - line.width / 2 - 14 * u, x2: c.x + line.width / 2 + 14 * u, y1: baseline - capOf(action) - 0.2 * action.sizePx, y2: baseline + 0.22 * action.sizePx };
    });
    rows.forEach((row, index) => {
      const beat: Beat = { startMs: wipe.startMs + (wipe.durMs * index) / count, durMs: wipe.durMs / count };
      const close: Beat = { startMs: contentOut.startMs + (contentOut.durMs * (count - 1 - index)) / count, durMs: contentOut.durMs / count };
      const from = dir === 1 ? row.x1 : row.x2;
      const edge: Frames = [[beat.startMs, from], [end(beat), dir === 1 ? row.x2 : row.x1, "inOut"], [close.startMs, dir === 1 ? row.x2 : row.x1], [end(close), from, "in"]];
      pieces.push({
        id: `selection:${index}`,
        kind: "shape",
        z: 2,
        fromMs: beat.startMs,
        toMs: end(close),
        track: { x: still(beat.startMs, 0), y: still(beat.startMs, 0) },
        path: roundedRectPath(row.x1, row.y1, row.x2 - row.x1, row.y2 - row.y1, 8 * u),
        fill: { colour: selection },
        clip: dir === 1 ? rectClip(row, beat.startMs, undefined, edge) : rectClip(row, beat.startMs, edge),
      });
    });
    // Caret handles at the selection's start (knob on top) and end (knob below).
    const first = rows[0]!;
    const last = rows[rows.length - 1]!;
    const caret = (id: string, x: number, y1: number, y2: number, knobY: number) => {
      const pivot = { x, y: (y1 + y2) / 2 };
      const knob = 9 * u;
      return popShape(id, 4, pivot, [...roundedRectPath(-2.5 * u, y1 - pivot.y, 5 * u, y2 - y1, 2.5 * u), ...ellipsePath(0, knobY - pivot.y, knob, knob)], ctx.accent, span(ctx, 0.84, 1), out(ctx, 0, 0.24));
    };
    pieces.push(caret("caret:start", dir === 1 ? first.x1 : first.x2, first.y1, first.y2, first.y1 - 6 * u));
    pieces.push(caret("caret:end", dir === 1 ? last.x2 : last.x1, last.y1, last.y2, last.y2 + 6 * u));
  }
  return result(ctx, pieces);
}

// ─── 5. Hover reveal action ────────────────────────────────────────────────

function hoverRevealAction(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const PAD = 40 * u;
  const BUTTON = { padX: 104 * u, padY: 34 * u };
  const MAX_W = 860 * u;
  const action = block(ctx, ctx.action, ctx.title, 56, 40, MAX_W - 2 * PAD - 2 * BUTTON.padX);
  const detail = block(ctx, ctx.detail, ctx.body, 32, 24, MAX_W - 2 * PAD - 24 * u);
  const buttonW = Math.max(360 * u, action.width + 2 * BUTTON.padX);
  const buttonH = has(action) ? plateHeight(action, BUTTON.padY) : 104 * u;
  const detailH = has(detail) ? inkHeight(detail) + 0.22 * detail.sizePx : 0;
  const GAP = has(detail) ? 28 * u : 0;
  const W = Math.max(buttonW, detail.width + 24 * u) + 2 * PAD;
  const H = PAD + buttonH + GAP + detailH + PAD * (has(detail) ? 0.9 : 1);
  const r: Rect = { x1: c.x - W / 2, y1: c.y - H / 2, x2: c.x + W / 2, y2: c.y + H / 2 };
  const b: Rect = { x1: c.x - buttonW / 2, y1: r.y1 + PAD, x2: c.x + buttonW / 2, y2: r.y1 + PAD + buttonH };
  const bc = { x: c.x, y: (b.y1 + b.y2) / 2 };
  const dir = ctx.rtl ? -1 : 1;

  const pieces: Piece[] = [];
  const textOut = out(ctx, 0, 0.2);
  const buttonOut = out(ctx, 0.14, 0.42);
  pieces.push(card(ctx, { id: "card", r, radius: 34 * u, enter: span(ctx, 0, 0.3), exit: out(ctx, 0.42, 0.92), shadow: true }));
  const buttonPath = roundedRectPath(-buttonW / 2, -buttonH / 2, buttonW, buttonH, action.lines.length > 1 ? Math.min(buttonH / 2, 40 * u) : buttonH / 2);
  const buttonTrack = (enter: Beat | null): Track => moveTrack(bc, enter ? { move: popOpaque(0), beat: enter } : null, { move: shrinkOpaque(), beat: buttonOut });
  const buttonIn = span(ctx, 0.14, 0.36);
  pieces.push({ id: "button", kind: "shape", z: 1, fromMs: buttonIn.startMs, toMs: end(buttonOut), track: buttonTrack(buttonIn), path: buttonPath, fill: { colour: neutralTrack(ctx.panel, ctx.ink, 0.08) } });

  // The hover fill grows from the side the pointer enters; the label turns to the contrast colour exactly where it has reached.
  const hover = span(ctx, 0.52, 0.86);
  const from = dir === 1 ? b.x1 : b.x2;
  const to = dir === 1 ? b.x2 : b.x1;
  const edge: Frames = [[hover.startMs, from], [end(hover), to, "outQuint"]];
  const box: Rect = { x1: b.x1 - 4 * u, y1: b.y1 - 4 * u, x2: b.x2 + 4 * u, y2: b.y2 + 4 * u };
  const filled: Clip = dir === 1 ? rectClip(box, hover.startMs, undefined, edge) : rectClip(box, hover.startMs, edge);
  const unfilled: Clip = dir === 1 ? rectClip(box, hover.startMs, edge) : rectClip(box, hover.startMs, undefined, edge);
  pieces.push({ id: "button:hover", kind: "shape", z: 2, fromMs: hover.startMs, toMs: end(buttonOut), track: buttonTrack(null), path: buttonPath, fill: { colour: ctx.accent }, clip: filled });
  if (has(action)) {
    const top = bc.y - (action.lines.length > 1 ? inkHeight(action) : capOf(action)) / 2;
    const labelIn = span(ctx, 0.26, 0.46);
    const label = (id: string, fill: string, clip: Clip, fromMs: number): TextPiece[] =>
      lines(ctx, { id, z: 3, block: action, x: c.x, align: "center", top, fill, fromMs, toMs: end(textOut), clip, track: (rest) => ({ x: still(fromMs, rest.x), y: still(fromMs, rest.y) }) });
    // The idle label's lines fade in (and out) in turn, their extents may meet; the lit copy is revealed by the fill's clip and fades out in turn.
    const turns = sequentialFades(labelIn, textOut, action.lines.length);
    const idle = label("action", ctx.ink, unfilled, labelIn.startMs).map((piece, index) => ({ ...piece, track: { ...piece.track, o: fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut) } }));
    pieces.push(...idle, ...leavingInTurn(label("action:hover", ctx.onAccent, filled, hover.startMs), textOut));
  }
  if (has(detail)) pieces.push(...fadingLines(ctx, [{ id: "detail", z: 3, block: detail, x: c.x, align: "center", top: b.y2 + GAP, fill: ctx.muted }], span(ctx, 0.78, 1), out(ctx, 0, 0.3)));

  // The pointer enters from the arrival side and rests inside the button's end, clear of the label.
  const size = 56;
  const tip = { x: dir === 1 ? b.x1 + 40 * u : b.x2 - 40 * u - arrowWidth(size * u), y: bc.y + 2 * u };
  const appear = at(ctx, 0.3);
  const arrive = at(ctx, 0.6);
  pieces.push(pointer(ctx, { id: "cursor", z: 4, kind: "arrow", size, appearMs: appear, x: glide(appear, tip.x - dir * 170 * u, arrive, tip.x), y: glide(appear, tip.y + 70 * u, arrive, tip.y), presses: [], exit: out(ctx, 0, 0.3) }));
  return result(ctx, pieces);
}

// ─── 6. Next-step icon ─────────────────────────────────────────────────────

function nextStepIcon(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const R = 84 * u;
  const RING = { outer: 64 * u, inner: 54 * u };
  const GAP_X = 28 * u;
  const END_PAD = 40 * u;
  const MAX_TEXT = 880 * u - (2 * R + GAP_X + END_PAD);
  const action = block(ctx, ctx.action, ctx.title, 52, 38, MAX_TEXT);
  const detail = block(ctx, ctx.detail, ctx.body, 32, 24, MAX_TEXT);
  const actionH = has(action) ? plateHeight(action, 28 * u) : 0;
  const detailH = has(detail) ? plateHeight(detail, 20 * u) : 0;
  const STACK_GAP = has(action) && has(detail) ? 12 * u : 0;
  const stackH = actionH + STACK_GAP + detailH;
  const textX = (cx: number) => cx + R + GAP_X;
  const stripEnd = (cx: number, b: TextBlock) => textX(cx) + b.width + END_PAD;
  // Centre the whole group (the disc and the longer strip) on the placement.
  const reach = Math.max(R, has(action) ? stripEnd(0, action) : 0, has(detail) ? stripEnd(0, detail) : 0);
  const cx = c.x - (reach - R) / 2;
  const disc = { x: cx, y: c.y };

  const pieces: Piece[] = [];
  const iconOut = out(ctx, 0.4, 0.95);
  pieces.push(popShape("disc", 3, disc, ellipsePath(0, 0, R, R), ctx.panel, span(ctx, 0, 0.24), iconOut));

  // The ring draws on clockwise from the top in twelve states; the last holds and leaves with the disc.
  const draw = span(ctx, 0.1, 0.5);
  const states = arcStates({ startMs: draw.startMs, durMs: draw.durMs, endMs: end(iconOut), ease: "inOut", maxStates: 12 });
  states.forEach((state, index) => {
    const last = index === states.length - 1;
    pieces.push({
      id: `ring:${index}`,
      kind: "shape",
      z: 4,
      fromMs: state.fromMs,
      toMs: last ? end(iconOut) : state.toMs,
      track: last ? moveTrack(disc, null, { move: shrinkOpaque(), beat: iconOut }) : { x: still(state.fromMs, disc.x), y: still(state.fromMs, disc.y) },
      path: last ? ringPath(0, 0, RING.outer, RING.inner) : capsuleArcPath(0, 0, RING.outer, RING.inner, 270, 270 + 360 * state.progress),
      fill: { colour: ctx.accent },
    });
  });

  // The arrow: its shaft extends from the left, then its head pops about the tip.
  const STROKE = 12 * u;
  const shaft: Rect = { x1: disc.x - 30 * u - STROKE, y1: disc.y - STROKE, x2: disc.x + 26 * u + STROKE, y2: disc.y + STROKE };
  const shaftIn = span(ctx, 0.4, 0.6);
  const shaftTrack = moveTrack(disc, null, { move: shrinkOpaque(), beat: iconOut });
  pieces.push({ id: "arrow", kind: "shape", z: 5, fromMs: shaftIn.startMs, toMs: end(iconOut), track: shaftTrack, path: capsulePath(-30 * u, 0, 22 * u, 0, STROKE), fill: { colour: ctx.accent }, clip: rectClip(shaft, shaftIn.startMs, undefined, [[shaftIn.startMs, shaft.x1], [end(shaftIn), shaft.x2, "outQuint"]]) });
  const tipPt = { x: disc.x + 28 * u, y: disc.y };
  // The head pops about its tip, then (from the intro's end, unchanged on screen) leaves with the disc about its centre.
  const headPath = [...capsulePath(0, 0, -22 * u, -22 * u, STROKE), ...capsulePath(0, 0, -22 * u, 22 * u, STROKE)];
  const headIn = span(ctx, 0.5, 0.7);
  pieces.push({ id: "arrow:head", kind: "shape", z: 5, fromMs: headIn.startMs, toMs: ctx.ph.introEnd, track: moveTrack(tipPt, { move: popOpaque(0), beat: headIn }, null), path: headPath, fill: { colour: ctx.accent } });
  pieces.push({ id: "arrow:head:rest", kind: "shape", z: 5, fromMs: ctx.ph.introEnd, toMs: end(iconOut), track: shaftTrack, origin: originFor(disc, tipPt), path: headPath, fill: { colour: ctx.accent } });

  // The strips extend out from under the disc, carrying their text (revealed by the same clip), and retract into it.
  let y = disc.y - stackH / 2;
  const strip = (id: string, b: TextBlock, h: number, fill: string, ink: string, enter: Beat, exit: Beat) => {
    const r: Rect = { x1: cx, y1: y, x2: stripEnd(cx, b), y2: y + h };
    y += h + STACK_GAP;
    const clip = rectClip({ ...r, y1: r.y1 - 2 * u, y2: r.y2 + 2 * u }, enter.startMs, undefined, [[enter.startMs, r.x1], [end(enter), r.x2 + 2 * u, "outQuint"], [exit.startMs, r.x2 + 2 * u], [end(exit), r.x1, "in"]]);
    const radius = b.lines.length > 1 ? Math.min(h / 2, 32 * u) : h / 2;
    pieces.push({ id, kind: "shape", z: 1, fromMs: enter.startMs, toMs: end(exit), track: { x: still(enter.startMs, 0), y: still(enter.startMs, 0) }, path: roundedRectPath(r.x1, r.y1, r.x2 - r.x1, h, radius), fill: { colour: fill }, clip });
    const top = r.y1 + (h - (b.lines.length > 1 ? inkHeight(b) : capOf(b))) / 2;
    pieces.push(...lines(ctx, { id: `${id}:text`, z: 2, block: b, x: textX(cx), align: "left", top, fill: ink, fromMs: enter.startMs, toMs: end(exit), track: (rest) => ({ x: still(enter.startMs, rest.x), y: still(enter.startMs, rest.y) }), clip }));
  };
  if (has(action)) strip("action", action, actionH, ctx.accent, ctx.onAccent, span(ctx, 0.5, 0.82), out(ctx, 0.08, 0.48));
  if (has(detail)) strip("detail", detail, detailH, neutralTrack(ctx.panel, ctx.ink, 0.06), ctx.ink, span(ctx, 0.64, 0.96), out(ctx, 0, 0.4));

  return result(ctx, ctx.rtl ? mirrorPieces(pieces, c.x, ctx.input.measure) : pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (ctx: Ctx) => GraphicBuildResult>> = {
  "cursor-action-click-ripple-pointer": clickRipplePointer,
  "cursor-action-drag-to-reveal-handle": dragToRevealHandle,
  "cursor-action-hand-tap-target": handTapTarget,
  "cursor-action-double-click-label": doubleClickLabel,
  "cursor-action-hover-reveal-action": hoverRevealAction,
  "cursor-action-next-step-icon": nextStepIcon,
};

export const cursorActionProgram: GraphicProgram = {
  family: "cursor-action",
  build: (input) => (VARIANTS[input.variant] ?? clickRipplePointer)(context(input)),
};
