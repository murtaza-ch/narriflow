import { arcPath, type Clip, ellipsePath, type Frames, type Measure, type PathCmd, type Piece, roundedRectPath, type ShapePiece, type TextPiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  drawnPath,
  fadeFrames,
  fadeScale,
  flattenCubics,
  type GraphicFace,
  graphicFace,
  icon,
  introSpan,
  mirrorPieces,
  mixColour,
  type Move,
  moveTrack,
  mutedText,
  outroSpan,
  type PathPoint,
  type Phases,
  phases,
  pointAlong,
  polylineLength,
  popOpaque,
  restBox,
  reversedPath,
  rise,
  sequentialFades,
  shrink,
  shrinkOpaque,
  softShadow,
  type TextBlock,
  type TextBlockOptions,
  textBlock,
  wholeWordBlock,
} from "../kit";
import { growClip, type Rect } from "../kit/reveal";

/**
 * place-date: a place or date identifier with optional route and event context (families.md §47).
 * Three text slots: `headline` (the main label), `detail` (the second label) and `tag` (context).
 * Route reads them as origin, destination and distance; calendar as day, month and event; the weekday
 * marker as weekday, date and context. No maps, coordinates or geocoding: every pin and route is a
 * fixed vector drawing.
 *
 * - `place-date-here-in-one-line`: a pin drops beside a one-line strip that extends right twice (place,
 *   then the second label after an accent dot); the context pill wipes in under it.
 * - `place-date-pin-with-a-note`: an outlined pin pops, a bent leader draws from its head and a note card
 *   opens at the leader's end (context eyebrow, place, detail).
 * - `place-date-from-here-to-there`: a dotted arc draws between two pins with their labels; the
 *   destination lands before the distance badge pops at the arc's midpoint.
 * - `place-date-within-reach`: a large pin settles above two outline ellipses that expand from its tip;
 *   a dashed radius draws to the outer ellipse, the radius badge pops and a card brings the headline and
 *   context.
 * - `place-date-save-this-date`: a calendar card reveals its month strip and large day, then a check badge
 *   pops on its corner and the event pill wipes open beside it.
 * - `place-date-weekday-marker`: a weekday/date plate swings in to a slight angle, a broad marker band wipes
 *   behind the weekday, then the context pill pops below.
 * - `place-date-meet-us-here`: a pin drops into an accent tab, the headline/detail card opens right from it
 *   and the context tag drops in underneath.
 * - `place-date-date-location-rail`: the date and location rails slide in from opposite sides, a pin badge
 *   pops over their left ends and the event tag wipes in below.
 *
 * Clip-revealed parts (strips, rails, pills) never fade, so they may overlap anything; text fades only on
 * a settled, unclipped card, and leaves before it. Pins, badges and ellipses pop and shrink fully opaque.
 * Every reveal finishes inside the intro; the hold is still. Layouts are drawn left to right, centred on
 * the placement by their rest box and reflected for right-to-left text (`mirrorPieces`).
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

export const PLACE_DATE_TIMING = { introMs: 760, outroMs: 300 } as const;

type Pt = { readonly x: number; readonly y: number };

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: Measure;
  readonly ph: Phases;
  readonly centre: Pt;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly muted: string;
  readonly onAccent: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly headline: string;
  readonly detail: string;
  readonly tag: string;
  readonly rtl: boolean;
}

const has = (text: string): boolean => text.trim() !== "";

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const headline = fields.headline?.text ?? "";
  const detail = fields.detail?.text ?? "";
  const tag = fields.tag?.text ?? "";
  const first = [headline, detail, tag].find(has) ?? "";
  const probe = textBlock({ text: first, font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  return {
    input,
    u: input.u,
    measure: input.measure,
    ph: phases(input.fromMs, input.toMs, PLACE_DATE_TIMING),
    centre: input.centerPx,
    panel: colours.panel!,
    ink: colours.text!,
    accent: colours.accent!,
    muted: mutedText(colours.text!, colours.panel!, 0.4),
    onAccent: contrastText(colours.accent!),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    headline,
    detail,
    tag,
    rtl: probe.direction === "rtl",
  };
}

// ─── Shared parts ──────────────────────────────────────────────────────────

const end = (beat: Beat): number => beat.startMs + beat.durMs;
const still = (t: number, value: number): Frames => [[t, value]];
const at = (c: Ctx, x: number, y: number): Track => ({ x: still(c.ph.fromMs, x), y: still(c.ph.fromMs, y) });
const cap = (block: TextBlock): number => block.font.capHeight * block.sizePx;
/** First cap top to last baseline (a block's height without its descender room). */
const inkHeight = (block: TextBlock): number => (block.lines.length === 0 ? 0 : block.lines[block.lines.length - 1]!.baseline);

/** One line of text, single line, shrinking to `minScale` of its size before it is cut. */
const oneLine = (c: Ctx, text: string, font: GraphicFace, size: number, maxWidth: number, minScale = 0.62, letterSpacingEm?: number): TextBlock =>
  textBlock({ text, font, sizePx: size * c.u, minSizePx: size * minScale * c.u, maxWidth, maxLines: 1, ...(letterSpacingEm ? { letterSpacingEm } : {}) }, c.measure);

/** Up to `maxLines` lines, whole words kept (only CJK and emoji break between characters). */
const lines = (c: Ctx, text: string, font: GraphicFace, size: number, maxWidth: number, extra: Partial<TextBlockOptions> = {}): TextBlock =>
  wholeWordBlock({ text, font, sizePx: size * c.u, minSizePx: size * 0.72 * c.u, maxWidth, maxLines: 2, lineHeight: 1.16, ...extra }, c.measure);

/**
 * The lines of `block` as still text pieces: left aligned at `x` (or centred on it), the first cap top at
 * `top`. Variants add the motion: a shared clip, a turn of fades, or a group's geometry.
 */
function textPieces(c: Ctx, block: TextBlock, o: { id: string; z: number; x: number; top: number; fill: string; centred?: boolean }): TextPiece[] {
  return block.lines.map((line, index) =>
    blockTextPiece(block, {
      id: `${o.id}:${index}`,
      z: o.z,
      fromMs: c.ph.fromMs,
      toMs: c.ph.toMs,
      text: line.text,
      fill: o.fill,
      anchor: o.centred ? "baseline-center" : "baseline-left",
      track: at(c, o.x, o.top + line.baseline),
      language: c.input.language,
    }),
  );
}

const restOf = (piece: Piece): Pt => ({ x: piece.track.x?.[0]?.[1] ?? 0, y: piece.track.y?.[0]?.[1] ?? 0 });

