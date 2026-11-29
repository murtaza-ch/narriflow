import { arcPath, type Clip, ellipsePath, type Frames, mixColour, type PathCmd, type Piece, roundedRectPath, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  aboutCentre,
  actionGlyph,
  avatar,
  type Beat,
  bellRingArcs,
  blockTextPiece,
  combine,
  contrastText,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  icon,
  introSpan,
  layeredTracks,
  lineAnchor,
  type Move,
  moveTrack,
  mutedText,
  originFor,
  outroSpan,
  panel,
  type Phases,
  phases,
  platformMark,
  popOpaque,
  POINTER_LEAD_MS,
  POINTER_TAIL_MS,
  pointerTap,
  type PressBeat,
  pressBeat,
  restBox,
  rise,
  sequentialFades,
  reversedPath,
  shrink,
  shrinkOpaque,
  sink,
  slide,
  softShadow,
  type Step,
  type TextAlign,
  type TextBlock,
  textBlock,
  type ToggleState,
  toggleButton,
  withPress,
} from "../kit";

/**
 * subscribe-cta: one subscription action with a label change and an optional bell (families.md §9).
 *
 * Every variant shows the action, presses it once early in the reading hold, and resolves to the
 * completed label on a quieter plate (`toggleButton`). The channel and the detail line ride with
 * it: inside the card or dock, or on a small panel tag under the button in the button-only layouts.
 *
 * - `subscribe-card-classic` (OpusClip's Subscribe card): a centred card with a play badge, the
 *   channel and detail, and a full-width pill. The card lifts in, the content follows, the pill
 *   presses and the bell in it rings.
 * - `like-subscribe-classic` (OpusClip's Like & subscribe): a thumb disc and a subscription pill
 *   arrive from either side; the thumb fills and tips first, then the pill resolves.
 * - `subscribe-action-bar-classic` (OpusClip's Subscribe action bar): one dock with the channel
 *   monogram, channel and detail, the button and a bell button, revealed left to right.
 * - `red-subscribe-button-classic` (OpusClip's Red subscribe button): a rectangular button grows
 *   open from a narrow block; a cursor taps it when the hold has room.
 * - `subscribe-cta-smile-seal-subscribe`: an arch sticker with a smile lands tilted and settles; its
 *   ribbon tab resolves and a bell sticker pops beside it.
 * - `subscribe-cta-outline-subscribe`: a bell end cap opens sideways into an outlined capsule; the
 *   bell rings when the label resolves, and the capsule folds back into the cap on exit.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1). Variants place at 68%
 * height, so each stays under 480 u tall.
 */

type Point = { readonly x: number; readonly y: number };

/** A fixed sunny face for the smile seal: a motif colour like the emoji palette, not a role. */
const SMILE = { face: "#FFCB3D", features: "#1E1E1E" } as const;

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly ph: Phases;
  readonly centre: Point;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly muted: string;
  /** Title face, bold: channel and button labels. */
  readonly title: GraphicFace;
  /** Body face: the detail line. */
  readonly body: GraphicFace;
  readonly channel: string;
  readonly action: string;
  readonly completed: string;
  readonly detail: string;
  readonly language: string | null;
  /** Content leaves over the first half of the outro. */
  readonly contentExit: Step;
}

function context(input: GraphicBuildInput, timing: { introMs: number; outroMs: number }): Ctx {
  const ph = phases(input.fromMs, input.toMs, timing);
  const panelColour = input.colours.panel!;
  const ink = input.colours.text!;
  return {
    input,
    u: input.u,
    ph,
    centre: input.centerPx,
    panel: panelColour,
    ink,
    accent: input.colours.accent!,
    muted: mutedText(ink, panelColour, 0.36),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    channel: input.fields.channel?.text ?? "",
    action: input.fields.action?.text ?? "",
    completed: input.fields.completed?.text ?? "",
    detail: input.fields.detail?.text ?? "",
    language: input.language,
    contentExit: { move: combine(sink(10 * input.u), fade()), beat: outroSpan(ph, 0, 0.5) },
  };
}

const block = (ctx: Ctx, text: string, font: GraphicFace, size: number, min: number, maxWidth: number, maxLines = 1): TextBlock =>
  textBlock({ text, font, sizePx: size * ctx.u, minSizePx: min * ctx.u, maxWidth, maxLines, lineHeight: 1.2 }, ctx.input.measure);

interface LinesOptions {
  readonly id: string;
  readonly z: number;
  readonly x1: number;
  readonly x2: number;
  readonly top: number;
  readonly align: TextAlign | "layout-start";
  readonly rtl?: boolean;
  readonly fill: string;
  readonly from: number;
  readonly exit?: Step;
}

/**
 * The lines of `text` laid out at `top` (first cap top) between `x1` and `x2`, rising in from `from`
 * (intro share). `turns` are the lines' own opacity windows (`stackedLines`).
 */
function lines(ctx: Ctx, text: TextBlock, options: LinesOptions, turns?: readonly { fadeIn: Beat; fadeOut: Beat }[]): Piece[] {
  const { input, ph, u } = ctx;
  return text.lines.map((line, index) => {
    // `layout-start`: against the layout's start edge whatever the line's own direction.
    const align: TextAlign = options.align === "layout-start" ? ((line.direction === "rtl") === (options.rtl ?? false) ? "start" : "end") : options.align;
    const at = lineAnchor(line, align, options.x1, options.x2);
    const start = Math.min(options.from + 0.07 * index, 0.7);
    const track = moveTrack({ x: at.x, y: options.top + line.baseline }, { move: rise(16 * u), beat: introSpan(ph, start, Math.min(1, start + 0.36)) }, options.exit ?? ctx.contentExit);
    const turn = turns?.[index];
    return blockTextPiece(text, {
      id: `${options.id}:${index}`,
      z: options.z,
      fromMs: input.fromMs,
      toMs: input.toMs,
      text: line.text,
      fill: options.fill,
      anchor: at.anchor,
      track: turn ? { ...track, o: fadeFrames(turn.fadeIn, turn.fadeOut) } : track,
      language: ctx.language,
    });
  });
}

/**
 * The channel over the detail: their lines rise as `lines` does, but every line fades in turn across
 * both blocks, since neighbouring lines' ink boxes can overlap (`stacking.ts`).
 */
