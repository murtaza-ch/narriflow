import { type Clip, type PathCmd, type Piece, polygonPath, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  avatar,
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  dotPath,
  fade,
  fadeFrames,
  fadeScale,
  graphicFace,
  icon,
  type IconName,
  inTurn,
  introSpan,
  layeredTracks,
  lineAnchor,
  type Move,
  moveTrack,
  mutedText,
  outroSpan,
  panel,
  type Phases,
  phases,
  phraseSpans,
  pop,
  restBox,
  revealClips,
  rise,
  sequentialFades,
  shrink,
  sink,
  softShadow,
  splitBeat,
  type Step,
  type TextBlock,
  type TextBlockLine,
  textBlock,
} from "../kit";

/**
 * text-post: an editable authored post with a highlighted excerpt and account attribution
 * (families.md §10). Every variant keeps the whole post and its attribution; the highlighted phrase
 * is found in the post (case and spacing ignored) and, when it is not there, shown as its own
 * emphasis line.
 *
 * - `twitter-post-classic` (OpusClip's Twitter post): a compact post card under a name and handle
 *   header with an X mark; once the card settles a marker wipes across the phrase.
 * - `tweet-highlight-classic` (OpusClip's Tweet highlight): the phrase, large, under a selection
 *   marker that ends in a selection dot; the whole post sits smaller below, attribution in a footer.
 * - `text-tweet-classic` (OpusClip's Text tweet): a spacious card with avatar header, timestamp, the
 *   post, the phrase picked out in the accent colour, and an action row; it leaves as one slide.
 * - `text-post-dark-post-card` (S082): a compact slab reveals the profile, then the post line by
 *   line through stepped masks, then the actions; the phrase is underlined last and held.
 *
 * Highlights never re-wrap the post: the phrase's spans on the wrapped lines (`phraseSpans`) get a
 * marker or underline, and the recoloured glyphs are a second copy of the line clipped to the span
 * while the original is clipped out of it (`revealClips`), so no pixel is painted twice. The clips
 * only move while the lines are still: they wipe in after the lines settle and wipe out before
 * anything leaves.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const Z = { card: 0, marker: 1, avatar: 2, text: 4, overlay: 5, mark: 5 } as const;

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly ph: Phases;
  readonly centre: { readonly x: number; readonly y: number };
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly muted: string;
  readonly titleBold: ReturnType<typeof graphicFace>;
  readonly body: ReturnType<typeof graphicFace>;
  readonly bodyBold: ReturnType<typeof graphicFace>;
  readonly pieces: Piece[];
}

function context(input: GraphicBuildInput, timing: { introMs: number; outroMs: number }): Ctx {
  const panelColour = input.colours.panel!;
  const ink = input.colours.text!;
  return {
    input,
    u: input.u,
    ph: phases(input.fromMs, input.toMs, timing),
    centre: input.centerPx,
    panel: panelColour,
    ink,
    accent: input.colours.accent!,
    muted: mutedText(ink, panelColour, 0.4),
    titleBold: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    pieces: [],
  };
}

const field = (input: GraphicBuildInput, key: string) => input.fields[key]?.text ?? "";
const collapse = (text: string) => text.replace(/\s+/gu, " ").trim();
/** "@handle · Today" with the empty parts left out. */
const joinDot = (...parts: string[]) => parts.map((part) => part.trim()).filter(Boolean).join(" · ");

// TODO(marks): replace with kit/marks after wave-1 merge
/** A simplified X mark on a 24-unit grid, `size` px tall: one heavy diagonal and a light one broken around it. */
function xMarkPath(size: number): PathCmd[] {
  const k = size / 24;
  const at = (points: [number, number][]) => polygonPath(points.map(([x, y]) => [x * k, y * k] as [number, number]));
  return [
    ...at([[-9.4, -10], [-3.8, -10], [9.4, 10], [3.8, 10]]),
    ...at([[7, -10], [9.4, -10], [3.9, -3.4], [1.6, -3.4]]),
    ...at([[-3.9, 3.4], [-1.6, 3.4], [-7, 10], [-9.4, 10]]),
  ];
}

const still = (x: number, y: number): Track => ({ x: [[0, x]], y: [[0, y]] });

/** A shape piece whose path is drawn around its rest point. */
function shape(id: string, z: number, fromMs: number, toMs: number, path: PathCmd[], colour: string, track: Track, clip?: Clip): ShapePiece {
  return { id, kind: "shape", z, fromMs, toMs, track, path, fill: { colour }, ...(clip ? { clip } : {}) };
}

/** A track that enters with `enter` and leaves with `exit`, its exit fade moved to `fadeOut` (a slide that fades early). */
function slideTrack(rest: { x: number; y: number }, enter: Step, exit: Step, fadeOut: Beat): Track {
  const track = moveTrack(rest, enter, exit);
  return { ...track, o: fadeFrames({ startMs: enter.beat.startMs, durMs: enter.beat.durMs * enter.move.fadeShare }, fadeOut) };
}

/** One placed line of a block: its left edge (visual) and baseline at rest. */
interface PlacedLine {
  readonly line: TextBlockLine;
  readonly index: number;
  readonly left: number;
  readonly baseline: number;
  readonly anchorX: number;
  readonly anchor: "baseline-left" | "baseline-center";
}

function placeLines(block: TextBlock, x1: number, x2: number, top: number, align: "start" | "center" = "start"): PlacedLine[] {
  return block.lines.map((line, index) => {
    const at = lineAnchor(line, align, x1, x2);
    const left = at.anchor === "baseline-center" ? at.x - line.width / 2 : at.x;
    return { line, index, left, baseline: top + line.baseline, anchorX: at.x, anchor: at.anchor };
  });
}

interface HighlightStyle {
  /** `marker`: a plate behind the phrase; `underline`: a bar under it; `ink`: recoloured glyphs only. */
  readonly kind: "marker" | "underline" | "ink";
  readonly fill: string;
  /** Colour of the phrase's glyphs once revealed. */
  readonly textColour: string;
}

interface Highlight {
  /** The clip each line's original text needs (keeps it out of the revealed span), by line index. */
  readonly restClips: ReadonlyMap<number, Clip>;
  /** Where the last span ends at rest (for a selection handle), canvas px. */
  readonly end: { readonly x: number; readonly top: number; readonly bottom: number } | null;
  readonly pieces: Piece[];
}