/** Still pieces sharing one clip (they show and hide with it, never fading). */
const clipped = <T extends Piece>(pieces: readonly T[], clip: Clip): T[] => pieces.map((piece) => ({ ...piece, clip }));

/**
 * Still pieces moved as one group: they share `geometry` (its x/y frames place `pivot`), each keeping its
 * place relative to the pivot through `origin`, so scale and turn act about the pivot. A piece's own
 * opacity is kept unless `opacity` replaces it.
 */
function grouped<T extends Piece>(pieces: readonly T[], pivot: Pt, geometry: Track, opacity?: Frames): T[] {
  return pieces.map((piece) => {
    const rest = restOf(piece);
    const o = opacity ?? piece.track.o;
    return { ...piece, track: { ...geometry, ...(o ? { o } : {}) }, origin: { dx: pivot.x - rest.x, dy: pivot.y - rest.y } };
  });
}

/** Still text pieces rising in together and fading in turn over `enter` (out in reverse over `exit`). */
function fadeInTurn(c: Ctx, pieces: readonly TextPiece[], enter: Beat, exit: Beat): TextPiece[] {
  const turns = sequentialFades(enter, exit, pieces.length);
  return pieces.map((piece, index) => ({ ...piece, track: { ...moveTrack(restOf(piece), { move: rise(10 * c.u), beat: enter }, null), o: fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut) } }));
}

function shape(c: Ctx, o: { id: string; z: number; path: PathCmd[]; track: Track; fill?: string; stroke?: { widthPx: number; colour: string }; clip?: Clip; shadow?: boolean; origin?: { dx: number; dy: number } }): ShapePiece {
  return {
    id: o.id,
    kind: "shape",
    z: o.z,
    fromMs: c.ph.fromMs,
    toMs: c.ph.toMs,
    track: o.track,
    ...(o.origin ? { origin: o.origin } : {}),
    path: o.path,
    ...(o.fill ? { fill: { colour: o.fill } } : {}),
    ...(o.stroke ? { stroke: o.stroke } : {}),
    ...(o.shadow ? { shadows: [softShadow(c.u, 0.2)] } : {}),
    ...(o.clip ? { clip: o.clip } : {}),
  };
}

/** A rounded rectangle centred on (0, 0). */
const rectAbout = (width: number, height: number, radius: number | readonly [number, number, number, number]): PathCmd[] => roundedRectPath(-width / 2, -height / 2, width, height, radius);

/** A clip that drops `box` open from its top edge over `enter` and rolls it back up over `exit`. */
function dropClip(box: Rect, enter: Beat, exit: Beat): Clip {
  return {
    x1: [[enter.startMs, box.x1]],
    y1: [[enter.startMs, box.y1]],
    x2: [[enter.startMs, box.x2]],
    y2: [[enter.startMs, box.y1], [end(enter), box.y2, "out"], [exit.startMs, box.y2], [end(exit), box.y1, "in"]],
  };
}

/** A pin drop: from nothing `drop` px above its rest, landing with one overshoot, fully opaque throughout. */
const pinDrop = (drop: number): Move => ({ pose: { dy: -drop, scale: 0, opacity: 1 }, ease: "outBack", fadeShare: 1 });

// ─── Pins ──────────────────────────────────────────────────────────────────

/** Head radius of a pin as a share of its height. */
const PIN_HEAD = 0.36;

/** A pin's head circle: centre height above the tip and radius, for a pin `height` tall. */
const pinHead = (height: number) => ({ r: height * PIN_HEAD, cy: -height * (1 - PIN_HEAD) });

/**
 * A map pin with its tip at (0, 0) and its round head above it: two tangent sides joined over the top
 * by an arc of the head, one clockwise contour. `r` is the head radius, `cy` the head centre's height
 * (negative), `spread` the angle (degrees) between straight down and the tangent points.
 */
function pinOutline(r: number, cy: number, tipY: number, spread: number): PathCmd[] {
  const left = (90 + spread) * (Math.PI / 180);
  return [["M", 0, tipY], ["L", r * Math.cos(left), cy + r * Math.sin(left)], ...arcPath(0, cy, r, 90 + spread, 450 - spread).slice(1), ["Z"]];
}

/** The angle between straight down and a pin's tangent points (the same for every size). */
const PIN_SPREAD = (Math.acos(PIN_HEAD / (1 - PIN_HEAD)) * 180) / Math.PI;

/** A solid pin `height` tall, tip at (0, 0). */
export function pinPath(height: number): PathCmd[] {
  const { r, cy } = pinHead(height);
  return pinOutline(r, cy, 0, PIN_SPREAD);
}

/** An outlined pin: the pin with a pin-shaped hole `band` in from every edge (same head centre and taper). */
export function pinRingPath(height: number, band: number): PathCmd[] {
  const { r, cy } = pinHead(height);
  const spread = PIN_SPREAD;
  const inner = Math.max(0.1 * r, r - band);
  const innerTip = cy + inner / Math.cos((spread * Math.PI) / 180);
  return [...pinPath(height), ...reversedPath(pinOutline(inner, cy, innerTip, spread))];
}

/** A solid pin (accent, `body`) with its dot (`dot`), sharing `track`; the tip rests at the track's pivot. */
function solidPin(c: Ctx, o: { id: string; z: number; height: number; track: Track; body: string; dot: string; clip?: Clip }): ShapePiece[] {
  const { r, cy } = pinHead(o.height);
  return [
    shape(c, { id: o.id, z: o.z, path: pinPath(o.height), fill: o.body, track: o.track, ...(o.clip ? { clip: o.clip } : {}) }),
    shape(c, { id: `${o.id}:dot`, z: o.z + 1, path: ellipsePath(0, cy, r * 0.4), fill: o.dot, track: o.track, ...(o.clip ? { clip: o.clip } : {}) }),
  ];
}

/** A pill of `block` text, `height` tall, its left edge at `x1` and top at `top`: plate and text pieces. */
function pill(c: Ctx, o: { id: string; z: number; block: TextBlock; x1: number; top: number; height: number; padX: number; fill: string; text: string; shadow?: boolean; radius?: number }): { plate: ShapePiece; text: TextPiece[]; width: number; box: Rect } {
  const width = o.block.width + 2 * o.padX;
  const plate = shape(c, { id: o.id, z: o.z, path: rectAbout(width, o.height, o.radius ?? o.height / 2), fill: o.fill, track: at(c, o.x1 + width / 2, o.top + o.height / 2), shadow: o.shadow ?? false });
  const text = textPieces(c, o.block, { id: `${o.id}:text`, z: o.z + 1, x: o.x1 + o.padX, top: o.top + (o.height - inkHeight(o.block)) / 2, fill: o.text });
  return { plate, text, width, box: { x1: o.x1, y1: o.top, x2: o.x1 + width, y2: o.top + o.height } };
}

