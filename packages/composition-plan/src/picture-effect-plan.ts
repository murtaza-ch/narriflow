import type { AnimationType, StudioAnimations, TransitionType } from "@narriflow/validators";
import { pictureEffectDefinition, type PictureEffectType } from "./picture-effects";
import type { CompositionSeam } from "./seams";

/**
 * The picture effect windows of a plan: where on the composition clock each
 * Transition and Animation runs, as data the FFmpeg stage and the Studio
 * preview both read (decisions.md D3, D4, D8). The effect itself (pose and
 * covers over progress) is `picture-effects.ts`.
 *
 * Progress at composition time `t` inside a window is
 * `pStart + (t - startSec) / (endSec - startSec) * (pEnd - pStart)`.
 */

/** Above the scene stack (inserted scenes sit at 25), below Media Overlays (28). */
export const PICTURE_EFFECTS_Z_INDEX = 26;
/** Above the logo (50), below the watermark badge (70). */
export const PICTURE_COVERS_Z_INDEX = 60;

export interface CompositionPictureEffectWindow {
  readonly effect: TransitionType | AnimationType;
  readonly role: "transition" | "animation";
  /** Composition clock. A transition window is centred on its seam's `compositionSec`. */
  readonly startSec: number;
  readonly endSec: number;
  /**
   * Progress of the effect at `startSec` and `endSec`. A transition is 0 to 1. An Animation block that spans an
   * inserted Scene Block is sliced around it, one window per side, and `p` stays continuous over the block's own
   * edited time: the second slice starts where the first stopped.
   */
  readonly pStart: number;
  readonly pEnd: number;
  /** The effect's whole duration in seconds (the full block, not the slice); `evaluatePictureEffect`'s `durationSec`. */
  readonly durationSec: number;
}

interface PictureEffectVisualLayerBase {
  readonly id: string;
  readonly activeRange: { readonly startSec: number; readonly endSec: number };
  readonly destination: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly rotationDeg: 0;
  readonly opacity: 1;
  /** Time order, then Transitions before Animations. */
  readonly windows: readonly CompositionPictureEffectWindow[];
}

/**
 * Effects that move or cover only the footage picture (tiles, background, B-roll, inserted scene): every
 * Transition and the pose Animations. Painted directly above the picture and below Media Overlays, Text, Motion
 * Graphics, captions, logo and watermark.
 */
export interface CompositionPictureEffectsVisualLayer extends PictureEffectVisualLayerBase {
  readonly kind: "picture_effects";
  readonly zIndex: typeof PICTURE_EFFECTS_Z_INDEX;
}

/**
 * Cover Animations (Cross fade, Fade in, Fade out) dim the whole frame, captions and overlays included: above
 * everything except the watermark.
 */
export interface CompositionPictureCoversVisualLayer extends PictureEffectVisualLayerBase {
  readonly kind: "picture_covers";
  readonly zIndex: typeof PICTURE_COVERS_Z_INDEX;
}

export interface PictureEffectLayers {
  readonly effects: CompositionPictureEffectsVisualLayer | null;
  readonly covers: CompositionPictureCoversVisualLayer | null;
}

/** A cover Animation has no pose and only frame-top covers; everything else works on the footage. */
function isFrameCover(type: PictureEffectType): boolean {
  const { covers } = pictureEffectDefinition(type).trees(1);
  return covers.length > 0 && covers.every((cover) => cover.layer === "frame-top");
}

const roundMs = (sec: number): number => Math.round(sec * 1000) / 1000;

/** The part of one base-edited range on one side of an inserted Scene Block, on the composition clock. */
export interface PictureEffectSlice {
  readonly startSec: number;
  readonly endSec: number;
  readonly outputRange: { readonly startSec: number; readonly endSec: number };
}

