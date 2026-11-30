import { ellipsePath, type Frames, type Measure, type PathCmd, type Piece, roundedRectPath, type ShapePiece, starPath, type Track } from "@narriflow/caption-scene";
import { motionGraphicScale, type ParsedGraphicNumber } from "@narriflow/validators";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  combine,
  contrastRatio,
  contrastText,
  countUp,
  fade,
  fadeFrames,
  fadeScale,
  formatGraphicNumber,
  type GraphicFace,
  graphicFace,
  icon,
  introSpan,
  lineAnchor,
  mixColour,
  moveTrack,
  mutedText,
  neutralTrack,
  originFor,
  outroSpan,
  panel,
  type Phases,
  phases,
  popOpaque,
  RATING_MAX,
  ratingValue,
  restBox,
  reversedPath,
  rise,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  slide,
  softShadow,
  type Step,
  starRating,
  starRowLayout,
  type TextAlign,
  type TextBlock,
  textBlock,
  wipeClip,
} from "../kit";

/**
 * rating-summary: one score, its review count and source, with stars or a stamp (families.md §24).
 *
 * - `rating-summary-five-star-score`: a card with a large counting score on one side of a drawn
 *   divider; on the other, five stars turn open one by one with the count and source beneath them.
 * - `rating-summary-score-stamp`: a tilted, hand-wobbled outline ring around a disc; the count heads
 *   the disc, the score rises into it through a clip and the source tab slides across its lower edge.
 * - `rating-summary-five-beat-rating`: five big stars land on five beats, the score stepping with them
 *   until a clipped last star resolves the fraction; count and source sit in a tinted footer.
 * - `rating-summary-frost-review-strip`: one flat translucent strip opens from its centre, stars pop
 *   across it above the count and source, and the score settles at its right end. Everything on the
 *   strip is opaque and revealed by clips (a translucent plate may carry no fading piece).
 * - `rating-summary-fractional-score-rail`: a recessed rail of stars filled by one horizontal sweep
 *   that stops inside the last star; a score tag slides out from under the rail's end.
 * - `rating-summary-five-star-emphasis`: five drawn (outline) stars pop above a dark rating pill that
 *   extends from a disc to reveal the score, count and source.
 *
 * The rating is clamped to `0..maximum` (`motionGraphicScale`: a blank or non-positive maximum reads as
 * 5, and a typed "x/d" counts only when d is that maximum); stars show it
 * normalised to five without changing the printed score. A blank rating draws empty stars and no score;
 * a blank maximum hides the "/max" readout. Count and source stay visible in every layout. Stars are
 * gold (the convention that reads as "rating" on any panel); the accent marks one element per layout.
 * Every reveal finishes inside the intro, so the reading hold is still.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const STAR_GOLD = "#F5B400";
const TIMING = { introMs: 680, outroMs: 300 } as const;

type Pt = { readonly x: number; readonly y: number };
type F = Frames;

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
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  /** The clamped score, or null for a blank rating. */
  readonly rating: number | null;
  readonly max: number;
  /** Stars filled, `0..5`. */
  readonly stars: number;
  /** Decimals the score prints with. */
  readonly decimals: number;
  /** The printed score ("" for a blank rating). */
  readonly readout: string;
  /** "/5", or "" for a blank maximum or rating. */
  readonly outOf: string;
  readonly count: string;
  readonly source: string;
  readonly rtl: boolean;
  readonly language: string | null;
  /** Content leaves over the first half of the outro. */
  readonly exit: Step;
}

