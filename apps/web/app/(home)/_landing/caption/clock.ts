import type { CaptionTimeSource } from "../../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/caption-block-painter";

/**
 * `listener`, called in a microtask and at most once per pending turn. A clock change made from a React effect (start,
 * stop, set) must not reach the painter inside the commit: the Scene Style painter re-renders synchronously on a tick
 * (`flushSync`), which React refuses there. A microtask runs after the commit and still before the frame paints.
 */
export function deferred(listener: () => void): () => void {
  let queued = false;
  return () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      listener();
    });
  };
}

/** A painter clock (seconds) that loops on its own; it freezes in place while not running. */
export interface LoopClock extends CaptionTimeSource {
  setLoop(loopMs: number): void;
  setRunning(running: boolean): void;
}

export function createLoopClock(initialLoopMs: number): LoopClock {
  const listeners = new Set<() => void>();
  let loopSec = Math.max(0.1, initialLoopMs / 1000);
  let running = false;
  let offset = 0;
  let anchor = 0;
  let frame = 0;
  const now = () => (running ? (offset + (performance.now() - anchor) / 1000) % loopSec : offset % loopSec);
  const notify = () => {
    for (const listener of listeners) listener();
  };
  // `setRunning` is called from effects: its tick waits for the commit to end.
  const notifySoon = deferred(notify);
  const tick = () => {
    notify();
    frame = requestAnimationFrame(tick);
  };
  const sync = () => {
    cancelAnimationFrame(frame);
    if (running && listeners.size > 0) frame = requestAnimationFrame(tick);
  };
  return {
    getSnapshot: now,
    subscribe(listener) {
      listeners.add(listener);
      sync();
      return () => {
        listeners.delete(listener);
        sync();
      };
    },
    setLoop(loopMs) {
      const next = Math.max(0.1, loopMs / 1000);
      if (next === loopSec) return;
      offset = now();
      anchor = performance.now();
      loopSec = next;
    },
    setRunning(next) {
      if (next === running) return;
      offset = now();
      anchor = performance.now();
      running = next;
      sync();
      notifySoon();
    },
  };
}

/** A painter clock set from outside (a `time` given as a number of ms). */
export interface ManualClock extends CaptionTimeSource {
  set(seconds: number): void;
}

export function createManualClock(): ManualClock {
  const listeners = new Set<() => void>();
  let seconds = 0;
  // `set` is called from a layout effect: its tick waits for the commit to end.
  const notifySoon = deferred(() => {
    for (const listener of listeners) listener();
  });
  return {
    getSnapshot: () => seconds,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      if (next === seconds) return;
      seconds = next;
      notifySoon();
    },
  };
}