function stackedLines(ctx: Ctx, rows: readonly (readonly [TextBlock, LinesOptions])[]): Piece[] {
  const count = rows.reduce((sum, [text]) => sum + text.lines.length, 0);
  const first = rows[0]![1].from;
  const last = Math.min(rows[rows.length - 1]![1].from, 0.7);
  const exit = rows[0]![1].exit ?? ctx.contentExit;
  const turns = sequentialFades(introSpan(ctx.ph, first, Math.min(1, last + 0.36)), exit.beat, count);
  let next = 0;
  return rows.flatMap(([text, options]) => {
    const own = turns.slice(next, next + text.lines.length);
    next += text.lines.length;
    return lines(ctx, text, { ...options, exit }, own);
  });
}

/** The two states of the subscription button, labels fitted to `maxInner`. */
function buttonStates(ctx: Ctx, options: { size: number; min: number; maxInner: number; idleFill: string; doneFill: string; doneInk: string; doneGlyph?: PathCmd[] | null; idleGlyph?: PathCmd[] | null }) {
  const idle = block(ctx, ctx.action, ctx.title, options.size, options.min, options.maxInner);
  const done = block(ctx, ctx.completed, ctx.title, options.size, options.min, options.maxInner);
  const idleState: ToggleState = { block: idle, glyph: options.idleGlyph ?? null, fill: options.idleFill, ink: contrastText(options.idleFill) };
  const doneState: ToggleState = { block: done, glyph: options.doneGlyph ?? null, fill: options.doneFill, ink: options.doneInk };
  return { idle: idleState, done: doneState };
}

/** Width a state's glyph and label take on the button. */
const stateWidth = (state: ToggleState, glyphSize: number, gap: number) => {
  const text = state.block.lines[0]?.width ?? 0;
  return (state.glyph ? glyphSize + (text > 0 ? gap : 0) : 0) + text;
};

/** The quiet completed plate on `surface`: the surface nudged towards the text colour. */
const quietPlate = (ctx: Ctx, surface: string, amount = 0.16) => mixColour(surface, ctx.ink, amount);

const TAG = { padX: 28, padY: 20, radius: 24, channel: 34, channelMin: 26, detail: 28, detailMin: 22, gap: 10, maxWidth: 640 } as const;

/** Height of the caption tag under a button-only layout (0 when channel and detail are both empty). */
function tagLayout(ctx: Ctx) {
  const { u } = ctx;
  const inner = (TAG.maxWidth - 2 * TAG.padX) * u;
  const channel = block(ctx, ctx.channel, ctx.title, TAG.channel, TAG.channelMin, inner);
  const detail = block(ctx, ctx.detail, ctx.body, TAG.detail, TAG.detailMin, inner);
  const hasChannel = channel.lines.length > 0;
  const hasDetail = detail.lines.length > 0;
  if (!hasChannel && !hasDetail) return { channel, detail, width: 0, height: 0 };
  const content = channel.height + (hasChannel && hasDetail ? TAG.gap * u : 0) + detail.height;
  return { channel, detail, width: Math.max(channel.width, detail.width) + 2 * TAG.padX * u, height: content + 2 * TAG.padY * u };
}

/** The caption tag: a small panel plate with the channel over the detail, centred under a button. */
function tag(ctx: Ctx, layout: ReturnType<typeof tagLayout>, top: number, from: number, centreX = ctx.centre.x): Piece[] {
  if (layout.height === 0) return [];
  const { u, ph, input } = ctx;
  const centre = { x: centreX, y: ctx.centre.y };
  const plateCentre = { x: centre.x, y: top + layout.height / 2 };
  const fadeIn = introSpan(ph, from, Math.min(1, from + 0.4));
  const { backing } = layeredTracks(moveTrack(plateCentre, { move: rise(18 * u), beat: introSpan(ph, from, Math.min(1, from + 0.45)) }, ctx.contentExit), fadeIn, ctx.contentExit.beat);
  const pieces: Piece[] = [panel({ id: "tag", z: 0, fromMs: input.fromMs, toMs: input.toMs, width: layout.width, height: layout.height, radius: TAG.radius * u, fill: ctx.panel, track: backing })];
  // Text arrives once the plate is opaque, and leaves before it fades.
  const textFrom = from + 0.2;
  const textExit: Step = { ...ctx.contentExit, beat: outroSpan(ph, 0, 0.25) };
  const x1 = centre.x - layout.width / 2;
  const x2 = centre.x + layout.width / 2;
  let y = top + TAG.padY * u;
  const channelOptions: LinesOptions = { id: "channel", z: 1, x1, x2, top: y, align: "center", fill: ctx.ink, from: textFrom, exit: textExit };
  if (layout.channel.lines.length > 0) y += layout.channel.height + TAG.gap * u;
  pieces.push(...stackedLines(ctx, [[layout.channel, channelOptions], [layout.detail, { id: "detail", z: 1, x1, x2, top: y, align: "center", fill: ctx.muted, from: textFrom + 0.06, exit: textExit }]]));
  return pieces;
}

/** Fade beats of a toggle (plate first half, label second half) from intro and outro shares. */
const toggleFades = (ph: Phases, from: number, to: number, outFrom = 0, outTo = 0.5): { fadeIn: Beat; fadeOut: Beat } => ({
  fadeIn: introSpan(ph, from, to),
  fadeOut: outroSpan(ph, outFrom, outTo),
});

// ——— Subscribe card ———

const CARD = { width: 640, radius: 40, padX: 48, padY: 46, mark: 84, markGap: 24, channel: 52, channelMin: 36, detailGap: 12, detail: 34, detailMin: 28, buttonGap: 34, button: 100, label: 40, labelMin: 28, glyph: 40 } as const;

