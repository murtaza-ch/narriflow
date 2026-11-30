import { type Clip, ellipsePath, type PathCmd, type Piece, polygonPath, polylinePath, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  combine,
  contrastRatio,
  contrastText,
  drawnPath,
  fade,
  fadeFrames,
  fadeScale,
  flattenCubics,
  type GraphicFace,
  graphicFace,
  introSpan,
  mirrorPieces,
  moveTrack,
  mutedText,
  originFor,
  outroSpan,
  type PathPoint,
  type Phases,
  phases,
  phraseSpans,
  popOpaque,
  restBox,
  rise,
  roundedPolygonPath,
  sequentialFades,
  shiftFrames,
  shrink,
  shrinkOpaque,
  sink,
  softShadow,
  splitBeat,
  type TextBlock,
  textBlock,
  wholeWordBlock,
  wipeClip,
} from "../kit";

/**
 * keyword-pop: a short key phrase and a replacement or context line with a drawn emphasis mark
 * (families.md §42).
 *
 * - `keyword-pop-sharp-rebuttal`: an angular, ink-outlined speech panel over an accent offset slab
 *   scales up from its pointed tail; the phrase reveals, then a smaller corrective line in accent.
 * - `keyword-pop-oops-correction` (the correction variant): the phrase on a small pill is struck
 *   through by an accent stroke, then the larger replacement slides up underneath on an accent card.
 * - `keyword-pop-keyword-lightning`: a slanted ribbon snaps to full width, the phrase settles on it
 *   from a larger scale, two outlined bolts flick in at its top corners; the context sits on an ink tab.
 * - `keyword-pop-handwritten-command`: a tilted paper card; the phrase (Caveat Brush by default)
 *   reveals through one horizontal mask, three action strokes pop at its corner, the context rises.
 * - `keyword-pop-marker-spotlight`: an accent oval loop draws itself around the phrase strip in 24
 *   chunks, then the context pill rises beneath it.
 * - `keyword-pop-double-underline-punch`: a card where two uneven underlines wipe in opposite
 *   directions below the phrase, the context separate beneath them.
 * - `keyword-pop-radiant-keyword`: a rounded phrase patch pops, eight rays extend in opposing pairs,
 *   the context pill settles below the motif.
 * - `keyword-pop-crowned-takeaway`: the headline rises on a card, a crown draws itself over its first
 *   word, then a loose baseline and the context appear.
 * - `keyword-pop-margin-hashtag`: four outlined hashtag strokes reveal in alternating directions,
 *   the phrase card extends to the right and the context tab opens beneath it.
 *
 * The emphasis variants draw the phrase in the title font with the context smaller below in the body
 * font; a blank phrase hands its place (and its mark) to the context line. The correction variant
 * keeps both independent: a blank phrase drops the struck pill, a blank replacement the card. Every
 * container scales, wipes or fades in before text lands on it and leaves after its text; marks and
 * drawn paths are opaque. Every reveal finishes inside the intro, so the reading hold is still.
 * Layouts are drawn left to right, centred on the placement by their rest box, and reflected for
 * right-to-left text (`mirrorPieces`), except the crown, which follows the first word's drawn place.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

export const KEYWORD_POP_TIMING = { introMs: 720, outroMs: 320 } as const;

type Pt = { readonly x: number; readonly y: number };

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly ph: Phases;
  readonly centre: Pt;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly word: string;
  readonly replacement: string;
  /** The marked text: the phrase, or the context when the phrase is blank. */
  readonly primary: string;
  /** The line under it: the context, unless it took the phrase's place. */
  readonly context: string;
  readonly rtl: boolean;
}

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const word = fields.word?.text ?? "";
  const replacement = fields.replacement?.text ?? "";
  const hasWord = word.trim() !== "";
  const first = hasWord ? word : replacement;
  const probe = textBlock({ text: first, font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  return {
    input,
    u: input.u,
    ph: phases(input.fromMs, input.toMs, KEYWORD_POP_TIMING),
    centre: input.centerPx,
    panel: colours.panel!,
    ink: colours.text!,
    accent: colours.accent!,
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    word,
    replacement,
    primary: hasWord ? word : replacement,
    context: hasWord ? replacement : "",
    rtl: probe.direction === "rtl",
  };
}

// ─── Shared parts ──────────────────────────────────────────────────────────

const end = (beat: Beat): number => beat.startMs + beat.durMs;
const capOf = (font: GraphicFace, sizePx: number): number => font.capHeight * sizePx;
/** First cap top to last baseline: the height a plate centres its text on. */
const inkHeight = (block: TextBlock): number => (block.lines.length > 0 ? block.lines[block.lines.length - 1]!.baseline : 0);

interface BlockSpec {
  readonly size: number;
  readonly min: number;
  readonly maxWidth: number;
  readonly lines?: number;
  readonly lineHeight?: number;
  readonly font?: GraphicFace;
}

/** The marked phrase: title font, up to two lines, never broken mid-word. */
const primaryBlock = (c: Ctx, o: BlockSpec, text = c.primary): TextBlock =>
  wholeWordBlock({ text, font: o.font ?? c.title, sizePx: o.size * c.u, minSizePx: o.min * c.u, maxWidth: o.maxWidth * c.u, maxLines: o.lines ?? 2, lineHeight: o.lineHeight ?? 1.08 }, c.input.measure);

/** The context line: body font, up to two lines. */
const contextBlock = (c: Ctx, o: BlockSpec, text = c.context): TextBlock =>
  wholeWordBlock({ text, font: o.font ?? c.body, sizePx: o.size * c.u, minSizePx: o.min * c.u, maxWidth: o.maxWidth * c.u, maxLines: o.lines ?? 2, lineHeight: o.lineHeight ?? 1.2 }, c.input.measure);

/** Text that reads on `background`: `preferred` when it reaches 3:1, else the best of near-black and white. */
const readableOn = (preferred: string, background: string): string => (contrastRatio(preferred, background) >= 3 ? preferred : contrastText(background));

interface LinesOptions {
  readonly id: string;
  readonly z: number;
  /** The block's centre (`center`) or left edge (`left`), px. */
  readonly x: number;
  readonly align?: "center" | "left";
  /** Cap top of the first line, px. */
  readonly top: number;
  readonly fill: string;
  readonly enter: Beat;
  readonly exit: Beat;
  /** Rise distance, u (default 14). */
  readonly rise?: number;
  /** Settle from this scale about the block's centre instead of rising. */
  readonly scaleFrom?: number;
}

/** A block's lines rising (or settling) in together and fading in turn; they sink and fade out in reverse. */
function textLines(c: Ctx, block: TextBlock, o: LinesOptions): Piece[] {
  const turns = sequentialFades(o.enter, o.exit, block.lines.length);
  const align = o.align ?? "center";
  const pivot = { x: align === "center" ? o.x : o.x + block.width / 2, y: o.top + inkHeight(block) / 2 };
  return block.lines.map((line, index) => {
    const anchor = { x: o.x, y: o.top + line.baseline };
    const geometry = o.scaleFrom
      ? moveTrack(pivot, { move: { pose: { scale: o.scaleFrom }, ease: "outQuint", fadeShare: 0.5 }, beat: o.enter }, { move: combine(shrink(0.94), fade()), beat: o.exit })
      : moveTrack(anchor, { move: rise((o.rise ?? 14) * c.u), beat: o.enter }, { move: combine(sink(8 * c.u), fade()), beat: o.exit });
    return blockTextPiece(block, {
      id: `${o.id}:${index}`,
      z: o.z,
      fromMs: c.ph.fromMs,
      toMs: c.ph.toMs,
      text: line.text,
      fill: o.fill,
      anchor: align === "center" ? "baseline-center" : "baseline-left",
      track: { ...geometry, o: fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut) },
      ...(o.scaleFrom ? { origin: originFor(pivot, anchor) } : {}),
      language: c.input.language,
    });
  });
}