const shiftFrames = (frames: Frames | undefined, offset: number): Frames | undefined => frames?.map(([t, value, e]) => (e ? [t, value + offset, e] : [t, value + offset]));

/** Every piece moved by (dx, dy): positions and canvas-px clips. */
function shifted(pieces: readonly Piece[], dx: number, dy: number): Piece[] {
  return pieces.map((piece) => {
    const track: Track = { ...piece.track, ...(piece.track.x ? { x: shiftFrames(piece.track.x, dx)! } : {}), ...(piece.track.y ? { y: shiftFrames(piece.track.y, dy)! } : {}) };
    const clip: Clip | undefined = piece.clip && piece.clip.radius === undefined ? { ...piece.clip, x1: shiftFrames(piece.clip.x1, dx)!, x2: shiftFrames(piece.clip.x2, dx)!, y1: shiftFrames(piece.clip.y1, dy)!, y2: shiftFrames(piece.clip.y2, dy)! } : piece.clip;
    return { ...piece, track, ...(clip ? { clip } : {}) } as Piece;
  });
}

/** The pieces centred on the placement by their rest box, reflected for right-to-left text, and that box. */
function finish(c: Ctx, pieces: Piece[]): GraphicBuildResult {
  const box = restBox(pieces, c.measure, c.ph, c.centre);
  const moved = shifted(pieces, c.centre.x - (box.x1 + box.x2) / 2, c.centre.y - (box.y1 + box.y2) / 2);
  const out = c.rtl ? mirrorPieces(moved, c.centre.x, c.measure) : moved;
  return { pieces: out, box: restBox(out, c.measure, c.ph, c.centre) };
}

// ─── place-date-here-in-one-line ───────────────────────────────────────────

const LINE = { height: 100, padX: 34, gap: 22, dot: 6, pin: 112, pinGap: 22, text: 680, radius: 26, tagH: 52, tagGap: 14 } as const;
const LINE_Z = { strip: 0, stripText: 1, tag: 2, pin: 4 } as const;

function hereInOneLine(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = LINE;
  const pieces: Piece[] = [];
  const cy = c.centre.y;
  const pinH = P.pin * u;
  const pinW = 2 * pinHead(pinH).r;
  const x1 = c.centre.x + pinW + P.pinGap * u;

  // Headline and second label share one line: the headline keeps its width while it can.
  const both = has(c.headline) && has(c.detail);
  const avail = P.text * u - (both ? 2 * P.gap * u + 2 * P.dot * u : 0);
  const natural = (text: string, font: GraphicFace, size: number) => textBlock({ text, font, sizePx: size * u, maxWidth: 1e9 }, c.measure).width;
  const hw = natural(c.headline, c.title, 56);
  const dw = natural(c.detail, c.body, 34);
  const headMax = both && hw + dw > avail ? Math.max(avail * 0.66, avail - dw) : avail;
  const head = oneLine(c, c.headline, c.title, 56, headMax);
  const detail = oneLine(c, c.detail, c.body, 34, both ? avail - Math.min(hw, head.width) : avail, 0.7);

  const H = P.height * u;
  const padX = P.padX * u;
  let stripBottom = cy - (P.tagH * u) / 2 - P.tagGap * u;
  if (has(c.headline) || has(c.detail)) {
    const first = has(c.headline) ? head : detail;
    const w1 = 2 * padX + first.width;
    const w2 = both ? w1 + 2 * P.gap * u + 2 * P.dot * u + detail.width : w1;
    const enter1 = introSpan(ph, 0.2, 0.52);
    const enter2 = introSpan(ph, 0.5, 0.74);
    const exit = outroSpan(ph, 0.15, 0.65);
    const edge = x1 - 64 * u;
    const clip: Clip = {
      x1: still(ph.fromMs, edge),
      y1: still(ph.fromMs, cy - H / 2 - 40 * u),
      x2: [[enter1.startMs, edge], [end(enter1), x1 + w1 + 4 * u, "outQuint"], [enter2.startMs, x1 + w1 + 4 * u], [end(enter2), x1 + w2 + 60 * u, "inOut"], [exit.startMs, x1 + w2 + 60 * u], [end(exit), edge, "in"]],
      y2: still(ph.fromMs, cy + H / 2 + 80 * u),
    };
    pieces.push(shape(c, { id: "strip", z: LINE_Z.strip, path: rectAbout(w2, H, P.radius * u), fill: c.panel, track: at(c, x1 + w2 / 2, cy), shadow: true, clip }));
    const texts: TextPiece[] = [];
    if (has(c.headline)) texts.push(...textPieces(c, head, { id: "headline", z: LINE_Z.stripText, x: x1 + padX, top: cy - cap(head) / 2, fill: c.ink }));
    if (both) pieces.push(shape(c, { id: "strip:dot", z: LINE_Z.stripText, path: ellipsePath(0, 0, P.dot * u), fill: c.accent, track: at(c, x1 + padX + head.width + P.gap * u + P.dot * u, cy), clip }));
    if (has(c.detail)) texts.push(...textPieces(c, detail, { id: "detail", z: LINE_Z.stripText, x: x1 + w2 - padX - detail.width, top: cy - cap(detail) / 2, fill: both ? c.muted : c.ink }));
    pieces.push(...clipped(texts, clip));
    stripBottom = cy + H / 2;
  }

  if (has(c.tag)) {
    const block = oneLine(c, c.tag, c.body, 28, 560 * u, 0.7);
    const p = pill(c, { id: "tag", z: LINE_Z.tag, block, x1, top: stripBottom + P.tagGap * u, height: P.tagH * u, padX: 22 * u, fill: c.accent, text: c.onAccent });
    const clip = growClip(p.box, "left", introSpan(ph, 0.72, 1), outroSpan(ph, 0, 0.4));
    pieces.push(...clipped([p.plate, ...p.text], clip));
  }

  const tip = { x: c.centre.x + pinW / 2, y: cy + pinH / 2 };
  const track = moveTrack(tip, { move: pinDrop(64 * u), beat: introSpan(ph, 0, 0.34) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.55, 0.95) });
  pieces.push(...solidPin(c, { id: "pin", z: LINE_Z.pin, height: pinH, track, body: c.accent, dot: c.panel }));
  return finish(c, pieces);
}

// ─── place-date-pin-with-a-note ────────────────────────────────────────────

const NOTE = { pin: 132, band: 15, maxText: 460, padX: 38, padY: 32, minW: 280, rise: 92, run: 74 } as const;
const NOTE_Z = { leader: 0, pin: 1, card: 3, text: 4 } as const;

