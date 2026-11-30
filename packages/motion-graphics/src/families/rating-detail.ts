import { ellipsePath, type Measure, type Piece, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { ResolvedGraphicField } from "@narriflow/validators";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  countUp,
  fade,
  fadeScale,
  type GraphicFace,
  graphicFace,
  icon,
  introSpan,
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
  popOpaque,
  RATING_MAX,
  ratingReadout,
  ratingValue,
  restBox,
  ribbonTailPath,
  rise,
  shrink,
  shrinkOpaque,
  sink,
  slide,
  softShadow,
  exitClip,
  type Step,
  starRating,
  starRowLayout,
  type TextBlock,
  textBlock,
  wipeClip,
} from "../kit";

/**
 * rating-detail: three named rating criteria with an overall rating and a source (families.md §35).
 *
 * - `rating-detail-two-score-glass-panel`: two tinted score zones slide apart from under an accent
 *   disc holding the overall rating; an entered third criterion adds a full-width zone beneath them.
 * - `rating-detail-rating-tile-overlap`: a criteria card wipes open to the right and an accent total
 *   tile pops down onto its left edge; three labelled rows of stars reveal under the heading.
 * - `rating-detail-rating-distribution`: the overall rating counts up beside its stars, then three
 *   criterion tracks grow to the entered scores (widths encode scores, never review frequencies).
 * - `rating-detail-review-criterion-lanes`: an accent header with the title and total, then three
 *   pill lanes slide in from alternating sides and each fills its own five stars.
 * - `rating-detail-trust-star-tiles`: five star tiles flip flat in sequence (the last partial tile
 *   fills through a clip), the total and title settle under them, then three compact scores.
 * - `rating-detail-rating-laurel-strip`: an accent medal pops, an arc of stars opens above it from the
 *   middle, ribbon tails drop behind a card whose three criterion rows appear beneath.
 *
 * Every rating is clamped to 0..5 and printed as clamped (`ratingReadout`), so stars, tracks and tiles
 * agree with their readouts. A criterion collapses only when its label and score are both blank; a
 * score without a label gets a neutral "Criterion N" caption, a label without a score stays as a label
 * with empty stars. Stars use the Comparison colour; the accent carries the total. Layouts are drawn
 * left to right and reflected for right-to-left text (`mirrorPieces`). Every reveal finishes inside the
 * intro, so the reading hold is still; content leaves before its plate, so no two translucent layers stack.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

export const RATING_DETAIL_TIMING = { introMs: 720, outroMs: 320 } as const;

type Pt = { readonly x: number; readonly y: number };
type Align = "left" | "center" | "right";

interface Row {
  /** 0..2: the criterion slot. */
  readonly slot: number;
  readonly label: string;
  /** Clamped 0..5, or null for a blank score. */
  readonly value: number | null;
  readonly readout: string;
}

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: Measure;
  readonly ph: Phases;
  readonly centre: Pt;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  /** Star colour (the Comparison slot). */
  readonly star: string;
  readonly muted: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly titleText: string;
  readonly total: number | null;
  readonly totalReadout: string;
  readonly totalDecimals: number;
  readonly rows: readonly Row[];
  readonly source: string;
  readonly rtl: boolean;
  /** Content leaves over the first 45% of the outro. */
  readonly exit: Step;
}