/** A shape at rest with its drawing anchored at `anchor`, popping opaque from nothing about `pivot` and shrinking back into it. */
function popShape(c: Ctx, o: { id: string; z: number; anchor: Pt; pivot?: Pt; path: PathCmd[]; fill?: string; stroke?: { widthPx: number; colour: string }; enter: Beat; leave: Beat; rz?: { from: number; to: number } }): ShapePiece {
  const pivot = o.pivot ?? o.anchor;
  const track = moveTrack(pivot, { move: popOpaque(0), beat: o.enter }, { move: shrinkOpaque(), beat: o.leave });
  if (o.rz) track.rz = o.rz.from === o.rz.to ? [[o.enter.startMs, o.rz.to]] : [[o.enter.startMs, o.rz.from], [end(o.enter), o.rz.to, "outBack"]];
  return {
    id: o.id,
    kind: "shape",
    z: o.z,
    fromMs: c.ph.fromMs,
    toMs: c.ph.toMs,
    track,
    ...(pivot !== o.anchor ? { origin: originFor(pivot, o.anchor) } : {}),
    path: o.path,
    ...(o.fill ? { fill: { colour: o.fill } } : {}),
    ...(o.stroke ? { stroke: o.stroke } : {}),
  };
}

/** A still shape (anchored at `anchor`) shown through a canvas-px clip. */
function clippedShape(c: Ctx, o: { id: string; z: number; anchor: Pt; path: PathCmd[]; fill?: string; stroke?: { widthPx: number; colour: string }; clip: Clip }): ShapePiece {
  return {
    id: o.id,
    kind: "shape",
    z: o.z,
    fromMs: c.ph.fromMs,
    toMs: c.ph.toMs,
    track: { x: [[c.ph.fromMs, o.anchor.x]], y: [[c.ph.fromMs, o.anchor.y]] },
    clip: o.clip,
    path: o.path,
    ...(o.fill ? { fill: { colour: o.fill } } : {}),
    ...(o.stroke ? { stroke: o.stroke } : {}),
  };
}

/** A plate that rises and fades in (opaque by 40% of its beat, before its text lands) and shrinks away opaque after its text left. */
function risingPlate(c: Ctx, o: { id: string; z: number; centre: Pt; width: number; height: number; radius: number; fill: string; enter: Beat; leave: Beat; shadow?: boolean }): ShapePiece {
  return {
    id: o.id,
    kind: "shape",
    z: o.z,
    fromMs: c.ph.fromMs,
    toMs: c.ph.toMs,
    track: moveTrack(o.centre, { move: { ...combine(rise(18 * c.u), fadeScale(0.94)), fadeShare: 0.4 }, beat: o.enter }, { move: shrinkOpaque(), beat: o.leave }),
    path: roundedRectPath(-o.width / 2, -o.height / 2, o.width, o.height, o.radius),
    fill: { colour: o.fill },
    ...(o.shadow ? { shadows: [softShadow(c.u)] } : {}),
  };
}

/**
 * The context line on its own pill under a motif: the pill rises in from `at` (fraction of the intro),
 * its text follows once the pill is opaque; on the way out the text leaves first, then the pill.
 */
function contextPill(c: Ctx, block: TextBlock, o: { cx: number; top: number; fill: string; textFill: string; padX: number; padY: number; at: number; z: number }): Piece[] {
  if (block.lines.length === 0) return [];
  const { u, ph } = c;
  const height = inkHeight(block) + 2 * o.padY * u;
  const width = block.width + 2 * o.padX * u;
  const radius = block.lines.length > 1 ? Math.min(height / 2, 24 * u) : height / 2;
  return [
    risingPlate(c, { id: "context:pill", z: o.z, centre: { x: o.cx, y: o.top + height / 2 }, width, height, radius, fill: o.fill, enter: introSpan(ph, o.at, o.at + 0.22), leave: outroSpan(ph, 0.18, 0.5) }),
    ...textLines(c, block, { id: "context", z: o.z + 1, x: o.cx, top: o.top + o.padY * u, fill: o.textFill, enter: introSpan(ph, o.at + 0.1, Math.min(o.at + 0.32, 0.98)), exit: outroSpan(ph, 0, 0.18) }),
  ];
}

/** Every piece moved by (dx, dy): positions and canvas-px clips. */
function shifted(pieces: readonly Piece[], dx: number, dy: number): Piece[] {
  return pieces.map((piece) => {
    const track: Track = { ...piece.track, ...(piece.track.x ? { x: shiftFrames(piece.track.x, dx) } : {}), ...(piece.track.y ? { y: shiftFrames(piece.track.y, dy) } : {}) };
    const clip: Clip | undefined = piece.clip && piece.clip.radius === undefined ? { ...piece.clip, x1: shiftFrames(piece.clip.x1, dx), x2: shiftFrames(piece.clip.x2, dx), y1: shiftFrames(piece.clip.y1, dy), y2: shiftFrames(piece.clip.y2, dy) } : piece.clip;
    return { ...piece, track, ...(clip ? { clip } : {}) } as Piece;
  });
}

/** The pieces centred on the placement by their rest box, reflected for right-to-left text when `mirror`, and that box. */
function finish(c: Ctx, pieces: Piece[], mirror = true): GraphicBuildResult {
  const { measure } = c.input;
  const box = restBox(pieces, measure, c.ph, c.centre);
  const moved = shifted(pieces, c.centre.x - (box.x1 + box.x2) / 2, c.centre.y - (box.y1 + box.y2) / 2);
  const out = mirror && c.rtl ? mirrorPieces(moved, c.centre.x, measure) : moved;
  return { pieces: out, box: restBox(out, measure, c.ph, c.centre) };
}

/** Text leaves in two turns: the context first, then the phrase. */
const exits = (ph: Phases) => ({ context: outroSpan(ph, 0, 0.2), primary: outroSpan(ph, 0.2, 0.42) });

// ─── keyword-pop-sharp-rebuttal ────────────────────────────────────────────