function pinWithANote(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = NOTE;
  const pieces: Piece[] = [];
  const tip = { x: c.centre.x, y: c.centre.y + 200 * u };
  const pinH = P.pin * u;
  const head = pinHead(pinH);
  const pinTrack = moveTrack(tip, { move: popOpaque(0), beat: introSpan(ph, 0, 0.3) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.6, 0.95) });
  pieces.push(shape(c, { id: "pin", z: NOTE_Z.pin, path: pinRingPath(pinH, P.band * u), fill: c.accent, track: pinTrack }));
  pieces.push(shape(c, { id: "pin:dot", z: NOTE_Z.pin, path: ellipsePath(0, head.cy, head.r * 0.3), fill: c.accent, track: pinTrack }));

  const maxText = P.maxText * u;
  const eyebrow = oneLine(c, c.tag, c.body, 27, maxText, 0.74, 0.04);
  const name = lines(c, c.headline, c.title, 52, maxText, { lineHeight: 1.08 });
  const detail = lines(c, c.detail, c.body, 32, maxText, { lineHeight: 1.2 });
  const blocks = [eyebrow, name, detail].filter((block) => block.lines.length > 0);
  if (blocks.length === 0) return finish(c, pieces);

  // The leader: out of the head at the upper right, up a diagonal, then across to the card.
  const angle = -45 * (Math.PI / 180);
  const start: PathPoint = [tip.x + (head.r + 18 * u) * Math.cos(angle), tip.y + head.cy + (head.r + 18 * u) * Math.sin(angle)];
  const elbow: PathPoint = [start[0] + P.rise * u, start[1] - P.rise * u];
  const attach: PathPoint = [elbow[0] + P.run * u, elbow[1]];
  pieces.push(...drawnPath({ id: "leader", z: NOTE_Z.leader, points: [start, elbow, attach], chunks: 14, width: 7 * u, colour: c.accent, reveal: introSpan(ph, 0.2, 0.52), conceal: outroSpan(ph, 0.3, 0.7) }));

  const gaps = [14 * u, 12 * u];
  let y = 0;
  const tops = blocks.map((block, index) => {
    const top = y + (index > 0 ? gaps[Math.min(index, 2) - 1]! : 0);
    y = top + block.height;
    return top;
  });
  const width = Math.max(P.minW * u, Math.max(...blocks.map((block) => block.width)) + 2 * P.padX * u);
  const height = y + 2 * P.padY * u;
  const cardCentre = { x: attach[0] + width / 2, y: attach[1] };
  const pivot = { x: attach[0], y: attach[1] };
  const cardEnter: Move = { pose: { scale: 0.55 }, ease: "outBack", fadeShare: 0.35 };
  pieces.push(shape(c, {
    id: "card",
    z: NOTE_Z.card,
    path: rectAbout(width, height, 28 * u),
    fill: c.panel,
    shadow: true,
    track: moveTrack(pivot, { move: cardEnter, beat: introSpan(ph, 0.46, 0.72) }, { move: shrink(0.9), beat: outroSpan(ph, 0.32, 0.72) }),
    origin: { dx: pivot.x - cardCentre.x, dy: pivot.y - cardCentre.y },
  }));
  const x = attach[0] + P.padX * u;
  const top = attach[1] - height / 2 + P.padY * u;
  const fills = new Map<TextBlock, string>([[eyebrow, c.accent], [name, c.ink], [detail, name.lines.length > 0 ? c.muted : c.ink]]);
  const ids = new Map<TextBlock, string>([[eyebrow, "tag"], [name, "headline"], [detail, "detail"]]);
  const texts = blocks.flatMap((block, index) => textPieces(c, block, { id: ids.get(block)!, z: NOTE_Z.text, x, top: top + tops[index]!, fill: fills.get(block)! }));
  pieces.push(...fadeInTurn(c, texts, introSpan(ph, 0.62, 1), outroSpan(ph, 0, 0.32)));
  return finish(c, pieces);
}

// ─── place-date-from-here-to-there ─────────────────────────────────────────

const ROUTE = { half: 270, pin: 100, bulge: 190, labelGap: 22, labelH: 64, labelMax: 250, badgeH: 62 } as const;
const ROUTE_Z = { route: 0, pin: 1, label: 3, badge: 5 } as const;

function fromHereToThere(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = ROUTE;
  const pieces: Piece[] = [];
  const cy = c.centre.y;
  const a = { x: c.centre.x - P.half * u, y: cy };
  const b = { x: c.centre.x + P.half * u, y: cy };
  const pinH = P.pin * u;

  const route = flattenCubics([a.x + 34 * u, cy - 8 * u], [[[a.x + 150 * u, cy - P.bulge * u], [b.x - 150 * u, cy - P.bulge * u], [b.x - 34 * u, cy - 8 * u]]], 24);
  pieces.push(...drawnPath({ id: "route", z: ROUTE_Z.route, points: route, chunks: 22, width: 9 * u, colour: c.accent, gapShare: 0.5, reveal: introSpan(ph, 0.18, 0.62), conceal: outroSpan(ph, 0.15, 0.6) }));

  const ends = [
    { id: "from", tip: a, text: c.headline, field: "headline", pin: introSpan(ph, 0, 0.26), label: introSpan(ph, 0.12, 0.4) },
    { id: "to", tip: b, text: c.detail, field: "detail", pin: introSpan(ph, 0.55, 0.8), label: introSpan(ph, 0.64, 0.9) },
  ];
  for (const e of ends) {
    const track = moveTrack(e.tip, { move: pinDrop(56 * u), beat: e.pin }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.5, 0.95) });
    pieces.push(...solidPin(c, { id: `${e.id}:pin`, z: ROUTE_Z.pin, height: pinH, track, body: c.accent, dot: c.panel }));
    if (!has(e.text)) continue;
    const block = lines(c, e.text, c.title, 36, P.labelMax * u, { lineHeight: 1.1 });
    const width = block.width + 48 * u;
    const top = e.tip.y + P.labelGap * u;
    const p = pill(c, { id: e.field, z: ROUTE_Z.label, block, x1: e.tip.x - width / 2, top, height: Math.max(P.labelH * u, inkHeight(block) + 40 * u), padX: 24 * u, fill: c.panel, text: c.ink, shadow: true, radius: 20 * u });
    const pivot = { x: e.tip.x, y: top };
    const geometry = moveTrack(pivot, { move: popOpaque(0), beat: e.label }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.1, 0.5) });
    pieces.push(...grouped([p.plate, ...p.text], pivot, geometry));
  }

  if (has(c.tag)) {
    const mid = pointAlong(route, polylineLength(route) / 2);
    const block = oneLine(c, c.tag, c.body, 30, 300 * u, 0.7);
    const width = block.width + 52 * u;
    const top = mid[1] - (P.badgeH * u) / 2;
    const p = pill(c, { id: "tag", z: ROUTE_Z.badge, block, x1: mid[0] - width / 2, top, height: P.badgeH * u, padX: 26 * u, fill: c.accent, text: c.onAccent });
    const pivot = { x: mid[0], y: mid[1] };
    const geometry = moveTrack(pivot, { move: popOpaque(0), beat: introSpan(ph, 0.76, 1) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0, 0.4) });
    pieces.push(...grouped([p.plate, ...p.text], pivot, geometry));
  }
  return finish(c, pieces);
}