function context(input: GraphicBuildInput): Ctx {
  const { u, colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, RATING_DETAIL_TIMING);
  const text = (key: string) => fields[key]?.text ?? "";
  const rows: Row[] = [];
  for (let slot = 0; slot < 3; slot++) {
    const label = text(`criterion${slot + 1}Label`).trim();
    const field: ResolvedGraphicField | undefined = fields[`criterion${slot + 1}Rating`];
    const value = ratingValue(field);
    if (label === "" && value === null) continue;
    rows.push({ slot, label: label === "" ? `Criterion ${slot + 1}` : label, value, readout: ratingReadout(field) });
  }
  const total = ratingValue(fields.total);
  const titleText = text("title");
  const source = text("source");
  const first = [titleText, ...rows.map((row) => row.label), source].find((value) => value.trim() !== "") ?? "";
  const probe = textBlock({ text: first, font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  const panelColour = colours.panel!;
  const ink = colours.text!;
  return {
    input,
    u,
    measure: input.measure,
    ph,
    centre: input.centerPx,
    panel: panelColour,
    ink,
    accent: colours.accent!,
    star: colours.secondary!,
    muted: mutedText(ink, panelColour, 0.4),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    titleText,
    total,
    totalReadout: ratingReadout(fields.total),
    totalDecimals: Math.min(2, Math.max(1, fields.total?.number?.decimals ?? 0)),
    rows,
    source,
    rtl: probe.direction === "rtl",
    exit: { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.45) },
  };
}

// ─── Shared parts ──────────────────────────────────────────────────────────

const end = (beat: Beat): number => beat.startMs + beat.durMs;

/** One line of `text`, shrinking to 75% (or `min`) before it is cut with an ellipsis. */
function line(c: Ctx, text: string, font: GraphicFace, size: number, maxWidth: number, min = 0.75): TextBlock {
  return textBlock({ text, font, sizePx: size * c.u, minSizePx: size * min * c.u, maxWidth: Math.max(1, maxWidth) }, c.measure);
}

/**
 * Sibling labels (one per criterion) at ONE size: each fitted to its own width (shrinking to `min`),
 * then all set at the smallest of those sizes, cut with an ellipsis where still too long.
 */
function siblingLines(c: Ctx, items: readonly { readonly text: string; readonly maxWidth: number }[], font: GraphicFace, size: number, min = 0.7): TextBlock[] {
  const fitted = items.map((item) => line(c, item.text, font, size, item.maxWidth, min));
  const px = Math.min(size * c.u, ...fitted.filter((block) => block.lines.length > 0).map((block) => block.sizePx));
  return items.map((item) => textBlock({ text: item.text, font, sizePx: px, maxWidth: Math.max(1, item.maxWidth) }, c.measure));
}

/** A block's cap height, px (0 when empty). */
const cap = (block: TextBlock): number => (block.lines.length > 0 ? block.font.capHeight * block.sizePx : 0);
/** A block's cap top to descender, px (0 when empty). */
const lineHeight = (block: TextBlock): number => (block.lines.length > 0 ? block.height : 0);

/** The anchor of a one-line block between `x1` and `x2` in the left-to-right layout. */
function anchorAt(block: TextBlock, align: Align, x1: number, x2: number): { x: number; anchor: "baseline-left" | "baseline-center" } {
  if (align === "center") return { x: (x1 + x2) / 2, anchor: "baseline-center" };
  return { x: align === "left" ? x1 : x2 - block.width, anchor: "baseline-left" };
}

interface TextOptions {
  readonly id: string;
  readonly z: number;
  readonly x1: number;
  readonly x2: number;
  readonly align: Align;
  /** The line's cap top. */
  readonly top: number;
  readonly fill: string;
  readonly enter: Beat;
  readonly exit?: Step;
  readonly rise?: number;
}

/** A one-line block that rises and fades in over `enter` and leaves with the content (`c.exit`). */
function textLine(c: Ctx, block: TextBlock, o: TextOptions): Piece[] {
  if (block.lines.length === 0) return [];
  const at = anchorAt(block, o.align, o.x1, o.x2);
  const baseline = o.top + block.lines[0]!.baseline;
  return [blockTextPiece(block, {
    id: o.id,
    z: o.z,
    fromMs: c.ph.fromMs,
    toMs: c.ph.toMs,
    text: block.lines[0]!.text,
    fill: o.fill,
    anchor: at.anchor,
    track: moveTrack({ x: at.x, y: baseline }, { move: rise((o.rise ?? 14) * c.u), beat: o.enter }, o.exit ?? c.exit),
    language: c.input.language,
  })];
}

/** The total's count-up as text pieces on `track` (the readout is the clamped total). */
function totalCount(c: Ctx, block: TextBlock, o: { id: string; z: number; x: number; anchor: "baseline-left" | "baseline-center"; baseline: number; fill: string; count: Beat; track: Track; origin?: { dx: number; dy: number } }): Piece[] {
  if (block.lines.length === 0 || c.total === null) return [];
  const parsed = { prefix: "", suffix: "", value: c.total, decimals: c.totalDecimals, grouping: false };
  const states = countUp(c.totalReadout, parsed, { startMs: o.count.startMs, durMs: o.count.durMs, endMs: c.ph.toMs });
  return states.map((state, index) => blockTextPiece(block, {
    id: `${o.id}:${index}`,
    z: o.z,
    fromMs: index === 0 ? c.ph.fromMs : state.fromMs,
    toMs: state.toMs,
    text: index === states.length - 1 ? block.lines[0]!.text : state.text,
    fill: o.fill,
    anchor: o.anchor,
    track: o.track,
    ...(o.origin ? { origin: o.origin } : {}),
    language: c.input.language,
  }));
}

interface StarsOptions {
  readonly id: string;
  readonly z: number;
  /** The row's left edge and centre line. */
  readonly x1: number;
  readonly cy: number;
  readonly size: number;
  readonly gap: number;
  readonly value: number | null;
  readonly empty: string;
  readonly fill?: string;
  /** Fading row: stars fade in from `at(i)` and fill after; `opaque` rows pop instead. */
  readonly at: (index: number) => number;
  readonly opaque?: boolean;
  readonly exit?: Step;
}

/** Five stars on a row, filled to the score (fractions clipped). */
function starRow(c: Ctx, o: StarsOptions): ShapePiece[] {
  const { centres } = starRowLayout(RATING_MAX, o.size * c.u, o.gap * c.u, o.x1, o.cy);
  return starsAt(c, { ...o, centres });
}

function starsAt(c: Ctx, o: Omit<StarsOptions, "x1" | "cy" | "gap"> & { readonly centres: readonly Pt[]; readonly order?: readonly number[] }): ShapePiece[] {
  const { ph } = c;
  const exit = o.exit ?? c.exit;
  const rank = (index: number) => o.order?.[index] ?? index;
  return starRating({
    id: o.id,
    z: o.z,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    centres: o.centres,
    size: o.size * c.u,
    value: o.value ?? 0,
    fill: o.fill ?? c.star,
    empty: o.empty,
    geometry: (index) => {
      const centre = o.centres[index]!;
      const a = o.at(rank(index));
      if (o.opaque) return moveTrack(centre, { move: popOpaque(0), beat: introSpan(ph, a, Math.min(1, a + 0.22)) }, { move: shrinkOpaque(), beat: { startMs: exit.beat.startMs, durMs: exit.beat.durMs } });
      return moveTrack(centre, { move: rise(8 * c.u), beat: introSpan(ph, a, Math.min(1, a + 0.16)) }, exit);
    },
    fadeIn: (index) => introSpan(ph, o.at(rank(index)), Math.min(1, o.at(rank(index)) + 0.1)),
    fillBeat: (index) => introSpan(ph, o.at(rank(index)) + (o.opaque ? 0.14 : 0.1), Math.min(1, o.at(rank(index)) + 0.26)),
    fadeOut: exit.beat,
    opaque: o.opaque ?? false,
  });
}

/** A card that rises and settles, opaque by a fifth of the intro, and leaves last. */
function card(c: Ctx, o: { id?: string; z: number; centre: Pt; width: number; height: number; radius: number; fill?: string; enter?: Beat; leave?: Beat; shadow?: boolean }): ShapePiece {
  const { ph, u } = c;
  return panel({
    id: o.id ?? "card",
    z: o.z,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    width: o.width,
    height: o.height,
    radius: o.radius,
    fill: o.fill ?? c.panel,
    ...(o.shadow === false ? {} : { shadow: softShadow(u) }),
    track: moveTrack(o.centre, { move: { ...combine(rise(40 * u), fadeScale(0.94)), fadeShare: 0.35 }, beat: o.enter ?? introSpan(ph, 0, 0.5) }, { move: shrink(0.94), beat: o.leave ?? outroSpan(ph, 0.5, 1) }),
  });
}

/** A static rounded rule (a divider) wiped in from the left and away with the content. */
function divider(c: Ctx, o: { id: string; z: number; x1: number; x2: number; y: number; enter: Beat; leave?: Beat }): ShapePiece {
  const t = 2 * c.u;
  const box = { x1: o.x1 - t, y1: o.y - 3 * t, x2: o.x2 + t, y2: o.y + 3 * t };
  const leave = o.leave ?? c.exit.beat;
  return {
    id: o.id,
    kind: "shape",
    z: o.z,
    fromMs: c.ph.fromMs,
    toMs: end(leave),
    track: { x: [[c.ph.fromMs, 0]], y: [[c.ph.fromMs, 0]] },
    clip: wipeClip(box, "left", o.enter, leave),
    path: roundedRectPath(o.x1, o.y - t / 2, o.x2 - o.x1, t, t / 2),
    fill: { colour: neutralTrack(c.panel, c.ink, 0.12) },
  };
}

/** The pieces, reflected for right-to-left text, and the rest box. */
function finish(c: Ctx, pieces: Piece[]): GraphicBuildResult {
  const out = c.rtl ? mirrorPieces(pieces, c.centre.x, c.measure) : pieces;
  return { pieces: out, box: restBox(out, c.measure, c.ph, c.centre) };
}

// ─── rating-detail-two-score-glass-panel ───────────────────────────────────

const GLASS = { width: 860, padX: 40, padY: 40, radius: 40, titleSize: 40, titleGap: 30, disc: 196, zoneGap: 18, zoneH: 236, zoneRadius: 30, scoreSize: 84, starSize: 28, starGap: 6, labelSize: 30, bottomH: 100, bottomGap: 18, sourceSize: 26, sourceGap: 26, totalSize: 80 } as const;
const GLASS_Z = { card: 0, zone: 1, zoneText: 2, disc: 4, discText: 5 } as const;

function twoScoreGlassPanel(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const P = GLASS;
  const W = P.width * u;
  const inner = W - 2 * P.padX * u;
  const zones = c.rows.slice(0, 2);
  const bottom = c.rows[2] ?? null;
  const title = line(c, c.titleText, c.title, P.titleSize, inner);
  const source = line(c, c.source, c.body, P.sourceSize, inner);
  const disc = P.disc * u;
  // Zones flank the disc; a single zone sits to its right.
  const zoneW = zones.length === 2 ? (inner - disc - 2 * P.zoneGap * u) / 2 : inner - disc - P.zoneGap * u;
  const zoneH = P.zoneH * u;
  const titleH = lineHeight(title);
  const top0 = titleH > 0 ? titleH + P.titleGap * u : 0;
  const bottomH = bottom ? P.bottomH * u + P.bottomGap * u : 0;
  const sourceH = lineHeight(source) > 0 ? P.sourceGap * u + lineHeight(source) : 0;
  const contentH = top0 + zoneH + bottomH + sourceH;
  const H = contentH + 2 * P.padY * u;
  const cardTop = centre.y - H / 2;
  const left = centre.x - inner / 2;
  const contentTop = cardTop + P.padY * u;
  const rowCy = contentTop + top0 + zoneH / 2;
  const discX = zones.length === 2 ? centre.x : left + disc / 2;
  const discCentre = { x: discX, y: rowCy };
  const zoneFill = mixColour(c.panel, c.accent, 0.09);
  const pieces: Piece[] = [];

  pieces.push(card(c, { z: GLASS_Z.card, centre, width: W, height: H, radius: P.radius * u }));
  pieces.push(...textLine(c, title, { id: "title", z: GLASS_Z.zoneText, x1: left, x2: left + inner, align: "center", top: contentTop, fill: c.ink, enter: introSpan(ph, 0.18, 0.5) }));

  // The disc pops; the zones grow out from under it and slide apart; their content follows.
  const discStep = { move: popOpaque(0), beat: introSpan(ph, 0.14, 0.44) };
  const discExit = { move: shrinkOpaque(), beat: outroSpan(ph, 0.36, 0.62) };
  const discTrack = moveTrack(discCentre, discStep, discExit);
  pieces.push({ id: "disc", kind: "shape", z: GLASS_Z.disc, fromMs: ph.fromMs, toMs: ph.toMs, track: discTrack, path: ellipsePath(0, 0, disc / 2), fill: { colour: c.accent } });
  const onAccent = contrastText(c.accent);
  pieces.push({ id: "disc:ring", kind: "shape", z: GLASS_Z.disc, fromMs: ph.fromMs, toMs: ph.toMs, track: discTrack, path: ellipsePath(0, 0, disc / 2 - 12 * u), stroke: { widthPx: 3 * u, colour: mixColour(c.accent, onAccent, 0.4) } });
  const totalBlock = line(c, c.totalReadout, c.title, P.totalSize, disc - 56 * u);
  if (totalBlock.lines.length > 0) {
    const baseline = discCentre.y + cap(totalBlock) / 2 - 14 * u;
    pieces.push(...totalCount(c, totalBlock, { id: "total", z: GLASS_Z.discText, x: discCentre.x, anchor: "baseline-center", baseline, fill: onAccent, count: introSpan(ph, 0.24, 0.7), track: discTrack, origin: originFor(discCentre, { x: discCentre.x, y: baseline }) }));
  }
  const discStarSize = 20;
  const discStarsW = (5 * discStarSize + 4 * 3) * u;
  pieces.push(...starRow(c, {
    id: "disc:star",
    z: GLASS_Z.discText,
    x1: discCentre.x - discStarsW / 2,
    cy: discCentre.y + (totalBlock.lines.length > 0 ? 38 : 0) * u,
    size: discStarSize,
    gap: 3,
    value: c.total,
    fill: onAccent,
    empty: mixColour(c.accent, onAccent, 0.32),
    at: (index) => 0.44 + 0.05 * index,
    opaque: true,
    exit: { ...c.exit, beat: outroSpan(c.ph, 0, 0.4) },
  }));

  const zoneTextW = zoneW - 36 * u;
  const zoneLabels = siblingLines(c, zones.map((row) => ({ text: row.label, maxWidth: zoneTextW })), c.body, P.labelSize);
  const zoneScores = zones.map((row) => line(c, row.readout, c.title, P.scoreSize, zoneTextW));
  const scoreRow = Math.max(0, ...zoneScores.map((score) => cap(score)));
  const zoneExit = { ...c.exit, beat: outroSpan(ph, 0, 0.24) };
  zones.forEach((row, index) => {
    const side = zones.length === 2 ? (index === 0 ? -1 : 1) : 1;
    const zx = zones.length === 2 ? centre.x + side * (disc / 2 + P.zoneGap * u + zoneW / 2) : discCentre.x + disc / 2 + P.zoneGap * u + zoneW / 2;
    const zoneCentre = { x: zx, y: rowCy };
    const zoneTrack = moveTrack(zoneCentre, { move: { ...combine(popOpaque(0.3), slide(discCentre.x - zx, 0)), ease: "outQuint" }, beat: introSpan(ph, 0.34, 0.72) }, { move: { pose: { dx: discCentre.x - zx, scale: 0.3, opacity: 1 }, ease: "in", fadeShare: 1 }, beat: outroSpan(ph, 0.24, 0.54) });
    pieces.push({ id: `zone${index}`, kind: "shape", z: GLASS_Z.zone, fromMs: introSpan(ph, 0.34, 0.34).startMs, toMs: end(outroSpan(ph, 0.24, 0.54)), track: zoneTrack, path: roundedRectPath(-zoneW / 2, -zoneH / 2, zoneW, zoneH, P.zoneRadius * u), fill: { colour: zoneFill } });
    const textW = zoneTextW;
    const score = zoneScores[index]!;
    const label = zoneLabels[index]!;
    const starsW = (5 * P.starSize + 4 * P.starGap) * u;
    const scoreH = scoreRow > 0 ? scoreRow + 32 * u : 0;
    const blockH = scoreH + P.starSize * u + 24 * u + cap(label) + 0.24 * label.sizePx;
    const top = rowCy - blockH / 2;
    const x1 = zx - textW / 2;
    const x2 = zx + textW / 2;
    const a = 0.66 + 0.06 * index;
    pieces.push(...textLine(c, score, { id: `zone${index}:score`, z: GLASS_Z.zoneText, x1, x2, align: "center", top: top + scoreRow - cap(score), fill: c.ink, enter: introSpan(ph, a, a + 0.24), exit: zoneExit }));
    const starsCy = top + scoreH + (P.starSize * u) / 2;
    pieces.push(...starRow(c, { id: `zone${index}:star`, z: GLASS_Z.zoneText, x1: zx - starsW / 2, cy: starsCy, size: P.starSize, gap: P.starGap, value: row.value, empty: neutralTrack(zoneFill, c.ink, 0.14), at: (i) => a + 0.02 * i, exit: zoneExit }));
    pieces.push(...textLine(c, label, { id: `zone${index}:label`, z: GLASS_Z.zoneText, x1, x2, align: "center", top: starsCy + (P.starSize * u) / 2 + 24 * u, fill: c.muted, enter: introSpan(ph, a + 0.04, a + 0.28), exit: zoneExit }));
  });

  if (bottom) {
    const y1 = contentTop + top0 + zoneH + P.bottomGap * u;
    const h = P.bottomH * u;
    const box = { x1: left, y1, x2: left + inner, y2: y1 + h };
    pieces.push({
      id: "zone2",
      kind: "shape",
      z: GLASS_Z.zone,
      fromMs: ph.fromMs,
      toMs: end(outroSpan(ph, 0.24, 0.54)),
      track: { x: [[ph.fromMs, 0]], y: [[ph.fromMs, 0]] },
      clip: wipeClip({ x1: box.x1 - 2 * u, y1: box.y1 - 2 * u, x2: box.x2 + 2 * u, y2: box.y2 + 2 * u }, "left", introSpan(ph, 0.42, 0.72), outroSpan(ph, 0.24, 0.54)),
      path: roundedRectPath(box.x1, box.y1, inner, h, P.zoneRadius * u),
      fill: { colour: zoneFill },
    });
    const cy = y1 + h / 2;
    const score = line(c, bottom.readout, c.title, 48, 140 * u);
    const starsW = (5 * P.starSize + 4 * P.starGap) * u;
    const scoreX2 = box.x2 - 30 * u;
    const starsX2 = scoreX2 - (score.lines.length > 0 ? score.width + 22 * u : 0);
    const label = line(c, bottom.label, c.body, P.labelSize, starsX2 - starsW - 24 * u - (box.x1 + 30 * u), 0.7);
    pieces.push(...textLine(c, label, { id: "zone2:label", z: GLASS_Z.zoneText, x1: box.x1 + 30 * u, x2: box.x2, align: "left", top: cy - cap(label) / 2, fill: c.ink, enter: introSpan(ph, 0.68, 0.92), exit: zoneExit }));
    pieces.push(...starRow(c, { id: "zone2:star", z: GLASS_Z.zoneText, x1: starsX2 - starsW, cy, size: P.starSize, gap: P.starGap, value: bottom.value, empty: neutralTrack(zoneFill, c.ink, 0.14), at: (i) => 0.7 + 0.02 * i, exit: zoneExit }));
    pieces.push(...textLine(c, score, { id: "zone2:score", z: GLASS_Z.zoneText, x1: box.x1, x2: scoreX2, align: "right", top: cy - cap(score) / 2, fill: c.ink, enter: introSpan(ph, 0.72, 0.96), exit: zoneExit }));
  }
  if (sourceH > 0) {
    pieces.push(...textLine(c, source, { id: "source", z: GLASS_Z.zoneText, x1: left, x2: left + inner, align: "center", top: contentTop + top0 + zoneH + bottomH + P.sourceGap * u, fill: c.muted, enter: introSpan(ph, 0.6, 0.9) }));
  }
  return finish(c, pieces);
}

// ─── rating-detail-rating-tile-overlap ─────────────────────────────────────

const TILE = { tile: 256, overlap: 104, cardW: 700, padRight: 46, padY: 44, inset: 48, radius: 32, tileRadius: 36, slab: 12, titleSize: 40, sourceSize: 26, rowH: 62, rowGap: 30, labelSize: 30, starSize: 26, starGap: 5, readSize: 30, totalSize: 104, tileStar: 26 } as const;
const TILE_Z = { card: 0, cardFace: 1, text: 2, slab: 3, tile: 4, tileText: 5 } as const;

function ratingTileOverlap(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const P = TILE;
  const tile = P.tile * u;
  const cardW = P.cardW * u;
  const groupW = tile + cardW - P.overlap * u;
  const groupLeft = centre.x - groupW / 2;
  const cardX1 = groupLeft + tile - P.overlap * u;
  const cardX2 = cardX1 + cardW;
  const x1 = cardX1 + (P.overlap + P.inset) * u;
  const x2 = cardX2 - P.padRight * u;
  const inner = x2 - x1;
  const title = line(c, c.titleText, c.title, P.titleSize, inner);
  const source = line(c, c.source, c.body, P.sourceSize, inner);
  const headH = lineHeight(title) + (title.lines.length > 0 && source.lines.length > 0 ? 10 * u : 0) + lineHeight(source);
  const rowsH = c.rows.length * P.rowH * u;
  const contentH = headH + (headH > 0 && rowsH > 0 ? P.rowGap * u - 10 * u : 0) + rowsH;
  const H = Math.max(tile + 60 * u, contentH + 2 * P.padY * u);
  const cardCentre = { x: (cardX1 + cardX2) / 2, y: centre.y };
  const top = centre.y - contentH / 2;
  const pieces: Piece[] = [];

  // The card is opaque throughout: it wipes open to the right and back (the tile and its slab never fade over it).
  // A clipped fill covers nothing (stacking.ts), so while text sits on it the card is a second, unclipped piece:
  // identical at the hand-overs, which fall at the intro's end of the wipe and the start of the wipe away.
  // Depth comes from an opaque offset slab (as under the tile), never a blurred shadow.
  const reach = 2 * u + P.slab * u;
  const opened = introSpan(ph, 0, 0.4);
  const closing = outroSpan(ph, 0.5, 0.9);
  const cardBox = { x1: cardX1 - reach, y1: centre.y - H / 2 - reach, x2: cardX2 + reach, y2: centre.y + H / 2 + reach };
  const still = { x: [[ph.fromMs, cardCentre.x]] as const, y: [[ph.fromMs, cardCentre.y]] as const };
  pieces.push({ ...panel({ id: "card:slab", z: TILE_Z.card, fromMs: ph.fromMs, toMs: ph.toMs, width: cardW, height: H, radius: P.radius * u, fill: mixColour(c.panel, c.ink, 0.2), track: { x: [[ph.fromMs, cardCentre.x + P.slab * u]], y: [[ph.fromMs, cardCentre.y + P.slab * u]] } }), clip: { ...wipeClip(cardBox, "left", opened, closing, "inOut") } });
  const cardPiece = (id: string, fromMs: number, toMs: number) => panel({ id, z: TILE_Z.cardFace, fromMs, toMs, width: cardW, height: H, radius: P.radius * u, fill: c.panel, track: { x: [...still.x], y: [...still.y] } });
  pieces.push({ ...cardPiece("card:in", ph.fromMs, end(opened)), clip: wipeClip(cardBox, "left", opened, null, "inOut") });
  pieces.push(cardPiece("card", end(opened), closing.startMs));
  pieces.push({ ...cardPiece("card:out", closing.startMs, ph.toMs), clip: exitClip(cardBox, closing) });

  let y = top;
  // Stacked header lines fade in and out in turn (their extents can meet).
  pieces.push(...textLine(c, title, { id: "title", z: TILE_Z.text, x1, x2, align: "left", top: y, fill: c.ink, enter: introSpan(ph, 0.4, 0.58), exit: { ...c.exit, beat: outroSpan(ph, 0.22, 0.45) } }));
  if (title.lines.length > 0) y += lineHeight(title) + (source.lines.length > 0 ? 10 * u : 0);
  pieces.push(...textLine(c, source, { id: "source", z: TILE_Z.text, x1, x2, align: "left", top: y, fill: c.muted, enter: introSpan(ph, 0.58, 0.76), exit: { ...c.exit, beat: outroSpan(ph, 0, 0.22) } }));
  if (source.lines.length > 0) y += lineHeight(source);
  if (headH > 0 && rowsH > 0) y += P.rowGap * u - 10 * u;

  const starsW = (5 * P.starSize + 4 * P.starGap) * u;
  const layout = c.rows.map((row) => {
    const read = line(c, row.readout, c.title, P.readSize, 80 * u);
    const readW = row.readout === "" ? 0 : Math.max(read.width, 50 * u);
    const starsX2 = x2 - (readW > 0 ? readW + 14 * u : 0);
    return { read, starsX2, labelW: starsX2 - starsW - 18 * u - x1 };
  });
  const labels = siblingLines(c, c.rows.map((row, index) => ({ text: row.label, maxWidth: layout[index]!.labelW })), c.body, P.labelSize);
  c.rows.forEach((row, index) => {
    const cy = y + (index + 0.5) * P.rowH * u;
    const a = 0.5 + 0.08 * index;
    if (index > 0 || headH > 0) pieces.push(divider(c, { id: `rule${index}`, z: TILE_Z.text, x1, x2, y: cy - (P.rowH * u) / 2, enter: introSpan(ph, a - 0.06, a + 0.2) }));
    const { read, starsX2 } = layout[index]!;
    const label = labels[index]!;
    pieces.push(...textLine(c, label, { id: `row${index}:label`, z: TILE_Z.text, x1, x2, align: "left", top: cy - cap(label) / 2, fill: c.ink, enter: introSpan(ph, a, a + 0.24) }));
    pieces.push(...starRow(c, { id: `row${index}:star`, z: TILE_Z.text, x1: starsX2 - starsW, cy, size: P.starSize, gap: P.starGap, value: row.value, empty: neutralTrack(c.panel, c.ink, 0.13), at: (i) => a + 0.04 + 0.025 * i }));
    pieces.push(...textLine(c, read, { id: `row${index}:score`, z: TILE_Z.text, x1, x2, align: "right", top: cy - cap(read) / 2, fill: c.ink, enter: introSpan(ph, a + 0.06, a + 0.3) }));
  });

  // The total tile drops onto the card's left edge: plate, slab and contents pop opaque about its centre.
  const tileCentre = { x: groupLeft + tile / 2, y: centre.y - 6 * u };
  const tileTrack = moveTrack(tileCentre, { move: combine(popOpaque(0), { pose: { dy: -50 * u }, ease: "outBack", fadeShare: 1 }), beat: introSpan(ph, 0.3, 0.68) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.3, 0.62) });
  const slabTrack = moveTrack({ x: tileCentre.x + P.slab * u, y: tileCentre.y + P.slab * u }, { move: combine(popOpaque(0), { pose: { dy: -50 * u }, ease: "outBack", fadeShare: 1 }), beat: introSpan(ph, 0.3, 0.68) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.3, 0.62) });
  pieces.push({ id: "tile:slab", kind: "shape", z: TILE_Z.slab, fromMs: ph.fromMs, toMs: ph.toMs, track: slabTrack, origin: { dx: -P.slab * u, dy: -P.slab * u }, path: roundedRectPath(-tile / 2, -tile / 2, tile, tile, P.tileRadius * u), fill: { colour: mixColour(c.accent, c.ink, 0.45) } });
  pieces.push({ id: "tile", kind: "shape", z: TILE_Z.tile, fromMs: ph.fromMs, toMs: ph.toMs, track: tileTrack, path: roundedRectPath(-tile / 2, -tile / 2, tile, tile, P.tileRadius * u), fill: { colour: c.accent } });
  const onAccent = contrastText(c.accent);
  const total = line(c, c.totalReadout, c.title, P.totalSize, tile - 44 * u);
  const hasTotal = total.lines.length > 0;
  const tileStarsW = (5 * P.tileStar + 4 * 4) * u;
  const groupH = cap(total) + (hasTotal ? 30 * u : 0) + P.tileStar * u;
  const baseline = tileCentre.y - groupH / 2 + cap(total);
  pieces.push(...totalCount(c, total, { id: "total", z: TILE_Z.tileText, x: tileCentre.x, anchor: "baseline-center", baseline, fill: onAccent, count: introSpan(ph, 0.4, 0.86), track: tileTrack, origin: originFor(tileCentre, { x: tileCentre.x, y: baseline }) }));
  pieces.push(...starRow(c, {
    id: "tile:star",
    z: TILE_Z.tileText,
    x1: tileCentre.x - tileStarsW / 2,
    cy: tileCentre.y + groupH / 2 - (P.tileStar * u) / 2,
    size: P.tileStar,
    gap: 4,
    value: c.total,
    fill: c.panel,
    empty: mixColour(c.accent, c.ink, 0.3),
    at: (index) => 0.58 + 0.04 * index,
    opaque: true,
    exit: { ...c.exit, beat: outroSpan(ph, 0, 0.3) },
  }));
  return finish(c, pieces);
}

