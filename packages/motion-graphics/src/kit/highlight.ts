import type { Clip, Ease, Frames, Measure, ShapePiece } from "@narriflow/caption-scene";
import { dotPath } from "./icons";
import { type Beat, wipeClip } from "./motion";
import type { TextBlock } from "./text";

/**
 * Highlight and typing reveals: where an editable phrase sits inside a wrapped text block (for a
 * marker, an underline or a coloured run), clips that reveal it, bounded typing dots, and the
 * authored timing of a message sequence. The text itself stays whole and editable: a highlight is
 * drawn over the block's own lines, never by re-wrapping them.
 */

/** Where a phrase sits on one line of a block, px from the line's left edge (visual order). */
export interface PhraseSpan {
  /** Index of the line in the block. */
  readonly line: number;
  readonly x1: number;
  readonly x2: number;
  /** The part of the phrase on this line, as drawn. */
  readonly text: string;
}

const collapse = (text: string) => text.replace(/\s+/gu, " ").trim();

/**
 * The spans of the first occurrence of `phrase` in `block`, one per line it touches (a phrase may
 * wrap). Matching runs on the drawn text as written: lines rejoin with the space the wrap replaced,
 * or with nothing where a word broke (a script written without spaces, an overlong word). It ignores
 * case and runs of whitespace; an empty or absent phrase gives `[]`. A right-to-left line counts its
 * offsets from the right edge, so the span covers the phrase's glyphs when the line is one direction.
 */
export function phraseSpans(block: TextBlock, phrase: string, measure: Measure): PhraseSpan[] {
  const wanted = collapse(phrase);
  if (wanted === "" || block.lines.length === 0) return [];
  const separators = block.lines.map((line, index) => (index === 0 || line.continues ? "" : " "));
  const joined = block.lines.map((line, index) => `${separators[index]}${line.text}`).join("");
  const lowered = joined.toLowerCase();
  // `toLowerCase` keeps lengths for nearly every script; fall back to an exact match when it does not.
  const caseless = lowered.length === joined.length;
  const at = caseless ? lowered.indexOf(wanted.toLowerCase()) : joined.indexOf(wanted);
  if (at < 0) return [];
  const end = at + wanted.length;
  const advance = (text: string) => (text === "" ? 0 : measure(text, block.font.face, block.sizePx, block.letterSpacingEm).advance);
  const spans: PhraseSpan[] = [];
  let offset = 0;
  block.lines.forEach((line, index) => {
    offset += separators[index]!.length;
    const from = Math.max(at, offset) - offset;
    const to = Math.min(end, offset + line.text.length) - offset;
    offset += line.text.length;
    if (to <= from) return;
    const lead = line.text.slice(0, from);
    const text = line.text.slice(from, to).trim();
    if (text === "") return;
    const leadWidth = advance(lead.trimEnd() === lead ? lead : `${lead.trimEnd()} `);
    const width = advance(text);
    const x1 = line.direction === "rtl" ? line.width - leadWidth - width : leadWidth;
    spans.push({ line: index, x1: Math.max(0, x1), x2: Math.min(line.width, x1 + width), text });
  });
  return spans;
}

/** `beat` cut into consecutive pieces proportional to `weights` (a wipe that runs line after line). */
export function splitBeat(beat: Beat, weights: readonly number[]): Beat[] {
  const total = weights.reduce((sum, weight) => sum + Math.max(0, weight), 0);
  let startMs = beat.startMs;
  return weights.map((weight) => {
    const durMs = total > 0 ? (beat.durMs * Math.max(0, weight)) / total : beat.durMs / Math.max(1, weights.length);
    const part = { startMs, durMs };
    startMs += durMs;
    return part;
  });
}

/**
 * The pair of clips that split one region between two pieces drawn over the same glyphs: `cover`
 * shows the part a wipe has revealed (a marker, recoloured text), `rest` everything else (the
 * original text, so the two never paint the same pixel). Both wipe in from `side` over `enter` and,
 * when `exit` is given, wipe back out towards the opposite side. For pieces that are still while
 * the clips move.
 */
export function revealClips(
  box: { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number },
  side: "left" | "right" | "top" | "bottom",
  enter: Beat,
  exit: Beat | null = null,
  ease: Ease = "inOut",
): { cover: Clip; rest: Clip } {
  const cover = wipeClip(box, side, enter, exit, ease);
  return { cover, rest: { ...cover, inverse: true } };
}

