import { chatBubblePath, type Ease, type Frames, type PathCmd, type Piece, roundedRectPath, type Track } from "@narriflow/caption-scene";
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
  type GraphicFace,
  graphicFace,
  icon,
  introAt,
  inTurn,
  introSpan,
  layeredTracks,
  lineAnchor,
  type MessageBeat,
  messageSchedule,
  type Move,
  moveTrack,
  mutedText,
  neutralTrack,
  originFor,
  outroSpan,
  panel,
  type Phases,
  phases,
  pop,
  restBox,
  rise,
  shrink,
  sink,
  softShadow,
  type Step,
  type TextBlock,
  textBlock,
  typingDots,
  wipeClip,
} from "../kit";

/**
 * chat-pair: a short conversation with sequential message arrivals (families.md §13). Three fixed
 * message slots: the question (incoming), the reply (outgoing) and the follow-up (incoming).
 *
 * - `chat-classic` (OpusClip's Chat): free-standing bubbles, incoming in the panel colour and the
 *   reply in the comparison colour, arrive from alternating sides; each new message pushes the stack
 *   up, after a typing bubble for the reply and the follow-up. The sender names the first bubble; the
 *   time and status sit in the reply's footer.
 * - `chat-pair-screenshot-receipt` (S008): a vector message receipt. Its sender/time header opens
 *   first, then the question lands, a typing pause brings the reply (with its status under it), and a
 *   compact follow-up bubble closes it. The receipt keeps its final size; nothing moves inside it.
 *
 * Messages follow the kit's bounded message policy (`messageSchedule`): every message has arrived
 * by 45% of the time before the outro, and a short graphic drops its typing pauses. A slot whose
 * fields are all empty collapses; with nothing at all to say, one bubble holds three still dots.
 * Bubbles never fade over each other or their text: they scale in opaque (`popOpaque`), their text
 * fades on top once they stand, and on the way out the text leaves before its bubble.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const Z = { card: 0, rule: 1, bubble: 2, text: 4 } as const;

const field = (input: GraphicBuildInput, key: string) => input.fields[key]?.text ?? "";
const joinDot = (...parts: string[]) => parts.map((part) => part.trim()).filter(Boolean).join(" · ");
const still = (t: number, x: number, y: number): Track => ({ x: [[t, x]], y: [[t, y]] });
const shifted = (path: readonly PathCmd[], dx: number, dy: number): PathCmd[] =>
  path.map((command): PathCmd => {
    switch (command[0]) {
      case "Z": return command;
      case "C": return ["C", command[1] + dx, command[2] + dy, command[3] + dx, command[4] + dy, command[5] + dx, command[6] + dy];
      default: return [command[0], command[1] + dx, command[2] + dy];
    }
  });

interface Faces {
  readonly message: GraphicFace;
  readonly titleBold: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
}

const facesOf = (input: GraphicBuildInput): Faces => ({
  message: graphicFace(input.fonts.title ?? "Inter Tight"),
  titleBold: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
  body: graphicFace(input.fonts.body ?? "Inter"),
  bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
});

/** One bubble's content, laid out: an optional label row above the text and an optional footer row below. */
interface Bubble {
  readonly side: "start" | "end";
  readonly fill: string;
  readonly ink: string;
  readonly header: TextBlock | null;
  readonly headerColour: string;
  readonly text: TextBlock;
  readonly footer: TextBlock | null;
  readonly footerColour: string;
  /** A small check before the footer text, in this colour. */
  readonly check: string | null;
  readonly width: number;
  readonly height: number;
  readonly padX: number;
  readonly padY: number;
  readonly gap: number;
  readonly checkSize: number;
}

interface BubbleSpec {
  readonly side: "start" | "end";
  readonly fill: string;
  readonly ink: string;
  readonly header?: { readonly text: string; readonly colour: string };
  readonly text: string;
  readonly footer?: { readonly text: string; readonly colour: string; readonly check: string | null };
}

