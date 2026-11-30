import { ellipsePath, type Frames, type PathCmd, type Piece, roundedRectPath, type ShapePiece, type TextPiece, type Track } from "@narriflow/caption-scene";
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
  fade,
  fadeScale,
  type GraphicFace,
  graphicFace,
  icon,
  inTurn,
  introSpan,
  layeredTracks,
  mirrorPieces,
  mixColour,
  moveTrack,
  mutedText,
  neutralTrack,
  originFor,
  outroSpan,
  panel,
  type Phases,
  phases,
  polar,
  popOpaque,
  restBox,
  ribbonTailPath,
  rise,
  roundedPolygonPath,
  shrink,
  shrinkOpaque,
  sink,
  softShadow,
  type TextBlock,
  textBlock,
  wholeWordBlock,
  wipeClip,
} from "../kit";

/**
 * award-badge: a creator-authored badge, announcement or availability ticket (families.md §39). One
 * label (`title`), a context line of up to three lines (`detail`) and a short extra label (`tag`: a
 * year, a date or a count). Seven layouts, one program:
 *
 * - `verified-ribbon`: a scalloped badge grows from a dot inside a card, its inner ring draws round,
 *   a two-stroke check draws, ribbon tails drop under it; tag chip, title and context reveal beside it.
 * - `award-burst`: an angular rosette settles from one turn with the title inside; its inner ring
 *   draws, a tag pill pops on its upper corner and the context plate pops below it.
 * - `open-for-bookings-sign`: a nail, then two straps extend down; the sign hangs from them and swings
 *   level; title, then context and a date chip reveal on it.
 * - `mini-feature-toggle`: the feature pill extends from its start; below it, a switch's knob travels
 *   to the active end while the track takes the accent; tag and context settle beside the switch.
 * - `limited-seats-ticket`: a ribbon with folded tails slides out of a mask, the count pill drops onto
 *   its corner and a dark context strip unrolls below.
 * - `fold-corner-play-label`: a folded corner pops, the play sticker grows out of it onto a label card;
 *   the title reveals, the play triangle nudges once, then context and tag settle.
 * - `certified-note`: a certificate grows from its folded corner, its title, rule and up to three
 *   context lines wipe in, then a seal with ribbon tails and the tag land in its own column.
 *
 * Blank text collapses its row; marks, plates and frames keep a minimum size, so an empty graphic still
 * shows its badge. A right-to-left first field mirrors the side-by-side layouts (checks stay upright).
 *
 * Stacking (kit/stacking.ts): every mark, chip and plate that sits on or crosses another piece moves
 * by scale, clip or slide at full opacity; the one shadowed surface per layout fades only while
 * nothing translucent overlaps it, and text fades only on an opaque surface, neighbouring lines in
 * turn (`inTurn`). Every track settles by the intro's end and holds still until the outro, whatever
 * fields are blank. At 68% Y the rest box stays within 480u tall (families.md) and 900u wide.
 */

type Pt = { readonly x: number; readonly y: number };
type Rect = { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number };

/** Intro and outro per layout (ms before `phases` compression). Each stays within 800 ms. */
export const AWARD_BADGE_TIMING: Readonly<Record<string, { readonly introMs: number; readonly outroMs: number }>> = {
  "award-badge-verified-ribbon": { introMs: 800, outroMs: 320 },
  "award-badge-award-burst": { introMs: 700, outroMs: 320 },
  "award-badge-open-for-bookings-sign": { introMs: 800, outroMs: 340 },
  "award-badge-mini-feature-toggle": { introMs: 760, outroMs: 320 },
  "award-badge-limited-seats-ticket": { introMs: 720, outroMs: 320 },
  "award-badge-fold-corner-play-label": { introMs: 760, outroMs: 320 },
  "award-badge-certified-note": { introMs: 800, outroMs: 340 },
};
const DEFAULT_TIMING = { introMs: 760, outroMs: 320 } as const;

const Z = { surface: 0, back: 2, plate: 4, mark: 6, markInk: 8, text: 10, chip: 12, chipText: 13, top: 15 } as const;

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly ph: Phases;
  readonly c: Pt;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly onAccent: string;
  /** Ribbon tails and folds: the accent pulled towards the text colour. */
  readonly deep: string;
  readonly muted: string;
  /** The accent where it reads on the panel, else the text colour. */
  readonly accentOnPanel: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly titleText: string;
  readonly detailText: string;
  readonly tagText: string;
}

function context(input: GraphicBuildInput): Ctx {
  const panelColour = input.colours.panel!;
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  const body = input.fonts.body ?? "Inter";
  return {
    input,
    u: input.u,
    ph: phases(input.fromMs, input.toMs, AWARD_BADGE_TIMING[input.variant] ?? DEFAULT_TIMING),
    c: input.centerPx,
    panel: panelColour,
    ink,
    accent,
    onAccent: contrastText(accent),
    deep: mixColour(accent, ink, 0.32),
    muted: mutedText(ink, panelColour, 0.34),
    accentOnPanel: contrastRatio(accent, panelColour) >= 3 ? accent : ink,
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(body),
    bodyBold: graphicFace(body, "bold"),
    titleText: input.fields.title?.text ?? "",
    detailText: input.fields.detail?.text ?? "",
    tagText: input.fields.tag?.text ?? "",
  };
}

// ——— Shared helpers ———

const span = (ctx: Ctx, start: number, end: number): Beat => introSpan(ctx.ph, start, Math.min(1, end));
/** Outro shares, all done by 94% of the outro: a scaled-down piece is gone, not a speck, at the last frame. */
const out = (ctx: Ctx, start: number, end: number): Beat => outroSpan(ctx.ph, start * 0.94, Math.min(1, end) * 0.94);
const startOf = (ctx: Ctx, share: number) => introSpan(ctx.ph, share, share).startMs;
const endOf = (beat: Beat) => beat.startMs + beat.durMs;
const has = (block: TextBlock) => block.lines.length > 0;
const capOf = (block: TextBlock) => block.font.capHeight * block.sizePx;

function block(ctx: Ctx, text: string, font: GraphicFace, size: number, min: number, maxWidth: number, lines = 1, lineHeight = 1.2): TextBlock {
  return balanced(ctx, textBlock({ text, font, sizePx: size * ctx.u, minSizePx: min * ctx.u, maxWidth: Math.max(maxWidth, 40 * ctx.u), maxLines: lines, lineHeight }, ctx.input.measure), text, lines, lineHeight);
}

/**
 * `wrapped` rewrapped as narrow as it goes on the same number of lines at the same size, so a block
 * never leaves one short word or character alone on its last line ("…editing / ti" → "…/ editing ti").
 * Still `textBlock` only; a narrower width that breaks a word mid-word is not taken.
 */
function balanced(ctx: Ctx, wrapped: TextBlock, text: string, lines: number, lineHeight: number): TextBlock {
  if (wrapped.lines.length < 2 || wrapped.truncated) return wrapped;
  let best = wrapped;
  for (let width = wrapped.width * 0.95; width >= wrapped.width * 0.4; width *= 0.95) {
    const narrower = textBlock({ text, font: wrapped.font, sizePx: wrapped.sizePx, maxWidth: width, maxLines: lines, lineHeight, letterSpacingEm: wrapped.letterSpacingEm }, ctx.input.measure);
    if (narrower.lines.length !== wrapped.lines.length || narrower.truncated || (breaksWord(narrower) && !breaksWord(wrapped))) break;
    best = narrower;
  }
  return best;
}

/** The reading direction of the graphic: its first non-blank text. */
function rightToLeft(...blocks: readonly TextBlock[]): boolean {
  return blocks.find(has)?.direction === "rtl";
}

/** A stack of text rows: each row's top below `top`, and the stack's height (blank rows take no room). */
function stack(rows: readonly { readonly height: number; readonly gap: number }[]): { tops: number[]; height: number } {
  const tops: number[] = [];
  let height = 0;
  let pending = 0;
  for (const row of rows) {
    if (row.height > 0 && height > 0) height += pending;
    tops.push(height);
    if (row.height > 0) {
      height += row.height;
      pending = row.gap;
    }
  }
  return { tops, height };
}

interface LineOptions {
  readonly id: string;
  readonly block: TextBlock;
  /** The block's top (first cap top), canvas px. */
  readonly top: number;
  readonly x1: number;
  readonly x2: number;
  /** `left`: every line against `x1` (a layout mirrored later for right-to-left text); `center`. */
  readonly align: "left" | "center";
  readonly fill: string;
  readonly z?: number;
  /** Each line's geometry about its anchor. */
  readonly geometry: (anchor: Pt) => Track;
  /** An origin for a line whose pivot is elsewhere (a swinging sign). */
  readonly origin?: (anchor: Pt) => { dx: number; dy: number };
  readonly clip?: (index: number) => TextPiece["clip"];
}

