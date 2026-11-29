import { type Clip, type Ease, type Frames, type PathCmd, type Piece, roundedRectPath, type Shadow, type Track } from "@narriflow/caption-scene";
import { type Beat, fadeFrames, type Move, moveTrack, originFor, type Step } from "./motion";
import type { Phases } from "./phases";
import { blockTextPiece, type TextBlock } from "./text";

/**
 * A two-state action button (Subscribe → Subscribed, Follow → Following): one plate, and for each
 * state a label with an optional leading glyph. The button presses once in the reading hold: the
 * plate dips and springs back while its fill turns to the completed colour; the idle label is cut
 * at the bottom of the dip and the completed label springs in from slightly smaller. No two
 * translucent pieces overlap: the plate fades in before its label and out after it, and the labels
 * never fade against each other.
 */

/** One state of the button. */
export interface ToggleState {
  /** One line, already fitted to the plate (`textBlock` at the plate's inner width). */
  readonly block: TextBlock;
  /** A glyph drawn before the label (after it for right-to-left text), centred on (0, 0). */
  readonly glyph?: PathCmd[] | null;
  /** Plate fill in this state. */
  readonly fill: string;
  /** Label and glyph colour in this state. */
  readonly ink: string;
}

/** When the button presses, inside the hold: the dip, the label swap and the end of the spring back. */
export interface PressBeat {
  readonly pressMs: number;
  readonly swapMs: number;
  readonly settleMs: number;
}

/**
 * The press of a toggle in `ph`'s hold: `delayShare` of the hold after the intro (at most `maxDelayMs`),
 * a 90 ms dip and a 260 ms spring back. A short hold scales the whole press down so it ends in the hold.
 */
export function pressBeat(ph: Phases, delayShare = 0.28, maxDelayMs = 900): PressBeat {
  const hold = Math.max(0, ph.outroStart - ph.introEnd);
  const delay = Math.min(maxDelayMs, hold * delayShare);
  const room = Math.max(0, hold - delay) * 0.85;
  const k = Math.min(1, room / 350);
  const pressMs = ph.introEnd + delay;
  return { pressMs, swapMs: pressMs + 90 * k, settleMs: pressMs + 350 * k };
}

/** Frames of `base` with `extra` merged in, in time order (extra frames win a tie). */
function mergeFrames(base: Frames | undefined, extra: readonly (readonly [number, number, Ease?])[], rest: number): Frames {
  const frames = [...(base ?? [[extra[0]![0], rest] as const])].filter((frame) => !extra.some((other) => other[0] === frame[0]));
  return [...frames, ...extra].sort((a, b) => a[0] - b[0]);
}

/** `track` with a press dip and spring back on its uniform scale. */
export function withPress(track: Track, press: PressBeat, depth = 0.93): Track {
  const dip: [number, number, Ease?][] = [[press.pressMs, 1], [press.swapMs, depth, "out"], [press.settleMs, 1, "outBack"]];
  const sx = mergeFrames(track.sx, dip, 1);
  return { ...track, sx, sy: sx };
}

export interface ToggleButtonOptions {
  readonly id: string;
  /** z of the plate; labels and glyphs draw at `z + 1`. */
  readonly z: number;
  readonly fromMs: number;
  readonly toMs: number;
  /** The plate's rest centre, canvas px. */
  readonly centre: { readonly x: number; readonly y: number };
  readonly width: number;
  readonly height: number;
  readonly radius: number;
  readonly idle: ToggleState;
  readonly done: ToggleState;
  readonly glyphSize: number;
  /** Between a glyph and its label, px. */
  readonly gap: number;
  /** The button's entrance and exit (the plate and its idle label move together about its centre). */
  readonly enter: Step | null;
  readonly exit: Step | null;
  /** Plate fades in over the first half, its label over the second; out in the reverse order. */
  readonly fadeIn: Beat;
  readonly fadeOut: Beat;
  readonly press: PressBeat;
  /** Pull of the completed label as it springs in, px (it rises this far). */
  readonly settleRise: number;
  readonly shadow?: Shadow;
  /** A clip on the plate alone (a plate that grows open); labels arrive after it has opened. */
  readonly plateClip?: Clip;
  /** False when the caller draws its own plate (and applies `withPress` to it). */
  readonly drawPlate?: boolean;
  /** Ring the completed glyph (a bell) once after the swap: its pivot is the glyph's top. */
  readonly ring?: boolean;
  readonly language?: string | null;
}

const half = (beat: Beat, second: boolean): Beat => ({ startMs: beat.startMs + (second ? beat.durMs / 2 : 0), durMs: beat.durMs / 2 });

