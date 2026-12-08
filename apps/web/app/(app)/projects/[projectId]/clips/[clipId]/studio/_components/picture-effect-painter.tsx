"use client";

import type { PictureEffectSample } from "@narriflow/composition-plan";
import { type ReactNode, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { useClockSelection } from "./clock-selection";
import type { FootageEffects } from "./footage-effect-pass";
import {
  type CompiledPictureEffects,
  type PictureEffectCover,
  type PictureEffectsState,
  pictureAtRest,
  pictureEffectsStateAt,
} from "./picture-effects-preview";
import { PREVIEW_Z } from "./preview-stacking";

/**
 * The DOM half of the Studio's picture effects (decisions.md D4, D11, D19). The source footage canvas draws every
 * Animation and Transition on the source footage itself (`footage-canvas.ts` reads `effectsAt` on its own display tick,
 * with the deck hand-off and the draw list). What stays DOM:
 *
 * - the animation box: the Animation's scale (about the centre) on the DOM overlay footage, B-roll and an inserted
 *   Scene Block. The planner never lets a Transition window overlap either; the painter warns once if one does;
 * - the frame-top covers (Cross fade, Fade in, Fade out) at z 60, so captions, text, overlays and the logo dim with the
 *   picture.
 *
 * Painting is imperative: the painter subscribes to the display clock and writes styles straight onto the boxes. No
 * React state follows the clock. The only React-visible output is `atRest`, which changes only where motion starts or
 * ends.
 */

/** The display clock (`createDisplayClock`): edited time at display cadence, and whether it is advancing. A clock
 * without `isPlaying` is read as paused: progress snaps to the frame grid. */
export interface PainterClock {
  getSnapshot: () => number;
  subscribe: (listener: () => void) => () => void;
  isPlaying?: () => boolean;
}

/** Frame-top covers that can show at once: two cover Animations meeting. */
export const PICTURE_COVER_POOL = 2;

/** The animation box's `transform`: the Animation's scale about the box centre, or none. */
export function animationBoxTransform(sample: PictureEffectSample | null): string {
  if (!sample || (sample.scaleX === 1 && sample.scaleY === 1)) return "none";
  return `scale(${sample.scaleX}, ${sample.scaleY})`;
}

/** The two samples the footage canvas draws at one tick. */
export function footageEffectsOf(state: PictureEffectsState): FootageEffects | null {
  return state.animationSample || state.transitionSample ? { animation: state.animationSample, transition: state.transitionSample } : null;
}

function write(element: HTMLElement, property: string, value: string): void {
  if (element.style.getPropertyValue(property) !== value) element.style.setProperty(property, value);
}

function paintCovers(cells: readonly (HTMLElement | null)[], covers: readonly PictureEffectCover[]): void {
  cells.forEach((cell, index) => {
    if (!cell) return;
    const cover = covers[index];
    if (!cover) {
      write(cell, "display", "none");
      return;
    }
    write(cell, "display", "block");
    write(cell, "background-color", cover.color);
    write(cell, "opacity", String(Math.max(0, Math.min(1, cover.alpha))));
  });
}

interface PainterDom {
  /** The box holding the DOM overlay footage (B-roll, an inserted scene). */
  animation: HTMLElement | null;
  topCovers: (HTMLElement | null)[];
  /** Set once a Transition was seen over DOM overlay footage, so the warning is logged once. */
  warnedOverlap: boolean;
}

export interface PictureEffectPainter {
  readonly dom: PainterDom;
  /** False while an effect moves, scales or blurs the picture: tile selection is suppressed then (D11). */
  readonly atRest: boolean;
  /** The footage canvas's effects at composition time `t`; the canvas calls it on its own tick. */
  readonly effectsAt: (timeSec: number, playing: boolean) => FootageEffects | null;
}

function paintAll(dom: PainterDom, state: PictureEffectsState): void {
  const box = dom.animation;
  if (box) {
    write(box, "transform", animationBoxTransform(state.animationSample));
    if (state.transitionSample && box.childElementCount > 0 && !dom.warnedOverlap) {
      dom.warnedOverlap = true;
      console.warn(JSON.stringify({ level: "warn", message: "picture_effect_transition_over_overlay_footage" }));
    }
  }
  paintCovers(dom.topCovers, state.topCovers);
}

/**
 * Subscribes the painter to the clock. `compiled` is the target's windows (null: no effects, everything at rest).
 * Reduced motion keeps the picture still, as the Studio does for scene motion; covers, Wink's reveal and Light show.
 */
export function usePictureEffectPainter({
  clock,
  compiled,
  reducedMotion,
}: {
  clock: PainterClock;
  compiled: CompiledPictureEffects | null;
  reducedMotion: boolean;
}): PictureEffectPainter {
  const dom = useRef<PainterDom>({ animation: null, topCovers: [], warnedOverlap: false }).current;

  useLayoutEffect(() => {
    const paint = () =>
      paintAll(dom, pictureEffectsStateAt(compiled, clock.getSnapshot(), { reducedMotion, playing: clock.isPlaying?.() ?? false }));
    paint();
    if (!compiled) return;
    const unsubscribe = clock.subscribe(paint);
    return () => {
      unsubscribe();
      paintAll(dom, pictureEffectsStateAt(null, 0));
    };
  }, [clock, compiled, dom, reducedMotion]);

  const select = useCallback(
    (timeSec: number) =>
      pictureAtRest(pictureEffectsStateAt(compiled, timeSec, { reducedMotion, playing: clock.isPlaying?.() ?? false })),
    [clock, compiled, reducedMotion],
  );
  const atRest = useClockSelection(clock, select);
  const effectsAt = useCallback(
    (timeSec: number, playing: boolean) => footageEffectsOf(pictureEffectsStateAt(compiled, timeSec, { reducedMotion, playing })),
    [compiled, reducedMotion],
  );
  return useMemo(() => ({ dom, atRest, effectsAt }), [dom, atRest, effectsAt]);
}

const FILL = { position: "absolute", inset: 0 } as const;

/**
 * The footage stage: `footage` (the source footage canvas, which applies every effect itself) under the animation box
 * that holds `children`, the DOM overlay footage. Nothing else goes in either.
 */
export function PictureEffectStage({ painter, footage, children }: { painter: PictureEffectPainter; footage?: ReactNode; children?: ReactNode }) {
  const { dom } = painter;
  return (
    <div style={{ ...FILL, overflow: "hidden", zIndex: PREVIEW_Z.footageStage }}>
      {footage}
      <div
        ref={(element) => {
          dom.animation = element;
        }}
        style={{ ...FILL, overflow: "hidden", transformOrigin: "50% 50%" }}
      >
        {children}
      </div>
    </div>
  );
}

/** The frame-top covers, over the whole frame below the watermark (z 60). */
export function PictureEffectCovers({ painter }: { painter: PictureEffectPainter }) {
  const cells = painter.dom.topCovers;
  return (
    <div aria-hidden="true" style={{ ...FILL, overflow: "hidden", pointerEvents: "none", zIndex: PREVIEW_Z.pictureTopCovers }}>
      {Array.from({ length: PICTURE_COVER_POOL }, (_, index) => (
        <div
          // The pool never reorders: a cell is just the n-th cover.
          key={index}
          ref={(element) => {
            cells[index] = element;
          }}
          style={{ ...FILL, display: "none" }}
        />
      ))}
    </div>
  );
}
