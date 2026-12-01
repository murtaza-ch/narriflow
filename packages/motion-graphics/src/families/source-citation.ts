import type { Measure, PathCmd, Piece, Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  combine,
  contrastText,
  dotPath,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  growClip,
  introSpan,
  mixColour,
  moveTrack,
  mutedText,
  outroSpan,
  type Phases,
  phases,
  popOpaque,
  readableOn,
  rise,
  sequentialFades,
  shrink,
  shrinkOpaque,
  type TextBlock,
  textBlock,
  wholeWordBlock,
  wipeClip,
} from "../kit";
import { at, beatEnd, capOf, centreOn, fadeInTurn, filled, grouped, inkHeight, type Pt, rectAbout, shapePiece, still, textPieces } from "../kit/compose";

/**
 * source-citation: a claim with its publisher and date, for commentary and news clips (families-2.md §53).
 * `claim` is the main copy (title face, up to four lines), `publisher` and `date` the source, optional
 * `detail` a page, section or author. Authored evidence only: nothing says or marks it as checked.
 *
 * - `source-citation-footnote-card`: a card with the claim; a thin rule draws under it, a numbered footnote
 *   mark pops and the source line (publisher · date · detail) rises below the rule.
 * - `source-citation-headline-clip`: a clipped headline: the publisher as a bold masthead over a double
 *   rule, the claim as the headline, the date small top right and the detail as a byline; the card drops in
 *   and settles at a 2° tilt.
 * - `source-citation-source-chip`: the claim on a plain panel; an accent chip with a link glyph, the
 *   publisher and the date pops on the panel's lower-left edge; the detail sits under the claim.
 * - `source-citation-quote-rail`: an accent rail draws down the panel's left side beside the claim set in
 *   the body face; publisher and date beneath in small caps.
 *
 * Cards settle before copy fades onto them, one piece at a time; rules wipe and never fade; chips and
 * marks that cross an edge pop fully opaque. Layouts are drawn left to right, centred on the placement by
 * their rest box and reflected for right-to-left copy.
 */

export const SOURCE_CITATION_TIMING = { introMs: 800, outroMs: 300 } as const;

