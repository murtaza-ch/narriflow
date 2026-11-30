import { type Clip, type Ease, ellipsePath, type Frames, type PathCmd, type Piece, roundedRectPath, type ShapePiece, type TextPiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  avatar,
  type Beat,
  blockTextPiece,
  contrastText,
  fade,
  fadeFrames,
  type GraphicFace,
  graphicFace,
  icon,
  inTurn,
  introSpan,
  layeredTracks,
  mirrorPieces,
  mixColour,
  type Move,
  moveTrack,
  mutedText,
  outroSpan,
  type Phases,
  phases,
  popOpaque,
  restBox,
  sequentialFades,
  shrinkOpaque,
  softShadow,
  type TextBlock,
  textBlock,
} from "../kit";

/**
 * identity-label: a named speaker with a role and an extra label, as a lower third or name tag
 * beside a portrait circle (families.md §19). Eleven layouts, one program:
 *
 * - `selected-speaker`: an editor's selection band wipes behind the name on a card, its corner
 *   handles pop, role and tag follow; the portrait sits apart on the left.
 * - `profile-tab-name`: a tab carrying the tag extends from beside the portrait, the identity
 *   panel opens down from it, name and role slide in.
 * - `chevron-speaker`: a chevron-ended ribbon slides out from behind the portrait; role and tag
 *   open on a smaller accent strip under it; two chevrons trail the tip.
 * - `split-label-identity`: the name block slides in from the left and the role block from the
 *   right until they meet at a slanted split; portrait and tag settle at the join's side.
 * - `marker-name-patch`: a hand-drawn patch wipes behind name, role and tag, its offset outline
 *   draws after it, a tick lands on the corner; the portrait slides into its own compartment.
 * - `sticky-note-identity`: an offset backing appears, a note with a folded corner drops onto it,
 *   name and role reveal downwards; the portrait disc stands beside it.
 * - `three-strip-identity`: name, role and tag strips enter from alternating sides, then the
 *   portrait settles in the column beside them.
 * - `icon-rail-identity`: the portrait compartment opens, the identity card grows out of it, a
 *   vertical rail draws down and each line wipes down in turn.
 * - `outline-shelf-identity`: a solid shelf grows from its centre, an open outline draws above it,
 *   the name and role appear; the portrait sits in the outline's top gap and the tag under the shelf.
 * - `guest-browser-badge`: a browser-style title strip (the tag) opens, the badge body unrolls under
 *   it, the portrait and the name and role arrive inside.
 * - `episode-guest-capsule`: a low capsule extends from the portrait; name, role and a tag chip
 *   reveal on its right.
 *
 * The portrait is the `avatar` image slot (an uploaded image fills the circle, ticket 10; with
 * none it draws the initials of the name). It takes the graphic's top z values; nothing is drawn on
 * it, and text and markers stay beside or below it. Every layout is drawn left to right and
 * reflected (`mirrorPieces`) when the name reads right to left.
 *
 * Stacking (kit/stacking.ts): at most one plate per layout casts a shadow; every other plate is
 * revealed by a clip, a slide or an opaque scale, so it is never partly transparent; text fades only
 * on an opaque plate that contains it, and neighbouring lines fade in turn (`inTurn`).
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1); every layout stays
 * within 840u × 320u.
 */

type Pt = { readonly x: number; readonly y: number };
type Rect = { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number };

const TIMING = { introMs: 640, outroMs: 320 } as const;
const MAX_WIDTH = 840;
const Z = { outline: 0, back: 1, plate: 2, plate2: 3, inner: 4, mark: 5, text: 10, ring: 23, avatar: 24 } as const;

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
  readonly name: string;
  readonly role: string;
  readonly tag: string;
}

function context(input: GraphicBuildInput): Ctx {
  const panel = input.colours.panel!;
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  const body = input.fonts.body ?? "Inter";
  return {
    input,
    u: input.u,
    ph: phases(input.fromMs, input.toMs, TIMING),
    c: input.centerPx,
    panel,
    ink,
    accent,
    onAccent: contrastText(accent),
    muted: mutedText(ink, panel, 0.4),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(body),
    bodyBold: graphicFace(body, "bold"),
    name: input.fields.name?.text ?? "",
    role: input.fields.role?.text ?? "",
    tag: input.fields.tag?.text ?? "",
  };
}

// ——— Shared pieces ———

const span = (ctx: Ctx, start: number, end: number): Beat => introSpan(ctx.ph, start, Math.min(1, end));
/** Outro shares, all done by 94% of the outro: a scaled-down piece is gone, not a speck, at the last frame. */
const out = (ctx: Ctx, start: number, end: number): Beat => outroSpan(ctx.ph, start * 0.94, Math.min(1, end) * 0.94);
const endOf = (beat: Beat) => beat.startMs + beat.durMs;

function nameBlock(ctx: Ctx, maxWidth: number, size = 46, min = 30): TextBlock {
  return textBlock({ text: ctx.name, font: ctx.title, sizePx: size * ctx.u, minSizePx: min * ctx.u, maxWidth: Math.max(maxWidth, 40 * ctx.u) }, ctx.input.measure);
}
function roleBlock(ctx: Ctx, maxWidth: number, size = 30, min = 22): TextBlock {
  return textBlock({ text: ctx.role, font: ctx.body, sizePx: size * ctx.u, minSizePx: min * ctx.u, maxWidth: Math.max(maxWidth, 40 * ctx.u) }, ctx.input.measure);
}
function tagBlock(ctx: Ctx, maxWidth: number, size = 22, min = 17): TextBlock {
  return textBlock({ text: ctx.tag, font: ctx.bodyBold, sizePx: size * ctx.u, minSizePx: min * ctx.u, maxWidth: Math.max(maxWidth, 40 * ctx.u), letterSpacingEm: 0.02 }, ctx.input.measure);
}

const has = (block: TextBlock) => block.lines.length > 0;
/** Cap top to last baseline, px: the visible height a row reserves. */
const rowHeight = (block: TextBlock) => (has(block) ? block.lines[block.lines.length - 1]!.baseline : 0);
const capOf = (block: TextBlock) => block.font.capHeight * block.sizePx;

/** Cap tops of the present rows stacked from 0 with `gap` before each row after the first, and the stack's height. */
function stack(rows: readonly { readonly block: TextBlock; readonly gap: number }[]): { tops: number[]; height: number } {
  let y = 0;
  let any = false;
  const tops = rows.map((row) => {
    if (!has(row.block)) return y;
    if (any) y += row.gap;
    const top = y;
    y += rowHeight(row.block);
    any = true;
    return top;
  });
  return { tops, height: y };
}

/** A track that holds still at `p`. */
const still = (ctx: Ctx, p: Pt): Track => ({ x: [[ctx.input.fromMs, p.x]], y: [[ctx.input.fromMs, p.y]] });
/** A still track at the canvas origin, for a shape drawn in canvas px. */
const atOrigin = (ctx: Ctx): Track => still(ctx, { x: 0, y: 0 });
const staticClip = (ctx: Ctx, r: Rect): Clip => ({ x1: [[ctx.input.fromMs, r.x1]], y1: [[ctx.input.fromMs, r.y1]], x2: [[ctx.input.fromMs, r.x2]], y2: [[ctx.input.fromMs, r.y2]] });

/** Moves in from an offset at full opacity (the fade is set separately, `inTurn`). */
const glide = (dx: number, dy: number): Move => ({ pose: { dx, dy, opacity: 1 }, ease: "outQuint", fadeShare: 1 });

type Edge = "left" | "right" | "top" | "bottom" | "centre";

/**
 * A clip that reveals `r` growing out of its `from` edge (or its vertical centre line) over `enter`
 * and, with `exit`, retreats into that edge again (`through`: leaves through the far edge). `pad`
 * opens the clip past the plate on every side once it is in, room for a shadow.
 */
function sweep(r: Rect, from: Edge, enter: Beat, exit: Beat | null, options: { pad?: number; through?: boolean; ease?: Ease } = {}): Clip {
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
    const xs = exit.startMs;
    const xe = endOf(exit);
    const far = from === "left" || from === "top" ? a2 : a1;
    const to = options.through && from !== "centre" ? far : start;
    lo.push([xs, a1 - pad], [xe, to, "in"]);
    hi.push([xs, a2 + pad], [xe, to, "in"]);
  }
  const fixed1: Frames = [[s, b1 - pad]];
  const fixed2: Frames = [[s, b2 + pad]];
  return horizontal ? { x1: lo, x2: hi, y1: fixed1, y2: fixed2 } : { x1: fixed1, x2: fixed2, y1: lo, y2: hi };
}