function subscribeCard(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: 480, outroMs: 300 });
  const { u, ph, centre, measure } = { ...ctx, measure: input.measure };
  const inner = (CARD.width - 2 * CARD.padX) * u;
  const channel = block(ctx, ctx.channel, ctx.title, CARD.channel, CARD.channelMin, inner);
  const detail = block(ctx, ctx.detail, ctx.body, CARD.detail, CARD.detailMin, inner, 2);
  const markHeight = (16 / 24) * CARD.mark * u;

  let y = markHeight;
  const channelTop = y + CARD.markGap * u;
  if (channel.lines.length > 0) y = channelTop + channel.height;
  const detailTop = y + (channel.lines.length > 0 ? CARD.detailGap : CARD.markGap) * u;
  if (detail.lines.length > 0) y = detailTop + detail.height;
  const buttonTop = y + CARD.buttonGap * u;
  const contentHeight = buttonTop + CARD.button * u;
  const cardHeight = contentHeight + 2 * CARD.padY * u;
  const top = centre.y - contentHeight / 2;
  const x1 = centre.x - inner / 2;
  const x2 = centre.x + inner / 2;

  const pieces: Piece[] = [];
  pieces.push(panel({
    id: "card",
    z: 0,
    fromMs: input.fromMs,
    toMs: input.toMs,
    width: CARD.width * u,
    height: cardHeight,
    radius: CARD.radius * u,
    fill: ctx.panel,
    shadow: softShadow(u, 0.24),
    track: moveTrack(centre, { move: { ...combine(rise(46 * u), fadeScale(0.94)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.62) }, { move: shrink(0.94), beat: outroSpan(ph, 0.5, 1) }),
  }));

  const markCentre = { x: centre.x, y: top + markHeight / 2 };
  pieces.push({
    id: "mark",
    kind: "shape",
    z: 1,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: moveTrack(markCentre, { move: pop(0.5), beat: introSpan(ph, 0.26, 0.72) }, ctx.contentExit),
    path: platformMark("youtube", CARD.mark * u),
    fill: { colour: ctx.accent },
  });
  pieces.push(...stackedLines(ctx, [[channel, { id: "channel", z: 1, x1, x2, top: top + channelTop, align: "center", fill: ctx.ink, from: 0.34 }], [detail, { id: "detail", z: 1, x1, x2, top: top + detailTop, align: "center", fill: ctx.muted, from: 0.42 }]]));

  const states = buttonStates(ctx, { size: CARD.label, min: CARD.labelMin, maxInner: inner - 2 * 36 * u - (CARD.glyph + 14) * u, idleFill: ctx.accent, doneFill: quietPlate(ctx, ctx.panel), doneInk: ctx.ink, doneGlyph: actionGlyph("bell", CARD.glyph * u) });
  const press = pressBeat(ph);
  pieces.push(...toggleButton({
    id: "button",
    z: 2,
    fromMs: input.fromMs,
    toMs: input.toMs,
    centre: { x: centre.x, y: top + buttonTop + (CARD.button / 2) * u },
    width: inner,
    height: CARD.button * u,
    radius: (CARD.button / 2) * u,
    idle: states.idle,
    done: states.done,
    glyphSize: CARD.glyph * u,
    gap: 14 * u,
    enter: { move: combine(rise(18 * u), fadeScale(0.92)), beat: introSpan(ph, 0.5, 1) },
    exit: ctx.contentExit,
    ...toggleFades(ph, 0.5, 0.94),
    press,
    settleRise: 8 * u,
    ring: true,
    language: ctx.language,
  }));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

const pop = (from: number): Move => ({ pose: { scale: from }, ease: "outBack", fadeShare: 0.4 });

// ——— Like & subscribe ———

const LIKE = { disc: 116, glyph: 58, gap: 20, pill: 116, label: 44, labelMin: 30, padX: 44, minPill: 300, maxPill: 560, bell: 40, tagGap: 26 } as const;

function likeSubscribe(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: 480, outroMs: 300 });
  const { u, ph, centre } = ctx;
  const maxInner = (LIKE.maxPill - 2 * LIKE.padX) * u - (LIKE.bell + 12) * u;
  const states = buttonStates(ctx, { size: LIKE.label, min: LIKE.labelMin, maxInner, idleFill: ctx.accent, doneFill: quietPlate(ctx, ctx.panel, 0.2), doneInk: ctx.ink, doneGlyph: actionGlyph("bell", LIKE.bell * u) });
  const labelWidth = Math.max(stateWidth(states.idle, LIKE.bell * u, 12 * u), stateWidth(states.done, LIKE.bell * u, 12 * u));
  const pillWidth = Math.min(LIKE.maxPill * u, Math.max(LIKE.minPill * u, labelWidth + 2 * LIKE.padX * u));
  const tagged = tagLayout(ctx);
  const rowWidth = LIKE.disc * u + LIKE.gap * u + pillWidth;
  const groupHeight = LIKE.pill * u + (tagged.height > 0 ? LIKE.tagGap * u + tagged.height : 0);
  const top = centre.y - groupHeight / 2;
  const rowY = top + (LIKE.pill / 2) * u;
  const rtl = (states.idle.block.lines[0] ?? states.done.block.lines[0])?.direction === "rtl";
  const discX = rtl ? centre.x + rowWidth / 2 - (LIKE.disc / 2) * u : centre.x - rowWidth / 2 + (LIKE.disc / 2) * u;
  const pillX = rtl ? centre.x - rowWidth / 2 + pillWidth / 2 : centre.x + rowWidth / 2 - pillWidth / 2;
  const side = rtl ? -1 : 1;

  const pieces: Piece[] = [];
  const press = pressBeat(ph, 0.36, 1100);
  // The thumb fills and tips well before the pill presses (a short hold squeezes both in).
  const hold = ph.outroStart - ph.introEnd;
  const thumbMs = ph.introEnd + Math.min(380, hold * 0.08);
  const thumbDur = Math.min(320, Math.max(60, (press.pressMs - thumbMs) * 0.9));

  const disc = { x: discX, y: rowY };
  const discEnter: Step = { move: combine(slide(-36 * u * side, 0), pop(0.6)), beat: introSpan(ph, 0, 0.6) };
  const discFades = layeredTracks(moveTrack(disc, discEnter, ctx.contentExit), introSpan(ph, 0, 0.5), ctx.contentExit.beat);
  pieces.push({ id: "thumb:disc", kind: "shape", z: 0, fromMs: input.fromMs, toMs: input.toMs, track: discFades.backing, path: ellipsePath(0, 0, (LIKE.disc / 2) * u), fill: { colour: ctx.panel } });
  // The thumb tips about its cuff and fills with the accent.
  const thumbTrack: Track = {
    ...discFades.foreground,
    sx: mergeScale(discFades.foreground.sx, [[thumbMs, 1], [thumbMs + thumbDur * 0.4, 1.22, "out"], [thumbMs + thumbDur, 1, "outBack"]]),
    rz: [[thumbMs, 0], [thumbMs + thumbDur * 0.4, -14, "out"], [thumbMs + thumbDur, 0, "outBack"]],
    colour: [[thumbMs, ctx.ink], [thumbMs + thumbDur * 0.4, ctx.accent, "out"]],
  };
  thumbTrack.sy = thumbTrack.sx;
  pieces.push({ id: "thumb", kind: "shape", z: 1, fromMs: input.fromMs, toMs: input.toMs, track: thumbTrack, path: actionGlyph("thumb", LIKE.glyph * u), fill: { colour: ctx.ink } });

  pieces.push(...toggleButton({
    id: "button",
    z: 2,
    fromMs: input.fromMs,
    toMs: input.toMs,
    centre: { x: pillX, y: rowY },
    width: pillWidth,
    height: LIKE.pill * u,
    radius: (LIKE.pill / 2) * u,
    idle: states.idle,
    done: states.done,
    glyphSize: LIKE.bell * u,
    gap: 12 * u,
    enter: { move: combine(slide(40 * u * side, 0), fadeScale(0.9)), beat: introSpan(ph, 0.16, 0.8) },
    exit: ctx.contentExit,
    ...toggleFades(ph, 0.16, 0.7),
    press,
    settleRise: 8 * u,
    ring: true,
    language: ctx.language,
  }));
  // The tag hangs under the pill, kept inside the row.
  const tagX = Math.min(centre.x + rowWidth / 2 - tagged.width / 2, Math.max(centre.x - rowWidth / 2 + tagged.width / 2, pillX));
  pieces.push(...tag(ctx, tagged, top + LIKE.pill * u + LIKE.tagGap * u, 0.42, tagged.width > rowWidth ? centre.x : tagX));
  return { pieces, box: restBox(pieces, input.measure, ph, centre) };
}

