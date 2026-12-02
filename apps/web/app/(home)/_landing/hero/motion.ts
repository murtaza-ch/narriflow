"use client";

import { useEffect, useState } from "react";
import gsap from "gsap";

export { gsap };

/** CSS `cubic-bezier(x1, y1, x2, y2)` as an easing function for GSAP (no CustomEase plugin needed). */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
  const slopeX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 6; i++) {
      const error = sampleX(t) - x;
      const slope = slopeX(t);
      if (Math.abs(error) < 1e-5) break;
      if (Math.abs(slope) < 1e-6) break;
      t -= error / slope;
    }
    // Bisection fallback for flat slopes.
    if (Math.abs(sampleX(t) - x) > 1e-4) {
      let lo = 0;
      let hi = 1;
      t = x;
      for (let i = 0; i < 24; i++) {
        const value = sampleX(t);
        if (Math.abs(value - x) < 1e-5) break;
        if (value < x) lo = t;
        else hi = t;
        t = (lo + hi) / 2;
      }
    }
    return sampleY(t);
  };
}

/** The brief's ease for small tweens inside a scene (cursor, reorder): long and confident, `cubic-bezier(.16,1,.3,1)`. */
export const EASE = cubicBezier(0.16, 1, 0.3, 1);

/*
 * A step change follows the scroll: nothing plays on a timer. `features-section.tsx` turns the scroll position into one
 * number, the scene position `x` (0 Find … 4 Publish; whole numbers while a scene rests, fractions while the page
 * scrolls from one to the next), and everything in the hand-off is a function of it, the same in both directions
 * (the clips through `driveDeck`, each scene's panels through its own `at` listener and `fadeTo`):
 * the leaving scene's panels fade out first; one clip, the best one, travels from its place in the leaving scene to its
 * place in the arriving one while the other four tuck under it and fade (`driveDeck` in `features/slot-pose.ts`); the
 * arriving panels fade in once the clip is clear of them; where the scene draws its own picture in the clip's place,
 * the clip gives way to it at the end. A resting scene's demo follows the scroll as well (`DEMO_FROM`); only footage and
 * caption playback run on a clock.
 */
/** A step's heading top, in viewport heights, where the change into that step starts and where it is complete. */
export const STEP_FROM = 1.05;
export const STEP_TO = 0.55;

/**
 * While a scene rests its own demo follows the scroll too (the cursor's picks, the rows applied, the posts scheduled):
 * the demo's progress runs 0 to 1 as the step's heading top travels from `DEMO_FROM` to `DEMO_TO` of the viewport's
 * height, which lies inside the scene's rest (between two changes). The last step has the section's tail to use.
 */
export const DEMO_FROM = 0.5;
export const DEMO_TO = 0.12;
export const DEMO_TO_LAST = -0.2;

/** 0 below `a`, 1 above `b`, linear between. */
export function ramp(value: number, a: number, b: number): number {
  if (b === a) return value >= b ? 1 : 0;
  return Math.min(1, Math.max(0, (value - a) / (b - a)));
}

/** Smoothstep: a soft start and a soft landing for a clip that follows the scroll. */
export function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

const shownOpacity = new WeakMap<HTMLElement, string>();

/**
 * Sets an element's opacity for the scene position, written only when it changes. Scenes fade their own few elements
 * this way on every scroll: a custom property on a shared ancestor would restyle the whole stage each frame.
 */
export function fadeTo(el: HTMLElement | null | undefined, opacity: number) {
  if (!el) return;
  const value = opacity <= 0.001 ? "0" : opacity >= 0.999 ? "1" : opacity.toFixed(3);
  if (shownOpacity.get(el) === value) return;
  shownOpacity.set(el, value);
  el.style.opacity = value;
}

/**
 * The part of each change (0 to 1) in which the best clip travels, by the scene it leaves: Find, Caption, Reframe, and
 * Clean up (only when its post already stands in Publish's calendar; otherwise it stays and the queue fans out of it).
 * The rest of the change is the panels leaving before it and the arriving scene taking over after it.
 */
export const FLIGHT: readonly (readonly [number, number])[] = [
  [0.06, 0.92],
  [0.05, 0.85],
  [0.15, 0.95],
  [0.12, 0.84],
];

/** How long a scene that has scrolled out of view waits before it resets itself (ms). */
export const LEAVE_MS = 250;

/** A readable, subscribable number: what feature modules get as their segment progress. */
export type Signal = { get(): number; subscribe(listener: () => void): () => void };

export function createSignal(initial = 0): Signal & { set(value: number): void } {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      if (next === value) return;
      value = next;
      for (const listener of listeners) listener();
    },
  };
}

/**
 * True while `test` holds for the signal's value; re-renders only when that flips. `test` must be a stable function
 * (declare it at module level).
 */
export function useAt(signal: Signal | null | undefined, test: (value: number) => boolean): boolean {
  const [on, setOn] = useState(() => (signal ? test(signal.get()) : false));
  useEffect(() => {
    if (!signal) {
      setOn(false);
      return;
    }
    const sync = () => setOn(test(signal.get()));
    sync();
    return signal.subscribe(sync);
  }, [signal, test]);
  return on;
}