/** Absolute x offset frames: `dx` → 0 over `enter`, and 0 → `dx` over `exit`. */
function offsetFrames(rest: number, dx: number, enter: Beat, exit: Beat | null): Frames {
  const frames: [number, number, Ease?][] = [[enter.startMs, rest + dx], [endOf(enter), rest, "outQuint"]];
  if (exit) frames.push([exit.startMs, rest], [endOf(exit), rest + dx, "in"]);
  return frames;
}

interface TextSpec {
  readonly id: string;
  readonly block: TextBlock;
  /** The row's start edge (left, before any reflection), or the centre line for `center`. */
  readonly x: number;
  readonly top: number;
  readonly fill: string;
  readonly align?: "start" | "center";
}

/** One text piece per line of `spec`, its pivot at the line's anchor, moved by `geometry(rest)`. */
function textPieces(ctx: Ctx, spec: TextSpec, geometry: (rest: Pt) => Track, extra: { clip?: Clip; z?: number; fromMs?: number; toMs?: number } = {}): TextPiece[] {
  return spec.block.lines.map((line, index) => {
    const rest = { x: spec.x, y: spec.top + line.baseline };
    return {
      ...blockTextPiece(spec.block, {
        id: index === 0 ? spec.id : `${spec.id}:${index}`,
        z: extra.z ?? Z.text,
        fromMs: extra.fromMs ?? ctx.input.fromMs,
        toMs: extra.toMs ?? ctx.input.toMs,
        text: line.text,
        fill: spec.fill,
        anchor: spec.align === "center" ? "baseline-center" : "baseline-left",
        track: geometry(rest),
        language: ctx.input.language,
      }),
      ...(extra.clip ? { clip: extra.clip } : {}),
    };
  });
}

/** Rows that glide in by (dx, dy) over `enter` and fade in reading order over `fadeIn`, out in reverse over `fadeOut`. */
function fadingRows(ctx: Ctx, specs: readonly (TextSpec & { readonly clip?: Clip; readonly dx?: number; readonly dy?: number })[], fadeIn: Beat, fadeOut: Beat): TextPiece[] {
  const pieces = specs.flatMap((spec) =>
    textPieces(ctx, spec, (rest) => moveTrack(rest, spec.dx || spec.dy ? { move: glide(spec.dx ?? 0, spec.dy ?? 0), beat: fadeIn } : null, null), {
      ...(spec.clip ? { clip: spec.clip } : {}),
      toMs: endOf(fadeOut),
    }),
  );
  return inTurn(pieces, fadeIn, fadeOut);
}

interface PortraitOptions {
  readonly x: number;
  readonly y: number;
  readonly d: number;
  readonly enter: Beat;
  readonly exit: Beat;
  /** A ring of this colour and width under the disc, for a portrait that overlaps a plate. */
  readonly ring?: { readonly colour: string; readonly width: number };
  readonly fill?: string;
  readonly ink?: string;
}

/** The portrait slot, popping in and out at full opacity; its initials fade on the opaque disc. */
function portraitPop(ctx: Ctx, options: PortraitOptions): Piece[] {
  const geometry = moveTrack({ x: options.x, y: options.y }, { move: popOpaque(0), beat: options.enter }, { move: shrinkOpaque(), beat: options.exit });
  const inkTrack: Track = {
    ...geometry,
    o: fadeFrames({ startMs: options.enter.startMs + options.enter.durMs * 0.45, durMs: options.enter.durMs * 0.45 }, { startMs: options.exit.startMs, durMs: options.exit.durMs * 0.35 }),
  };
  return portraitPieces(ctx, options, geometry, inkTrack);
}

function portraitPieces(ctx: Ctx, options: PortraitOptions, track: Track, inkTrack: Track): Piece[] {
  const fromMs = options.enter.startMs;
  const toMs = endOf(options.exit);
  const pieces: Piece[] = [];
  if (options.ring) {
    const r = options.d / 2 + options.ring.width;
    pieces.push({ id: "avatar:ring", kind: "shape", z: Z.ring, fromMs, toMs, track, path: ellipsePath(0, 0, r, r), fill: { colour: options.ring.colour } });
  }
  const fill = options.fill ?? ctx.accent;
  pieces.push(...avatar({
    id: "avatar",
    z: Z.avatar,
    fromMs,
    toMs,
    x: options.x,
    y: options.y,
    diameter: options.d,
    name: ctx.name,
    slot: "avatar",
    image: ctx.input.images.avatar ?? null,
    fill,
    ink: options.ink ?? contrastText(fill),
    font: ctx.title,
    track,
    inkTrack,
    language: ctx.input.language,
  }, ctx.input.measure).pieces);
  return pieces;
}

function shape(ctx: Ctx, id: string, z: number, path: PathCmd[], fill: string, extra: Partial<ShapePiece> = {}): ShapePiece {
  return { id, kind: "shape", z, fromMs: ctx.input.fromMs, toMs: ctx.input.toMs, track: atOrigin(ctx), path, fill: { colour: fill }, ...extra };
}

const rectPath = (r: Rect, radius: number | [number, number, number, number]) => roundedRectPath(r.x1, r.y1, r.x2 - r.x1, r.y2 - r.y1, radius);
const polygon = (points: readonly (readonly [number, number])[]): PathCmd[] => [["M", points[0]![0], points[0]![1]], ...points.slice(1).map(([x, y]): PathCmd => ["L", x, y]), ["Z"]];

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

/**
 * A plate revealed by `sweep`, as up to three pieces in turn: clipped while it opens, unclipped while
 * it holds (so it is an opaque cover for the text on it and over its own shadow, kit/stacking.ts),
 * clipped again while it closes. Same z and drawing; their windows abut, so one is live at a time.
 */
function swept(piece: ShapePiece, clip: (enter: Beat, exit: Beat | null) => Clip, enter: Beat, exit: Beat): ShapePiece[] {
  const reveal = clip(enter, exit);
  const parts: ShapePiece[] = [{ ...piece, id: `${piece.id}:open`, fromMs: enter.startMs, toMs: endOf(enter), clip: reveal }];
  if (exit.startMs > endOf(enter)) parts.push({ ...piece, fromMs: endOf(enter), toMs: exit.startMs });
  parts.push({ ...piece, id: `${piece.id}:close`, fromMs: Math.max(exit.startMs, endOf(enter)), toMs: endOf(exit), clip: reveal });
  return parts;
}

