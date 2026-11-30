import { type Clip, ellipsePath, type Frames, type Measure, type PathCmd, type Piece, roundedRectPath, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  avatarTile,
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  cornerFlagPath,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  icon,
  introSpan,
  layeredTracks,
  mirrorPieces,
  moveTrack,
  mutedText,
  neutralTrack,
  outroSpan,
  panelPath,
  type Phases,
  phases,
  pop,
  popOpaque,
  ratingReadout,
  ratingValue,
  receiptPath,
  restBox,
  rise,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  softShadow,
  type Step,
  starRating,
  starRowLayout,
  type TextBlock,
  textBlock,
  wipeClip,
} from "../kit";

/**
 * review-receipt: a compact review as an editorial document — a heading, a metadata header, a short
 * review, a score footer and a separate rounded avatar tile (families.md §28).
 *
 * - `review-receipt-sunny-review-slab`: a square note grows up from its bottom edge; metadata, heading
 *   and review reveal line by line, the stars sit in its footer, and a separate dark author tile
 *   (avatar tile + name) pops onto its lower edge last. Out: the tile shrinks, the note closes down.
 * - `review-receipt-desktop-review-note`: a desktop window lifts in; its accent title bar (window dots
 *   and the heading) wipes across, then the author row, stars and review wipe in downward. Out: the
 *   content goes and the window closes up into its title bar.
 * - `review-receipt-local-business-review`: a titled business review document; the author header
 *   (avatar tile, name, metadata, a generic vector review mark) settles first, then the stars fill in
 *   steps and the heading and review lines wipe down. Out: the body fades before the header and card.
 * - `review-receipt-compact-review-receipt`: a landscape receipt with a torn bottom edge assembles
 *   through staggered rectangular wipes, then its angled accent corner and perforated score footer.
 *   Out: the corner goes, the rows wipe away, then the receipt wipes closed.
 *
 * The rating is clamped to 0..5; the stars and the printed readout show the same clamped value; a
 * blank rating hides the score row. The avatar is a rounded tile (initials until a picture is
 * uploaded), the topmost piece of the graphic, with text beside it, never on it. Layouts are built
 * left to right and reflected whole (`mirrorPieces`) when the review reads right to left.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const STAR_GOLD = "#F5B400";
const TIMING = { introMs: 720, outroMs: 340 } as const;
const Z = { card: 0, decor: 1, rule: 2, stars: 3, text: 8, tile: 12, tileText: 13, avatar: 20 } as const;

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
  readonly heading: string;
  readonly quote: string;
  readonly author: string;
  readonly meta: string;
  readonly rating: number | null;
  readonly readout: string;
  readonly rtl: boolean;
  readonly language: string | null;
  /** Content leaves over the first part of the outro. */
  readonly exit: Step;
}