/** `minDecimals..2` places: a five-star score reads "4.8" or "5.0", a stamp "8". */
function context(input: GraphicBuildInput, minDecimals: number): Ctx {
  const { u, colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const maxField = fields.maximum;
  // The scale a typed "x/d" rating is judged against (validators), so the stars agree with the resolver.
  const max = motionGraphicScale(maxField);
  const maxValue = maxField?.number?.value ?? 0;
  const rating = ratingValue(fields.rating, max, max);
  const decimals = Math.min(2, Math.max(minDecimals, fields.rating?.number?.decimals ?? 0));
  const readout = rating === null ? "" : formatGraphicNumber(rating, decimals, false);
  const maxShown = (maxField?.text ?? "").trim() !== "";
  const outOf = rating !== null && maxShown ? `/${formatGraphicNumber(max, Math.min(2, maxValue > 0 ? (maxField?.number?.decimals ?? 0) : 0), false)}` : "";
  const count = fields.count?.text ?? "";
  const source = fields.source?.text ?? "";
  const probe = textBlock({ text: [count, source].find((text) => text.trim() !== "") ?? "", font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  return {
    input,
    u,
    measure: input.measure,
    ph,
    centre: input.centerPx,
    panel: panelColour,
    ink,
    accent: colours.accent!,
    muted: mutedText(ink, panelColour, 0.4),
    title: graphicFace(input.fonts.title ?? "Space Grotesk", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    rating,
    max,
    stars: rating === null ? 0 : (rating / max) * RATING_MAX,
    decimals,
    readout,
    outOf,
    count,
    source,
    rtl: probe.direction === "rtl",
    language: input.language,
    exit: { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.5) },
  };
}

// ─── Shared parts ──────────────────────────────────────────────────────────

const end = (beat: Beat): number => beat.startMs + beat.durMs;
const still = (ms: number, value: number): F => [[ms, value]];
const negate = (frames: F): F => frames.map(([t, v, e]) => (e ? [t, -v, e] : [t, -v]));

/** The score and its "/max" side by side on one baseline, sized to fit `maxWidth`. */
interface ScoreRow {
  readonly score: TextBlock;
  readonly out: TextBlock;
  readonly gap: number;
  readonly width: number;
  /** The score's cap height, px (0 without a score). */
  readonly cap: number;
}

function scoreRow(c: Ctx, o: { size: number; outSize: number; maxWidth: number; gap?: number }): ScoreRow {
  // Both parts shrink by one factor until the row fits: a score is short (at most six characters) and is
  // never cut with an ellipsis.
  const at = (k: number) => {
    const out = textBlock({ text: c.outOf, font: c.title, sizePx: o.outSize * k * c.u, maxWidth: 1e9 }, c.measure);
    const score = textBlock({ text: c.readout, font: c.title, sizePx: o.size * k * c.u, maxWidth: 1e9 }, c.measure);
    const gap = out.width > 0 && score.width > 0 ? (o.gap ?? 0.06 * o.size) * k * c.u : 0;
    return { out, score, gap, width: score.lines.length > 0 ? score.width + gap + out.width : 0 };
  };
  let row = at(1);
  if (row.width > o.maxWidth) row = at(o.maxWidth / row.width);
  return { ...row, cap: row.score.lines.length > 0 ? c.title.capHeight * row.score.sizePx : 0 };
}

/** One line of a block as a text piece. */
function linePiece(c: Ctx, block: TextBlock, o: { id: string; z: number; x: number; baseline: number; fill: string; anchor?: "baseline-left" | "baseline-center"; track?: Track; fromMs?: number; toMs?: number; text?: string }): ReturnType<typeof blockTextPiece> {
  return blockTextPiece(block, {
    id: o.id,
    z: o.z,
    fromMs: o.fromMs ?? c.ph.fromMs,
    toMs: o.toMs ?? c.ph.toMs,
    text: o.text ?? block.lines[0]!.text,
    fill: o.fill,
    anchor: o.anchor ?? "baseline-left",
    track: o.track ?? { x: still(c.ph.fromMs, o.x), y: still(c.ph.fromMs, o.baseline) },
    language: c.language,
  });
}

/** A block's first line laid out between `x1` and `x2`, its anchor x and baseline. */
function placeLine(block: TextBlock, align: TextAlign, x1: number, x2: number, top: number): { x: number; anchor: "baseline-left" | "baseline-center"; baseline: number; left: number } {
  const line = block.lines[0]!;
  const at = lineAnchor(line, align, x1, x2);
  return { x: at.x, anchor: at.anchor, baseline: top + line.baseline, left: at.anchor === "baseline-left" ? at.x : at.x - line.width / 2 };
}

/** A clip box around one text line (its ink and the stacking rule's padding), canvas px. */
function lineBox(block: TextBlock, left: number, baseline: number): { x1: number; y1: number; x2: number; y2: number } {
  const size = block.sizePx;
  return { x1: left - 0.4 * size, y1: baseline - 1.25 * size, x2: left + block.lines[0]!.width + 0.4 * size, y2: baseline + 0.5 * size };
}

/** A clip that holds `box` still. */
const staticClip = (ms: number, box: { x1: number; y1: number; x2: number; y2: number }) => ({ x1: still(ms, box.x1), y1: still(ms, box.y1), x2: still(ms, box.x2), y2: still(ms, box.y2) });

/** Both stacked lines (count over source), each a single line, with the gap between them. */
interface Stack {
  readonly count: TextBlock;
  readonly source: TextBlock;
  readonly gap: number;
  readonly width: number;
  readonly height: number;
  /** The source's top, below the count. */
  readonly sourceTop: number;
}

function stack(c: Ctx, o: { maxWidth: number; countSize: number; sourceSize: number; gap: number; letterSpacingEm?: number }): Stack {
  const count = textBlock({ text: c.count, font: c.bodyBold, sizePx: o.countSize * c.u, minSizePx: o.countSize * 0.75 * c.u, maxWidth: o.maxWidth, letterSpacingEm: o.letterSpacingEm ?? 0 }, c.measure);
  const source = textBlock({ text: c.source, font: c.body, sizePx: o.sourceSize * c.u, minSizePx: o.sourceSize * 0.75 * c.u, maxWidth: o.maxWidth }, c.measure);
  const hasCount = count.lines.length > 0;
  const hasSource = source.lines.length > 0;
  const gap = hasCount && hasSource ? o.gap * c.u : 0;
  const countBottom = hasCount ? c.bodyBold.capHeight * count.sizePx + 0.24 * count.sizePx : 0;
  const sourceTop = hasCount ? countBottom + gap : 0;
  return { count, source, gap, width: Math.max(count.width, source.width), height: hasSource ? sourceTop + source.height : countBottom, sourceTop };
}

/** The count and source lines of a stack from `top`, rising in turn and leaving with `exit`. */
function drawStack(c: Ctx, s: Stack, o: { z: number; x1: number; x2: number; top: number; align: TextAlign; countFill: string; sourceFill: string; enter: Beat; exit: Step }): Piece[] {
  const parts = [
    ...(s.count.lines.length > 0 ? [{ id: "count", block: s.count, top: o.top, fill: o.countFill }] : []),
    ...(s.source.lines.length > 0 ? [{ id: "source", block: s.source, top: o.top + s.sourceTop, fill: o.sourceFill }] : []),
  ];
  // Neighbouring lines' extents can meet: they fade in turn (stacking.ts).
  const turns = sequentialFades(o.enter, o.exit.beat, parts.length);
  return parts.map((part, index) => {
    const at = placeLine(part.block, o.align, o.x1, o.x2, part.top);
    return linePiece(c, part.block, {
      id: part.id,
      z: o.z,
      x: at.x,
      baseline: at.baseline,
      anchor: at.anchor,
      fill: part.fill,
      track: { ...moveTrack({ x: at.x, y: at.baseline }, { move: rise(14 * c.u), beat: o.enter }, o.exit), o: fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut) },
    });
  });
}

/**
 * Opaque text revealed by a clip wipe in its reading direction and wiped away over `exit`: for a
 * translucent plate, where nothing may fade (stacking.ts).
 */
function wipedLine(c: Ctx, block: TextBlock, o: { id: string; z: number; x: number; anchor: "baseline-left" | "baseline-center"; left: number; baseline: number; fill: string; enter: Beat; exit: Beat }): Piece {
  const box = lineBox(block, o.left, o.baseline);
  return {
    ...linePiece(c, block, { id: o.id, z: o.z, x: o.x, baseline: o.baseline, anchor: o.anchor, fill: o.fill, toMs: end(o.exit) }),
    clip: wipeClip(box, block.lines[0]!.direction === "rtl" ? "right" : "left", o.enter, o.exit, "out"),
  };
}

/** Star pieces of the kit's row, gold on `empty`. */
function stars(c: Ctx, o: { id?: string; z: number; centres: readonly Pt[]; size: number; empty: string; geometry: (index: number, centre: Pt) => Track; fadeIn: (index: number) => Beat; fillBeat: (index: number) => Beat; fadeOut: Beat; opaque?: boolean }): ShapePiece[] {
  // Indexes are in reading order: right-to-left rows start at the rightmost star and fill from the right.
  const ordered = c.rtl ? [...o.centres].reverse() : o.centres;
  return starRating({
    id: o.id ?? "star",
    z: o.z,
    fromMs: c.ph.fromMs,
    toMs: c.ph.toMs,
    centres: ordered,
    size: o.size,
    value: c.stars,
    fill: STAR_GOLD,
    empty: o.empty,
    fromRight: c.rtl,
    geometry: (index) => o.geometry(index, ordered[index]!),
    fadeIn: (index) => o.fadeIn(index),
    fillBeat: (index) => o.fillBeat(index),
    fadeOut: o.fadeOut,
    opaque: o.opaque ?? false,
  });
}

/** Centres of five stars `size` apart by `gap`, centred on `cx`. */
function starCentres(size: number, gap: number, cx: number, cy: number): { centres: Pt[]; width: number } {
  const width = 5 * size + 4 * gap;
  return starRowLayout(5, size, gap, cx - width / 2, cy);
}

/** Half the ink width of the kit's star, as a share of its size (`icon("star")`). */
const STAR_HALF_INK = 10 / 24;

/** The score's count-up as a parsed number (no prefix or suffix: the readout is the clamped score). */
const scoreNumber = (c: Ctx, value: number): ParsedGraphicNumber => ({ prefix: "", suffix: "", value, decimals: c.decimals, grouping: false });

// ─── rating-summary-five-star-score ────────────────────────────────────────

const SCORE_CARD = { padX: 66, padY: 56, radius: 32, maxWidth: 880, gap: 46, divider: 3, starSize: 58, starGap: 11, rowGap: 22, lineGap: 10 } as const;
const SCORE_Z = { card: 0, divider: 1, stars: 2, text: 4 } as const;

function fiveStarScore(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input, 1);
  const { u, ph, centre } = c;
  const P = SCORE_CARD;
  const row = scoreRow(c, { size: 140, outSize: 50, maxWidth: 300 * u });
  const hasScore = row.width > 0;
  const starsWidth = (5 * P.starSize + 4 * P.starGap) * u;
  const scoreSide = hasScore ? row.width + 2 * P.gap * u + P.divider * u : 0;
  const columnMax = P.maxWidth * u - 2 * P.padX * u - scoreSide;
  const s = stack(c, { maxWidth: Math.max(starsWidth, columnMax), countSize: 34, sourceSize: 28, gap: P.lineGap });
  const columnWidth = Math.max(starsWidth, s.width);
  const textTop = P.starSize * u + (s.height > 0 ? P.rowGap * u : 0);
  const columnHeight = textTop + s.height;
  const contentHeight = Math.max(columnHeight, row.cap);
  const width = 2 * P.padX * u + scoreSide + columnWidth;
  const height = contentHeight + 2 * P.padY * u;
  const left = centre.x - width / 2 + P.padX * u;
  const right = centre.x + width / 2 - P.padX * u;
  // Right-to-left text puts the score on the right.
  const scoreX1 = c.rtl ? right - row.width : left;
  const columnX1 = c.rtl ? left : right - columnWidth;
  const columnTop = centre.y - columnHeight / 2;
  const pieces: Piece[] = [];

  pieces.push(panel({
    id: "card",
    z: SCORE_Z.card,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    width,
    height,
    radius: P.radius * u,
    fill: c.panel,
    shadow: softShadow(u),
    // Opaque by 18% of the intro, before anything lands on it.
    track: moveTrack(centre, { move: { ...combine(rise(40 * u), fadeScale(0.94)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.5) }, { move: shrink(0.94), beat: outroSpan(ph, 0.5, 1) }),
  }));

  if (hasScore) {
    const baseline = centre.y + row.cap / 2;
    const scoreLine = row.score.lines[0]!;
    // The score counts up from zero as it rises; "/max" follows once it has landed (neighbours fade in turn).
    const count = introSpan(ph, 0.36, 0.9);
    const states = countUp(c.readout, scoreNumber(c, c.rating ?? 0), { startMs: count.startMs, durMs: count.durMs, endMs: ph.toMs });
    const outExit = { ...c.exit, beat: outroSpan(ph, 0, 0.25) };
    const scoreExit = { ...c.exit, beat: outroSpan(ph, 0.25, 0.5) };
    const track = moveTrack({ x: scoreX1, y: baseline }, { move: rise(14 * u), beat: introSpan(ph, 0.36, 0.62) }, scoreExit);
    states.forEach((state, index) => {
      const last = index === states.length - 1;
      pieces.push(linePiece(c, row.score, { id: `score:${index}`, z: SCORE_Z.text, x: scoreX1, baseline, fill: c.ink, track, fromMs: state.fromMs, toMs: state.toMs, text: last ? scoreLine.text : state.text }));
    });
    if (row.out.lines.length > 0) {
      const x = scoreX1 + row.score.width + row.gap;
      pieces.push(linePiece(c, row.out, { id: "out", z: SCORE_Z.text, x, baseline, fill: c.accent, track: moveTrack({ x, y: baseline }, { move: { ...rise(16 * u), fadeShare: 0.5 }, beat: introSpan(ph, 0.62, 0.9) }, outExit) }));
    }
    // The divider draws down between the two sides and is wiped away (never fading beside the score).
    const dividerX = c.rtl ? scoreX1 - P.gap * u - (P.divider * u) / 2 : scoreX1 + row.width + P.gap * u + (P.divider * u) / 2;
    const dividerH = Math.max(columnHeight, row.cap) + 8 * u;
    const box = { x1: dividerX - 4 * u, y1: centre.y - dividerH / 2 - 2 * u, x2: dividerX + 4 * u, y2: centre.y + dividerH / 2 + 2 * u };
    pieces.push({
      id: "divider",
      kind: "shape",
      z: SCORE_Z.divider,
      fromMs: ph.fromMs,
      toMs: end(c.exit.beat),
      track: { x: still(ph.fromMs, dividerX), y: still(ph.fromMs, centre.y) },
      clip: wipeClip(box, "top", introSpan(ph, 0.3, 0.64), c.exit.beat),
      path: roundedRectPath((-P.divider * u) / 2, -dividerH / 2, P.divider * u, dividerH, (P.divider * u) / 2),
      fill: { colour: neutralTrack(c.panel, c.ink, 0.14) },
    });
  }

  // The stars turn open one by one (from edge-on), each fill wiping in once its star is open.
  const starCy = columnTop + (P.starSize * u) / 2;
  const { centres } = starRowLayout(5, P.starSize * u, P.starGap * u, c.rtl ? columnX1 + columnWidth - starsWidth : columnX1, starCy);
  const at = (index: number) => 0.3 + 0.08 * index;
  pieces.push(...stars(c, {
    z: SCORE_Z.stars,
    centres,
    size: P.starSize * u,
    empty: neutralTrack(c.panel, c.ink, 0.13),
    geometry: (index, at0) => {
      const open = introSpan(ph, at(index), at(index) + 0.3);
      return { ...moveTrack(at0, null, c.exit), sx: [[open.startMs, 0.15], [end(open), 1, "outBack"]] };
    },
    fadeIn: (index) => introSpan(ph, at(index), at(index) + 0.1),
    fillBeat: (index) => introSpan(ph, at(index) + 0.12, at(index) + 0.28),
    fadeOut: c.exit.beat,
  }));
  pieces.push(...drawStack(c, s, { z: SCORE_Z.text, x1: columnX1, x2: columnX1 + columnWidth, top: columnTop + textTop, align: "start", countFill: c.ink, sourceFill: c.muted, enter: introSpan(ph, 0.5, 0.9), exit: c.exit }));
  return { pieces, box: restBox(pieces, c.measure, ph, centre) };
}

// ─── rating-summary-score-stamp ────────────────────────────────────────────

const STAMP = { radius: 240, ring: 15, wobble: 0.011, tilt: -5, scoreSize: 200, outSize: 66, rowMax: 330, countSize: 30, countMax: 330, countGap: 22, tabSize: 32, tabPadX: 30, tabPadY: 18, tabRadius: 16, tabMax: 440, tabTilt: -3 } as const;
const STAMP_Z = { disc: 0, ring: 1, text: 2, tab: 3, tabText: 4 } as const;

/**
 * A hand-wobbled closed loop of mean radius `r` about (0, 0), as smooth cubics through 24 points
 * (Catmull–Rom), clockwise on screen from the right; `reverse` runs it the other way (a hole).
 */
function wobblePath(r: number, wobble: number, reverse = false): PathCmd[] {
  const count = 24;
  const points = Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2;
    const k = 1 + wobble * (Math.sin(2 * angle + 0.7) * 0.55 + Math.sin(5 * angle + 2.1) * 0.45);
    return [r * k * Math.cos(angle), r * k * Math.sin(angle)] as const;
  });
  const ordered = reverse ? [...points].reverse() : points;
  const at = (index: number) => ordered[(index + count) % count]!;
  const path: PathCmd[] = [["M", ordered[0]![0], ordered[0]![1]]];
  for (let index = 0; index < count; index++) {
    const [p0, p1, p2, p3] = [at(index - 1), at(index), at(index + 1), at(index + 2)];
    path.push(["C", p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6, p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6, p2[0], p2[1]]);
  }
  path.push(["Z"]);
  return path;
}