/**
 * A shadowed plate (at most two blurred pieces per graphic): clipped while it opens, then one
 * unclipped piece that holds and, on `exit`, squashes along `axis` into `pivot` (canvas px; its
 * content has already left).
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

function finish(ctx: Ctx, pieces: Piece[], blocks: readonly TextBlock[]): GraphicBuildResult {
  const rtl = blocks.find(has)?.direction === "rtl";
  const placed = rtl ? mirrorPieces(pieces, ctx.c.x, ctx.input.measure) : pieces;
  return { pieces: placed, box: restBox(placed, ctx.input.measure, ctx.ph, ctx.c) };
}

const centredTop = (block: TextBlock, centreY: number) => centreY - capOf(block) / 2;

// ——— 1. Selected speaker ———

function selectedSpeaker(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const D = 150 * u;
  const GAP = 26 * u;
  const PX = 36 * u;
  const PT = 34 * u;
  const PB = 36 * u;
  const BAND = 14 * u;
  // The portrait's ring paints past its circle on the outer side.
  const RING = 6 * u;
  const innerMax = MAX_WIDTH * u - RING - D - GAP - 2 * PX;
  const name = nameBlock(ctx, innerMax - 2 * BAND);
  const role = roleBlock(ctx, innerMax);
  const tag = tagBlock(ctx, innerMax);
  const bandAbove = 0.3 * name.sizePx;
  const bandBelow = 0.34 * name.sizePx;
  const band = has(name) ? { w: name.width + 2 * BAND, h: capOf(name) + bandAbove + bandBelow } : { w: 0, h: 0 };
  const bandRow = { ...name, lines: name.lines.length ? [{ ...name.lines[0]!, baseline: band.h }] : [] } as TextBlock;
  const rows = stack([{ block: bandRow, gap: 0 }, { block: role, gap: 24 * u }, { block: tag, gap: 20 * u }]);
  const innerW = Math.max(260 * u, band.w, role.width, tag.width);
  const cardW = innerW + 2 * PX;
  const cardH = PT + rows.height + PB;
  const W = RING + D + GAP + cardW;
  const left = c.x - W / 2;
  const card: Rect = { x1: left + RING + D + GAP, y1: c.y - cardH / 2, x2: left + W, y2: c.y + cardH / 2 };
  const innerL = card.x1 + PX;
  const top = card.y1 + PT;

  const pieces: Piece[] = [];
  const cardIn = span(ctx, 0.1, 0.52);
  const cardOut = out(ctx, 0.36, 0.72);
  pieces.push(...sweptShadowed(shape(ctx, "card", Z.plate, rectPath(card, 18 * u), ctx.panel, { shadows: [softShadow(u, 0.2)] }), (a, b) => sweep(card, "left", a, b, { pad: 110 * u }), cardIn, cardOut, { x: card.x1, y: c.y }, "x"));

  if (has(name)) {
    const bandRect: Rect = { x1: innerL, y1: top + rows.tops[0]!, x2: innerL + band.w, y2: top + rows.tops[0]! + band.h };
    const bandIn = span(ctx, 0.34, 0.64);
    const bandOut = out(ctx, 0.14, 0.42);
    pieces.push(...swept(shape(ctx, "band", Z.plate2, rectPath(bandRect, 6 * u), ctx.accent), (a, b) => sweep(bandRect, "left", a, b, { pad: u }), bandIn, bandOut));
    const handle = 13 * u;
    const corners: Pt[] = [{ x: bandRect.x1, y: bandRect.y1 }, { x: bandRect.x2, y: bandRect.y1 }, { x: bandRect.x2, y: bandRect.y2 }, { x: bandRect.x1, y: bandRect.y2 }];
    corners.forEach((corner, index) => {
      pieces.push(popShape(`handle:${index}`, Z.mark, corner, roundedRectPath(-handle / 2, -handle / 2, handle, handle, 2 * u), ctx.panel, span(ctx, 0.64 + 0.07 * index, 0.86 + 0.05 * index), out(ctx, 0, 0.26), {
        stroke: { widthPx: 3 * u, colour: ctx.accent },
      }));
    });
  }

  pieces.push(...fadingRows(ctx, [
    { id: "name", block: name, x: innerL + BAND, top: top + rows.tops[0]! + bandAbove, fill: ctx.onAccent, dx: -14 * u },
    { id: "role", block: role, x: innerL, top: top + rows.tops[1]!, fill: ctx.ink, dx: -14 * u },
    { id: "tag", block: tag, x: innerL, top: top + rows.tops[2]!, fill: ctx.muted, dx: -14 * u },
  ], span(ctx, 0.56, 0.98), out(ctx, 0, 0.36)));

  pieces.push(...portraitPop(ctx, { x: left + RING + D / 2, y: c.y, d: D, enter: span(ctx, 0, 0.42), exit: out(ctx, 0.62, 1), ring: { colour: ctx.panel, width: RING } }));
  return finish(ctx, pieces, [name, role, tag]);
}

// ——— 2. Profile tab name ———

function profileTabName(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const D = 140 * u;
  const GAP = 22 * u;
  const TAB_H = 48 * u;
  const TAB_PX = 20 * u;
  const PX = 36 * u;
  const PT = 30 * u;
  const PB = 32 * u;
  const R = 20 * u;
  const RING = 6 * u;
  const panelMax = MAX_WIDTH * u - RING - D - GAP;
  const tag = tagBlock(ctx, panelMax - 60 * u - 2 * TAB_PX);
  const name = nameBlock(ctx, panelMax - 2 * PX);
  const role = roleBlock(ctx, panelMax - 2 * PX, 28, 22);
  const tabW = has(tag) ? tag.width + 2 * TAB_PX : 0;
  const tabH = has(tag) ? TAB_H : 0;
  const rows = stack([{ block: name, gap: 0 }, { block: role, gap: 18 * u }]);
  const panelW = Math.max(300 * u, tabW + 60 * u, 2 * PX + Math.max(name.width, role.width));
  const panelH = PT + rows.height + PB;
  const W = RING + D + GAP + panelW;
  const left = c.x - W / 2;
  const top = c.y - (tabH + panelH) / 2;
  const panelRect: Rect = { x1: left + RING + D + GAP, y1: top + tabH, x2: left + W, y2: top + tabH + panelH };
  const tabRect: Rect = { x1: panelRect.x1, y1: top, x2: panelRect.x1 + tabW, y2: panelRect.y1 };

  const pieces: Piece[] = [];
  const panelIn = span(ctx, 0.28, 0.62);
  const panelOut = out(ctx, 0.36, 0.7);
  pieces.push(...sweptShadowed(shape(ctx, "panel", Z.plate, rectPath(panelRect, [has(tag) ? 0 : R, R, R, R]), ctx.panel, { shadows: [softShadow(u, 0.2)] }), (a, b) => sweep(panelRect, "top", a, b, { pad: 110 * u }), panelIn, panelOut, { x: panelRect.x1, y: panelRect.y1 }, "y"));
  if (has(tag)) {
    const tabIn = span(ctx, 0.1, 0.4);
    const tabOut = out(ctx, 0.56, 0.9);
    pieces.push(...swept(shape(ctx, "tab", Z.plate2, rectPath(tabRect, [14 * u, 14 * u, 0, 0]), ctx.accent), (a, b) => sweep(tabRect, "left", a, b, { pad: u }), tabIn, tabOut));
  }
  const textX = panelRect.x1 + PX;
  const rowTop = panelRect.y1 + PT;
  const clip = staticClip(ctx, panelRect);
  pieces.push(...fadingRows(ctx, [
    { id: "tag", block: tag, x: tabRect.x1 + TAB_PX, top: centredTop(tag, (tabRect.y1 + tabRect.y2) / 2), fill: ctx.onAccent, clip: staticClip(ctx, tabRect), dx: -10 * u },
    { id: "name", block: name, x: textX, top: rowTop + rows.tops[0]!, fill: ctx.ink, clip, dx: -22 * u },
    { id: "role", block: role, x: textX, top: rowTop + rows.tops[1]!, fill: ctx.muted, clip, dx: -22 * u },
  ], span(ctx, 0.62, 1), out(ctx, 0, 0.34)));

  pieces.push(...portraitPop(ctx, { x: left + RING + D / 2, y: (panelRect.y1 + panelRect.y2) / 2, d: D, enter: span(ctx, 0, 0.4), exit: out(ctx, 0.62, 1), ring: { colour: ctx.panel, width: RING } }));
  return finish(ctx, pieces, [name, role, tag]);
}

// ——— 3. Chevron speaker ———

/** A thick ">" `height` tall and `thick` wide at each arm, centred on (0, 0). */
function chevronPath(height: number, thick: number, reach: number): PathCmd[] {
  const w = thick + reach;
  return polygon([[-w / 2, -height / 2], [-w / 2 + thick, -height / 2], [w / 2, 0], [-w / 2 + thick, height / 2], [-w / 2, height / 2], [-w / 2 + reach, 0]]);
}