export interface TypingDotsOptions {
  /** Id prefix: dots are `<id>:0..2`. */
  readonly id: string;
  readonly z: number;
  /** Centre of the first dot, canvas px; the others follow towards `direction`. */
  readonly x: number;
  readonly y: number;
  /** The dots show over `[startMs, endMs)`. */
  readonly startMs: number;
  readonly endMs: number;
  readonly radius: number;
  /** Centre to centre, px. */
  readonly spacing: number;
  /** How high a dot hops, px. */
  readonly bounce: number;
  readonly colour: string;
  readonly direction?: "ltr" | "rtl";
  /** One hop cycle per dot, ms (default 360). */
  readonly periodMs?: number;
  /** Fade-in of each dot, ms (default 90). */
  readonly fadeMs?: number;
}

/**
 * Three typing dots hopping in turn over a bounded window: whole hops only, so the motion ends
 * at rest. Each dot is one opaque shape that fades in once and ends with the window.
 */
export function typingDots(options: TypingDotsOptions): ShapePiece[] {
  const period = options.periodMs ?? 360;
  const fadeMs = Math.min(options.fadeMs ?? 90, Math.max(1, (options.endMs - options.startMs) / 3));
  const step = options.direction === "rtl" ? -options.spacing : options.spacing;
  return [0, 1, 2].map((index) => {
    const x = options.x + step * index;
    const y: [number, number, Ease?][] = [[options.startMs, options.y]];
    for (let t = options.startMs + index * (period / 4); t + period / 2 <= options.endMs; t += period) {
      y.push([t, options.y], [t + period / 4, options.y - options.bounce, "out"], [t + period / 2, options.y, "in"]);
    }
    const o: Frames = [[options.startMs, 0], [options.startMs + fadeMs, 1]];
    return {
      id: `${options.id}:${index}`,
      kind: "shape",
      z: options.z,
      fromMs: options.startMs,
      toMs: options.endMs,
      track: { x: [[options.startMs, x]], y, o },
      path: dotPath(options.radius),
      fill: { colour: options.colour },
    } satisfies ShapePiece;
  });
}

/** One message of a sequence: an optional typing pause, then its arrival. */
export interface MessageBeat {
  readonly typing: Beat | null;
  readonly arrive: Beat;
}

export interface MessageTiming {
  /** Typing pause before each typed message, ms. */
  readonly typingMs: number;
  /** A message's entrance, ms. */
  readonly arriveMs: number;
  /** Still time after a message before the next starts, ms. */
  readonly gapMs: number;
  /** Which messages get a typing pause (by index). */
  readonly typed: (index: number) => boolean;
}

/** A typing pause shorter than this reads as a flicker: it is dropped and the message arrives at once. */
export const MIN_TYPING_MS = 240;

/**
 * The authored timing of `count` messages that must all have arrived inside `window` (a message
 * sequence's bounded policy): each message takes its natural slot (typing, arrival, gap) when they
 * fit, and every slot shrinks by the same factor when they do not. A pause that shrinks below
 * `MIN_TYPING_MS` is dropped, the message arriving at the start of its slot.
 */
export function messageSchedule(window: { readonly startMs: number; readonly endMs: number }, count: number, timing: MessageTiming): MessageBeat[] {
  const natural = Array.from({ length: count }, (_, index) => (timing.typed(index) ? timing.typingMs : 0) + timing.arriveMs + timing.gapMs);
  // The last message needs no trailing gap to fit.
  const needed = natural.reduce((sum, ms) => sum + ms, 0) - (count > 0 ? timing.gapMs : 0);
  const room = Math.max(0, window.endMs - window.startMs);
  const factor = needed > room && needed > 0 ? room / needed : 1;
  let at = window.startMs;
  return natural.map((_, index) => {
    const typingMs = timing.typed(index) ? timing.typingMs * factor : 0;
    const typing = typingMs >= MIN_TYPING_MS ? { startMs: at, durMs: typingMs } : null;
    const arrive = { startMs: at + (typing ? typingMs : 0), durMs: Math.max(1, timing.arriveMs * factor) };
    at += typingMs + timing.arriveMs * factor + timing.gapMs * factor;
    return { typing, arrive };
  });
}