function scoreStamp(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input, 0);
  const { u, ph, centre } = c;
  const S = STAMP;
  const R = S.radius * u;
  const discR = R - (S.ring * u) / 2;
  const row = scoreRow(c, { size: S.scoreSize, outSize: S.outSize, maxWidth: S.rowMax * u, gap: 10 });
  const countBlock = textBlock({ text: c.count, font: c.bodyBold, sizePx: S.countSize * u, minSizePx: 22 * u, maxWidth: S.countMax * u, letterSpacingEm: 0.04 }, c.measure);
  const tab = textBlock({ text: c.source, font: c.bodyBold, sizePx: S.tabSize * u, minSizePx: 24 * u, maxWidth: (S.tabMax - 2 * S.tabPadX) * u }, c.measure);
  const hasCount = countBlock.lines.length > 0;
  const hasScore = row.width > 0;
  const hasTab = tab.lines.length > 0;
  const tabCap = c.bodyBold.capHeight * tab.sizePx;
  const tabH = tabCap + 2 * S.tabPadY * u;
  const tabW = hasTab ? tab.width + 2 * S.tabPadX * u : 0;
  // The tab hangs on the ring's lower edge; the stamp and tab are centred together.
  const below = hasTab ? tabH * 0.55 : 0;
  const disc = { x: centre.x, y: centre.y - below / 2 };
  const countCap = hasCount ? c.bodyBold.capHeight * countBlock.sizePx : 0;
  const countGap = hasCount && hasScore ? S.countGap * u : 0;
  const contentH = countCap + countGap + row.cap;
  // Content sits a little above the disc's centre, clear of the tab.
  const contentTop = disc.y - contentH / 2 - (hasTab ? 18 * u : 0);
  const pieces: Piece[] = [];

  const popIn = introSpan(ph, 0, 0.36);
  const ringIn = introSpan(ph, 0.04, 0.42);
  // Disc and ring leave together, as one stamp.
  const stampOut = outroSpan(ph, 0.44, 0.9);
  // The stamp pops and shrinks by scale at full opacity: the ring and tab cross the disc's shadow.
  pieces.push({
    id: "disc",
    kind: "shape",
    z: STAMP_Z.disc,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack(disc, { move: popOpaque(), beat: popIn }, { move: shrinkOpaque(), beat: stampOut }),
    path: ellipsePath(0, 0, discR),
    fill: { colour: c.panel },
    shadows: [softShadow(u)],
  });
  pieces.push({
    id: "ring",
    kind: "shape",
    z: STAMP_Z.ring,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: { ...moveTrack(disc, { move: popOpaque(), beat: ringIn }, { move: shrinkOpaque(), beat: stampOut }), rz: [[ringIn.startMs, S.tilt - 14], [end(ringIn), S.tilt, "outBack"]] },
    path: [...wobblePath(R, S.wobble), ...wobblePath(R - S.ring * u, S.wobble * 1.1, true)],
    fill: { colour: c.accent },
  });

  if (hasCount) {
    const at = placeLine(countBlock, "center", disc.x, disc.x, contentTop);
    pieces.push(linePiece(c, countBlock, {
      id: "count",
      z: STAMP_Z.text,
      x: at.x,
      baseline: at.baseline,
      anchor: "baseline-center",
      fill: c.muted,
      track: moveTrack({ x: at.x, y: at.baseline }, { move: rise(12 * u), beat: introSpan(ph, 0.5, 0.82) }, { ...c.exit, beat: outroSpan(ph, 0, 0.4) }),
    }));
  }

  if (hasScore) {
    // The score rises into the disc through a clip and sinks back out of it, never fading.
    const baseline = contentTop + countCap + countGap + row.cap;
    const x1 = disc.x - row.width / 2;
    const drop = row.cap + 0.35 * row.score.sizePx;
    const clip = staticClip(ph.fromMs, { x1: disc.x - discR, y1: baseline - row.cap - 0.3 * row.score.sizePx, x2: disc.x + discR, y2: baseline + 0.24 * row.score.sizePx });
    const sinkOut = outroSpan(ph, 0, 0.4);
    const rising = (beat: Beat): Track => ({ x: still(ph.fromMs, 0), y: [[beat.startMs, baseline + drop], [end(beat), baseline, "outQuint"], [sinkOut.startMs, baseline], [end(sinkOut), baseline + drop, "in"]] });
    const scoreTrack = rising(introSpan(ph, 0.3, 0.72));
    pieces.push({ ...linePiece(c, row.score, { id: "score", z: STAMP_Z.text, x: x1, baseline, fill: c.ink, track: { ...scoreTrack, x: still(ph.fromMs, x1) } }), clip });
    if (row.out.lines.length > 0) {
      const x = x1 + row.score.width + row.gap;
      pieces.push({ ...linePiece(c, row.out, { id: "out", z: STAMP_Z.text, x, baseline, fill: c.muted, track: { ...rising(introSpan(ph, 0.4, 0.8)), x: still(ph.fromMs, x) } }), clip });
    }
  }

  if (hasTab) {
    // The tab slides across the lower edge from the start side, revealed by a wipe that travels with it.
    const tabCentre = { x: disc.x, y: disc.y + R - tabH * 0.45 };
    const slideIn = introSpan(ph, 0.6, 0.96);
    const slideOut = outroSpan(ph, 0, 0.42);
    const side = tab.lines[0]!.direction === "rtl" ? 1 : -1;
    const travel = 90 * u * side;
    const xFrames = (x: number): F => [[slideIn.startMs, x + travel], [end(slideIn), x, "outQuint"], [slideOut.startMs, x], [end(slideOut), x - travel, "in"]];
    const reach = tabW / 2 + 12 * u;
    const box = { x1: tabCentre.x - reach - Math.abs(travel), y1: tabCentre.y - tabH, x2: tabCentre.x + reach + Math.abs(travel), y2: tabCentre.y + tabH };
    const wipe = wipeClip({ x1: tabCentre.x - reach, y1: box.y1, x2: tabCentre.x + reach, y2: box.y2 }, side === -1 ? "left" : "right", slideIn, slideOut, "outQuint");
    const geometry: Track = { x: xFrames(tabCentre.x), y: still(ph.fromMs, tabCentre.y), rz: still(ph.fromMs, S.tabTilt) };
    pieces.push({
      ...panel({ id: "tab", z: STAMP_Z.tab, fromMs: ph.fromMs, toMs: end(slideOut), width: tabW, height: tabH, radius: S.tabRadius * u, fill: c.accent, track: geometry }),
      clip: wipe,
    });
    const baseline = tabCentre.y + tabCap / 2;
    pieces.push({
      ...blockTextPiece(tab, {
        id: "tab:text",
        z: STAMP_Z.tabText,
        fromMs: ph.fromMs,
        toMs: end(slideOut),
        text: tab.lines[0]!.text,
        fill: contrastText(c.accent),
        anchor: "baseline-center",
        track: geometry,
        origin: originFor(tabCentre, { x: tabCentre.x, y: baseline }),
        language: c.language,
      }),
      clip: wipe,
    });
  }
  return { pieces, box: restBox(pieces, c.measure, ph, centre) };
}

