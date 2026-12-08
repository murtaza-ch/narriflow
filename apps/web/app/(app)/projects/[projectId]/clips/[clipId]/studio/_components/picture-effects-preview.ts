import {
  type CompositionPictureCoversVisualLayer,
  type CompositionPictureEffectsVisualLayer,
  type CompositionPictureEffectWindow,
  type PictureEffectCoverSample,
  type PictureEffectFrameRate,
  type PictureEffectSample,
  type PictureEffectTrack,
  type PictureEffectTracks,
  type PictureEffectWindowTiming,
  pictureEffectDefinition,
  pictureEffectFrameSeconds,
  pictureEffectProgressAt,
  pictureEffectWindowTiming,
  samplePictureEffectTracks,
  trackIsConstant,
} from "@narriflow/composition-plan";

/**
 * What the Studio paints of the plan's picture effects at one playhead time (decisions.md D11, D13, D17). A pure model:
 * no DOM, no WebGL and no React. The footage canvas (`footage-canvas.ts`) runs the two samples through its effect pass;
 * the painter (`picture-effect-painter.tsx`) lays the frame-top covers and scales the DOM overlay footage.
 *
 * Paused, it matches the export (`apps/media/src/picture-effect-stage.ts`) frame for frame. Window timing, the half-frame
 * enable bounds, the D13 end rule and progress all come from `picture-effect-timing`, which the export prints from; the
 * preview adds only the snap of the playhead to the output frame grid, because the export evaluates on frame `k` at
 * `t = k / F`. Playing, window membership stays on that grid but progress follows the display clock's `t`
 * continuously, so motion advances on every display refresh instead of one pose per output frame (decisions.md D18).
 */

export type PictureEffectCover = PictureEffectCoverSample;

export interface PictureEffectsState {
  /** The active Animation on the footage (a zoom), or null when none is active or it is at rest. */
  readonly animationSample: PictureEffectSample | null;
  /** The active Transition, or null when none is active or it is at rest. */
  readonly transitionSample: PictureEffectSample | null;
  /** Cover Animations over the whole frame (Cross fade, Fade in, Fade out; z 60), one per active window. */
  readonly topCovers: readonly PictureEffectCover[];
}

const NO_COVERS: readonly PictureEffectCover[] = [];
const REST_STATE: PictureEffectsState = { animationSample: null, transitionSample: null, topCovers: NO_COVERS };

interface CompiledWindow {
  readonly window: CompositionPictureEffectWindow;
  readonly timing: PictureEffectWindowTiming;
  /** `tracks(durationSec)`, built once: Punch in's and Slow push's depend on the block length. */
  readonly tracks: PictureEffectTracks;
}

export interface CompiledPictureEffects {
  readonly fps: PictureEffectFrameRate;
  /** The last frame the clip has, `t = duration - 1/F`: no frame sits at the clip end (D13). */
  readonly lastFrame: number;
  /** The `picture_effects` windows, animations before transitions as the export applies them. */
  readonly footage: readonly CompiledWindow[];
  /** The `picture_covers` windows, in the same order. */
  readonly top: readonly CompiledWindow[];
  /** Any window moves, scales or blurs the picture (reduced motion holds those still). */
  readonly hasPose: boolean;
}

export interface PictureEffectLayerPair {
  readonly effects: CompositionPictureEffectsVisualLayer | null;
  readonly covers: CompositionPictureCoversVisualLayer | null;
}

/** The tracks that move, scale or blur the picture, with their rest values. Reduced motion holds exactly these. */
const MOTION_REST = {
  preBlurX: 0,
  scaleX: 1,
  scaleY: 1,
  offsetX: 0,
  offsetY: 0,
  radial: 0,
  blur: 0,
  blurX: 0,
  blurY: 0,
} as const;
const MOTION_TRACKS = Object.keys(MOTION_REST) as (keyof typeof MOTION_REST)[];

function hasMotion(tracks: PictureEffectTracks): boolean {
  return MOTION_TRACKS.some((name) => {
    const track: PictureEffectTrack | undefined = tracks[name];
    return track !== undefined && !trackIsConstant(track, MOTION_REST[name]);
  });
}

function compileWindows(windows: readonly CompositionPictureEffectWindow[], fps: PictureEffectFrameRate, clipEndSec: number): CompiledWindow[] {
  const compiled: CompiledWindow[] = [];
  for (const window of windows) {
    const timing = pictureEffectWindowTiming(window, fps, clipEndSec);
    // A window shorter than a frame holds no frame; the export paints nothing for it either.
    if (!timing) continue;
    compiled.push({ window, timing, tracks: pictureEffectDefinition(window.effect).tracks(window.durationSec) });
  }
  // Animations first, then transitions: the export's order, which is also the order its covers are laid down.
  return [...compiled.filter((item) => item.window.role === "animation"), ...compiled.filter((item) => item.window.role === "transition")];
}