/** Scale frames of a track with extra frames merged in, in time order. */
function mergeScale(base: Frames | undefined, extra: readonly (readonly [number, number, ("out" | "outBack" | "in" | "inOut")?])[]): Frames {
  const frames = [...(base ?? [])].filter((frame) => !extra.some((other) => other[0] === frame[0]));
  return [...frames, ...extra].sort((a, b) => a[0] - b[0]);
}

// ——— Subscribe action bar ———

const BAR = { height: 132, maxWidth: 900, minWidth: 600, pad: 22, avatar: 88, gap: 22, channel: 40, channelMin: 30, detail: 28, detailMin: 22, lineGap: 6, button: 84, label: 34, labelMin: 26, buttonPadX: 30, minButton: 190, bellGap: 14, bell: 84, bellGlyph: 40 } as const;

function subscribeActionBar(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: 600, outroMs: 300 });
  const { u, ph, centre, measure } = { ...ctx, measure: input.measure };
  const states = buttonStates(ctx, { size: BAR.label, min: BAR.labelMin, maxInner: 260 * u, idleFill: ctx.accent, doneFill: quietPlate(ctx, ctx.panel, 0.18), doneInk: ctx.ink });
  const labelWidth = Math.max(stateWidth(states.idle, 0, 0), stateWidth(states.done, 0, 0));
  const buttonWidth = Math.max(BAR.minButton * u, labelWidth + 2 * BAR.buttonPadX * u);
  const fixed = (2 * BAR.pad + BAR.avatar + 2 * BAR.gap + BAR.bellGap + BAR.bell) * u + buttonWidth;
  const textMax = BAR.maxWidth * u - fixed;
  const channel = block(ctx, ctx.channel, ctx.title, BAR.channel, BAR.channelMin, textMax);
  const detail = block(ctx, ctx.detail, ctx.body, BAR.detail, BAR.detailMin, textMax);
  const textWidth = Math.max(channel.width, detail.width);
  const width = Math.min(BAR.maxWidth * u, Math.max(BAR.minWidth * u, fixed + textWidth));
  const height = BAR.height * u;
  const rtl = (channel.lines[0] ?? detail.lines[0] ?? states.idle.block.lines[0])?.direction === "rtl";
  const left = centre.x - width / 2;
  // x of a point `offset` in from the dock's start edge (mirrored for right-to-left text).
  const at = (offset: number) => (rtl ? left + width - offset : left + offset);

  const pieces: Piece[] = [];
  pieces.push(panel({
    id: "dock",
    z: 0,
    fromMs: input.fromMs,
    toMs: input.toMs,
    width,
    height,
    radius: height / 2,
    fill: ctx.panel,
    shadow: softShadow(u, 0.24),
    track: moveTrack(centre, { move: { ...combine(slide((rtl ? 40 : -40) * u, 0), fadeScale(0.96)), fadeShare: 0.3 }, beat: introSpan(ph, 0, 0.5) }, { move: shrink(0.94), beat: outroSpan(ph, 0.5, 1) }),
  }));

  const avatarCentre = { x: at((BAR.pad + BAR.avatar / 2) * u), y: centre.y };
  // It sits in the dock's rounded end, which must cover it while it fades: no overshoot, no sink.
  const monogramExit: Step = { move: fade(), beat: ctx.contentExit.beat };
  const avatarFades = layeredTracks(moveTrack(avatarCentre, { move: fadeScale(0.7), beat: introSpan(ph, 0.2, 0.6) }, monogramExit), introSpan(ph, 0.2, 0.5), ctx.contentExit.beat);
  pieces.push(...avatar({
    id: "monogram",
    z: 1,
    fromMs: input.fromMs,
    toMs: input.toMs,
    x: avatarCentre.x,
    y: avatarCentre.y,
    diameter: BAR.avatar * u,
    name: ctx.channel,
    slot: "channel",
    image: null,
    fill: ctx.accent,
    ink: contrastText(ctx.accent),
    font: ctx.title,
    track: avatarFades.backing,
    inkTrack: avatarFades.foreground,
    language: ctx.language,
  }, measure).pieces);

  const textStart = (BAR.pad + BAR.avatar + BAR.gap) * u;
  // The text column is what the dock leaves between the monogram and the button.
  const column = width - fixed;
  const x1 = rtl ? at(textStart) - column : at(textStart);
  const x2 = rtl ? at(textStart) : at(textStart) + column;
  const both = channel.lines.length > 0 && detail.lines.length > 0;
  const textHeight = channel.height + (both ? BAR.lineGap * u : 0) + detail.height;
  const textTop = centre.y - textHeight / 2;
  pieces.push(...stackedLines(ctx, [[channel, { id: "channel", z: 1, x1, x2, top: textTop, align: "layout-start", rtl, fill: ctx.ink, from: 0.32 }], [detail, { id: "detail", z: 1, x1, x2, top: textTop + channel.height + (both ? BAR.lineGap * u : 0), align: "layout-start", rtl, fill: ctx.muted, from: 0.4 }]]));

  const bellCentre = { x: at(width - (BAR.pad + BAR.bell / 2) * u), y: centre.y };
  const buttonCentre = { x: at(width - (BAR.pad + BAR.bell + BAR.bellGap) * u - buttonWidth / 2), y: centre.y };
  const press = pressBeat(ph);
  pieces.push(...toggleButton({
    id: "button",
    z: 1,
    fromMs: input.fromMs,
    toMs: input.toMs,
    centre: buttonCentre,
    width: buttonWidth,
    height: BAR.button * u,
    radius: (BAR.button / 2) * u,
    idle: states.idle,
    done: states.done,
    glyphSize: 0,
    gap: 0,
    enter: { move: pop(0.6), beat: introSpan(ph, 0.5, 0.92) },
    exit: ctx.contentExit,
    ...toggleFades(ph, 0.5, 0.86),
    press,
    settleRise: 6 * u,
    language: ctx.language,
  }));

  // The bell button arrives last and rings once the subscription resolves.
  const bellEnter: Step = { move: pop(0.4), beat: introSpan(ph, 0.66, 1) };
  const bellTrack = moveTrack(bellCentre, bellEnter, ctx.contentExit);
  const bellFades = layeredTracks(bellTrack, introSpan(ph, 0.66, 0.96), ctx.contentExit.beat);
  pieces.push({ id: "bell:plate", kind: "shape", z: 1, fromMs: input.fromMs, toMs: input.toMs, track: bellFades.backing, path: ellipsePath(0, 0, (BAR.bell / 2) * u), fill: { colour: quietPlate(ctx, ctx.panel, 0.12) } });
  const knob = { x: bellCentre.x, y: bellCentre.y - BAR.bellGlyph * 0.38 * u };
  const glyphTrack = moveTrack(knob, { ...bellEnter, move: aboutCentre(bellEnter.move, knob, bellCentre) }, ctx.contentExit);
  pieces.push({
    id: "bell",
    kind: "shape",
    z: 2,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: { ...glyphTrack, o: bellFades.foreground.o!, ...ringFrames(press, ph) },
    origin: originFor(knob, bellCentre),
    path: actionGlyph("bell", BAR.bellGlyph * u),
    fill: { colour: ctx.ink },
  });
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** One ring of a bell (about its knob) after the press settles, ending before the content leaves. */
function ringFrames(press: PressBeat, ph: Phases): { rz?: Frames } {
  const start = press.settleMs;
  const swing = Math.min(620, Math.max(0, ph.outroStart - start - 20));
  if (swing <= 120) return {};
  const at = (share: number) => start + swing * share;
  return { rz: [[start, 0], [at(0.18), 16, "out"], [at(0.4), -12, "inOut"], [at(0.62), 7, "inOut"], [at(0.82), -3, "inOut"], [at(1), 0, "out"]] };
}