const REB = { size: 92, min: 58, maxW: 640, ctxSize: 38, ctxMin: 30, ctxMaxW: 600, padX: 56, padY: 48, gap: 30, minW: 320, stroke: 7, slab: 16, tail: 74, tilt: 7 } as const;
const REB_Z = { slab: 0, panel: 1, text: 2 } as const;

/** The angular rebuttal panel `width` × `height` about (0, 0), its pointed tail down at the lower left; and the tail tip. */
function rebuttalPath(width: number, height: number, u: number, tail: number): { path: PathCmd[]; tip: Pt } {
  const hw = width / 2;
  const hh = height / 2;
  const tip = { x: -hw + width * 0.06, y: hh + tail };
  const points: [number, number][] = [
    [-hw - 14 * u, -hh + 10 * u],
    [-hw + width * 0.28, -hh - 16 * u],
    [hw + 18 * u, -hh - 2 * u],
    [hw + 10 * u, hh * 0.3],
    [hw - 2 * u, hh + 12 * u],
    [-hw + width * 0.38, hh + 4 * u],
    [tip.x, tip.y],
    [-hw + width * 0.2, hh + 6 * u],
    [-hw + 4 * u, hh - 2 * u],
    [-hw - 10 * u, hh * 0.1],
  ];
  return { path: polygonPath(points), tip };
}

function sharpRebuttal(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = REB;
  const prim = primaryBlock(c, { size: P.size, min: P.min, maxWidth: P.maxW });
  const ctx = contextBlock(c, { size: P.ctxSize, min: P.ctxMin, maxWidth: P.ctxMaxW, font: c.bodyBold });
  const primH = inkHeight(prim);
  const ctxH = inkHeight(ctx);
  const gap = primH > 0 && ctxH > 0 ? P.gap * u : 0;
  const contentH = primH + gap + ctxH;
  const width = Math.max(P.minW * u, Math.max(prim.width, ctx.width) + 2 * P.padX * u);
  const height = contentH + 2 * P.padY * u;
  const { path, tip } = rebuttalPath(width, height, u, P.tail * u);
  const centre = c.centre;
  const slab = P.slab * u;
  const pieces: Piece[] = [];
  const outline = { widthPx: P.stroke * u, colour: c.ink };
  const turn = { from: -P.tilt, to: 0 };
  pieces.push(popShape(c, { id: "slab", z: REB_Z.slab, anchor: { x: centre.x + slab, y: centre.y + slab }, pivot: { x: centre.x + tip.x + slab, y: centre.y + tip.y + slab }, path, fill: c.accent, stroke: outline, enter: introSpan(ph, 0.1, 0.5), leave: outroSpan(ph, 0.46, 0.92), rz: turn }));
  pieces.push(popShape(c, { id: "panel", z: REB_Z.panel, anchor: centre, pivot: { x: centre.x + tip.x, y: centre.y + tip.y }, path, fill: c.panel, stroke: outline, enter: introSpan(ph, 0.02, 0.44), leave: outroSpan(ph, 0.42, 0.86), rz: turn }));
  const top = centre.y - contentH / 2;
  const out = exits(ph);
  pieces.push(...textLines(c, prim, { id: "word", z: REB_Z.text, x: centre.x, top, fill: c.ink, enter: introSpan(ph, 0.4, 0.66), exit: out.primary }));
  pieces.push(...textLines(c, ctx, { id: "context", z: REB_Z.text, x: centre.x, top: top + primH + gap, fill: readableOn(c.accent, c.panel), enter: introSpan(ph, 0.66, 0.92), exit: out.context }));
  return finish(c, pieces);
}

// ─── keyword-pop-oops-correction ───────────────────────────────────────────

const OOPS = { wordSize: 48, wordMin: 34, wordMaxW: 560, padX: 30, padY: 22, emptyW: 220, strike: 9, strikeOver: 10, strikeLift: 5, repSize: 82, repMin: 52, repMaxW: 680, cardPadX: 46, cardPadY: 40, cardMinW: 300, gap: 20, radius: 26 } as const;
const OOPS_Z = { pill: 0, word: 1, strike: 2, card: 0, rep: 1 } as const;

function oopsCorrection(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = OOPS;
  const word = wholeWordBlock({ text: c.word, font: c.bodyBold, sizePx: P.wordSize * u, minSizePx: P.wordMin * u, maxWidth: P.wordMaxW * u, maxLines: 2, lineHeight: 1.18 }, c.input.measure);
  const rep = primaryBlock(c, { size: P.repSize, min: P.repMin, maxWidth: P.repMaxW, lineHeight: 1.06 }, c.replacement);
  const hasRep = rep.lines.length > 0;
  // With both blank the struck pill stays (empty), so the graphic still shows its mark.
  const hasPill = word.lines.length > 0 || !hasRep;
  const pieces: Piece[] = [];
  const cx = c.centre.x;
  let top = c.centre.y;
  const out = exits(ph);
  let pillW = 0;
  if (hasPill) {
    const textH = word.lines.length > 0 ? inkHeight(word) : capOf(c.bodyBold, P.wordSize * u);
    pillW = Math.max(word.width + 2 * P.padX * u, word.lines.length > 0 ? 0 : P.emptyW * u);
    const pillH = textH + 2 * P.padY * u;
    const pillCentre = { x: cx, y: top + pillH / 2 };
    pieces.push(popShape(c, { id: "pill", z: OOPS_Z.pill, anchor: pillCentre, path: roundedRectPath(-pillW / 2, -pillH / 2, pillW, pillH, word.lines.length > 1 ? 22 * u : pillH / 2), fill: c.panel, enter: introSpan(ph, 0, 0.3), leave: outroSpan(ph, 0.45, 0.92) }));
    pieces.push(...textLines(c, word, { id: "word", z: OOPS_Z.word, x: cx, top: top + P.padY * u, fill: mutedText(c.ink, c.panel, 0.35), enter: introSpan(ph, 0.12, 0.36), exit: outroSpan(ph, 0.22, 0.44) }));
    // The correction mark: one accent stroke through each line, drawn left to right in turn.
    const cap = capOf(c.bodyBold, word.lines.length > 0 ? word.sizePx : P.wordSize * u);
    const rows = word.lines.length > 0 ? word.lines.map((line) => ({ width: line.width, baseline: line.baseline })) : [{ width: pillW - 2 * P.padX * u, baseline: cap }];
    const beats = splitBeat(introSpan(ph, 0.38, 0.56), rows.map((row) => Math.max(row.width, 1)));
    rows.forEach((row, index) => {
      const half = row.width / 2 + P.strikeOver * u;
      const lift = P.strikeLift * u;
      const anchor = { x: cx, y: top + P.padY * u + row.baseline - cap * 0.4 };
      const reach = P.strike * u + lift;
      const box = { x1: anchor.x - half - reach, y1: anchor.y - reach - lift, x2: anchor.x + half + reach, y2: anchor.y + reach + lift };
      pieces.push(clippedShape(c, { id: `strike:${index}`, z: OOPS_Z.strike, anchor, path: polylinePath([[-half, lift], [half, -lift]]), stroke: { widthPx: P.strike * u, colour: c.accent }, clip: wipeClip(box, "left", beats[index]!, outroSpan(ph, 0, 0.22), "out") }));
    });
    top += pillH + P.gap * u;
  }
  if (hasRep) {
    const cardW = Math.max(P.cardMinW * u, rep.width + 2 * P.cardPadX * u, pillW + 60 * u);
    const cardH = inkHeight(rep) + 2 * P.cardPadY * u;
    const onAccent = contrastText(c.accent);
    pieces.push({
      id: "card",
      kind: "shape",
      z: OOPS_Z.card,
      fromMs: ph.fromMs,
      toMs: ph.toMs,
      // Slides up from underneath; opaque by 40% of its beat, before the replacement lands on it.
      track: moveTrack({ x: cx, y: top + cardH / 2 }, { move: { ...combine(rise(70 * u), fadeScale(0.96)), fadeShare: 0.4 }, beat: introSpan(ph, 0.5, 0.82) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.22, 0.66) }),
      path: roundedRectPath(-cardW / 2, -cardH / 2, cardW, cardH, P.radius * u),
      fill: { colour: c.accent },
    });
    pieces.push(...textLines(c, rep, { id: "replacement", z: OOPS_Z.rep, x: cx, top: top + P.cardPadY * u, fill: onAccent, enter: introSpan(ph, 0.66, 0.94), exit: out.context }));
  }
  return finish(c, pieces);
}

