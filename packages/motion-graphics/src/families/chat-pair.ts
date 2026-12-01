import { chatBubblePath, type Ease, type Frames, type PathCmd, type Piece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  contrastText,
  dotPath,
  fadeFrames,
  type GraphicFace,
  graphicFace,
  icon,
  inTurn,
  introSpan,
  lineAnchor,
  type MessageBeat,
  messageSchedule,
  mutedText,
  originFor,
  outroSpan,
  type Phases,
  phases,
  restBox,
  type TextBlock,
  textBlock,
  typingDots,
} from "../kit";

/**
 * chat-pair: a short conversation with sequential message arrivals (families.md §13). Three fixed
 * message slots: the question (incoming), the reply (outgoing) and the follow-up (incoming).
 *
 * - `chat-classic` (OpusClip's Chat): free-standing bubbles, incoming in the panel colour and the
 *   reply in the comparison colour, arrive from alternating sides; each new message pushes the stack
 *   up, after a typing bubble for the reply and the follow-up. The sender names the first bubble; the
 *   time and status sit in the reply's footer.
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

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "chat-classic": chatClassic,
};

export const chatPairProgram: GraphicProgram = {
  family: "chat-pair",
  build: (input) => (VARIANTS[input.variant] ?? chatClassic)(input),
};