function linePieces(ctx: Ctx, options: LineOptions): TextPiece[] {
  return options.block.lines.map((line, index) => {
    const anchor = { x: options.align === "center" ? (options.x1 + options.x2) / 2 : options.x1, y: options.top + line.baseline };
    const piece = blockTextPiece(options.block, {
      id: options.block.lines.length > 1 ? `${options.id}:${index}` : options.id,
      z: options.z ?? Z.text,
      fromMs: ctx.input.fromMs,
      toMs: ctx.input.toMs,
      text: line.text,
      fill: options.fill,
      anchor: options.align === "center" ? "baseline-center" : "baseline-left",
      track: options.geometry(anchor),
      ...(options.origin ? { origin: options.origin(anchor) } : {}),
      language: ctx.input.language,
    });
    const clip = options.clip?.(index);
    return clip ? { ...piece, clip } : piece;
  });
}

/** Rising text that fades in on an opaque surface and sinks out. */
const risingText = (ctx: Ctx, distance: number, enter: Beat, exit: Beat) => (anchor: Pt): Track =>
  moveTrack(anchor, { move: rise(distance * ctx.u), beat: enter }, { move: combine(sink(8 * ctx.u), fade()), beat: exit });

/** An opaque pop about `pivot`, optionally turning from `fromDeg`; it shrinks away on `exit`. */
function popTrack(pivot: Pt, enter: Beat, exit: Beat, from = 0, turn?: { readonly fromDeg: number; readonly exitDeg?: number; readonly restDeg?: number }): Track {
  const track = moveTrack(pivot, { move: popOpaque(from), beat: enter }, { move: shrinkOpaque(), beat: exit });
  if (!turn) return track;
  const rest = turn.restDeg ?? 0;
  return {
    ...track,
    rz: [
      [enter.startMs, rest + turn.fromDeg],
      [endOf(enter), rest, "outBack"],
      ...(turn.exitDeg !== undefined ? ([[exit.startMs, rest], [endOf(exit), rest + turn.exitDeg, "in"]] as const) : []),
    ],
  };
}

interface ChipLayout {
  readonly block: TextBlock;
  readonly width: number;
  readonly height: number;
}

function chipLayout(ctx: Ctx, text: string, size: number, maxWidth: number, padX: number, padY: number, min = size * 0.8): ChipLayout {
  const b = block(ctx, text, ctx.bodyBold, size, min, maxWidth - 2 * padX * ctx.u);
  return { block: b, width: has(b) ? b.width + 2 * padX * ctx.u : 0, height: has(b) ? capOf(b) + 2 * padY * ctx.u : 0 };
}

/** A chip (pill and its one line) on a shared track: both opaque, so it may cross any edge. */
function chipPieces(ctx: Ctx, id: string, chip: ChipLayout, centre: Pt, fill: string, ink: string, track: Track, z: number = Z.chip): Piece[] {
  const line = chip.block.lines[0];
  if (!line) return [];
  const cap = capOf(chip.block);
  return [
    panel({ id, z, fromMs: ctx.input.fromMs, toMs: ctx.input.toMs, width: chip.width, height: chip.height, radius: chip.height / 2, fill, track }),
    blockTextPiece(chip.block, {
      id: `${id}:text`,
      z: z + 1,
      fromMs: ctx.input.fromMs,
      toMs: ctx.input.toMs,
      text: line.text,
      fill: ink,
      anchor: "baseline-center",
      track,
      origin: originFor(centre, { x: centre.x, y: centre.y + cap / 2 }),
      language: ctx.input.language,
    }),
  ];
}

/**
 * A scalloped disc of radius `r` (to the valleys) centred on (0, 0): `count` round lobes bulging about
 * `depth` beyond it, one closed clockwise contour.
 */
export function scallopPath(r: number, depth: number, count: number): PathCmd[] {
  const step = 360 / count;
  const reach = r + depth * 1.33;
  const path: PathCmd[] = [];
  for (let index = 0; index < count; index++) {
    const a0 = -90 + index * step;
    const a1 = a0 + step;
    const p0 = polar(0, 0, r, a0);
    const p1 = polar(0, 0, r, a1);
    const c1 = polar(0, 0, reach, a0 + step * 0.16);
    const c2 = polar(0, 0, reach, a1 - step * 0.16);
    if (index === 0) path.push(["M", p0.x, p0.y]);
    path.push(["C", c1.x, c1.y, c2.x, c2.y, p1.x, p1.y]);
  }
  path.push(["Z"]);
  return path;
}

/** An angular rosette: a `points`-pointed star with softened corners, centred on (0, 0). */
function rosettePath(r: number, points: number, innerRatio: number, round: number): PathCmd[] {
  const corners: [number, number][] = [];
  for (let index = 0; index < points * 2; index++) {
    const point = polar(0, 0, index % 2 === 0 ? r : r * innerRatio, -90 + (index * 180) / points);
    corners.push([point.x, point.y]);
  }
  return roundedPolygonPath(corners, round);
}

/** A play triangle `size` px tall, pointing right, centred on its ink box. */
function playPath(size: number): PathCmd[] {
  const h = size / 2;
  return roundedPolygonPath([[-h * 0.82, -h], [h * 1.02, 0], [-h * 0.82, h]], size * 0.12);
}

/**
 * The two strokes of a check `r` across (the badge's inner radius), centred on (0, 0): the short
 * stroke down to the joint, the long one up from it.
 */
function checkStrokes(r: number, width: number): { a: Pt; joint: Pt; b: Pt; short: PathCmd[]; long: PathCmd[] } {
  const a = { x: -0.44 * r, y: 0.02 * r };
  const joint = { x: -0.12 * r, y: 0.34 * r };
  const b = { x: 0.46 * r, y: -0.28 * r };
  return { a, joint, b, short: capsulePath(a.x, a.y, joint.x, joint.y, width), long: capsulePath(joint.x, joint.y, b.x, b.y, width) };
}

/** Ring draw-on: arc states round an annulus about (0, 0), each a piece on `track`, starting at the top. */
function drawnRing(ctx: Ctx, id: string, outer: number, inner: number, beat: Beat, track: Track, colour: string, z: number, maxStates = 10): ShapePiece[] {
  return arcStates({ startMs: beat.startMs, durMs: beat.durMs, endMs: ctx.input.toMs, ease: "inOut", maxStates }).map((state, index) => ({
    id: `${id}:${index}`,
    kind: "shape",
    z,
    fromMs: state.fromMs,
    toMs: state.toMs,
    track,
    path: capsuleArcPath(0, 0, outer, inner, -90, -90 + 360 * state.progress),
    fill: { colour },
  }));
}

/** Two ribbon tails hanging from a disc at `centre`, growing out of their attach points. */
function ribbonTails(ctx: Ctx, id: string, centre: Pt, size: { readonly width: number; readonly length: number; readonly notch: number; readonly angle: number; readonly attachX: number; readonly attachY: number }, enter: Beat, exit: Beat, colour: string, z: number): ShapePiece[] {
  const u = ctx.u;
  const scale: Frames = [[enter.startMs, 0], [endOf(enter), 1, "outBack"], [exit.startMs, 1], [endOf(exit), 0, "in"]];
  return ([-1, 1] as const).map((side) => ({
    id: `${id}:${side < 0 ? "left" : "right"}`,
    kind: "shape",
    z,
    fromMs: ctx.input.fromMs,
    toMs: ctx.input.toMs,
    track: { x: [[ctx.input.fromMs, centre.x + side * size.attachX * u]], y: [[ctx.input.fromMs, centre.y + size.attachY * u]], rz: [[ctx.input.fromMs, -side * size.angle]], sx: scale, sy: scale },
    path: ribbonTailPath(size.width * u, size.length * u, size.notch * u),
    fill: { colour },
  }));
}

/** How far below its attach point a tail turned by `angle` reaches, design units. */
const tailReach = (size: { readonly width: number; readonly length: number; readonly angle: number }) => {
  const angle = (size.angle * Math.PI) / 180;
  return size.length * Math.cos(angle) + (size.width / 2) * Math.sin(angle);
};

/**
 * `pieces` mirrored about `axis` for a right-to-left graphic, except glyphs that must stay upright
 * (checks): those are reflected back about their own resting x, landing at the mirrored place.
 * Upright pieces must not move in x.
 */