function chevronSpeaker(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const D = 150 * u;
  const RING = 8 * u;
  const RH = 88 * u;
  const TIP = 34 * u;
  const SH = 54 * u;
  const STIP = 22 * u;
  const MARK = { h: 44 * u, thick: 12 * u, reach: 18 * u, gap: 10 * u, lead: 18 * u };
  const markW = MARK.thick + MARK.reach;
  const avatarX = RING + D / 2;
  const textX = RING + D + 26 * u;
  const name = nameBlock(ctx, MAX_WIDTH * u - textX - 30 * u - TIP - MARK.lead - 2 * markW - MARK.gap);
  const tag = tagBlock(ctx, 200 * u);
  const stripX1 = textX - 18 * u;
  const tagPart = has(tag) ? 34 * u + tag.width : 0;
  const role = roleBlock(ctx, MAX_WIDTH * u - textX - tagPart - 20 * u - STIP, 28, 22);
  const ribbonBase = textX + Math.max(name.width, 120 * u) + 30 * u;
  const ribbonTip = ribbonBase + TIP;
  const marksEnd = ribbonTip + MARK.lead + 2 * markW + MARK.gap;
  const strip = has(role) || has(tag);
  const roleEnd = textX + role.width;
  const dividerX = has(role) ? roleEnd + 16 * u : textX - 18 * u;
  const tagX = has(role) ? dividerX + 18 * u : textX;
  const stripBase = (has(tag) ? tagX + tag.width : roleEnd) + 20 * u;
  const stripTip = stripBase + STIP;
  const W = Math.max(marksEnd, strip ? stripTip : 0);
  const o = c.x - W / 2;
  const stackH = RH + (strip ? SH : 0);
  const rTop = c.y - stackH / 2;
  const rMid = rTop + RH / 2;
  const sTop = rTop + RH;
  const sMid = sTop + SH / 2;

  const pieces: Piece[] = [];
  const ribbonRect: Rect = { x1: o + avatarX, y1: rTop, x2: o + ribbonTip, y2: rTop + RH };
  const ribbonIn = span(ctx, 0.16, 0.56);
  const ribbonOut = out(ctx, 0.3, 0.76);
  pieces.push(...swept(shape(ctx, "ribbon", Z.plate, polygon([[ribbonRect.x1, rTop], [o + ribbonBase, rTop], [o + ribbonTip, rMid], [o + ribbonBase, rTop + RH], [ribbonRect.x1, rTop + RH]]), ctx.panel), (a, b) => sweep(ribbonRect, "left", a, b, { pad: u }), ribbonIn, ribbonOut));

  const stripRect: Rect = { x1: o + stripX1, y1: sTop, x2: o + stripTip, y2: sTop + SH };
  if (strip) {
    const stripIn = span(ctx, 0.34, 0.68);
    const stripOut = out(ctx, 0.18, 0.56);
    const reveal = (a: Beat, b: Beat | null) => sweep(stripRect, "left", a, b, { pad: u });
    pieces.push(...swept(shape(ctx, "strip", Z.plate2, polygon([[stripRect.x1, sTop], [o + stripBase, sTop], [o + stripTip, sMid], [o + stripBase, sTop + SH], [stripRect.x1, sTop + SH]]), ctx.accent), reveal, stripIn, stripOut));
    if (has(role) && has(tag)) {
      pieces.push(...swept(shape(ctx, "divider", Z.inner, rectPath({ x1: o + dividerX, y1: sMid - 13 * u, x2: o + dividerX + 2 * u, y2: sMid + 13 * u }, u), mixColour(ctx.onAccent, ctx.accent, 0.45)), reveal, stripIn, stripOut));
    }
  }

  const ribbonClip = staticClip(ctx, ribbonRect);
  const stripClip = staticClip(ctx, stripRect);
  pieces.push(...fadingRows(ctx, [
    { id: "name", block: name, x: o + textX, top: centredTop(name, rMid), fill: ctx.ink, clip: ribbonClip, dx: -24 * u },
    { id: "role", block: role, x: o + textX, top: centredTop(role, sMid), fill: ctx.onAccent, clip: stripClip, dx: -18 * u },
    { id: "tag", block: tag, x: o + tagX, top: centredTop(tag, sMid), fill: ctx.onAccent, clip: stripClip, dx: -18 * u },
  ], span(ctx, 0.46, 0.94), out(ctx, 0, 0.3)));

  for (let index = 0; index < 2; index++) {
    // One after the other (the second slides through where the first fades in); the outer one leaves first.
    const enter = span(ctx, 0.7 + 0.12 * index, 0.88 + 0.12 * index);
    const exit = out(ctx, 0.16 * (1 - index), 0.16 + 0.16 * (1 - index));
    const centre = { x: o + ribbonTip + MARK.lead + markW / 2 + index * (markW + MARK.gap), y: rMid };
    pieces.push({
      id: `chevron:${index}`,
      kind: "shape",
      z: Z.mark,
      fromMs: enter.startMs,
      toMs: endOf(exit),
      track: moveTrack(centre, { move: { pose: { dx: -22 * u }, ease: "outQuint", fadeShare: 0.6 }, beat: enter }, { move: { pose: { dx: 22 * u }, ease: "in", fadeShare: 1 }, beat: exit }),
      path: chevronPath(MARK.h, MARK.thick, MARK.reach),
      fill: { colour: ctx.accent },
    });
  }

  pieces.push(...portraitPop(ctx, { x: o + avatarX, y: c.y, d: D, enter: span(ctx, 0, 0.38), exit: out(ctx, 0.5, 1), ring: { colour: ctx.panel, width: RING } }));
  return finish(ctx, pieces, [name, role, tag]);
}

// ——— 4. Split label identity ———

function splitLabelIdentity(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const D = 132 * u;
  const SL = 22 * u;
  const UH = 84 * u;
  const LH = 58 * u;
  const PADU = 30 * u;
  const PADL = 24 * u;
  const OFF = 44 * u;
  const CHIP = { h: 40 * u, px: 16 * u, gap: 10 * u };
  const TICK = { w: 10 * u, h: 40 * u, step: 18 * u, lead: 16 * u };
  const ticksW = TICK.lead + 2 * TICK.step + TICK.w + SL * 0.4;
  const L = D + 24 * u;
  const tag = tagBlock(ctx, 220 * u, 20, 16);
  const chipW = has(tag) ? tag.width + 2 * CHIP.px : 0;
  // A chip wider than the portrait reaches out to its start side; the blocks give that room back.
  const reach = Math.max(0, chipW / 2 - D / 2);
  const name = nameBlock(ctx, MAX_WIDTH * u - reach - L - 2 * PADU - SL);
  const role = roleBlock(ctx, MAX_WIDTH * u - reach - L - OFF - 2 * PADL - SL - ticksW, 28, 22);
  const wU = has(name) ? 2 * PADU + SL + name.width : 0;
  const wL = has(role) ? 2 * PADL + SL + role.width : 0;
  const lean = (SL * LH) / UH;
  const avatarX = D / 2;
  const minX = Math.min(0, avatarX - chipW / 2);
  const maxX = Math.max(L + wU, L + OFF + wL + (has(role) ? ticksW : 0), D);
  const o = c.x - (minX + maxX) / 2;
  const below = Math.max(LH, D / 2 + (has(tag) ? CHIP.gap + CHIP.h : 0));
  const y0 = c.y - (below - UH) / 2;

  const pieces: Piece[] = [];
  const slideIn = 90 * u;
  if (has(name)) {
    const r: Rect = { x1: o + L, y1: y0 - UH, x2: o + L + wU, y2: y0 };
    const enter = span(ctx, 0.08, 0.5);
    const exit = out(ctx, 0.36, 0.9);
    const clip = sweep(r, "left", enter, exit, { pad: u });
    const track: Track = { x: offsetFrames(0, -slideIn, enter, exit), y: [[enter.startMs, 0]] };
    pieces.push({ ...shape(ctx, "upper", Z.plate, polygon([[r.x1 + SL, r.y1], [r.x2, r.y1], [r.x2 - SL, r.y2], [r.x1, r.y2]]), ctx.panel, { clip, track }), fromMs: enter.startMs, toMs: endOf(exit) });
    pieces.push(...textPieces(ctx, { id: "name", block: name, x: r.x1 + PADU + SL / 2, top: centredTop(name, y0 - UH / 2), fill: ctx.ink }, (rest) => ({ x: offsetFrames(rest.x, -slideIn, enter, exit), y: [[enter.startMs, rest.y]] }), { clip, fromMs: enter.startMs, toMs: endOf(exit) }));
  }
  if (has(role)) {
    const r: Rect = { x1: o + L + OFF - lean, y1: y0, x2: o + L + OFF + wL, y2: y0 + LH };
    const enter = span(ctx, 0.16, 0.58);
    const exit = out(ctx, 0.3, 0.84);
    const clip = sweep(r, "right", enter, exit, { pad: u });
    const track: Track = { x: offsetFrames(0, slideIn, enter, exit), y: [[enter.startMs, 0]] };
    const x1 = o + L + OFF;
    const x2 = x1 + wL;
    pieces.push({ ...shape(ctx, "lower", Z.plate, polygon([[x1, y0], [x2, y0], [x2 - lean, y0 + LH], [x1 - lean, y0 + LH]]), ctx.accent, { clip, track }), fromMs: enter.startMs, toMs: endOf(exit) });
    pieces.push(...textPieces(ctx, { id: "role", block: role, x: x1 - lean / 2 + PADL + SL / 2, top: centredTop(role, y0 + LH / 2), fill: ctx.onAccent }, (rest) => ({ x: offsetFrames(rest.x, slideIn, enter, exit), y: [[enter.startMs, rest.y]] }), { clip, fromMs: enter.startMs, toMs: endOf(exit) }));
    for (let index = 0; index < 3; index++) {
      const cx = x2 + TICK.lead + index * TICK.step + TICK.w / 2;
      const cy = y0 + LH / 2;
      const k = (SL * TICK.h) / UH / 2;
      pieces.push(popShape(`tick:${index}`, Z.mark, { x: cx, y: cy }, polygon([[-TICK.w / 2 + k, -TICK.h / 2], [TICK.w / 2 + k, -TICK.h / 2], [TICK.w / 2 - k, TICK.h / 2], [-TICK.w / 2 - k, TICK.h / 2]]), ctx.ink, span(ctx, 0.68 + 0.08 * index, 0.86 + 0.06 * index), out(ctx, 0.05 * index, 0.24 + 0.05 * index)));
    }
  }
  const avatarCentre = { x: o + avatarX, y: y0 };
  if (has(tag)) {
    const chipY = y0 + D / 2 + CHIP.gap + CHIP.h / 2;
    const chipEnter = span(ctx, 0.6, 0.86);
    const chipExit = out(ctx, 0.12, 0.4);
    pieces.push(popShape("chip", Z.mark, { x: avatarCentre.x, y: chipY }, roundedRectPath(-chipW / 2, -CHIP.h / 2, chipW, CHIP.h, CHIP.h / 2), ctx.ink, chipEnter, chipExit));
    pieces.push(...fadingRows(ctx, [{ id: "tag", block: tag, x: avatarCentre.x, align: "center", top: centredTop(tag, chipY), fill: ctx.panel }], span(ctx, 0.84, 1), out(ctx, 0, 0.12)));
  }
  pieces.push(...portraitPop(ctx, { x: avatarCentre.x, y: avatarCentre.y, d: D, enter: span(ctx, 0.4, 0.78), exit: out(ctx, 0.2, 0.62) }));
  return finish(ctx, pieces, [name, role, tag]);
}