// ─── place-date-within-reach ───────────────────────────────────────────────

const REACH = { pin: 168, inner: [150, 48], outer: [262, 84], cardGap: 46, maxText: 560, padX: 42, padY: 30, minW: 300, badgeH: 60 } as const;
const REACH_Z = { outer: 0, inner: 1, radius: 2, pin: 3, badge: 5, card: 7, text: 8 } as const;

function withinReach(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = REACH;
  const pieces: Piece[] = [];
  const e = { x: c.centre.x, y: c.centre.y };
  const expand = (from: number, to: number): Track => moveTrack(e, { move: { pose: { scale: 0, opacity: 1 }, ease: "outQuint", fadeShare: 1 }, beat: introSpan(ph, from, to) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.35, 0.8) });
  pieces.push(shape(c, { id: "ring:outer", z: REACH_Z.outer, path: ellipsePath(0, 0, P.outer[0] * u, P.outer[1] * u), stroke: { widthPx: 5 * u, colour: mixColour(c.accent, c.panel, 0.45) }, track: expand(0.28, 0.64) }));
  pieces.push(shape(c, { id: "ring:inner", z: REACH_Z.inner, path: ellipsePath(0, 0, P.inner[0] * u, P.inner[1] * u), stroke: { widthPx: 6 * u, colour: c.accent }, track: expand(0.16, 0.52) }));
  const pinTrack = moveTrack(e, { move: pinDrop(70 * u), beat: introSpan(ph, 0, 0.32) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.55, 0.95) });
  pieces.push(...solidPin(c, { id: "pin", z: REACH_Z.pin, height: P.pin * u, track: pinTrack, body: c.accent, dot: c.panel }));

  if (has(c.detail)) {
    const edge = { x: e.x + P.outer[0] * u, y: e.y };
    pieces.push(...drawnPath({ id: "radius", z: REACH_Z.radius, points: [[e.x + 22 * u, e.y], [edge.x, edge.y]], chunks: 8, width: 5 * u, colour: c.accent, gapShare: 0.42, reveal: introSpan(ph, 0.46, 0.66), conceal: outroSpan(ph, 0.1, 0.45) }));
    const block = oneLine(c, c.detail, c.title, 32, 300 * u, 0.6);
    const width = block.width + 48 * u;
    const p = pill(c, { id: "detail", z: REACH_Z.badge, block, x1: edge.x - width / 2, top: edge.y - (P.badgeH * u) / 2, height: P.badgeH * u, padX: 24 * u, fill: c.accent, text: c.onAccent });
    const geometry = moveTrack(edge, { move: popOpaque(0), beat: introSpan(ph, 0.6, 0.84) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.05, 0.4) });
    pieces.push(...grouped([p.plate, ...p.text], edge, geometry));
  }

  const maxText = P.maxText * u;
  const name = lines(c, c.headline, c.title, 50, maxText, { lineHeight: 1.08 });
  const tag = lines(c, c.tag, c.body, 30, maxText, { lineHeight: 1.2 });
  const blocks = [name, tag].filter((block) => block.lines.length > 0);
  if (blocks.length > 0) {
    const gap = blocks.length === 2 ? 12 * u : 0;
    const contentH = blocks.reduce((sum, block) => sum + block.height, 0) + gap;
    const width = Math.max(P.minW * u, Math.max(...blocks.map((block) => block.width)) + 2 * P.padX * u);
    const height = contentH + 2 * P.padY * u;
    const top = e.y + P.outer[1] * u + P.cardGap * u;
    const centre = { x: e.x, y: top + height / 2 };
    pieces.push(shape(c, {
      id: "card",
      z: REACH_Z.card,
      path: rectAbout(width, height, 28 * u),
      fill: c.panel,
      shadow: true,
      track: moveTrack(centre, { move: { ...combine(rise(20 * u), fadeScale(0.94)), fadeShare: 0.35 }, beat: introSpan(ph, 0.58, 0.84) }, { move: shrink(0.94), beat: outroSpan(ph, 0.3, 0.68) }),
    }));
    let y = top + P.padY * u;
    const texts: TextPiece[] = [];
    for (const block of blocks) {
      const isName = block === name;
      texts.push(...textPieces(c, block, { id: isName ? "headline" : "tag", z: REACH_Z.text, x: e.x, top: y, fill: isName || name.lines.length === 0 ? c.ink : c.muted, centred: true }));
      y += block.height + gap;
    }
    pieces.push(...fadeInTurn(c, texts, introSpan(ph, 0.7, 1), outroSpan(ph, 0, 0.3)));
  }
  return finish(c, pieces);
}

// ─── place-date-save-this-date ─────────────────────────────────────────────

const CAL = { minW: 300, maxW: 476, height: 330, strip: 96, radius: 34, dayPad: 48, tick: 36, pillGap: 34, pillMax: 330 } as const;
const CAL_Z = { card: 0, strip: 1, day: 2, rings: 3, tick: 4, pill: 6 } as const;