function mirrored(ctx: Ctx, pieces: readonly Piece[], axis: number, upright: (piece: Piece) => boolean): Piece[] {
  return mirrorPieces(pieces, axis, ctx.input.measure).map((piece) => (upright(piece) ? mirrorPieces([piece], piece.track.x?.[0]?.[1] ?? axis, ctx.input.measure)[0]! : piece));
}

const result = (ctx: Ctx, pieces: Piece[]): GraphicBuildResult => ({ pieces, box: restBox(pieces, ctx.input.measure, ctx.ph, ctx.c) });

/** A card that rises and settles, opaque early in its beat; it shrinks and fades last. */
function cardTrack(ctx: Ctx, centre: Pt, enter: Beat, exit: Beat): Track {
  return moveTrack(centre, { move: { ...combine(rise(36 * ctx.u), fadeScale(0.95)), fadeShare: 0.35 }, beat: enter }, { move: shrink(0.95), beat: exit });
}

// ——— verified-ribbon ———

const VR = {
  disc: 78,
  depth: 7,
  scallops: 16,
  ringOuter: 62,
  ringInner: 57,
  check: 11,
  padX: 44,
  padY: 38,
  gap: 40,
  radius: 34,
  textMax: 500,
  chip: { size: 26, padX: 16, padY: 11, gap: 18 },
  titleGap: 16,
} as const;
const VR_TAIL = { width: 40, length: 80, notch: 15, angle: 17, attachX: 26, attachY: 36 } as const;

function verifiedRibbon(ctx: Ctx): GraphicBuildResult {
  const { u, c, input } = ctx;
  const chip = chipLayout(ctx, ctx.tagText, VR.chip.size, VR.textMax * u, VR.chip.padX, VR.chip.padY);
  const titleB = block(ctx, ctx.titleText, ctx.title, 58, 40, VR.textMax * u, 2, 1.04);
  const detailB = block(ctx, ctx.detailText, ctx.body, 32, 26, VR.textMax * u, 2, 1.22);
  const textWidth = Math.max(chip.width, titleB.width, detailB.width);
  const rows = stack([{ height: chip.height, gap: VR.chip.gap * u }, { height: titleB.height, gap: VR.titleGap * u }, { height: detailB.height, gap: 0 }]);

  const discOuter = (VR.disc + VR.depth) * u;
  const markWidth = 2 * discOuter;
  const markTop = -discOuter;
  const markBottom = (VR_TAIL.attachY + tailReach(VR_TAIL)) * u;
  const markHeight = markBottom - markTop;
  const cardWidth = 2 * VR.padX * u + markWidth + (textWidth > 0 ? VR.gap * u + textWidth : 0);
  const cardHeight = 2 * VR.padY * u + Math.max(markHeight, rows.height);
  const left = c.x - cardWidth / 2;
  const discCentre = { x: left + VR.padX * u + discOuter, y: c.y - markHeight / 2 - markTop };
  const textX = left + VR.padX * u + markWidth + VR.gap * u;
  const textTop = c.y - rows.height / 2;

  const pieces: Piece[] = [];
  pieces.push(panel({ id: "card", z: Z.surface, fromMs: input.fromMs, toMs: input.toMs, width: cardWidth, height: cardHeight, radius: VR.radius * u, fill: ctx.panel, shadow: softShadow(u), track: cardTrack(ctx, c, span(ctx, 0, 0.5), out(ctx, 0.55, 1)) }));

  // The badge: a dot that holds a beat, then grows with a turn; disc, ring and check share its track.
  const dotAt = span(ctx, 0.12, 0.2);
  const grow = span(ctx, 0.26, 0.56);
  const leave = out(ctx, 0.28, 0.62);
  const scale: Frames = [[dotAt.startMs, 0], [endOf(dotAt), 0.16, "out"], [grow.startMs, 0.16], [endOf(grow), 1, "outBack"], [leave.startMs, 1], [endOf(leave), 0, "in"]];
  const badge: Track = { x: [[input.fromMs, discCentre.x]], y: [[input.fromMs, discCentre.y]], sx: scale, sy: scale, rz: [[grow.startMs, -50], [endOf(grow), 0, "out"]] };
  pieces.push(...ribbonTails(ctx, "tail", discCentre, VR_TAIL, span(ctx, 0.44, 0.7), out(ctx, 0.12, 0.42), ctx.deep, Z.back));
  pieces.push({ id: "badge", kind: "shape", z: Z.mark, fromMs: input.fromMs, toMs: input.toMs, track: badge, path: scallopPath(VR.disc * u, VR.depth * u, VR.scallops), fill: { colour: ctx.accent } });
  pieces.push(...drawnRing(ctx, "ring", VR.ringOuter * u, VR.ringInner * u, span(ctx, 0.48, 0.72), badge, ctx.onAccent, Z.markInk));
  const check = checkStrokes(VR.ringInner * u, VR.check * u);
  const half = (VR.check / 2) * u;
  const at = (p: Pt) => ({ x: discCentre.x + p.x, y: discCentre.y + p.y });
  const a = at(check.a);
  const j = at(check.joint);
  const b = at(check.b);
  const shortBox: Rect = { x1: a.x - half - 1, y1: a.y - half - 1, x2: j.x + half + 1, y2: j.y + half + 1 };
  const longBox: Rect = { x1: j.x - half - 1, y1: b.y - half - 1, x2: b.x + half + 1, y2: j.y + half + 1 };
  pieces.push({ id: "check:short", kind: "shape", z: Z.markInk, fromMs: input.fromMs, toMs: input.toMs, track: badge, path: check.short, fill: { colour: ctx.onAccent }, clip: wipeClip(shortBox, "left", span(ctx, 0.64, 0.74), null, "in") });
  pieces.push({ id: "check:long", kind: "shape", z: Z.markInk, fromMs: input.fromMs, toMs: input.toMs, track: badge, path: check.long, fill: { colour: ctx.onAccent }, clip: wipeClip(longBox, "left", span(ctx, 0.74, 0.9), null, "out") });

  // Text column: the tag chip pops, title and context rise and fade in turn on the opaque card.
  const textExit = out(ctx, 0, 0.45);
  if (has(chip.block)) {
    const chipCentre = { x: textX + chip.width / 2, y: textTop + rows.tops[0]! + chip.height / 2 };
    const tint = mixColour(ctx.accent, ctx.panel, 0.86);
    const chipInk = contrastRatio(ctx.accent, tint) >= 3 ? ctx.accent : ctx.ink;
    pieces.push(...chipPieces(ctx, "tag", chip, chipCentre, tint, chipInk, popTrack(chipCentre, span(ctx, 0.52, 0.78), out(ctx, 0.1, 0.4))));
  }
  const textIn = span(ctx, 0.56, 0.98);
  const textLines = [
    ...linePieces(ctx, { id: "title", block: titleB, top: textTop + rows.tops[1]!, x1: textX, x2: textX + textWidth, align: "left", fill: ctx.ink, geometry: risingText(ctx, 16, textIn, textExit) }),
    ...linePieces(ctx, { id: "detail", block: detailB, top: textTop + rows.tops[2]!, x1: textX, x2: textX + textWidth, align: "left", fill: ctx.muted, geometry: risingText(ctx, 16, textIn, textExit) }),
  ];
  pieces.push(...inTurn(textLines, textIn, textExit));

  const rtl = rightToLeft(titleB, detailB, chip.block);
  return result(ctx, rtl ? mirrored(ctx, pieces, c.x, (piece) => piece.id.startsWith("check:")) : pieces);
}

// ——— award-burst ———

const AB = {
  r: 150,
  points: 18,
  innerRatio: 0.88,
  round: 4,
  ringOuter: 124,
  ringInner: 119,
  titleWidth: 196,
  plate: { size: 32, min: 26, padX: 30, padY: 22, radius: 26, maxWidth: 560, minWidth: 280, overlap: 34 },
  tag: { size: 28, padX: 20, padY: 13, maxWidth: 220, angle: 40, reach: 0.8, tilt: 8 },
} as const;

