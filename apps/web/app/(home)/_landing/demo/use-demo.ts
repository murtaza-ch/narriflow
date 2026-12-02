"use client";

import {
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { DemoStopped, easeInOut, MediaClock, type MediaTime, PlayClock } from "./clock";
import { useIsTouch, useReducedMotion } from "./hooks";
import { usePageMotion } from "./page-motion";

/** `paused`: a running script is frozen (see `pausedBy`). `taken`: the visitor took over. `done`: a non-looping script finished. */
export type DemoStatus = "idle" | "playing" | "paused" | "taken" | "done";

/** Why the script is paused, most important first. */
export type DemoPausedBy = "page" | "hidden" | "offscreen" | "inactive" | "focus";

/**
 * Where the cursor goes: an element, a ref to one, a CSS selector resolved
 * inside the demo root, or a point in px relative to the root's top left.
 */
export type DemoTarget = Element | RefObject<Element | null> | string | { x: number; y: number };

export type CursorMoveOptions = {
  /** Travel time, default 450 ms. */
  ms?: number;
  /** Point on the target, as fractions of its box. Default `{ x: 0.5, y: 0.55 }`. */
  anchor?: { x: number; y: number };
};

/** What `script(ctx)` receives. Every promise rejects silently on takeover, replay or unmount, so no later line runs. */
export type DemoContext = {
  /** Resolves after `ms` of script time (frozen while paused; missed time is never replayed in a burst). */
  wait(ms: number): Promise<void>;
  /** Calls `onFrame(t)` each frame for `ms` of script time, t from 0 to exactly 1 (eased). */
  frames(ms: number, onFrame: (t: number) => void, ease?: (t: number) => number): Promise<void>;
  cursor: {
    /** Glides the cursor to `target`, following it if it moves meanwhile. Fades the cursor in on first use. */
    moveTo(target: DemoTarget, options?: CursorMoveOptions): Promise<void>;
    /**
     * Moves to `target` (if given), pauses 120 ms, presses for 80 ms, then
     * resolves: change the UI right after awaiting it (spec 1.6). The target
     * carries `data-demo-pressed` during the press for styling.
     */
    click(target?: DemoTarget, options?: CursorMoveOptions): Promise<void>;
    /** Fades the cursor out; the next move fades it back in from where it was. */
    hide(): void;
  };
  /** Runs `update` only if this run is still live. Plain setter calls after an `await` are already safe. */
  set(update: () => void): void;
  /** Sample-media controls, same as `demo.play/pause/seek`. */
  play(): void;
  pause(): void;
  seek(ms: number): void;
  /** Current sample-media time in ms. */
  time(): number;
  /** Script time in ms since this pass began. */
  elapsed(): number;
  /** Aborts when the script is stopped, for anything else you start. */
  signal: AbortSignal;
  /** The demo root element. */
  root: HTMLElement;
};

export type DemoMediaOptions = {
  /** Length of the sample media in ms (e.g. `cut.durationMs`). */
  durationMs: number;
  /** Media time the demo starts at and returns to on replay, default 0. Also what the server renders. */
  startMs?: number;
  /** Wrap at the end, default `true`. Without it the clock stops at `durationMs`. */
  loop?: boolean;
  /** Start playing when the script starts, default `true`. Never under reduced motion. */
  autoplay?: boolean;
};

export type UseDemoOptions = {
  /** The script. Await `ctx` calls; plain state setters may be called directly. */
  script: (ctx: DemoContext) => Promise<void>;
  /** Puts the demo back to its starting state. Called before every pass (replay included). */
  reset?: () => void;
  /**
   * Called once on the client under reduced motion instead of playing. Make
   * the initial React state already meaningful: that is what the server
   * renders, so reduced-motion visitors see it from the first paint.
   */
  finalState?: () => void;
  /** Called when a non-looping script finishes (not after takeover). */
  onDone?: () => void;
  /** Restart the script after it ends (after `loopDelay` ms, default 1200), calling `reset` first. */
  loop?: boolean;
  loopDelay?: number;
  /** While `false` the script does not start and pauses if playing (`pausedBy: "inactive"`), and media freezes. Default `true`. */
  active?: boolean;
  /** Visible fraction needed to play, default 0.4. */
  amount?: number;
  /** Element whose visibility starts and pauses the demo. Default: the `rootProps` element. */
  visibleRef?: RefObject<Element | null>;
  /** Sample media behind `demo.time`. Without it `time` stays 0. */
  media?: DemoMediaOptions;
};

export type Demo = {
  status: DemoStatus;
  /** Set while `status === "paused"`. */
  pausedBy: DemoPausedBy | null;
  /** Reduced motion is on: nothing autoplays. */
  reduced: boolean;
  /** The sample-media clock. Read with `useDemoTime(demo, selector)`, pass to `LiveCaption`/`MediaWell`, or call `demo.time.now()`. */
  time: MediaTime;
  /** Media play is wanted (re-renders only when this flips). */
  playing: boolean;
  play(): void;
  pause(): void;
  seek(ms: number): void;
  /** Stops the script for good, keeping the current state. Fired automatically by a pointer-down or key press inside the root. */
  takeOver(): void;
  /** Stops whatever runs, calls `reset`, rewinds media to `startMs` and plays from the start (as soon as visible). */
  replay(): void;
  /** Script time in ms of the current pass (0 unless playing or paused), for tab progress fills. */
  elapsed(): number;
  /** Spread on the demo root: marks it `data-lp-demo`, makes it `position: relative`, wires takeover and focus pause. */
  rootProps: {
    ref: (node: HTMLElement | null) => void;
    onPointerDownCapture: () => void;
    onKeyDownCapture: (event: KeyboardEvent) => void;
    onFocusCapture: () => void;
    onBlurCapture: (event: FocusEvent) => void;
    "data-lp-demo": "";
    "data-demo-status": DemoStatus;
  };
  /** Spread on `<DemoCursor />`, rendered inside the root. */
  cursor: { ref: (node: HTMLDivElement | null) => void; hidden: boolean };
};

const IGNORED_KEYS = new Set(["Tab", "Shift", "Control", "Alt", "Meta", "CapsLock", "Escape"]);
const THRESHOLDS = Array.from({ length: 11 }, (_, i) => i / 10);
const PRESS_PAUSE_MS = 120;
const PRESS_MS = 80;

type Machine = {
  replay(): void;
  takeOver(): void;
  setActive(active: boolean): void;
  setPagePaused(paused: boolean): void;
  setFocus(inside: boolean): void;
  elapsed(): number;
};

function resolveElement(target: DemoTarget, root: HTMLElement): Element | null {
  if (typeof target === "string") return root.querySelector(target);
  if (target instanceof Element) return target;
  if ("current" in target) return target.current;
  return null;
}

/**
 * One controller per demo (spec 4). Starts the script when the root (or
 * `visibleRef`) is at least 40% visible; pauses offscreen, on hidden tabs,
 * while focus is inside, while `active` is false and while the page pause
 * control is on, resuming where it stopped; optionally loops; stops for good
 * on the visitor's first pointer-down or key press inside the root. Safe under
 * StrictMode (all timers live in the mount effect) and against inline option
 * objects (options are read fresh on every pass).
 *
 * ```tsx
 * const demo = useDemo({
 *   media: { durationMs: cut.durationMs },
 *   script: async (ctx) => {
 *     await ctx.wait(900);
 *     await ctx.cursor.click('[data-preset="karaoke"]');
 *     setPresetId("karaoke");
 *     await ctx.wait(1400);
 *   },
 *   reset: () => setPresetId("bold-pop"),
 * });
 * return (
 *   <div {...demo.rootProps}>
 *     <MediaWell … time={demo.time}><LiveCaption cues={cues} style={style} time={demo.time} /></MediaWell>
 *     <DemoCursor {...demo.cursor} />
 *   </div>
 * );
 * ```
 */
export function useDemo(options: UseDemoOptions): Demo {
  const [status, setStatus] = useState<DemoStatus>("idle");
  const [pausedBy, setPausedBy] = useState<DemoPausedBy | null>(null);
  const reduced = useReducedMotion();
  const isTouch = useIsTouch();
  const { paused: pagePaused } = usePageMotion();
  const latest = useRef(options);
  latest.current = options;
  const rootRef = useRef<HTMLElement | null>(null);
  const cursorRef = useRef<HTMLDivElement | null>(null);
  const machineRef = useRef<Machine | null>(null);
  const finalized = useRef(false);
  const clockRef = useRef<MediaClock | null>(null);
  if (!clockRef.current) {
    const media = options.media;
    clockRef.current = new MediaClock(media?.durationMs ?? 0, media?.loop ?? true, media?.startMs ?? 0);
  }
  const media = clockRef.current;
  const active = options.active ?? true;
  const playing = useSyncExternalStore(
    useCallback((listener: () => void) => media.subscribeState(listener), [media]),
    () => media.wanted(),
    () => false,
  );

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const reducedNow = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let phase: "idle" | "playing" | "taken" | "done" = "idle";
    let onScreen = false;
    let isActive = latest.current.active ?? true;
    let pageIsPaused = false;
    let focusInside = false;
    let clock = new PlayClock();
    let abort: AbortController | null = null;
    let passStart = 0;
    const cursor = { x: 0, y: 0, shown: false };

    const blockedBy = (): DemoPausedBy | null => {
      if (pageIsPaused) return "page";
      if (document.visibilityState !== "visible") return "hidden";
      if (!onScreen) return "offscreen";
      if (!isActive) return "inactive";
      if (focusInside) return "focus";
      return null;
    };

    const publish = () => {
      const reason = phase === "playing" ? blockedBy() : null;
      setStatus(phase === "playing" && reason ? "paused" : phase);
      setPausedBy(reason);
    };

    const place = (x: number, y: number) => {
      cursor.x = x;
      cursor.y = y;
      const node = cursorRef.current;
      if (node) node.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    };
    const showCursor = (on: boolean) => {
      cursor.shown = on;
      cursorRef.current?.toggleAttribute("data-on", on);
    };
    const pointOf = (target: DemoTarget, anchor = { x: 0.5, y: 0.55 }) => {
      if (typeof target === "object" && "x" in target && !(target instanceof Element)) return target;
      const element = resolveElement(target, root);
      if (!element) return null;
      const box = element.getBoundingClientRect();
      const frame = root.getBoundingClientRect();
      return { x: box.left - frame.left + box.width * anchor.x, y: box.top - frame.top + box.height * anchor.y };
    };

    const stop = () => {
      abort?.abort();
      abort = null;
      clock.dispose();
      showCursor(false);
    };

    const sync = () => {
      const reason = blockedBy();
      // Media freezes for everything except focus: a caption may keep speaking while a keyboard user reads.
      media.setBlocked(reason !== null && reason !== "focus");
      if (phase === "idle" && reason === null && !reducedNow) start();
      else if (phase === "playing") {
        if (reason === null) clock.resume();
        else clock.pause();
      }
      publish();
    };

    const start = () => {
      const controller = new AbortController();
      abort = controller;
      clock = new PlayClock();
      const signal = controller.signal;
      const thisClock = clock;
      const wait = (ms: number) => thisClock.wait(ms, signal);
      const ctx: DemoContext = {
        wait,
        frames: (ms, onFrame, ease) => thisClock.frames(ms, onFrame, signal, ease),
        elapsed: () => thisClock.now() - passStart,
        signal,
        root,
        set: (update) => {
          if (!signal.aborted) update();
        },
        play: () => media.play(),
        pause: () => media.pause(),
        seek: (ms) => media.seek(ms),
        time: () => media.now(),
        cursor: {
          async moveTo(target, { ms = 450, anchor } = {}) {
            if (!cursor.shown) {
              const box = root.getBoundingClientRect();
              place(box.width * 0.82, box.height * 0.92);
              showCursor(true);
            }
            const from = { x: cursor.x, y: cursor.y };
            await thisClock.frames(
              ms,
              (t) => {
                const to = pointOf(target, anchor) ?? from;
                place(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t);
              },
              signal,
              easeInOut,
            );
          },
          async click(target, moveOptions) {
            if (target) await ctx.cursor.moveTo(target, moveOptions);
            await wait(PRESS_PAUSE_MS);
            const pressed = target ? resolveElement(target, root) : null;
            cursorRef.current?.setAttribute("data-pressed", "");
            pressed?.setAttribute("data-demo-pressed", "");
            try {
              await wait(PRESS_MS);
            } finally {
              cursorRef.current?.removeAttribute("data-pressed");
              pressed?.removeAttribute("data-demo-pressed");
            }
          },
          hide: () => showCursor(false),
        },
      };

      phase = "playing";
      thisClock.resume();
      if (latest.current.media?.autoplay !== false) media.play();

      const pass = async () => {
        for (;;) {
          passStart = thisClock.now();
          latest.current.reset?.();
          await latest.current.script(ctx);
          if (!latest.current.loop) return;
          await wait(latest.current.loopDelay ?? 1200);
        }
      };

      pass().then(
        () => {
          if (signal.aborted) return;
          abort = null;
          showCursor(false);
          phase = "done";
          publish();
          latest.current.onDone?.();
        },
        (error: unknown) => {
          if (signal.aborted || error instanceof DemoStopped) return;
          console.warn(JSON.stringify({ level: "warn", message: "landing demo script failed", error: String(error) }));
          abort = null;
          showCursor(false);
          phase = "done";
          publish();
        },
      );
    };

    machineRef.current = {
      replay() {
        if (reducedNow) {
          latest.current.reset?.();
          media.seek(latest.current.media?.startMs ?? 0);
          return;
        }
        stop();
        phase = "idle";
        media.seek(latest.current.media?.startMs ?? 0);
        sync();
      },
      takeOver() {
        if (phase === "taken") return;
        stop();
        phase = "taken";
        publish();
      },
      setActive(next) {
        isActive = next;
        sync();
      },
      setPagePaused(next) {
        pageIsPaused = next;
        sync();
      },
      setFocus(inside) {
        if (focusInside === inside) return;
        focusInside = inside;
        sync();
      },
      elapsed: () => (phase === "playing" ? clock.now() - passStart : 0),
    };

    if (reducedNow) {
      if (!finalized.current) {
        finalized.current = true;
        latest.current.finalState?.();
      }
      phase = "done";
    }

    const target = latest.current.visibleRef?.current ?? root;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        const amount = latest.current.amount ?? 0.4;
        // A target taller than the viewport counts once it fills most of it.
        onScreen =
          entry.isIntersecting &&
          (entry.intersectionRatio >= amount || entry.intersectionRect.height >= window.innerHeight * 0.6);
        sync();
      },
      { threshold: THRESHOLDS },
    );
    observer.observe(target);
    document.addEventListener("visibilitychange", sync);
    publish();

    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      stop();
      media.pause();
      machineRef.current = null;
    };
  }, [media]);

  useEffect(() => {
    machineRef.current?.setActive(active);
  }, [active]);

  useEffect(() => {
    machineRef.current?.setPagePaused(pagePaused);
  }, [pagePaused]);

  const replay = useCallback(() => machineRef.current?.replay(), []);
  const takeOver = useCallback(() => machineRef.current?.takeOver(), []);
  const elapsed = useCallback(() => machineRef.current?.elapsed() ?? 0, []);
  const play = useCallback(() => media.play(), [media]);
  const pause = useCallback(() => media.pause(), [media]);
  const seek = useCallback((ms: number) => media.seek(ms), [media]);
  const setRoot = useCallback((node: HTMLElement | null) => {
    rootRef.current = node;
  }, []);
  const setCursor = useCallback((node: HTMLDivElement | null) => {
    cursorRef.current = node;
  }, []);
  const onPointerDownCapture = useCallback(() => machineRef.current?.takeOver(), []);
  const onKeyDownCapture = useCallback((event: KeyboardEvent) => {
    if (!IGNORED_KEYS.has(event.key)) machineRef.current?.takeOver();
  }, []);
  const onFocusCapture = useCallback(() => machineRef.current?.setFocus(true), []);
  const onBlurCapture = useCallback((event: FocusEvent) => {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || !rootRef.current?.contains(next)) machineRef.current?.setFocus(false);
  }, []);

  return {
    status,
    pausedBy,
    reduced,
    time: media,
    playing,
    play,
    pause,
    seek,
    takeOver,
    replay,
    elapsed,
    rootProps: {
      ref: setRoot,
      onPointerDownCapture,
      onKeyDownCapture,
      onFocusCapture,
      onBlurCapture,
      "data-lp-demo": "",
      "data-demo-status": status,
    },
    cursor: { ref: setCursor, hidden: reduced || isTouch || status === "taken" },
  };
}

/**
 * Reads a demo's media time without re-rendering the whole demo every frame:
 * the calling component re-renders only when `selector(ms)` changes. Return a
 * primitive (or a stable reference) from the selector.
 *
 * ```tsx
 * const second = useDemoTime(demo, (ms) => Math.floor(ms / 1000));
 * const progress = useDemoTime(demo.time, (ms) => Math.round((ms / cut.durationMs) * 200) / 200);
 * ```
 */
export function useDemoTime<T = number>(source: Demo | MediaTime, selector?: (ms: number) => T): T {
  const time = "now" in source ? source : source.time;
  const select = useRef(selector);
  select.current = selector;
  const read = () => {
    const ms = time.now();
    return (select.current ? select.current(ms) : ms) as T;
  };
  return useSyncExternalStore(
    useCallback((listener: () => void) => time.subscribe(listener), [time]),
    read,
    read,
  );
}