// ——— 5. Marker name patch ———

/** A hand-drawn rectangle: corners nudged and every edge bowed a little, deterministic. */
function markerRect(r: Rect, j: number): PathCmd[] {
  const p: [number, number][] = [[r.x1 + 0.6 * j, r.y1 + 0.5 * j], [r.x2 - 0.3 * j, r.y1 - 0.4 * j], [r.x2 + 0.4 * j, r.y2 - 0.6 * j], [r.x1 - 0.5 * j, r.y2 + 0.3 * j]];
  const bow = [0.9, -0.7, 0.8, -0.6];
  const path: PathCmd[] = [["M", p[0]![0], p[0]![1]]];
  for (let at = 0; at < 4; at++) {
    const a = p[at]!;
    const b = p[(at + 1) % 4]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // Outward normal of a clockwise (screen) outline.
    const nx = (b[1] - a[1]) / len;
    const ny = -(b[0] - a[0]) / len;
    const k = bow[at]! * j;
    path.push(["C", a[0] + (b[0] - a[0]) / 3 - nx * k, a[1] + (b[1] - a[1]) / 3 - ny * k, a[0] + ((b[0] - a[0]) * 2) / 3 + nx * k * 0.6, a[1] + ((b[1] - a[1]) * 2) / 3 + ny * k * 0.6, b[0], b[1]]);
  }
  path.push(["Z"]);
  return path;
}

function markerNamePatch(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const GAP = 20 * u;
  const PX = 40 * u;
  const PT = 32 * u;
  const PB = 34 * u;
  const OFF = 18 * u;
  const STROKE = 5 * u;
  const J = 6 * u;
  const compMin = 168 * u;
  // The hand-drawn edges bow and nudge up to about one jitter past their rectangle.
  const textFor = (comp: number) => {
    const textMax = MAX_WIDTH * u - comp - GAP - 2 * PX - OFF - STROKE - 2 * J;
    const name = nameBlock(ctx, textMax);
    const role = roleBlock(ctx, textMax, 28, 22);
    const tag = tagBlock(ctx, textMax);
    const rows = stack([{ block: name, gap: 0 }, { block: role, gap: 18 * u }, { block: tag, gap: 20 * u }]);
    const H = Math.max(compMin, PT + rows.height + PB);
    return { name, role, tag, rows, H, C: Math.min(H, 200 * u) };
  };
  // The compartment grows with the text's height: fit the text again beside the one it grows to.
  const first = textFor(compMin);
  const { name, role, tag, rows, H, C } = first.C > compMin ? textFor(first.C) : first;
  const patchW = Math.max(300 * u, 2 * PX + Math.max(name.width, role.width, tag.width));
  const W = C + GAP + patchW + OFF + STROKE + 2 * J;
  const left = c.x - W / 2 + J;
  const cy = c.y - OFF / 2;
  const patch: Rect = { x1: left + C + GAP, y1: cy - H / 2, x2: left + C + GAP + patchW, y2: cy + H / 2 };
  const outline: Rect = { x1: patch.x1 + OFF, y1: patch.y1 + OFF, x2: patch.x2 + OFF, y2: patch.y2 + OFF };
  const compCentre = { x: left + C / 2, y: cy };

  const pieces: Piece[] = [];
  pieces.push(popShape("compartment", Z.back, compCentre, roundedRectPath(-C / 2, -C / 2, C, C, 28 * u), ctx.panel, span(ctx, 0, 0.36), out(ctx, 0.6, 1)));

  const outlineIn = span(ctx, 0.3, 0.68);
  const outlineOut = out(ctx, 0.1, 0.46);
  pieces.push({
    id: "outline",
    kind: "shape",
    z: Z.outline,
    fromMs: outlineIn.startMs,
    toMs: endOf(outlineOut),
    track: atOrigin(ctx),
    path: markerRect(outline, J),
    stroke: { widthPx: STROKE, colour: ctx.accent },
    clip: sweep(outline, "left", outlineIn, outlineOut, { pad: J + STROKE, through: true, ease: "out" }),
  });
  const patchIn = span(ctx, 0.12, 0.5);
  const patchOut = out(ctx, 0.3, 0.72);
  pieces.push(...swept(shape(ctx, "patch", Z.plate, markerRect(patch, J), ctx.ink), (a, b) => sweep(patch, "left", a, b, { pad: J, through: true }), patchIn, patchOut));

  const textX = patch.x1 + PX;
  const top = cy - rows.height / 2;
  pieces.push(...fadingRows(ctx, [
    { id: "name", block: name, x: textX, top: top + rows.tops[0]!, fill: ctx.panel, dy: 10 * u },
    { id: "role", block: role, x: textX, top: top + rows.tops[1]!, fill: mixColour(ctx.panel, ctx.ink, 0.28), dy: 10 * u },
    { id: "tag", block: tag, x: textX, top: top + rows.tops[2]!, fill: ctx.accent, dy: 10 * u },
  ], span(ctx, 0.46, 0.94), out(ctx, 0, 0.3)));

  const tick = icon("check", 58 * u).body;
  pieces.push(popShape("tick", Z.mark, { x: patch.x2 - 34 * u, y: patch.y1 - 2 * u }, tick, ctx.accent, span(ctx, 0.78, 1), out(ctx, 0, 0.24)));

  // The portrait rises into its compartment and leaves the same way, fading (it may only translate, scale and fade).
  const D = C - 44 * u;
  const enter = span(ctx, 0.2, 0.62);
  const exit = out(ctx, 0.36, 0.76);
  const geometry = moveTrack(compCentre, { move: glide(0, 24 * u), beat: enter }, { move: { pose: { dy: 24 * u, opacity: 1 }, ease: "in", fadeShare: 1 }, beat: exit });
  const fades = layeredTracks(geometry, span(ctx, 0.2, 0.56), exit);
  pieces.push(...portraitPieces(ctx, { x: compCentre.x, y: compCentre.y, d: D, enter, exit }, fades.backing, fades.foreground));
  return finish(ctx, pieces, [name, role, tag]);
}

// ——— 6. Sticky note identity ———