export interface PlanPictureEffectLayersInput {
  readonly targetId: string;
  readonly canvas: { readonly width: number; readonly height: number };
  readonly seams: readonly CompositionSeam[];
  readonly animations: StudioAnimations;
  /** Base edited duration, before inserted Scene Blocks. */
  readonly editedDurationSec: number;
  /** Splits a base edited range at the Scene Blocks inserted inside it. */
  readonly sliceForInsertions: (range: { startSec: number; endSec: number }) => readonly PictureEffectSlice[];
}

/** Both layers of a target; each is null when it has no window, so plans without effects are unchanged. */
export function planPictureEffectLayers(input: PlanPictureEffectLayersInput): PictureEffectLayers {
  const windows: CompositionPictureEffectWindow[] = [];

  for (const seam of input.seams) {
    const { transition } = seam;
    if (!transition) continue;
    windows.push({
      effect: transition.type,
      role: "transition",
      startSec: roundMs(seam.compositionSec - transition.durationSec / 2),
      endSec: roundMs(seam.compositionSec + transition.durationSec / 2),
      pStart: 0,
      pEnd: 1,
      durationSec: transition.durationSec,
    });
  }

  for (const block of input.animations.blocks) {
    const durationSec = block.endSec - block.startSec;
    if (durationSec <= 0) continue;
    const startSec = Math.max(0, block.startSec);
    const endSec = Math.min(input.editedDurationSec, block.endSec);
    if (endSec <= startSec) continue;
    for (const slice of input.sliceForInsertions({ startSec, endSec })) {
      windows.push({
        effect: block.type,
        role: "animation",
        startSec: slice.outputRange.startSec,
        endSec: slice.outputRange.endSec,
        pStart: (slice.startSec - block.startSec) / durationSec,
        pEnd: (slice.endSec - block.startSec) / durationSec,
        durationSec,
      });
    }
  }

  const ordered = windows
    .map((window, index) => ({ window, index }))
    .sort(
      (a, b) =>
        a.window.startSec - b.window.startSec ||
        (a.window.role === b.window.role ? 0 : a.window.role === "transition" ? -1 : 1) ||
        a.index - b.index,
    )
    .map(({ window }) => window);
  const footage = ordered.filter((window) => !isFrameCover(window.effect));
  const top = ordered.filter((window) => isFrameCover(window.effect));
  const destination = { x: 0, y: 0, width: input.canvas.width, height: input.canvas.height };
  const layerOf = <Kind extends "picture_effects" | "picture_covers", Z extends number>(
    kind: Kind,
    zIndex: Z,
    layerWindows: readonly CompositionPictureEffectWindow[],
  ) =>
    layerWindows.length === 0
      ? null
      : {
          id: `layer:${kind === "picture_effects" ? "picture-effects" : "picture-covers"}:${input.targetId}`,
          kind,
          activeRange: {
            startSec: Math.min(...layerWindows.map((window) => window.startSec)),
            endSec: Math.max(...layerWindows.map((window) => window.endSec)),
          },
          destination,
          rotationDeg: 0 as const,
          opacity: 1 as const,
          zIndex,
          windows: layerWindows,
        };
  return {
    effects: layerOf("picture_effects", PICTURE_EFFECTS_Z_INDEX, footage),
    covers: layerOf("picture_covers", PICTURE_COVERS_Z_INDEX, top),
  };
}

/**
 * Puts the picture layers where D4 says: effects first (z 26, under every other layer), covers just before the
 * output treatment (z 70), after the logo. `layers` is already in z order, which the FFmpeg adapter asserts.
 */
export function withPictureEffectLayers<Layer extends { readonly kind: string }>(
  layers: readonly Layer[],
  picture: PictureEffectLayers,
): (Layer | CompositionPictureEffectsVisualLayer | CompositionPictureCoversVisualLayer)[] {
  const result: (Layer | CompositionPictureEffectsVisualLayer | CompositionPictureCoversVisualLayer)[] = [...layers];
  if (picture.covers) {
    const treatment = result.findIndex((layer) => layer.kind === "output-treatment");
    result.splice(treatment < 0 ? result.length : treatment, 0, picture.covers);
  }
  if (picture.effects) result.unshift(picture.effects);
  return result;
}
