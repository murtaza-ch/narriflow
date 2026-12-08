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
/** Seconds the demo holds the plain still before the effect starts, and on the finished picture before it loops (OpusClip's 0.2 s and 0.4 s). */
export const TILE_LEAD_SEC = 0.2;
export const TILE_HOLD_SEC = 0.4;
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

/** The demo's time `elapsedSec` after the pointer arrived: it holds the still, plays, holds the end, and loops. Always inside the window. */
export function tileTimeAt(elapsedSec: number): number {
  const loop = elapsedSec % (TILE_LEAD_SEC + TILE_WINDOW_SEC + TILE_HOLD_SEC);
  return Math.min(TILE_WINDOW_SEC, Math.max(0, loop - TILE_LEAD_SEC));
}

/** Whether the incoming still shows at tile time `t`. */
export const tileShowsIncoming = (t: number): boolean => t >= TILE_CUT_SEC;

/**
 * Whether `type`'s demo cuts to still B. A Slide's two sides meet on the same mirrored tile, so over one still its move
 * is seamless; over two different shots the cut snaps from one framing to the other, which reads as a jump at tile size.
 * Animations have no cut.
 */
const tileCutsToB = (type: TileEffect): boolean => !isAnimationEffect(type) && !type.startsWith("slide-");

/** One tile frame: which still shows and the effect drawn on it (frame-top covers go onto the tile's picture). */
export interface TileFrameState {
  readonly still: TileStill;
  readonly effects: FootageEffects | null;
}

/**
 * The frame of `type`'s demo at tile time `t` (null: still A as is, which is every tile at rest, as in OpusClip, and the
 * None tile). `playing` evaluates progress at `t` itself, at display cadence.
 */
export function tileFrameAt(
  type: TileEffect | null,
  t: number,
  options: { readonly playing?: boolean; readonly reducedMotion?: boolean } = {},
): TileFrameState {
  if (!type) return { still: "a", effects: null };
  const state = pictureEffectsStateAt(compiledTilePreview(type), t, options);
  const still: TileStill = tileCutsToB(type) && tileShowsIncoming(t) ? "b" : "a";
  const effects =
    state.animationSample || state.transitionSample || state.topCovers.length > 0
      ? { animation: state.animationSample, transition: state.transitionSample, covers: state.topCovers }
      : null;
  return { still, effects };
}