function awardBurst(ctx: Ctx): GraphicBuildResult {
  const { u, c, input } = ctx;
  const r = AB.r * u;
  const titleB = balanced(ctx, wholeWordBlock({ text: ctx.titleText, font: ctx.title, sizePx: 54 * u, minSizePx: 30 * u, maxWidth: AB.titleWidth * u, maxLines: 3, lineHeight: 1.04 }, input.measure), ctx.titleText, 3, 1.04);
  const plateInner = AB.plate.maxWidth * u - 2 * AB.plate.padX * u;
  const detailB = block(ctx, ctx.detailText, ctx.body, AB.plate.size, AB.plate.min, plateInner, 2, 1.2);
  const plateWidth = Math.max(AB.plate.minWidth * u, detailB.width + 2 * AB.plate.padX * u);
  const plateHeight = has(detailB) ? detailB.height + 2 * AB.plate.padY * u : 0;
  const tag = chipLayout(ctx, ctx.tagText, AB.tag.size, AB.tag.maxWidth * u, AB.tag.padX, AB.tag.padY);

  // The rosette and the plate overlapping its foot are centred together.
  const below = has(detailB) ? r - AB.plate.overlap * u + plateHeight : r;
  const centre = { x: c.x, y: c.y - (below - r) / 2 };
  const pieces: Piece[] = [];

  const settle = span(ctx, 0, 0.56);
  const leave = out(ctx, 0.38, 1);
  const rosette = popTrack(centre, settle, leave, 0, { fromDeg: -70, exitDeg: 24 });
  pieces.push({ id: "rosette", kind: "shape", z: Z.mark, fromMs: input.fromMs, toMs: input.toMs, track: rosette, path: rosettePath(r, AB.points, AB.innerRatio, AB.round * u), fill: { colour: ctx.accent }, shadows: [softShadow(u, 0.2)] });
  pieces.push(...drawnRing(ctx, "ring", AB.ringOuter * u, AB.ringInner * u, span(ctx, 0.42, 0.72), rosette, ctx.onAccent, Z.markInk));

  const textExit = out(ctx, 0, 0.36);
  if (has(titleB)) {
    const top = centre.y - titleB.height / 2 + 0.12 * titleB.sizePx;
    const enter = span(ctx, 0.5, 0.86);
    pieces.push(...inTurn(linePieces(ctx, { id: "title", block: titleB, top, x1: centre.x, x2: centre.x, align: "center", fill: ctx.onAccent, geometry: risingText(ctx, 10, enter, textExit) }), enter, textExit));
  } else {
    // No label: a star holds the rosette's centre.
    pieces.push({ id: "star", kind: "shape", z: Z.markInk, fromMs: input.fromMs, toMs: input.toMs, track: popTrack(centre, span(ctx, 0.5, 0.8), out(ctx, 0.1, 0.4)), path: icon("star", 96 * u).body, fill: { colour: ctx.onAccent } });
  }

  if (has(detailB)) {
    const plateCentre = { x: centre.x, y: centre.y + r - AB.plate.overlap * u + plateHeight / 2 };
    const plateTrack = moveTrack(plateCentre, { move: combine(popOpaque(0), { pose: { dy: 18 * u }, ease: "outBack", fadeShare: 1 }), beat: span(ctx, 0.46, 0.76) }, { move: shrinkOpaque(), beat: out(ctx, 0.26, 0.6) });
    pieces.push(panel({ id: "plate", z: Z.chip, fromMs: input.fromMs, toMs: input.toMs, width: plateWidth, height: plateHeight, radius: AB.plate.radius * u, fill: ctx.panel, track: plateTrack }));
    const enter = span(ctx, 0.66, 0.98);
    const top = plateCentre.y - plateHeight / 2 + AB.plate.padY * u;
    pieces.push(...inTurn(linePieces(ctx, { id: "detail", block: detailB, top, x1: centre.x, x2: centre.x, align: "center", fill: ctx.ink, z: Z.chipText, geometry: risingText(ctx, 8, enter, textExit) }), enter, textExit));
  }

  if (has(tag.block)) {
    const rtl = rightToLeft(titleB, detailB, tag.block);
    const side = rtl ? -1 : 1;
    const anchor = polar(centre.x, centre.y, r * AB.tag.reach, rtl ? 180 + AB.tag.angle : -AB.tag.angle);
    // Keep the pill's far end clear of the rosette's side: it sits on the upper corner, not beyond it.
    const tagCentre = { x: anchor.x + side * Math.max(0, tag.width / 2 - 60 * u) * 0.5, y: anchor.y };
    const track = { ...popTrack(tagCentre, span(ctx, 0.6, 0.86), out(ctx, 0, 0.34)), rz: [[input.fromMs, side * AB.tag.tilt]] as Frames };
    pieces.push(...chipPieces(ctx, "tag", tag, tagCentre, ctx.panel, ctx.accentOnPanel, track, Z.top));
  }
  return result(ctx, pieces);
}

// ——— open-for-bookings-sign ———

const SIGN = {
  minWidth: 420,
  maxWidth: 720,
  padX: 48,
  padTop: 40,
  padBottom: 36,
  radius: 28,
  ruleGap: 18,
  rule: { width: 56, height: 4 },
  chipGap: 20,
  drop: 72,
  inset: 64,
  strap: 6,
  nail: 12,
  tilt: -14,
} as const;

function openForBookingsSign(ctx: Ctx): GraphicBuildResult {
  const { u, c, input } = ctx;
  const inner = (SIGN.maxWidth - 2 * SIGN.padX) * u;
  const titleB = block(ctx, ctx.titleText, ctx.title, 60, 40, inner, 2, 1.04);
  const detailB = block(ctx, ctx.detailText, ctx.body, 32, 26, inner, 2, 1.2);
  const chip = chipLayout(ctx, ctx.tagText, 28, inner, 20, 13);
  const ruleH = has(titleB) && (has(detailB) || has(chip.block)) ? SIGN.rule.height * u : 0;
  const rows = stack([
    { height: titleB.height, gap: SIGN.ruleGap * u },
    { height: ruleH, gap: SIGN.ruleGap * u },
    { height: detailB.height, gap: SIGN.chipGap * u },
    { height: chip.height, gap: 0 },
  ]);
  const signWidth = Math.min(SIGN.maxWidth * u, Math.max(SIGN.minWidth * u, Math.max(titleB.width, detailB.width, chip.width) + 2 * SIGN.padX * u));
  const signHeight = Math.max(150 * u, rows.height + (SIGN.padTop + SIGN.padBottom) * u);
  const total = SIGN.nail * u + SIGN.drop * u + signHeight;
  const nail = { x: c.x, y: c.y - total / 2 + SIGN.nail * u };
  const signTop = nail.y + SIGN.drop * u;
  const signCentre = { x: c.x, y: signTop + signHeight / 2 };
  const contentTop = signTop + (signHeight - rows.height) / 2;

  // One swing for the whole assembly, about the nail: straps and sign arrive tilted and swing level.
  const swing: Frames = [[startOf(ctx, 0.3), SIGN.tilt], [startOf(ctx, 0.54), 6, "inOut"], [startOf(ctx, 0.72), -2.5, "inOut"], [startOf(ctx, 0.88), 0, "inOut"]];
  const hung = (scale: Frames | null, opacity?: Frames): Track => ({ x: [[input.fromMs, nail.x]], y: [[input.fromMs, nail.y]], rz: swing, ...(scale ? { sx: scale, sy: scale } : {}), ...(opacity ? { o: opacity } : {}) });
  const scaleFrames = (enter: Beat, exit: Beat, from = 0): Frames => [[enter.startMs, from], [endOf(enter), 1, "outBack"], [exit.startMs, 1], [endOf(exit), 0, "in"]];
  const about = (anchor: Pt) => originFor(nail, anchor);

  const pieces: Piece[] = [];
  const strapScale = scaleFrames(span(ctx, 0.06, 0.3), out(ctx, 0.46, 0.84));
  const corner = signWidth / 2 - SIGN.inset * u;
  for (const side of [-1, 1] as const) {
    pieces.push({ id: `strap:${side < 0 ? "left" : "right"}`, kind: "shape", z: Z.back, fromMs: input.fromMs, toMs: input.toMs, track: hung(strapScale), path: capsulePath(0, 0, side * corner, SIGN.drop * u + 10 * u, SIGN.strap * u), fill: { colour: ctx.panel } });
  }
  const nailTrack = popTrack(nail, span(ctx, 0, 0.16), out(ctx, 0.7, 1));
  pieces.push({ id: "nail", kind: "shape", z: Z.top, fromMs: input.fromMs, toMs: input.toMs, track: nailTrack, path: ellipsePath(0, 0, SIGN.nail * u), fill: { colour: ctx.panel } });
  pieces.push({ id: "nail:head", kind: "shape", z: Z.top + 1, fromMs: input.fromMs, toMs: input.toMs, track: nailTrack, path: ellipsePath(0, 0, SIGN.nail * 0.42 * u), fill: { colour: ctx.ink } });

  // The sign grows down from the nail, opaque, then swings with the straps.
  const signScale = scaleFrames(span(ctx, 0.16, 0.42), out(ctx, 0.34, 0.74));
  pieces.push({ ...panel({ id: "sign", z: Z.plate, fromMs: input.fromMs, toMs: input.toMs, width: signWidth, height: signHeight, radius: SIGN.radius * u, fill: ctx.accent, shadow: softShadow(u, 0.24), track: hung(signScale), origin: about(signCentre) }) });

  // Text rides the swing (pivot at the nail) and fades on the opaque sign.
  const textExit = out(ctx, 0, 0.32);
  const textIn = span(ctx, 0.5, 0.98);
  const still = (_anchor: Pt) => hung(null);
  // Title, rule and context fade one after another (neighbouring ink boxes may meet).
  const restPieces: Piece[] = linePieces(ctx, { id: "title", block: titleB, top: contentTop + rows.tops[0]!, x1: c.x, x2: c.x, align: "center", fill: ctx.onAccent, geometry: still, origin: about });
  if (ruleH > 0) {
    const ruleCentre = { x: c.x, y: contentTop + rows.tops[1]! + ruleH / 2 };
    restPieces.push({ id: "rule", kind: "shape", z: Z.text, fromMs: input.fromMs, toMs: input.toMs, track: hung(null), origin: about(ruleCentre), path: roundedRectPath(-SIGN.rule.width * u / 2, -ruleH / 2, SIGN.rule.width * u, ruleH, ruleH / 2), fill: { colour: mixColour(ctx.onAccent, ctx.accent, 0.4) } });
  }
  restPieces.push(...linePieces(ctx, { id: "detail", block: detailB, top: contentTop + rows.tops[2]!, x1: c.x, x2: c.x, align: "center", fill: mixColour(ctx.onAccent, ctx.accent, 0.16), geometry: still, origin: about }));
  pieces.push(...inTurn(restPieces, textIn, textExit));
  if (has(chip.block)) {
    // The date chip: plate then its label fade in turn on the sign (they share the swing).
    const chipCentre = { x: c.x, y: contentTop + rows.tops[3]! + chip.height / 2 };
    const chipIn = span(ctx, 0.8, 1);
    const layers = layeredTracks(hung(null), chipIn, textExit);
    const cap = capOf(chip.block);
    pieces.push(panel({ id: "tag", z: Z.chip, fromMs: input.fromMs, toMs: input.toMs, width: chip.width, height: chip.height, radius: chip.height / 2, fill: ctx.panel, track: layers.backing, origin: about(chipCentre) }));
    pieces.push(blockTextPiece(chip.block, { id: "tag:text", z: Z.chipText, fromMs: input.fromMs, toMs: input.toMs, text: chip.block.lines[0]!.text, fill: ctx.ink, anchor: "baseline-center", track: layers.foreground, origin: about({ x: chipCentre.x, y: chipCentre.y + cap / 2 }), language: input.language }));
  }
  return result(ctx, pieces);
}