// ─── rating-detail-rating-distribution ─────────────────────────────────────

const DIST = { width: 780, padX: 52, padY: 48, radius: 36, titleSize: 36, titleGap: 26, totalSize: 128, starSize: 40, starGap: 8, sourceSize: 26, summaryGap: 58, ruleGap: 30, rowH: 64, labelSize: 28, labelCol: 236, track: 16, readSize: 30, readCol: 76 } as const;
const DIST_Z = { card: 0, track: 1, fill: 2, text: 3 } as const;

function ratingDistribution(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const P = DIST;
  const W = P.width * u;
  const inner = W - 2 * P.padX * u;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const title = line(c, c.titleText, c.title, P.titleSize, inner);
  const total = line(c, c.totalReadout, c.title, P.totalSize, 280 * u);
  const starsW = (5 * P.starSize + 4 * P.starGap) * u;
  const sideX1 = left + (total.lines.length > 0 ? total.width + P.summaryGap * u : 0);
  const source = line(c, c.source, c.body, P.sourceSize, Math.max(starsW, right - sideX1));
  const sideH = P.starSize * u + (source.lines.length > 0 ? 18 * u + lineHeight(source) : 0);
  const summaryH = Math.max(cap(total), sideH);
  const titleH = lineHeight(title) > 0 ? lineHeight(title) + P.titleGap * u : 0;
  const rowsH = c.rows.length * P.rowH * u;
  const contentH = titleH + summaryH + (rowsH > 0 ? 2 * P.ruleGap * u - 16 * u + rowsH : 0);
  const H = contentH + 2 * P.padY * u;
  const top = centre.y - contentH / 2;
  const pieces: Piece[] = [];

  pieces.push(card(c, { z: DIST_Z.card, centre, width: W, height: H, radius: P.radius * u }));
  pieces.push(...textLine(c, title, { id: "title", z: DIST_Z.text, x1: left, x2: right, align: "left", top, fill: c.ink, enter: introSpan(ph, 0.16, 0.46) }));
  const summaryTop = top + titleH;
  const summaryCy = summaryTop + summaryH / 2;
  if (total.lines.length > 0) {
    const baseline = summaryCy + cap(total) / 2;
    pieces.push(...totalCount(c, total, { id: "total", z: DIST_Z.text, x: left, anchor: "baseline-left", baseline, fill: c.ink, count: introSpan(ph, 0.24, 0.74), track: moveTrack({ x: left, y: baseline }, { move: rise(18 * u), beat: introSpan(ph, 0.24, 0.5) }, c.exit) }));
  }
  const sideTop = summaryCy - sideH / 2;
  pieces.push(...starRow(c, { id: "star", z: DIST_Z.text, x1: sideX1, cy: sideTop + (P.starSize * u) / 2, size: P.starSize, gap: P.starGap, value: c.total, empty: neutralTrack(c.panel, c.ink, 0.13), at: (index) => 0.3 + 0.05 * index }));
  pieces.push(...textLine(c, source, { id: "source", z: DIST_Z.text, x1: sideX1, x2: right, align: "left", top: sideTop + P.starSize * u + 18 * u, fill: c.muted, enter: introSpan(ph, 0.46, 0.74) }));

  if (rowsH > 0) {
    const ruleY = summaryTop + summaryH + P.ruleGap * u;
    pieces.push(divider(c, { id: "rule", z: DIST_Z.track, x1: left, x2: right, y: ruleY, enter: introSpan(ph, 0.34, 0.62) }));
    const rowsTop = ruleY + P.ruleGap * u - 16 * u;
    const trackX1 = left + P.labelCol * u;
    const trackX2 = right - P.readCol * u;
    const trackW = trackX2 - trackX1;
    const t = P.track * u;
    const labels = siblingLines(c, c.rows.map((row) => ({ text: row.label, maxWidth: P.labelCol * u - 20 * u })), c.body, P.labelSize, 0.66);
    c.rows.forEach((row, index) => {
      const cy = rowsTop + (index + 0.5) * P.rowH * u;
      const a = 0.42 + 0.1 * index;
      const label = labels[index]!;
      pieces.push(...textLine(c, label, { id: `row${index}:label`, z: DIST_Z.text, x1: left, x2: trackX1, align: "left", top: cy - cap(label) / 2, fill: c.ink, enter: introSpan(ph, a, a + 0.24) }));
      const bar = roundedRectPath(trackX1, cy - t / 2, trackW, t, t / 2);
      const pad = 2 * u;
      pieces.push({ id: `row${index}:track`, kind: "shape", z: DIST_Z.track, fromMs: ph.fromMs, toMs: end(c.exit.beat), track: { x: [[ph.fromMs, 0]], y: [[ph.fromMs, 0]] }, clip: wipeClip({ x1: trackX1 - pad, y1: cy - t, x2: trackX2 + pad, y2: cy + t }, "left", introSpan(ph, a, a + 0.22), c.exit.beat, "out"), path: bar, fill: { colour: neutralTrack(c.panel, c.ink, 0.1) } });
      // The fill is the whole rounded track, clipped at the score's exact end: true length, never a minimum.
      if (row.value !== null && row.value > 0) {
        const reach = trackX1 + (trackW * row.value) / RATING_MAX;
        const grow = introSpan(ph, a + 0.12, Math.min(1, a + 0.4));
        pieces.push({
          id: `row${index}:fill`,
          kind: "shape",
          z: DIST_Z.fill,
          fromMs: grow.startMs,
          toMs: end(c.exit.beat),
          track: { x: [[grow.startMs, 0]], y: [[grow.startMs, 0]] },
          clip: { x1: [[grow.startMs, trackX1 - pad]], y1: [[grow.startMs, cy - t]], x2: [[grow.startMs, trackX1 - pad], [end(grow), reach, "outQuint"], [c.exit.beat.startMs, reach], [end(c.exit.beat), trackX1 - pad, "in"]], y2: [[grow.startMs, cy + t]] },
          path: bar,
          fill: { colour: c.accent },
        });
      }
      const read = line(c, row.readout, c.title, P.readSize, P.readCol * u - 8 * u);
      pieces.push(...textLine(c, read, { id: `row${index}:score`, z: DIST_Z.text, x1: trackX2, x2: right, align: "right", top: cy - cap(read) / 2, fill: c.ink, enter: introSpan(ph, a + 0.16, Math.min(1, a + 0.4)) }));
    });
  }
  return finish(c, pieces);
}