// ——— Red subscribe button ———

const RED = { height: 124, radius: 14, label: 50, labelMin: 32, padX: 52, minWidth: 420, maxWidth: 680, glyph: 46, tagGap: 26, cursor: 64 } as const;

function redSubscribeButton(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: 500, outroMs: 300 });
  const { u, ph, centre } = ctx;
  const maxInner = (RED.maxWidth - 2 * RED.padX) * u - (RED.glyph + 14) * u;
  const states = buttonStates(ctx, { size: RED.label, min: RED.labelMin, maxInner, idleFill: ctx.accent, doneFill: quietPlate(ctx, ctx.panel, 0.22), doneInk: ctx.ink, idleGlyph: actionGlyph("play", RED.glyph * 0.8 * u), doneGlyph: actionGlyph("bell", RED.glyph * u) });
  const labelWidth = Math.max(stateWidth(states.idle, RED.glyph * u, 14 * u), stateWidth(states.done, RED.glyph * u, 14 * u));
  const width = Math.min(RED.maxWidth * u, Math.max(RED.minWidth * u, labelWidth + 2 * RED.padX * u));
  const height = RED.height * u;
  const tagged = tagLayout(ctx);
  const groupHeight = height + (tagged.height > 0 ? RED.tagGap * u + tagged.height : 0);
  const top = centre.y - groupHeight / 2;
  const buttonCentre = { x: centre.x, y: top + height / 2 };

  // The plate grows open from a narrow block about its centre; the label arrives once it is open.
  const open = introSpan(ph, 0, 0.62);
  const margin = 60 * u;
  const narrow = width * 0.08;
  const growX = (sign: 1 | -1): Frames => [[open.startMs, buttonCentre.x + (sign * narrow) / 2], [open.startMs + open.durMs, buttonCentre.x + sign * (width / 2 + margin), "outQuint"]];
  const plateClip: Clip = { x1: growX(-1), x2: growX(1), y1: [[open.startMs, buttonCentre.y - height / 2 - margin]], y2: [[open.startMs, buttonCentre.y + height / 2 + 2 * margin]] };
  // Early enough that the cursor has left before the middle of a default graphic (the preview poster).
  const press = pressBeat(ph, 0.22, 700);
  const hold = ph.outroStart - ph.introEnd;
  // A cursor demonstrates the tap when the hold has room for its whole visit.
  const demo = press.pressMs - POINTER_LEAD_MS >= ph.introEnd + 40 && press.pressMs + POINTER_TAIL_MS <= ph.outroStart - 20;

  const pieces: Piece[] = [];
  pieces.push(...toggleButton({
    id: "button",
    z: 0,
    fromMs: input.fromMs,
    toMs: input.toMs,
    centre: buttonCentre,
    width,
    height,
    radius: RED.radius * u,
    idle: states.idle,
    done: states.done,
    glyphSize: RED.glyph * u,
    gap: 14 * u,
    enter: null,
    exit: { move: combine(shrink(0.92), fade()), beat: outroSpan(ph, 0, 0.7) },
    fadeIn: introSpan(ph, 0, 0.9),
    fadeOut: outroSpan(ph, 0, 0.7),
    press: press,
    settleRise: 8 * u,
    plateClip,
    ring: true,
    language: ctx.language,
  }));
  pieces.push(...tag(ctx, tagged, top + height + RED.tagGap * u, 0.4));
  if (demo && hold > 0) {
    const target = { x: buttonCentre.x + width * 0.34, y: buttonCentre.y + height * 0.16 };
    pieces.push(...pointerTap({ id: "pointer", z: 4, target, approach: { dx: 150 * u, dy: 120 * u }, tapMs: press.pressMs, size: RED.cursor * u, fill: "#FFFFFF", outline: "#111111", rippleColour: contrastText(ctx.accent), rippleRadius: 46 * u }));
  }
  return { pieces, box: restBox(pieces, input.measure, ph, centre) };
}