// ─── rating-summary-five-beat-rating ───────────────────────────────────────

const BEAT = { padX: 64, padTop: 58, radius: 34, starSize: 104, starGap: 18, scoreGap: 34, scoreSize: 100, outSize: 46, footerGap: 40, footerPadY: 26, footerPadX: 44, dot: 7, dotGap: 18, minWidth: 720 } as const;
const BEAT_Z = { card: 0, footer: 1, stars: 2, text: 4 } as const;

function fiveBeatRating(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input, 1);
  const { u, ph, centre } = c;
  const B = BEAT;
  const starsWidth = (5 * B.starSize + 4 * B.starGap) * u;
  const width = Math.max(B.minWidth * u, starsWidth + 2 * B.padX * u);
  const inner = width - 2 * B.footerPadX * u;
  const row = scoreRow(c, { size: B.scoreSize, outSize: B.outSize, maxWidth: inner });
  // Footer: count, a dot, the source, on one line.
  const countBlock = textBlock({ text: c.count, font: c.bodyBold, sizePx: 30 * u, minSizePx: 24 * u, maxWidth: inner * 0.45 }, c.measure);
  const both = countBlock.width > 0 && c.source.trim() !== "";
  const sepWidth = both ? (2 * B.dotGap + B.dot) * u : 0;
  const sourceBlock = textBlock({ text: c.source, font: c.body, sizePx: 28 * u, minSizePx: 22 * u, maxWidth: inner - countBlock.width - sepWidth }, c.measure);
  const hasFooter = countBlock.lines.length + sourceBlock.lines.length > 0;
  const footerCap = c.bodyBold.capHeight * 30 * u;
  const footerH = hasFooter ? footerCap + 2 * B.footerPadY * u + 0.2 * 30 * u : 0;
  const scoreTop = B.padTop * u + B.starSize * u + (row.width > 0 ? B.scoreGap * u : 0);
  const bodyBottom = scoreTop + row.cap;
  const height = bodyBottom + B.footerGap * u + footerH + (hasFooter ? 0 : 6 * u);
  const top = centre.y - height / 2;
  const pieces: Piece[] = [];

  pieces.push(panel({
    id: "card",
    z: BEAT_Z.card,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    width,
    height,
    radius: B.radius * u,
    fill: c.panel,
    shadow: softShadow(u),
    track: moveTrack(centre, { move: { ...combine(rise(40 * u), fadeScale(0.94)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.42) }, { move: shrink(0.94), beat: outroSpan(ph, 0.55, 1) }),
  }));

  // Five beats: each star drops in and lands; full stars land gold, the last partial star fills last.
  const landAt = (index: number) => 0.14 + 0.12 * index;
  const filled = Math.ceil(c.stars - 1e-9);
  const partial = c.stars - Math.floor(c.stars) > 1e-9;
  const fillAt = (index: number): Beat => (partial && index === filled - 1 ? introSpan(ph, 0.8, 1) : introSpan(ph, landAt(index) + 0.1, landAt(index) + 0.16));
  const starCy = top + B.padTop * u + (B.starSize * u) / 2;
  const { centres } = starCentres(B.starSize * u, B.starGap * u, centre.x, starCy);
  // Stars leave last-landed first, shrinking.
  const leave = (index: number) => outroSpan(c.ph, 0.08 * (4 - index), 0.08 * (4 - index) + 0.24);
  pieces.push(...stars(c, {
    z: BEAT_Z.stars,
    centres,
    size: B.starSize * u,
    empty: neutralTrack(c.panel, c.ink, 0.15),
    opaque: true,
    geometry: (index, at0) => moveTrack(at0, { move: combine(popOpaque(0), slide(0, -60 * u)), beat: introSpan(ph, landAt(index), landAt(index) + 0.24) }, { move: shrinkOpaque(), beat: leave(index) }),
    fadeIn: (index) => introSpan(ph, landAt(index), landAt(index)),
    fillBeat: fillAt,
    fadeOut: outroSpan(ph, 0, 0.56),
  }));

  if (row.width > 0) {
    // The score steps with the stars (one state per filled star), resolving with the last one.
    const baseline = top + scoreTop + row.cap;
    const x1 = centre.x - row.width / 2;
    const steps = Math.max(1, filled);
    const starts = Array.from({ length: steps }, (_, index) => (filled === 0 ? introSpan(ph, landAt(0) + 0.1, 1).startMs : fillAt(index).startMs));
    const exit = { ...c.exit, beat: outroSpan(ph, 0.2, 0.5) };
    const track = moveTrack({ x: x1, y: baseline }, { move: { ...rise(16 * u), fadeShare: 0.5 }, beat: { startMs: starts[0]!, durMs: introSpan(ph, 0, 0.22).durMs } }, exit);
    starts.forEach((startMs, index) => {
      const last = index === steps - 1;
      const value = last ? (c.rating ?? 0) : (c.max * (index + 1)) / RATING_MAX;
      pieces.push(linePiece(c, row.score, {
        id: `score:${index}`,
        z: BEAT_Z.text,
        x: x1,
        baseline,
        fill: c.ink,
        track,
        fromMs: startMs,
        toMs: last ? ph.toMs : starts[index + 1]!,
        text: last ? row.score.lines[0]!.text : formatGraphicNumber(value, c.decimals, false),
      }));
    });
    if (row.out.lines.length > 0) {
      const x = x1 + row.score.width + row.gap;
      // Beside the score, it fades only once the score is opaque, and leaves first.
      const outIn = { startMs: starts[0]! + introSpan(ph, 0, 0.12).durMs, durMs: introSpan(ph, 0, 0.12).durMs };
      pieces.push(linePiece(c, row.out, { id: "out", z: BEAT_Z.text, x, baseline, fill: c.muted, track: { ...moveTrack({ x, y: baseline }, null, { ...c.exit, beat: outroSpan(ph, 0, 0.2) }), o: fadeFrames(outIn, outroSpan(ph, 0, 0.2)) } }));
    }
  }

  if (hasFooter) {
    // A tinted footer band wipes across the card's base; its text fades in on it in reading order.
    const footerTop = top + height - footerH;
    const footerColour = mixColour(c.panel, c.accent, 0.14);
    const band = { x1: centre.x - width / 2, y1: footerTop, x2: centre.x + width / 2, y2: top + height };
    const wipeIn = introSpan(ph, 0.4, 0.74);
    const wipeOut = outroSpan(ph, 0.3, 0.56);
    pieces.push({
      id: "footer",
      kind: "shape",
      z: BEAT_Z.footer,
      fromMs: ph.fromMs,
      toMs: end(wipeOut),
      track: { x: still(ph.fromMs, centre.x), y: still(ph.fromMs, (band.y1 + band.y2) / 2) },
      clip: wipeClip({ ...band, y1: band.y1 - 2, y2: band.y2 + 2 }, c.rtl ? "right" : "left", wipeIn, wipeOut),
      path: roundedRectPath(-width / 2, -footerH / 2, width, footerH, [0, 0, B.radius * u, B.radius * u]),
      fill: { colour: footerColour },
    });
    const baseline = footerTop + footerH / 2 + footerCap / 2;
    const items: { id: string; block: TextBlock | null; width: number; fill: string }[] = [
      { id: "count", block: countBlock.lines.length > 0 ? countBlock : null, width: countBlock.width, fill: c.ink },
      ...(both ? [{ id: "dot", block: null, width: B.dot * u, fill: mutedText(c.ink, footerColour, 0.5) }] : []),
      { id: "source", block: sourceBlock.lines.length > 0 ? sourceBlock : null, width: sourceBlock.width, fill: mutedText(c.ink, footerColour, 0.35) },
    ].filter((item) => item.block !== null || item.id === "dot");
    const ordered = c.rtl ? [...items].reverse() : items;
    const rowWidth = ordered.reduce((sum, item) => sum + item.width, 0) + (both ? 2 * B.dotGap * u : 0);
    const turns = sequentialFades(introSpan(ph, 0.66, 0.96), outroSpan(ph, 0, 0.3), items.length);
    let x = centre.x - rowWidth / 2;
    ordered.forEach((item, position) => {
      const advance = item.width + (position < ordered.length - 1 ? B.dotGap * u : 0);
      const turn = turns[items.indexOf(item)]!;
      const track = { x: still(ph.fromMs, 0), y: still(ph.fromMs, 0), o: fadeFrames(turn.fadeIn, turn.fadeOut) };
      if (item.block) {
        pieces.push(linePiece(c, item.block, { id: item.id, z: BEAT_Z.text, x, baseline, fill: item.fill, track: { ...track, x: still(ph.fromMs, x), y: still(ph.fromMs, baseline) } }));
      } else {
        pieces.push({ id: "dot", kind: "shape", z: BEAT_Z.text, fromMs: ph.fromMs, toMs: ph.toMs, track: { ...track, x: still(ph.fromMs, x + item.width / 2), y: still(ph.fromMs, baseline - footerCap / 2) }, path: ellipsePath(0, 0, item.width / 2), fill: { colour: item.fill } });
      }
      x += advance;
    });
  }
  return { pieces, box: restBox(pieces, c.measure, ph, centre) };
}

