import {
  type CompositionPictureCoversVisualLayer,
  type CompositionPictureEffectsVisualLayer,
  type CompositionPictureEffectWindow,
  evaluatePictureEffectExpr,
  type PictureEffectCover,
  type PictureEffectEdgeFill,
  type PictureEffectFrameRate,
  type PictureEffectTrees,
  type PictureEffectWindowTiming,
  pictureEffectDefinition,
  pictureEffectFrameSeconds,
  pictureEffectProgressAt,
  pictureEffectWindowTiming,
} from "@narriflow/composition-plan";

/**
 * What the Studio paints of the plan's picture effects at one playhead time (decisions.md D11, D13). A pure model:
 * no DOM and no React, so the painter (`picture-effect-painter.tsx`) only maps it to styles.
 *
 * Paused, it matches the export (`apps/media/src/picture-effect-stage.ts`) frame for frame. Window timing, the half-frame
 * enable bounds, the D13 end rule and progress all come from `picture-effect-timing`, which the export prints from; the
 * preview adds only the snap of the playhead to the output frame grid, because the export evaluates on frame `k` at
 * `t = k / F`. Playing, window membership stays on that grid but progress follows the display clock's `t`
 * continuously, so motion advances on every display refresh instead of one pose per output frame (decisions.md D18).
 */

export type PreviewMirrorSide = "left" | "right" | "above" | "below";

/** A pose as the painter applies it. Translation and blur are fractions of the canvas (blur of its width). */
export interface PreviewPose {
  readonly sx: number;
  readonly sy: number;
  readonly tx: number;
  readonly ty: number;
  /** Gaussian sigma as a fraction of the canvas width, after scaling (the export blurs after the perspective). */
  readonly blurFraction: number;
  /** Where the revealed area shows the picture reflected: the Mirror edge fill, side by the translate's sign. */
  readonly mirror?: { readonly axis: "x" | "y"; readonly side: PreviewMirrorSide };
}

export type PreviewCover =
  | { readonly kind: "color"; readonly color: string; readonly alpha: number }
  | { readonly kind: "bars"; readonly color: string; readonly closeFraction: number };

export interface PictureEffectsState {
  /** Null when no window is active or the pose is at rest. */
  readonly transitionPose: PreviewPose | null;
  readonly animationPose: PreviewPose | null;
  /** Colour covers and bars above the footage picture (z 26), in the export's paint order. */
  readonly footageCovers: readonly PreviewCover[];
  /** Cover Animations over the whole frame (z 60). */
  readonly topCovers: readonly PreviewCover[];
}

const NO_COVERS: readonly PreviewCover[] = [];
const REST_STATE: PictureEffectsState = { transitionPose: null, animationPose: null, footageCovers: NO_COVERS, topCovers: NO_COVERS };

interface CompiledWindow {
  readonly window: CompositionPictureEffectWindow;
  readonly timing: PictureEffectWindowTiming;
  /** `trees(durationSec)`, built once: Punch in's depends on the block length. */
  readonly trees: PictureEffectTrees;
}

export interface CompiledPictureEffects {
  readonly fps: PictureEffectFrameRate;
  /** The last frame the clip has, `t = duration - 1/F`: no frame sits at the clip end (D13). */
  readonly lastFrame: number;
  /** The `picture_effects` windows, animations before transitions as the export applies them. */
  readonly footage: readonly CompiledWindow[];
  /** The `picture_covers` windows, in the same order. */
  readonly top: readonly CompiledWindow[];
  /** Any window moves or blurs the picture (reduced motion pauses those). */
  readonly hasPose: boolean;
}

export interface PictureEffectLayerPair {
  readonly effects: CompositionPictureEffectsVisualLayer | null;
  readonly covers: CompositionPictureCoversVisualLayer | null;
}

const isRestTree = (tree: { readonly op: string; readonly value?: number }, value: number): boolean => tree.op === "const" && tree.value === value;

function hasMovingPose(trees: PictureEffectTrees): boolean {
  const { pose } = trees;
  return !(
    isRestTree(pose.scaleX, 1) &&
    isRestTree(pose.scaleY, 1) &&
    isRestTree(pose.translateX, 0) &&
    isRestTree(pose.translateY, 0) &&
    isRestTree(pose.blurFraction, 0)
  );
}

function compileWindows(windows: readonly CompositionPictureEffectWindow[], fps: PictureEffectFrameRate, clipEndSec: number): CompiledWindow[] {
  const compiled: CompiledWindow[] = [];
  for (const window of windows) {
    const timing = pictureEffectWindowTiming(window, fps, clipEndSec);
    // A window shorter than a frame holds no frame; the export paints nothing for it either.
    if (!timing) continue;
    compiled.push({ window, timing, trees: pictureEffectDefinition(window.effect).trees(window.durationSec) });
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
    hasPose: footage.some((item) => hasMovingPose(item.trees)),
  };
}