// ——— Smile seal ———

const SEAL = { width: 440, radius: 34, border: 12, padTop: 50, face: 150, faceGap: 22, channel: 42, channelMin: 30, tabGap: 24, tab: 82, tabRadius: 18, label: 36, labelMin: 24, tabPadX: 28, tabInset: 20, detailGap: 16, detail: 28, detailMin: 22, padBottom: 34, bell: 96, glyph: 44, tilt: -9 } as const;

/** An arch: a half-disc top on a rectangle with rounded bottom corners, `width` wide, `height` tall, top-left at (x, y). */
function archPath(x: number, y: number, width: number, height: number, corner: number): PathCmd[] {
  const r = width / 2;
  const arc = arcPath(x + r, y + r, r, 180, 360);
  const right = x + width;
  const bottom = y + height;
  const k = 0.5522847498307936 * corner;
  return [
    ...arc,
    ["L", right, bottom - corner],
    ["C", right, bottom - corner + k, right - corner + k, bottom, right - corner, bottom],
    ["L", x + corner, bottom],
    ["C", x + corner - k, bottom, x, bottom - corner + k, x, bottom - corner],
    ["Z"],
  ];
}

/** A smile: two eyes and a crescent mouth, centred on a face of diameter `d`. */
function smilePath(d: number): PathCmd[] {
  const k = d / 150;
  return [
    ...ellipsePath(-24 * k, -16 * k, 8 * k, 12 * k),
    ...ellipsePath(24 * k, -16 * k, 8 * k, 12 * k),
    ["M", -40 * k, 12 * k],
    ["C", -30 * k, 44 * k, 30 * k, 44 * k, 40 * k, 12 * k],
    ["C", 26 * k, 28 * k, -26 * k, 28 * k, -40 * k, 12 * k],
    ["Z"],
  ];
}