// ─── rating-detail-review-criterion-lanes ──────────────────────────────────

const LANE = { width: 820, headPadX: 44, headPadY: 34, headRadius: 34, titleSize: 40, sourceSize: 26, totalSize: 76, headGap: 18, laneH: 88, laneGap: 14, laneRadius: 44, lanePadX: 40, labelSize: 30, starSize: 34, starGap: 6, readSize: 32 } as const;
const LANE_Z = { plate: 0, text: 1 } as const;

function reviewCriterionLanes(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const P = LANE;
  const W = P.width * u;
  const onAccent = contrastText(c.accent);
  const total = line(c, c.totalReadout, c.title, P.totalSize, 220 * u);
  const iconSize = 52 * u;
  const totalW = total.lines.length > 0 ? total.width + 12 * u + iconSize : iconSize;
  const textW = W - 2 * P.headPadX * u - totalW - 30 * u;
  const title = line(c, c.titleText, c.title, P.titleSize, textW);
  const source = line(c, c.source, c.body, P.sourceSize, textW);
  const textH = lineHeight(title) + (title.lines.length > 0 && source.lines.length > 0 ? 10 * u : 0) + lineHeight(source);
  const headH = Math.max(textH, cap(total), iconSize) + 2 * P.headPadY * u;
  const lanesH = c.rows.length * P.laneH * u + Math.max(0, c.rows.length - 1) * P.laneGap * u;
  const H = headH + (lanesH > 0 ? P.headGap * u + lanesH : 0);
  const top = centre.y - H / 2;
  const left = centre.x - W / 2;
  const right = centre.x + W / 2;
  const headCentre = { x: centre.x, y: top + headH / 2 };
  const pieces: Piece[] = [];

  pieces.push(card(c, { id: "head", z: LANE_Z.plate, centre: headCentre, width: W, height: headH, radius: P.headRadius * u, fill: c.accent, shadow: false, enter: introSpan(ph, 0, 0.4), leave: outroSpan(ph, 0.55, 1) }));
  const headExit = { ...c.exit, beat: outroSpan(ph, 0, 0.4) };
  const textTop = headCentre.y - textH / 2;
  const tx1 = left + P.headPadX * u;
  pieces.push(...textLine(c, title, { id: "title", z: LANE_Z.text, x1: tx1, x2: tx1 + textW, align: "left", top: textTop, fill: onAccent, enter: introSpan(ph, 0.14, 0.34), exit: { ...headExit, beat: outroSpan(ph, 0.2, 0.4) } }));
  pieces.push(...textLine(c, source, { id: "source", z: LANE_Z.text, x1: tx1, x2: tx1 + textW, align: "left", top: textTop + lineHeight(title) + (title.lines.length > 0 ? 10 * u : 0), fill: mixColour(onAccent, c.accent, 0.3), enter: introSpan(ph, 0.34, 0.54), exit: { ...headExit, beat: outroSpan(ph, 0, 0.2) } }));
  // The total sits at the header's end after a star glyph.
  const tx2 = right - P.headPadX * u;
  if (total.lines.length > 0) {
    const baseline = headCentre.y + cap(total) / 2;
    const x = tx2 - total.width;
    pieces.push(...totalCount(c, total, { id: "total", z: LANE_Z.text, x, anchor: "baseline-left", baseline, fill: onAccent, count: introSpan(ph, 0.2, 0.62), track: moveTrack({ x, y: baseline }, { move: rise(14 * u), beat: introSpan(ph, 0.2, 0.44) }, headExit) }));
  }
  const glyphCentre = { x: tx2 - totalW + iconSize / 2, y: headCentre.y };
  pieces.push({ id: "head:star", kind: "shape", z: LANE_Z.text, fromMs: ph.fromMs, toMs: ph.toMs, track: moveTrack(glyphCentre, { move: popOpaque(0), beat: introSpan(ph, 0.24, 0.5) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0, 0.4) }), path: icon("star", iconSize).body, fill: { colour: c.star } });

  const laneLayout = c.rows.map((row) => {
    const read = line(c, row.readout, c.title, P.readSize, 80 * u);
    const readW = row.readout === "" ? 0 : Math.max(read.width, 54 * u);
    const starsW = (5 * P.starSize + 4 * P.starGap) * u;
    const lx1 = left + P.lanePadX * u;
    const starsX2 = right - P.lanePadX * u - (readW > 0 ? readW + 18 * u : 0);
    return { read, starsW, starsX2, labelW: starsX2 - starsW - 24 * u - lx1 };
  });
  const laneLabels = siblingLines(c, c.rows.map((row, index) => ({ text: row.label, maxWidth: laneLayout[index]!.labelW })), c.bodyBold, P.labelSize);
  c.rows.forEach((row, index) => {
    const ly = top + headH + P.headGap * u + index * (P.laneH + P.laneGap) * u;
    const laneCentre = { x: centre.x, y: ly + (P.laneH * u) / 2 };
    const side = index % 2 === 0 ? -1 : 1;
    const a = 0.2 + 0.1 * index;
    const laneIn = introSpan(ph, a, a + 0.34);
    const laneOut = outroSpan(ph, 0.36 + 0.08 * (c.rows.length - 1 - index), 0.7 + 0.08 * (c.rows.length - 1 - index));
    pieces.push(panel({ id: `lane${index}`, z: LANE_Z.plate, fromMs: ph.fromMs, toMs: ph.toMs, width: W, height: P.laneH * u, radius: P.laneRadius * u, fill: c.panel, track: moveTrack(laneCentre, { move: { ...slide(side * 50 * u, 0), fadeShare: 0.45 }, beat: laneIn }, { move: combine(slide(-side * 50 * u, 0), fade()), beat: laneOut }) }));
    const exit = { ...c.exit, beat: outroSpan(ph, 0, 0.36) };
    const cy = laneCentre.y;
    const lx1 = left + P.lanePadX * u;
    const lx2 = right - P.lanePadX * u;
    const { read, starsW, starsX2 } = laneLayout[index]!;
    const label = laneLabels[index]!;
    const b = a + 0.2;
    pieces.push(...textLine(c, label, { id: `lane${index}:label`, z: LANE_Z.text, x1: lx1, x2: lx2, align: "left", top: cy - cap(label) / 2, fill: c.ink, enter: introSpan(ph, b, b + 0.2), exit }));
    pieces.push(...starRow(c, { id: `lane${index}:star`, z: LANE_Z.text, x1: starsX2 - starsW, cy, size: P.starSize, gap: P.starGap, value: row.value, empty: neutralTrack(c.panel, c.ink, 0.13), at: (i) => b + 0.03 * i, exit }));
    pieces.push(...textLine(c, read, { id: `lane${index}:score`, z: LANE_Z.text, x1: lx1, x2: lx2, align: "right", top: cy - cap(read) / 2, fill: c.ink, enter: introSpan(ph, b + 0.12, Math.min(1, b + 0.34)), exit }));
  });
  return finish(c, pieces);
}

