/**
 * A pausable play-time clock for demo scripts. `now()` only advances while
 * the clock runs, so every `wait` and `frames` call scheduled on it freezes
 * when the demo is offscreen or the tab is hidden and continues where it
 * stopped. Every promise rejects with `DemoStopped` once its signal aborts.
 */

/** Thrown into a script when it is stopped (takeover, replay, unmount). Never catch it in a step. */
export class DemoStopped extends Error {
  constructor() {
    super("Demo stopped");
    this.name = "DemoStopped";
  }
}

/** Ease for edits and card moves, close to cubic-bezier(.22,1,.36,1). */
export const easeOut = (t: number) => 1 - (1 - t) ** 4;

/** Symmetric ease, used for cursor travel. */
export const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

type Timer = { target: number; resolve: () => void; handle: number | null };

export class PlayClock {
  private base = 0;
  private since: number | null = null;
  private timers = new Set<Timer>();

  /** Play-time in ms since the clock was created. */
  now(): number {
    return this.base + (this.since === null ? 0 : performance.now() - this.since);
  }

  get running(): boolean {
    return this.since !== null;
  }

  resume() {
    if (this.since !== null) return;
    this.since = performance.now();
    for (const timer of this.timers) this.arm(timer);
  }

  pause() {
    if (this.since === null) return;
    this.base = this.now();
    this.since = null;
    for (const timer of this.timers) {
      if (timer.handle !== null) window.clearTimeout(timer.handle);
      timer.handle = null;
    }
  }

  /** Clears every pending timer. Their promises are rejected through their signals. */
  dispose() {
    this.pause();
    this.timers.clear();
  }

  private arm(timer: Timer) {
    if (timer.handle !== null) window.clearTimeout(timer.handle);
    timer.handle = window.setTimeout(() => {
      timer.handle = null;
      // A timeout can fire a hair early; re-arm until play-time really got there.
      if (this.now() + 1 < timer.target) {
        if (this.running) this.arm(timer);
        return;
      }
      this.timers.delete(timer);
      timer.resolve();
    }, Math.max(0, timer.target - this.now()));
  }

  wait(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(new DemoStopped());
      const timer: Timer = {
        target: this.now() + Math.max(0, ms),
        handle: null,
        resolve: () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        },
      };
      const onAbort = () => {
        if (timer.handle !== null) window.clearTimeout(timer.handle);
        this.timers.delete(timer);
        reject(new DemoStopped());
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.timers.add(timer);
      if (this.running) this.arm(timer);
    });
  }

  /**
   * Calls `onFrame(eased progress 0..1)` every animation frame for `ms` of
   * play-time, ending with exactly 1. Progress holds while the clock is paused.
   */
  frames(ms: number, onFrame: (t: number) => void, signal: AbortSignal, ease: (t: number) => number = (t) => t): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(new DemoStopped());
      const start = this.now();
      const span = Math.max(1, ms);
      let frame = 0;
      const onAbort = () => {
        cancelAnimationFrame(frame);
        reject(new DemoStopped());
      };
      const tick = () => {
        const t = Math.min(1, (this.now() - start) / span);
        onFrame(ease(t));
        if (t >= 1) {
          signal.removeEventListener("abort", onAbort);
          resolve();
          return;
        }
        frame = requestAnimationFrame(tick);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      frame = requestAnimationFrame(tick);
    });
  }
}

/**
 * The read side of a demo's sample-media clock: what `useDemo` exposes as
 * `demo.time`. Pass it to `LiveCaption` and `MediaWell`, read it with
 * `useDemoTime`, or call `now()` in an event handler.
 */
export type MediaTime = {
  /** Media time in ms, 0..durationMs. */
  now(): number;
  readonly durationMs: number;
  /** Time is advancing right now (wanted and not blocked). */
  running(): boolean;
  /** Play has been asked for (by the script or the visitor), even if blocked offscreen. */
  wanted(): boolean;
  /** Called every animation frame while running, and on every play, pause, seek or block change. */
  subscribe(listener: () => void): () => void;
  /** Called only on play, pause, seek, block changes and reaching the end. */
  subscribeState(listener: () => void): () => void;
};

/**
 * The sample-media clock behind `demo.time`. It advances only while play is
 * wanted and nothing blocks it (offscreen, hidden tab, page pause, inactive
 * tab). One rAF loop per clock, and only while someone listens.
 */
export class MediaClock implements MediaTime {
  private base = 0;
  private since: number | null = null;
  private want = false;
  private blocked = true;
  private frame = 0;
  private listeners = new Set<() => void>();
  private stateListeners = new Set<() => void>();

  constructor(
    readonly durationMs: number,
    private readonly loop: boolean,
    startMs = 0,
  ) {
    this.base = this.clamp(startMs);
  }

  private clamp(ms: number) {
    return Math.min(Math.max(0, ms), Math.max(0, this.durationMs));
  }

  private raw() {
    return this.base + (this.since === null ? 0 : performance.now() - this.since);
  }

  now(): number {
    if (this.durationMs <= 0) return 0;
    const raw = this.raw();
    return this.loop ? raw % this.durationMs : Math.min(raw, this.durationMs);
  }

  running(): boolean {
    return this.since !== null;
  }

  wanted(): boolean {
    return this.want;
  }

  play() {
    if (this.durationMs <= 0) return;
    if (!this.loop && this.now() >= this.durationMs) this.base = 0;
    this.want = true;
    this.sync();
  }

  pause() {
    this.want = false;
    this.sync();
  }

  seek(ms: number) {
    this.base = this.clamp(ms);
    if (this.since !== null) this.since = performance.now();
    this.emitState();
  }

  setBlocked(blocked: boolean) {
    if (this.blocked === blocked) return;
    this.blocked = blocked;
    this.sync();
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    this.arm();
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeState(listener: () => void) {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.listeners.clear();
    this.stateListeners.clear();
  }

  private sync() {
    const run = this.want && !this.blocked && this.durationMs > 0;
    if (run && this.since === null) {
      this.since = performance.now();
      this.arm();
    } else if (!run && this.since !== null) {
      this.base = this.now();
      this.since = null;
    }
    this.emitState();
  }

  private emitState() {
    for (const listener of this.stateListeners) listener();
    for (const listener of this.listeners) listener();
  }

  private arm() {
    if (this.frame || this.since === null || this.listeners.size === 0) return;
    const tick = () => {
      this.frame = 0;
      if (this.since === null) return;
      if (!this.loop && this.raw() >= this.durationMs) {
        // Reached the end: hold the last frame and stop wanting play.
        this.base = this.durationMs;
        this.since = null;
        this.want = false;
        this.emitState();
        return;
      }
      for (const listener of this.listeners) listener();
      if (this.listeners.size > 0) this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }
}
