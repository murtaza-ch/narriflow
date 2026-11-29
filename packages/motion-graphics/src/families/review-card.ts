import { type Measure, type PathCmd, type Piece, roundedRectPath, type ShapePiece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  avatar,
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  fade,
  fadeScale,
  type GraphicFace,
  graphicFace,
  introSpan,
  layeredTracks,
  lineAnchor,
  type Move,
  mixColour,
  moveTrack,
  mutedText,
  neutralTrack,
  originFor,
  outroSpan,
  panelPath,
  type Phases,
  phases,
  pop,
  popOpaque,
  ratingReadout,
  ratingValue,
  restBox,
  rise,
  shrink,
  shrinkOpaque,
  sink,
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
 * review-card: a single attributed review with stars, role and a short quote (families.md §12).
 *
 * - `testimonial-card-classic` (OpusClip's Testimonial card): a wide slab; stars above the quote,
 *   an avatar-led author footer; the quote arrives in two line groups.
 * - `google-review-classic` (OpusClip's Google review): a speech panel hanging below a round Google
 *   badge; author row, stars, then the quote.
 * - `testimonial-quote-classic` (OpusClip's Testimonial quote): a tall card with a thick grey frame;
 *   the author at the top, the quote in the centre, a broad rating strip at the base.
 * - `glass-testimonial-classic` (OpusClip's Glass testimonial): one flat translucent panel with a
 *   thin outline that expands before the quote fades in; quote and author zones kept apart.
 * - `review-card-circle-speech-review`: a detached avatar disc above a round-ended speech panel whose
 *   tail and content open from the disc's lower edge.
 *
 * Every variant draws the avatar (initials disc until ticket 10 draws uploads), name, role, quote and
 * a five-star rating with its readout. The rating is clamped to 0..5 with a partial last star; a blank
 * rating hides the row. The avatar sits at the top of the z order (image slots are topmost) and never
 * under text. Right-to-left text mirrors start-aligned layouts. Content leaves before its panel, so no
 * two translucent pieces stack.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

/** Gold reads as "rating" on any panel; the accent stays free for the avatar and decoration. */
const STAR_GOLD = "#F5B400";
const GOOGLE_BLUE = "#4285F4";
const TIMING = { introMs: 640, outroMs: 300 } as const;
const Z = { panel: 0, badge: 1, rule: 2, stars: 3, text: 6, mark: 6, badgeMark: 2, avatar: 20 } as const;
const NAME_ROLE_GAP = 12;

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
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly name: string;
  readonly role: string;
  readonly quote: string;
  readonly rating: number | null;
  readonly readout: string;
  readonly rtl: boolean;
  readonly language: string | null;
  /** Content leaves over the first half of the outro. */
  readonly exit: Step;
}

function context(input: GraphicBuildInput): Ctx {
  const { u, colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const quote = fields.quote?.text ?? "";
  const name = fields.name?.text ?? "";
  const role = fields.role?.text ?? "";
  const probe = textBlock({ text: [quote, name, role].find((text) => text.trim() !== "") ?? "", font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  return {
    input,
    u,
    measure: input.measure,
    ph,
    centre: input.centerPx,
    panel: panelColour,
    ink,
    accent: colours.accent!,
    muted: mutedText(ink, panelColour, 0.42),
    title: graphicFace(input.fonts.title ?? "DM Serif Display"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    name,
    role,
    quote,
    rating: ratingValue(fields.rating),
    readout: ratingReadout(fields.rating),
    rtl: probe.direction === "rtl",
    language: input.language,
    exit: { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.5) },
  };
}

// ─── Shared parts ──────────────────────────────────────────────────────────

/** Lines of a block from `top`, each entering with `enter(index)`. */
function drawLines(c: Ctx, block: TextBlock, o: { id: string; x1: number; x2: number; top: number; align: TextAlign; fill: string; enter: (index: number) => Step; exit?: Step }): Piece[] {
  return block.lines.map((line, index) => {
    const at = lineAnchor(line, o.align, o.x1, o.x2);
    return blockTextPiece(block, {
      id: `${o.id}:${index}`,
      z: Z.text,
      fromMs: c.ph.fromMs,
      toMs: c.ph.toMs,
      text: line.text,
      fill: o.fill,
      anchor: at.anchor,
      track: moveTrack({ x: at.x, y: o.top + line.baseline }, o.enter(index), o.exit ?? c.exit),
      language: c.language,
    });
  });
}

/**
 * Lines of a block from `top`, each revealed by a clip wipe in its reading direction and wiped away
 * over `exit`, at full opacity throughout: text for a translucent plate (stacking.ts).
 */
function wipeLines(c: Ctx, block: TextBlock, o: { id: string; x1: number; x2: number; top: number; align: TextAlign; fill: string; enter: (index: number) => Beat; exit: Beat }): Piece[] {
  return block.lines.map((line, index) => {
    const at = lineAnchor(line, o.align, o.x1, o.x2);
    const lineX1 = at.anchor === "baseline-left" ? at.x : at.x - line.width / 2;
    const baseline = o.top + line.baseline;
    const box = { x1: lineX1 - 0.2 * block.sizePx, y1: baseline - 1.2 * block.sizePx, x2: lineX1 + line.width + 0.2 * block.sizePx, y2: baseline + 0.5 * block.sizePx };
    return {
      ...blockTextPiece(block, {
        id: `${o.id}:${index}`,
        z: Z.text,
        fromMs: c.ph.fromMs,
        toMs: o.exit.startMs + o.exit.durMs,
        text: line.text,
        fill: o.fill,
        anchor: at.anchor,
        track: { x: [[c.ph.fromMs, at.x]], y: [[c.ph.fromMs, baseline]] },
        language: c.language,
      }),
      clip: wipeClip(box, line.direction === "rtl" ? "right" : "left", o.enter(index), o.exit, "out"),
    };
  });
}

/**
 * The avatar disc (topmost), popping in over `enter` and leaving with `exit` (disc after its initials).
 * `opaque` pops and shrinks it by scale at full opacity instead: for a disc over a shadow or a
 * translucent plate, where a fading disc would stack translucency (stacking.ts).
 */
function drawAvatar(c: Ctx, at: Pt, diameter: number, enter: Beat, exit: Step = c.exit, opaque = false): Piece[] {
  const geometry = opaque ? moveTrack(at, { move: popOpaque(), beat: enter }, { move: shrinkOpaque(), beat: exit.beat }) : moveTrack(at, { move: pop(0.4), beat: enter }, exit);
  const fadeIn: Beat = { startMs: enter.startMs, durMs: enter.durMs * 0.7 };
  const { backing, foreground } = opaque ? { backing: geometry, foreground: geometry } : layeredTracks(geometry, fadeIn, exit.beat);
  return avatar({
    id: "avatar",
    z: Z.avatar,
    fromMs: c.ph.fromMs,
    toMs: c.ph.toMs,
    x: at.x,
    y: at.y,
    diameter,
    name: c.name,
    slot: "avatar",
    image: c.input.images.avatar ?? null,
    fill: c.accent,
    ink: contrastText(c.accent),
    font: c.bodyBold,
    track: backing,
    inkTrack: foreground,
    language: c.language,
  }, c.measure).pieces;
}

interface NameRole {
  readonly name: TextBlock;
  readonly role: TextBlock;
  readonly width: number;
  readonly height: number;
  /** Role's top, below the name. */
  readonly roleTop: number;
}

function nameRole(c: Ctx, maxWidth: number, nameSize: number, roleSize: number): NameRole {
  const name = textBlock({ text: c.name, font: c.bodyBold, sizePx: nameSize * c.u, minSizePx: nameSize * 0.78 * c.u, maxWidth }, c.measure);
  const role = textBlock({ text: c.role, font: c.body, sizePx: roleSize * c.u, minSizePx: roleSize * 0.82 * c.u, maxWidth }, c.measure);
  const hasName = name.lines.length > 0;
  const hasRole = role.lines.length > 0;
  const roleTop = hasName ? c.bodyBold.capHeight * name.sizePx + 0.24 * name.sizePx + NAME_ROLE_GAP * c.u : 0;
  const height = hasRole ? roleTop + role.height : name.height;
  return { name, role, width: Math.max(name.width, role.width), height, roleTop };
}

function drawNameRole(c: Ctx, nr: NameRole, o: { x1: number; x2: number; top: number; align: TextAlign; at: number }): Piece[] {
  const enter = (offset: number): Step => ({ move: rise(14 * c.u), beat: introSpan(c.ph, o.at + offset, o.at + offset + 0.36) });
  return [
    ...drawLines(c, nr.name, { id: "name", x1: o.x1, x2: o.x2, top: o.top, align: o.align, fill: c.ink, enter: () => enter(0) }),
    ...drawLines(c, nr.role, { id: "role", x1: o.x1, x2: o.x2, top: o.top + nr.roleTop, align: o.align, fill: c.muted, enter: () => enter(0.06) }),
  ];
}

interface RatingRow {
  readonly starSize: number;
  readonly gap: number;
  readonly starsWidth: number;
  readonly readout: TextBlock;
  readonly readoutGap: number;
  readonly width: number;
  readonly height: number;
}

function ratingRow(c: Ctx, starSize: number, readoutFace: GraphicFace, readoutSize: number): RatingRow | null {
  if (c.rating === null) return null;
  const size = starSize * c.u;
  const gap = starSize * 0.2 * c.u;
  const starsWidth = 5 * size + 4 * gap;
  const readout = textBlock({ text: c.readout, font: readoutFace, sizePx: readoutSize * c.u, minSizePx: readoutSize * 0.7 * c.u, maxWidth: 200 * c.u }, c.measure);
  const readoutGap = readout.lines.length > 0 ? starSize * 0.36 * c.u : 0;
  return { starSize: size, gap, starsWidth, readout, readoutGap, width: starsWidth + readoutGap + readout.width, height: size };
}

/**
 * The stars and readout, the row starting at `x1` (its left edge) with the stars centred on `cy`.
 * The empty stars pop in a run from `at`; each fill wipes in once its star has landed.
 */
function drawRating(c: Ctx, row: RatingRow, o: { x1: number; cy: number; at: number; readoutFill: string; opaque?: boolean }): Piece[] {
  const { ph, u } = c;
  const starsX1 = c.rtl ? o.x1 + row.readout.width + row.readoutGap : o.x1;
  const layout = starRowLayout(5, row.starSize, row.gap, starsX1, o.cy);
  const centres = c.rtl ? [...layout.centres].reverse() : layout.centres;
  const pieces: Piece[] = starRating({
    id: "star",
    z: Z.stars,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    centres,
    size: row.starSize,
    value: c.rating ?? 0,
    fill: STAR_GOLD,
    empty: neutralTrack(c.panel, c.ink, 0.13),
    fromRight: c.rtl,
    geometry: (index) => {
      const beat = introSpan(ph, o.at + 0.05 * index, o.at + 0.05 * index + 0.3);
      return o.opaque ? moveTrack(centres[index]!, { move: popOpaque(), beat }, { move: shrinkOpaque(), beat: c.exit.beat }) : moveTrack(centres[index]!, { move: pop(0.3), beat }, c.exit);
    },
    fadeIn: (index) => introSpan(ph, o.at + 0.05 * index, o.at + 0.05 * index + 0.12),
    fillBeat: (index) => introSpan(ph, o.at + 0.3 + 0.05 * index, o.at + 0.44 + 0.05 * index),
    fadeOut: c.exit.beat,
    opaque: o.opaque ?? false,
  });
  const line = row.readout.lines[0];
  if (line) {
    const x = c.rtl ? o.x1 : starsX1 + row.starsWidth + row.readoutGap;
    const cap = row.readout.font.capHeight * row.readout.sizePx;
    const baseline = o.cy + cap / 2;
    const beat = introSpan(ph, o.at + 0.22, o.at + 0.56);
    pieces.push(blockTextPiece(row.readout, {
      id: "readout",
      z: Z.text,
      fromMs: ph.fromMs,
      toMs: ph.toMs,
      text: line.text,
      fill: o.readoutFill,
      anchor: "baseline-left",
      // An opaque readout pops about its own centre: the pivot sits mid-text, the anchor stays at (x, baseline).
      track: o.opaque ? moveTrack({ x: x + line.width / 2, y: baseline - cap / 2 }, { move: popOpaque(), beat }, { move: shrinkOpaque(), beat: c.exit.beat }) : moveTrack({ x, y: baseline }, { move: rise(10 * u), beat }, c.exit),
      ...(o.opaque ? { origin: { dx: line.width / 2, dy: -cap / 2 } } : {}),
      language: c.language,
    }));
  }
  return pieces;
}

/**
 * A horizontal rule from `x1` to `x2` at `y`, wiping in from the start side. It leaves with the
 * content, or, given `wipeOut`, is wiped away at full opacity (for a translucent plate).
 */
function drawRule(c: Ctx, x1: number, x2: number, y: number, thickness: number, colour: string, wipe: Beat, wipeOut?: Beat): ShapePiece {
  const centre = { x: (x1 + x2) / 2, y };
  const width = x2 - x1;
  return {
    id: "rule",
    kind: "shape",
    z: Z.rule,
    fromMs: c.ph.fromMs,
    toMs: wipeOut ? wipeOut.startMs + wipeOut.durMs : c.ph.toMs,
    track: wipeOut ? { x: [[c.ph.fromMs, centre.x]], y: [[c.ph.fromMs, centre.y]] } : moveTrack(centre, null, c.exit),
    clip: wipeClip({ x1: x1 - 2, y1: y - 40 * c.u, x2: x2 + 2, y2: y + 40 * c.u }, c.rtl ? "right" : "left", wipe, wipeOut ?? null),
    path: roundedRectPath(-width / 2, -thickness / 2, width, thickness, thickness / 2),
    fill: { colour },
  };
}

/** An opening quotation mark `height` px tall centred on (0, 0): two "6"-shaped strokes. */
function quoteMarkPath(height: number): PathCmd[] {
  const h = height;
  const r = 0.22 * h;
  const one = (dx: number): PathCmd[] => {
    const cy = 0.5 * h - r;
    const k = r * 0.5523;
    return [
      ["M", dx - r, cy],
      ["C", dx - r, cy - 0.5 * h, dx - 0.04 * h, -0.42 * h, dx + 0.2 * h, -0.5 * h],
      ["L", dx + 0.24 * h, -0.38 * h],
      ["C", dx + 0.06 * h, -0.32 * h, dx - 0.04 * h, -0.2 * h, dx, cy - r],
      ["C", dx + k, cy - r, dx + r, cy - k, dx + r, cy],
      ["C", dx + r, cy + k, dx + k, cy + r, dx, cy + r],
      ["C", dx - k, cy + r, dx - r, cy + k, dx - r, cy],
      ["Z"],
    ];
  };
  return [...one(-0.3 * h), ...one(0.3 * h)];
}

// TODO(marks): replace with kit/marks after wave-1 merge
/** A simplified Google "G" `size` px tall centred on (0, 0): a ring open at the upper right, with its bar. */
function googleMarkPath(size: number): PathCmd[] {
  const R = size / 2;
  const r = R * 0.6;
  const bar = { top: -0.1 * R, bottom: 0.26 * R };
  const deg = Math.PI / 180;
  const at = (radius: number, angle: number): [number, number] => [radius * Math.cos(angle * deg), radius * Math.sin(angle * deg)];
  const path: PathCmd[] = [];
  const steps = 32;
  // Outer arc from the upper right, the long way round (top, left, bottom) to just below the right.
  for (let index = 0; index <= steps; index++) {
    const [x, y] = at(R, -42 - (310 * index) / steps);
    path.push([index === 0 ? "M" : "L", x, y]);
  }
  path.push(["L", R * 0.99, bar.top], ["L", R * 0.02, bar.top], ["L", R * 0.02, bar.bottom]);
  const innerStart = Math.asin(bar.bottom / r) / deg;
  for (let index = 0; index <= steps; index++) {
    const [x, y] = at(r, innerStart + ((318 - innerStart) * index) / steps);
    path.push(["L", x, y]);
  }
  path.push(["Z"]);
  return path;
}

/** `x` measured from the layout's start edge: from the left, or from the right for right-to-left text. */
const fromStart = (c: Ctx, left: number, right: number, offset: number) => (c.rtl ? right - offset : left + offset);

// ─── Variants ──────────────────────────────────────────────────────────────

function testimonialCard(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const CARD = { width: 840, minWidth: 640, padX: 56, padTop: 54, padBottom: 50, radius: 32, minHeight: 240 };
  const AVATAR = 80;
  const inner = (CARD.width - 2 * CARD.padX) * u;
  const quote = textBlock({ text: c.quote, font: c.title, sizePx: 48 * u, minSizePx: 34 * u, maxWidth: inner, maxLines: 4, lineHeight: 1.2 }, c.measure);
  const rating = ratingRow(c, 40, c.bodyBold, 30);
  const nr = nameRole(c, inner - (AVATAR + 22) * u, 34, 28);

  // The slab hugs its widest row, never narrower than `minWidth`.
  const rowWidth = Math.max(quote.width, rating?.width ?? 0, (AVATAR + 22) * u + nr.width);
  const cardWidth = Math.min(CARD.width * u, Math.max(CARD.minWidth * u, rowWidth + 2 * CARD.padX * u));
  const contentWidth = cardWidth - 2 * CARD.padX * u;
  const ratingH = rating ? rating.height : 0;
  const quoteTop = rating ? ratingH + 30 * u : 0;
  const quoteBottom = quote.lines.length > 0 ? quoteTop + quote.height : rating ? ratingH : 0;
  const footerTop = quoteBottom > 0 ? quoteBottom + 36 * u : 0;
  const footerH = Math.max(AVATAR * u, nr.height);
  const contentH = footerTop + footerH;
  const height = Math.max(CARD.minHeight * u, contentH + (CARD.padTop + CARD.padBottom) * u);
  const top = centre.y - height / 2 + (height - contentH) / 2;
  const left = centre.x - contentWidth / 2;
  const right = centre.x + contentWidth / 2;
  const pieces: Piece[] = [];

  pieces.push({
    id: "card",
    kind: "shape",
    z: Z.panel,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack(centre, { move: { ...combine(rise(44 * u), fadeScale(0.94)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.6) }, { move: shrink(0.94), beat: outroSpan(ph, 0.5, 1) }),
    path: panelPath(cardWidth, height, CARD.radius * u),
    fill: { colour: c.panel },
    shadows: [softShadow(u)],
  });

  if (rating) pieces.push(...drawRating(c, rating, { x1: c.rtl ? right - rating.width : left, cy: top + ratingH / 2, at: 0.24, readoutFill: c.muted }));

  // Two line groups: the first half of the quote, then the rest.
  const split = Math.ceil(quote.lines.length / 2);
  pieces.push(...drawLines(c, quote, {
    id: "quote",
    x1: left,
    x2: right,
    top: top + quoteTop,
    align: "start",
    fill: c.ink,
    enter: (index) => {
      const at = index < split ? 0.34 : 0.5;
      return { move: rise(18 * u), beat: introSpan(ph, at, at + 0.4) };
    },
  }));

  const avatarCentre = { x: fromStart(c, left, right, (AVATAR / 2) * u), y: top + footerTop + footerH / 2 };
  pieces.push(...drawAvatar(c, avatarCentre, AVATAR * u, introSpan(ph, 0.56, 0.96)));
  const textX1 = c.rtl ? left : left + (AVATAR + 22) * u;
  const textX2 = c.rtl ? right - (AVATAR + 22) * u : right;
  pieces.push(...drawNameRole(c, nr, { x1: textX1, x2: textX2, top: avatarCentre.y - nr.height / 2, align: "start", at: 0.62 }));

  return { pieces, box: restBox(pieces, c.measure, ph, centre) };
}

function googleReview(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const CARD = { width: 800, padX: 52, padTop: 84, padBottom: 52, radius: 36, minHeight: 260 };
  const TAIL = { width: 50, height: 34 };
  const BADGE = 108;
  const AVATAR = 72;
  const inner = (CARD.width - 2 * CARD.padX) * u;
  const nr = nameRole(c, inner - (AVATAR + 20) * u, 34, 26);
  const rating = ratingRow(c, 36, c.bodyBold, 28);
  const quote = textBlock({ text: c.quote, font: c.title, sizePx: 44 * u, minSizePx: 32 * u, maxWidth: inner, maxLines: 4, lineHeight: 1.22 }, c.measure);

  const authorH = Math.max(AVATAR * u, nr.height);
  const ratingTop = authorH + (rating ? 26 * u : 0);
  const ratingBottom = rating ? ratingTop + rating.height : authorH;
  const quoteTop = quote.lines.length > 0 ? ratingBottom + 24 * u : ratingBottom;
  const contentH = quote.lines.length > 0 ? quoteTop + quote.height : ratingBottom;
  const height = Math.max(CARD.minHeight * u, contentH + (CARD.padTop + CARD.padBottom) * u);
  // The badge overhangs the top and the tail the bottom: centre the whole group.
  const groupTop = centre.y - (height + (BADGE / 2 + TAIL.height) * u) / 2 + (BADGE / 2) * u;
  const cardCentre = { x: centre.x, y: groupTop + height / 2 };
  const top = groupTop + CARD.padTop * u + (height - (CARD.padTop + CARD.padBottom) * u - contentH) / 2;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const tail = { side: "bottom-left" as const, inset: (CARD.width * u - TAIL.width * u) / 2 + 6 * u, width: TAIL.width * u, height: TAIL.height * u };
  const width = CARD.width * u;
  const tip = { x: cardCentre.x - width / 2 + tail.inset - tail.width * 0.18, y: cardCentre.y + height / 2 + tail.height };
  const pieces: Piece[] = [];
  const bubble: Move = { pose: { scale: 0.72 }, ease: "outBack", fadeShare: 0.35 };

  pieces.push({
    id: "card",
    kind: "shape",
    z: Z.panel,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack(tip, { move: bubble, beat: introSpan(ph, 0, 0.62) }, { move: shrink(0.9), beat: outroSpan(ph, 0.5, 1) }),
    origin: originFor(tip, cardCentre),
    path: panelPath(width, height, CARD.radius * u, tail),
    fill: { colour: c.panel },
    shadows: [softShadow(u, 0.24)],
  });

  // The badge crosses the panel's edge, over its shadow, so it never fades (stacking.ts): a ringed disc
  // in the panel colour that pops and shrinks with its mark by scale, fully opaque, casting no shadow.
  const badgeCentre = { x: centre.x, y: groupTop };
  const badgeTrack = moveTrack(badgeCentre, { move: popOpaque(), beat: introSpan(ph, 0.24, 0.62) }, { move: shrinkOpaque(), beat: c.exit.beat });
  pieces.push({
    id: "badge",
    kind: "shape",
    z: Z.badge,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: badgeTrack,
    path: panelPath(BADGE * u, BADGE * u, (BADGE / 2) * u),
    fill: { colour: c.panel },
    stroke: { widthPx: 4 * u, colour: neutralTrack(c.panel, c.ink, 0.14) },
  });
  pieces.push({
    id: "badge:mark",
    kind: "shape",
    z: Z.badgeMark,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: badgeTrack,
    path: googleMarkPath(BADGE * 0.52 * u),
    fill: { colour: GOOGLE_BLUE },
  });

  const avatarCentre = { x: fromStart(c, left, right, (AVATAR / 2) * u), y: top + authorH / 2 };
  pieces.push(...drawAvatar(c, avatarCentre, AVATAR * u, introSpan(ph, 0.34, 0.74)));
  const textX1 = c.rtl ? left : left + (AVATAR + 20) * u;
  const textX2 = c.rtl ? right - (AVATAR + 20) * u : right;
  pieces.push(...drawNameRole(c, nr, { x1: textX1, x2: textX2, top: avatarCentre.y - nr.height / 2, align: "start", at: 0.4 }));
  if (rating) pieces.push(...drawRating(c, rating, { x1: c.rtl ? right - rating.width : left, cy: top + ratingTop + rating.height / 2, at: 0.46, readoutFill: c.muted }));
  pieces.push(...drawLines(c, quote, {
    id: "quote",
    x1: left,
    x2: right,
    top: top + quoteTop,
    align: "start",
    fill: c.ink,
    enter: (index) => {
      const at = Math.min(0.54 + 0.07 * index, 0.72);
      return { move: rise(16 * u), beat: introSpan(ph, at, at + 0.38) };
    },
  }));

  return { pieces, box: restBox(pieces, c.measure, ph, centre) };
}

function testimonialQuote(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const CARD = { width: 620, pad: 56, radius: 60, frame: 18, minHeight: 780 };
  const AVATAR = 88;
  const MARK = 60;
  const inner = (CARD.width - 2 * CARD.pad) * u;
  const nr = nameRole(c, inner - (AVATAR + 22) * u, 34, 26);
  const quote = textBlock({ text: c.quote, font: c.title, sizePx: 52 * u, minSizePx: 32 * u, maxWidth: inner, maxLines: 6, lineHeight: 1.22 }, c.measure);
  const rating = ratingRow(c, 46, c.title, 46);

  const authorH = Math.max(AVATAR * u, nr.height);
  const quoteGroupH = MARK * u + (quote.lines.length > 0 ? 24 * u + quote.height : 0);
  const baseH = rating ? 3 * u + 34 * u + rating.height : 0;
  const contentH = authorH + 48 * u + quoteGroupH + 48 * u + baseH;
  const height = Math.max(CARD.minHeight * u, contentH + 2 * CARD.pad * u);
  const cardTop = centre.y - height / 2;
  const cardBottom = centre.y + height / 2;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const authorTop = cardTop + CARD.pad * u;
  const baseTop = cardBottom - CARD.pad * u - baseH;
  // The quote group sits in the middle of the room between the author and the rating strip.
  const room = { top: authorTop + authorH, bottom: rating ? baseTop : cardBottom - CARD.pad * u };
  const groupTop = (room.top + room.bottom) / 2 - quoteGroupH / 2;
  const pieces: Piece[] = [];

  pieces.push({
    id: "card",
    kind: "shape",
    z: Z.panel,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack(centre, { move: { ...combine(rise(36 * u), fadeScale(0.9)), ease: "outQuint", fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.58) }, { move: shrink(0.92), beat: outroSpan(ph, 0.5, 1) }),
    path: panelPath(CARD.width * u, height, CARD.radius * u),
    fill: { colour: c.panel },
    stroke: { widthPx: CARD.frame * u, colour: mixColour(c.panel, c.ink, 0.16) },
    shadows: [softShadow(u, 0.2)],
  });

  const avatarCentre = { x: fromStart(c, left, right, (AVATAR / 2) * u), y: authorTop + authorH / 2 };
  pieces.push(...drawAvatar(c, avatarCentre, AVATAR * u, introSpan(ph, 0.28, 0.68)));
  const textX1 = c.rtl ? left : left + (AVATAR + 22) * u;
  const textX2 = c.rtl ? right - (AVATAR + 22) * u : right;
  pieces.push(...drawNameRole(c, nr, { x1: textX1, x2: textX2, top: avatarCentre.y - nr.height / 2, align: "start", at: 0.34 }));

  const markCentre = { x: fromStart(c, left, right, MARK * 0.46 * u), y: groupTop + (MARK / 2) * u };
  pieces.push({
    id: "mark",
    kind: "shape",
    z: Z.mark,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack(markCentre, { move: pop(0.4), beat: introSpan(ph, 0.4, 0.76) }, c.exit),
    path: quoteMarkPath(MARK * u),
    fill: { colour: c.accent },
  });
  pieces.push(...drawLines(c, quote, {
    id: "quote",
    x1: left,
    x2: right,
    top: groupTop + (MARK + 24) * u,
    align: "start",
    fill: c.ink,
    enter: (index) => {
      const at = Math.min(0.46 + 0.06 * index, 0.7);
      return { move: rise(16 * u), beat: introSpan(ph, at, at + 0.38) };
    },
  }));

  if (rating) {
    pieces.push(drawRule(c, left, right, baseTop + 1.5 * u, 3 * u, neutralTrack(c.panel, c.ink, 0.12), introSpan(ph, 0.56, 0.96)));
    // A broad strip: the stars at the start edge, the readout large at the far edge.
    const cy = baseTop + 3 * u + 34 * u + rating.height / 2;
    pieces.push(...drawRating(c, { ...rating, readoutGap: inner - rating.starsWidth - rating.readout.width, width: inner }, { x1: left, cy, at: 0.6, readoutFill: c.ink }));
  }

  return { pieces, box: restBox(pieces, c.measure, ph, centre) };
}

function glassTestimonial(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const CARD = { width: 820, padX: 56, padY: 52, radius: 40, outline: 2.5, minHeight: 280 };
  const AVATAR = 72;
  const inner = (CARD.width - 2 * CARD.padX) * u;
  const quote = textBlock({ text: c.quote, font: c.title, sizePx: 48 * u, minSizePx: 34 * u, maxWidth: inner, maxLines: 5, lineHeight: 1.2 }, c.measure);
  const rating = ratingRow(c, 30, c.bodyBold, 26);
  const nr = nameRole(c, inner - (AVATAR + 20) * u - (rating ? rating.width + 28 * u : 0), 32, 26);

  const authorH = Math.max(AVATAR * u, nr.height, rating?.height ?? 0);
  const ruleY = quote.lines.length > 0 ? quote.height + 34 * u : 0;
  const authorTop = quote.lines.length > 0 ? ruleY + 32 * u : 0;
  const contentH = authorTop + authorH;
  const height = Math.max(CARD.minHeight * u, contentH + 2 * CARD.padY * u);
  const top = centre.y - contentH / 2;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const pieces: Piece[] = [];

  // One flat translucent plate with a crisp rim: it expands into place, then the content is wiped and
  // popped onto it at full opacity (anything fading on a translucent plate would stack translucency).
  pieces.push({
    id: "card",
    kind: "shape",
    z: Z.panel,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack(centre, { move: { pose: { scale: 0.86 }, ease: "outQuint", fadeShare: 0.45 }, beat: introSpan(ph, 0, 0.56) }, { move: shrink(0.94), beat: outroSpan(ph, 0.5, 1) }),
    path: panelPath(CARD.width * u, height, CARD.radius * u),
    fill: { colour: c.panel, alpha: 0.72 },
    stroke: { widthPx: CARD.outline * u, colour: c.panel },
  });

  const wipeOut = outroSpan(ph, 0, 0.5);
  pieces.push(...wipeLines(c, quote, {
    id: "quote",
    x1: left,
    x2: right,
    top,
    align: "start",
    fill: c.ink,
    enter: (index) => {
      const at = Math.min(0.46 + 0.08 * index, 0.7);
      return introSpan(ph, at, at + 0.4);
    },
    exit: wipeOut,
  }));
  if (quote.lines.length > 0) pieces.push(drawRule(c, left, right, top + ruleY, 2 * u, mixColour(c.panel, c.ink, 0.18), introSpan(ph, 0.56, 0.92), wipeOut));

  const avatarCentre = { x: fromStart(c, left, right, (AVATAR / 2) * u), y: top + authorTop + authorH / 2 };
  pieces.push(...drawAvatar(c, avatarCentre, AVATAR * u, introSpan(ph, 0.6, 0.98), c.exit, true));
  const textX1 = c.rtl ? left + (rating ? rating.width + 28 * u : 0) : left + (AVATAR + 20) * u;
  const textX2 = c.rtl ? right - (AVATAR + 20) * u : right - (rating ? rating.width + 28 * u : 0);
  const nameTop = avatarCentre.y - nr.height / 2;
  pieces.push(...wipeLines(c, nr.name, { id: "name", x1: textX1, x2: textX2, top: nameTop, align: "start", fill: c.ink, enter: () => introSpan(ph, 0.66, 1), exit: wipeOut }));
  pieces.push(...wipeLines(c, nr.role, { id: "role", x1: textX1, x2: textX2, top: nameTop + nr.roleTop, align: "start", fill: c.muted, enter: () => introSpan(ph, 0.72, 1.06), exit: wipeOut }));
  if (rating) pieces.push(...drawRating(c, rating, { x1: c.rtl ? left : right - rating.width, cy: avatarCentre.y, at: 0.66, readoutFill: c.muted, opaque: true }));

  return { pieces, box: restBox(pieces, c.measure, ph, centre) };
}

function circleSpeechReview(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const CARD = { width: 780, padX: 84, padTop: 56, padBottom: 54, maxRadius: 140, minHeight: 220 };
  const DISC = 150;
  const TAIL = { width: 56, height: 30, gap: 12 };
  const inner = (CARD.width - 2 * CARD.padX) * u;
  const quote = textBlock({ text: c.quote, font: c.title, sizePx: 44 * u, minSizePx: 32 * u, maxWidth: inner, maxLines: 4, lineHeight: 1.22 }, c.measure);
  const rating = ratingRow(c, 36, c.bodyBold, 28);
  const nr = nameRole(c, inner, 32, 26);

  const quoteH = quote.height;
  const ratingTop = quote.lines.length > 0 ? quoteH + 26 * u : 0;
  const ratingBottom = rating ? ratingTop + rating.height : quote.lines.length > 0 ? quoteH : 0;
  const authorTop = nr.height > 0 ? ratingBottom + (ratingBottom > 0 ? 24 * u : 0) : ratingBottom;
  const contentH = authorTop + nr.height;
  const height = Math.max(CARD.minHeight * u, contentH + (CARD.padTop + CARD.padBottom) * u);
  const width = CARD.width * u;
  const total = DISC * u + (TAIL.gap + TAIL.height) * u + height;
  const groupTop = centre.y - total / 2;
  const discCentre = { x: centre.x, y: groupTop + (DISC / 2) * u };
  const tip = { x: centre.x, y: groupTop + (DISC + TAIL.gap) * u };
  const cardTop = tip.y + TAIL.height * u;
  const cardCentre = { x: centre.x, y: cardTop + height / 2 };
  const top = cardTop + (height - contentH) / 2;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const pieces: Piece[] = [];

  // A round-ended plate with a tail rising to the disc; both wound clockwise so the union fills once.
  const radius = Math.min(CARD.maxRadius * u, height / 2);
  const half = (TAIL.width / 2) * u;
  const plate: PathCmd[] = [
    ...roundedRectPath(-width / 2, -height / 2, width, height, radius),
    ["M", -half, -height / 2 + 2 * u],
    ["L", 0, -height / 2 - TAIL.height * u],
    ["L", half, -height / 2 + 2 * u],
    ["Z"],
  ];
  pieces.push({
    id: "card",
    kind: "shape",
    z: Z.panel,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack(tip, { move: { pose: { scale: 0.6 }, ease: "outBack", fadeShare: 0.35 }, beat: introSpan(ph, 0.26, 0.8) }, { move: shrink(0.86), beat: outroSpan(ph, 0.5, 1) }),
    origin: originFor(tip, cardCentre),
    path: plate,
    fill: { colour: c.panel },
    shadows: [softShadow(u, 0.22)],
  });

  // The disc sits within the panel's shadow, so it pops and shrinks by scale instead of fading.
  pieces.push(...drawAvatar(c, discCentre, DISC * u, introSpan(ph, 0, 0.42), { move: shrink(0.8), beat: outroSpan(ph, 0.5, 0.94) }, true));
  pieces.push(...drawLines(c, quote, {
    id: "quote",
    x1: left,
    x2: right,
    top,
    align: "center",
    fill: c.ink,
    enter: (index) => {
      const at = Math.min(0.5 + 0.06 * index, 0.68);
      return { move: rise(16 * u), beat: introSpan(ph, at, at + 0.38) };
    },
  }));
  if (rating) pieces.push(...drawRating(c, rating, { x1: centre.x - rating.width / 2, cy: top + ratingTop + rating.height / 2, at: 0.58, readoutFill: c.muted }));
  pieces.push(...drawNameRole(c, nr, { x1: left, x2: right, top: top + authorTop, align: "center", at: 0.66 }));

  return { pieces, box: restBox(pieces, c.measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "testimonial-card-classic": testimonialCard,
  "google-review-classic": googleReview,
  "testimonial-quote-classic": testimonialQuote,
  "glass-testimonial-classic": glassTestimonial,
  "review-card-circle-speech-review": circleSpeechReview,
};

export const reviewCardProgram: GraphicProgram = {
  family: "review-card",
  build: (input) => (VARIANTS[input.variant] ?? testimonialCard)(input),
};