// ─── keyword-pop-keyword-lightning ─────────────────────────────────────────

const LIT = { size: 100, min: 60, maxW: 620, padX: 50, padY: 34, slant: 28, minW: 280, radius: 12, bolt: 96, boltStroke: 5, boltLift: 26, boltOut: 6, boltTilt: 10, ctxSize: 36, ctxMin: 28, ctxMaxW: 600, tabPadX: 28, tabPadY: 18, tabSlant: 14, tabGap: 16 } as const;
const LIT_Z = { ribbon: 0, text: 1, tab: 0, tabText: 1, bolt: 3 } as const;

/** A lightning bolt `size` tall about (0, 0), its top leaning right (`flip`: leaning left). */
function boltPath(size: number, flip: boolean): PathCmd[] {
  const points: [number, number][] = [[0.14, -0.5], [-0.22, 0.06], [-0.02, 0.06], [-0.16, 0.5], [0.24, -0.1], [0.04, -0.1]];
  return polygonPath(points.map(([x, y]) => [(flip ? -x : x) * size, y * size]));
}

/** A parallelogram `width` × `height` about (0, 0), its top edge shifted right by `slant`. */
const slantedPath = (width: number, height: number, slant: number, radius: number): PathCmd[] =>
  roundedPolygonPath([[-width / 2 + slant, -height / 2], [width / 2 + slant, -height / 2], [width / 2 - slant, height / 2], [-width / 2 - slant, height / 2]], radius);

function keywordLightning(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = LIT;
  const prim = primaryBlock(c, { size: P.size, min: P.min, maxWidth: P.maxW });
  const ctx = contextBlock(c, { size: P.ctxSize, min: P.ctxMin, maxWidth: P.ctxMaxW, font: c.bodyBold });
  const primH = prim.lines.length > 0 ? inkHeight(prim) : capOf(c.title, P.size * u);
  const width = Math.max(P.minW * u, prim.width + 2 * P.padX * u);
  const height = primH + 2 * P.padY * u;
  const s = P.slant * u;
  const { x: cx, y: cy } = c.centre;
  const out = exits(ph);
  const pieces: Piece[] = [];
  const ribbonBox = { x1: cx - width / 2 - s - 2 * u, y1: cy - height / 2 - 2 * u, x2: cx + width / 2 + s + 2 * u, y2: cy + height / 2 + 2 * u };
  pieces.push(clippedShape(c, { id: "ribbon", z: LIT_Z.ribbon, anchor: c.centre, path: slantedPath(width, height, s, P.radius * u), fill: c.panel, clip: wipeClip(ribbonBox, "left", introSpan(ph, 0, 0.24), outroSpan(ph, 0.4, 0.8), "outExpo") }));
  pieces.push(...textLines(c, prim, { id: "word", z: LIT_Z.text, x: cx, top: cy - primH / 2, fill: c.ink, enter: introSpan(ph, 0.2, 0.5), exit: out.primary, scaleFrom: 1.25 }));
  // Two outlined bolts flick in at the ribbon's top corners, leaning outwards.
  const boltY = cy - height / 2 - P.boltLift * u;
  const bolts = [
    { id: "bolt:right", x: cx + width / 2 + s + P.boltOut * u, flip: false, tilt: P.boltTilt, enter: introSpan(ph, 0.5, 0.74) },
    { id: "bolt:left", x: cx - width / 2 + s - P.boltOut * u, flip: true, tilt: -P.boltTilt, enter: introSpan(ph, 0.56, 0.8) },
  ];
  bolts.forEach((bolt, index) => {
    pieces.push(popShape(c, { id: bolt.id, z: LIT_Z.bolt, anchor: { x: bolt.x, y: boltY }, path: boltPath(P.bolt * u, bolt.flip), fill: c.accent, stroke: { widthPx: P.boltStroke * u, colour: c.ink }, enter: bolt.enter, leave: outroSpan(ph, 0.24 + 0.06 * index, 0.5 + 0.06 * index), rz: { from: bolt.tilt * 3.5, to: bolt.tilt } }));
  });
  if (ctx.lines.length > 0) {
    const tabW = ctx.width + 2 * P.tabPadX * u;
    const tabH = inkHeight(ctx) + 2 * P.tabPadY * u;
    const ts = P.tabSlant * u;
    const tabCentre = { x: cx, y: cy + height / 2 + P.tabGap * u + tabH / 2 };
    const tabBox = { x1: tabCentre.x - tabW / 2 - ts - 2 * u, y1: tabCentre.y - tabH / 2 - 2 * u, x2: tabCentre.x + tabW / 2 + ts + 2 * u, y2: tabCentre.y + tabH / 2 + 2 * u };
    pieces.push(clippedShape(c, { id: "tab", z: LIT_Z.tab, anchor: tabCentre, path: slantedPath(tabW, tabH, ts, 8 * u), fill: c.ink, clip: wipeClip(tabBox, "left", introSpan(ph, 0.54, 0.76), outroSpan(ph, 0.18, 0.44), "outExpo") }));
    pieces.push(...textLines(c, ctx, { id: "context", z: LIT_Z.tabText, x: cx, top: tabCentre.y - tabH / 2 + P.tabPadY * u, fill: readableOn(c.panel, c.ink), enter: introSpan(ph, 0.7, 0.96), exit: out.context, rise: 8 }));
  }
  return finish(c, pieces);
}

// ─── keyword-pop-handwritten-command ───────────────────────────────────────

const HW = { size: 170, min: 80, maxW: 620, lineHeight: 0.98, padX: 64, padTop: 50, padBottom: 50, emptyH: 120, gap: 20, ctxSize: 40, ctxMin: 30, ctxMaxW: 600, minW: 320, radius: 28, tilt: -2.5, settle: -9, stroke: 13, strokeIn: 30, strokeLen: 44 } as const;
const HW_Z = { card: 0, text: 1, strokes: 2 } as const;