/**
 * A highlight over `spans` of `placed` lines: a marker, underline or recoloured run per span, wiped in
 * from the reading side span after span over `wipe`, and wiped out over `unwipe`. The spans must sit
 * on lines that are still for the whole of `[wipe.startMs, unwipe end)`.
 */
function highlight(
  ctx: Ctx,
  id: string,
  block: TextBlock,
  placed: readonly PlacedLine[],
  spans: readonly { line: number; x1: number; x2: number; text: string }[],
  style: HighlightStyle,
  wipe: Beat,
  unwipe: Beat,
): Highlight {
  const { u, input } = ctx;
  const size = block.sizePx;
  const cap = block.font.capHeight * size;
  const restClips = new Map<number, Clip>();
  const pieces: Piece[] = [];
  const beats = splitBeat(wipe, spans.map((span) => span.x2 - span.x1));
  const toMs = unwipe.startMs + unwipe.durMs;
  let end: Highlight["end"] = null;
  spans.forEach((span, index) => {
    const at = placed[span.line];
    if (!at) return;
    const rtl = at.line.direction === "rtl";
    const padX = style.kind === "marker" ? 0.16 * size : 0.02 * size;
    const x1 = at.left + span.x1 - padX;
    const x2 = at.left + span.x2 + padX;
    const markerBox = style.kind === "marker"
      ? { x1, x2, y1: at.baseline - cap - 0.2 * size, y2: at.baseline + 0.26 * size }
      : { x1, x2, y1: at.baseline + 0.12 * size, y2: at.baseline + 0.12 * size + Math.max(4 * u, 0.09 * size) };
    const glyphBox = style.kind === "marker" ? markerBox : { x1, x2, y1: at.baseline - cap - 0.32 * size, y2: at.baseline + 0.3 * size };
    const side = rtl ? "right" : "left";
    const beat = beats[index]!;
    // Out from the far side, in reverse order, so the last span to arrive is the first to go.
    const out = { startMs: unwipe.startMs, durMs: unwipe.durMs };
    const glyphs = revealClips(glyphBox, side, beat, out);
    restClips.set(span.line, glyphs.rest);
    if (style.kind !== "ink") {
      const plate = revealClips(markerBox, side, beat, out).cover;
      const w = markerBox.x2 - markerBox.x1;
      const h = markerBox.y2 - markerBox.y1;
      const path = roundedRectPath(-w / 2, -h / 2, w, h, style.kind === "marker" ? Math.min(h / 2, 0.16 * size) : h / 2);
      pieces.push(shape(`${id}:mark:${index}`, Z.marker, beat.startMs, toMs, path, style.fill, still((x1 + x2) / 2, (markerBox.y1 + markerBox.y2) / 2), plate));
    }
    pieces.push({
      ...blockTextPiece(block, {
        id: `${id}:ink:${index}`,
        z: Z.overlay,
        fromMs: beat.startMs,
        toMs,
        text: at.line.text,
        fill: style.textColour,
        anchor: at.anchor,
        track: still(at.anchorX, at.baseline),
        language: input.language,
      }),
      clip: glyphs.cover,
    });
    end = { x: rtl ? x1 : x2, top: markerBox.y1, bottom: style.kind === "marker" ? markerBox.y2 : at.baseline + 0.26 * size };
  });
  return { restClips, end, pieces };
}

/** Line pieces of a block entering one after another with `enter(index)` and leaving with `exit`. */
function linePieces(
  ctx: Ctx,
  id: string,
  block: TextBlock,
  placed: readonly PlacedLine[],
  colour: string,
  enter: (index: number) => Step,
  exit: Step,
  restClips?: ReadonlyMap<number, Clip>,
  fadeOut?: Beat,
): Piece[] {
  return placed.map((at) => {
    const step = enter(at.index);
    const rest = { x: at.anchorX, y: at.baseline };
    const clip = restClips?.get(at.index);
    return {
      ...blockTextPiece(block, {
        id: `${id}:${at.index}`,
        z: Z.text,
        fromMs: step.beat.startMs,
        toMs: ctx.input.toMs,
        text: at.line.text,
        fill: colour,
        anchor: at.anchor,
        track: fadeOut ? slideTrack(rest, step, exit, fadeOut) : moveTrack(rest, step, exit),
        language: ctx.input.language,
      }),
      ...(clip ? { clip } : {}),
    };
  });
}

/**
 * A single-line text piece at a rest baseline, on the card's reading side (`rtl`) whatever the
 * line's own direction: a left-to-right handle in a right-to-left card sits under the name.
 */
function singleLine(ctx: Ctx, rtl: boolean, id: string, block: TextBlock, x1: number, x2: number, baseline: number, colour: string, enter: Step, exit: Step, fadeOut?: Beat): Piece[] {
  const line = block.lines[0];
  if (!line) return [];
  const at = lineAnchor(line, "start", rtl ? x2 - line.width : x1, rtl ? x2 : x1 + line.width);
  const rest = { x: at.x, y: baseline };
  return [blockTextPiece(block, {
    id,
    z: Z.text,
    fromMs: enter.beat.startMs,
    toMs: ctx.input.toMs,
    text: line.text,
    fill: colour,
    anchor: at.anchor,
    track: fadeOut ? slideTrack(rest, enter, exit, fadeOut) : moveTrack(rest, enter, exit),
    language: ctx.input.language,
  })];
}

/** The avatar's placeholder (or image slot), popping in and leaving with `exit` (layered: the initials go first). */
function avatarPieces(ctx: Ctx, at: { x: number; y: number }, diameter: number, enter: Beat, exit: Step, slide?: Beat): Piece[] {
  const geometry = moveTrack(at, { move: pop(0.4), beat: enter }, exit);
  const fadeIn = { startMs: enter.startMs, durMs: enter.durMs * 0.7 };
  const layered = layeredTracks(geometry, fadeIn, slide ?? exit.beat);
  return avatar({
    id: "avatar",
    z: Z.avatar,
    fromMs: enter.startMs,
    toMs: ctx.input.toMs,
    x: at.x,
    y: at.y,
    diameter,
    name: field(ctx.input, "name"),
    slot: "avatar",
    image: ctx.input.images.avatar ?? null,
    fill: ctx.accent,
    ink: contrastText(ctx.accent),
    font: ctx.bodyBold,
    track: layered.backing,
    inkTrack: layered.foreground,
    language: ctx.input.language,
  }, ctx.input.measure).pieces;
}