function saveThisDate(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = CAL;
  const pieces: Piece[] = [];
  const day = oneLine(c, c.headline, c.title, 150, P.maxW * u - 2 * P.dayPad * u, 0.42);
  const W = Math.min(P.maxW * u, Math.max(P.minW * u, day.width + 2 * P.dayPad * u));
  const H = P.height * u;
  const stripH = P.strip * u;
  const cx = c.centre.x;
  const top = c.centre.y - H / 2;
  const bottom = top + H;
  const x2 = cx + W / 2;

  pieces.push(shape(c, {
    id: "card",
    z: CAL_Z.card,
    path: rectAbout(W, H, P.radius * u),
    fill: c.panel,
    shadow: true,
    track: moveTrack({ x: cx, y: c.centre.y }, { move: { ...combine(rise(24 * u), fadeScale(0.9)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.3) }, { move: shrink(0.92), beat: outroSpan(ph, 0.5, 0.95) }),
  }));
  // The month strip rolls down from the card's top edge, its month with it.
  const stripClip = dropClip({ x1: cx - W / 2 - 2 * u, y1: top - 2 * u, x2: x2 + 2 * u, y2: top + stripH + 2 * u }, introSpan(ph, 0.18, 0.42), outroSpan(ph, 0.25, 0.55));
  pieces.push(shape(c, { id: "strip", z: CAL_Z.strip, path: rectAbout(W, stripH, [P.radius * u, P.radius * u, 0, 0]), fill: c.accent, track: at(c, cx, top + stripH / 2), clip: stripClip }));
  const month = oneLine(c, c.detail, c.title, 42, W - 56 * u, 0.6, 0.1);
  pieces.push(...clipped(textPieces(c, month, { id: "detail", z: CAL_Z.day, x: cx, top: top + (stripH - cap(month)) / 2, fill: c.onAccent, centred: true }), stripClip));
  // Two binder rings over the top edge.
  for (const [index, side] of [-1, 1].entries()) {
    const ring = { x: cx + side * W * 0.27, y: top };
    const track = moveTrack(ring, { move: popOpaque(0), beat: introSpan(ph, 0.3 + 0.06 * index, 0.5 + 0.06 * index) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.2, 0.45) });
    pieces.push(shape(c, { id: `ring${index + 1}`, z: CAL_Z.rings, path: rectAbout(16 * u, 48 * u, 8 * u), fill: c.ink, track }));
  }
  // The day rises onto the settled card.
  const dayTop = (top + stripH + bottom) / 2 - cap(day) / 2;
  pieces.push(...fadeInTurn(c, textPieces(c, day, { id: "headline", z: CAL_Z.day, x: cx, top: dayTop, fill: c.ink, centred: true }), introSpan(ph, 0.36, 0.62), outroSpan(ph, 0, 0.3)));

  // The selected-date check on the lower right corner.
  const tickAt = { x: x2 - 16 * u, y: bottom - 16 * u };
  const tickTrack = moveTrack(tickAt, { move: popOpaque(0), beat: introSpan(ph, 0.58, 0.8) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.05, 0.4) });
  pieces.push(shape(c, { id: "tick", z: CAL_Z.tick, path: ellipsePath(0, 0, P.tick * u), fill: c.accent, stroke: { widthPx: 7 * u, colour: c.panel }, track: tickTrack }));
  pieces.push(shape(c, { id: "tick:mark", z: CAL_Z.tick + 1, path: c.rtl ? mirrorX(icon("check", 44 * u).body) : icon("check", 44 * u).body, fill: c.onAccent, track: tickTrack }));

  if (has(c.tag)) {
    const block = lines(c, c.tag, c.body, 34, P.pillMax * u, { lineHeight: 1.18 });
    const padX = 30 * u;
    const padY = 22 * u;
    const width = block.width + 2 * padX;
    const height = block.height + 2 * padY;
    const x1 = x2 + P.pillGap * u;
    const midY = (top + stripH + bottom) / 2;
    const box = { x1, y1: midY - height / 2, x2: x1 + width, y2: midY + height / 2 };
    const clip = growClip(box, "left", introSpan(ph, 0.72, 1), outroSpan(ph, 0, 0.4));
    const plate = shape(c, { id: "tag", z: CAL_Z.pill, path: rectAbout(width, height, 24 * u), fill: c.panel, track: at(c, x1 + width / 2, midY) });
    const text = textPieces(c, block, { id: "tag:text", z: CAL_Z.pill + 1, x: x1 + padX, top: box.y1 + padY, fill: c.ink });
    pieces.push(...clipped([plate, ...text], clip));
  }
  return finish(c, pieces);
}

/** `path` reflected about x = 0: drawn pre-reflected, a glyph survives the right-to-left reflection unflipped. */
const mirrorX = (path: readonly PathCmd[]): PathCmd[] =>
  path.map((command): PathCmd => (command[0] === "Z" ? command : command[0] === "C" ? ["C", -command[1], command[2], -command[3], command[4], -command[5], command[6]] : [command[0], -command[1], command[2]]));

// ─── place-date-weekday-marker ─────────────────────────────────────────────

const WEEK = { padX: 46, padY: 38, gap: 20, minW: 320, maxText: 600, turn: -4, enterTurn: -12, enterDx: -80, radius: 24, tagH: 54, tagGap: 22 } as const;
const WEEK_Z = { plate: 0, band: 1, text: 2, tag: 4 } as const;