function smileSeal(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: 640, outroMs: 320 });
  const { u, ph, centre } = ctx;
  const width = SEAL.width * u;
  const inner = width - 2 * 40 * u;
  const channel = block(ctx, ctx.channel, ctx.title, SEAL.channel, SEAL.channelMin, inner);
  const detail = block(ctx, ctx.detail, ctx.body, SEAL.detail, SEAL.detailMin, inner);
  const tabMax = width - 2 * SEAL.tabInset * u;
  const states = buttonStates(ctx, { size: SEAL.label, min: SEAL.labelMin, maxInner: tabMax - 2 * SEAL.tabPadX * u - 40 * u, idleFill: ctx.accent, doneFill: quietPlate(ctx, ctx.panel, 0.24), doneInk: ctx.ink, doneGlyph: icon("check", 40 * u).body });
  const labelWidth = Math.max(stateWidth(states.idle, 34 * u, 10 * u), stateWidth(states.done, 34 * u, 10 * u));
  const tabWidth = Math.min(tabMax, Math.max(260 * u, labelWidth + 2 * SEAL.tabPadX * u));

  let y = SEAL.padTop * u;
  const faceTop = y;
  y += SEAL.face * u;
  const channelTop = y + SEAL.faceGap * u;
  if (channel.lines.length > 0) y = channelTop + channel.height;
  const tabTop = y + SEAL.tabGap * u;
  y = tabTop + SEAL.tab * u;
  const detailTop = y + SEAL.detailGap * u;
  if (detail.lines.length > 0) y = detailTop + detail.height;
  const height = Math.max(width / 2 + 120 * u, y + SEAL.padBottom * u);
  const top = centre.y - height / 2;
  const left = centre.x - width / 2;
  const seal = { x: centre.x, y: centre.y };

  // The seal and its sticker edge land tilted and settle upright; content arrives once it is still.
  // Both stay opaque (a fading body would show the edge's shadow through it): they pop and shrink.
  const landing: Step = { move: { ...popOpaque(0), pose: { scale: 0, opacity: 1, dy: 30 * u } }, beat: introSpan(ph, 0, 0.55) };
  const drop: Step = { move: { ...shrinkOpaque(), pose: { scale: 0, opacity: 1, dy: 60 * u } }, beat: outroSpan(ph, 0.5, 0.94) };
  const sealEnd = drop.beat.startMs + drop.beat.durMs;
  const tilt = (track: Track): Track => ({ ...track, rz: [[landing.beat.startMs, SEAL.tilt], [landing.beat.startMs + landing.beat.durMs, 0, "outBack"], [drop.beat.startMs, 0], [drop.beat.startMs + drop.beat.durMs, 6, "in"]] });
  const sealGeometry = moveTrack(seal, landing, drop);
  const border = SEAL.border * u;
  const pieces: Piece[] = [];
  pieces.push({
    id: "seal:edge",
    kind: "shape",
    z: 0,
    fromMs: input.fromMs,
    toMs: sealEnd,
    track: tilt(sealGeometry),
    origin: originFor(seal, seal),
    path: archPath(left - border - centre.x, top - border - centre.y, width + 2 * border, height + 2 * border, (SEAL.radius + SEAL.border) * u),
    fill: { colour: ctx.ink },
    shadows: [softShadow(u, 0.24)],
  });
  pieces.push({
    id: "seal",
    kind: "shape",
    z: 1,
    fromMs: input.fromMs,
    toMs: sealEnd,
    track: tilt(sealGeometry),
    path: archPath(left - centre.x, top - centre.y, width, height, SEAL.radius * u),
    fill: { colour: ctx.panel },
  });

  // The bell sticker leaves first, then the content, then the seal.
  const bellOut = outroSpan(ph, 0, 0.16);
  const contentExit: Step = { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0.16, 0.52) };
  const face = { x: centre.x, y: top + faceTop + (SEAL.face / 2) * u };
  const faceFades = layeredTracks(moveTrack(face, { move: pop(0.5), beat: introSpan(ph, 0.46, 0.9) }, contentExit), introSpan(ph, 0.46, 0.8), contentExit.beat);
  pieces.push({ id: "face", kind: "shape", z: 2, fromMs: input.fromMs, toMs: input.toMs, track: faceFades.backing, path: ellipsePath(0, 0, (SEAL.face / 2) * u), fill: { colour: SMILE.face } });
  pieces.push({ id: "face:smile", kind: "shape", z: 3, fromMs: input.fromMs, toMs: input.toMs, track: faceFades.foreground, path: smilePath(SEAL.face * u), fill: { colour: SMILE.features } });
  pieces.push(...stackedLines(ctx, [[channel, { id: "channel", z: 2, x1: centre.x - inner / 2, x2: centre.x + inner / 2, top: top + channelTop, align: "center", fill: ctx.ink, from: 0.56, exit: contentExit }], [detail, { id: "detail", z: 2, x1: centre.x - inner / 2, x2: centre.x + inner / 2, top: top + detailTop, align: "center", fill: ctx.muted, from: 0.64, exit: contentExit }]]));

  const tabCentre = { x: centre.x, y: top + tabTop + (SEAL.tab / 2) * u };
  const press = pressBeat(ph);
  pieces.push(...toggleButton({
    id: "tab",
    z: 2,
    fromMs: input.fromMs,
    toMs: input.toMs,
    centre: tabCentre,
    width: tabWidth,
    height: SEAL.tab * u,
    radius: SEAL.tabRadius * u,
    idle: states.idle,
    done: states.done,
    glyphSize: 34 * u,
    gap: 10 * u,
    enter: { move: combine(slide(0, 14 * u), fadeScale(0.88)), beat: introSpan(ph, 0.6, 1) },
    exit: contentExit,
    fadeIn: introSpan(ph, 0.6, 0.96),
    fadeOut: contentExit.beat,
    press,
    settleRise: 6 * u,
    language: ctx.language,
  }));

  // A bell sticker pops beside the tab once it resolves, and leaves with the content.
  const bellStart = press.settleMs;
  const bellEnd = Math.min(bellStart + 360, bellOut.startMs);
  if (bellEnd - bellStart > 80) {
    // On the arch's right shoulder, level with the face, clear of every line of text.
    const shoulderY = face.y - 10 * u;
    const archCentreY = top + width / 2;
    const reachX = Math.sqrt(Math.max(0, (width / 2) ** 2 - Math.max(0, archCentreY - shoulderY) ** 2));
    const bell = { x: centre.x + reachX - 6 * u, y: shoulderY };
    const bellPop: Step = { move: popOpaque(0), beat: { startMs: bellStart, durMs: bellEnd - bellStart } };
    // Opaque throughout: it crosses the seal's edge, over the edge's shadow, so it pops and shrinks.
    const geometry = { ...moveTrack(bell, bellPop, { move: shrinkOpaque(), beat: bellOut }), rz: [[bellStart, -24], [bellEnd, 12, "outBack"]] as Frames };
    pieces.push({ id: "bell:sticker", kind: "shape", z: 5, fromMs: bellStart, toMs: bellOut.startMs + bellOut.durMs, track: geometry, path: ellipsePath(0, 0, (SEAL.bell / 2) * u), fill: { colour: ctx.ink } });
    pieces.push({ id: "bell", kind: "shape", z: 6, fromMs: bellStart, toMs: bellOut.startMs + bellOut.durMs, track: geometry, path: actionGlyph("bell", SEAL.glyph * u), fill: { colour: ctx.accent } });
  }
  return { pieces, box: restBox(pieces, input.measure, ph, centre) };
}

// ——— Outline subscribe ———

const OUTLINE = { height: 116, ring: 6, label: 44, labelMin: 28, gap: 26, padEnd: 46, minWidth: 360, maxWidth: 760, bell: 56, tagGap: 26 } as const;