/** A name over a sub line, vertically centred on `centreY`; returns the two baselines. */
function stackedBaselines(name: TextBlock, sub: TextBlock, centreY: number, gap: number): { name: number; sub: number } {
  const nameCap = name.lines.length > 0 ? name.font.capHeight * name.sizePx : 0;
  const subCap = sub.lines.length > 0 ? sub.font.capHeight * sub.sizePx : 0;
  const height = nameCap + subCap + (nameCap > 0 && subCap > 0 ? gap : 0);
  const top = centreY - height / 2;
  return { name: top + nameCap, sub: top + height };
}

/** The card: lifts and settles, opaque before any content lands on it; leaves after its content. */
function cardPiece(ctx: Ctx, width: number, height: number, radius: number, enter: Step, exit: Step, track?: Track): Piece {
  return panel({
    id: "card",
    z: Z.card,
    fromMs: ctx.input.fromMs,
    toMs: ctx.input.toMs,
    width,
    height,
    radius,
    fill: ctx.panel,
    shadow: softShadow(ctx.u, 0.3),
    track: track ?? moveTrack(ctx.centre, enter, exit),
  });
}

const lift = (u: number, distance: number): Move => ({ ...combine(rise(distance * u), fadeScale(0.95)), fadeShare: 0.35 });

/** The phrase's spans in `block`; when it is not in the post, null (it then gets its own line). */
function bodySpans(ctx: Ctx, block: TextBlock, phrase: string) {
  const spans = phraseSpans(block, phrase, ctx.input.measure);
  return spans.length > 0 ? spans : null;
}

/** Every line of a block wholly highlighted (the phrase drawn as its own emphasis line). */
const wholeLines = (block: TextBlock) => block.lines.map((line, index) => ({ line: index, x1: 0, x2: line.width, text: line.text }));

// ─── Twitter post ─────────────────────────────────────────────────────────

const TWEET = {
  card: { width: 820, minWidth: 560, radius: 36, padX: 46, padY: 42 },
  avatar: { diameter: 84, gap: 22 },
  name: { size: 38, min: 28 },
  handle: { size: 30, min: 24, gap: 20 },
  mark: { size: 40, gap: 30 },
  body: { gap: 30, size: 42, min: 34, lines: 6, lineHeight: 1.32 },
  emphasis: { gap: 18, size: 42, min: 32, lines: 2, lineHeight: 1.24 },
  meta: { gap: 28, size: 28, min: 22 },
  timing: { introMs: 800, outroMs: 320 },
} as const;