function handwrittenCommand(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = HW;
  const prim = primaryBlock(c, { size: P.size, min: P.min, maxWidth: P.maxW, lineHeight: P.lineHeight });
  const ctx = contextBlock(c, { size: P.ctxSize, min: P.ctxMin, maxWidth: P.ctxMaxW });
  const primH = inkHeight(prim);
  const ctxH = inkHeight(ctx);
  const gap = primH > 0 && ctxH > 0 ? P.gap * u + prim.sizePx * 0.12 : 0;
  const contentH = primH + gap + ctxH;
  const width = Math.max(P.minW * u, Math.max(prim.width, ctx.width) + 2 * P.padX * u);
  const height = Math.max(P.emptyH * u, contentH) + (P.padTop + P.padBottom) * u;
  const { x: cx, y: cy } = c.centre;
  const out = exits(ph);
  const pieces: Piece[] = [];
  pieces.push(popShape(c, { id: "card", z: HW_Z.card, anchor: c.centre, path: roundedRectPath(-width / 2, -height / 2, width, height, P.radius * u), fill: c.panel, enter: introSpan(ph, 0, 0.3), leave: outroSpan(ph, 0.44, 0.92), rz: { from: P.settle, to: P.tilt } }));
  const top = cy - contentH / 2;
  // The phrase reveals through one horizontal mask (opaque, never fading) and wipes away the same way.
  if (primH > 0) {
    const reach = prim.sizePx * 0.4;
    const box = { x1: cx - prim.width / 2 - reach, y1: top - reach, x2: cx + prim.width / 2 + reach, y2: top + primH + reach };
    const clip = wipeClip(box, "left", introSpan(ph, 0.24, 0.56), outroSpan(ph, 0.14, 0.42), "inOut");
    prim.lines.forEach((line, index) => {
      pieces.push({ ...blockTextPiece(prim, { id: `word:${index}`, z: HW_Z.text, fromMs: ph.fromMs, toMs: ph.toMs, text: line.text, fill: c.ink, anchor: "baseline-center", track: { x: [[ph.fromMs, cx]], y: [[ph.fromMs, top + line.baseline]] }, language: c.input.language }), clip });
    });
  }
  // Three action strokes pop one after another at the phrase's upper right.
  const firstWidth = prim.lines[0]?.width ?? 160 * u;
  const corner = { x: cx + firstWidth / 2 + 6 * u, y: (primH > 0 ? top : cy - height / 2 + P.padTop * u) + 4 * u };
  [-84, -44, -4].forEach((deg, index) => {
    const rad = (deg * Math.PI) / 180;
    const from = { x: corner.x + Math.cos(rad) * P.strokeIn * u, y: corner.y + Math.sin(rad) * P.strokeIn * u };
    const length = P.strokeLen * u * (index === 1 ? 1.2 : 1);
    pieces.push(popShape(c, {
      id: `stroke:${index}`,
      z: HW_Z.strokes,
      anchor: from,
      path: polylinePath([[0, 0], [Math.cos(rad) * length, Math.sin(rad) * length]]),
      stroke: { widthPx: P.stroke * u, colour: c.accent },
      enter: introSpan(ph, 0.56 + 0.06 * index, 0.74 + 0.06 * index),
      leave: outroSpan(ph, 0.24 - 0.06 * index, 0.48 - 0.06 * index),
    }));
  });
  pieces.push(...textLines(c, ctx, { id: "context", z: HW_Z.text, x: cx, top: top + primH + gap, fill: mutedText(c.ink, c.panel, 0.25), enter: introSpan(ph, 0.7, 0.96), exit: out.context }));
  return finish(c, pieces);
}

// ─── keyword-pop-marker-spotlight ──────────────────────────────────────────

const MARK = { size: 88, min: 56, maxW: 560, padX: 30, padY: 22, minW: 220, radius: 14, stroke: 11, chunks: 24, turns: 1.12, tilt: -4, ctxSize: 36, ctxMin: 28, ctxMaxW: 600, pillPadX: 26, pillPadY: 18, pillGap: 26 } as const;
const MARK_Z = { strip: 0, text: 1, loop: 2, pill: 3 } as const;

/** A hand-drawn oval loop about (0, 0) with semi-axes `a` × `b`: a little over one turn, ending just outside its start. */
function ovalLoop(a: number, b: number, turns: number, tiltDeg: number): [number, number][] {
  const samples = 96;
  const tilt = (tiltDeg * Math.PI) / 180;
  const points: [number, number][] = [];
  for (let k = 0; k <= samples; k++) {
    const t = k / samples;
    const theta = (200 * Math.PI) / 180 + t * turns * 2 * Math.PI;
    const scale = 0.97 + 0.08 * t + 0.012 * Math.sin(3 * theta);
    const x = a * scale * Math.cos(theta);
    const y = b * scale * Math.sin(theta);
    points.push([x * Math.cos(tilt) - y * Math.sin(tilt), x * Math.sin(tilt) + y * Math.cos(tilt)]);
  }
  return points;
}

function markerSpotlight(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = MARK;
  const prim = primaryBlock(c, { size: P.size, min: P.min, maxWidth: P.maxW });
  const ctx = contextBlock(c, { size: P.ctxSize, min: P.ctxMin, maxWidth: P.ctxMaxW });
  const primH = prim.lines.length > 0 ? inkHeight(prim) : capOf(c.title, P.size * u);
  const width = Math.max(P.minW * u, prim.width + 2 * P.padX * u);
  const height = primH + 2 * P.padY * u;
  const { x: cx, y: cy } = c.centre;
  const out = exits(ph);
  const pieces: Piece[] = [];
  const stripBox = { x1: cx - width / 2, y1: cy - height / 2, x2: cx + width / 2, y2: cy + height / 2 };
  pieces.push(clippedShape(c, { id: "strip", z: MARK_Z.strip, anchor: c.centre, path: roundedRectPath(-width / 2, -height / 2, width, height, P.radius * u), fill: c.panel, clip: wipeClip(stripBox, "left", introSpan(ph, 0, 0.22), outroSpan(ph, 0.4, 0.8), "out") }));
  pieces.push(...textLines(c, prim, { id: "word", z: MARK_Z.text, x: cx, top: cy - primH / 2, fill: c.ink, enter: introSpan(ph, 0.2, 0.46), exit: out.primary }));
  // The oval encloses the strip's corners: wide enough to clear its ends, then tall enough to pass its corners.
  const hx = width / 2 + 8 * u;
  const hy = height / 2 + 4 * u;
  const a = Math.max(hx + 40 * u, hx * 1.18);
  const b = Math.max(hy + 34 * u, hy / Math.sqrt(1 - (hx / a) ** 2) + 8 * u);
  const loop = ovalLoop(a, b, P.turns, P.tilt).map(([x, y]) => [cx + x, cy + y] as [number, number]);
  pieces.push(...drawnPath({ id: "loop", z: MARK_Z.loop, points: loop, chunks: P.chunks, width: P.stroke * u, colour: c.accent, reveal: introSpan(ph, 0.32, 0.78), conceal: outroSpan(ph, 0.3, 0.86) }));
  const loopBottom = Math.max(...loop.map(([, y]) => y)) + (P.stroke / 2) * u;
  pieces.push(...contextPill(c, ctx, { cx, top: loopBottom + P.pillGap * u, fill: c.ink, textFill: readableOn(c.panel, c.ink), padX: P.pillPadX, padY: P.pillPadY, at: 0.64, z: MARK_Z.pill }));
  return finish(c, pieces);
}