// ─── rating-summary-frost-review-strip ─────────────────────────────────────

const FROST = { padX: 44, padY: 32, maxWidth: 880, starSize: 54, starGap: 12, lineGap: 16, gap: 36, divider: 2.5, scoreSize: 96, outSize: 40, alpha: 0.74, rim: 2.5 } as const;
const FROST_Z = { strip: 0, divider: 1, stars: 2, text: 4 } as const;

function frostReviewStrip(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input, 1);
  const { u, ph, centre } = c;
  const P = FROST;
  const row = scoreRow(c, { size: P.scoreSize, outSize: P.outSize, maxWidth: 300 * u });
  const hasScore = row.width > 0;
  const scoreSide = hasScore ? row.width + 2 * P.gap * u + P.divider * u : 0;
  const starsWidth = (5 * P.starSize + 4 * P.starGap) * u;
  const captionMax = P.maxWidth * u - 2 * P.padX * u - scoreSide;
  // The caption under the stars: count, then the source, on one line.
  const countBlock = textBlock({ text: c.count, font: c.bodyBold, sizePx: 28 * u, minSizePx: 22 * u, maxWidth: captionMax * 0.5 }, c.measure);
  const sep = countBlock.width > 0 && c.source.trim() !== "" ? 22 * u : 0;
  const sourceBlock = textBlock({ text: c.source, font: c.body, sizePx: 28 * u, minSizePx: 22 * u, maxWidth: captionMax - countBlock.width - sep }, c.measure);
  const captionWidth = countBlock.width + sep + sourceBlock.width;
  const hasCaption = captionWidth > 0;
  const captionCap = c.bodyBold.capHeight * 28 * u;
  const columnWidth = Math.max(starsWidth, captionWidth);
  const columnHeight = P.starSize * u + (hasCaption ? P.lineGap * u + captionCap + 0.24 * 28 * u : 0);
  const H = Math.max(columnHeight, row.cap + 0.3 * row.score.sizePx) + 2 * P.padY * u;
  const W = 2 * P.padX * u + columnWidth + scoreSide;
  const left = centre.x - W / 2 + P.padX * u;
  const right = centre.x + W / 2 - P.padX * u;
  const columnX1 = c.rtl ? right - columnWidth : left;
  const scoreX1 = c.rtl ? left : right - row.width;
  const columnTop = centre.y - columnHeight / 2;
  const pieces: Piece[] = [];

  // One flat translucent strip with a crisp rim, opening from a disc at its centre through a rounded
  // clip; it closes again after its content has been wiped away.
  const open = introSpan(ph, 0.04, 0.5);
  const close = outroSpan(ph, 0.46, 0.86);
  const m = P.rim * u + 2 * u;
  const half: F = [[open.startMs, H / 2 + m], [end(open), W / 2 + m, "outQuint"], [close.startMs, W / 2 + m], [end(close), H / 2 + m, "inOut"]];
  pieces.push({
    id: "strip",
    kind: "shape",
    z: FROST_Z.strip,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: { x: still(ph.fromMs, centre.x), y: still(ph.fromMs, centre.y), o: fadeFrames(introSpan(ph, 0, 0.14), outroSpan(ph, 0.72, 1)) },
    clip: { x1: negate(half), x2: half, y1: still(ph.fromMs, -H / 2 - m), y2: still(ph.fromMs, H / 2 + m), radius: H / 2 + m },
    path: roundedRectPath(-W / 2, -H / 2, W, H, H / 2),
    fill: { colour: c.panel, alpha: P.alpha },
    stroke: { widthPx: P.rim * u, colour: mixColour(c.panel, c.ink, 0.16) },
  });

  const wipeOut = outroSpan(ph, 0, 0.44);
  // Stars pop across the strip at full opacity, each fill wiping in after it lands.
  const starCy = columnTop + (P.starSize * u) / 2;
  const starsX1 = c.rtl ? columnX1 + columnWidth - starsWidth : columnX1;
  const { centres } = starRowLayout(5, P.starSize * u, P.starGap * u, starsX1, starCy);
  const at = (index: number) => 0.4 + 0.07 * index;
  pieces.push(...stars(c, {
    z: FROST_Z.stars,
    centres,
    size: P.starSize * u,
    empty: mixColour(c.panel, c.ink, 0.2),
    opaque: true,
    geometry: (index, at0) => moveTrack(at0, { move: popOpaque(), beat: introSpan(ph, at(index), at(index) + 0.24) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.04 * index, 0.04 * index + 0.26) }),
    fadeIn: (index) => introSpan(ph, at(index), at(index)),
    fillBeat: (index) => introSpan(ph, at(index) + 0.12, at(index) + 0.26),
    fadeOut: wipeOut,
  }));

  if (hasCaption) {
    const baseline = columnTop + P.starSize * u + P.lineGap * u + captionCap;
    const parts = [
      ...(countBlock.lines.length > 0 ? [{ id: "count", block: countBlock, fill: c.ink }] : []),
      ...(sourceBlock.lines.length > 0 ? [{ id: "source", block: sourceBlock, fill: c.muted }] : []),
    ];
    const ordered = c.rtl ? [...parts].reverse() : parts;
    let x = c.rtl ? columnX1 + columnWidth - captionWidth : columnX1;
    ordered.forEach((part) => {
      pieces.push(wipedLine(c, part.block, { id: part.id, z: FROST_Z.text, x, anchor: "baseline-left", left: x, baseline, fill: part.fill, enter: introSpan(ph, 0.56, 0.96), exit: wipeOut }));
      x += part.block.width + sep;
    });
  }

  if (hasScore) {
    const dividerX = c.rtl ? scoreX1 + row.width + P.gap * u + (P.divider * u) / 2 : scoreX1 - P.gap * u - (P.divider * u) / 2;
    const dividerH = H - 2 * P.padY * u;
    pieces.push({
      id: "divider",
      kind: "shape",
      z: FROST_Z.divider,
      fromMs: ph.fromMs,
      toMs: end(wipeOut),
      track: { x: still(ph.fromMs, dividerX), y: still(ph.fromMs, centre.y) },
      clip: wipeClip({ x1: dividerX - 4 * u, y1: centre.y - dividerH / 2 - 2 * u, x2: dividerX + 4 * u, y2: centre.y + dividerH / 2 + 2 * u }, "top", introSpan(ph, 0.44, 0.74), wipeOut),
      path: roundedRectPath((-P.divider * u) / 2, -dividerH / 2, P.divider * u, dividerH, (P.divider * u) / 2),
      fill: { colour: mixColour(c.panel, c.ink, 0.22) },
    });
    // The score settles in from the strip's end inside a clip (opaque throughout), and wipes away.
    const baseline = centre.y + row.cap / 2;
    const settle = introSpan(ph, 0.6, 0.98);
    const travel = 46 * u * (c.rtl ? -1 : 1);
    const box = { x1: scoreX1 - 0.12 * row.score.sizePx, y1: baseline - 1.2 * row.score.sizePx, x2: scoreX1 + row.width + 0.12 * row.score.sizePx, y2: baseline + 0.4 * row.score.sizePx };
    const clip = wipeClip(box, c.rtl ? "left" : "right", settle, wipeOut, "outQuint");
    const xFrames = (x: number): F => [[settle.startMs, x + travel], [end(settle), x, "outQuint"]];
    pieces.push({ ...linePiece(c, row.score, { id: "score", z: FROST_Z.text, x: scoreX1, baseline, fill: c.ink, toMs: end(wipeOut), track: { x: xFrames(scoreX1), y: still(ph.fromMs, baseline) } }), clip });
    if (row.out.lines.length > 0) {
      const x = scoreX1 + row.score.width + row.gap;
      pieces.push({ ...linePiece(c, row.out, { id: "out", z: FROST_Z.text, x, baseline, fill: c.accent, toMs: end(wipeOut), track: { x: xFrames(x), y: still(ph.fromMs, baseline) } }), clip });
    }
  }
  return { pieces, box: restBox(pieces, c.measure, ph, centre) };
}