function twitterPostClassic(input: GraphicBuildInput): GraphicBuildResult {
  const L = TWEET;
  const ctx = context(input, L.timing);
  const { u, ph, centre, measure } = { ...ctx, measure: input.measure };
  const inner = (L.card.width - 2 * L.card.padX) * u;
  const headerText = inner - (L.avatar.diameter + L.avatar.gap + L.mark.size + L.mark.gap) * u;
  const nameBlock = textBlock({ text: field(input, "name"), font: ctx.titleBold, sizePx: L.name.size * u, minSizePx: L.name.min * u, maxWidth: headerText }, measure);
  const handleBlock = textBlock({ text: field(input, "handle"), font: ctx.body, sizePx: L.handle.size * u, minSizePx: L.handle.min * u, maxWidth: headerText }, measure);
  const bodyBlock = textBlock({ text: field(input, "body"), font: ctx.body, sizePx: L.body.size * u, minSizePx: L.body.min * u, maxWidth: inner, maxLines: L.body.lines, lineHeight: L.body.lineHeight }, measure);
  const phrase = collapse(field(input, "highlight"));
  const inBody = bodySpans(ctx, bodyBlock, phrase);
  const emphasisBlock = textBlock(
    { text: inBody ? "" : phrase, font: ctx.titleBold, sizePx: L.emphasis.size * u, minSizePx: L.emphasis.min * u, maxWidth: inner - 0.4 * L.emphasis.size * u, maxLines: L.emphasis.lines, lineHeight: L.emphasis.lineHeight },
    measure,
  );
  const metaBlock = textBlock({ text: field(input, "meta"), font: ctx.body, sizePx: L.meta.size * u, minSizePx: L.meta.min * u, maxWidth: inner }, measure);

  const header = L.avatar.diameter * u;
  let cursor = header;
  const bodyTop = bodyBlock.lines.length > 0 ? cursor + L.body.gap * u : cursor;
  if (bodyBlock.lines.length > 0) cursor = bodyTop + bodyBlock.height;
  const emphasisTop = emphasisBlock.lines.length > 0 ? cursor + (bodyBlock.lines.length > 0 ? L.emphasis.gap : L.body.gap) * u : cursor;
  if (emphasisBlock.lines.length > 0) cursor = emphasisTop + emphasisBlock.height;
  const metaTop = metaBlock.lines.length > 0 ? cursor + L.meta.gap * u : cursor;
  if (metaBlock.lines.length > 0) cursor = metaTop + metaBlock.height;
  const contentHeight = cursor;

  const rowWidth = Math.max(
    (L.avatar.diameter + L.avatar.gap + L.mark.size + L.mark.gap) * u + Math.max(nameBlock.width, handleBlock.width),
    bodyBlock.width,
    emphasisBlock.width + 0.4 * L.emphasis.size * u,
    metaBlock.width,
  );
  const cardWidth = Math.min(L.card.width * u, Math.max(L.card.minWidth * u, rowWidth + 2 * L.card.padX * u));
  const cardHeight = contentHeight + 2 * L.card.padY * u;
  const innerWidth = cardWidth - 2 * L.card.padX * u;
  const left = centre.x - innerWidth / 2;
  const right = centre.x + innerWidth / 2;
  const top = centre.y - contentHeight / 2;
  const rtl = (bodyBlock.lines.length > 0 ? bodyBlock.direction : nameBlock.direction) === "rtl";
  const start = (offset: number) => (rtl ? right - offset : left + offset);

  const exitBeat = outroSpan(ph, 0.3, 0.62);
  const contentExit: Step = { move: combine(sink(10 * u), fade()), beat: exitBeat };
  const unwipe = outroSpan(ph, 0, 0.3);
  const enter = (from: number, to: number, move: Move = rise(16 * u)): Step => ({ move, beat: introSpan(ph, from, to) });

  ctx.pieces.push(cardPiece(ctx, cardWidth, cardHeight, L.card.radius * u, { move: lift(u, 40), beat: introSpan(ph, 0, 0.5) }, { move: shrink(0.94), beat: outroSpan(ph, 0.62, 1) }));

  const avatarAt = { x: start((L.avatar.diameter / 2) * u), y: top + header / 2 };
  ctx.pieces.push(...avatarPieces(ctx, avatarAt, L.avatar.diameter * u, introSpan(ph, 0.18, 0.55), contentExit));

  const textX1 = rtl ? left + (L.mark.size + L.mark.gap) * u : left + (L.avatar.diameter + L.avatar.gap) * u;
  const textX2 = rtl ? right - (L.avatar.diameter + L.avatar.gap) * u : right - (L.mark.size + L.mark.gap) * u;
  const baselines = stackedBaselines(nameBlock, handleBlock, avatarAt.y, L.handle.gap * u);
  // The name over the handle (their ink boxes can meet): they fade in turn.
  ctx.pieces.push(...inTurn([...singleLine(ctx, rtl, "name", nameBlock, textX1, textX2, baselines.name, ctx.ink, enter(0.22, 0.55), contentExit), ...singleLine(ctx, rtl, "handle", handleBlock, textX1, textX2, baselines.sub, ctx.muted, enter(0.26, 0.58), contentExit)], introSpan(ph, 0.22, 0.58), contentExit.beat));

  const markAt = { x: rtl ? left + (L.mark.size / 2) * u : right - (L.mark.size / 2) * u, y: avatarAt.y };
  const markTrack = moveTrack(markAt, enter(0.3, 0.6, pop(0.5)), contentExit);
  ctx.pieces.push(shape("mark", Z.mark, introSpan(ph, 0.3, 0.6).startMs, input.toMs, xMarkPath(L.mark.size * u), ctx.ink, markTrack));

  const wipe = introSpan(ph, 0.68, 1);
  const marker: HighlightStyle = { kind: "marker", fill: ctx.accent, textColour: contrastText(ctx.accent, ctx.panel, ctx.ink) };
  const bodyPlaced = placeLines(bodyBlock, left, right, top + bodyTop);
  const emphasisPlaced = placeLines(emphasisBlock, rtl ? left : left + 0.2 * L.emphasis.size * u, rtl ? right - 0.2 * L.emphasis.size * u : right, top + emphasisTop);
  const lit = inBody
    ? highlight(ctx, "phrase", bodyBlock, bodyPlaced, inBody, marker, wipe, unwipe)
    : highlight(ctx, "phrase", emphasisBlock, emphasisPlaced, wholeLines(emphasisBlock), marker, wipe, unwipe);
  const lineEnter = (index: number) => enter(Math.min(0.3 + 0.05 * index, 0.45), Math.min(0.3 + 0.05 * index, 0.45) + 0.22);
  // Body, emphasis and meta lines are neighbours (their ink boxes can meet): they fade in turn.
  ctx.pieces.push(
    ...inTurn(
      [
        ...linePieces(ctx, "body", bodyBlock, bodyPlaced, ctx.ink, lineEnter, contentExit, inBody ? lit.restClips : undefined),
        ...linePieces(ctx, "emphasis", emphasisBlock, emphasisPlaced, ctx.ink, (index) => enter(0.42 + 0.04 * index, 0.66), contentExit, inBody ? undefined : lit.restClips),
        ...singleLine(ctx, rtl, "meta", metaBlock, left, right, top + metaTop + (metaBlock.lines[0]?.baseline ?? 0), ctx.muted, enter(0.42, 0.66, combine(rise(10 * u), fade())), contentExit),
      ],
      introSpan(ph, 0.3, 0.68),
      contentExit.beat,
    ),
  );
  ctx.pieces.push(...lit.pieces);

  return { pieces: ctx.pieces, box: restBox(ctx.pieces, measure, ph, centre) };
}

// ─── Tweet highlight ──────────────────────────────────────────────────────

const QUOTE = {
  card: { width: 820, minWidth: 560, radius: 36, padX: 48, padY: 60 },
  phrase: { size: 74, min: 50, lines: 3, lineHeight: 1.24 },
  body: { gap: 34, size: 34, min: 28, lines: 6, lineHeight: 1.34 },
  footer: { gap: 36, avatar: 64, avatarGap: 18, name: 32, nameMin: 24, sub: 26, subMin: 20, subGap: 14 },
  handle: { stem: 4, dot: 20 },
  timing: { introMs: 800, outroMs: 320 },
} as const;