// ─── keyword-pop-double-underline-punch ────────────────────────────────────

const DUP = { size: 96, min: 60, maxW: 640, padX: 56, padTop: 58, padBottom: 54, minW: 360, line1: 18, line2: 13, over: 18, gap1: 32, gap2: 22, ctxGap: 30, ctxSize: 38, ctxMin: 30, ctxMaxW: 600, radius: 30 } as const;
const DUP_Z = { card: 0, underline: 1, text: 2 } as const;

/** A pen underline `width` wide about (0, 0): a filled crescent thick in the middle, rising to the right (`fall`: falling). */
function underlinePath(width: number, thickness: number, fall: boolean): PathCmd[] {
  const h = width / 2;
  const t = thickness;
  const s = fall ? -1 : 1;
  return [
    ["M", -h, s * t * 0.55],
    ["C", -h * 0.5, -s * t * 0.15, h * 0.35, -s * t * 0.55, h, -s * t * 0.6],
    ["C", h * 0.4, -s * t * 0.05, -h * 0.45, s * t * 0.75, -h, s * t * 0.55],
    ["Z"],
  ];
}

function doubleUnderlinePunch(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = DUP;
  const prim = primaryBlock(c, { size: P.size, min: P.min, maxWidth: P.maxW });
  const ctx = contextBlock(c, { size: P.ctxSize, min: P.ctxMin, maxWidth: P.ctxMaxW });
  const primH = inkHeight(prim);
  const ctxH = inkHeight(ctx);
  const w1 = Math.max(200 * u, prim.width + 2 * P.over * u);
  const w2 = w1 * 0.74;
  // Rows relative to the content top: phrase, the two underlines, the context.
  const y1 = primH + (primH > 0 ? P.gap1 * u : 0);
  const y2 = y1 + P.gap2 * u;
  const linesBottom = y2 + P.line2 * u;
  const ctxTop = linesBottom + (ctxH > 0 ? P.ctxGap * u : 0);
  const contentH = ctxTop + ctxH;
  const width = Math.max(P.minW * u, w1 + 2 * (P.padX - P.over) * u, ctx.width + 2 * P.padX * u);
  const height = contentH + (P.padTop + P.padBottom) * u;
  const { x: cx, y: cy } = c.centre;
  const top = cy - height / 2 + P.padTop * u;
  const out = exits(ph);
  const pieces: Piece[] = [];
  pieces.push({
    id: "card",
    kind: "shape",
    z: DUP_Z.card,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    // Opaque by 35% of its beat, before any content lands on it; it leaves after its content.
    track: moveTrack(c.centre, { move: { ...combine(rise(40 * u), fadeScale(0.94)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.56) }, { move: shrink(0.94), beat: outroSpan(ph, 0.5, 1) }),
    path: roundedRectPath(-width / 2, -height / 2, width, height, P.radius * u),
    fill: { colour: c.panel },
    shadows: [softShadow(u)],
  });
  pieces.push(...textLines(c, prim, { id: "word", z: DUP_Z.text, x: cx, top, fill: c.ink, enter: introSpan(ph, 0.24, 0.5), exit: out.primary }));
  // Two uneven underlines: the long one wipes in from the left, the shorter one from the right, offset right and falling.
  const lines = [
    { id: "underline:0", width: w1, thickness: P.line1 * u, x: cx, y: top + y1, side: "left" as const, fall: false, enter: introSpan(ph, 0.42, 0.66), leave: outroSpan(ph, 0.08, 0.3) },
    { id: "underline:1", width: w2, thickness: P.line2 * u, x: cx + w1 * 0.1, y: top + y2, side: "right" as const, fall: true, enter: introSpan(ph, 0.56, 0.8), leave: outroSpan(ph, 0, 0.22) },
  ];
  for (const line of lines) {
    const reach = line.thickness;
    const box = { x1: line.x - line.width / 2 - reach, y1: line.y - reach, x2: line.x + line.width / 2 + reach, y2: line.y + reach };
    pieces.push(clippedShape(c, { id: line.id, z: DUP_Z.underline, anchor: { x: line.x, y: line.y }, path: underlinePath(line.width, line.thickness, line.fall), fill: c.accent, clip: wipeClip(box, line.side, line.enter, line.leave, "inOut") }));
  }
  pieces.push(...textLines(c, ctx, { id: "context", z: DUP_Z.text, x: cx, top: top + ctxTop, fill: mutedText(c.ink, c.panel, 0.3), enter: introSpan(ph, 0.68, 0.94), exit: out.context }));
  return finish(c, pieces);
}

// ─── keyword-pop-radiant-keyword ───────────────────────────────────────────

const RAD = { size: 92, min: 58, maxW: 600, padX: 44, padY: 34, minW: 240, radius: 26, gap: 24, ray: 50, rayDiag: 42, rayW: 13, ctxSize: 36, ctxMin: 28, ctxMaxW: 600, pillPadX: 26, pillPadY: 18, pillGap: 26 } as const;
const RAD_Z = { patch: 0, text: 1, rays: 2, pill: 3 } as const;

function radiantKeyword(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = RAD;
  const prim = primaryBlock(c, { size: P.size, min: P.min, maxWidth: P.maxW });
  const ctx = contextBlock(c, { size: P.ctxSize, min: P.ctxMin, maxWidth: P.ctxMaxW });
  const primH = prim.lines.length > 0 ? inkHeight(prim) : capOf(c.title, P.size * u);
  const width = Math.max(P.minW * u, prim.width + 2 * P.padX * u);
  const height = primH + 2 * P.padY * u;
  const { x: cx, y: cy } = c.centre;
  const out = exits(ph);
  const pieces: Piece[] = [];
  pieces.push(popShape(c, { id: "patch", z: RAD_Z.patch, anchor: c.centre, path: roundedRectPath(-width / 2, -height / 2, width, height, P.radius * u), fill: c.panel, enter: introSpan(ph, 0, 0.34), leave: outroSpan(ph, 0.5, 0.94) }));
  pieces.push(...textLines(c, prim, { id: "word", z: RAD_Z.text, x: cx, top: cy - primH / 2, fill: c.ink, enter: introSpan(ph, 0.28, 0.52), exit: out.primary }));
  // Eight rays: one off each edge's middle and one off each corner, extending in opposing pairs.
  const hw = width / 2;
  const hh = height / 2;
  const g = P.gap * u;
  const d = Math.SQRT1_2;
  const diagonal = g * 0.55;
  const pairs: [number, number, number, number, number][][] = [
    [[hw + g, 0, 1, 0, P.ray], [-hw - g, 0, -1, 0, P.ray]],
    [[0, -hh - g, 0, -1, P.ray], [0, hh + g, 0, 1, P.ray]],
    [[-hw - diagonal, -hh - diagonal, -d, -d, P.rayDiag], [hw + diagonal, hh + diagonal, d, d, P.rayDiag]],
    [[hw + diagonal, -hh - diagonal, d, -d, P.rayDiag], [-hw - diagonal, hh + diagonal, -d, d, P.rayDiag]],
  ];
  pairs.forEach((pair, pairIndex) => {
    pair.forEach(([x, y, dx, dy, length], side) => {
      pieces.push(popShape(c, {
        id: `ray:${pairIndex * 2 + side}`,
        z: RAD_Z.rays,
        anchor: { x: cx + x, y: cy + y },
        path: polylinePath([[0, 0], [dx * length * u, dy * length * u]]),
        stroke: { widthPx: P.rayW * u, colour: c.accent },
        enter: introSpan(ph, 0.36 + 0.07 * pairIndex, 0.56 + 0.07 * pairIndex),
        leave: outroSpan(ph, 0.3 + 0.04 * (3 - pairIndex), 0.5 + 0.04 * (3 - pairIndex)),
      }));
    });
  });
  pieces.push(...contextPill(c, ctx, { cx, top: cy + hh + g + P.ray * u + (P.rayW / 2) * u + P.pillGap * u, fill: c.ink, textFill: readableOn(c.panel, c.ink), padX: P.pillPadX, padY: P.pillPadY, at: 0.64, z: RAD_Z.pill }));
  return finish(c, pieces);
}

// ─── keyword-pop-crowned-takeaway ──────────────────────────────────────────

const CROWN = { size: 92, min: 58, maxW: 640, padX: 58, padTop: 40, padBottom: 52, minW: 380, radius: 30, crownMin: 90, crownMax: 150, crownGap: 14, crownStroke: 9, crownChunks: 22, crownTilt: -7, dot: 8, baseGap: 30, baseStroke: 6, ctxGap: 34, ctxSize: 38, ctxMin: 30, ctxMaxW: 600 } as const;
const CROWN_Z = { card: 0, base: 1, text: 2, crown: 3 } as const;

function crownedTakeaway(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = CROWN;
  const { measure } = c.input;
  const prim = primaryBlock(c, { size: P.size, min: P.min, maxWidth: P.maxW });
  const ctx = contextBlock(c, { size: P.ctxSize, min: P.ctxMin, maxWidth: P.ctxMaxW });
  const primH = inkHeight(prim);
  const ctxH = inkHeight(ctx);
  // The crown sits over the first word as drawn (its visual place, whatever the line's direction).
  const line0 = prim.lines[0];
  const firstWord = line0?.text.trim().split(/\s+/u)[0] ?? "";
  const span = line0 ? phraseSpans(prim, firstWord, measure).find((candidate) => candidate.line === 0) : undefined;
  const crownW = Math.min(P.crownMax * u, Math.max(P.crownMin * u, (span ? span.x2 - span.x1 : 0) * 0.7));
  const crownH = crownW * 0.6;
  const baseW = Math.max(220 * u, prim.width * 0.92);
  // Rows relative to the content top: crown, headline, baseline, context.
  // The tilt drops the crown's left base and lifts its right tip; tall glyphs (CJK, accents) reach above the cap height.
  const sway = (crownW / 2) * Math.sin((Math.abs(P.crownTilt) * Math.PI) / 180);
  const lift = P.crownGap * u + prim.sizePx * 0.14 + sway;
  const headTop = crownH * 1.12 + sway + lift;
  const baseY = headTop + primH + P.baseGap * u;
  const ctxTop = baseY + (ctxH > 0 ? P.ctxGap * u : 0);
  const contentH = ctxTop + ctxH;
  const width = Math.max(P.minW * u, Math.max(prim.width, ctx.width, baseW) + 2 * P.padX * u);
  const height = contentH + (P.padTop + P.padBottom) * u;
  const { x: cx, y: cy } = c.centre;
  const top = cy - height / 2 + P.padTop * u;
  const out = exits(ph);
  const pieces: Piece[] = [];
  pieces.push({
    id: "card",
    kind: "shape",
    z: CROWN_Z.card,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack(c.centre, { move: { ...combine(rise(40 * u), fadeScale(0.94)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.5) }, { move: shrink(0.94), beat: outroSpan(ph, 0.5, 1) }),
    path: roundedRectPath(-width / 2, -height / 2, width, height, P.radius * u),
    fill: { colour: c.panel },
    shadows: [softShadow(u)],
  });
  pieces.push(...textLines(c, prim, { id: "word", z: CROWN_Z.text, x: cx, top: top + headTop, fill: c.ink, enter: introSpan(ph, 0.2, 0.46), exit: out.primary, rise: 22 }));

  const crownX = line0 && span ? cx - line0.width / 2 + (span.x1 + span.x2) / 2 : cx;
  const crownBase = { x: crownX, y: top + headTop - lift };
  const tilt = (P.crownTilt * Math.PI) / 180;
  const turn = ([x, y]: PathPoint): [number, number] => [crownBase.x + x * Math.cos(tilt) - y * Math.sin(tilt), crownBase.y + x * Math.sin(tilt) + y * Math.cos(tilt)];
  const w = crownW;
  const h = crownH;
  const tips: PathPoint[] = [[-w / 2 - 0.04 * w, -h], [0, -1.12 * h], [w / 2 + 0.04 * w, -h]];
  const outlinePoints: PathPoint[] = [[-w / 2, 0], tips[0]!, [-w / 4, -0.42 * h], tips[1]!, [w / 4, -0.42 * h], tips[2]!, [w / 2, 0], [-w / 2 - 0.03 * w, 0.05 * h]];
  pieces.push(...drawnPath({ id: "crown", z: CROWN_Z.crown, points: outlinePoints.map(turn), chunks: P.crownChunks, width: P.crownStroke * u, colour: c.accent, reveal: introSpan(ph, 0.42, 0.72), conceal: outroSpan(ph, 0.2, 0.5) }));
  tips.forEach((tip, index) => {
    const [x, y] = turn([tip[0], tip[1] - P.dot * 1.6 * u]);
    pieces.push(popShape(c, { id: `crown:dot${index}`, z: CROWN_Z.crown, anchor: { x, y }, path: ellipsePath(0, 0, P.dot * u), fill: c.accent, enter: introSpan(ph, 0.68 + 0.04 * index, 0.84 + 0.04 * index), leave: outroSpan(ph, 0.12, 0.3) }));
  });

  // The loose baseline: one gentle wave under the headline, wiped in along the reading direction.
  const baseAnchor = { x: cx, y: top + baseY };
  const wave = flattenCubics([-baseW / 2, 2 * u], [[[-baseW / 6, 12 * u], [baseW / 6, -10 * u], [baseW / 2, -3 * u]]], 24);
  const reach = P.baseStroke * u + 12 * u;
  const baseBox = { x1: baseAnchor.x - baseW / 2 - reach, y1: baseAnchor.y - reach, x2: baseAnchor.x + baseW / 2 + reach, y2: baseAnchor.y + reach };
  pieces.push(clippedShape(c, { id: "baseline", z: CROWN_Z.base, anchor: baseAnchor, path: polylinePath(wave), stroke: { widthPx: P.baseStroke * u, colour: mutedText(c.ink, c.panel, 0.2) }, clip: wipeClip(baseBox, c.rtl ? "right" : "left", introSpan(ph, 0.7, 0.88), outroSpan(ph, 0.12, 0.32), "inOut") }));
  pieces.push(...textLines(c, ctx, { id: "context", z: CROWN_Z.text, x: cx, top: top + ctxTop, fill: mutedText(c.ink, c.panel, 0.3), enter: introSpan(ph, 0.76, 0.98), exit: out.context }));
  return finish(c, pieces, false);
}

// ─── keyword-pop-margin-hashtag ────────────────────────────────────────────

const HASH = { mark: 150, core: 15, casing: 25, slant: 0.08, bar: 0.19, cardGap: 22, size: 80, min: 52, maxW: 500, padX: 40, padY: 30, minW: 200, radius: 18, ctxSize: 34, ctxMin: 28, ctxMaxW: 520, tabPadX: 24, tabPadY: 16, tabGap: 12 } as const;
const HASH_Z = { casing: 0, core: 1, card: 2, text: 3 } as const;

function marginHashtag(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = HASH;
  const prim = primaryBlock(c, { size: P.size, min: P.min, maxWidth: P.maxW });
  const ctx = contextBlock(c, { size: P.ctxSize, min: P.ctxMin, maxWidth: P.ctxMaxW });
  const S = P.mark * u;
  const { x: hx, y: hy } = c.centre;
  const out = exits(ph);
  const pieces: Piece[] = [];
  // Four strokes, each an ink casing under an accent core, revealed in alternating directions.
  const strokes: { a: PathPoint; b: PathPoint; side: "top" | "bottom" | "left" | "right" }[] = [
    { a: [(-P.bar + P.slant) * S, -S / 2], b: [(-P.bar - P.slant) * S, S / 2], side: "top" },
    { a: [(P.bar + P.slant) * S, -S / 2], b: [(P.bar - P.slant) * S, S / 2], side: "bottom" },
    { a: [-S / 2, -P.bar * S], b: [S / 2, -P.bar * S], side: "left" },
    { a: [-S / 2, P.bar * S], b: [S / 2, P.bar * S], side: "right" },
  ];
  strokes.forEach((stroke, index) => {
    const reach = (P.casing / 2) * u;
    const box = { x1: hx + Math.min(stroke.a[0], stroke.b[0]) - reach, y1: hy + Math.min(stroke.a[1], stroke.b[1]) - reach, x2: hx + Math.max(stroke.a[0], stroke.b[0]) + reach, y2: hy + Math.max(stroke.a[1], stroke.b[1]) + reach };
    const clip = wipeClip(box, stroke.side, introSpan(ph, 0.08 * index, 0.16 + 0.08 * index), outroSpan(ph, 0.5 + 0.06 * index, 0.66 + 0.06 * index), "inOut");
    const path = polylinePath([stroke.a, stroke.b]);
    pieces.push(clippedShape(c, { id: `hash:casing${index}`, z: HASH_Z.casing, anchor: c.centre, path, stroke: { widthPx: P.casing * u, colour: c.ink }, clip }));
    pieces.push(clippedShape(c, { id: `hash:core${index}`, z: HASH_Z.core, anchor: c.centre, path, stroke: { widthPx: P.core * u, colour: c.accent }, clip }));
  });
  // The phrase card extends to the right of the mark; the context tab opens beneath it.
  const primH = prim.lines.length > 0 ? inkHeight(prim) : capOf(c.title, P.size * u);
  const cardW = Math.max(P.minW * u, prim.width + 2 * P.padX * u);
  const cardH = primH + 2 * P.padY * u;
  const left = hx + S / 2 + P.cardGap * u;
  const cardBox = { x1: left, y1: hy - cardH / 2, x2: left + cardW, y2: hy + cardH / 2 };
  pieces.push(clippedShape(c, { id: "card", z: HASH_Z.card, anchor: { x: left + cardW / 2, y: hy }, path: roundedRectPath(-cardW / 2, -cardH / 2, cardW, cardH, P.radius * u), fill: c.panel, clip: wipeClip(cardBox, "left", introSpan(ph, 0.36, 0.58), outroSpan(ph, 0.38, 0.7), "outQuint") }));
  pieces.push(...textLines(c, prim, { id: "word", z: HASH_Z.text, x: left + P.padX * u, align: "left", top: hy - primH / 2, fill: c.ink, enter: introSpan(ph, 0.52, 0.76), exit: out.primary, rise: 10 }));
  if (ctx.lines.length > 0) {
    const tabW = ctx.width + 2 * P.tabPadX * u;
    const tabH = inkHeight(ctx) + 2 * P.tabPadY * u;
    const tabTop = cardBox.y2 + P.tabGap * u;
    const tabBox = { x1: left, y1: tabTop, x2: left + tabW, y2: tabTop + tabH };
    pieces.push(clippedShape(c, { id: "tab", z: HASH_Z.card, anchor: { x: left + tabW / 2, y: tabTop + tabH / 2 }, path: roundedRectPath(-tabW / 2, -tabH / 2, tabW, tabH, 12 * u), fill: c.ink, clip: wipeClip(tabBox, "top", introSpan(ph, 0.6, 0.78), outroSpan(ph, 0.18, 0.4), "outQuint") }));
    pieces.push(...textLines(c, ctx, { id: "context", z: HASH_Z.text, x: left + P.tabPadX * u, align: "left", top: tabTop + P.tabPadY * u, fill: readableOn(c.panel, c.ink), enter: introSpan(ph, 0.78, 0.98), exit: out.context, rise: 8 }));
  }
  return finish(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "keyword-pop-sharp-rebuttal": sharpRebuttal,
  "keyword-pop-oops-correction": oopsCorrection,
  "keyword-pop-keyword-lightning": keywordLightning,
  "keyword-pop-handwritten-command": handwrittenCommand,
  "keyword-pop-marker-spotlight": markerSpotlight,
  "keyword-pop-double-underline-punch": doubleUnderlinePunch,
  "keyword-pop-radiant-keyword": radiantKeyword,
  "keyword-pop-crowned-takeaway": crownedTakeaway,
  "keyword-pop-margin-hashtag": marginHashtag,
};

export const keywordPopProgram: GraphicProgram = {
  family: "keyword-pop",
  build: (input) => (VARIANTS[input.variant] ?? keywordLightning)(input),
};