const CLAIM = { size: 44, min: 30, lines: 4, lineHeight: 1.16 } as const;

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: Measure;
  readonly ph: Phases;
  readonly centre: Pt;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly accentInk: string;
  readonly muted: string;
  readonly onAccent: string;
  readonly title: GraphicFace;
  readonly titleRegular: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly claim: string;
  readonly publisher: string;
  readonly date: string;
  readonly detail: string;
  readonly rtl: boolean;
  readonly language: string | null;
}

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const claim = fields.claim?.text ?? "";
  const publisher = fields.publisher?.text ?? "";
  const date = fields.date?.text ?? "";
  const detail = fields.detail?.text ?? "";
  const first = [claim, publisher, detail, date].find(filled) ?? "";
  const probe = textBlock({ text: first, font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  return {
    input,
    u: input.u,
    measure: input.measure,
    ph: phases(input.fromMs, input.toMs, SOURCE_CITATION_TIMING),
    centre: input.centerPx,
    panel: colours.panel!,
    ink: colours.text!,
    accent: colours.accent!,
    accentInk: readableOn(colours.accent!, colours.panel!),
    muted: mutedText(colours.text!, colours.panel!, 0.38),
    onAccent: contrastText(colours.accent!),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    titleRegular: graphicFace(input.fonts.title ?? "Inter Tight"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    claim,
    publisher,
    date,
    detail,
    rtl: probe.direction === "rtl",
    language: input.language,
  };
}

const finish = (c: Ctx, pieces: Piece[]): GraphicBuildResult => centreOn(pieces, { measure: c.measure, ph: c.ph, centre: c.centre, rtl: c.rtl });

const claimBlock = (c: Ctx, maxWidth: number, font = c.title, size: number = CLAIM.size): TextBlock =>
  wholeWordBlock({ text: c.claim, font, sizePx: size * c.u, minSizePx: CLAIM.min * c.u, maxWidth, maxLines: CLAIM.lines, lineHeight: CLAIM.lineHeight }, c.measure);

const oneLine = (c: Ctx, text: string, font: GraphicFace, size: number, maxWidth: number, minScale = 0.78, letterSpacingEm = 0): TextBlock =>
  textBlock({ text, font, sizePx: size * c.u, minSizePx: size * minScale * c.u, maxWidth, maxLines: 1, letterSpacingEm }, c.measure);

/** The source line: the filled slots of publisher, date and detail, joined by middle dots. */
const joined = (...parts: readonly string[]): string => parts.map((part) => part.trim()).filter((part) => part !== "").join(" · ");

/** A card fading and rising onto its rest over `enter`, shrinking away over `exit`. */
const cardTrack = (c: Ctx, centre: Pt, enter: Beat, exit: Beat): Track =>
  moveTrack(centre, { move: { ...combine(rise(26 * c.u), fadeScale(0.95)), fadeShare: 0.4 }, beat: enter }, { move: shrink(0.94), beat: exit });

/** Pieces popping about `pivot` fully opaque over `enter` and shrinking away over `exit`. */
function popGroup<T extends Piece>(pieces: readonly T[], pivot: Pt, enter: Beat, exit: Beat): T[] {
  return grouped(pieces, pivot, moveTrack(pivot, { move: popOpaque(0), beat: enter }, { move: shrinkOpaque(), beat: exit }));
}

// ─── source-citation-footnote-card ─────────────────────────────────────────

const NOTE = { text: 720, padX: 46, padY: 40, minW: 360, radius: 26, ruleGap: 24, rule: 3, sourceGap: 18, mark: 17, markGap: 14 } as const;
const NOTE_Z = { card: 0, rule: 1, text: 2, mark: 3 } as const;

function footnoteCard(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = NOTE;
  const pieces: Piece[] = [];
  const claim = claimBlock(c, P.text * u);
  const markW = 2 * P.mark * u + P.markGap * u;
  const source = wholeWordBlock({ text: joined(c.publisher, c.date, c.detail), font: c.body, sizePx: 27 * u, minSizePx: 23 * u, maxWidth: P.text * u - markW, maxLines: 2, lineHeight: 1.2 }, c.measure);
  const hasSource = source.lines.length > 0;
  const hasClaim = claim.lines.length > 0;
  const ruleBlock = hasClaim && hasSource ? P.ruleGap * u + P.rule * u + P.sourceGap * u : 0;
  const sourceRowH = hasSource ? Math.max(2 * P.mark * u, source.height) : 0;
  const contentW = Math.max(claim.width, hasSource ? markW + source.width : 0);
  const W = Math.max(P.minW * u, contentW + 2 * P.padX * u);
  const H = Math.max(120 * u, claim.height + ruleBlock + sourceRowH + 2 * P.padY * u);
  pieces.push(shapePiece(ph, { id: "card", z: NOTE_Z.card, path: rectAbout(W, H, P.radius * u), fill: c.panel, shadowU: u, track: cardTrack(c, { x: W / 2, y: H / 2 }, introSpan(ph, 0, 0.36), outroSpan(ph, 0.45, 0.95)) }));

  const x1 = P.padX * u;
  let y = (H - claim.height - ruleBlock - sourceRowH) / 2;
  pieces.push(...fadeInTurn(textPieces(ph, claim, { id: "claim", z: NOTE_Z.text, x1, x2: x1 + claim.width, top: y, fill: c.ink, language: c.language }), introSpan(ph, 0.24, 0.56), outroSpan(ph, 0.1, 0.4), 8 * u));
  y += claim.height;
  if (hasSource) {
    if (hasClaim) {
      const ruleY = y + P.ruleGap * u + (P.rule * u) / 2;
      const ruleW = W - 2 * P.padX * u;
      const box = { x1: x1 - u, y1: ruleY - 4 * u, x2: x1 + ruleW + u, y2: ruleY + 4 * u };
      pieces.push({ ...shapePiece(ph, { id: "rule", z: NOTE_Z.rule, path: rectAbout(ruleW, P.rule * u, (P.rule * u) / 2), fill: mixColour(c.panel, c.ink, 0.22), track: at(ph, x1 + ruleW / 2, ruleY) }), clip: growClip(box, "left", introSpan(ph, 0.5, 0.74), outroSpan(ph, 0.1, 0.45)) });
      y += ruleBlock;
    }
    const rowCy = y + sourceRowH / 2;
    // The mark sits beside the source's first line.
    const markAt = { x: x1 + P.mark * u, y: y + Math.max(P.mark * u, capOf(source) / 2) };
    const disc = shapePiece(ph, { id: "mark", z: NOTE_Z.mark, path: dotPath(P.mark * u), fill: c.accent, track: at(ph, markAt.x, markAt.y) });
    const one = oneLine(c, "1", c.title, 21, 3 * P.mark * u);
    const digit = textPieces(ph, one, { id: "mark:digit", z: NOTE_Z.mark + 1, x1: markAt.x - one.width / 2, x2: markAt.x + one.width / 2, top: markAt.y - capOf(one) / 2, fill: c.onAccent, align: "center", language: null });
    pieces.push(...popGroup([disc, ...digit], markAt, introSpan(ph, 0.62, 0.84), outroSpan(ph, 0, 0.3)));
    const sourcePieces = textPieces(ph, source, { id: "source", z: NOTE_Z.text, x1: x1 + markW, x2: x1 + markW + source.width, top: source.lines.length > 1 ? y : rowCy - inkHeight(source) / 2, fill: c.muted, language: c.language });
    pieces.push(...fadeInTurn(sourcePieces, introSpan(ph, 0.7, 1), outroSpan(ph, 0, 0.1), 12 * u));
  }
  return finish(c, pieces);
}

// ─── source-citation-headline-clip ─────────────────────────────────────────

const CLIP = { text: 700, padX: 44, padY: 36, minW: 380, radius: 10, mastGap: 12, rules: 16, claimGap: 22, bylineGap: 14, tilt: -2, enterTilt: -7, drop: 70 } as const;
const CLIP_Z = { card: 0, rule: 1, text: 2 } as const;

function headlineClip(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = CLIP;
  const pieces: Piece[] = [];
  const date = oneLine(c, c.date, c.body, 23, 240 * u);
  const mastMax = P.text * u - (date.lines.length > 0 ? date.width + 24 * u : 0);
  const masthead = oneLine(c, c.publisher.toUpperCase(), c.title, 30, mastMax, 0.66, 0.08);
  const claim = claimBlock(c, P.text * u, c.title, 46);
  const byline = oneLine(c, c.detail, c.body, 24, P.text * u);
  const hasMast = masthead.lines.length > 0 || date.lines.length > 0;
  const mastH = hasMast ? Math.max(masthead.height, date.height) : 0;
  const rulesH = hasMast ? P.mastGap * u + P.rules * u : 0;
  const claimGap = hasMast && claim.lines.length > 0 ? P.claimGap * u : 0;
  const bylineGap = byline.lines.length > 0 && (claim.lines.length > 0 || hasMast) ? P.bylineGap * u : 0;
  const contentW = Math.max(claim.width, masthead.width + (date.lines.length > 0 ? date.width + 24 * u : 0), byline.width);
  const W = Math.max(P.minW * u, contentW + 2 * P.padX * u);
  const contentH = mastH + rulesH + claimGap + claim.height + bylineGap + byline.height;
  const H = Math.max(140 * u, contentH + 2 * P.padY * u);
  const pivot = { x: W / 2, y: H / 2 };
  const enter = introSpan(ph, 0, 0.42);
  const exit = outroSpan(ph, 0.45, 0.95);
  const geometry: Track = {
    x: still(ph.fromMs, pivot.x),
    y: [[enter.startMs, pivot.y - P.drop * u], [beatEnd(enter), pivot.y, "outBack"], [exit.startMs, pivot.y], [beatEnd(exit), pivot.y + 16 * u, "in"]],
    rz: [[enter.startMs, P.enterTilt], [beatEnd(enter), P.tilt, "outBack"]],
  };
  const card = shapePiece(ph, { id: "card", z: CLIP_Z.card, path: rectAbout(W, H, P.radius * u), fill: c.panel, shadowU: u, track: at(ph, pivot.x, pivot.y) });
  pieces.push(...grouped([card], pivot, geometry, fadeFrames(introSpan(ph, 0, 0.16), outroSpan(ph, 0.5, 0.95))));

  const x1 = P.padX * u;
  const x2 = W - P.padX * u;
  let y = (H - contentH) / 2;
  const parts: Piece[][] = [];
  if (hasMast) {
    parts.push(textPieces(ph, masthead, { id: "publisher", z: CLIP_Z.text, x1, x2: x1 + masthead.width, top: y + mastH - masthead.height, fill: c.ink, language: c.language }));
    if (date.lines.length > 0) parts.push(textPieces(ph, date, { id: "date", z: CLIP_Z.text, x1: x2 - date.width, x2, top: y + mastH - date.height, fill: c.muted, language: c.language }));
    y += mastH + P.mastGap * u;
    // A newspaper double rule: thick over thin, in the accent.
    parts.push([
      shapePiece(ph, { id: "rule:thick", z: CLIP_Z.rule, path: rectAbout(x2 - x1, 5 * u, 0), fill: c.accent, track: at(ph, (x1 + x2) / 2, y + 2.5 * u) }),
      shapePiece(ph, { id: "rule:thin", z: CLIP_Z.rule, path: rectAbout(x2 - x1, 2 * u, 0), fill: c.accent, track: at(ph, (x1 + x2) / 2, y + 11 * u) }),
    ]);
    y += P.rules * u + claimGap;
  }
  parts.push(...claim.lines.map((_, index) => textPieces(ph, claim, { id: "claim", z: CLIP_Z.text, x1, x2: x1 + claim.width, top: y, fill: c.ink, language: c.language }).slice(index, index + 1)));
  y += claim.height + bylineGap;
  parts.push(textPieces(ph, byline, { id: "detail", z: CLIP_Z.text, x1, x2: x1 + byline.width, top: y, fill: c.muted, language: c.language }));
  const filledParts = parts.filter((part) => part.length > 0);
  const turns = sequentialFades(introSpan(ph, 0.44, 1), outroSpan(ph, 0, 0.45), filledParts.length);
  filledParts.forEach((part, index) => {
    pieces.push(...grouped(part, pivot, geometry, fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut)));
  });
  return finish(c, pieces);
}

// ─── source-citation-source-chip ───────────────────────────────────────────

const CHIP = { text: 720, padX: 44, padTop: 40, padBottom: 66, minW: 380, radius: 26, chipH: 56, chipX: 30, detailGap: 14, glyph: 26 } as const;
const CHIP_Z = { panel: 0, text: 1, chip: 3 } as const;

/** A link glyph `size` across centred on (0, 0): two rounded links overlapping along a 45° rising diagonal, to stroke. */
function linkGlyph(size: number): PathCmd[][] {
  const w = size * 0.62;
  const h = size * 0.38;
  const turn = (dx: number) => (x: number, y: number): [number, number] => {
    const k = Math.SQRT1_2;
    return [(x + dx) * k + y * k, -(x + dx) * k + y * k];
  };
  return [-size * 0.2, size * 0.2].map((dx) => mapPoints(rectAbout(w, h, h / 2), turn(dx)));
}

/** `path` with every point mapped by `f` (an affine map keeps curves exact). */
const mapPoints = (path: readonly PathCmd[], f: (x: number, y: number) => [number, number]): PathCmd[] =>
  path.map((cmd): PathCmd => (cmd[0] === "Z" ? cmd : cmd[0] === "C" ? ["C", ...f(cmd[1], cmd[2]), ...f(cmd[3], cmd[4]), ...f(cmd[5], cmd[6])] : [cmd[0], ...f(cmd[1], cmd[2])]));

function sourceChip(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = CHIP;
  const pieces: Piece[] = [];
  const claim = claimBlock(c, P.text * u);
  const detail = oneLine(c, c.detail, c.body, 25, P.text * u);
  const glyphW = P.glyph * u + 12 * u;
  const date = oneLine(c, c.date, c.body, 23, 220 * u);
  const dateW = date.lines.length > 0 ? date.width + 28 * u : 0;
  const publisher = oneLine(c, c.publisher, c.bodyBold, 25, P.text * u - 2 * 20 * u - glyphW - dateW, 0.72);
  const hasChip = publisher.lines.length > 0 || date.lines.length > 0;
  const gap = claim.lines.length > 0 && detail.lines.length > 0 ? P.detailGap * u : 0;
  const contentH = claim.height + gap + detail.height;
  const chipW = 2 * 20 * u + glyphW + publisher.width + dateW;
  const W = Math.max(P.minW * u, claim.width + 2 * P.padX * u, detail.width + 2 * P.padX * u, hasChip ? chipW + 2 * P.chipX * u : 0);
  const padBottom = (hasChip ? P.padBottom : P.padTop) * u;
  const H = Math.max(120 * u, contentH + P.padTop * u + padBottom);
  pieces.push(shapePiece(ph, { id: "panel", z: CHIP_Z.panel, path: rectAbout(W, H, P.radius * u), fill: c.panel, shadowU: u, track: cardTrack(c, { x: W / 2, y: H / 2 }, introSpan(ph, 0, 0.36), outroSpan(ph, 0.45, 0.95)) }));
  const x1 = P.padX * u;
  const top = P.padTop * u + (H - P.padTop * u - padBottom - contentH) / 2;
  const copy = [
    ...textPieces(ph, claim, { id: "claim", z: CHIP_Z.text, x1, x2: x1 + claim.width, top, fill: c.ink, language: c.language }),
    ...textPieces(ph, detail, { id: "detail", z: CHIP_Z.text, x1, x2: x1 + detail.width, top: top + claim.height + gap, fill: c.muted, language: c.language }),
  ];
  pieces.push(...fadeInTurn(copy, introSpan(ph, 0.26, 0.66), outroSpan(ph, 0.1, 0.45), 8 * u));

  if (hasChip) {
    // The chip straddles the panel's lower edge at the left, popping out of its own left end.
    const H2 = P.chipH * u;
    const cx1 = P.chipX * u;
    const cy = H;
    const parts: Piece[] = [shapePiece(ph, { id: "chip", z: CHIP_Z.chip, path: rectAbout(chipW, H2, H2 / 2), fill: c.accent, track: at(ph, cx1 + chipW / 2, cy) })];
    let x = cx1 + 20 * u;
    const glyphAt = { x: x + (P.glyph * u) / 2, y: cy };
    linkGlyph(P.glyph * u).forEach((path, index) => {
      parts.push(shapePiece(ph, { id: `chip:link${index + 1}`, z: CHIP_Z.chip + 1, path, stroke: { widthPx: 3.4 * u, colour: c.onAccent }, track: at(ph, glyphAt.x, glyphAt.y) }));
    });
    x += glyphW;
    parts.push(...textPieces(ph, publisher, { id: "publisher", z: CHIP_Z.chip + 1, x1: x, x2: x + publisher.width, top: cy - inkHeight(publisher) / 2, fill: c.onAccent, language: c.language }));
    x += publisher.width;
    if (date.lines.length > 0) {
      parts.push(shapePiece(ph, { id: "chip:divider", z: CHIP_Z.chip + 1, path: rectAbout(2 * u, 24 * u, u), fill: mixColour(c.onAccent, c.accent, 0.45), track: at(ph, x + 14 * u, cy) }));
      parts.push(...textPieces(ph, date, { id: "date", z: CHIP_Z.chip + 1, x1: x + 28 * u, x2: x + 28 * u + date.width, top: cy - inkHeight(date) / 2, fill: c.onAccent, language: c.language }));
    }
    const pivot = { x: cx1, y: cy };
    const geometry = moveTrack(pivot, { move: popOpaque(0), beat: introSpan(ph, 0.6, 0.9) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0, 0.4) });
    pieces.push(...grouped(parts, pivot, geometry));
  }
  return finish(c, pieces);
}