/** The target's picture layers as paintable windows; null when it has none. `clipEndSec` is `plan.editedDurationSec`. */
export function compilePictureEffects(
  layers: PictureEffectLayerPair,
  fps: PictureEffectFrameRate,
  clipEndSec: number,
): CompiledPictureEffects | null {
  const footage = layers.effects ? compileWindows(layers.effects.windows, fps, clipEndSec) : [];
  const top = layers.covers ? compileWindows(layers.covers.windows, fps, clipEndSec) : [];
  if (footage.length === 0 && top.length === 0) return null;
  // The clip's own frame count comes from the shared timing, as a window spanning the whole clip.
  const clip = pictureEffectWindowTiming({ startSec: 0, endSec: clipEndSec, pStart: 0, pEnd: 1 }, fps, clipEndSec);
  return {
    fps,
    lastFrame: clip ? clip.endFrame - 1 : 0,
    footage,
    top,
    hasPose: footage.some((item) => hasMotion(item.tracks)),
  };
}

const FRAME_EPSILON = 1e-6;

/** The output frame on screen at composition time `t`: frame k shows from `k / F`, and the last frame holds the clip end. */
export function pictureEffectFrameAt(compiled: Pick<CompiledPictureEffects, "fps" | "lastFrame">, t: number): number {
  const frame = Math.floor((t * compiled.fps.numerator) / compiled.fps.denominator + FRAME_EPSILON);
  return Math.max(0, Math.min(compiled.lastFrame, frame));
}

const EPSILON = 1e-9;

/** True when the sample moves, scales or blurs the picture (what tile selection must wait out, D11). */
export function sampleMovesPicture(sample: PictureEffectSample): boolean {
  return MOTION_TRACKS.some((name) => Math.abs(sample[name] - MOTION_REST[name]) > EPSILON);
}

/** True when the sample changes nothing: no motion, the reveal open, no light, every cover clear. */
export function sampleAtRest(sample: PictureEffectSample): boolean {
  return (
    !sampleMovesPicture(sample) &&
    sample.reveal >= 1 - EPSILON &&
    !(sample.light && sample.light.intensity > EPSILON) &&
    sample.covers.every((cover) => cover.alpha <= EPSILON)
  );
}

/** The sample with every motion track at rest: reduced motion keeps covers, Wink's reveal and Light. */
export function withoutMotion(sample: PictureEffectSample): PictureEffectSample {
  return { ...sample, ...MOTION_REST };
}

function sampleAt(item: CompiledWindow, t: number): PictureEffectSample {
  return samplePictureEffectTracks(item.tracks, pictureEffectProgressAt(item.window, item.timing, t));
}

const inside = (item: CompiledWindow, frame: number): boolean => frame >= item.timing.firstFrame && frame < item.timing.endFrame;

/**
 * The state at composition time `t`. The planner leaves at most one Transition and one Animation active at a time, so
 * each sample comes from the first active window of its role. Which windows are active is decided on the output frame
 * grid either way; `playing` evaluates their progress at `t` itself, paused at the frame's own time.
 */
export function pictureEffectsStateAt(
  compiled: CompiledPictureEffects | null,
  t: number,
  options: { readonly reducedMotion?: boolean; readonly playing?: boolean } = {},
): PictureEffectsState {
  if (!compiled) return REST_STATE;
  const frame = pictureEffectFrameAt(compiled, t);
  const tFrame = options.playing ? t : pictureEffectFrameSeconds(frame, compiled.fps);
  let transitionSample: PictureEffectSample | null = null;
  let animationSample: PictureEffectSample | null = null;
  let seenTransition = false;
  let seenAnimation = false;
  for (const item of compiled.footage) {
    if (!inside(item, frame)) continue;
    const transition = item.window.role === "transition";
    if (transition ? seenTransition : seenAnimation) continue;
    if (transition) seenTransition = true;
    else seenAnimation = true;
    let sample = sampleAt(item, tFrame);
    if (options.reducedMotion) sample = withoutMotion(sample);
    if (sampleAtRest(sample)) continue;
    if (transition) transitionSample = sample;
    else animationSample = sample;
  }
  const topCovers: PictureEffectCover[] = [];
  for (const item of compiled.top) {
    if (inside(item, frame)) topCovers.push(...sampleAt(item, tFrame).covers);
  }
  if (!transitionSample && !animationSample && topCovers.length === 0) return REST_STATE;
  return { animationSample, transitionSample, topCovers };
}

/** True when nothing moves, scales or blurs the picture, so the tile frames line up with it (D11). */
export const pictureAtRest = (state: PictureEffectsState): boolean =>
  !(state.transitionSample && sampleMovesPicture(state.transitionSample)) &&
  !(state.animationSample && sampleMovesPicture(state.animationSample));