function tweetHighlightClassic(input: GraphicBuildInput): GraphicBuildResult {
  const L = QUOTE;
  const ctx = context(input, L.timing);
  const { u, ph, centre } = ctx;
  const measure = input.measure;
  const inner = (L.card.width - 2 * L.card.padX) * u;
  const body = field(input, "body");
  const phrase = collapse(field(input, "highlight"));
  // The phrase leads; with no phrase the post itself is the excerpt (and is not repeated below).
  const lead = phrase || body;
  // Room at the end of each line for the marker's padding and the selection handle.
  const leadWidth = inner - (L.handle.dot + 0.32 * L.phrase.size) * u;
  const phraseBlock = textBlock({ text: lead, font: ctx.titleBold, sizePx: L.phrase.size * u, minSizePx: L.phrase.min * u, maxWidth: leadWidth, maxLines: L.phrase.lines, lineHeight: L.phrase.lineHeight }, measure);
  const bodyBlock = textBlock({ text: phrase ? body : "", font: ctx.body, sizePx: L.body.size * u, minSizePx: L.body.min * u, maxWidth: inner, maxLines: L.body.lines, lineHeight: L.body.lineHeight }, measure);
  const footerText = inner - (L.footer.avatar + L.footer.avatarGap) * u;
  const nameBlock = textBlock({ text: field(input, "name"), font: ctx.titleBold, sizePx: L.footer.name * u, minSizePx: L.footer.nameMin * u, maxWidth: footerText }, measure);
  const subBlock = textBlock({ text: joinDot(field(input, "handle"), field(input, "meta")), font: ctx.body, sizePx: L.footer.sub * u, minSizePx: L.footer.subMin * u, maxWidth: footerText }, measure);

  let cursor = 0;
  const phraseTop = 0;
  if (phraseBlock.lines.length > 0) cursor = phraseBlock.height;
  const bodyTop = bodyBlock.lines.length > 0 ? cursor + (cursor > 0 ? L.body.gap * u : 0) : cursor;
  if (bodyBlock.lines.length > 0) cursor = bodyTop + bodyBlock.height;
  const footerTop = cursor > 0 ? cursor + L.footer.gap * u : 0;
  const contentHeight = footerTop + L.footer.avatar * u;

  const rowWidth = Math.max(phraseBlock.width + (L.handle.dot + 0.32 * L.phrase.size) * u, bodyBlock.width, (L.footer.avatar + L.footer.avatarGap) * u + Math.max(nameBlock.width, subBlock.width));
  const cardWidth = Math.min(L.card.width * u, Math.max(L.card.minWidth * u, rowWidth + 2 * L.card.padX * u));
  const cardHeight = contentHeight + 2 * L.card.padY * u;
  const innerWidth = cardWidth - 2 * L.card.padX * u;
  const left = centre.x - innerWidth / 2;
  const right = centre.x + innerWidth / 2;
  const top = centre.y - contentHeight / 2;
  const rtl = (phraseBlock.lines.length > 0 ? phraseBlock.direction : nameBlock.direction) === "rtl";
  const start = (offset: number) => (rtl ? right - offset : left + offset);
  // The marker's padding stays inside the text column.
  const pad = 0.16 * phraseBlock.sizePx;

  const contentExit: Step = { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0.3, 0.62) };
  const unwipe = outroSpan(ph, 0, 0.3);
  const enter = (from: number, to: number, move: Move = rise(18 * u)): Step => ({ move, beat: introSpan(ph, from, to) });

  ctx.pieces.push(cardPiece(ctx, cardWidth, cardHeight, L.card.radius * u, { move: lift(u, 40), beat: introSpan(ph, 0, 0.5) }, { move: shrink(0.94), beat: outroSpan(ph, 0.62, 1) }));

  const phrasePlaced = placeLines(phraseBlock, left + pad, right - pad, top + phraseTop);
  const marker: HighlightStyle = { kind: "marker", fill: ctx.accent, textColour: contrastText(ctx.accent, ctx.panel, ctx.ink) };
  const lit = highlight(ctx, "phrase", phraseBlock, phrasePlaced, wholeLines(phraseBlock), marker, introSpan(ph, 0.66, 0.92), unwipe);
  const leadLines = linePieces(ctx, "lead", phraseBlock, phrasePlaced, ctx.ink, (index) => enter(0.2 + 0.06 * index, Math.min(0.64, 0.44 + 0.06 * index)), contentExit, lit.restClips);
  ctx.pieces.push(...lit.pieces);

  if (lit.end) {
    // A selection handle: a stem at the marker's end with a dot on top, popping as the wipe lands.
    const { end } = lit;
    const stem = L.handle.stem * u;
    const dot = L.handle.dot * u;
    const height = end.bottom - end.top;
    const path: PathCmd[] = [...roundedRectPath(-stem / 2, -height / 2, stem, height, stem / 2), ...dotPath(dot / 2).map((command): PathCmd => (command[0] === "Z" ? command : command[0] === "C" ? ["C", command[1], command[2] - height / 2, command[3], command[4] - height / 2, command[5], command[6] - height / 2] : [command[0], command[1], command[2] - height / 2]))];
    // The pivot is the dot (the path's anchor is the stem's centre).
    const at = { x: end.x, y: (end.top + end.bottom) / 2 - height / 2 };
    const beat = introSpan(ph, 0.88, 1);
    const track = moveTrack(at, { move: pop(0.3), beat }, { move: shrink(0.6), beat: outroSpan(ph, 0, 0.2) });
    ctx.pieces.push({ ...shape("selection", Z.overlay, beat.startMs, outroSpan(ph, 0, 0.2).startMs + outroSpan(ph, 0, 0.2).durMs, path, ctx.accent, track), origin: { dx: 0, dy: -height / 2 } });
  }

  const bodyPlaced = placeLines(bodyBlock, left, right, top + bodyTop);
  const bodyLines = linePieces(ctx, "body", bodyBlock, bodyPlaced, mutedText(ctx.ink, ctx.panel, 0.28), (index) => enter(Math.min(0.34 + 0.03 * index, 0.42), Math.min(0.34 + 0.03 * index, 0.42) + 0.24, combine(rise(12 * u), fade())), contentExit);
  // The lead's lines and the body's are neighbours (their ink boxes can meet): they fade in turn.
  ctx.pieces.push(...inTurn([...leadLines, ...bodyLines], introSpan(ph, 0.2, 0.66), contentExit.beat));

  const avatarAt = { x: start((L.footer.avatar / 2) * u), y: top + footerTop + (L.footer.avatar / 2) * u };
  ctx.pieces.push(...avatarPieces(ctx, avatarAt, L.footer.avatar * u, introSpan(ph, 0.4, 0.7), contentExit));
  const textX1 = rtl ? left : left + (L.footer.avatar + L.footer.avatarGap) * u;
  const textX2 = rtl ? right - (L.footer.avatar + L.footer.avatarGap) * u : right;
  const baselines = stackedBaselines(nameBlock, subBlock, avatarAt.y, L.footer.subGap * u);
  // The name over the sub (their ink boxes can meet): they fade in turn.
  ctx.pieces.push(...inTurn([...singleLine(ctx, rtl, "name", nameBlock, textX1, textX2, baselines.name, ctx.ink, enter(0.42, 0.68, rise(12 * u)), contentExit), ...singleLine(ctx, rtl, "sub", subBlock, textX1, textX2, baselines.sub, ctx.muted, enter(0.58, 0.8, rise(12 * u)), contentExit)], introSpan(ph, 0.42, 0.8), contentExit.beat));

  return { pieces: ctx.pieces, box: restBox(ctx.pieces, measure, ph, centre) };
}

// ─── Text tweet ───────────────────────────────────────────────────────────

