import {
  type CompositionPictureEffectsVisualLayer,
  PICTURE_EFFECT_CONSTANTS,
  PICTURE_EFFECTS_Z_INDEX,
  type PictureEffectFrameRate,
  planPictureEffectLayers,
} from "@narriflow/composition-plan";
import { ANIMATION_TYPES, type AnimationType, type TransitionType } from "@narriflow/validators";
import type { FootageEffects } from "./footage-effect-pass";
import { type CompiledPictureEffects, compilePictureEffects, pictureEffectsStateAt } from "./picture-effects-preview";
import type { TileStill } from "./transition-tile-renderer";

/**
 * What a Transition tile plays: the plan's own effect (`picture-effects-preview.ts` over the shared tracks) on one
 * window, with the cut at its middle. The tile shows still A before the cut and still B after it, through the Studio's
 * own effect pass (`transition-tile-renderer.ts`). Nothing here forks the effect maths; it only builds the one window a
 * tile compiles and reads its frame.
 */

/** A demo window runs slower than a real transition (0.5 s) so the effect reads at thumbnail size. */
export const TILE_WINDOW_SEC = 1;
export const TILE_FPS: PictureEffectFrameRate = { numerator: 30, denominator: 1 };
/** Seconds the demo rests on the finished picture before it loops. */
export const TILE_HOLD_SEC = 0.4;
/** At rest a tile shows the effect 30% of the way in (before the cut): the plain still, already moving off. */
export const TILE_REST_PROGRESS = 0.3;
export const TILE_REST_SEC = TILE_WINDOW_SEC * TILE_REST_PROGRESS;
/** From this time the incoming still shows. */
export const TILE_CUT_SEC = TILE_WINDOW_SEC * PICTURE_EFFECT_CONSTANTS.cutAt;

/** What a tile can demo: a Transition, or an Animation (which shows one still, with no cut). */
export type TileEffect = TransitionType | AnimationType;

export const isAnimationEffect = (effect: TileEffect): effect is AnimationType => (ANIMATION_TYPES as readonly string[]).includes(effect);

const cache = new Map<TileEffect, CompiledPictureEffects>();

/** An Animation's demo: the plan's own layer split (pose animations on the footage, cover animations over the frame) over one block. */
function compiledAnimationPreview(type: AnimationType): CompiledPictureEffects | null {
  const layers = planPictureEffectLayers({
    targetId: `tile-${type}`,
    canvas: { width: 1, height: 1 },
    seams: [],
    animations: {
      autoZoom: { enabled: false, style: "slow-push" },
      blocks: [{ id: `tile-${type}`, type, startSec: 0, endSec: TILE_WINDOW_SEC, auto: false }],
    },
    editedDurationSec: TILE_WINDOW_SEC * 2,
    sliceForInsertions: (range) => [{ ...range, outputRange: range }],
  });
  return compilePictureEffects(layers, TILE_FPS, TILE_WINDOW_SEC * 2);
}

/** The compiled demo window of an effect, built once. The clip end sits well past the window so it is not a terminal one (D13). */
export function compiledTilePreview(type: TileEffect): CompiledPictureEffects {
  const cached = cache.get(type);
  if (cached) return cached;
  if (isAnimationEffect(type)) {
    const animation = compiledAnimationPreview(type);
    if (!animation) throw new Error(`No tile preview for ${type}`);
    cache.set(type, animation);
    return animation;
  }
  const layer: CompositionPictureEffectsVisualLayer = {
    id: `tile-${type}`,
    kind: "picture_effects",
    zIndex: PICTURE_EFFECTS_Z_INDEX,
    activeRange: { startSec: 0, endSec: TILE_WINDOW_SEC * 2 },
    destination: { x: 0, y: 0, width: 1, height: 1 },
    rotationDeg: 0,
    opacity: 1,
    windows: [{ effect: type, role: "transition", startSec: 0, endSec: TILE_WINDOW_SEC, pStart: 0, pEnd: 1, durationSec: TILE_WINDOW_SEC }],
  };
  const compiled = compilePictureEffects({ effects: layer, covers: null }, TILE_FPS, TILE_WINDOW_SEC * 2);
  if (!compiled) throw new Error(`No tile preview for ${type}`);
  cache.set(type, compiled);
  return compiled;
}

/** The demo's time `elapsedSec` after the pointer arrived: it plays, holds, and loops. Always inside the window. */
export function tileTimeAt(elapsedSec: number): number {
  return Math.min(TILE_WINDOW_SEC, elapsedSec % (TILE_WINDOW_SEC + TILE_HOLD_SEC));
}

/** Whether the incoming still shows at tile time `t`. */
export const tileShowsIncoming = (t: number): boolean => t >= TILE_CUT_SEC;

/** One tile frame: which still shows and the effect drawn on it (frame-top covers go onto the tile's picture). */
export interface TileFrameState {
  readonly still: TileStill;
  readonly effects: FootageEffects | null;
}

/**
 * The frame of `type`'s demo at tile time `t` (null: the None tile, still A as is). `playing` evaluates progress at `t`
 * itself, at display cadence; the rest frame is `t = TILE_REST_SEC` (p = 0.30) the same way.
 */
export function tileFrameAt(
  type: TileEffect | null,
  t: number,
  options: { readonly playing?: boolean; readonly reducedMotion?: boolean } = {},
): TileFrameState {
  if (!type) return { still: "a", effects: null };
  const state = pictureEffectsStateAt(compiledTilePreview(type), t, options);
  const still: TileStill = !isAnimationEffect(type) && tileShowsIncoming(t) ? "b" : "a";
  const effects =
    state.animationSample || state.transitionSample || state.topCovers.length > 0
      ? { animation: state.animationSample, transition: state.transitionSample, covers: state.topCovers }
      : null;
  return { still, effects };
}