// ─── rating-summary-fractional-score-rail ──────────────────────────────────

const RAIL = { padX: 52, padTop: 50, padBottom: 46, radius: 32, height: 96, padIn: 30, starSize: 64, starGap: 22, tagSize: 50, tagPadX: 28, tagMax: 280, textGap: 30, lineGap: 8, minWidth: 600 } as const;
const RAIL_Z = { card: 0, tag: 1, tagText: 2, rail: 3, stars: 4, text: 6 } as const;

function fractionalScoreRail(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input, 1);
  const { u, ph, centre } = c;
  const P = RAIL;
  const railH = P.height * u;
  const starsWidth = (5 * P.starSize + 4 * P.starGap) * u;
  const railW = starsWidth + 2 * P.padIn * u;
  const row = scoreRow(c, { size: P.tagSize, outSize: P.tagSize * 0.62, maxWidth: (P.tagMax - 2 * P.tagPadX) * u, gap: 4 });
  const hasTag = row.width > 0;
  // The tag tucks its start under the rail's round end and shows the rest.
  const tuck = railH / 2;
  const tagVisible = hasTag ? row.width + 2 * P.tagPadX * u : 0;
  const tagW = tagVisible + tuck;
  const rowWidth = railW + tagVisible;
  const s = stack(c, { maxWidth: 780 * u - 2 * P.padX * u, countSize: 34, sourceSize: 28, gap: P.lineGap });
  const width = Math.max(P.minWidth * u, rowWidth + 2 * P.padX * u, s.width + 2 * P.padX * u);
  const textTop = P.padTop * u + railH + (s.height > 0 ? P.textGap * u : 0);
  const height = textTop + s.height + P.padBottom * u;
  const top = centre.y - height / 2;
  const railCy = top + P.padTop * u + railH / 2;
  // Right-to-left: the tag attaches to the rail's left end.
  const dir = c.rtl ? -1 : 1;
  const railCx = centre.x - (dir * tagVisible) / 2;
  const railEnd = railCx + (dir * railW) / 2;
  const pieces: Piece[] = [];

  pieces.push(panel({
    id: "card",
    z: RAIL_Z.card,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    width,
    height,
    radius: P.radius * u,
    fill: c.panel,
    shadow: softShadow(u),
    track: moveTrack(centre, { move: { ...combine(rise(36 * u), fadeScale(0.9)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.44) }, { move: shrink(0.94), beat: outroSpan(ph, 0.56, 1) }),
  }));

  // The recessed rail widens from its centre through a rounded clip (opaque on the opaque card).
  const open = introSpan(ph, 0.18, 0.52);
  const close = outroSpan(ph, 0.36, 0.62);
  const half: F = [[open.startMs, railH / 2], [end(open), railW / 2 + 2 * u, "outQuint"], [close.startMs, railW / 2 + 2 * u], [end(close), railH / 2, "inOut"]];
  const railScale: F = [[open.startMs, 0], [open.startMs + open.durMs * 0.35, 1, "outBack"], [close.startMs + close.durMs * 0.6, 1], [end(close), 0, "in"]];
  pieces.push({
    id: "rail",
    kind: "shape",
    z: RAIL_Z.rail,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: { x: still(ph.fromMs, railCx), y: still(ph.fromMs, railCy), sx: railScale, sy: railScale },
    clip: { x1: negate(half), x2: half, y1: still(ph.fromMs, -railH / 2 - 2 * u), y2: still(ph.fromMs, railH / 2 + 2 * u), radius: railH / 2 + 2 * u },
    path: roundedRectPath(-railW / 2, -railH / 2, railW, railH, railH / 2),
    fill: { colour: neutralTrack(c.panel, c.ink, 0.07) },
  });

  // Empty stars pop out from the centre; then ONE sweep fills them, stopping inside the last star.
  const size = P.starSize * u;
  const { centres } = starCentres(size, P.starGap * u, railCx, railCy);
  const order = c.rtl ? [...centres].reverse() : centres;
  const starPathAt = (centre: Pt) => icon("star", size).body.map((command): PathCmd => {
    switch (command[0]) {
      case "Z": return command;
      case "C": return ["C", command[1] + centre.x, command[2] + centre.y, command[3] + centre.x, command[4] + centre.y, command[5] + centre.x, command[6] + centre.y];
      default: return [command[0], command[1] + centre.x, command[2] + centre.y];
    }
  });
  const fade1 = outroSpan(ph, 0, 0.18);
  const fade2 = outroSpan(ph, 0.18, 0.36);
  centres.forEach((at, index) => {
    const fromCentre = Math.abs(index - 2);
    const beat = introSpan(ph, 0.3 + 0.05 * fromCentre, 0.5 + 0.05 * fromCentre);
    pieces.push({
      id: `star:${index}`,
      kind: "shape",
      z: RAIL_Z.stars,
      fromMs: ph.fromMs,
      toMs: ph.toMs,
      track: { ...moveTrack(at, { move: popOpaque(), beat }, null), o: [[fade2.startMs, 1], [end(fade2), 0]] },
      path: icon("star", size).body,
      fill: { colour: neutralTrack(c.panel, c.ink, 0.2) },
    });
  });
  if (c.stars > 0) {
    const whole = Math.floor(c.stars + 1e-9);
    const fraction = c.stars - whole;
    const lit = Math.min(5, whole + (fraction > 1e-9 ? 1 : 0));
    const half = STAR_HALF_INK * size;
    const sweepStart = order[0]!.x - dir * (half + 0.12 * size);
    const last = order[lit - 1]!;
    const sweepEnd = fraction > 1e-9 ? last.x - dir * half + dir * fraction * 2 * half : last.x + dir * (half + 0.12 * size);
    const sweep = introSpan(ph, 0.52, 0.86);
    const reach: F = [[sweep.startMs, sweepStart], [end(sweep), sweepEnd, "inOut"]];
    const fixed = still(ph.fromMs, sweepStart);
    pieces.push({
      id: "fill",
      kind: "shape",
      z: RAIL_Z.stars + 1,
      fromMs: sweep.startMs,
      toMs: end(fade1),
      track: { x: still(ph.fromMs, 0), y: still(ph.fromMs, 0), o: [[fade1.startMs, 1], [end(fade1), 0]] },
      clip: { x1: dir === 1 ? fixed : reach, x2: dir === 1 ? reach : fixed, y1: still(ph.fromMs, railCy - size), y2: still(ph.fromMs, railCy + size) },
      path: order.slice(0, lit).flatMap(starPathAt),
      fill: { colour: STAR_GOLD },
    });
  }

  if (hasTag) {
    // The tag slides out from under the rail's end, clipped at the end cap's centre (opaque throughout).
    const tagCx = railEnd + (dir * (tagW - 2 * tuck)) / 2;
    const slideIn = introSpan(ph, 0.72, 1);
    const slideOut = outroSpan(ph, 0, 0.36);
    const travel = -dir * (tagW + 4 * u);
    const xFrames = (x: number): F => [[slideIn.startMs, x + travel], [end(slideIn), x, "outBack"], [slideOut.startMs, x], [end(slideOut), x + travel, "in"]];
    const capCentre = railEnd - (dir * railH) / 2;
    const box = dir === 1 ? { x1: capCentre, x2: capCentre + tagW + 20 * u } : { x1: capCentre - tagW - 20 * u, x2: capCentre };
    const clip = staticClip(ph.fromMs, { ...box, y1: railCy - railH, y2: railCy + railH });
    pieces.push({
      ...panel({ id: "tag", z: RAIL_Z.tag, fromMs: ph.fromMs, toMs: end(slideOut), width: tagW, height: railH, radius: railH / 2, fill: c.accent, track: { x: xFrames(tagCx), y: still(ph.fromMs, railCy) } }),
      clip,
    });
    const onAccent = contrastText(c.accent);
    const textX1 = railEnd + dir * P.tagPadX * u - (dir === 1 ? 0 : row.width);
    const baseline = railCy + row.cap / 2;
    pieces.push({ ...linePiece(c, row.score, { id: "score", z: RAIL_Z.tagText, x: textX1, baseline, fill: onAccent, toMs: end(slideOut), track: { x: xFrames(textX1), y: still(ph.fromMs, baseline) } }), clip });
    if (row.out.lines.length > 0) {
      const x = textX1 + row.score.width + row.gap;
      pieces.push({ ...linePiece(c, row.out, { id: "out", z: RAIL_Z.tagText, x, baseline, fill: mixColour(onAccent, c.accent, 0.3), toMs: end(slideOut), track: { x: xFrames(x), y: still(ph.fromMs, baseline) } }), clip });
    }
  }
  pieces.push(...drawStack(c, s, { z: RAIL_Z.text, x1: centre.x, x2: centre.x, top: top + textTop, align: "center", countFill: c.ink, sourceFill: c.muted, enter: introSpan(ph, 0.56, 0.92), exit: { ...c.exit, beat: outroSpan(ph, 0, 0.4) } }));
  return { pieces, box: restBox(pieces, c.measure, ph, centre) };
}