function stickyNoteIdentity(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const D = 150 * u;
  const GAP = 30 * u;
  const PX = 36 * u;
  const PT = 32 * u;
  const FOLD = 42 * u;
  const PB = FOLD + 12 * u;
  const OFF = 14 * u;
  const R = 6 * u;
  const LINE = 3 * u;
  // The note and its backing are stroked: half a line paints past each outer edge.
  const textMax = MAX_WIDTH * u - D - GAP - OFF - LINE - 2 * PX;
  const tag = tagBlock(ctx, textMax);
  const name = nameBlock(ctx, textMax, 44, 30);
  const role = roleBlock(ctx, textMax, 28, 22);
  const rows = stack([{ block: tag, gap: 0 }, { block: name, gap: 18 * u }, { block: role, gap: 16 * u }]);
  const noteW = Math.max(320 * u, 2 * PX + Math.max(name.width, role.width, tag.width));
  const noteH = Math.max(150 * u, PT + rows.height + PB);
  const W = D + GAP + noteW + OFF + LINE / 2;
  const left = c.x - W / 2;
  const top = c.y - (noteH + OFF) / 2;
  const note: Rect = { x1: left + D + GAP, y1: top, x2: left + D + GAP + noteW, y2: top + noteH };
  const back: Rect = { x1: note.x1 + OFF, y1: note.y1 + OFF, x2: note.x2 + OFF, y2: note.y2 + OFF };
  const noteCentre = { x: (note.x1 + note.x2) / 2, y: (note.y1 + note.y2) / 2 };
  const hw = noteW / 2;
  const hh = noteH / 2;
  const k = R * 0.5523;

  const pieces: Piece[] = [];
  const backIn = span(ctx, 0.1, 0.42);
  const backOut = out(ctx, 0.56, 0.92);
  pieces.push(...swept(shape(ctx, "backing", Z.back, rectPath(back, R), ctx.accent, { stroke: { widthPx: LINE, colour: ctx.ink } }), (a, b) => sweep(back, "top", a, b, { pad: LINE }), backIn, backOut));

  // The note, its bottom-right corner cut where the fold lies.
  const notePath: PathCmd[] = [
    ["M", -hw + R, -hh],
    ["L", hw - R, -hh],
    ["C", hw - R + k, -hh, hw, -hh + R - k, hw, -hh + R],
    ["L", hw, hh - FOLD],
    ["L", hw - FOLD, hh],
    ["L", -hw + R, hh],
    ["C", -hw + R - k, hh, -hw, hh - R + k, -hw, hh - R],
    ["L", -hw, -hh + R],
    ["C", -hw, -hh + R - k, -hw + R - k, -hh, -hw + R, -hh],
    ["Z"],
  ];
  const noteIn = span(ctx, 0.2, 0.58);
  const noteOut = out(ctx, 0.26, 0.66);
  const noteTrack = moveTrack(noteCentre, { move: { pose: { dy: -40 * u }, ease: "outBack", fadeShare: 0.45 }, beat: noteIn }, { move: { pose: { dy: 34 * u }, ease: "in", fadeShare: 1 }, beat: noteOut });
  noteTrack.rz = [[noteIn.startMs, -5], [endOf(noteIn), 0, "outBack"], [noteOut.startMs, 0], [endOf(noteOut), 4, "in"]];
  pieces.push({ id: "note", kind: "shape", z: Z.plate, fromMs: noteIn.startMs, toMs: endOf(noteOut), track: noteTrack, path: notePath, fill: { colour: ctx.panel }, stroke: { widthPx: LINE, colour: ctx.ink } });
  pieces.push(popShape("fold", Z.inner, { x: note.x2 - FOLD / 2, y: note.y2 - FOLD / 2 }, polygon([[FOLD / 2, -FOLD / 2], [-FOLD / 2, -FOLD / 2], [-FOLD / 2, FOLD / 2]]), mixColour(ctx.accent, ctx.panel, 0.45), span(ctx, 0.74, 0.98), out(ctx, 0, 0.22), {
    stroke: { widthPx: LINE, colour: ctx.ink },
  }));

  const textX = note.x1 + PX;
  const rowTop = note.y1 + PT + (noteH - PT - PB - rows.height) / 2;
  pieces.push(...fadingRows(ctx, [
    { id: "tag", block: tag, x: textX, top: rowTop + rows.tops[0]!, fill: ctx.muted, dy: -12 * u },
    { id: "name", block: name, x: textX, top: rowTop + rows.tops[1]!, fill: ctx.ink, dy: -12 * u },
    { id: "role", block: role, x: textX, top: rowTop + rows.tops[2]!, fill: ctx.muted, dy: -12 * u },
  ], span(ctx, 0.58, 0.98), out(ctx, 0, 0.24)));

  pieces.push(...portraitPop(ctx, { x: left + D / 2, y: c.y, d: D, enter: span(ctx, 0, 0.4), exit: out(ctx, 0.5, 1) }));
  return finish(ctx, pieces, [name, role, tag]);
}

// ——— 7. Three-strip identity ———

function threeStripIdentity(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const D = 160 * u;
  const GAP = 24 * u;
  const SPEC = [
    { h: 72 * u, pad: 26 * u, offset: 0 },
    { h: 52 * u, pad: 22 * u, offset: 30 * u },
    { h: 42 * u, pad: 18 * u, offset: 12 * u },
  ];
  const room = (at: number) => MAX_WIDTH * u - D - GAP - SPEC[at]!.offset - 2 * SPEC[at]!.pad;
  const blocks = [nameBlock(ctx, room(0), 44, 30), roleBlock(ctx, room(1), 28, 22), tagBlock(ctx, room(2))];
  const fills = [ctx.panel, ctx.accent, ctx.ink];
  const inks = [ctx.ink, ctx.onAccent, ctx.panel];
  const ids = ["name", "role", "tag"];
  const present = [0, 1, 2].filter((at) => has(blocks[at]!));
  const STRIP_GAP = 8 * u;
  const stackH = present.reduce((sum, at) => sum + SPEC[at]!.h, 0) + Math.max(0, present.length - 1) * STRIP_GAP;
  const stripsW = Math.max(0, ...present.map((at) => SPEC[at]!.offset + blocks[at]!.width + 2 * SPEC[at]!.pad));
  const W = D + (present.length > 0 ? GAP + stripsW : 0);
  const left = c.x - W / 2;
  const stripsLeft = left + D + GAP;

  const pieces: Piece[] = [];
  let y = c.y - stackH / 2;
  present.forEach((at, order) => {
    const spec = SPEC[at]!;
    const block = blocks[at]!;
    const r: Rect = { x1: stripsLeft + spec.offset, y1: y, x2: stripsLeft + spec.offset + block.width + 2 * spec.pad, y2: y + spec.h };
    const fromLeft = order % 2 === 0;
    const dx = (fromLeft ? -60 : 60) * u;
    const enter = span(ctx, 0.08 * order, 0.4 + 0.08 * order);
    const exit = out(ctx, 0.08 * order, 0.42 + 0.08 * order);
    const clip = sweep(r, fromLeft ? "left" : "right", enter, exit, { pad: u });
    pieces.push({ ...shape(ctx, `strip:${ids[at]}`, Z.plate, rectPath(r, 4 * u), fills[at]!, { clip, track: { x: offsetFrames(0, dx, enter, exit), y: [[enter.startMs, 0]] } }), fromMs: enter.startMs, toMs: endOf(exit) });
    // The line rides in on its strip, cut by the same clip, at full opacity.
    pieces.push(...textPieces(ctx, { id: ids[at]!, block, x: r.x1 + spec.pad, top: centredTop(block, (r.y1 + r.y2) / 2), fill: inks[at]! }, (rest) => ({ x: offsetFrames(rest.x, dx, enter, exit), y: [[enter.startMs, rest.y]] }), { clip, fromMs: enter.startMs, toMs: endOf(exit) }));
    y += spec.h + STRIP_GAP;
  });

  pieces.push(...portraitPop(ctx, { x: left + D / 2, y: c.y, d: D, enter: span(ctx, 0.46, 0.86), exit: out(ctx, 0.5, 1) }));
  return finish(ctx, pieces, blocks);
}

// ——— 8. Icon rail identity ———