interface BubbleStyle {
  readonly maxWidth: number;
  readonly minWidth: number;
  readonly padX: number;
  readonly padY: number;
  readonly size: number;
  readonly min: number;
  readonly lines: number;
  readonly lineHeight: number;
  readonly labelSize: number;
  readonly labelGap: number;
  readonly checkSize: number;
}

/** Lay out a bubble, or null when every slot it holds is empty. */
function layoutBubble(input: GraphicBuildInput, faces: Faces, spec: BubbleSpec, style: BubbleStyle): Bubble | null {
  const { u, measure } = input;
  const inner = style.maxWidth - 2 * style.padX * u;
  const header = spec.header?.text.trim() ? textBlock({ text: spec.header.text, font: faces.bodyBold, sizePx: style.labelSize * u, minSizePx: style.labelSize * 0.8 * u, maxWidth: inner }, measure) : null;
  const checkSize = spec.footer?.check ? style.checkSize * u : 0;
  const footer = spec.footer?.text.trim()
    ? textBlock({ text: spec.footer.text, font: faces.body, sizePx: style.labelSize * 0.92 * u, minSizePx: style.labelSize * 0.72 * u, maxWidth: inner - (checkSize > 0 ? checkSize + 8 * u : 0) }, measure)
    : null;
  const text = textBlock({ text: spec.text, font: faces.message, sizePx: style.size * u, minSizePx: style.min * u, maxWidth: inner, maxLines: style.lines, lineHeight: style.lineHeight }, measure);
  if (!header && !footer && text.lines.length === 0) return null;
  const gap = style.labelGap * u;
  const rows = [header?.height ?? 0, text.height, footer?.height ?? 0].filter((height) => height > 0);
  const contentHeight = rows.reduce((sum, height) => sum + height, 0) + gap * Math.max(0, rows.length - 1);
  const contentWidth = Math.max(header?.width ?? 0, text.width, footer ? footer.width + (checkSize > 0 ? checkSize + 8 * u : 0) : 0);
  return {
    side: spec.side,
    fill: spec.fill,
    ink: spec.ink,
    header,
    headerColour: spec.header?.colour ?? spec.ink,
    text,
    footer,
    footerColour: spec.footer?.colour ?? spec.ink,
    check: footer ? (spec.footer?.check ?? null) : null,
    width: Math.max(style.minWidth * u, contentWidth + 2 * style.padX * u),
    height: contentHeight + 2 * style.padY * u,
    padX: style.padX * u,
    padY: style.padY * u,
    gap,
    checkSize,
  };
}

/** Where a bubble sits at rest: its centre and the corner its tail rounds (the pivot it pops from). */
interface Placed {
  readonly bubble: Bubble;
  readonly cx: number;
  readonly cy: number;
  readonly pivot: { readonly x: number; readonly y: number };
}

function place(bubble: Bubble, top: number, x1: number, x2: number, rtl: boolean): Placed {
  // Incoming on the reading start, outgoing on the reading end.
  const onLeft = (bubble.side === "start") !== rtl;
  const cx = onLeft ? x1 + bubble.width / 2 : x2 - bubble.width / 2;
  const cy = top + bubble.height / 2;
  return { bubble, cx, cy, pivot: { x: onLeft ? cx - bubble.width / 2 : cx + bubble.width / 2, y: cy + bubble.height / 2 } };
}

const BUBBLE_RADIUS = 34;
const TAIL_RADIUS = 8;

interface Motion {
  /** The pivot's y frames of this bubble; text rides the same offsets. */
  readonly y: (restY: number) => Frames;
  readonly arrive: Beat;
  /** The text fades in over this; it fades out over `textOut`. */
  readonly textIn: Beat;
  readonly textOut: Beat;
  /** The bubble leaves over this. */
  readonly bubbleOut: Beat;
}