// ——— mini-feature-toggle ———

const MT = {
  pill: { size: 50, min: 34, padX: 34, padY: 24, maxWidth: 760 },
  pillGap: 14,
  padX: 32,
  padY: 30,
  radius: 30,
  gap: 26,
  textMax: 500,
  sw: { width: 112, height: 62, inset: 6 },
  tagGap: 10,
} as const;

function miniFeatureToggle(ctx: Ctx): GraphicBuildResult {
  const { u, c, input } = ctx;
  const titleB = block(ctx, ctx.titleText, ctx.title, MT.pill.size, MT.pill.min, (MT.pill.maxWidth - 2 * MT.pill.padX) * u);
  const tagB = block(ctx, ctx.tagText, ctx.bodyBold, 30, 24, MT.textMax * u);
  const detailB = block(ctx, ctx.detailText, ctx.body, 30, 24, MT.textMax * u, 2, 1.2);
  const pillWidth = has(titleB) ? titleB.width + 2 * MT.pill.padX * u : 0;
  const pillHeight = has(titleB) ? capOf(titleB) + 2 * MT.pill.padY * u : 0;
  const rows = stack([{ height: tagB.height, gap: MT.tagGap * u }, { height: detailB.height, gap: 0 }]);
  const textWidth = Math.max(tagB.width, detailB.width);
  const swW = MT.sw.width * u;
  const swH = MT.sw.height * u;
  const cardWidth = 2 * MT.padX * u + swW + (textWidth > 0 ? MT.gap * u + textWidth : 0);
  const cardHeight = 2 * MT.padY * u + Math.max(swH, rows.height);
  const width = Math.max(pillWidth, cardWidth);
  const height = (pillHeight > 0 ? pillHeight + MT.pillGap * u : 0) + cardHeight;
  const left = c.x - width / 2;
  const top = c.y - height / 2;
  const cardTop = top + (pillHeight > 0 ? pillHeight + MT.pillGap * u : 0);
  const cardCentre = { x: left + cardWidth / 2, y: cardTop + cardHeight / 2 };

  const pieces: Piece[] = [];
  pieces.push(panel({ id: "card", z: Z.surface, fromMs: input.fromMs, toMs: input.toMs, width: cardWidth, height: cardHeight, radius: MT.radius * u, fill: ctx.panel, shadow: softShadow(u), track: cardTrack(ctx, cardCentre, span(ctx, 0.16, 0.56), out(ctx, 0.55, 1)) }));

  if (has(titleB)) {
    // The feature pill extends from its start edge, opaque, its label inside the same mask.
    const pillCentre = { x: left + pillWidth / 2, y: top + pillHeight / 2 };
    const box: Rect = { x1: left - 2 * u, y1: top - 2 * u, x2: left + pillWidth + 2 * u, y2: top + pillHeight + 2 * u };
    const clip = wipeClip(box, "left", span(ctx, 0, 0.42), out(ctx, 0.36, 0.8), "out");
    const still: Track = { x: [[input.fromMs, pillCentre.x]], y: [[input.fromMs, pillCentre.y]] };
    pieces.push({ ...panel({ id: "pill", z: Z.plate, fromMs: input.fromMs, toMs: input.toMs, width: pillWidth, height: pillHeight, radius: pillHeight / 2, fill: ctx.accent, track: still }), clip });
    const line = titleB.lines[0]!;
    pieces.push({ ...blockTextPiece(titleB, { id: "title", z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill: ctx.onAccent, anchor: "baseline-left", track: { x: [[input.fromMs, left + MT.pill.padX * u]], y: [[input.fromMs, pillCentre.y + capOf(titleB) / 2]] }, language: input.language }), clip });
  }

  // The switch pops onto the card, then its knob travels to the active end as the track takes the accent.
  const swCentre = { x: left + MT.padX * u + swW / 2, y: cardCentre.y };
  const knobR = swH / 2 - MT.sw.inset * u;
  const offX = swCentre.x - swW / 2 + swH / 2;
  const onX = swCentre.x + swW / 2 - swH / 2;
  const pop = span(ctx, 0.36, 0.58);
  const leave = out(ctx, 0.3, 0.6);
  const travel = span(ctx, 0.58, 0.8);
  const back = out(ctx, 0, 0.3);
  const offColour = neutralTrack(ctx.panel, ctx.ink, 0.2);
  pieces.push({ id: "switch", kind: "shape", z: Z.mark, fromMs: input.fromMs, toMs: input.toMs, track: { ...popTrack(swCentre, pop, leave), colour: [[travel.startMs, offColour], [endOf(travel), ctx.accent, "inOut"], [back.startMs, ctx.accent], [endOf(back), offColour, "inOut"]] }, path: roundedRectPath(-swW / 2, -swH / 2, swW, swH, swH / 2), fill: { colour: offColour } });
  const knob = popTrack({ x: offX, y: swCentre.y }, pop, leave);
  pieces.push({ id: "knob", kind: "shape", z: Z.markInk, fromMs: input.fromMs, toMs: input.toMs, track: { ...knob, x: [[travel.startMs, offX], [endOf(travel), onX, "inOut"], [back.startMs, onX], [endOf(back), offX, "inOut"]] }, path: ellipsePath(0, 0, knobR), fill: { colour: ctx.panel } });

  // Tag (the status) and context settle beside the switch.
  const textX = swCentre.x + swW / 2 + MT.gap * u;
  const textTop = cardCentre.y - rows.height / 2;
  const enter = span(ctx, 0.7, 1);
  const exit = out(ctx, 0, 0.36);
  const textLines = [
    ...linePieces(ctx, { id: "tag", block: tagB, top: textTop + rows.tops[0]!, x1: textX, x2: textX + textWidth, align: "left", fill: ctx.accentOnPanel, geometry: risingText(ctx, 10, enter, exit) }),
    ...linePieces(ctx, { id: "detail", block: detailB, top: textTop + rows.tops[1]!, x1: textX, x2: textX + textWidth, align: "left", fill: ctx.muted, geometry: risingText(ctx, 10, enter, exit) }),
  ];
  pieces.push(...inTurn(textLines, enter, exit));

  return result(ctx, rightToLeft(titleB, tagB, detailB) ? mirrored(ctx, pieces, c.x, () => false) : pieces);
}

