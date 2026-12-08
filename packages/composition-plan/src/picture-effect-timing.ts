import type { CompositionPictureEffectWindow } from "./picture-effect-plan";
import { PICTURE_EFFECT_CONSTANTS } from "./picture-effects";

/**
 * Where a picture-effect window sits on the output frame grid, and its progress at a time. One definition for the
 * FFmpeg stage (which prints these numbers into the filter graph) and the Studio preview (which evaluates them),
 * so a frame is inside a window, and at the same progress, in both (decisions.md D10, D13).
 */

export interface PictureEffectFrameRate {
  readonly numerator: number;
  readonly denominator: number;
}

/** The fields of a planned window that decide its timing. */
export type PictureEffectTimedWindow = Pick<CompositionPictureEffectWindow, "startSec" | "endSec" | "pStart" | "pEnd">;

export interface PictureEffectWindowTiming {
  /** The first frame inside the window. Frame k is on screen at `k / F`. */
  readonly firstFrame: number;
  /** The first frame after the window (exclusive). */
  readonly endFrame: number;
  /** `firstFrame - 0.5` frames and `endFrame - 0.5` frames in seconds: a frame is inside when `enableStartSec <= t < enableEndSec`. */
  readonly enableStartSec: number;
  readonly enableEndSec: number;
  /** The time progress reaches `pEnd`: `endSec`, or the last frame's time when the window runs to the clip end (D13). */
  readonly progressEndSec: number;
}

const TICK_EPSILON = 1e-6;

/** Seconds of frame `frame` (a half frame is `frame + 0.5`). */
export function pictureEffectFrameSeconds(frame: number, fps: PictureEffectFrameRate): number {
  return (frame * fps.denominator) / fps.numerator;
}

/** The first frame whose centre is at or after `sec`: a centre exactly on `sec` counts as at it. */
function frameAtCentre(sec: number, fps: PictureEffectFrameRate): number {
  // No frame comes before the first; `+ 0` turns -0 into 0.
  return Math.max(0, Math.ceil((sec * fps.numerator) / fps.denominator - 0.5 - TICK_EPSILON)) + 0;
}

/**
 * Snaps a window to integer frame indices (frame k is inside when its centre `(k + 0.5) / F` is in `[startSec,
 * endSec)`) and applies the D13 end rule: no frame sits at `t = clipEndSec`, so a window that runs to the clip end
 * reaches `pEnd` on the last frame. Null when the window holds no frame, which paints nothing.
 */
export function pictureEffectWindowTiming(
  window: PictureEffectTimedWindow,
  fps: PictureEffectFrameRate,
  clipEndSec: number,
): PictureEffectWindowTiming | null {
  const firstFrame = frameAtCentre(window.startSec, fps);
  const endFrame = frameAtCentre(window.endSec, fps);
  if (endFrame <= firstFrame) return null;
  const toClipEnd = window.endSec >= clipEndSec - 0.5 * pictureEffectFrameSeconds(1, fps) - TICK_EPSILON;
  return {
    firstFrame,
    endFrame,
    enableStartSec: pictureEffectFrameSeconds(firstFrame - 0.5, fps),
    enableEndSec: pictureEffectFrameSeconds(endFrame - 0.5, fps),
    // A terminal window reaches pEnd on its last frame, whatever that frame's time is relative to startSec.
    progressEndSec: toClipEnd ? pictureEffectFrameSeconds(endFrame - 1, fps) : window.endSec,
  };
}

/**
 * True when no time lies between the window's start and the time progress reaches pEnd: a one-frame terminal window
 * whose only frame is at or before `startSec` (D13). Progress is then pEnd on every frame the window holds.
 */
export function pictureEffectProgressIsStep(
  window: PictureEffectTimedWindow,
  timing: Pick<PictureEffectWindowTiming, "progressEndSec">,
): boolean {
  return timing.progressEndSec - window.startSec <= TICK_EPSILON;
}

/** The progress range the window clamps to, low then high. */
export function pictureEffectProgressRange(window: PictureEffectTimedWindow): readonly [number, number] {
  return [Math.min(window.pStart, window.pEnd), Math.max(window.pStart, window.pEnd)];
}

/**
 * Progress of the window at time `t` on the composition clock:
 * `pStart + (t - startSec) / (progressEndSec - startSec) * (pEnd - pStart)`, clamped to the window's own range; a step
 * window (`pictureEffectProgressIsStep`) is pEnd from its last frame on.
 */
export function pictureEffectProgressAt(
  window: PictureEffectTimedWindow,
  timing: Pick<PictureEffectWindowTiming, "progressEndSec">,
  t: number,
): number {
  const [low, high] = pictureEffectProgressRange(window);
  if (pictureEffectProgressIsStep(window, timing)) return t >= timing.progressEndSec - TICK_EPSILON ? window.pEnd : window.pStart;
  const raw = window.pStart + ((t - window.startSec) / (timing.progressEndSec - window.startSec)) * (window.pEnd - window.pStart);
  return Math.max(low, Math.min(high, raw));
}

/**
 * The first frame of the window whose progress (`pictureEffectProgressAt` at the frame's time `k / F`) is at or past
 * `cutAt`, or null when no frame of the window reaches it. A Transition shows the incoming picture from this frame
 * on; the FFmpeg stage splits Push in into its two pieces here.
 */
export function pictureEffectCutFrame(
  window: PictureEffectTimedWindow,
  timing: Pick<PictureEffectWindowTiming, "firstFrame" | "endFrame" | "progressEndSec">,
  fps: PictureEffectFrameRate,
  cutAt: number = PICTURE_EFFECT_CONSTANTS.cutAt,
): number | null {
  for (let frame = timing.firstFrame; frame < timing.endFrame; frame++) {
    if (pictureEffectProgressAt(window, timing, pictureEffectFrameSeconds(frame, fps)) >= cutAt) return frame;
  }
  return null;
}