const FRAME_EPSILON = 1e-6;

/** The output frame on screen at composition time `t`: frame k shows from `k / F`, and the last frame holds the clip end. */
export function pictureEffectFrameAt(compiled: Pick<CompiledPictureEffects, "fps" | "lastFrame">, t: number): number {
  const frame = Math.floor((t * compiled.fps.numerator) / compiled.fps.denominator + FRAME_EPSILON);
  return Math.max(0, Math.min(compiled.lastFrame, frame));
}

const EPSILON = 1e-9;

function mirrorOf(edgeFill: PictureEffectEdgeFill | undefined, tx: number, ty: number): PreviewPose["mirror"] {
  if (!edgeFill) return undefined;
  if (edgeFill.axis === "x") return Math.abs(tx) < EPSILON ? undefined : { axis: "x", side: tx < 0 ? "right" : "left" };
  return Math.abs(ty) < EPSILON ? undefined : { axis: "y", side: ty < 0 ? "below" : "above" };
}

function evaluate(item: CompiledWindow, t: number): { pose: PreviewPose | null; covers: PreviewCover[] } {
  const p = Math.min(1, Math.max(0, pictureEffectProgressAt(item.window, item.timing, t)));
  const { pose, covers, edgeFill } = item.trees;
  const sx = evaluatePictureEffectExpr(pose.scaleX, p);
  const sy = evaluatePictureEffectExpr(pose.scaleY, p);
  const tx = evaluatePictureEffectExpr(pose.translateX, p);
  const ty = evaluatePictureEffectExpr(pose.translateY, p);
  const blurFraction = evaluatePictureEffectExpr(pose.blurFraction, p);
  const atRest =
    Math.abs(sx - 1) < EPSILON && Math.abs(sy - 1) < EPSILON && Math.abs(tx) < EPSILON && Math.abs(ty) < EPSILON && blurFraction < EPSILON;
  const mirror = mirrorOf(edgeFill, tx, ty);
  return {
    pose: atRest ? null : { sx, sy, tx, ty, blurFraction, ...(mirror ? { mirror } : {}) },
    covers: covers.map((cover: PictureEffectCover): PreviewCover =>
      cover.kind === "color"
        ? { kind: "color", color: cover.color, alpha: evaluatePictureEffectExpr(cover.alpha, p) }
        : { kind: "bars", color: cover.color, closeFraction: evaluatePictureEffectExpr(cover.closeFraction, p) },
    ),
  };
}

const inside = (item: CompiledWindow, frame: number): boolean => frame >= item.timing.firstFrame && frame < item.timing.endFrame;

/**
 * The state at composition time `t`. The planner leaves at most one Transition and one Animation active at a time, so
 * a pose comes from the first active window of its role; every active window contributes its covers. Which windows are
 * active is decided on the output frame grid either way; `playing` evaluates their progress at `t` itself, paused at
 * the frame's own time.
 */
export function pictureEffectsStateAt(
  compiled: CompiledPictureEffects | null,
  t: number,
  options: { readonly reducedMotion?: boolean; readonly playing?: boolean } = {},
): PictureEffectsState {
  if (!compiled) return REST_STATE;
  const frame = pictureEffectFrameAt(compiled, t);
  const tFrame = options.playing ? t : pictureEffectFrameSeconds(frame, compiled.fps);
  let transitionPose: PreviewPose | null = null;
  let animationPose: PreviewPose | null = null;
  let seenTransition = false;
  let seenAnimation = false;
  const footageCovers: PreviewCover[] = [];
  const topCovers: PreviewCover[] = [];
  for (const item of compiled.footage) {
    if (!inside(item, frame)) continue;
    const { pose, covers } = evaluate(item, tFrame);
    footageCovers.push(...covers);
    if (options.reducedMotion) continue;
    if (item.window.role === "transition") {
      if (!seenTransition) transitionPose = pose;
      seenTransition = true;
    } else {
      if (!seenAnimation) animationPose = pose;
      seenAnimation = true;
    }
  }
  for (const item of compiled.top) {
    if (inside(item, frame)) topCovers.push(...evaluate(item, tFrame).covers);
  }
  if (!transitionPose && !animationPose && footageCovers.length === 0 && topCovers.length === 0) return REST_STATE;
  return { transitionPose, animationPose, footageCovers, topCovers };
}

/** True when nothing moves or blurs the picture, so the tile frames line up with it (D11). */
export const pictureAtRest = (state: PictureEffectsState): boolean => state.transitionPose === null && state.animationPose === null;