// ——— limited-seats-ticket ———

/** `path` reflected about its anchor's vertical (a right-hand shape made left-handed). */
const reflectX = (path: readonly PathCmd[]): PathCmd[] =>
  path.map((command): PathCmd => (command[0] === "Z" ? command : command[0] === "C" ? ["C", -command[1], command[2], -command[3], command[4], -command[5], command[6]] : [command[0], -command[1], command[2]]));

const LS = {
  band: { height: 116, padX: 56, minWidth: 420, maxWidth: 720, radius: 10 },
  tail: { tuck: 40, drop: 24, reach: 70, notch: 24 },
  count: { size: 32, padX: 22, padY: 16, maxWidth: 260, tilt: -6 },
  strip: { size: 30, min: 24, padX: 26, padY: 16, gap: 18, radius: 14, inset: 54 },
} as const;

/** The right tail of a ribbon band whose right edge is `x2`, behind the band: its tucked end cut on the diagonal. */
function ribbonTailShape(x2: number, top: number, bottom: number, t: { readonly tuck: number; readonly drop: number; readonly reach: number; readonly notch: number }): { tail: PathCmd[]; fold: PathCmd[] } {
  const mid = (top + bottom) / 2 + t.drop;
  return {
    tail: roundedPolygonPath([[x2 - t.tuck, top + t.drop], [x2 + t.reach, top + t.drop], [x2 + t.reach - t.notch, mid], [x2 + t.reach, bottom + t.drop], [x2, bottom + t.drop], [x2 - t.tuck, bottom]], 2),
    fold: roundedPolygonPath([[x2 - t.tuck, bottom], [x2, bottom], [x2, bottom + t.drop]], 1),
  };
}

function limitedSeatsTicket(ctx: Ctx): GraphicBuildResult {
  const { u, c, input } = ctx;
  const titleB = block(ctx, ctx.titleText, ctx.title, 58, 34, (LS.band.maxWidth - 2 * LS.band.padX) * u);
  const bandWidth = Math.min(LS.band.maxWidth * u, Math.max(LS.band.minWidth * u, titleB.width + 2 * LS.band.padX * u));
  const bandHeight = LS.band.height * u;
  const count = chipLayout(ctx, ctx.tagText, LS.count.size, LS.count.maxWidth * u, LS.count.padX, LS.count.padY);
  const stripInner = bandWidth - 2 * LS.strip.inset * u - 2 * LS.strip.padX * u;
  const detailB = block(ctx, ctx.detailText, ctx.body, LS.strip.size, LS.strip.min, stripInner, 2, 1.2);
  const stripWidth = has(detailB) ? detailB.width + 2 * LS.strip.padX * u : 0;
  const stripHeight = has(detailB) ? detailB.height + 2 * LS.strip.padY * u : 0;
  const above = has(count.block) ? count.height / 2 + 6 * u : 0;
  const belowBand = Math.max(LS.tail.drop * u, has(detailB) ? LS.strip.gap * u + stripHeight : 0);
  const total = above + bandHeight + belowBand;
  const bandTop = c.y - total / 2 + above;
  const bandBottom = bandTop + bandHeight;
  const x1 = c.x - bandWidth / 2;
  const x2 = c.x + bandWidth / 2;

  // The ribbon slides out of a mask from the start side; band, tails, folds and title share the mask.
  const reach = (LS.tail.reach + 4) * u;
  const mask: Rect = { x1: x1 - reach, y1: bandTop - 4 * u, x2: x2 + reach, y2: bandBottom + LS.tail.drop * u + 4 * u };
  const enter = span(ctx, 0, 0.46);
  const clip = wipeClip(mask, "left", enter, out(ctx, 0.4, 1), "out");
  const slide = (rest: Pt): Track => moveTrack(rest, { move: { pose: { dx: -70 * u, opacity: 1 }, ease: "outQuint", fadeShare: 1 }, beat: enter }, null);
  const pieces: Piece[] = [];
  const t = { tuck: LS.tail.tuck * u, drop: LS.tail.drop * u, reach: LS.tail.reach * u, notch: LS.tail.notch * u };
  const shapes = ribbonTailShape(0, -bandHeight / 2, bandHeight / 2, t);
  const bandCentre = { x: c.x, y: bandTop + bandHeight / 2 };
  for (const side of [-1, 1] as const) {
    const edge = { x: side < 0 ? x1 : x2, y: bandCentre.y };
    // The left tail is the right one reflected (paths are drawn about the band's edge).
    const flip = (path: PathCmd[]): PathCmd[] => (side > 0 ? path : reflectX(path));
    const name = side < 0 ? "left" : "right";
    pieces.push({ id: `tail:${name}`, kind: "shape", z: Z.back, fromMs: input.fromMs, toMs: input.toMs, track: slide(edge), path: flip(shapes.tail), fill: { colour: ctx.deep }, clip });
    pieces.push({ id: `fold:${name}`, kind: "shape", z: Z.back + 1, fromMs: input.fromMs, toMs: input.toMs, track: slide(edge), path: flip(shapes.fold), fill: { colour: mixColour(ctx.accent, ctx.ink, 0.6) }, clip });
  }
  pieces.push({ ...panel({ id: "band", z: Z.plate, fromMs: input.fromMs, toMs: input.toMs, width: bandWidth, height: bandHeight, radius: LS.band.radius * u, fill: ctx.panel, track: slide(bandCentre) }), clip });
  if (has(titleB)) {
    const line = titleB.lines[0]!;
    pieces.push({ ...blockTextPiece(titleB, { id: "title", z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill: ctx.ink, anchor: "baseline-center", track: slide({ x: c.x, y: bandCentre.y + capOf(titleB) / 2 }), language: input.language }), clip });
  }

  // The count pill drops onto the band's end corner with an overshoot and lifts away first.
  if (has(count.block)) {
    const pillCentre = { x: x2 - Math.min(count.width * 0.3, 70 * u), y: bandTop };
    const drop = span(ctx, 0.5, 0.8);
    const track: Track = {
      ...moveTrack(pillCentre, { move: { pose: { dy: -80 * u, scale: 0, opacity: 1 }, ease: "outBack", fadeShare: 1 }, beat: drop }, { move: { pose: { dy: -50 * u, scale: 0, opacity: 1 }, ease: "in", fadeShare: 1 }, beat: out(ctx, 0, 0.38) }),
      rz: [[drop.startMs, LS.count.tilt - 10], [endOf(drop), LS.count.tilt, "outBack"]],
    };
    pieces.push(...chipPieces(ctx, "tag", count, pillCentre, ctx.accent, ctx.onAccent, track, Z.top));
  }

  // The context strip unrolls downward below the band, its text inside the same mask.
  if (has(detailB)) {
    const stripTop = bandBottom + LS.strip.gap * u;
    const stripCentre = { x: c.x, y: stripTop + stripHeight / 2 };
    const box: Rect = { x1: c.x - stripWidth / 2 - 2 * u, y1: stripTop - 2 * u, x2: c.x + stripWidth / 2 + 2 * u, y2: stripTop + stripHeight + 2 * u };
    const stripClip = wipeClip(box, "top", span(ctx, 0.58, 0.9), out(ctx, 0.12, 0.46), "out");
    const still = (p: Pt): Track => ({ x: [[input.fromMs, p.x]], y: [[input.fromMs, p.y]] });
    pieces.push({ ...panel({ id: "strip", z: Z.plate, fromMs: input.fromMs, toMs: input.toMs, width: stripWidth, height: stripHeight, radius: LS.strip.radius * u, fill: ctx.ink, track: still(stripCentre) }), clip: stripClip });
    const stripInk = contrastRatio(ctx.panel, ctx.ink) >= 4.5 ? ctx.panel : contrastText(ctx.ink);
    pieces.push(...linePieces(ctx, { id: "detail", block: detailB, top: stripTop + LS.strip.padY * u, x1: c.x, x2: c.x, align: "center", fill: stripInk, geometry: still, clip: () => stripClip }));
  }
  return result(ctx, rightToLeft(titleB, detailB, count.block) ? mirrored(ctx, pieces, c.x, () => false) : pieces);
}

