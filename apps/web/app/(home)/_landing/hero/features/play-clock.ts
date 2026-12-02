/**
 * A playback clock in ms for a scene's playhead: runs on animation frames while `running`, loops at `totalMs`,
 * passes every value through `skip` (applied cuts jump to their end), and is a `CaptionClock` for the painter.
 */
export type PlayClock = {
  get(): number;
  subscribe(listener: () => void): () => void;
  running(): boolean;
  setRunning(running: boolean): void;
  seek(ms: number): void;
  setSkip(skip: (ms: number) => number): void;
};

export function createPlayClock(totalMs: number): PlayClock {
  let t = 0;
  let running = false;
  let last = 0;
  let frame = 0;
  let skip = (ms: number) => ms;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  // Seeks can come from React effects; listeners (the caption painter) may flush React, so they hear it just after.
  let queued = false;
  const emitSoon = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      emit();
    });
  };
  const tick = (now: number) => {
    const dt = Math.min(100, now - last);
    last = now;
    let next = t + dt;
    if (next >= totalMs) next = 0;
    t = skip(next);
    if (t >= totalMs) t = 0;
    emit();
    frame = requestAnimationFrame(tick);
  };
  return {
    get: () => t,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    running: () => running,
    setRunning(next) {
      if (next === running) return;
      running = next;
      cancelAnimationFrame(frame);
      if (running) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
      emitSoon();
    },
    seek(ms) {
      t = skip(Math.min(totalMs - 1, Math.max(0, ms)));
      emitSoon();
    },
    setSkip(next) {
      skip = next;
      t = skip(t);
      emitSoon();
    },
  };
}