// ─── rating-detail-trust-star-tiles ────────────────────────────────────────

const TRUST = { width: 780, padX: 50, padY: 50, radius: 38, tile: 108, tileGap: 14, tileRadius: 18, star: 66, totalSize: 76, titleSize: 34, rowGap: 30, sourceSize: 26, sourceGap: 14, ruleGap: 30, colRead: 44, colLabel: 24, colGap: 10 } as const;
const TRUST_Z = { card: 0, tile: 1, tileFill: 2, star: 3, text: 3 } as const;

function trustStarTiles(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const P = TRUST;
  const W = P.width * u;
  const inner = W - 2 * P.padX * u;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const tile = P.tile * u;
  const tilesW = 5 * tile + 4 * P.tileGap * u;
  const total = line(c, c.totalReadout, c.title, P.totalSize, 240 * u);
  const titleMax = inner - (total.lines.length > 0 ? total.width + 44 * u : 0);
  const title = line(c, c.titleText, c.bodyBold, P.titleSize, titleMax, 0.7);
  const source = line(c, c.source, c.body, P.sourceSize, inner);
  const summaryH = Math.max(cap(total), cap(title));
  const hasSummary = summaryH > 0;
  const colW = c.rows.length > 0 ? inner / c.rows.length : 0;
  const colLabels = siblingLines(c, c.rows.map((row) => ({ text: row.label, maxWidth: colW - 24 * u })), c.body, P.colLabel);
  const cols = c.rows.map((row, index) => ({ read: line(c, row.readout, c.title, P.colRead, colW - 24 * u), label: colLabels[index]! }));
  // Every label sits under the same score row, also under a blank score.
  const readRow = Math.max(0, ...cols.map((col) => cap(col.read)));
  const readRowH = readRow > 0 ? readRow + P.colGap * u : 0;
  const colH = readRowH + Math.max(0, ...cols.map((col) => lineHeight(col.label)));
  let contentH = tile;
  if (hasSummary) contentH += P.rowGap * u + summaryH;
  if (source.lines.length > 0) contentH += (hasSummary ? P.sourceGap * u : P.rowGap * u) + lineHeight(source);
  if (cols.length > 0) contentH += 2 * P.ruleGap * u + colH;
  const H = contentH + 2 * P.padY * u;
  const top = centre.y - contentH / 2;
  const pieces: Piece[] = [];

  pieces.push(card(c, { z: TRUST_Z.card, centre, width: W, height: H, radius: P.radius * u, enter: introSpan(ph, 0, 0.42) }));
  // Tiles flip flat (horizontal scale from edge-on) one after another, then close again in the outro.
  const filled = (index: number) => Math.min(1, Math.max(0, (c.total ?? 0) - index));
  const empty = neutralTrack(c.panel, c.ink, 0.12);
  for (let index = 0; index < 5; index++) {
    const centreAt = { x: centre.x - tilesW / 2 + tile / 2 + index * (tile + P.tileGap * u), y: top + tile / 2 };
    const open = introSpan(ph, 0.16 + 0.07 * index, 0.42 + 0.07 * index);
    const close = outroSpan(ph, 0.3 + 0.06 * index, 0.5 + 0.06 * index);
    const track: Track = { x: [[ph.fromMs, centreAt.x]], y: [[ph.fromMs, centreAt.y]], sx: [[open.startMs, 0], [end(open), 1, "outBack"], [close.startMs, 1], [end(close), 0, "in"]] };
    const fraction = filled(index);
    const tilePath = roundedRectPath(-tile / 2, -tile / 2, tile, tile, P.tileRadius * u);
    pieces.push({ id: `tile${index}`, kind: "shape", z: TRUST_Z.tile, fromMs: open.startMs, toMs: end(close), track, path: tilePath, fill: { colour: fraction >= 1 ? c.accent : empty } });
    if (fraction > 0 && fraction < 1) {
      // The partial tile fills through a clip from its reading start once it lies flat.
      const fill = introSpan(ph, 0.5 + 0.07 * index, Math.min(1, 0.76 + 0.07 * index));
      const box = { x1: centreAt.x - tile / 2 - 2 * u, y1: centreAt.y - tile / 2 - 2 * u, x2: centreAt.x - tile / 2 + tile * fraction, y2: centreAt.y + tile / 2 + 2 * u };
      pieces.push({ id: `tile${index}:fill`, kind: "shape", z: TRUST_Z.tileFill, fromMs: fill.startMs, toMs: end(close), track, clip: wipeClip(box, "left", fill, null, "out"), path: tilePath, fill: { colour: c.accent } });
    }
    pieces.push({ id: `tile${index}:star`, kind: "shape", z: TRUST_Z.star, fromMs: open.startMs, toMs: end(close), track, path: icon("star", P.star * u).body, fill: { colour: c.panel } });
  }

  // The summary row leaves after the source line under it (their extents can meet).
  const late = { ...c.exit, beat: outroSpan(ph, 0.22, 0.45) };
  let y = top + tile;
  if (hasSummary) {
    y += P.rowGap * u;
    // Room for both lines' extents (stacking.ts) between the total and the title.
    const gap = total.lines.length > 0 && title.lines.length > 0 ? 44 * u : 0;
    const rowW = total.width + gap + title.width;
    const x1 = centre.x - rowW / 2;
    const baseline = y + summaryH;
    if (total.lines.length > 0) {
      pieces.push(...totalCount(c, total, { id: "total", z: TRUST_Z.text, x: x1, anchor: "baseline-left", baseline, fill: c.ink, count: introSpan(ph, 0.42, 0.86), track: moveTrack({ x: x1, y: baseline }, { move: rise(16 * u), beat: introSpan(ph, 0.42, 0.66) }, late) }));
    }
    pieces.push(...textLine(c, title, { id: "title", z: TRUST_Z.text, x1: x1 + total.width + gap, x2: right, align: "left", top: baseline - cap(title), fill: c.ink, enter: introSpan(ph, 0.5, 0.76), exit: late }));
    y = baseline;
  }
  if (source.lines.length > 0) {
    y += (hasSummary ? P.sourceGap * u + 0.24 * cap(source) : P.rowGap * u);
    pieces.push(...textLine(c, source, { id: "source", z: TRUST_Z.text, x1: left, x2: right, align: "center", top: y, fill: c.muted, enter: introSpan(ph, 0.76, 0.96), exit: { ...c.exit, beat: outroSpan(ph, 0, 0.22) } }));
    y += lineHeight(source);
  }
  if (cols.length > 0) {
    pieces.push(divider(c, { id: "rule", z: TRUST_Z.tile, x1: left, x2: right, y: y + P.ruleGap * u, enter: introSpan(ph, 0.5, 0.76) }));
    const colTop = y + 2 * P.ruleGap * u;
    cols.forEach((col, index) => {
      const x1 = left + index * colW;
      // Score then label, in turn on the way in and out (stacked lines' extents can meet).
      const a = 0.6 + 0.05 * index;
      pieces.push(...textLine(c, col.read, { id: `col${index}:score`, z: TRUST_Z.text, x1, x2: x1 + colW, align: "center", top: colTop + readRow - cap(col.read), fill: c.ink, enter: introSpan(ph, a, a + 0.13), exit: { ...c.exit, beat: outroSpan(ph, 0.22, 0.45) } }));
      const labelTop = colTop + readRowH;
      pieces.push(...textLine(c, col.label, { id: `col${index}:label`, z: TRUST_Z.text, x1, x2: x1 + colW, align: "center", top: labelTop, fill: c.muted, enter: introSpan(ph, a + 0.13, a + 0.26), exit: { ...c.exit, beat: outroSpan(ph, 0, 0.22) } }));
    });
    // A small star in the Comparison colour marks each criterion score.
    const markSize = 22 * u;
    cols.forEach((col, index) => {
      if (col.read.lines.length === 0) return;
      const x1 = left + index * colW;
      const at = { x: x1 + colW / 2 + col.read.width / 2 + 8 * u + markSize / 2, y: colTop + cap(col.read) / 2 };
      const a = 0.62 + 0.05 * index;
      pieces.push({ id: `col${index}:star`, kind: "shape", z: TRUST_Z.text, fromMs: ph.fromMs, toMs: ph.toMs, track: moveTrack(at, { move: popOpaque(0), beat: introSpan(ph, a, Math.min(1, a + 0.22)) }, { move: shrinkOpaque(), beat: c.exit.beat }), path: icon("star", markSize).body, fill: { colour: c.star } });
    });
  }
  return finish(c, pieces);
}