// ——— fold-corner-play-label ———

const FP = {
  sticker: { width: 216, height: 150, radius: 30, fold: 56, tilt: -5, play: 62 },
  overlap: 46,
  card: { padX: 40, padBottom: 32, gapTop: 22, radius: 30, minWidth: 340, maxWidth: 680 },
  titleGap: 12,
  detailGap: 16,
  chip: { size: 26, padX: 18, padY: 11 },
} as const;

function foldCornerPlayLabel(ctx: Ctx): GraphicBuildResult {
  const { u, c, input } = ctx;
  const inner = (FP.card.maxWidth - 2 * FP.card.padX) * u;
  const titleB = block(ctx, ctx.titleText, ctx.title, 54, 36, inner);
  const detailB = block(ctx, ctx.detailText, ctx.body, 30, 24, inner, 2, 1.2);
  const chip = chipLayout(ctx, ctx.tagText, FP.chip.size, inner, FP.chip.padX, FP.chip.padY);
  const rows = stack([{ height: titleB.height, gap: FP.titleGap * u }, { height: detailB.height, gap: FP.detailGap * u }, { height: chip.height, gap: 0 }]);
  const sw = FP.sticker.width * u;
  const sh = FP.sticker.height * u;
  const hasCard = rows.height > 0;
  const cardWidth = Math.min(FP.card.maxWidth * u, Math.max(FP.card.minWidth * u, Math.max(titleB.width, detailB.width, chip.width) + 2 * FP.card.padX * u));
  const cardHeight = hasCard ? FP.overlap * u + FP.card.gapTop * u + rows.height + FP.card.padBottom * u : 0;
  const total = sh + (hasCard ? cardHeight - FP.overlap * u : 0);
  const stickerCentre = { x: c.x, y: c.y - total / 2 + sh / 2 };
  const cardTop = stickerCentre.y + sh / 2 - FP.overlap * u;
  const cardCentre = { x: c.x, y: cardTop + cardHeight / 2 };
  const contentTop = cardTop + (FP.overlap + FP.card.gapTop) * u;

  const pieces: Piece[] = [];
  if (hasCard) pieces.push(panel({ id: "card", z: Z.surface, fromMs: input.fromMs, toMs: input.toMs, width: cardWidth, height: cardHeight, radius: FP.card.radius * u, fill: ctx.panel, shadow: softShadow(u), track: cardTrack(ctx, cardCentre, span(ctx, 0.22, 0.6), out(ctx, 0.55, 1)) }));

  // The folded corner pops first; the sticker grows out of it. Both turn about the fold's centre.
  const fold = FP.sticker.fold * u;
  const w = sw / 2;
  const h = sh / 2;
  const foldCentre = { x: stickerCentre.x + w - fold / 3, y: stickerCentre.y - h + fold / 3 };
  const leave = out(ctx, 0.34, 0.7);
  const tilt = FP.sticker.tilt;
  const stickerTrack = popTrack(foldCentre, span(ctx, 0.12, 0.5), leave, 0, { fromDeg: 12, restDeg: tilt });
  const foldTrack = popTrack(foldCentre, span(ctx, 0, 0.22), leave, 0, { fromDeg: -20, restDeg: tilt });
  const origin = originFor(foldCentre, stickerCentre);
  pieces.push({ id: "sticker", kind: "shape", z: Z.mark, fromMs: input.fromMs, toMs: input.toMs, track: stickerTrack, origin, path: roundedPolygonPath([[-w, -h], [w - fold, -h], [w, -h + fold], [w, h], [-w, h]], FP.sticker.radius * u), fill: { colour: ctx.accent } });
  pieces.push({ id: "fold", kind: "shape", z: Z.markInk, fromMs: input.fromMs, toMs: input.toMs, track: foldTrack, origin, path: roundedPolygonPath([[w - fold, -h], [w - fold, -h + fold], [w, -h + fold]], 6 * u), fill: { colour: mixColour(ctx.panel, ctx.ink, 0.1) } });

  // The play triangle sits at the sticker's centre (turned with it), pops, then nudges once forward.
  const turn = (tilt * Math.PI) / 180;
  const rel = { x: stickerCentre.x - 6 * u - foldCentre.x, y: stickerCentre.y - foldCentre.y };
  const playCentre = { x: foldCentre.x + rel.x * Math.cos(turn) - rel.y * Math.sin(turn), y: foldCentre.y + rel.x * Math.sin(turn) + rel.y * Math.cos(turn) };
  const nudge = 16 * u;
  const n0 = startOf(ctx, 0.66);
  const n1 = startOf(ctx, 0.78);
  const n2 = startOf(ctx, 0.94);
  const play = popTrack(playCentre, span(ctx, 0.4, 0.62), out(ctx, 0.2, 0.46));
  pieces.push({
    id: "play",
    kind: "shape",
    z: Z.top,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: {
      ...play,
      x: [[n0, playCentre.x], [n1, playCentre.x + nudge * Math.cos(turn), "out"], [n2, playCentre.x, "inOut"]],
      y: [[n0, playCentre.y], [n1, playCentre.y + nudge * Math.sin(turn), "out"], [n2, playCentre.y, "inOut"]],
      rz: [[input.fromMs, tilt]],
    },
    path: playPath(FP.sticker.play * u),
    fill: { colour: ctx.onAccent },
  });

  // Title, then context and tag, on the opaque card below the sticker.
  if (hasCard) {
    const exit = out(ctx, 0, 0.4);
    // Title first, then the context lines, one after another (their ink boxes may meet).
    const textIn = span(ctx, 0.52, 1);
    pieces.push(...inTurn([
      ...linePieces(ctx, { id: "title", block: titleB, top: contentTop + rows.tops[0]!, x1: c.x, x2: c.x, align: "center", fill: ctx.ink, geometry: risingText(ctx, 12, textIn, exit) }),
      ...linePieces(ctx, { id: "detail", block: detailB, top: contentTop + rows.tops[1]!, x1: c.x, x2: c.x, align: "center", fill: ctx.muted, geometry: risingText(ctx, 10, textIn, exit) }),
    ], textIn, exit));
    if (has(chip.block)) {
      const chipCentre = { x: c.x, y: contentTop + rows.tops[2]! + chip.height / 2 };
      const tint = neutralTrack(ctx.panel, ctx.ink, 0.08);
      const chipInk = contrastRatio(ctx.accentOnPanel, tint) >= 3 ? ctx.accentOnPanel : ctx.ink;
      pieces.push(...chipPieces(ctx, "tag", chip, chipCentre, tint, chipInk, popTrack(chipCentre, span(ctx, 0.76, 1), out(ctx, 0.1, 0.4))));
    }
  }
  return result(ctx, pieces);
}

// ——— certified-note ———

const CN = {
  padX: 48,
  padTop: 46,
  padBottom: 44,
  radius: 22,
  fold: 60,
  colGap: 34,
  sealCol: 170,
  textMax: 430,
  textMin: 250,
  ruleGap: 18,
  rule: { width: 64, height: 5 },
  detailGap: 22,
  bullet: 24,
  bulletGap: 12,
  seal: { r: 56, depth: 6, scallops: 14, ringOuter: 44, ringInner: 40.5, star: 40 },
  tagGap: 14,
} as const;
const CN_TAIL = { width: 30, length: 58, notch: 11, angle: 16, attachX: 18, attachY: 30 } as const;

/** Which lines of `block` begin a paragraph of `text` (rather than continue a wrapped one). */
function paragraphStarts(text: string, block: TextBlock): boolean[] {
  const collapsed = text.trim().split("\n").map((paragraph) => paragraph.trim().split(/ +/u).filter((word) => word.length > 0).join(" ")).join("\n");
  let at = 0;
  return block.lines.map((line, index) => {
    const starts = index === 0 || collapsed[at] === "\n";
    if (index > 0 && (collapsed[at] === " " || collapsed[at] === "\n")) at += 1;
    at += line.text.replace(/…$/u, "").length;
    return starts;
  });
}