// ─── source-citation-quote-rail ────────────────────────────────────────────

const RAIL = { text: 680, padX: 40, padY: 38, minW: 360, radius: 24, rail: 8, railGap: 28, metaGap: 22 } as const;
const RAIL_Z = { panel: 0, rail: 1, text: 2 } as const;

function quoteRail(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = RAIL;
  const pieces: Piece[] = [];
  const claim = claimBlock(c, P.text * u, c.body, 42);
  // Publisher, then date · detail: one line when both fit at full size, else stacked (each on its own line).
  const natural = (text: string, font: GraphicFace) => oneLine(c, text, font, 23, 1e6, 1, 0.1).width;
  const restText = joined(c.date, c.detail).toUpperCase();
  const stacked = filled(c.publisher) && filled(restText) && natural(c.publisher.toUpperCase(), c.title) + 24 * u + natural(restText, c.body) > P.text * u;
  const publisher = oneLine(c, c.publisher.toUpperCase(), c.title, 23, stacked ? P.text * u : P.text * u * 0.62, 0.8, 0.1);
  const rest = oneLine(c, restText, c.body, 23, stacked ? P.text * u : P.text * u - publisher.width - 24 * u, 0.8, 0.1);
  const metaW = stacked ? Math.max(publisher.width, rest.width) : publisher.width + (publisher.lines.length > 0 && rest.lines.length > 0 ? 24 * u : 0) + rest.width;
  const metaH = stacked ? publisher.height + 8 * u + rest.height : Math.max(publisher.height, rest.height);
  const gap = claim.lines.length > 0 && metaW > 0 ? P.metaGap * u : 0;
  const contentH = claim.height + gap + metaH;
  const textX = P.padX * u + P.rail * u + P.railGap * u;
  const W = Math.max(P.minW * u, textX + Math.max(claim.width, metaW) + P.padX * u);
  const H = Math.max(120 * u, contentH + 2 * P.padY * u);
  pieces.push(shapePiece(ph, { id: "panel", z: RAIL_Z.panel, path: rectAbout(W, H, P.radius * u), fill: c.panel, shadowU: u, track: cardTrack(c, { x: W / 2, y: H / 2 }, introSpan(ph, 0, 0.34), outroSpan(ph, 0.45, 0.95)) }));
  const railH = H - 2 * (P.padY - 6) * u;
  const railX = P.padX * u + (P.rail * u) / 2;
  const railBox = { x1: railX - P.rail * u, y1: H / 2 - railH / 2 - 2 * u, x2: railX + P.rail * u, y2: H / 2 + railH / 2 + 2 * u };
  pieces.push({ ...shapePiece(ph, { id: "rail", z: RAIL_Z.rail, path: rectAbout(P.rail * u, railH, (P.rail * u) / 2), fill: c.accent, track: at(ph, railX, H / 2) }), clip: wipeClip(railBox, "top", introSpan(ph, 0.3, 0.6), outroSpan(ph, 0.15, 0.45), "out") });

  const top = (H - contentH) / 2;
  const copy = textPieces(ph, claim, { id: "claim", z: RAIL_Z.text, x1: textX, x2: textX + claim.width, top, fill: c.ink, language: c.language });
  const metaTop = top + claim.height + gap;
  const metaBase = metaTop + metaH;
  copy.push(...textPieces(ph, publisher, { id: "publisher", z: RAIL_Z.text, x1: textX, x2: textX + publisher.width, top: stacked ? metaTop : metaBase - publisher.height, fill: c.accentInk, language: c.language }));
  const restX = stacked ? textX : textX + publisher.width + (publisher.lines.length > 0 ? 24 * u : 0);
  copy.push(...textPieces(ph, rest, { id: "date", z: RAIL_Z.text, x1: restX, x2: restX + rest.width, top: metaBase - rest.height, fill: c.muted, language: c.language }));
  pieces.push(...fadeInTurn(copy, introSpan(ph, 0.4, 1), outroSpan(ph, 0, 0.4), 8 * u));
  return finish(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "source-citation-footnote-card": footnoteCard,
  "source-citation-headline-clip": headlineClip,
  "source-citation-source-chip": sourceChip,
  "source-citation-quote-rail": quoteRail,
};

export const sourceCitationProgram: GraphicProgram = {
  family: "source-citation",
  build: (input) => (VARIANTS[input.variant] ?? footnoteCard)(input),
};

