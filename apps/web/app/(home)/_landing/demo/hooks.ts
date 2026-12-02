"use client";

import { type RefObject, useEffect, useState, useSyncExternalStore } from "react";

function mediaStore(query: string) {
  return {
    subscribe(onChange: () => void) {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    get: () => window.matchMedia(query).matches,
    server: () => false,
  };
}

const reduceStore = mediaStore("(prefers-reduced-motion: reduce)");
const touchStore = mediaStore("(hover: none) and (pointer: coarse)");

/**
 * `true` when the visitor asks for reduced motion. Always `false` on the
 * server and during hydration, then the real value; re-renders on change.
 */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(reduceStore.subscribe, reduceStore.get, reduceStore.server);
}

/**
 * `true` on touch-first devices (no hover, coarse pointer). The scripted
 * cursor hides there. `false` on the server and during hydration.
 */
export function useIsTouch(): boolean {
  return useSyncExternalStore(touchStore.subscribe, touchStore.get, touchStore.server);
}

/**
 * Whether `ref`'s element intersects the viewport, grown by `margin` (CSS
 * rootMargin syntax, e.g. `"200px"` to start early, `"-20% 0px"` to wait).
 * `amount` is the visible fraction required (0 = any pixel). With `once`, it
 * stays `true` after the first entry. `false` on the server.
 */
export function useInView(
  ref: RefObject<Element | null>,
  margin = "0px",
  { amount = 0, once = false }: { amount?: number; once?: boolean } = {},
): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        const hit = Boolean(entry?.isIntersecting) && (entry?.intersectionRatio ?? 0) >= amount;
        setInView(hit);
        if (hit && once) observer.disconnect();
      },
      { rootMargin: margin, threshold: amount > 0 ? [0, amount] : 0 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref, margin, amount, once]);
  return inView;
}