// ─── rating-detail-rating-laurel-strip ─────────────────────────────────────

const LAUREL = { badge: 104, ring: 14, arc: 172, starSize: 46, totalSize: 82, ribbonW: 58, ribbonL: 140, ribbonNotch: 20, ribbonTilt: 20, cardW: 700, cardGap: 96, padX: 46, padY: 40, radius: 34, titleSize: 36, titleGap: 18, rowH: 60, labelSize: 30, readSize: 32, mark: 26, sourceSize: 26, sourceGap: 20 } as const;
const LAUREL_Z = { ribbon: 0, card: 1, text: 2, badge: 4, badgeText: 5, star: 6 } as const;

function ratingLaurelStrip(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const P = LAUREL;
  const R = P.badge * u;
  const cardW = P.cardW * u;
  const inner = cardW - 2 * P.padX * u;
  const title = line(c, c.titleText, c.title, P.titleSize, inner);
  const source = line(c, c.source, c.body, P.sourceSize, inner);
  const rowsH = c.rows.length * P.rowH * u;
  const titleH = lineHeight(title) > 0 ? lineHeight(title) + (rowsH > 0 ? P.titleGap * u : 0) : 0;
  const sourceH = lineHeight(source) > 0 ? lineHeight(source) + (rowsH > 0 || titleH > 0 ? P.sourceGap * u : 0) : 0;
  const cardContent = titleH + rowsH + sourceH;
  const hasCard = cardContent > 0;
  const cardH = cardContent + 2 * P.padY * u;
  const arcTop = P.arc * u + (P.starSize * u) / 2;
  const totalH = arcTop + R + (hasCard ? P.cardGap * u + cardH : P.ribbonL * u * 0.7);
  const badgeCentre = { x: centre.x, y: centre.y - totalH / 2 + arcTop };
  const cardTop = badgeCentre.y + R + P.cardGap * u;
  const cardCentre = { x: centre.x, y: cardTop + cardH / 2 };
  const pieces: Piece[] = [];

  // Ribbon tails drop from behind the medal and tuck behind the card's top edge.
  const ribbonColour = mixColour(c.accent, c.ink, 0.32);
  for (const side of [-1, 1]) {
    const anchor = { x: badgeCentre.x + side * R * 0.32, y: badgeCentre.y + R * 0.5 };
    const drop = introSpan(ph, 0.34, 0.62);
    const lift = outroSpan(ph, 0.42, 0.72);
    pieces.push({
      id: `ribbon${side < 0 ? 0 : 1}`,
      kind: "shape",
      z: LAUREL_Z.ribbon,
      fromMs: drop.startMs,
      toMs: end(lift),
      track: { x: [[ph.fromMs, anchor.x]], y: [[ph.fromMs, anchor.y]], rz: [[ph.fromMs, -side * P.ribbonTilt]], sy: [[drop.startMs, 0], [end(drop), 1, "outBack"], [lift.startMs, 1], [end(lift), 0, "in"]] },
      path: ribbonTailPath(P.ribbonW * u, (hasCard ? P.ribbonL : P.ribbonL * 0.7) * u, P.ribbonNotch * u),
      fill: { colour: ribbonColour },
    });
  }

  if (hasCard) {
    pieces.push(card(c, { z: LAUREL_Z.card, centre: cardCentre, width: cardW, height: cardH, radius: P.radius * u, enter: introSpan(ph, 0.26, 0.6), leave: outroSpan(ph, 0.4, 0.76) }));
    const left = centre.x - inner / 2;
    const right = centre.x + inner / 2;
    let y = cardTop + P.padY * u;
    pieces.push(...textLine(c, title, { id: "title", z: LAUREL_Z.text, x1: left, x2: right, align: "center", top: y, fill: c.ink, enter: introSpan(ph, 0.42, 0.7), exit: { ...c.exit, beat: outroSpan(ph, 0, 0.38) } }));
    y += titleH;
    const exit = { ...c.exit, beat: outroSpan(ph, 0, 0.38) };
    const markW = P.mark * u;
    const rowLayout = c.rows.map((row) => {
      const read = line(c, row.readout, c.title, P.readSize, 90 * u);
      const markX = right - (read.lines.length > 0 ? read.width + 12 * u : 0) - markW / 2;
      return { read, markX, labelW: markX - markW / 2 - 20 * u - left };
    });
    const rowLabels = siblingLines(c, c.rows.map((row, index) => ({ text: row.label, maxWidth: rowLayout[index]!.labelW })), c.body, P.labelSize);
    c.rows.forEach((row, index) => {
      const cy = y + (index + 0.5) * P.rowH * u;
      const a = 0.5 + 0.08 * index;
      if (index > 0) pieces.push(divider(c, { id: `rule${index}`, z: LAUREL_Z.text, x1: left, x2: right, y: cy - (P.rowH * u) / 2, enter: introSpan(ph, a - 0.04, a + 0.16), leave: exit.beat }));
      const { read, markX } = rowLayout[index]!;
      const readX2 = right;
      const label = rowLabels[index]!;
      pieces.push(...textLine(c, label, { id: `row${index}:label`, z: LAUREL_Z.text, x1: left, x2: right, align: "left", top: cy - cap(label) / 2, fill: c.ink, enter: introSpan(ph, a, a + 0.22), exit }));
      if (row.value !== null) {
        // One star per row, filled to the row's score through a clip (a compact rating mark).
        const markCentre = { x: markX, y: cy };
        pieces.push(...starsAt(c, { id: `row${index}:star`, z: LAUREL_Z.text, centres: [markCentre], size: P.mark, value: row.value / RATING_MAX, empty: neutralTrack(c.panel, c.ink, 0.13), at: () => a + 0.04, exit }));
      }
      pieces.push(...textLine(c, read, { id: `row${index}:score`, z: LAUREL_Z.text, x1: left, x2: readX2, align: "right", top: cy - cap(read) / 2, fill: c.ink, enter: introSpan(ph, a + 0.06, Math.min(1, a + 0.28)), exit }));
    });
    y += rowsH;
    if (sourceH > 0) pieces.push(...textLine(c, source, { id: "source", z: LAUREL_Z.text, x1: left, x2: right, align: "center", top: y + sourceH - lineHeight(source), fill: c.muted, enter: introSpan(ph, 0.66, 0.94), exit }));
  }

  // The medal pops opaque; its readout counts inside it on the same geometry.
  const badgeTrack = moveTrack(badgeCentre, { move: popOpaque(0), beat: introSpan(ph, 0, 0.36) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.56, 0.92) });
  const onAccent = contrastText(c.accent);
  pieces.push({ id: "badge", kind: "shape", z: LAUREL_Z.badge, fromMs: ph.fromMs, toMs: ph.toMs, track: badgeTrack, path: ellipsePath(0, 0, R), fill: { colour: c.accent } });
  pieces.push({ id: "badge:ring", kind: "shape", z: LAUREL_Z.badgeText, fromMs: ph.fromMs, toMs: ph.toMs, track: badgeTrack, path: ellipsePath(0, 0, R - P.ring * u), stroke: { widthPx: 3 * u, colour: mixColour(c.accent, onAccent, 0.45) } });
  const total = line(c, c.totalReadout, c.title, P.totalSize, 2 * R - 60 * u);
  if (total.lines.length > 0) {
    const baseline = badgeCentre.y + cap(total) / 2;
    pieces.push(...totalCount(c, total, { id: "total", z: LAUREL_Z.badgeText, x: badgeCentre.x, anchor: "baseline-center", baseline, fill: onAccent, count: introSpan(ph, 0.18, 0.66), track: badgeTrack, origin: originFor(badgeCentre, { x: badgeCentre.x, y: baseline }) }));
  } else {
    pieces.push({ id: "badge:star", kind: "shape", z: LAUREL_Z.badgeText, fromMs: ph.fromMs, toMs: ph.toMs, track: badgeTrack, path: icon("star", R * 1.1).body, fill: { colour: onAccent } });
  }

  // Five stars on an arc above the medal open from the middle outwards and fold back in.
  const angles = [-150, -120, -90, -60, -30];
  const centres = angles.map((deg) => ({ x: badgeCentre.x + P.arc * u * Math.cos((deg * Math.PI) / 180), y: badgeCentre.y + P.arc * u * Math.sin((deg * Math.PI) / 180) }));
  const order = [2, 1, 0, 1, 2];
  pieces.push(...starsAt(c, {
    id: "arc",
    z: LAUREL_Z.star,
    centres,
    size: P.starSize,
    value: c.total,
    empty: mixColour(c.panel, c.ink, 0.22),
    at: (rank) => 0.22 + 0.1 * rank,
    order,
    opaque: true,
    exit: { ...c.exit, beat: outroSpan(ph, 0.3, 0.62) },
  }));
  return finish(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "rating-detail-two-score-glass-panel": twoScoreGlassPanel,
  "rating-detail-rating-tile-overlap": ratingTileOverlap,
  "rating-detail-rating-distribution": ratingDistribution,
  "rating-detail-review-criterion-lanes": reviewCriterionLanes,
  "rating-detail-trust-star-tiles": trustStarTiles,
  "rating-detail-rating-laurel-strip": ratingLaurelStrip,
};

export const ratingDetailProgram: GraphicProgram = {
  family: "rating-detail",
  build: (input) => (VARIANTS[input.variant] ?? ratingDistribution)(input),
};