// ─── rating-summary-five-star-emphasis ─────────────────────────────────────

const EMPHASIS = { starSize: 112, starGap: 22, outline: 1.4, gap: 40, pillH: 128, padX: 46, scoreSize: 78, outSize: 36, innerGap: 30, divider: 2.5, countSize: 30, sourceSize: 26, lineGap: 8, maxWidth: 880 } as const;
const EMPHASIS_Z = { pill: 0, text: 1, fill: 2, outline: 3 } as const;

/** A drawn star: the kit's star outline as a band `thickness` (24-grid units) wide, `size` px. */
function drawnStarPath(size: number, thickness: number): PathCmd[] {
  // Every edge of the star lies at the same distance `d` from its centre, so an inward offset of the
  // outline by `thickness` is the same star scaled by (d − thickness) / d: a band of even width.
  const [outer, inner, cy] = [10.5, 4.4, 0.8];
  const a = Math.PI / 5;
  const d = (outer * inner * Math.sin(a)) / Math.hypot(outer - inner * Math.cos(a), inner * Math.sin(a));
  const k = size / 24;
  const f = (d - thickness) / d;
  // `starPath` is straight segments only.
  const at = (path: PathCmd[]): PathCmd[] => path.map((command): PathCmd => (command[0] === "M" || command[0] === "L" ? [command[0], command[1] * k, command[2] * k] : command));
  return [...at(starPath(5, outer, inner, 0, cy)), ...reversedPath(at(starPath(5, outer * f, inner * f, 0, cy)))];
}