const SPACIOUS = {
  card: { width: 840, minWidth: 600, radius: 36, padX: 48, padY: 44 },
  avatar: { diameter: 88, gap: 22 },
  name: { size: 38, min: 28 },
  sub: { size: 30, min: 22, gap: 14 },
  menu: { radius: 4.5, spacing: 15, width: 40, gap: 28 },
  body: { gap: 32, size: 46, min: 34, lines: 6, lineHeight: 1.3 },
  emphasis: { gap: 16, size: 46, min: 32, lines: 2, lineHeight: 1.24 },
  actions: { gap: 36, size: 40, spacing: 108 },
  timing: { introMs: 800, outroMs: 360 },
} as const;

const ACTIONS: readonly IconName[] = ["comment", "heart", "share"];

function textTweetClassic(input: GraphicBuildInput): GraphicBuildResult {
  const L = SPACIOUS;
  const ctx = context(input, L.timing);
  const { u, ph, centre } = ctx;
  const measure = input.measure;
  const inner = (L.card.width - 2 * L.card.padX) * u;
  const headerText = inner - (L.avatar.diameter + L.avatar.gap + L.menu.width + L.menu.gap) * u;
  const nameBlock = textBlock({ text: field(input, "name"), font: ctx.titleBold, sizePx: L.name.size * u, minSizePx: L.name.min * u, maxWidth: headerText }, measure);
  const subBlock = textBlock({ text: joinDot(field(input, "handle"), field(input, "meta")), font: ctx.body, sizePx: L.sub.size * u, minSizePx: L.sub.min * u, maxWidth: headerText }, measure);
  const bodyBlock = textBlock({ text: field(input, "body"), font: ctx.body, sizePx: L.body.size * u, minSizePx: L.body.min * u, maxWidth: inner, maxLines: L.body.lines, lineHeight: L.body.lineHeight }, measure);
  const phrase = collapse(field(input, "highlight"));
  const inBody = bodySpans(ctx, bodyBlock, phrase);
  const emphasisBlock = textBlock({ text: inBody ? "" : phrase, font: ctx.titleBold, sizePx: L.emphasis.size * u, minSizePx: L.emphasis.min * u, maxWidth: inner, maxLines: L.emphasis.lines, lineHeight: L.emphasis.lineHeight }, measure);

  const header = L.avatar.diameter * u;
  let cursor = header;
  const bodyTop = bodyBlock.lines.length > 0 ? cursor + L.body.gap * u : cursor;
  if (bodyBlock.lines.length > 0) cursor = bodyTop + bodyBlock.height;
  const emphasisTop = emphasisBlock.lines.length > 0 ? cursor + (bodyBlock.lines.length > 0 ? L.emphasis.gap : L.body.gap) * u : cursor;
  if (emphasisBlock.lines.length > 0) cursor = emphasisTop + emphasisBlock.height;
  const actionsY = cursor + (L.actions.gap + L.actions.size / 2) * u;
  const contentHeight = actionsY + (L.actions.size / 2) * u;

  const rowWidth = Math.max((L.avatar.diameter + L.avatar.gap + L.menu.width + L.menu.gap) * u + Math.max(nameBlock.width, subBlock.width), bodyBlock.width, emphasisBlock.width);
  const cardWidth = Math.min(L.card.width * u, Math.max(L.card.minWidth * u, rowWidth + 2 * L.card.padX * u));
  const cardHeight = contentHeight + 2 * L.card.padY * u;
  const innerWidth = cardWidth - 2 * L.card.padX * u;
  const left = centre.x - innerWidth / 2;
  const right = centre.x + innerWidth / 2;
  const top = centre.y - contentHeight / 2;
  const rtl = (bodyBlock.lines.length > 0 ? bodyBlock.direction : nameBlock.direction) === "rtl";
  const start = (offset: number) => (rtl ? right - offset : left + offset);

  // One downward slide: the phrase colour wipes back first, then everything slides together, the
  // content fading early and the card last (never two translucent layers at once).
  const unwipe = outroSpan(ph, 0, 0.22);
  const slideBeat = outroSpan(ph, 0.22, 1);
  const slide = sink(70 * u);
  const contentFade = outroSpan(ph, 0.22, 0.55);
  const contentExit: Step = { move: { ...slide, fadeShare: 1 }, beat: slideBeat };
  const enter = (from: number, to: number, move: Move = rise(16 * u)): Step => ({ move, beat: introSpan(ph, from, to) });

  const cardEnter: Step = { move: lift(u, 36), beat: introSpan(ph, 0, 0.45) };
  const cardTrack = slideTrack(centre, cardEnter, contentExit, outroSpan(ph, 0.55, 1));
  ctx.pieces.push(cardPiece(ctx, cardWidth, cardHeight, L.card.radius * u, cardEnter, contentExit, cardTrack));

  const avatarAt = { x: start((L.avatar.diameter / 2) * u), y: top + header / 2 };
  ctx.pieces.push(...avatarPieces(ctx, avatarAt, L.avatar.diameter * u, introSpan(ph, 0.15, 0.5), contentExit, contentFade));

  const textX1 = rtl ? left + (L.menu.width + L.menu.gap) * u : left + (L.avatar.diameter + L.avatar.gap) * u;
  const textX2 = rtl ? right - (L.avatar.diameter + L.avatar.gap) * u : right - (L.menu.width + L.menu.gap) * u;
  const baselines = stackedBaselines(nameBlock, subBlock, avatarAt.y, L.sub.gap * u);
  // The name over the sub (their ink boxes can meet): they fade in turn.
  ctx.pieces.push(...inTurn([...singleLine(ctx, rtl, "name", nameBlock, textX1, textX2, baselines.name, ctx.ink, enter(0.2, 0.5), contentExit, contentFade), ...singleLine(ctx, rtl, "sub", subBlock, textX1, textX2, baselines.sub, ctx.muted, enter(0.24, 0.54), contentExit, contentFade)], introSpan(ph, 0.2, 0.54), contentFade));

  // A "more" menu: three dots in one path.
  const menuAt = { x: rtl ? left + (L.menu.width / 2) * u : right - (L.menu.width / 2) * u, y: top + (L.menu.radius + 6) * u };
  const menuPath = [-1, 0, 1].flatMap((k) => dotPath(L.menu.radius * u).map((command): PathCmd => (command[0] === "Z" ? command : command[0] === "C" ? ["C", command[1] + k * L.menu.spacing * u, command[2], command[3] + k * L.menu.spacing * u, command[4], command[5] + k * L.menu.spacing * u, command[6]] : [command[0], command[1] + k * L.menu.spacing * u, command[2]])));
  const menuEnter = enter(0.28, 0.55, combine(rise(8 * u), fade()));
  ctx.pieces.push(shape("menu", Z.mark, menuEnter.beat.startMs, input.toMs, menuPath, ctx.muted, slideTrack(menuAt, menuEnter, contentExit, contentFade)));

  const bodyPlaced = placeLines(bodyBlock, left, right, top + bodyTop);
  const emphasisPlaced = placeLines(emphasisBlock, left, right, top + emphasisTop);
  const lit = inBody ? highlight(ctx, "phrase", bodyBlock, bodyPlaced, inBody, { kind: "ink", fill: ctx.accent, textColour: ctx.accent }, introSpan(ph, 0.7, 1), unwipe) : null;
  const lineEnter = (index: number) => enter(Math.min(0.3 + 0.05 * index, 0.45), Math.min(0.3 + 0.05 * index, 0.45) + 0.22);
  // Body and emphasis lines are neighbours (their ink boxes can meet): they fade in turn. Not in the
  // post, the phrase is its own accent line under it.
  ctx.pieces.push(
    ...inTurn(
      [
        ...linePieces(ctx, "body", bodyBlock, bodyPlaced, ctx.ink, lineEnter, contentExit, lit?.restClips, contentFade),
        ...linePieces(ctx, "emphasis", emphasisBlock, emphasisPlaced, ctx.accent, (index) => enter(0.44 + 0.04 * index, 0.7), contentExit, undefined, contentFade),
      ],
      introSpan(ph, 0.3, 0.7),
      contentFade,
    ),
  );
  if (lit) ctx.pieces.push(...lit.pieces);

  ACTIONS.forEach((name, index) => {
    const drawing = icon(name, L.actions.size * u);
    const offset = (L.actions.size / 2 + index * L.actions.spacing) * u;
    const at = { x: start(offset), y: top + actionsY };
    const step = enter(0.5 + 0.06 * index, 0.8 + 0.06 * index, pop(0.5));
    ctx.pieces.push(shape(`action:${name}`, Z.mark, step.beat.startMs, input.toMs, drawing.body, ctx.muted, slideTrack(at, step, contentExit, contentFade)));
  });

  return { pieces: ctx.pieces, box: restBox(ctx.pieces, measure, ph, centre) };
}