function iconRailIdentity(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const RAIL_IN = 26 * u;
  const RAIL_W = 6 * u;
  const TEXT_GAP = 22 * u;
  const PR = 36 * u;
  const PT = 28 * u;
  const PB = 30 * u;
  const R = 22 * u;
  const compMin = 156 * u;
  const textFor = (comp: number) => {
    const textMax = MAX_WIDTH * u - comp - RAIL_IN - RAIL_W - TEXT_GAP - PR;
    const name = nameBlock(ctx, textMax, 44, 30);
    const role = roleBlock(ctx, textMax, 28, 22);
    const tag = tagBlock(ctx, textMax);
    const rows = stack([{ block: name, gap: 0 }, { block: role, gap: 18 * u }, { block: tag, gap: 20 * u }]);
    const H = Math.max(compMin, PT + rows.height + PB);
    return { name, role, tag, rows, H, C: Math.min(H, 200 * u) };
  };
  // The compartment is as tall as the card (up to 200 u): fit the text again beside the one it grows to.
  const first = textFor(compMin);
  const { name, role, tag, rows, H, C } = first.C > compMin ? textFor(first.C) : first;
  const cardW = RAIL_IN + RAIL_W + TEXT_GAP + Math.max(200 * u, name.width, role.width, tag.width) + PR;
  const W = C + cardW;
  const left = c.x - W / 2;
  const card: Rect = { x1: left + C, y1: c.y - H / 2, x2: left + W, y2: c.y + H / 2 };
  const compCentre = { x: left + C / 2, y: c.y };

  const pieces: Piece[] = [];
  pieces.push(popShape("compartment", Z.back, compCentre, roundedRectPath(-C / 2, -C / 2, C, C, [R, H > C ? R : 0, H > C ? R : 0, R]), ctx.accent, span(ctx, 0, 0.36), out(ctx, 0.62, 1)));
  const cardIn = span(ctx, 0.26, 0.6);
  const cardOut = out(ctx, 0.3, 0.7);
  pieces.push(...swept(shape(ctx, "card", Z.plate, rectPath(card, [0, R, R, 0]), ctx.panel), (a, b) => sweep(card, "left", a, b, { pad: u }), cardIn, cardOut));
  const textTop = c.y - rows.height / 2;
  const rail: Rect = { x1: card.x1 + RAIL_IN, y1: textTop - 6 * u, x2: card.x1 + RAIL_IN + RAIL_W, y2: textTop + rows.height + 8 * u };
  const railIn = span(ctx, 0.46, 0.68);
  const railOut = out(ctx, 0.12, 0.38);
  pieces.push(...swept(shape(ctx, "rail", Z.plate2, rectPath(rail, RAIL_W / 2), ctx.accent), (a, b) => sweep(rail, "top", a, b, { pad: u }), railIn, railOut));

  // Each line wipes down in turn at full opacity, then they fade out in reverse.
  const textX = rail.x2 + TEXT_GAP;
  const specs: TextSpec[] = [
    { id: "name", block: name, x: textX, top: textTop + rows.tops[0]!, fill: ctx.ink },
    { id: "role", block: role, x: textX, top: textTop + rows.tops[1]!, fill: ctx.muted },
    { id: "tag", block: tag, x: textX, top: textTop + rows.tops[2]!, fill: ctx.accent },
  ].filter((spec) => has(spec.block));
  const fadeOut = out(ctx, 0, 0.32);
  const turns = sequentialFades(fadeOut, fadeOut, specs.length);
  specs.forEach((spec, index) => {
    const size = spec.block.sizePx;
    const box: Rect = { x1: spec.x - 0.4 * size, y1: spec.top - 0.3 * size, x2: spec.x + spec.block.width + 0.4 * size, y2: spec.top + rowHeight(spec.block) + 0.34 * size };
    const wipe = span(ctx, 0.56 + 0.12 * index, 0.76 + 0.11 * index);
    const leave = turns[index]!.fadeOut;
    pieces.push(...textPieces(ctx, spec, (rest) => ({ ...still(ctx, rest), o: [[leave.startMs, 1], [endOf(leave), 0]] }), { clip: sweep(box, "top", wipe, null, { ease: "out" }), fromMs: wipe.startMs, toMs: endOf(leave) }));
  });

  pieces.push(...portraitPop(ctx, { x: compCentre.x, y: compCentre.y, d: C - 40 * u, enter: span(ctx, 0.18, 0.54), exit: out(ctx, 0.42, 0.8), fill: ctx.panel, ink: ctx.accent }));
  return finish(ctx, pieces, [name, role, tag]);
}

// ——— 9. Outline shelf identity ———

function outlineShelfIdentity(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const D = 88 * u;
  const RING = 6 * u;
  const GO = 8 * u;
  const SW = 4 * u;
  const CR = 20 * u;
  const SHELF_H = 44 * u;
  const SHELF_GAP = 6 * u;
  const CHIP = { h: 32 * u, px: 14 * u };
  const name = nameBlock(ctx, 760 * u - 88 * u, 42, 28);
  const role = roleBlock(ctx, 780 * u - 60 * u, 26, 20);
  const tag = tagBlock(ctx, 360 * u, 19, 15);
  const cardW = Math.min(760 * u, Math.max(380 * u, name.width + 88 * u, role.width + 60 * u - 2 * GO));
  const chipW = tag.width + 2 * CHIP.px;
  // Rows from the outline's top edge (where the portrait centre sits).
  const cardTop = GO;
  const nameTop = D / 2 + RING + 10 * u;
  const cardBottom = nameTop + (has(name) ? capOf(name) : 0) + 20 * u;
  const outlineBottom = cardBottom + GO;
  // The shelf carries the role; with no role it collapses and the tag sits under the outline.
  const shelfTop = outlineBottom + SHELF_GAP;
  const shelfBottom = has(role) ? shelfTop + SHELF_H : outlineBottom;
  const contentTop = -(D / 2 + RING);
  const CHIP_GAP = 6 * u;
  const contentBottom = has(tag) ? shelfBottom + CHIP_GAP + CHIP.h : shelfBottom;
  const y0 = c.y - (contentTop + contentBottom) / 2;
  const half = cardW / 2 + GO;
  const card: Rect = { x1: c.x - cardW / 2, y1: y0 + cardTop, x2: c.x + cardW / 2, y2: y0 + cardBottom };
  const shelf: Rect = { x1: c.x - half, y1: y0 + shelfTop, x2: c.x + half, y2: y0 + shelfBottom };
  const oTop = y0;
  const oBottom = y0 + outlineBottom;
  const OR = CR + GO;
  const gapHalf = D / 2 + RING + 12 * u;
  const k = OR * 0.5523;

  const pieces: Piece[] = [];
  const shelfIn = span(ctx, 0, 0.34);
  const shelfOut = out(ctx, 0.6, 1);
  if (has(role)) pieces.push(...swept(shape(ctx, "shelf", Z.back, rectPath(shelf, 18 * u), ctx.accent), (a, b) => sweep(shelf, "centre", a, b, { pad: u }), shelfIn, shelfOut));

  const outlineIn = span(ctx, 0.16, 0.56);
  const outlineOut = out(ctx, 0.3, 0.72);
  for (const side of [1, -1] as const) {
    const x = (dx: number) => c.x + side * dx;
    const path: PathCmd[] = [
      ["M", x(gapHalf), oTop],
      ["L", x(half - OR), oTop],
      ["C", x(half - OR + k), oTop, x(half), oTop + OR - k, x(half), oTop + OR],
      ["L", x(half), oBottom - OR],
      ["C", x(half), oBottom - OR + k, x(half - OR + k), oBottom, x(half - OR), oBottom],
      ["L", x(0), oBottom],
    ];
    const r: Rect = side === 1 ? { x1: c.x, y1: oTop, x2: c.x + half, y2: oBottom } : { x1: c.x - half, y1: oTop, x2: c.x, y2: oBottom };
    pieces.push(...swept({ id: side === 1 ? "outline:right" : "outline:left", kind: "shape", z: Z.outline, fromMs: outlineIn.startMs, toMs: endOf(outlineOut), track: atOrigin(ctx), path, stroke: { widthPx: SW, colour: ctx.accent } }, (a, b) => sweep(r, "top", a, b, { pad: SW, ease: "inOut" }), outlineIn, outlineOut));
  }

  const cardIn = span(ctx, 0.26, 0.44);
  const cardOut = out(ctx, 0.32, 0.56);
  pieces.push({ id: "card", kind: "shape", z: Z.plate, fromMs: cardIn.startMs, toMs: endOf(cardOut), track: moveTrack({ x: 0, y: 0 }, { move: fade(), beat: cardIn }, { move: fade(), beat: cardOut }), path: rectPath(card, CR), fill: { colour: ctx.panel } });

  const chipY = y0 + shelfBottom + CHIP_GAP + CHIP.h / 2;
  if (has(tag)) pieces.push(popShape("chip", Z.mark, { x: c.x, y: chipY }, roundedRectPath(-chipW / 2, -CHIP.h / 2, chipW, CHIP.h, CHIP.h / 2), ctx.ink, span(ctx, 0.64, 0.88), out(ctx, 0.08, 0.34)));
  pieces.push(...fadingRows(ctx, [
    { id: "name", block: name, x: c.x, align: "center", top: y0 + nameTop, fill: ctx.ink, dy: 8 * u },
    { id: "role", block: role, x: c.x, align: "center", top: centredTop(role, (shelf.y1 + shelf.y2) / 2), fill: ctx.onAccent },
    { id: "tag", block: tag, x: c.x, align: "center", top: centredTop(tag, chipY), fill: ctx.panel },
  ], span(ctx, 0.48, 0.92), out(ctx, 0, 0.3)));

  pieces.push(...portraitPop(ctx, { x: c.x, y: oTop, d: D, enter: span(ctx, 0.6, 0.96), exit: out(ctx, 0, 0.34), ring: { colour: ctx.panel, width: RING } }));
  return finish(ctx, pieces, [name, role, tag]);
}

