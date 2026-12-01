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
  originFor,
  outroSpan,
  panel,
  type Phases,
  phases,
  polar,
  popOpaque,
  restBox,
  rise,
  roundedPolygonPath,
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
 * year, a date or a count). Three layouts, one program:
 *
 * - `award-burst`: an angular rosette settles from one turn with the title inside; its inner ring
 *   draws, a tag pill pops on its upper corner and the context plate pops below it.
 * - `open-for-bookings-sign`: a nail, then two straps extend down; the sign hangs from them and swings
 *   level; title, then context and a date chip reveal on it.
 * - `limited-seats-ticket`: a ribbon with folded tails slides out of a mask, the count pill drops onto
 *   its corner and a dark context strip unrolls below.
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
  "award-badge-award-burst": { introMs: 700, outroMs: 320 },
  "award-badge-open-for-bookings-sign": { introMs: 800, outroMs: 340 },
  "award-badge-limited-seats-ticket": { introMs: 720, outroMs: 320 },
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

/** An angular rosette: a `points`-pointed star with softened corners, centred on (0, 0). */
function rosettePath(r: number, points: number, innerRatio: number, round: number): PathCmd[] {
  const corners: [number, number][] = [];
  for (let index = 0; index < points * 2; index++) {
    const point = polar(0, 0, index % 2 === 0 ? r : r * innerRatio, -90 + (index * 180) / points);
    corners.push([point.x, point.y]);
  }
  return roundedPolygonPath(corners, round);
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

/**
 * `pieces` mirrored about `axis` for a right-to-left graphic, except glyphs that must stay upright
 * (checks): those are reflected back about their own resting x, landing at the mirrored place.
 * Upright pieces must not move in x.
 */
function mirrored(ctx: Ctx, pieces: readonly Piece[], axis: number, upright: (piece: Piece) => boolean): Piece[] {
  return mirrorPieces(pieces, axis, ctx.input.measure).map((piece) => (upright(piece) ? mirrorPieces([piece], piece.track.x?.[0]?.[1] ?? axis, ctx.input.measure)[0]! : piece));
}

const result = (ctx: Ctx, pieces: Piece[]): GraphicBuildResult => ({ pieces, box: restBox(pieces, ctx.input.measure, ctx.ph, ctx.c) });

// ——— verified-ribbon ———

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

// ——— certified-note ———

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (ctx: Ctx) => GraphicBuildResult>> = {
  "award-badge-award-burst": awardBurst,
  "award-badge-open-for-bookings-sign": openForBookingsSign,
  "award-badge-limited-seats-ticket": limitedSeatsTicket,
};

export const awardBadgeProgram: GraphicProgram = {
  family: "award-badge",
  build: (input) => (VARIANTS[input.variant] ?? awardBurst)(context(input)),
};