function weekdayMarker(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = WEEK;
  const pieces: Piece[] = [];
  const weekday = oneLine(c, c.headline, c.title, 96, P.maxText * u, 0.54);
  const date = oneLine(c, c.detail, c.body, 38, P.maxText * u, 0.7);
  const blocks = [weekday, date].filter((block) => block.lines.length > 0);
  const gap = blocks.length === 2 ? P.gap * u : 0;
  const contentH = blocks.reduce((sum, block) => sum + block.height, 0) + gap;
  // With neither weekday nor date there is no plate: the marker band stands alone.
  const hasPlate = blocks.length > 0;
  const W = Math.max(P.minW * u, Math.max(0, ...blocks.map((block) => block.width)) + 2 * P.padX * u);
  const H = hasPlate ? Math.max(120 * u, contentH + 2 * P.padY * u) : 60 * u;
  const pivot = { x: c.centre.x, y: c.centre.y };
  const x1 = pivot.x - W / 2 + P.padX * u;
  const enter = introSpan(ph, 0, 0.4);
  const geometry: Track = {
    x: [[enter.startMs, pivot.x + P.enterDx * u], [end(enter), pivot.x, "outQuint"]],
    y: still(ph.fromMs, pivot.y),
    rz: [[enter.startMs, P.enterTurn], [end(enter), P.turn, "outQuint"]],
  };
  const plateIn = introSpan(ph, 0, 0.18);
  const plateOut = outroSpan(ph, 0.5, 0.95);
  const plate = shape(c, { id: "plate", z: WEEK_Z.plate, path: rectAbout(W, H, P.radius * u), fill: c.panel, shadow: true, track: at(c, pivot.x, pivot.y) });
  if (hasPlate) pieces.push(...grouped([plate], pivot, geometry, fadeFrames(plateIn, plateOut)));

  let y = pivot.y - contentH / 2;
  const texts: TextPiece[] = [];
  if (weekday.lines.length > 0 || !hasPlate) {
    // The marker band: a broad flat stroke across the lower part of the weekday (alone, a plate-wide stroke).
    const baseline = y + (weekday.lines[0]?.baseline ?? 0);
    const bandX1 = hasPlate ? x1 - 16 * u : pivot.x - W / 2;
    const bandX2 = hasPlate ? x1 + weekday.width + 16 * u : pivot.x + W / 2;
    const bandY1 = hasPlate ? baseline - cap(weekday) * 0.52 : pivot.y - H / 2;
    const bandY2 = hasPlate ? baseline + weekday.sizePx * 0.16 : pivot.y + H / 2;
    const band = shape(c, { id: "band", z: WEEK_Z.band, path: rectAbout(bandX2 - bandX1, bandY2 - bandY1, 6 * u), fill: mixColour(c.accent, c.panel, 0.48), track: at(c, (bandX1 + bandX2) / 2, (bandY1 + bandY2) / 2) });
    // Its clip: the band's turned bounds, wiped left to right once the plate has settled.
    const turn = (P.turn * Math.PI) / 180;
    const corners = [[bandX1, bandY1], [bandX2, bandY1], [bandX2, bandY2], [bandX1, bandY2]].map(([px, py]) => {
      const dx = px! - pivot.x;
      const dy = py! - pivot.y;
      return [pivot.x + dx * Math.cos(turn) - dy * Math.sin(turn), pivot.y + dx * Math.sin(turn) + dy * Math.cos(turn)] as const;
    });
    const box = { x1: Math.min(...corners.map((p) => p[0])) - 4 * u, y1: Math.min(...corners.map((p) => p[1])) - 4 * u, x2: Math.max(...corners.map((p) => p[0])) + 4 * u, y2: Math.max(...corners.map((p) => p[1])) + 4 * u };
    pieces.push(...grouped([{ ...band, clip: growClip(box, "left", introSpan(ph, 0.44, 0.74), outroSpan(ph, 0.05, 0.4)) }], pivot, geometry));
    if (weekday.lines.length > 0) texts.push(...textPieces(c, weekday, { id: "headline", z: WEEK_Z.text, x: x1, top: y, fill: c.ink }));
    y += weekday.height + gap;
  }
  if (date.lines.length > 0) texts.push(...textPieces(c, date, { id: "detail", z: WEEK_Z.text, x: x1, top: y, fill: weekday.lines.length > 0 ? c.muted : c.ink }));
  const turns = sequentialFades(introSpan(ph, 0.2, 0.4), outroSpan(ph, 0.15, 0.5), texts.length);
  texts.forEach((text, index) => {
    pieces.push(...grouped([text], pivot, geometry, fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut)));
  });

  if (has(c.tag)) {
    // The context pill sits under the plate's right half, turned with it, and pops once the band is down.
    const block = oneLine(c, c.tag, c.body, 28, 520 * u, 0.7);
    const tagH = P.tagH * u;
    const width = block.width + 48 * u;
    const local = { x: Math.max(-W / 2 + width / 2, W / 2 - 34 * u - width / 2), y: H / 2 + P.tagGap * u + tagH / 2 };
    const turn = (P.turn * Math.PI) / 180;
    const centre = { x: pivot.x + local.x * Math.cos(turn) - local.y * Math.sin(turn), y: pivot.y + local.x * Math.sin(turn) + local.y * Math.cos(turn) };
    const p = pill(c, { id: "tag", z: WEEK_Z.tag, block, x1: centre.x - width / 2, top: centre.y - tagH / 2, height: tagH, padX: 24 * u, fill: c.accent, text: c.onAccent });
    const track: Track = { ...moveTrack(centre, { move: popOpaque(0), beat: introSpan(ph, 0.7, 0.96) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0, 0.35) }), rz: still(ph.fromMs, P.turn) };
    pieces.push(...grouped([p.plate, ...p.text], centre, track));
  }
  return finish(c, pieces);
}

// ─── place-date-meet-us-here ───────────────────────────────────────────────

const MEET = { tab: 124, minH: 124, radius: 26, maxText: 500, padX: 36, padY: 30, minW: 260, pin: 66, tagH: 50, tagGap: 12 } as const;
const MEET_Z = { tab: 0, pin: 1, card: 3, text: 4, tag: 5 } as const;

function meetUsHere(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = MEET;
  const pieces: Piece[] = [];
  const maxText = P.maxText * u;
  const name = lines(c, c.headline, c.title, 50, maxText, { lineHeight: 1.08 });
  const detail = lines(c, c.detail, c.body, 32, maxText, { lineHeight: 1.2 });
  const blocks = [name, detail].filter((block) => block.lines.length > 0);
  const gap = blocks.length === 2 ? 10 * u : 0;
  const contentH = blocks.reduce((sum, block) => sum + block.height, 0) + gap;
  const H = Math.max(P.minH * u, contentH + 2 * P.padY * u);
  const tabW = P.tab * u;
  const r = P.radius * u;
  const tabX1 = c.centre.x;
  const tabCx = tabX1 + tabW / 2;
  const cy = c.centre.y;
  const hasCard = blocks.length > 0;

  pieces.push(shape(c, {
    id: "tab",
    z: MEET_Z.tab,
    path: rectAbout(tabW, H, hasCard ? [r, 0, 0, r] : r),
    fill: c.accent,
    track: moveTrack({ x: tabCx, y: cy }, { move: popOpaque(0), beat: introSpan(ph, 0, 0.28) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.6, 0.95) }),
  }));
  // The pin drops into the tab from above its top edge and lifts out of it at the end.
  const pinH = P.pin * u;
  const tip = { x: tabCx, y: cy + pinH / 2 };
  const lift = tip.y - (cy - H / 2);
  const pinTrack = moveTrack(tip, { move: { pose: { dy: -lift, opacity: 1 }, ease: "outBack", fadeShare: 1 }, beat: introSpan(ph, 0.26, 0.56) }, { move: { pose: { dy: -lift, opacity: 1 }, ease: "in", fadeShare: 1 }, beat: outroSpan(ph, 0.1, 0.45) });
  const tabClip: Clip = { x1: still(ph.fromMs, tabX1), y1: still(ph.fromMs, cy - H / 2), x2: still(ph.fromMs, tabX1 + tabW), y2: still(ph.fromMs, cy + H / 2) };
  pieces.push(...solidPin(c, { id: "pin", z: MEET_Z.pin, height: pinH, track: pinTrack, body: c.panel, dot: c.accent, clip: tabClip }));

  if (hasCard) {
    const width = Math.max(P.minW * u, Math.max(...blocks.map((block) => block.width)) + 2 * P.padX * u);
    const x1 = tabX1 + tabW;
    const clip = growClip({ x1, y1: cy - H / 2 - 2 * u, x2: x1 + width + 2 * u, y2: cy + H / 2 + 2 * u }, "left", introSpan(ph, 0.34, 0.68), outroSpan(ph, 0.2, 0.6));
    pieces.push(shape(c, { id: "card", z: MEET_Z.card, path: rectAbout(width, H, [0, r, r, 0]), fill: c.panel, track: at(c, x1 + width / 2, cy), clip }));
    let y = cy - contentH / 2;
    const texts: TextPiece[] = [];
    if (name.lines.length > 0) {
      texts.push(...textPieces(c, name, { id: "headline", z: MEET_Z.text, x: x1 + P.padX * u, top: y, fill: c.ink }));
      y += name.height + gap;
    }
    if (detail.lines.length > 0) texts.push(...textPieces(c, detail, { id: "detail", z: MEET_Z.text, x: x1 + P.padX * u, top: y, fill: name.lines.length > 0 ? c.muted : c.ink }));
    pieces.push(...clipped(texts, clip));
  }

  if (has(c.tag)) {
    const block = oneLine(c, c.tag, c.body, 28, 560 * u, 0.7);
    const top = cy + H / 2 + P.tagGap * u;
    const p = pill(c, { id: "tag", z: MEET_Z.tag, block, x1: tabX1, top, height: P.tagH * u, padX: 22 * u, fill: c.panel, text: c.accent });
    pieces.push(...clipped([p.plate, ...p.text], dropClip(p.box, introSpan(ph, 0.72, 0.98), outroSpan(ph, 0, 0.35))));
  }
  return finish(c, pieces);
}