// ─── Dark post card ───────────────────────────────────────────────────────

const SLAB = {
  card: { width: 760, minWidth: 540, radius: 30, padX: 40, padY: 38 },
  avatar: { diameter: 64, gap: 18 },
  name: { size: 34, min: 26 },
  sub: { size: 26, min: 20, gap: 14 },
  body: { gap: 26, size: 40, min: 32, lines: 6, lineHeight: 1.32 },
  emphasis: { gap: 14, size: 40, min: 30, lines: 2, lineHeight: 1.26 },
  actions: { gap: 30, size: 32, spacing: 92 },
  timing: { introMs: 800, outroMs: 340 },
} as const;

const SLAB_ACTIONS: readonly IconName[] = ["comment", "share", "heart"];

function darkPostCard(input: GraphicBuildInput): GraphicBuildResult {
  const L = SLAB;
  const ctx = context(input, L.timing);
  const { u, ph, centre } = ctx;
  const measure = input.measure;
  const inner = (L.card.width - 2 * L.card.padX) * u;
  const headerText = inner - (L.avatar.diameter + L.avatar.gap) * u;
  const nameBlock = textBlock({ text: field(input, "name"), font: ctx.titleBold, sizePx: L.name.size * u, minSizePx: L.name.min * u, maxWidth: headerText }, measure);
  const subBlock = textBlock({ text: joinDot(field(input, "handle"), field(input, "meta")), font: ctx.body, sizePx: L.sub.size * u, minSizePx: L.sub.min * u, maxWidth: headerText }, measure);
  const bodyBlock = textBlock({ text: field(input, "body"), font: ctx.body, sizePx: L.body.size * u, minSizePx: L.body.min * u, maxWidth: inner, maxLines: L.body.lines, lineHeight: L.body.lineHeight }, measure);
  const phrase = collapse(field(input, "highlight"));
  const inBody = bodySpans(ctx, bodyBlock, phrase);
  const emphasisBlock = textBlock({ text: inBody ? "" : phrase, font: ctx.titleBold, sizePx: L.emphasis.size * u, minSizePx: L.emphasis.min * u, maxWidth: inner, maxLines: L.emphasis.lines, lineHeight: L.emphasis.lineHeight }, measure);

  const header = L.avatar.diameter * u;
  let cursor = header;
  const bodyTop = bodyBlock.lines.length > 0 ? cursor + L.body.gap * u : cursor;
  if (bodyBlock.lines.length > 0) cursor = bodyTop + bodyBlock.height;
  const emphasisTop = emphasisBlock.lines.length > 0 ? cursor + (bodyBlock.lines.length > 0 ? L.emphasis.gap : L.body.gap) * u : cursor;
  if (emphasisBlock.lines.length > 0) cursor = emphasisTop + emphasisBlock.height;
  const actionsY = cursor + (L.actions.gap + L.actions.size / 2) * u;
  const contentHeight = actionsY + (L.actions.size / 2) * u;

  const rowWidth = Math.max((L.avatar.diameter + L.avatar.gap) * u + Math.max(nameBlock.width, subBlock.width), bodyBlock.width, emphasisBlock.width);
  const cardWidth = Math.min(L.card.width * u, Math.max(L.card.minWidth * u, rowWidth + 2 * L.card.padX * u));
  const cardHeight = contentHeight + 2 * L.card.padY * u;
  const innerWidth = cardWidth - 2 * L.card.padX * u;
  const left = centre.x - innerWidth / 2;
  const right = centre.x + innerWidth / 2;
  const top = centre.y - contentHeight / 2;
  const rtl = (bodyBlock.lines.length > 0 ? bodyBlock.direction : nameBlock.direction) === "rtl";
  const start = (offset: number) => (rtl ? right - offset : left + offset);

  // Actions and the phrase go first, then the post and profile, then the card slides down.
  const firstExit: Step = { move: combine(sink(8 * u), fade()), beat: outroSpan(ph, 0, 0.28) };
  const unwipe = outroSpan(ph, 0, 0.28);
  const contentExit: Step = { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0.28, 0.58) };
  const enter = (from: number, to: number, move: Move = rise(14 * u)): Step => ({ move, beat: introSpan(ph, from, to) });

  ctx.pieces.push(cardPiece(ctx, cardWidth, cardHeight, L.card.radius * u, { move: lift(u, 24), beat: introSpan(ph, 0, 0.38) }, { move: sink(40 * u), beat: outroSpan(ph, 0.6, 1) }));

  const avatarAt = { x: start((L.avatar.diameter / 2) * u), y: top + header / 2 };
  ctx.pieces.push(...avatarPieces(ctx, avatarAt, L.avatar.diameter * u, introSpan(ph, 0.15, 0.44), contentExit));
  const textX1 = rtl ? left : left + (L.avatar.diameter + L.avatar.gap) * u;
  const textX2 = rtl ? right - (L.avatar.diameter + L.avatar.gap) * u : right;
  const baselines = stackedBaselines(nameBlock, subBlock, avatarAt.y, L.sub.gap * u);
  // The name over the sub (their ink boxes can meet): they fade in turn.
  ctx.pieces.push(...inTurn([...singleLine(ctx, rtl, "name", nameBlock, textX1, textX2, baselines.name, ctx.ink, enter(0.17, 0.44), contentExit), ...singleLine(ctx, rtl, "sub", subBlock, textX1, textX2, baselines.sub, ctx.muted, enter(0.34, 0.58), contentExit)], introSpan(ph, 0.17, 0.58), contentExit.beat));

  const bodyPlaced = placeLines(bodyBlock, left, right, top + bodyTop);
  const emphasisPlaced = placeLines(emphasisBlock, left, right, top + emphasisTop);
  const style: HighlightStyle = { kind: "underline", fill: ctx.accent, textColour: ctx.accent };
  const wipe = introSpan(ph, 0.84, 1);
  const lit = inBody
    ? highlight(ctx, "phrase", bodyBlock, bodyPlaced, inBody, style, wipe, unwipe)
    : highlight(ctx, "phrase", emphasisBlock, emphasisPlaced, wholeLines(emphasisBlock), style, wipe, unwipe);

  // Stepped masks: each line rises inside its own still window, one after another, opaque all the
  // way. A line the phrase touches swaps to an identical copy (clipped out of the phrase) when the
  // phrase's reveal starts, since a piece has one clip.
  const steppedPieces: Piece[] = [];
  const stepped = (id: string, block: TextBlock, placed: readonly PlacedLine[], colour: string, first: number, highlighted: boolean) => {
    placed.forEach((at) => {
      const size = block.sizePx;
      const from = Math.min(first + 0.08 * at.index, 0.66);
      const beat = introSpan(ph, from, from + 0.18);
      const rest = { x: at.anchorX, y: at.baseline };
      const window = { x1: at.left - 0.1 * size, x2: at.left + at.line.width + 0.1 * size, y1: at.baseline - block.font.capHeight * size - 0.32 * size, y2: at.baseline + 0.3 * size + 12 * u };
      const clip: Clip = { x1: [[beat.startMs, window.x1]], y1: [[beat.startMs, window.y1]], x2: [[beat.startMs, window.x2]], y2: [[beat.startMs, window.y2]] };
      const restClip = highlighted ? lit.restClips.get(at.index) : undefined;
      const swapMs = restClip ? wipe.startMs : input.toMs;
      const masked: Track = { x: [[beat.startMs, rest.x]], y: [[beat.startMs, rest.y + 1.4 * size], [beat.startMs + beat.durMs, rest.y, "outQuint"]] };
      const piece = (suffix: string, fromMs: number, toMs: number, track: Track, pieceClip: Clip) => ({
        ...blockTextPiece(block, { id: `${id}:${at.index}${suffix}`, z: Z.text, fromMs, toMs, text: at.line.text, fill: colour, anchor: at.anchor, track, language: input.language }),
        clip: pieceClip,
      });
      if (!restClip) {
        const exit = moveTrack(rest, null, contentExit);
        // The masked rise, then the shared exit (its first frame starts the outro).
        steppedPieces.push(piece("", beat.startMs, input.toMs, { ...exit, y: [...masked.y!, ...exit.y!] }, clip));
        return;
      }
      ctx.pieces.push(piece(":in", beat.startMs, swapMs, masked, clip));
      steppedPieces.push(piece("", swapMs, input.toMs, moveTrack(rest, null, contentExit), restClip));
    });
  };
  stepped("body", bodyBlock, bodyPlaced, ctx.ink, 0.36, inBody !== null);
  stepped("emphasis", emphasisBlock, emphasisPlaced, ctx.ink, Math.min(0.44 + 0.08 * bodyPlaced.length, 0.66), inBody === null);
  // Opaque on the way in; on the way out neighbouring lines (their ink boxes can meet) fade in turn.
  const lineExits = sequentialFades(contentExit.beat, contentExit.beat, steppedPieces.length);
  steppedPieces.forEach((piece, index) => {
    const out = lineExits[index]!.fadeOut;
    ctx.pieces.push({ ...piece, track: { ...piece.track, o: [[out.startMs, 1], [out.startMs + out.durMs, 0]] } });
  });
  ctx.pieces.push(...lit.pieces);

  SLAB_ACTIONS.forEach((name, index) => {
    const drawing = icon(name, L.actions.size * u);
    const at = { x: start((L.actions.size / 2 + index * L.actions.spacing) * u), y: top + actionsY };
    const step = enter(0.7 + 0.04 * index, 0.86 + 0.04 * index, combine(rise(8 * u), fade()));
    ctx.pieces.push(shape(`action:${name}`, Z.mark, step.beat.startMs, input.toMs, drawing.body, ctx.muted, moveTrack(at, step, firstExit)));
  });

  return { pieces: ctx.pieces, box: restBox(ctx.pieces, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "twitter-post-classic": twitterPostClassic,
  "tweet-highlight-classic": tweetHighlightClassic,
  "text-tweet-classic": textTweetClassic,
  "text-post-dark-post-card": darkPostCard,
};

export const textPostProgram: GraphicProgram = {
  family: "text-post",
  build: (input) => (VARIANTS[input.variant] ?? twitterPostClassic)(input),
};