/** The pieces of one placed bubble: the bubble (popping from its tail corner) and its rows. */
function bubblePieces(input: GraphicBuildInput, id: string, at: Placed, motion: Motion, rtl: boolean): Piece[] {
  const { u, toMs, language } = input;
  const b = at.bubble;
  const pieces: Piece[] = [];
  const onLeft = at.pivot.x < at.cx;
  const path = chatBubblePath(b.width, b.height, BUBBLE_RADIUS * u, TAIL_RADIUS * u, onLeft ? "left" : "right");
  const popFrames: Frames = [[motion.arrive.startMs, 0], [motion.arrive.startMs + motion.arrive.durMs, 1, "outBack"]];
  const outScale: Frames = [[motion.bubbleOut.startMs, 1], [motion.bubbleOut.startMs + motion.bubbleOut.durMs, 0.9, "in"]];
  const scale: Frames = [...popFrames, ...outScale];
  pieces.push({
    id,
    kind: "shape",
    z: Z.bubble,
    fromMs: motion.arrive.startMs,
    toMs,
    track: {
      x: [[motion.arrive.startMs, at.pivot.x]],
      y: motion.y(at.pivot.y),
      sx: scale,
      sy: scale,
      o: [[motion.bubbleOut.startMs, 1], [motion.bubbleOut.startMs + motion.bubbleOut.durMs, 0]],
    },
    origin: originFor(at.pivot, { x: at.cx, y: at.cy }),
    path,
    fill: { colour: b.fill },
  });

  const x1 = at.cx - b.width / 2 + b.padX;
  const x2 = at.cx + b.width / 2 - b.padX;
  const textTrack = (x: number, restY: number): Track => ({ x: [[motion.textIn.startMs, x]], y: motion.y(restY), o: fadeFrames(motion.textIn, motion.textOut) });
  let cursor = at.cy - b.height / 2 + b.padY;
  // The bubble's lines, footer and check are neighbours (their extents can meet): they fade in turn on it.
  const content: Piece[] = [];
  const rows: { block: TextBlock; colour: string; id: string; check?: string | null }[] = [];
  if (b.header) rows.push({ block: b.header, colour: b.headerColour, id: `${id}:header` });
  if (b.text.lines.length > 0) rows.push({ block: b.text, colour: b.ink, id: `${id}:text` });
  if (b.footer) rows.push({ block: b.footer, colour: b.footerColour, id: `${id}:footer`, check: b.check });
  rows.forEach((row, index) => {
    if (index > 0) cursor += b.gap;
    const isFooter = row.id.endsWith(":footer");
    row.block.lines.forEach((line, lineIndex) => {
      // The footer (time and status) sits at the bubble's far end, like a message timestamp.
      const align = isFooter ? "end" : "start";
      const reserve = isFooter && row.check ? b.checkSize + 8 * u : 0;
      const lx1 = isFooter && !rtl ? x1 : x1 + (rtl ? reserve : 0);
      const lx2 = isFooter && !rtl ? x2 - reserve : x2;
      const anchor = lineAnchor(line, align, lx1, lx2);
      content.push(blockTextPiece(row.block, {
        id: `${row.id}:${lineIndex}`,
        z: Z.text,
        fromMs: motion.textIn.startMs,
        toMs,
        text: line.text,
        fill: row.colour,
        anchor: anchor.anchor,
        track: textTrack(anchor.x, cursor + line.baseline),
        language,
      }));
    });
    if (isFooter && row.check) {
      const line = row.block.lines[0]!;
      const cy = cursor + line.baseline - (row.block.font.capHeight * row.block.sizePx) / 2;
      const cx = rtl ? x1 + b.checkSize / 2 : x2 - b.checkSize / 2;
      content.push({ id: `${row.id}:check`, kind: "shape", z: Z.text, fromMs: motion.textIn.startMs, toMs, track: textTrack(cx, cy), path: icon("check", b.checkSize).body, fill: { colour: row.check } });
    }
    cursor += row.block.height;
  });
  pieces.push(...inTurn(content, motion.textIn, motion.textOut));
  return pieces;
}