/** A toggle button's pieces: plate, idle glyph and label, completed glyph and label. */
export function toggleButton(options: ToggleButtonOptions): Piece[] {
  const { centre, press, idle, done } = options;
  const geometry = withPress(moveTrack(centre, options.enter, options.exit), press);
  const pieces: Piece[] = [];
  if (options.drawPlate !== false) pieces.push({
    id: options.id,
    kind: "shape",
    z: options.z,
    fromMs: options.fromMs,
    toMs: options.toMs,
    track: {
      ...geometry,
      o: fadeFrames(half(options.fadeIn, false), half(options.fadeOut, true)),
      colour: [[press.swapMs, idle.fill], [press.swapMs + (press.settleMs - press.swapMs) * 0.6, done.fill, "inOut"]],
    },
    path: roundedRectPath(-options.width / 2, -options.height / 2, options.width, options.height, options.radius),
    fill: { colour: idle.fill },
    ...(options.shadow ? { shadows: [options.shadow] } : {}),
    ...(options.plateClip ? { clip: options.plateClip } : {}),
  });

  /** Where a state's glyph centre and label anchor sit, centred as one group on the plate. */
  const layout = (state: ToggleState) => {
    const line = state.block.lines[0];
    const textWidth = line?.width ?? 0;
    const glyphWidth = state.glyph ? options.glyphSize + (line ? options.gap : 0) : 0;
    const total = glyphWidth + textWidth;
    const rtl = line?.direction === "rtl";
    const left = centre.x - total / 2;
    const glyphX = rtl ? left + total - options.glyphSize / 2 : left + options.glyphSize / 2;
    const textX = rtl ? left : left + glyphWidth;
    const baseline = centre.y + (state.block.font.capHeight * state.block.sizePx) / 2;
    return { line, glyphX, textX, baseline };
  };

  // The idle label shares the plate's geometry (pivot at its centre) and is cut at the bottom of the dip.
  const idleLayout = layout(idle);
  const idleTrack: Track = { ...geometry, o: fadeFrames(half(options.fadeIn, true), { startMs: options.toMs, durMs: 0 }) };
  const idleTo = Math.min(press.swapMs, options.toMs);
  if (idle.glyph) {
    pieces.push({
      id: `${options.id}:idle:glyph`,
      kind: "shape",
      z: options.z + 1,
      fromMs: options.fromMs,
      toMs: idleTo,
      track: idleTrack,
      origin: originFor(centre, { x: idleLayout.glyphX, y: centre.y }),
      path: idle.glyph,
      fill: { colour: idle.ink },
    });
  }
  if (idleLayout.line) {
    pieces.push(blockTextPiece(idle.block, {
      id: `${options.id}:idle`,
      z: options.z + 1,
      fromMs: options.fromMs,
      toMs: idleTo,
      text: idleLayout.line.text,
      fill: idle.ink,
      anchor: "baseline-left",
      track: idleTrack,
      origin: originFor(centre, { x: idleLayout.textX, y: idleLayout.baseline }),
      language: options.language ?? null,
    }));
  }

  // The completed label springs in about its own centre, fully opaque, and fades out first.
  const doneLayout = layout(done);
  const springMs = press.settleMs - press.swapMs;
  const exitFade = half(options.fadeOut, false);
  const doneTrack = (pivot: { x: number; y: number }): Track => {
    const spring: Step = { move: { pose: { dy: options.settleRise, scale: 0.84, opacity: 1 }, ease: "outBack", fadeShare: 0 }, beat: { startMs: press.swapMs, durMs: springMs } };
    const exit: Step | null = options.exit ? { move: { ...options.exit.move, pose: { ...options.exit.move.pose, opacity: 1 } }, beat: options.exit.beat } : null;
    return { ...moveTrack(pivot, spring, exit), o: [[exitFade.startMs, 1], [exitFade.startMs + exitFade.durMs, 0]] };
  };
  if (done.glyph && press.swapMs < options.toMs) {
    const top = { x: doneLayout.glyphX, y: centre.y - options.glyphSize * 0.38 };
    const track = doneTrack(top);
    if (options.ring) {
      const start = press.settleMs;
      const swing = Math.min(620, Math.max(0, exitFade.startMs - start));
      if (swing > 120) {
        const at = (share: number) => start + swing * share;
        track.rz = [[start, 0], [at(0.18), 16, "out"], [at(0.4), -12, "inOut"], [at(0.62), 7, "inOut"], [at(0.82), -3, "inOut"], [at(1), 0, "out"]];
      }
    }
    pieces.push({
      id: `${options.id}:done:glyph`,
      kind: "shape",
      z: options.z + 1,
      fromMs: press.swapMs,
      toMs: options.toMs,
      track,
      origin: originFor(top, { x: doneLayout.glyphX, y: centre.y }),
      path: done.glyph,
      fill: { colour: done.ink },
    });
  }
  if (doneLayout.line && press.swapMs < options.toMs) {
    const pivot = { x: doneLayout.textX + doneLayout.line.width / 2, y: centre.y };
    pieces.push(blockTextPiece(done.block, {
      id: `${options.id}:done`,
      z: options.z + 1,
      fromMs: press.swapMs,
      toMs: options.toMs,
      text: doneLayout.line.text,
      fill: done.ink,
      anchor: "baseline-left",
      track: doneTrack(pivot),
      origin: originFor(pivot, { x: doneLayout.textX, y: doneLayout.baseline }),
      language: options.language ?? null,
    }));
  }
  return pieces;
}

/**
 * `move` for a piece whose pivot is `pivot` but which scales with a group about `centre`: the pose's
 * offset gains `(scale − 1) × (pivot − centre)`, so the piece and its group stay together through the
 * whole move (offset and scale share the move's ease). A bell that rings about its top can pop with
 * the disc it sits on.
 */
export function aboutCentre(move: Move, pivot: { readonly x: number; readonly y: number }, centre: { readonly x: number; readonly y: number }): Move {
  const scale = move.pose.scale ?? 1;
  return { ...move, pose: { ...move.pose, dx: (move.pose.dx ?? 0) + (scale - 1) * (pivot.x - centre.x), dy: (move.pose.dy ?? 0) + (scale - 1) * (pivot.y - centre.y) } };
}