function outlineSubscribe(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: 560, outroMs: 360 });
  const { u, ph, centre } = ctx;
  const height = OUTLINE.height * u;
  const cap = height;
  const maxInner = OUTLINE.maxWidth * u - cap - (OUTLINE.gap + OUTLINE.padEnd) * u;
  const states = buttonStates(ctx, { size: OUTLINE.label, min: OUTLINE.labelMin, maxInner, idleFill: ctx.panel, doneFill: ctx.panel, doneInk: ctx.ink });
  // The label sits on the panel in both states; the completed one in the text colour, the idle one in the accent's contrast.
  states.idle = { ...states.idle, ink: ctx.ink };
  states.done = { ...states.done, ink: mutedText(ctx.ink, ctx.panel, 0.1) };
  const labelWidth = Math.max(stateWidth(states.idle, 0, 0), stateWidth(states.done, 0, 0));
  const width = Math.min(OUTLINE.maxWidth * u, Math.max(OUTLINE.minWidth * u, cap + (OUTLINE.gap + OUTLINE.padEnd) * u + labelWidth));
  const tagged = tagLayout(ctx);
  const groupHeight = height + (tagged.height > 0 ? OUTLINE.tagGap * u + tagged.height : 0);
  const top = centre.y - groupHeight / 2;
  const capsule = { x: centre.x, y: top + height / 2 };
  const rtl = (states.idle.block.lines[0] ?? states.done.block.lines[0])?.direction === "rtl";
  const side = rtl ? -1 : 1;
  const capCentre = { x: capsule.x - (side * (width - cap)) / 2, y: capsule.y };
  const labelCentre = { x: capCentre.x + side * (cap / 2 + OUTLINE.gap * u + labelWidth / 2), y: capsule.y };

  const press = pressBeat(ph);
  const capIn = introSpan(ph, 0, 0.4);
  const expand = introSpan(ph, 0.3, 0.8);
  const collapse = outroSpan(ph, 0.25, 0.7);
  const capOut = outroSpan(ph, 0.7, 1);
  const pieces: Piece[] = [];

  // The capsule (accent outline and panel face) opens out of the cap behind it, opaque, through a
  // rounded clip anchored on the cap; the clip folds back on exit.
  const reach = (from: number, to: number): Frames => [[expand.startMs, from], [expand.startMs + expand.durMs, to, "outQuint"], [collapse.startMs, to], [collapse.startMs + collapse.durMs, from, "inOut"]];
  const capOffset = capCentre.x - capsule.x;
  const margin = 4 * u;
  const closed = capOffset + side * (cap / 2);
  const opened = side * (width / 2 + margin);
  const clip: Clip = {
    x1: side === 1 ? [[expand.startMs, capOffset - cap / 2 - margin]] : reach(closed, opened),
    x2: side === 1 ? reach(closed, opened) : [[expand.startMs, capOffset + cap / 2 + margin]],
    y1: [[expand.startMs, -height / 2 - margin]],
    y2: [[expand.startMs, height / 2 + margin]],
    radius: height / 2 + margin,
  };
  const capsuleTrack = withPress({ x: [[expand.startMs, capsule.x]], y: [[expand.startMs, capsule.y]] }, press, 0.95);
  const ring = OUTLINE.ring * u;
  pieces.push({
    id: "capsule:outline",
    kind: "shape",
    z: 0,
    fromMs: expand.startMs,
    toMs: collapse.startMs + collapse.durMs,
    track: capsuleTrack,
    clip,
    path: [...roundedRectPath(-width / 2, -height / 2, width, height, height / 2), ...reversedPath(roundedRectPath(-width / 2 + ring, -height / 2 + ring, width - 2 * ring, height - 2 * ring, height / 2 - ring))],
    fill: { colour: ctx.accent },
  });
  pieces.push({
    id: "capsule",
    kind: "shape",
    z: 0,
    fromMs: expand.startMs,
    toMs: collapse.startMs + collapse.durMs,
    track: capsuleTrack,
    clip,
    path: roundedRectPath(-width / 2 + ring, -height / 2 + ring, width - 2 * ring, height - 2 * ring, height / 2 - ring),
    fill: { colour: ctx.panel },
  });

  pieces.push(...toggleButton({
    id: "status",
    z: 1,
    fromMs: input.fromMs,
    toMs: input.toMs,
    centre: labelCentre,
    width: labelWidth,
    height: height - 2 * ring,
    radius: 0,
    idle: states.idle,
    done: states.done,
    glyphSize: 0,
    gap: 0,
    enter: { move: slide(-24 * u * side, 0), beat: introSpan(ph, 0.6, 1) },
    exit: { move: slide(-24 * u * side, 0), beat: outroSpan(ph, 0, 0.3) },
    fadeIn: introSpan(ph, 0.5, 1),
    fadeOut: outroSpan(ph, 0, 0.5),
    press,
    settleRise: 6 * u,
    drawPlate: false,
    language: ctx.language,
  }));

  // The bell end cap: an accent disc and its bell, which rings with two arcs when the label resolves.
  const capEnter: Step = { move: pop(0.3), beat: capIn };
  const capExit: Step = { move: shrink(0.6), beat: capOut };
  const capGeometry = withPress(moveTrack(capCentre, capEnter, capExit), press, 0.95);
  const half = (beat: Beat, second: boolean): Beat => ({ startMs: beat.startMs + (second ? beat.durMs / 2 : 0), durMs: beat.durMs / 2 });
  pieces.push({ id: "cap", kind: "shape", z: 2, fromMs: input.fromMs, toMs: input.toMs, track: { ...capGeometry, o: fadeFrames(half(capIn, false), half(capOut, true)) }, path: ellipsePath(0, 0, cap / 2), fill: { colour: ctx.accent } });
  const capInk = contrastText(ctx.accent);
  const knob = { x: capCentre.x, y: capCentre.y - OUTLINE.bell * 0.38 * u };
  const bellTrack = moveTrack(knob, { move: aboutCentre(capEnter.move, knob, capCentre), beat: capIn }, { move: aboutCentre(capExit.move, knob, capCentre), beat: capOut });
  pieces.push({
    id: "cap:bell",
    kind: "shape",
    z: 3,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: { ...bellTrack, o: fadeFrames(half(capIn, true), half(capOut, false)), ...ringFrames(press, ph) },
    origin: originFor(knob, capCentre),
    path: actionGlyph("bell", OUTLINE.bell * u),
    fill: { colour: capInk },
  });
  const arcs = bellRingArcs(OUTLINE.bell * u);
  const pulseStart = press.settleMs;
  const pulseEnd = Math.min(pulseStart + 520, ph.outroStart - 10);
  if (pulseEnd - pulseStart > 120) {
    for (const [name, path] of [["left", arcs.left], ["right", arcs.right]] as const) {
      pieces.push({
        id: `cap:ring:${name}`,
        kind: "shape",
        z: 3,
        fromMs: pulseStart,
        toMs: pulseEnd,
        track: { x: [[pulseStart, capCentre.x]], y: [[pulseStart, capCentre.y]], sx: [[pulseStart, 0.85], [pulseEnd, 1.2, "out"]], sy: [[pulseStart, 0.85], [pulseEnd, 1.2, "out"]], o: [[pulseStart, 1], [pulseStart + (pulseEnd - pulseStart) * 0.4, 1], [pulseEnd, 0, "in"]] },
        path,
        stroke: { widthPx: 4.5 * u, colour: capInk },
      });
    }
  }
  pieces.push(...tag(ctx, tagged, top + height + OUTLINE.tagGap * u, 0.5));
  return { pieces, box: restBox(pieces, input.measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "subscribe-card-classic": subscribeCard,
  "like-subscribe-classic": likeSubscribe,
  "subscribe-action-bar-classic": subscribeActionBar,
  "red-subscribe-button-classic": redSubscribeButton,
  "subscribe-cta-smile-seal-subscribe": smileSeal,
  "subscribe-cta-outline-subscribe": outlineSubscribe,
};

export const subscribeCtaProgram: GraphicProgram = {
  family: "subscribe-cta",
  build: (input) => (VARIANTS[input.variant] ?? subscribeCard)(input),
};