/** A typing bubble with three hopping dots, standing in `slot` (bottom-aligned, on the bubble's side) for `typing`. */
function typingPieces(input: GraphicBuildInput, id: string, side: { readonly left: boolean; readonly x: number; readonly bottom: number }, fill: string, ink: string, typing: Beat): Piece[] {
  const { u } = input;
  const width = 118 * u;
  const height = 70 * u;
  const end = typing.startMs + typing.durMs;
  const cx = side.left ? side.x + width / 2 : side.x - width / 2;
  const cy = side.bottom - height / 2;
  const pivot = { x: side.left ? side.x : side.x, y: side.bottom };
  const popMs = Math.min(180, typing.durMs * 0.35);
  const scale: Frames = [[typing.startMs, 0], [typing.startMs + popMs, 1, "outBack"]];
  return [
    {
      id,
      kind: "shape",
      z: Z.bubble,
      fromMs: typing.startMs,
      toMs: end,
      track: { x: [[typing.startMs, pivot.x]], y: [[typing.startMs, pivot.y]], sx: scale, sy: scale },
      origin: originFor(pivot, { x: cx, y: cy }),
      path: chatBubblePath(width, height, BUBBLE_RADIUS * u, TAIL_RADIUS * u, side.left ? "left" : "right"),
      fill: { colour: fill },
    },
    ...typingDots({ id: `${id}:dot`, z: Z.text, x: cx - 22 * u, y: cy, startMs: typing.startMs + popMs, endMs: end, radius: 7 * u, spacing: 22 * u, bounce: 7 * u, colour: ink }),
  ];
}

/** Three still dots in one bubble: the "nothing to say yet" state when every slot is empty. */
function placeholderPieces(input: GraphicBuildInput, ph: Phases, fill: string, ink: string): Piece[] {
  const { u, toMs } = input;
  const centre = input.centerPx;
  const width = 160 * u;
  const height = 84 * u;
  const pivot = { x: centre.x - width / 2, y: centre.y + height / 2 };
  const enter = introSpan(ph, 0, 0.8);
  const scale: Frames = [[enter.startMs, 0], [enter.startMs + enter.durMs, 1, "outBack"]];
  const outBeat = outroSpan(ph, 0, 1);
  const dots = [-1, 0, 1].flatMap((k) => shifted(dotPath(8 * u), k * 26 * u, 0));
  return [
    { id: "empty", kind: "shape", z: Z.bubble, fromMs: input.fromMs, toMs, track: { x: [[enter.startMs, pivot.x]], y: [[enter.startMs, pivot.y]], sx: scale, sy: scale, o: [[outBeat.startMs + outBeat.durMs / 2, 1], [outBeat.startMs + outBeat.durMs, 0]] }, origin: originFor(pivot, centre), path: chatBubblePath(width, height, BUBBLE_RADIUS * u, TAIL_RADIUS * u, "left"), fill: { colour: fill } },
    { id: "empty:dots", kind: "shape", z: Z.text, fromMs: enter.startMs + enter.durMs, toMs, track: { ...still(enter.startMs, centre.x, centre.y), o: fadeFrames({ startMs: enter.startMs + enter.durMs, durMs: 120 }, { startMs: outBeat.startMs, durMs: outBeat.durMs / 2 }) }, path: dots, fill: { colour: ink } },
  ];
}

/** The time by which every message has arrived: 45% of the way to the outro (a mid-graphic frame shows the whole chat), never inside the intro. */
const arrivalDeadline = (ph: Phases, from: number) => Math.max(from, ph.fromMs + 0.45 * (ph.outroStart - ph.fromMs));

const TIMING_MESSAGES = { typingMs: 560, arriveMs: 340, gapMs: 200 } as const;

// ─── Chat ─────────────────────────────────────────────────────────────────

const STACK = {
  width: 820,
  gap: 18,
  style: { maxWidth: 640, minWidth: 0, padX: 30, padY: 22, size: 40, min: 34, lines: 3, lineHeight: 1.26, labelSize: 26, labelGap: 14, checkSize: 26 },
  timing: { introMs: 450, outroMs: 320 },
} as const;