function context(input: GraphicBuildInput): Ctx {
  const { u, colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const read = (key: string) => fields[key]?.text ?? "";
  const probe = textBlock({ text: [read("quote"), read("heading"), read("author"), read("meta")].find((value) => value.trim() !== "") ?? "", font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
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
    heading: read("heading"),
    quote: read("quote"),
    author: read("author"),
    meta: read("meta"),
    rating: ratingValue(fields.rating),
    readout: ratingReadout(fields.rating),
    rtl: probe.direction === "rtl",
    language: input.language,
    exit: { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.4) },
  };
}

/** Done: reflected whole for a right-to-left review, with its rest box. */
function finish(c: Ctx, pieces: Piece[]): GraphicBuildResult {
  const placed = c.rtl ? mirrorPieces(pieces, c.centre.x, c.measure) : pieces;
  return { pieces: placed, box: restBox(placed, c.measure, c.ph, c.centre) };
}

const capOf = (block: TextBlock) => block.font.capHeight * block.sizePx;
/** A block's height, or 0 when empty. */
const heightOf = (block: TextBlock) => (block.lines.length > 0 ? block.height : 0);
/** Space between stacked rows: `gap` only between two non-empty ones. */
function stack(c: Ctx, rows: readonly { readonly height: number; readonly gap: number }[]): { tops: number[]; height: number } {
  const tops: number[] = [];
  let y = 0;
  let any = false;
  for (const row of rows) {
    if (row.height > 0 && any) y += row.gap * c.u;
    tops.push(y);
    if (row.height > 0) {
      y += row.height;
      any = true;
    }
  }
  return { tops, height: y };
}

// ─── Shared parts ──────────────────────────────────────────────────────────

/** Lines of a block from `top` at `x1`, rising in from `at` one after another, leaving in turn over `exit`. */
function riseLines(c: Ctx, id: string, block: TextBlock, x1: number, top: number, fill: string, at: number, step: number, exit: Beat = c.exit.beat): Piece[] {
  const { ph, u } = c;
  const n = block.lines.length;
  const exits = sequentialFades(exit, exit, n);
  return block.lines.map((line, index) => {
    const start = Math.min(0.8, at + step * index);
    const enter = introSpan(ph, start, Math.min(1, start + 0.24));
    return blockTextPiece(block, {
      id: `${id}:${index}`,
      z: Z.text,
      fromMs: ph.fromMs,
      toMs: ph.toMs,
      text: line.text,
      fill,
      anchor: "baseline-left",
      track: { ...moveTrack({ x: x1, y: top + line.baseline }, { move: rise(14 * u), beat: enter }, { move: c.exit.move, beat: exit }), o: fadeFrames({ startMs: enter.startMs, durMs: Math.min(enter.durMs, ph.introMs * step) || enter.durMs * 0.5 }, exits[index]!.fadeOut) },
      language: c.language,
    });
  });
}

/**
 * Lines of a block from `top` at `x1`, each revealed by a clip wipe from `side` (`top`: the body
 * wipes down; `left`: a rectangular row wipe) and wiped away over `exit`, at full opacity throughout.
 */
function wipeLines(c: Ctx, id: string, block: TextBlock, x1: number, top: number, fill: string, enter: (index: number) => Beat, exit: Beat, side: "top" | "left"): Piece[] {
  return block.lines.map((line, index) => {
    const baseline = top + line.baseline;
    const box = { x1: x1 - 0.4 * block.sizePx, y1: baseline - 1.1 * block.sizePx, x2: x1 + line.width + 0.4 * block.sizePx, y2: baseline + 0.4 * block.sizePx };
    return {
      ...blockTextPiece(block, {
        id: `${id}:${index}`,
        z: Z.text,
        fromMs: c.ph.fromMs,
        toMs: exit.startMs + exit.durMs,
        text: line.text,
        fill,
        anchor: "baseline-left",
        track: { x: [[c.ph.fromMs, x1]], y: [[c.ph.fromMs, baseline]] },
        language: c.language,
      }),
      clip: wipeClip(box, side, enter(index), exit, "out"),
    };
  });
}

/** The rounded avatar tile (topmost). `opaque` pops and shrinks it by scale at full opacity. */
function drawAvatar(c: Ctx, at: Pt, size: number, radius: number, enter: Beat, exit: Beat, opaque: boolean, fill = c.accent): Piece[] {
  const geometry = opaque ? moveTrack(at, { move: popOpaque(), beat: enter }, { move: shrinkOpaque(), beat: exit }) : moveTrack(at, { move: pop(0.5), beat: enter }, { move: c.exit.move, beat: exit });
  const { backing, foreground } = opaque ? { backing: geometry, foreground: geometry } : layeredTracks(geometry, { startMs: enter.startMs, durMs: enter.durMs * 0.7 }, exit);
  return avatarTile({
    id: "avatar",
    z: Z.avatar,
    fromMs: c.ph.fromMs,
    toMs: c.ph.toMs,
    x: at.x,
    y: at.y,
    size,
    radius,
    name: c.author,
    slot: "avatar",
    image: c.input.images.avatar ?? null,
    fill,
    ink: contrastText(fill),
    font: c.bodyBold,
    track: backing,
    inkTrack: foreground,
    language: c.language,
  }, c.measure).pieces;
}

interface RatingRow {
  readonly size: number;
  readonly gap: number;
  readonly starsWidth: number;
  readonly readout: TextBlock;
  readonly readoutGap: number;
  readonly width: number;
  readonly height: number;
}

function ratingRow(c: Ctx, starSize: number, readoutSize: number): RatingRow | null {
  if (c.rating === null) return null;
  const size = starSize * c.u;
  const gap = starSize * 0.2 * c.u;
  const starsWidth = 5 * size + 4 * gap;
  const readout = textBlock({ text: c.readout, font: c.bodyBold, sizePx: readoutSize * c.u, maxWidth: 200 * c.u }, c.measure);
  const readoutGap = readout.lines.length > 0 ? starSize * 0.4 * c.u : 0;
  return { size, gap, starsWidth, readout, readoutGap, width: starsWidth + readoutGap + readout.width, height: size };
}

/**
 * The stars and readout from `x1`, centred on `cy`. Empty stars land in a run from `at` (`step`
 * apart); each fill wipes in once its star has landed. `opaque`: nothing fades (a row that must
 * not fade, e.g. beside a clip-wiped receipt); the stars pop and shrink by scale.
 */
function drawRating(c: Ctx, row: RatingRow, o: { x1: number; cy: number; at: number; step: number; fillAfter: number; readoutFill: string; opaque: boolean; exit?: Beat }): Piece[] {
  const { ph, u } = c;
  const exit = o.exit ?? c.exit.beat;
  const layout = starRowLayout(5, row.size, row.gap, o.x1, o.cy);
  const pieces: Piece[] = starRating({
    id: "star",
    z: Z.stars,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    centres: layout.centres,
    size: row.size,
    value: c.rating ?? 0,
    fill: STAR_GOLD,
    empty: neutralTrack(c.panel, c.ink, 0.14),
    geometry: (index) => {
      const beat = introSpan(ph, o.at + o.step * index, Math.min(1, o.at + o.step * index + 0.26));
      return o.opaque ? moveTrack(layout.centres[index]!, { move: popOpaque(), beat }, { move: shrinkOpaque(), beat: exit }) : moveTrack(layout.centres[index]!, { move: pop(0.3), beat }, { move: c.exit.move, beat: exit });
    },
    fadeIn: (index) => introSpan(ph, o.at + o.step * index, o.at + o.step * index + 0.1),
    fillBeat: (index) => introSpan(ph, o.at + o.fillAfter + o.step * index, Math.min(1, o.at + o.fillAfter + o.step * index + 0.12)),
    fadeOut: exit,
    opaque: o.opaque,
  });
  const line = row.readout.lines[0];
  if (line) {
    const x = o.x1 + row.starsWidth + row.readoutGap;
    const cap = capOf(row.readout);
    const baseline = o.cy + cap / 2;
    const beat = introSpan(ph, o.at + 0.2, Math.min(1, o.at + 0.46));
    pieces.push(blockTextPiece(row.readout, {
      id: "readout",
      z: Z.text,
      fromMs: ph.fromMs,
      toMs: ph.toMs,
      text: line.text,
      fill: o.readoutFill,
      anchor: "baseline-left",
      track: o.opaque
        ? moveTrack({ x: x + line.width / 2, y: baseline - cap / 2 }, { move: popOpaque(), beat }, { move: shrinkOpaque(), beat: exit })
        : moveTrack({ x, y: baseline }, { move: rise(10 * u), beat }, { move: c.exit.move, beat: exit }),
      ...(o.opaque ? { origin: { dx: line.width / 2, dy: -cap / 2 } } : {}),
      language: c.language,
    }));
  }
  return pieces;
}

/** The card's lift: rising and settling from slightly smaller, opaque early. */
const liftIn = (c: Ctx): Step => ({ move: { ...combine(rise(40 * c.u), fadeScale(0.94)), fadeShare: 0.35 }, beat: introSpan(c.ph, 0, 0.45) });

/** A rectangle with only its top corners rounded, centred on (0, 0). */
function topRoundedPath(width: number, height: number, radius: number): PathCmd[] {
  const w = width / 2;
  const h = height / 2;
  const r = Math.min(radius, w, height);
  const k = 0.5523 * r;
  return [
    ["M", -w + r, -h],
    ["L", w - r, -h],
    ["C", w - r + k, -h, w, -h + r - k, w, -h + r],
    ["L", w, h],
    ["L", -w, h],
    ["L", -w, -h + r],
    ["C", -w, -h + r - k, -w + r - k, -h, -w + r, -h],
    ["Z"],
  ];
}

/** Still at `at`: a piece that moves only through its clip. */
const stillTrack = (c: Ctx, at: Pt): Track => ({ x: [[c.ph.fromMs, at.x]], y: [[c.ph.fromMs, at.y]] });

const nameMetaBlocks = (c: Ctx, maxWidth: number, nameSize: number, metaSize: number) => ({
  name: textBlock({ text: c.author, font: c.bodyBold, sizePx: nameSize * c.u, minSizePx: nameSize * 0.78 * c.u, maxWidth }, c.measure),
  meta: textBlock({ text: c.meta, font: c.body, sizePx: metaSize * c.u, minSizePx: metaSize * 0.8 * c.u, maxWidth }, c.measure),
});

// ─── Sunny review slab ─────────────────────────────────────────────────────

function sunnyReviewSlab(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const NOTE = { width: 660, padX: 54, padTop: 54, radius: 30, footer: 132, minHeight: 500 };
  const TILE = { height: 104, avatar: 76, pad: 14, gapText: 18, padEnd: 30, radius: 22 };
  const inner = (NOTE.width - 2 * NOTE.padX) * u;
  const meta = textBlock({ text: c.meta, font: c.body, sizePx: 26 * u, minSizePx: 21 * u, maxWidth: inner }, c.measure);
  const heading = textBlock({ text: c.heading, font: c.title, sizePx: 76 * u, minSizePx: 50 * u, maxWidth: inner, maxLines: 2, lineHeight: 1.08 }, c.measure);
  const quote = textBlock({ text: c.quote, font: c.body, sizePx: 38 * u, minSizePx: 28 * u, maxWidth: inner, maxLines: 5, lineHeight: 1.4 }, c.measure);
  const rating = ratingRow(c, 36, 28);
  const rows = stack(c, [{ height: heightOf(meta), gap: 0 }, { height: heightOf(heading), gap: 26 }, { height: heightOf(quote), gap: 28 }]);
  const height = Math.max(NOTE.minHeight * u, rows.height + NOTE.padTop * u + NOTE.footer * u);
  const width = NOTE.width * u;
  const tileExtra = (TILE.height / 2) * u;
  // The note and its hanging tile are centred together.
  const noteCentre = { x: centre.x, y: centre.y - tileExtra / 2 };
  const top = noteCentre.y - height / 2;
  const bottom = noteCentre.y + height / 2;
  const left = centre.x - width / 2 + NOTE.padX * u;
  const right = centre.x + width / 2 - NOTE.padX * u;
  const pieces: Piece[] = [];

  // The note grows up from its bottom edge (one opaque clip reveal), and closes back down into it.
  const reach = 90 * u;
  const clip: Clip = {
    x1: [[ph.fromMs, centre.x - width / 2 - reach]],
    x2: [[ph.fromMs, centre.x + width / 2 + reach]],
    y1: [[introSpan(ph, 0, 0).startMs, bottom + reach], [introSpan(ph, 0.42, 0.42).startMs, top - reach, "out"], [outroSpan(ph, 0.5, 0.5).startMs, top - reach], [ph.toMs, bottom + reach, "in"]],
    y2: [[ph.fromMs, bottom + reach]],
  };
  pieces.push({ id: "card", kind: "shape", z: Z.card, fromMs: ph.fromMs, toMs: ph.toMs, track: stillTrack(c, noteCentre), clip, path: panelPath(width, height, NOTE.radius * u), fill: { colour: c.panel }, shadows: [softShadow(u)] });

  // Line by line: metadata, heading, review.
  const exit = outroSpan(ph, 0, 0.36);
  // The note is clipped while it grows, so it is no opaque cover: its text never fades, it wipes in line by line.
  const lineWipe = (at: number, step: number) => (index: number) => introSpan(ph, Math.min(0.8, at + step * index), Math.min(1, at + step * index + 0.2));
  pieces.push(...wipeLines(c, "meta", meta, left, top + NOTE.padTop * u + rows.tops[0]!, c.muted, lineWipe(0.36, 0.06), exit, "left"));
  pieces.push(...wipeLines(c, "heading", heading, left, top + NOTE.padTop * u + rows.tops[1]!, c.ink, lineWipe(0.42, 0.07), exit, "left"));
  pieces.push(...wipeLines(c, "quote", quote, left, top + NOTE.padTop * u + rows.tops[2]!, c.ink, lineWipe(0.52, 0.06), exit, "left"));

  if (rating) pieces.push(...drawRating(c, rating, { x1: left, cy: bottom - 84 * u, at: 0.5, step: 0.04, fillAfter: 0.16, readoutFill: c.muted, opaque: true, exit }));

  // The separate author tile pops onto the note's lower edge at the end side.
  const name = textBlock({ text: c.author, font: c.bodyBold, sizePx: 30 * u, minSizePx: 24 * u, maxWidth: width * 0.62 - (TILE.pad + TILE.avatar + TILE.gapText + TILE.padEnd) * u }, c.measure);
  const nameWidth = name.lines[0]?.width ?? 0;
  const tileWidth = (TILE.pad + TILE.avatar + TILE.padEnd) * u + (nameWidth > 0 ? TILE.gapText * u + nameWidth : -(TILE.padEnd - TILE.pad) * u);
  const tileCentre = { x: right + 12 * u - tileWidth / 2, y: bottom };
  const tileEnter = introSpan(ph, 0.66, 0.94);
  const tileExit = outroSpan(ph, 0.16, 0.46);
  pieces.push({
    id: "tile",
    kind: "shape",
    z: Z.tile,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack(tileCentre, { move: popOpaque(), beat: tileEnter }, { move: shrinkOpaque(), beat: tileExit }),
    path: roundedRectPath(-tileWidth / 2, (-TILE.height / 2) * u, tileWidth, TILE.height * u, TILE.radius * u),
    fill: { colour: c.ink },
  });
  const avatarAt = { x: tileCentre.x - tileWidth / 2 + (TILE.pad + TILE.avatar / 2) * u, y: bottom };
  pieces.push(...drawAvatar(c, avatarAt, TILE.avatar * u, 16 * u, introSpan(ph, 0.76, 1), outroSpan(ph, 0, 0.16), true));
  const line = name.lines[0];
  if (line) {
    const x = avatarAt.x + (TILE.avatar / 2 + TILE.gapText) * u;
    pieces.push(blockTextPiece(name, {
      id: "author",
      z: Z.tileText,
      fromMs: ph.fromMs,
      toMs: ph.toMs,
      text: line.text,
      fill: contrastText(c.ink),
      anchor: "baseline-left",
      track: { ...moveTrack({ x, y: bottom + capOf(name) / 2 }, null, null), o: fadeFrames(introSpan(ph, 0.86, 1), outroSpan(ph, 0, 0.14)) },
      language: c.language,
    }));
  }
  return finish(c, pieces);
}

// ─── Desktop review note ───────────────────────────────────────────────────

function desktopReviewNote(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const WIN = { width: 800, padX: 44, padTop: 40, padBottom: 44, radius: 24, bar: 72, dot: 9, dotGap: 26, minHeight: 300 };
  const AVATAR = 92;
  const width = WIN.width * u;
  const inner = width - 2 * WIN.padX * u;
  const dotsWidth = (3 * 2 * WIN.dot + 2 * (WIN.dotGap - 2 * WIN.dot)) * u;
  const heading = textBlock({ text: c.heading, font: c.title, sizePx: 34 * u, minSizePx: 26 * u, maxWidth: inner - dotsWidth - 28 * u }, c.measure);
  const nm = nameMetaBlocks(c, inner - (AVATAR + 24) * u, 32, 24);
  const rating = ratingRow(c, 32, 26);
  const quote = textBlock({ text: c.quote, font: c.body, sizePx: 32 * u, minSizePx: 26 * u, maxWidth: inner, maxLines: 5, lineHeight: 1.42 }, c.measure);
  const nameH = nm.name.lines.length > 0 ? capOf(nm.name) + 0.24 * nm.name.sizePx : 0;
  const metaTop = nameH > 0 ? nameH + 12 * u : 0;
  const nmHeight = nm.meta.lines.length > 0 ? metaTop + nm.meta.height : nameH;
  const authorH = Math.max(AVATAR * u, nmHeight);
  const rows = stack(c, [{ height: authorH, gap: 0 }, { height: rating?.height ?? 0, gap: 26 }, { height: heightOf(quote), gap: 24 }]);
  const height = Math.max(WIN.minHeight * u, WIN.bar * u + WIN.padTop * u + rows.height + WIN.padBottom * u);
  const top = centre.y - height / 2;
  const barBottom = top + WIN.bar * u;
  const left = centre.x - inner / 2;
  const bodyTop = barBottom + WIN.padTop * u;
  const pieces: Piece[] = [];

  // The window lifts in; on the way out it closes up into its title bar (an opaque clip), bar and all.
  const closeStart = outroSpan(ph, 0.42, 0.42).startMs;
    const reach = 100 * u;
  // Past the clip's own top edge: nothing (the shadow included) is left at the end.
  const closing = (y2: number): Frames => [[ph.fromMs, y2], [closeStart, y2], [ph.toMs, top - reach - 2 * u, "in"]];
  const lift = liftIn(c);
  pieces.push({
    id: "card",
    kind: "shape",
    z: Z.card,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack(centre, lift, null),
    clip: { x1: [[ph.fromMs, centre.x - width / 2 - reach]], x2: [[ph.fromMs, centre.x + width / 2 + reach]], y1: [[ph.fromMs, top - reach]], y2: closing(top + height + 60 * u + reach) },
    path: panelPath(width, height, WIN.radius * u),
    fill: { colour: c.panel },
    shadows: [softShadow(u)],
  });
  // The title bar wipes across once the window has settled, and closes with it.
  const barWipe = introSpan(ph, 0.46, 0.68);
  const barCentre = { x: centre.x, y: top + (WIN.bar * u) / 2 };
  pieces.push({
    id: "bar",
    kind: "shape",
    z: Z.decor,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: stillTrack(c, barCentre),
    clip: {
      x1: [[ph.fromMs, centre.x - width / 2 - 2 * u]],
      x2: [[barWipe.startMs, centre.x - width / 2 - 2 * u], [barWipe.startMs + barWipe.durMs, centre.x + width / 2 + 2 * u, "out"]],
      y1: [[ph.fromMs, top - 2 * u]],
      y2: closing(barBottom + 2 * u),
    },
    path: topRoundedPath(width, WIN.bar * u, WIN.radius * u),
    fill: { colour: c.accent },
  });
  const onBar = contrastText(c.accent);
  const barExit = outroSpan(ph, 0, 0.3);
  for (let index = 0; index < 3; index++) {
    const at = { x: centre.x - width / 2 + (WIN.padX - 14 + WIN.dot) * u + index * WIN.dotGap * u, y: barCentre.y };
    pieces.push({
      id: `dot:${index}`,
      kind: "shape",
      z: Z.rule,
      fromMs: ph.fromMs,
      toMs: ph.toMs,
      track: moveTrack(at, { move: popOpaque(), beat: introSpan(ph, 0.56 + 0.05 * index, 0.76 + 0.05 * index) }, { move: shrinkOpaque(), beat: barExit }),
      path: ellipsePath(0, 0, WIN.dot * u, WIN.dot * u),
      fill: { colour: onBar },
    });
  }
  const headingLine = heading.lines[0];
  if (headingLine) {
    const x = centre.x - width / 2 + (WIN.padX - 14) * u + dotsWidth + 28 * u;
    pieces.push(...wipeLines(c, "heading", heading, x, barCentre.y - capOf(heading) / 2, onBar, () => introSpan(ph, 0.6, 0.84), barExit, "left"));
  }

  // The body wipes in downward: author row, stars, review lines.
  const bodyExit = outroSpan(ph, 0, 0.36);
  const avatarAt = { x: left + (AVATAR / 2) * u, y: bodyTop + authorH / 2 };
    // The window carries a clip (it closes through it), so it is no opaque cover: nothing on it fades.
  pieces.push(...drawAvatar(c, avatarAt, AVATAR * u, 20 * u, introSpan(ph, 0.6, 0.86), bodyExit, true));
  const textX = left + (AVATAR + 24) * u;
  const nmTop = avatarAt.y - nmHeight / 2;
  pieces.push(...wipeLines(c, "author", nm.name, textX, nmTop, c.ink, () => introSpan(ph, 0.64, 0.84), bodyExit, "top"));
  pieces.push(...wipeLines(c, "meta", nm.meta, textX, nmTop + metaTop, c.muted, () => introSpan(ph, 0.68, 0.88), bodyExit, "top"));
  if (rating) pieces.push(...drawRating(c, rating, { x1: left, cy: bodyTop + rows.tops[1]! + rating.height / 2, at: 0.62, step: 0.035, fillAfter: 0.14, readoutFill: c.muted, opaque: true, exit: bodyExit }));
  pieces.push(...wipeLines(c, "quote", quote, left, bodyTop + rows.tops[2]!, c.ink, (index) => introSpan(ph, Math.min(0.86, 0.66 + 0.05 * index), Math.min(1, 0.82 + 0.05 * index)), bodyExit, "top"));
  return finish(c, pieces);
}

// ─── Local business review ─────────────────────────────────────────────────

/** A generic review mark `size` px tall: a speech bubble (tail at the lower left) with a star in it. */
function reviewMark(c: Ctx, at: Pt, size: number, enter: Beat, exit: Beat): Piece[] {
  const w = size * 1.08;
  const h = size * 0.84;
  const centre = { x: at.x, y: at.y - (size - h) / 2 };
  const { backing, foreground } = layeredTracks(moveTrack(centre, { move: pop(0.5), beat: enter }, { move: shrink(0.8), beat: exit }), enter, exit);
  return [
    { id: "mark", kind: "shape", z: Z.decor, fromMs: c.ph.fromMs, toMs: c.ph.toMs, track: backing, path: panelPath(w, h, h * 0.3, { side: "bottom-left", inset: w * 0.18, width: w * 0.22, height: size - h }), fill: { colour: c.accent } },
    { id: "mark:star", kind: "shape", z: Z.rule, fromMs: c.ph.fromMs, toMs: c.ph.toMs, track: foreground, path: icon("star", h * 0.62).body, fill: { colour: contrastText(c.accent) } },
  ];
}

function localBusinessReview(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const CARD = { width: 820, padX: 52, padTop: 50, padBottom: 52, radius: 30, minHeight: 280 };
  const AVATAR = 96;
  const MARK = 58;
  const width = CARD.width * u;
  const inner = width - 2 * CARD.padX * u;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const nm = nameMetaBlocks(c, inner - (AVATAR + 24 + MARK + 24) * u, 34, 25);
  const rating = ratingRow(c, 40, 28);
  const heading = textBlock({ text: c.heading, font: c.title, sizePx: 52 * u, minSizePx: 38 * u, maxWidth: inner, maxLines: 2, lineHeight: 1.12 }, c.measure);
  const quote = textBlock({ text: c.quote, font: c.body, sizePx: 32 * u, minSizePx: 26 * u, maxWidth: inner, maxLines: 4, lineHeight: 1.42 }, c.measure);
  const nameH = nm.name.lines.length > 0 ? capOf(nm.name) + 0.24 * nm.name.sizePx : 0;
  const metaTop = nameH > 0 ? nameH + 12 * u : 0;
  const nmHeight = nm.meta.lines.length > 0 ? metaTop + nm.meta.height : nameH;
  const headerH = Math.max(AVATAR * u, nmHeight);
  const rows = stack(c, [{ height: headerH, gap: 0 }, { height: 2 * u, gap: 30 }, { height: rating?.height ?? 0, gap: 30 }, { height: heightOf(heading), gap: 26 }, { height: heightOf(quote), gap: 18 }]);
  const height = Math.max(CARD.minHeight * u, rows.height + (CARD.padTop + CARD.padBottom) * u);
  const top = centre.y - height / 2 + CARD.padTop * u;
  const pieces: Piece[] = [];

  pieces.push({
    id: "card",
    kind: "shape",
    z: Z.card,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack(centre, liftIn(c), { move: shrink(0.95), beat: outroSpan(ph, 0.62, 1) }),
    path: panelPath(width, height, CARD.radius * u),
    fill: { colour: c.panel },
    shadows: [softShadow(u)],
  });

  // The author header settles first; it leaves after the body.
  const headerExit = outroSpan(ph, 0.3, 0.6);
  const bodyExit = outroSpan(ph, 0, 0.3);
  const avatarAt = { x: left + (AVATAR / 2) * u, y: top + headerH / 2 };
  pieces.push(...drawAvatar(c, avatarAt, AVATAR * u, 22 * u, introSpan(ph, 0.2, 0.46), headerExit, false));
  const textX = left + (AVATAR + 24) * u;
  const nmTop = avatarAt.y - nmHeight / 2;
  pieces.push(...riseLines(c, "author", nm.name, textX, nmTop, c.ink, 0.24, 0.06, headerExit));
  pieces.push(...riseLines(c, "meta", nm.meta, textX, nmTop + metaTop, c.muted, 0.3, 0.06, headerExit));
  pieces.push(...reviewMark(c, { x: right - (MARK * 0.54) * u, y: avatarAt.y }, MARK * u, introSpan(ph, 0.3, 0.5), headerExit));

  // A hairline under the header, then stars in steps, the heading and the review lines wiping down.
  const ruleY = top + rows.tops[1]! + u;
  pieces.push({
    id: "rule",
    kind: "shape",
    z: Z.rule,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: stillTrack(c, { x: centre.x, y: ruleY }),
    clip: wipeClip({ x1: left - 2 * u, y1: ruleY - 4 * u, x2: right + 2 * u, y2: ruleY + 4 * u }, "left", introSpan(ph, 0.34, 0.6), bodyExit),
    path: roundedRectPath(-inner / 2, -u, inner, 2 * u, u),
    fill: { colour: neutralTrack(c.panel, c.ink, 0.12) },
  });
  if (rating) pieces.push(...drawRating(c, rating, { x1: left, cy: top + rows.tops[2]! + rating.height / 2, at: 0.4, step: 0.06, fillAfter: 0.12, readoutFill: c.muted, opaque: false, exit: bodyExit }));
  pieces.push(...wipeLines(c, "heading", heading, left, top + rows.tops[3]!, c.ink, (index) => introSpan(ph, 0.52 + 0.06 * index, 0.74 + 0.06 * index), bodyExit, "top"));
  pieces.push(...wipeLines(c, "quote", quote, left, top + rows.tops[4]!, c.ink, (index) => introSpan(ph, Math.min(0.86, 0.6 + 0.05 * index), Math.min(1, 0.8 + 0.05 * index)), bodyExit, "top"));
  return finish(c, pieces);
}

// ─── Compact review receipt ────────────────────────────────────────────────

function compactReviewReceipt(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, centre } = c;
  const SLIP = { width: 880, padX: 46, padTop: 46, padBottom: 58, radius: 22, tooth: 34, depth: 14, corner: 128, minHeight: 300 };
  const AVATAR = 128;
  const width = SLIP.width * u;
  const left = centre.x - width / 2 + SLIP.padX * u;
  const right = centre.x + width / 2 - SLIP.padX * u;
  const colX = left + (AVATAR + 34) * u;
  const colWidth = right - colX;
  const headWidth = colWidth - (SLIP.corner * 0.5) * u;
  const nm = nameMetaBlocks(c, headWidth, 32, 23);
  const heading = textBlock({ text: c.heading, font: c.title, sizePx: 46 * u, minSizePx: 34 * u, maxWidth: headWidth, maxLines: 2, lineHeight: 1.12 }, c.measure);
  const quote = textBlock({ text: c.quote, font: c.body, sizePx: 28 * u, minSizePx: 23 * u, maxWidth: colWidth, maxLines: 4, lineHeight: 1.42 }, c.measure);
  const rating = ratingRow(c, 30, 24);
  const nameH = nm.name.lines.length > 0 ? capOf(nm.name) + 0.24 * nm.name.sizePx : 0;
  const metaH = heightOf(nm.meta);
  const rows = stack(c, [{ height: nameH, gap: 0 }, { height: metaH, gap: 10 }, { height: heightOf(heading), gap: 22 }, { height: heightOf(quote), gap: 16 }]);
  const footer = rating ? 30 * u + 4 * u + 26 * u + rating.height : 0;
  const bodyH = Math.max(AVATAR * u, rows.height);
  const height = Math.max(SLIP.minHeight * u, (SLIP.padTop + SLIP.padBottom) * u + bodyH + footer);
  const top = centre.y - height / 2;
  const contentTop = top + SLIP.padTop * u;
  const pieces: Piece[] = [];

  // The slip wipes in from its start edge and wipes closed the same way, opaque throughout.
  const reach = 90 * u;
  const slipBox = { x1: centre.x - width / 2 - reach, y1: top - reach, x2: centre.x + width / 2 + reach, y2: top + height + reach };
  const slipExit = outroSpan(ph, 0.44, 1);
  pieces.push({
    id: "card",
    kind: "shape",
    z: Z.card,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: stillTrack(c, centre),
    clip: wipeClip(slipBox, "left", introSpan(ph, 0, 0.4), slipExit, "outQuint"),
    path: receiptPath(width, height, SLIP.radius * u, SLIP.tooth * u, SLIP.depth * u),
    fill: { colour: c.panel },
    shadows: [softShadow(u, 0.2)],
  });

  // Rows assemble in staggered rectangular wipes; they wipe away before the slip closes.
  const rowsExit = outroSpan(ph, 0, 0.36);
  const rowWipe = (k: number) => introSpan(ph, Math.min(0.78, 0.3 + 0.07 * k), Math.min(1, 0.52 + 0.07 * k));
  pieces.push(...drawAvatar(c, { x: left + (AVATAR / 2) * u, y: contentTop + (AVATAR / 2) * u }, AVATAR * u, 26 * u, introSpan(ph, 0.36, 0.64), rowsExit, true, c.ink));
  pieces.push(...wipeLines(c, "author", nm.name, colX, contentTop + rows.tops[0]!, c.ink, () => rowWipe(0), rowsExit, "left"));
  pieces.push(...wipeLines(c, "meta", nm.meta, colX, contentTop + rows.tops[1]!, c.muted, () => rowWipe(1), rowsExit, "left"));
  pieces.push(...wipeLines(c, "heading", heading, colX, contentTop + rows.tops[2]!, c.ink, (index) => rowWipe(2 + index), rowsExit, "left"));
  pieces.push(...wipeLines(c, "quote", quote, colX, contentTop + rows.tops[3]!, c.ink, (index) => rowWipe(3 + index), rowsExit, "left"));

  // The angled accent corner pops from the slip's top-right corner, with a star in it.
  const cornerExit = outroSpan(ph, 0, 0.3);
  const cornerAt = { x: centre.x + width / 2, y: top };
  const cornerEnter = introSpan(ph, 0.7, 0.96);
  const cornerTrack = moveTrack(cornerAt, { move: popOpaque(0), beat: cornerEnter }, { move: shrinkOpaque(), beat: cornerExit });
  const flag = cornerFlagPath(width, height, SLIP.radius * u, SLIP.corner * u).map((command): PathCmd => {
    // Relative to the corner pivot instead of the slip's centre.
    switch (command[0]) {
      case "Z": return command;
      case "C": return ["C", command[1] - width / 2, command[2] + height / 2, command[3] - width / 2, command[4] + height / 2, command[5] - width / 2, command[6] + height / 2];
      default: return [command[0], command[1] - width / 2, command[2] + height / 2];
    }
  });
  pieces.push({ id: "corner", kind: "shape", z: Z.decor, fromMs: ph.fromMs, toMs: ph.toMs, track: cornerTrack, path: flag, fill: { colour: c.accent } });
  const starSize = SLIP.corner * 0.3 * u;
  pieces.push({ id: "corner:star", kind: "shape", z: Z.rule, fromMs: ph.fromMs, toMs: ph.toMs, track: cornerTrack, origin: { dx: (SLIP.corner * 0.3) * u, dy: -(SLIP.corner * 0.3) * u }, path: icon("star", starSize).body, fill: { colour: contrastText(c.accent) } });

  // The score footer: a perforation, then the stars and readout.
  if (rating) {
    const perfY = contentTop + bodyH + 30 * u;
    const dash = 12 * u;
    const gap = 9 * u;
    const lineWidth = right - left;
    const count = Math.max(1, Math.floor((lineWidth + gap) / (dash + gap)));
    const path: PathCmd[] = [];
    for (let index = 0; index < count; index++) path.push(...roundedRectPath(-lineWidth / 2 + index * (dash + gap), -1.5 * u, dash, 3 * u, 1.5 * u));
    pieces.push({
      id: "perforation",
      kind: "shape",
      z: Z.rule,
      fromMs: ph.fromMs,
      toMs: ph.toMs,
      track: stillTrack(c, { x: (left + right) / 2, y: perfY }),
      clip: wipeClip({ x1: left - 2 * u, y1: perfY - 6 * u, x2: right + 2 * u, y2: perfY + 6 * u }, "left", introSpan(ph, 0.56, 0.8), rowsExit),
      path,
      fill: { colour: neutralTrack(c.panel, c.ink, 0.2) },
    });
    pieces.push(...drawRating(c, rating, { x1: left, cy: perfY + 30 * u + rating.height / 2, at: 0.72, step: 0.03, fillAfter: 0.1, readoutFill: c.ink, opaque: true, exit: rowsExit }));
  }
  return finish(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "review-receipt-sunny-review-slab": sunnyReviewSlab,
  "review-receipt-desktop-review-note": desktopReviewNote,
  "review-receipt-local-business-review": localBusinessReview,
  "review-receipt-compact-review-receipt": compactReviewReceipt,
};

export const reviewReceiptProgram: GraphicProgram = {
  family: "review-receipt",
  build: (input) => (VARIANTS[input.variant] ?? sunnyReviewSlab)(input),
};