function fiveStarEmphasis(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input, 1);
  const { u, ph, centre } = c;
  const P = EMPHASIS;
  const pillColour = c.ink;
  const onPill = c.panel;
  const scoreColour = contrastRatio(c.accent, pillColour) >= 3 ? c.accent : contrastText(pillColour);
  const row = scoreRow(c, { size: P.scoreSize, outSize: P.outSize, maxWidth: 300 * u });
  const hasScore = row.width > 0;
  const scoreSide = hasScore ? row.width : 0;
  const s = stack(c, { maxWidth: P.maxWidth * u - 2 * P.padX * u - (hasScore ? scoreSide + 2 * P.innerGap * u + P.divider * u : 0), countSize: P.countSize, sourceSize: P.sourceSize, gap: P.lineGap });
  const hasText = s.height > 0;
  const splitW = hasScore && hasText ? 2 * P.innerGap * u + P.divider * u : 0;
  const H = P.pillH * u;
  const W = Math.max(H, 2 * P.padX * u + scoreSide + splitW + s.width);
  // With nothing to show, no pill: the stars stand alone.
  const hasPill = hasScore || hasText;
  const total = P.starSize * u + (hasPill ? P.gap * u + H : 0);
  const starCy = centre.y - total / 2 + (P.starSize * u) / 2;
  const pill = { x: centre.x, y: centre.y + total / 2 - H / 2 };
  const left = pill.x - W / 2 + P.padX * u;
  const right = pill.x + W / 2 - P.padX * u;
  const scoreX1 = c.rtl ? right - scoreSide : left;
  const textX1 = c.rtl ? left : right - s.width;
  const pieces: Piece[] = [];

  // Five drawn (panel-coloured outline) stars pop left to right; the gold fill wipes in under each
  // outline once it has landed, so a partial star keeps its hollow, outlined remainder.
  const size = P.starSize * u;
  const { centres } = starCentres(size, P.starGap * u, centre.x, starCy);
  const order = c.rtl ? [...centres].reverse() : centres;
  const outline = drawnStarPath(size, P.outline);
  const solid = icon("star", size).body;
  const half = STAR_HALF_INK * size;
  order.forEach((at, index) => {
    const popIn = introSpan(ph, 0.04 + 0.08 * index, 0.34 + 0.08 * index);
    const popOut = outroSpan(ph, 0.3 + 0.1 * (4 - index), 0.54 + 0.1 * (4 - index));
    const geometry = moveTrack(at, { move: popOpaque(), beat: popIn }, { move: shrinkOpaque(), beat: popOut });
    pieces.push({ id: `star:${index}`, kind: "shape", z: EMPHASIS_Z.outline, fromMs: ph.fromMs, toMs: ph.toMs, track: geometry, path: outline, fill: { colour: c.panel } });
    const fraction = Math.min(1, Math.max(0, c.stars - index));
    if (fraction <= 0) return;
    const wipe = introSpan(ph, 0.28 + 0.08 * index, 0.46 + 0.08 * index);
    const pad = fraction >= 1 ? 0.12 * size : 0;
    const box = c.rtl
      ? { x1: at.x + half - fraction * 2 * half - pad, x2: at.x + half + 0.12 * size, y1: at.y - 1.5 * size, y2: at.y + 1.5 * size }
      : { x1: at.x - half - 0.12 * size, x2: at.x - half + fraction * 2 * half + pad, y1: at.y - 1.5 * size, y2: at.y + 1.5 * size };
    pieces.push({ id: `star:${index}:fill`, kind: "shape", z: EMPHASIS_Z.fill, fromMs: wipe.startMs, toMs: ph.toMs, track: geometry, clip: wipeClip(box, c.rtl ? "right" : "left", wipe, null, "out"), path: solid, fill: { colour: STAR_GOLD } });
  });

  // The pill pops as a disc under the stars, then extends both ways to reveal its content (an opaque
  // rounded clip on the pill, the same opening as a canvas clip on its content).
  const seed = introSpan(ph, 0.3, 0.52);
  const extend = introSpan(ph, 0.46, 0.9);
  const contract = outroSpan(ph, 0, 0.4);
  const vanish = outroSpan(ph, 0.36, 0.62);
  const m = 2 * u;
  const halfOpen: F = [[extend.startMs, H / 2 + m], [end(extend), W / 2 + m, "outQuint"], [contract.startMs, W / 2 + m], [end(contract), H / 2 + m, "inOut"]];
  const pillScale: F = [[seed.startMs, 0], [end(seed), 1, "outBack"], [vanish.startMs, 1], [end(vanish), 0, "in"]];
  if (hasPill) pieces.push({
    id: "pill",
    kind: "shape",
    z: EMPHASIS_Z.pill,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: { x: still(ph.fromMs, pill.x), y: still(ph.fromMs, pill.y), sx: pillScale, sy: pillScale },
    clip: { x1: negate(halfOpen), x2: halfOpen, y1: still(ph.fromMs, -H / 2 - m), y2: still(ph.fromMs, H / 2 + m), radius: H / 2 + m },
    path: roundedRectPath(-W / 2, -H / 2, W, H, H / 2),
    fill: { colour: pillColour },
  });
  // Content shows through an opening that grows from nothing at the disc to the whole pill.
  const k = W / 2 / Math.max(1, W / 2 - H / 2);
  const reveal = (sign: 1 | -1): F => halfOpen.map(([t, v, e]) => {
    const x = pill.x + sign * (v - H / 2 - m) * k;
    return e ? [t, x, e] : [t, x];
  });
  const contentClip = { x1: reveal(-1), x2: reveal(1), y1: still(ph.fromMs, pill.y - H / 2), y2: still(ph.fromMs, pill.y + H / 2) };
  const contentEnd = end(contract);

  if (hasScore) {
    const baseline = pill.y + row.cap / 2;
    pieces.push({ ...linePiece(c, row.score, { id: "score", z: EMPHASIS_Z.text, x: scoreX1, baseline, fill: scoreColour, toMs: contentEnd }), clip: contentClip });
    if (row.out.lines.length > 0) {
      const x = scoreX1 + row.score.width + row.gap;
      pieces.push({ ...linePiece(c, row.out, { id: "out", z: EMPHASIS_Z.text, x, baseline, fill: mixColour(onPill, pillColour, 0.45), toMs: contentEnd }), clip: contentClip });
    }
  }
  if (hasScore && hasText) {
    const dividerX = c.rtl ? scoreX1 - P.innerGap * u - (P.divider * u) / 2 : scoreX1 + scoreSide + P.innerGap * u + (P.divider * u) / 2;
    const dividerH = H * 0.5;
    pieces.push({
      id: "divider",
      kind: "shape",
      z: EMPHASIS_Z.text,
      fromMs: ph.fromMs,
      toMs: contentEnd,
      track: { x: still(ph.fromMs, dividerX), y: still(ph.fromMs, pill.y) },
      clip: contentClip,
      path: roundedRectPath((-P.divider * u) / 2, -dividerH / 2, P.divider * u, dividerH, (P.divider * u) / 2),
      fill: { colour: mixColour(onPill, pillColour, 0.7) },
    });
  }
  if (hasText) {
    const top = pill.y - s.height / 2;
    const parts = [
      ...(s.count.lines.length > 0 ? [{ id: "count", block: s.count, top, fill: onPill }] : []),
      ...(s.source.lines.length > 0 ? [{ id: "source", block: s.source, top: top + s.sourceTop, fill: mixColour(onPill, pillColour, 0.35) }] : []),
    ];
    for (const part of parts) {
      const at = placeLine(part.block, hasScore ? "start" : "center", textX1, textX1 + s.width, part.top);
      pieces.push({ ...linePiece(c, part.block, { id: part.id, z: EMPHASIS_Z.text, x: at.x, baseline: at.baseline, anchor: at.anchor, fill: part.fill, toMs: contentEnd }), clip: contentClip });
    }
  }
  return { pieces, box: restBox(pieces, c.measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "rating-summary-five-star-score": fiveStarScore,
  "rating-summary-score-stamp": scoreStamp,
  "rating-summary-five-beat-rating": fiveBeatRating,
  "rating-summary-frost-review-strip": frostReviewStrip,
  "rating-summary-fractional-score-rail": fractionalScoreRail,
  "rating-summary-five-star-emphasis": fiveStarEmphasis,
};

export const ratingSummaryProgram: GraphicProgram = {
  family: "rating-summary",
  build: (input) => (VARIANTS[input.variant] ?? fiveStarScore)(input),
};