function chatClassic(input: GraphicBuildInput): GraphicBuildResult {
  const { u, colours, fromMs, toMs, measure } = input;
  const ph = phases(fromMs, toMs, STACK.timing);
  const centre = input.centerPx;
  const faces = facesOf(input);
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const secondary = colours.secondary!;
  const replyInk = contrastText(secondary, ink, panelColour);
  const style = { ...STACK.style, maxWidth: STACK.style.maxWidth * u };

  const specs: BubbleSpec[] = [
    { side: "start", fill: panelColour, ink, header: { text: field(input, "sender"), colour: accent }, text: field(input, "message1") },
    { side: "end", fill: secondary, ink: replyInk, text: field(input, "message2"), footer: { text: joinDot(field(input, "time"), field(input, "status")), colour: mutedText(replyInk, secondary, 0.3), check: accent } },
    { side: "start", fill: panelColour, ink, text: field(input, "message3") },
  ];
  const bubbles = specs.map((spec) => layoutBubble(input, faces, spec, style)).filter((bubble): bubble is Bubble => bubble !== null);
  if (bubbles.length === 0) {
    const pieces = placeholderPieces(input, ph, panelColour, mutedText(ink, panelColour, 0.45));
    return { pieces, box: restBox(pieces, measure, ph, centre) };
  }
  const firstText = bubbles.find((bubble) => bubble.text.lines.length > 0)?.text;
  const rtl = firstText?.direction === "rtl";
  const gap = STACK.gap * u;
  const total = bubbles.reduce((sum, bubble) => sum + bubble.height, 0) + gap * (bubbles.length - 1);
  const x1 = centre.x - (STACK.width / 2) * u;
  const x2 = centre.x + (STACK.width / 2) * u;
  let top = centre.y - total / 2;
  const placed = bubbles.map((bubble) => {
    const at = place(bubble, top, x1, x2, rtl);
    top += bubble.height + gap;
    return at;
  });
  const bottom = centre.y + total / 2;

  const schedule: MessageBeat[] = messageSchedule({ startMs: fromMs, endMs: arrivalDeadline(ph, ph.introEnd) }, placed.length, { ...TIMING_MESSAGES, typed: (index) => index > 0 });
  // Each later message pushes the stack up by its own height when its typing (or arrival) starts.
  const pushes = schedule.map((beat, index) => {
    const startMs = beat.typing?.startMs ?? beat.arrive.startMs;
    const durMs = beat.typing ? Math.min(240, beat.typing.durMs * 0.4) : Math.min(240, beat.arrive.durMs * 0.6);
    return { startMs, durMs, by: placed[index]!.bubble.height + gap };
  });
  const textOut = outroSpan(ph, 0, 0.45);
  const bubbleOut = outroSpan(ph, 0.45, 1);
  const sinkBy = 10 * u;

  const pieces: Piece[] = [];
  placed.forEach((at, index) => {
    const later = pushes.slice(index + 1);
    const arrive = schedule[index]!.arrive;
    const y = (restY: number): Frames => {
      let current = restY + later.reduce((sum, push) => sum + push.by, 0);
      const frames: [number, number, Ease?][] = [[arrive.startMs, current]];
      for (const push of later) {
        frames.push([push.startMs, current], [push.startMs + push.durMs, current - push.by, "outQuint"]);
        current -= push.by;
      }
      frames.push([textOut.startMs, current], [bubbleOut.startMs + bubbleOut.durMs, current + sinkBy, "in"]);
      return frames;
    };
    const textIn = { startMs: arrive.startMs + arrive.durMs * 0.5, durMs: Math.max(1, arrive.durMs * 0.5) };
    pieces.push(...bubblePieces(input, `message:${index}`, at, { y, arrive, textIn, textOut, bubbleOut }, rtl));
    const typing = schedule[index]!.typing;
    if (typing) {
      const left = at.pivot.x < at.cx;
      // A beat after the push starts, so the bubble above has cleared the slot.
      const delay = Math.min(80, typing.durMs * 0.15);
      pieces.push(...typingPieces(input, `typing:${index}`, { left, x: at.pivot.x, bottom }, at.bubble.fill, mutedText(at.bubble.ink, at.bubble.fill, 0.35), { startMs: typing.startMs + delay, durMs: typing.durMs - delay }));
    }
  });
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── Screenshot receipt ───────────────────────────────────────────────────

const RECEIPT = {
  card: { width: 760, minWidth: 600, radius: 36, padX: 32, padY: 30 },
  header: { disc: 56, gap: 16, name: 32, nameMin: 24, time: 26, timeMin: 20, ruleGap: 22, rule: 2 },
  gap: 14,
  bubbleShare: 0.8,
  style: { maxWidth: 0, minWidth: 0, padX: 26, padY: 18, size: 36, min: 30, lines: 3, lineHeight: 1.26, labelSize: 24, labelGap: 12, checkSize: 24 },
  compact: { size: 30, min: 26, lines: 2, padX: 22, padY: 14 },
  status: { gap: 10, size: 24, min: 20, check: 24 },
  timing: { introMs: 450, outroMs: 340 },
} as const;

function screenshotReceipt(input: GraphicBuildInput): GraphicBuildResult {
  const L = RECEIPT;
  const { u, colours, fromMs, toMs, measure, language } = input;
  const ph = phases(fromMs, toMs, L.timing);
  const centre = input.centerPx;
  const faces = facesOf(input);
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const secondary = colours.secondary!;
  const muted = mutedText(ink, panelColour, 0.45);
  const incoming = neutralTrack(panelColour, ink, 0.09);

  const inner = (L.card.width - 2 * L.card.padX) * u;
  const style = { ...L.style, maxWidth: inner * L.bubbleShare };
  const compact = { ...style, ...L.compact };
  const sender = field(input, "sender");
  const timeBlock = textBlock({ text: field(input, "time"), font: faces.body, sizePx: L.header.time * u, minSizePx: L.header.timeMin * u, maxWidth: inner * 0.3 }, measure);
  const nameRoom = inner - (L.header.disc + L.header.gap) * u - (timeBlock.lines.length > 0 ? timeBlock.width + L.header.gap * u : 0);
  const nameBlock = textBlock({ text: sender, font: faces.titleBold, sizePx: L.header.name * u, minSizePx: L.header.nameMin * u, maxWidth: nameRoom }, measure);
  const outgoingInk = contrastText(accent, ink, panelColour);
  const bubbles = [
    layoutBubble(input, faces, { side: "start", fill: incoming, ink, text: field(input, "message1") }, style),
    layoutBubble(input, faces, { side: "end", fill: accent, ink: outgoingInk, text: field(input, "message2") }, style),
    layoutBubble(input, faces, { side: "start", fill: incoming, ink, text: field(input, "message3") }, compact),
  ];
  const statusBlock = textBlock({ text: field(input, "status"), font: faces.body, sizePx: L.status.size * u, minSizePx: L.status.min * u, maxWidth: inner * 0.6 }, measure);
  const hasStatus = statusBlock.lines.length > 0;

  // Rows, relative to the content's top.
  const header = L.header.disc * u;
  const ruleY = header + L.header.ruleGap * u;
  let cursor = ruleY + L.header.rule * u + L.header.ruleGap * u;
  const tops: number[] = [];
  let statusTop: number | null = null;
  bubbles.forEach((bubble, index) => {
    tops.push(cursor);
    if (bubble) cursor += bubble.height + L.gap * u;
    // The status reads under the reply (or where it would be).
    if (index === 1 && hasStatus) {
      statusTop = cursor - (bubble ? L.gap * u - L.status.gap * u : 0);
      cursor = statusTop + faces.body.capHeight * statusBlock.sizePx + 0.24 * statusBlock.sizePx + L.gap * u;
    }
  });
  const contentHeight = cursor - L.gap * u;
  const cardWidth = L.card.width * u;
  const cardHeight = contentHeight + 2 * L.card.padY * u;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const top = centre.y - contentHeight / 2;
  const rtl = (bubbles.find((bubble) => bubble && bubble.text.lines.length > 0)?.text.direction ?? nameBlock.direction) === "rtl";
  const start = (offset: number) => (rtl ? right - offset : left + offset);

  const pieces: Piece[] = [];
  // Out: every text leaves first, then the bubbles and header pieces, then the card.
  const textExit: Step = { move: combine(sink(8 * u), fade()), beat: outroSpan(ph, 0, 0.3) };
  const shapeOut = outroSpan(ph, 0.3, 0.56);
  const shapeExit: Step = { move: combine(shrink(0.9), fade()), beat: shapeOut };
  const enter = (from: number, to: number, move: Move = rise(12 * u)): Step => ({ move, beat: introSpan(ph, from, to) });

  pieces.push(panel({
    id: "card",
    z: Z.card,
    fromMs,
    toMs,
    width: cardWidth,
    height: cardHeight,
    radius: L.card.radius * u,
    fill: panelColour,
    shadow: softShadow(u, 0.24),
    track: moveTrack(centre, { move: { ...combine(rise(36 * u), fadeScale(0.95)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.6) }, { move: sink(30 * u), beat: outroSpan(ph, 0.56, 1) }),
  }));

  // Header: the sender's disc and name, the time at the far end, a rule under them.
  const discAt = { x: start((L.header.disc / 2) * u), y: top + header / 2 };
  const discGeometry = moveTrack(discAt, { move: pop(0.4), beat: introSpan(ph, 0.25, 0.75) }, shapeExit);
  const layered = layeredTracks(discGeometry, introSpan(ph, 0.25, 0.6), { startMs: textExit.beat.startMs, durMs: shapeOut.startMs + shapeOut.durMs - textExit.beat.startMs });
  pieces.push(...avatar({ id: "disc", z: Z.bubble, fromMs, toMs, x: discAt.x, y: discAt.y, diameter: L.header.disc * u, name: sender, slot: "sender", image: null, fill: secondary, ink: contrastText(secondary), font: faces.bodyBold, track: layered.backing, inkTrack: layered.foreground, language }, measure).pieces);
  const nameLine = nameBlock.lines[0];
  const headerRow: Piece[] = [];
  if (nameLine) {
    const nx1 = rtl ? right - (L.header.disc + L.header.gap) * u - nameLine.width : left + (L.header.disc + L.header.gap) * u;
    const at = lineAnchor(nameLine, "start", nx1, nx1 + nameLine.width);
    headerRow.push(blockTextPiece(nameBlock, { id: "sender", z: Z.text, fromMs: introAt(ph, 0.3), toMs, text: nameLine.text, fill: ink, anchor: at.anchor, track: moveTrack({ x: at.x, y: discAt.y + (faces.titleBold.capHeight * nameBlock.sizePx) / 2 }, enter(0.3, 0.75), textExit), language }));
  }
  const timeLine = timeBlock.lines[0];
  if (timeLine) {
    const tx1 = rtl ? left : right - timeLine.width;
    const at = lineAnchor(timeLine, "start", tx1, tx1 + timeLine.width);
    headerRow.push(blockTextPiece(timeBlock, { id: "time", z: Z.text, fromMs: introAt(ph, 0.36), toMs, text: timeLine.text, fill: muted, anchor: at.anchor, track: moveTrack({ x: at.x, y: discAt.y + (faces.body.capHeight * timeBlock.sizePx) / 2 }, enter(0.36, 0.8, combine(rise(8 * u), fade())), textExit), language }));
  }
  // The name and the time share a row (their ink boxes can meet): they fade in turn.
  pieces.push(...inTurn(headerRow, introSpan(ph, 0.3, 0.8), textExit.beat));
  const ruleBox = { x1: left, x2: right, y1: top + ruleY, y2: top + ruleY + L.header.rule * u };
  const ruleDraw = introSpan(ph, 0.4, 0.95);
  pieces.push({
    id: "rule",
    kind: "shape",
    z: Z.rule,
    fromMs: ruleDraw.startMs,
    toMs: shapeOut.startMs + shapeOut.durMs,
    track: still(ruleDraw.startMs, 0, 0),
    path: roundedRectPath(ruleBox.x1, ruleBox.y1, ruleBox.x2 - ruleBox.x1, ruleBox.y2 - ruleBox.y1, (L.header.rule / 2) * u),
    fill: { colour: neutralTrack(panelColour, ink, 0.14) },
    clip: wipeClip({ ...ruleBox, y1: ruleBox.y1 - 2, y2: ruleBox.y2 + 2 }, rtl ? "right" : "left", ruleDraw, shapeOut),
  });

  // The conversation: question, typing pause, reply, typing pause, follow-up.
  const live = bubbles.map((bubble, index) => (bubble ? { bubble, index } : null)).filter((entry): entry is { bubble: Bubble; index: number } => entry !== null);
  const schedule = messageSchedule({ startMs: introAt(ph, 0.6), endMs: arrivalDeadline(ph, ph.introEnd) }, live.length, { ...TIMING_MESSAGES, typed: (order) => live[order]!.index > 0 });
  live.forEach(({ bubble, index }, order) => {
    const at = place(bubble, top + tops[index]!, left, right, rtl);
    const { arrive, typing } = schedule[order]!;
    const textIn = { startMs: arrive.startMs + arrive.durMs * 0.5, durMs: Math.max(1, arrive.durMs * 0.5) };
    const y = (restY: number): Frames => [[arrive.startMs, restY], [textExit.beat.startMs, restY], [shapeOut.startMs + shapeOut.durMs, restY + 8 * u, "in"]];
    pieces.push(...bubblePieces(input, `message:${index}`, at, { y, arrive, textIn, textOut: textExit.beat, bubbleOut: shapeOut }, rtl));
    if (typing) {
      const leftSide = at.pivot.x < at.cx;
      // The typing bubble stands where the message will land, on its side, from its top.
      const typingBottom = top + tops[index]! + Math.min(bubble.height, 70 * u);
      pieces.push(...typingPieces(input, `typing:${index}`, { left: leftSide, x: at.pivot.x, bottom: typingBottom }, bubble.fill, mutedText(bubble.ink, bubble.fill, 0.35), typing));
    }
    if (index === 1 && hasStatus && statusTop !== null) {
      // The status (with a read check) under the reply, once it has landed.
      const statusIn = { startMs: arrive.startMs + arrive.durMs, durMs: Math.max(1, Math.min(220, arrive.durMs * 0.6)) };
      const line = statusBlock.lines[0]!;
      const baseline = top + statusTop + faces.body.capHeight * statusBlock.sizePx;
      const checkSize = L.status.check * u;
      const reserve = checkSize + 8 * u;
      const sx1 = rtl ? left + reserve : right - reserve - line.width;
      const anchorAt = lineAnchor(line, "start", sx1, sx1 + line.width);
      const statusTrack = (x: number, restY: number): Track => ({ x: [[statusIn.startMs, x]], y: [[statusIn.startMs, restY]], o: fadeFrames(statusIn, textExit.beat) });
      pieces.push(blockTextPiece(statusBlock, { id: "status", z: Z.text, fromMs: statusIn.startMs, toMs, text: line.text, fill: muted, anchor: anchorAt.anchor, track: statusTrack(anchorAt.x, baseline), language }));
      const checkX = rtl ? left + checkSize / 2 : right - checkSize / 2;
      pieces.push({ id: "status:check", kind: "shape", z: Z.text, fromMs: statusIn.startMs, toMs, track: statusTrack(checkX, baseline - (faces.body.capHeight * statusBlock.sizePx) / 2), path: icon("check", checkSize).body, fill: { colour: accent } });
    }
  });

  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "chat-classic": chatClassic,
  "chat-pair-screenshot-receipt": screenshotReceipt,
};

export const chatPairProgram: GraphicProgram = {
  family: "chat-pair",
  build: (input) => (VARIANTS[input.variant] ?? chatClassic)(input),
};
