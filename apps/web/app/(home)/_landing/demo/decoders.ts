"use client";

import { useEffect, useId, useSyncExternalStore } from "react";

/*
 * Page-level video decoder limiter (spec 4, MediaWell): at most 3 videos
 * decode at once on desktop and 1 under 700 px. Slots go to requests in
 * order; a released slot passes to the oldest waiting request. A well without
 * a slot shows its poster.
 */

const NARROW = "(max-width: 699px)";
const waiting: string[] = [];
const granted = new Set<string>();
const listeners = new Set<() => void>();

function capacity() {
  return typeof window !== "undefined" && window.matchMedia(NARROW).matches ? 1 : 3;
}

function settle() {
  const max = capacity();
  // Shrinking (rotating to narrow) hands back the newest grants first.
  while (granted.size > max) {
    const newest = [...granted].at(-1);
    if (!newest) break;
    granted.delete(newest);
    waiting.unshift(newest);
  }
  while (granted.size < max && waiting.length > 0) granted.add(waiting.shift()!);
  for (const listener of listeners) listener();
}

function request(id: string) {
  if (granted.has(id) || waiting.includes(id)) return;
  waiting.push(id);
  settle();
}

function release(id: string) {
  granted.delete(id);
  const at = waiting.indexOf(id);
  if (at >= 0) waiting.splice(at, 1);
  settle();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const media = window.matchMedia(NARROW);
  media.addEventListener("change", settle);
  return () => {
    listeners.delete(listener);
    media.removeEventListener("change", settle);
  };
}

/** `true` while this caller may decode video. Ask with `want` (in view and allowed to play); release by passing `false` or unmounting. */
export function useDecoderSlot(want: boolean): boolean {
  const id = useId();
  useEffect(() => {
    if (!want) return;
    request(id);
    return () => release(id);
  }, [want, id]);
  return useSyncExternalStore(
    subscribe,
    () => want && granted.has(id),
    () => false,
  );
}