// ─── place-date-date-location-rail ─────────────────────────────────────────

const RAIL = { badge: 50, textGap: 24, padR: 36, topH: 92, bottomH: 80, gap: 12, minW: 240, maxText: 520, radius: 20, tagH: 50, tagGap: 14 } as const;
const RAIL_Z = { rail: 0, railText: 1, badge: 3, tag: 5 } as const;

function dateLocationRail(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = RAIL;
  const pieces: Piece[] = [];
  const x0 = c.centre.x;
  const textX = x0 + P.badge * u + P.textGap * u;
  const date = oneLine(c, c.headline, c.title, 48, P.maxText * u, 0.62);
  const place = oneLine(c, c.detail, c.body, 40, P.maxText * u, 0.66);
  const rails = [
    { id: "headline", block: date, height: P.topH * u, fill: c.accent, text: c.onAccent, from: -1, enter: introSpan(ph, 0, 0.42) },
    { id: "detail", block: place, height: P.bottomH * u, fill: c.panel, text: c.ink, from: 1, enter: introSpan(ph, 0.1, 0.5) },
  ].filter((rail) => rail.block.lines.length > 0);
  const stackH = rails.reduce((sum, rail) => sum + rail.height, 0) + Math.max(0, rails.length - 1) * P.gap * u;
  let y = c.centre.y - stackH / 2;
  const exit = outroSpan(ph, 0.35, 0.95);
  for (const rail of rails) {
    const width = Math.max(P.minW * u, textX - x0 + rail.block.width + P.padR * u);
    const centre = { x: x0 + width / 2, y: y + rail.height / 2 };
    const box = { x1: x0, y1: y - 2 * u, x2: x0 + width + 2 * u, y2: y + rail.height + 2 * u };
    const clip: Clip = { x1: still(ph.fromMs, box.x1), y1: still(ph.fromMs, box.y1), x2: still(ph.fromMs, box.x2), y2: still(ph.fromMs, box.y2) };
    const slide = rail.from * (width + 8 * u);
    const geometry = moveTrack(centre, { move: { pose: { dx: slide, opacity: 1 }, ease: "outQuint", fadeShare: 1 }, beat: rail.enter }, { move: { pose: { dx: slide, opacity: 1 }, ease: "in", fadeShare: 1 }, beat: exit });
    const plate = shape(c, { id: `${rail.id}:rail`, z: RAIL_Z.rail, path: rectAbout(width, rail.height, P.radius * u), fill: rail.fill, track: at(c, centre.x, centre.y) });
    const text = textPieces(c, rail.block, { id: rail.id, z: RAIL_Z.railText, x: textX, top: centre.y - cap(rail.block) / 2, fill: rail.text });
    pieces.push(...clipped(grouped([plate, ...text], centre, geometry), clip));
    y += rail.height + P.gap * u;
  }

  // The pin badge bridges the rails' left ends.
  // Centred on the gap between two rails, else on the one rail there is.
  const badgeAt = { x: x0, y: rails.length === 2 ? c.centre.y - stackH / 2 + rails[0]!.height + (P.gap * u) / 2 : c.centre.y };
  const badgeTrack = moveTrack(badgeAt, { move: popOpaque(0), beat: introSpan(ph, 0.44, 0.7) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.1, 0.45) });
  pieces.push(shape(c, { id: "badge", z: RAIL_Z.badge, path: ellipsePath(0, 0, P.badge * u), fill: c.panel, stroke: { widthPx: 6 * u, colour: c.accent }, track: badgeTrack }));
  const pinH = 54 * u;
  const pinTip = { x: badgeAt.x, y: badgeAt.y + pinH / 2 };
  const pinTrack = moveTrack(pinTip, { move: popOpaque(0), beat: introSpan(ph, 0.5, 0.76) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.05, 0.38) });
  pieces.push(...solidPin(c, { id: "pin", z: RAIL_Z.badge + 1, height: pinH, track: pinTrack, body: c.accent, dot: c.panel }));

  if (has(c.tag)) {
    const block = oneLine(c, c.tag, c.body, 28, 560 * u, 0.7);
    const top = Math.max(c.centre.y + stackH / 2, c.centre.y + P.badge * u) + P.tagGap * u;
    const p = pill(c, { id: "tag", z: RAIL_Z.tag, block, x1: textX - 22 * u, top, height: P.tagH * u, padX: 22 * u, fill: mixColour(c.panel, c.accent, 0.16), text: c.ink });
    pieces.push(...clipped([p.plate, ...p.text], growClip(p.box, "left", introSpan(ph, 0.7, 1), outroSpan(ph, 0, 0.35))));
  }
  return finish(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "place-date-here-in-one-line": hereInOneLine,
  "place-date-pin-with-a-note": pinWithANote,
  "place-date-from-here-to-there": fromHereToThere,
  "place-date-within-reach": withinReach,
  "place-date-save-this-date": saveThisDate,
  "place-date-weekday-marker": weekdayMarker,
  "place-date-meet-us-here": meetUsHere,
  "place-date-date-location-rail": dateLocationRail,
};

export const placeDateProgram: GraphicProgram = {
  family: "place-date",
  build: (input) => (VARIANTS[input.variant] ?? hereInOneLine)(input),
};