// ——— 10. Guest browser badge ———

function guestBrowserBadge(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const STRIP_H = 52 * u;
  const R = 22 * u;
  const PX = 28 * u;
  const DOT = { r: 6 * u, step: 20 * u };
  const dotsW = 2 * DOT.step + 2 * DOT.r;
  const D = 108 * u;
  const AGAP = 24 * u;
  const PT = 26 * u;
  const PB = 28 * u;
  const tag = tagBlock(ctx, MAX_WIDTH * u - 2 * PX - dotsW - 20 * u);
  const textMax = MAX_WIDTH * u - 2 * PX - D - AGAP;
  const name = nameBlock(ctx, textMax, 42, 28);
  const role = roleBlock(ctx, textMax, 28, 22);
  const rows = stack([{ block: name, gap: 0 }, { block: role, gap: 16 * u }]);
  const contentH = Math.max(D, rows.height);
  const H = STRIP_H + PT + contentH + PB;
  const W = Math.max(420 * u, 2 * PX + D + AGAP + Math.max(name.width, role.width), 2 * PX + dotsW + 20 * u + tag.width);
  const body: Rect = { x1: c.x - W / 2, y1: c.y - H / 2, x2: c.x + W / 2, y2: c.y + H / 2 };
  const strip: Rect = { ...body, y2: body.y1 + STRIP_H };
  const stripMid = (strip.y1 + strip.y2) / 2;
  const contentMid = strip.y2 + PT + contentH / 2;

  const pieces: Piece[] = [];
  const bodyIn = span(ctx, 0.26, 0.58);
  const bodyOut = out(ctx, 0.36, 0.72);
  pieces.push(...sweptShadowed(shape(ctx, "body", Z.back, rectPath(body, R), ctx.panel, { shadows: [softShadow(u, 0.2)] }), (a, b) => sweep(body, "top", a, b, { pad: 110 * u }), bodyIn, bodyOut, { x: c.x, y: strip.y2 }, "y"));
  const stripIn = span(ctx, 0, 0.3);
  const stripOut = out(ctx, 0.62, 0.96);
  pieces.push(...swept(shape(ctx, "strip", Z.plate, rectPath(strip, [R, R, 0, 0]), ctx.accent), (a, b) => sweep(strip, "left", a, b, { pad: u }), stripIn, stripOut));
  for (let index = 0; index < 3; index++) {
    pieces.push(popShape(`dot:${index}`, Z.mark, { x: body.x1 + PX + DOT.r + index * DOT.step, y: stripMid }, ellipsePath(0, 0, DOT.r, DOT.r), ctx.panel, span(ctx, 0.14 + 0.06 * index, 0.34 + 0.06 * index), out(ctx, 0.04 * index, 0.24 + 0.04 * index)));
  }

  const textX = body.x1 + PX + D + AGAP;
  const textTop = contentMid - rows.height / 2;
  // The title strip's label first; name and role once the body holds still under them.
  pieces.push(...fadingRows(ctx, [{ id: "tag", block: tag, x: body.x1 + PX + dotsW + 20 * u, top: centredTop(tag, stripMid), fill: ctx.onAccent }], span(ctx, 0.3, 0.5), out(ctx, 0.22, 0.36)));
  pieces.push(...fadingRows(ctx, [
    { id: "name", block: name, x: textX, top: textTop + rows.tops[0]!, fill: ctx.ink, dx: -12 * u },
    { id: "role", block: role, x: textX, top: textTop + rows.tops[1]!, fill: ctx.muted, dx: -12 * u },
  ], span(ctx, 0.6, 0.98), out(ctx, 0, 0.22)));

  pieces.push(...portraitPop(ctx, { x: body.x1 + PX + D / 2, y: contentMid, d: D, enter: span(ctx, 0.5, 0.84), exit: out(ctx, 0.1, 0.46) }));
  return finish(ctx, pieces, [name, role, tag]);
}

// ——— 11. Episode guest capsule ———

function episodeGuestCapsule(ctx: Ctx): GraphicBuildResult {
  const { u, c } = ctx;
  const D = 128 * u;
  const RING = 8 * u;
  const H = 108 * u;
  const CHIP = { h: 44 * u, px: 18 * u };
  const inset = (H - CHIP.h) / 2;
  const avatarX = RING + D / 2;
  const textX = RING + D + RING + 22 * u;
  const tag = tagBlock(ctx, 170 * u, 20, 16);
  const chipW = has(tag) ? tag.width + 2 * CHIP.px : 0;
  const chipPart = has(tag) ? 22 * u + chipW : 0;
  const textMax = MAX_WIDTH * u - textX - chipPart - inset;
  const name = nameBlock(ctx, textMax, 40, 26);
  const role = roleBlock(ctx, textMax, 26, 20);
  const rows = stack([{ block: name, gap: 0 }, { block: role, gap: 14 * u }]);
  const capRight = textX + Math.max(160 * u, name.width, role.width) + chipPart + inset;
  const o = c.x - capRight / 2;
  const cap: Rect = { x1: o + avatarX, y1: c.y - H / 2, x2: o + capRight, y2: c.y + H / 2 };

  const pieces: Piece[] = [];
  const capIn = span(ctx, 0.12, 0.5);
  const capOut = out(ctx, 0.32, 0.72);
  pieces.push(...sweptShadowed(shape(ctx, "capsule", Z.back, rectPath(cap, H / 2), ctx.panel, { shadows: [softShadow(u, 0.2)] }), (a, b) => sweep(cap, "left", a, b, { pad: 110 * u }), capIn, capOut, { x: cap.x1, y: c.y }, "x"));
  const chipCentre = { x: cap.x2 - inset - chipW / 2, y: c.y };
  if (has(tag)) pieces.push(popShape("chip", Z.plate2, chipCentre, roundedRectPath(-chipW / 2, -CHIP.h / 2, chipW, CHIP.h, CHIP.h / 2), ctx.accent, span(ctx, 0.64, 0.9), out(ctx, 0.1, 0.38)));
  const clip = staticClip(ctx, cap);
  const textTop = c.y - rows.height / 2;
  pieces.push(...fadingRows(ctx, [
    { id: "name", block: name, x: o + textX, top: textTop + rows.tops[0]!, fill: ctx.ink, clip, dx: -18 * u },
    { id: "role", block: role, x: o + textX, top: textTop + rows.tops[1]!, fill: ctx.muted, clip, dx: -18 * u },
    { id: "tag", block: tag, x: chipCentre.x, align: "center", top: centredTop(tag, c.y), fill: ctx.onAccent },
  ], span(ctx, 0.52, 1), out(ctx, 0, 0.3)));

  pieces.push(...portraitPop(ctx, { x: o + avatarX, y: c.y, d: D, enter: span(ctx, 0, 0.36), exit: out(ctx, 0.55, 1), ring: { colour: ctx.panel, width: RING } }));
  return finish(ctx, pieces, [name, role, tag]);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (ctx: Ctx) => GraphicBuildResult>> = {
  "identity-label-selected-speaker": selectedSpeaker,
  "identity-label-profile-tab-name": profileTabName,
  "identity-label-chevron-speaker": chevronSpeaker,
  "identity-label-split-label-identity": splitLabelIdentity,
  "identity-label-marker-name-patch": markerNamePatch,
  "identity-label-sticky-note-identity": stickyNoteIdentity,
  "identity-label-three-strip-identity": threeStripIdentity,
  "identity-label-icon-rail-identity": iconRailIdentity,
  "identity-label-outline-shelf-identity": outlineShelfIdentity,
  "identity-label-guest-browser-badge": guestBrowserBadge,
  "identity-label-episode-guest-capsule": episodeGuestCapsule,
};

export const identityLabelProgram: GraphicProgram = {
  family: "identity-label",
  build: (input) => (VARIANTS[input.variant] ?? selectedSpeaker)(context(input)),
};