function certifiedNote(ctx: Ctx): GraphicBuildResult {
  const { u, c, input } = ctx;
  const paragraphs = ctx.detailText.split("\n").filter((paragraph) => paragraph.trim() !== "").length;
  const bullets = paragraphs >= 2;
  const indent = bullets ? (CN.bullet + CN.bulletGap) * u : 0;
  const titleB = block(ctx, ctx.titleText, ctx.title, 50, 34, CN.textMax * u, 2, 1.05);
  const detailB = block(ctx, ctx.detailText, ctx.body, 31, 24, CN.textMax * u - indent, 3, 1.5);
  const tagB = block(ctx, ctx.tagText, ctx.bodyBold, 26, 18, CN.sealCol * u);
  const ruleH = has(titleB) ? CN.rule.height * u : 0;
  const rows = stack([{ height: titleB.height, gap: CN.ruleGap * u }, { height: ruleH, gap: CN.detailGap * u }, { height: detailB.height, gap: 0 }]);
  const textWidth = Math.max(CN.textMin * u, titleB.width, detailB.width + indent);
  const sealR = (CN.seal.r + CN.seal.depth) * u;
  const sealColHeight = 2 * sealR + (CN_TAIL.attachY + tailReach(CN_TAIL)) * u - sealR + (has(tagB) ? CN.tagGap * u + tagB.height : 0);
  const pageWidth = 2 * CN.padX * u + textWidth + CN.colGap * u + CN.sealCol * u;
  const pageHeight = (CN.padTop + CN.padBottom) * u + Math.max(rows.height, sealColHeight, 180 * u);
  const left = c.x - pageWidth / 2;
  const top = c.y - pageHeight / 2;
  const right = left + pageWidth;
  const fold = CN.fold * u;

  const pieces: Piece[] = [];
  // The page grows out of its folded corner (opaque, so its shadow never meets a fading piece);
  // the corner flap pops first and leaves before the page fades.
  const cornerPivot = { x: right - fold / 3, y: top + fold / 3 };
  const pageCentre = { x: c.x, y: c.y };
  const w = pageWidth / 2;
  const h = pageHeight / 2;
  const pageTrack = moveTrack(cornerPivot, { move: popOpaque(0), beat: span(ctx, 0.08, 0.46) }, { move: shrink(0.95), beat: out(ctx, 0.5, 1) });
  pieces.push({ id: "page", kind: "shape", z: Z.surface, fromMs: input.fromMs, toMs: input.toMs, track: pageTrack, origin: originFor(cornerPivot, pageCentre), path: roundedPolygonPath([[-w, -h], [w - fold, -h], [w, -h + fold], [w, h], [-w, h]], CN.radius * u), fill: { colour: ctx.panel }, shadows: [softShadow(u)] });
  pieces.push({ id: "flap", kind: "shape", z: Z.plate, fromMs: input.fromMs, toMs: input.toMs, track: popTrack(cornerPivot, span(ctx, 0, 0.2), out(ctx, 0.28, 0.5)), origin: originFor(cornerPivot, pageCentre), path: roundedPolygonPath([[w - fold, -h], [w - fold, -h + fold], [w, -h + fold]], 6 * u), fill: { colour: neutralTrack(ctx.panel, ctx.ink, 0.14) } });

  // Title fades up, the rule wipes, each context line wipes in from its start.
  const textX = left + CN.padX * u;
  const textTop = top + CN.padTop * u + (Math.max(rows.height, sealColHeight, 180 * u) - rows.height) / 2;
  const exit = out(ctx, 0, 0.4);
  const titleIn = span(ctx, 0.42, 0.62);
  pieces.push(...inTurn(linePieces(ctx, { id: "title", block: titleB, top: textTop + rows.tops[0]!, x1: textX, x2: textX + textWidth, align: "left", fill: ctx.ink, geometry: risingText(ctx, 12, titleIn, exit) }), titleIn, exit));
  if (ruleH > 0) {
    const ruleTop = textTop + rows.tops[1]!;
    const ruleWidth = CN.rule.width * u;
    const box: Rect = { x1: textX - 1, y1: ruleTop - 1, x2: textX + ruleWidth + 1, y2: ruleTop + ruleH + 1 };
    pieces.push({ id: "rule", kind: "shape", z: Z.text, fromMs: input.fromMs, toMs: input.toMs, track: { x: [[input.fromMs, textX + ruleWidth / 2]], y: [[input.fromMs, ruleTop + ruleH / 2]] }, path: roundedRectPath(-ruleWidth / 2, -ruleH / 2, ruleWidth, ruleH, ruleH / 2), fill: { colour: ctx.accent }, clip: wipeClip(box, "left", span(ctx, 0.5, 0.66), exit, "out") });
  }
  const detailTop = textTop + rows.tops[2]!;
  const starts = bullets ? paragraphStarts(ctx.detailText, detailB) : [];
  const lineBeat = (index: number) => span(ctx, 0.54 + index * 0.08, 0.7 + index * 0.08);
  const sizeOf = detailB.sizePx;
  pieces.push(...linePieces(ctx, {
    id: "detail",
    block: detailB,
    top: detailTop,
    x1: textX + indent,
    x2: textX + textWidth,
    align: "left",
    fill: ctx.muted,
    geometry: (anchor) => ({ x: [[input.fromMs, anchor.x]], y: [[input.fromMs, anchor.y]] }),
    clip: (index) => {
      const line = detailB.lines[index]!;
      const baseline = detailTop + line.baseline;
      return wipeClip({ x1: textX + indent - 0.4 * sizeOf, y1: baseline - 1.1 * sizeOf, x2: textX + indent + line.width + 0.4 * sizeOf, y2: baseline + 0.45 * sizeOf }, "left", lineBeat(index), exit, "out");
    },
  }));
  detailB.lines.forEach((line, index) => {
    if (!starts[index]) return;
    const centre = { x: textX + (CN.bullet / 2) * u, y: detailTop + line.baseline - capOf(detailB) / 2 };
    pieces.push({ id: `bullet:${index}`, kind: "shape", z: Z.text, fromMs: input.fromMs, toMs: input.toMs, track: popTrack(centre, lineBeat(index), out(ctx, 0.04, 0.36)), path: icon("check", CN.bullet * u).body, fill: { colour: ctx.accentOnPanel } });
  });

  // The seal lands in its own column with a small settling turn; tails drop, the tag fades in under it.
  const colX = right - CN.padX * u - (CN.sealCol / 2) * u;
  const seal = { x: colX, y: c.y - sealColHeight / 2 + sealR };
  const land = span(ctx, 0.66, 0.92);
  const sealLeave = out(ctx, 0.08, 0.44);
  const sealTrack = popTrack(seal, land, sealLeave, 0, { fromDeg: -36 });
  pieces.push(...ribbonTails(ctx, "seal:tail", seal, CN_TAIL, span(ctx, 0.76, 0.96), out(ctx, 0.04, 0.3), ctx.deep, Z.plate));
  pieces.push({ id: "seal", kind: "shape", z: Z.mark, fromMs: input.fromMs, toMs: input.toMs, track: sealTrack, path: scallopPath(CN.seal.r * u, CN.seal.depth * u, CN.seal.scallops), fill: { colour: ctx.accent } });
  pieces.push({ id: "seal:ring", kind: "shape", z: Z.markInk, fromMs: input.fromMs, toMs: input.toMs, track: sealTrack, path: capsuleArcPath(0, 0, CN.seal.ringOuter * u, CN.seal.ringInner * u, -90, 270), fill: { colour: ctx.onAccent } });
  pieces.push({ id: "seal:star", kind: "shape", z: Z.markInk, fromMs: input.fromMs, toMs: input.toMs, track: sealTrack, path: icon("star", CN.seal.star * u).body, fill: { colour: ctx.onAccent } });
  if (has(tagB)) {
    const tagTop = seal.y - sealR + sealColHeight - tagB.height;
    const enter = span(ctx, 0.8, 1);
    pieces.push(...inTurn(linePieces(ctx, { id: "tag", block: tagB, top: tagTop, x1: colX, x2: colX, align: "center", fill: ctx.accentOnPanel, geometry: risingText(ctx, 8, enter, exit) }), enter, exit));
  }
  const rtl = rightToLeft(titleB, detailB, tagB);
  return result(ctx, rtl ? mirrored(ctx, pieces, c.x, (piece) => piece.id.startsWith("bullet:")) : pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (ctx: Ctx) => GraphicBuildResult>> = {
  "award-badge-verified-ribbon": verifiedRibbon,
  "award-badge-award-burst": awardBurst,
  "award-badge-open-for-bookings-sign": openForBookingsSign,
  "award-badge-mini-feature-toggle": miniFeatureToggle,
  "award-badge-limited-seats-ticket": limitedSeatsTicket,
  "award-badge-fold-corner-play-label": foldCornerPlayLabel,
  "award-badge-certified-note": certifiedNote,
};

export const awardBadgeProgram: GraphicProgram = {
  family: "award-badge",
  build: (input) => (VARIANTS[input.variant] ?? verifiedRibbon)(context(input)),
};
