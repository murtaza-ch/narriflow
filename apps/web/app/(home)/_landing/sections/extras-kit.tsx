"use client";

import Image from "next/image";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { type CaptionClock, type CaptionWord, ProductCaptionLazy } from "../caption/lazy";
import { useDecoderSlot, usePageMotion, useReducedMotion } from "../demo";
import { CaptionGuard } from "../studio/caption-guard";

/*
 * Small client pieces shared by the demos of "Also in the box" (`more-*.tsx`) and "Who it's for"
 * (`use-case-cards.tsx`): real footage that decodes only while it may play, canvases that copy one
 * decoded video (so one decoder feeds several crops), a caption clock that restarts on cue, the
 * product's caption painter behind its guard, and an automatic step that waits while people use it.
 */

/** A source rectangle in fractions of the video frame: x, y, width, height. */
export type Crop = readonly [number, number, number, number];

/** Motion is allowed: neither the page pause control nor reduced motion is on. */
export function useMotionOk(): boolean {
  const reduced = useReducedMotion();
  const { paused } = usePageMotion();
  return !reduced && !paused;
}

/** Words landing `stepMs` apart from `leadMs`; the last one holds until `holdUntilMs`. Whitespace splits words. */
export function speak(phrase: string, loopMs: number, stepMs = 240, leadMs = 180, holdUntilMs = loopMs - 300): CaptionWord[] {
  const words = phrase.split(/\s+/).filter(Boolean);
  return words.map((text, index) => ({
    text,
    startMs: leadMs + index * stepMs,
    endMs: index === words.length - 1 ? holdUntilMs : leadMs + (index + 1) * stepMs,
  }));
}

/** When a phrase made by `speak` reads whole: the moment its last word has landed, plus a beat. */
export function restMs(words: readonly CaptionWord[]): number {
  return (words.at(-1)?.startMs ?? 0) + 600;
}

/**
 * A caption clock in ms. While `live` it runs from 0 and loops every `loopMs` (one rAF loop, outside React's
 * commit); a change of `restartKey` starts it from 0 again. Otherwise it rests at `holdMs`, the phrase whole.
 */
export function useCaptionClock(live: boolean, loopMs: number, holdMs: number, restartKey: unknown = 0): CaptionClock {
  const [clock] = useState(() => {
    const listeners = new Set<() => void>();
    const state = { live: false, start: 0, loopMs, holdMs, frame: 0 };
    const notify = () => {
      for (const listener of listeners) listener();
    };
    const tick = () => {
      notify();
      state.frame = state.live ? requestAnimationFrame(tick) : 0;
    };
    return {
      set(nextLive: boolean, nextLoop: number, nextHold: number) {
        state.loopMs = nextLoop;
        state.holdMs = nextHold;
        if (nextLive === state.live) return;
        state.live = nextLive;
        cancelAnimationFrame(state.frame);
        state.frame = 0;
        if (nextLive) {
          state.start = performance.now();
          state.frame = requestAnimationFrame(tick);
        } else requestAnimationFrame(notify);
      },
      restart() {
        state.start = performance.now();
        notify();
      },
      stop() {
        cancelAnimationFrame(state.frame);
        state.live = false;
      },
      api: {
        get: () => (state.live ? (performance.now() - state.start) % state.loopMs : state.holdMs),
        subscribe(listener: () => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      } satisfies CaptionClock,
    };
  });
  useEffect(() => clock.set(live, loopMs, holdMs), [clock, live, loopMs, holdMs]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `restartKey` is the trigger, not a value read here.
  useEffect(() => clock.restart(), [clock, restartKey]);
  useEffect(() => () => clock.stop(), [clock]);
  return clock.api;
}

/**
 * A caption drawn by the product's own painter over its positioned parent (a 1080-wide frame scaled to the parent).
 * Mounts after hydration (the painter renders at once on the client when its code is already loaded, which would not
 * match the server HTML) and keeps a broken preset inside its slot.
 */
export function ProductLine({
  presetId,
  words,
  time,
  anchorYPct,
  boost = 1.5,
  stillMs,
  className,
}: {
  presetId: string;
  words: readonly CaptionWord[];
  time: CaptionClock;
  anchorYPct?: number;
  boost?: number;
  stillMs?: number;
  className?: string;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return (
    <span className={className ? `xk-caption ${className}` : "xk-caption"} aria-hidden="true">
      {mounted ? (
        <CaptionGuard resetKey={presetId}>
          <ProductCaptionLazy presetId={presetId} words={[...words]} time={time} anchorYPct={anchorYPct} boost={boost} stillMs={stillMs} />
        </CaptionGuard>
      ) : null}
    </span>
  );
}

/** The style that places a whole source frame so that only `crop` shows in its (overflow-hidden) parent. */
export function cropStyle(crop: Crop): CSSProperties {
  const [x, y, w, h] = crop;
  return {
    position: "absolute",
    left: `${(-x / w) * 100}%`,
    top: `${(-y / h) * 100}%`,
    right: "auto",
    bottom: "auto",
    width: `${100 / w}%`,
    height: `${100 / h}%`,
    objectFit: "fill",
  };
}

/**
 * Real footage: the poster until the video plays, then the video. It loads once `near`, and decodes only while `play`
 * and a page decoder slot is free (`useDecoderSlot`, at most three at once). `onVideo` hands the element to canvases
 * that copy its frames. With `crop`, only that part of the frame shows.
 */
export function Footage({
  src,
  poster,
  alt,
  near,
  play,
  crop,
  focus = "50% 30%",
  sizes = "(max-width: 700px) 90vw, 600px",
  className,
  onVideo,
  onLive,
  children,
}: {
  src: string;
  poster: string;
  alt: string;
  near: boolean;
  play: boolean;
  crop?: Crop;
  /** `object-position` without a crop. */
  focus?: string;
  sizes?: string;
  className?: string;
  onVideo?: (video: HTMLVideoElement | null) => void;
  /** Called with true once frames are showing, false when it stops. */
  onLive?: (live: boolean) => void;
  children?: ReactNode;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const slot = useDecoderSlot(play && near);
  const [shown, setShown] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const node = videoRef.current;
    if (!node) return;
    if (play && slot) node.play().catch(() => setFailed(true));
    else node.pause();
  }, [play, slot]);

  useEffect(() => onLive?.(shown && !failed && play && slot), [onLive, shown, failed, play, slot]);

  const setVideo = useCallback(
    (node: HTMLVideoElement | null) => {
      videoRef.current = node;
      onVideo?.(node);
    },
    [onVideo],
  );

  const placed: CSSProperties = crop ? cropStyle(crop) : { objectPosition: focus };
  return (
    <div className={className ? `xk-foot ${className}` : "xk-foot"}>
      <Still poster={poster} alt={shown && !failed ? "" : alt} sizes={sizes} crop={crop} focus={focus} />
      {near && !failed ? (
        <video
          ref={setVideo}
          className="xk-foot__video"
          style={placed}
          data-shown={shown ? "" : undefined}
          src={src}
          muted
          loop
          playsInline
          preload="metadata"
          aria-label={alt}
          onPlaying={() => setShown(true)}
          onError={() => setFailed(true)}
        />
      ) : null}
      {children}
    </div>
  );
}

/** The poster, whole (cover) or cropped: a crop places the full frame in a span, as `next/image` fill keeps 100% size. */
function Still({ poster, alt, sizes, crop, focus = "50% 30%" }: { poster: string; alt: string; sizes: string; crop?: Crop; focus?: string }) {
  if (!crop) return <Image className="xk-foot__still" src={poster} alt={alt} fill sizes={sizes} style={{ objectPosition: focus }} />;
  return (
    <span className="xk-foot__crop" style={cropStyle(crop)}>
      <Image className="xk-foot__still" src={poster} alt={alt} fill sizes={sizes} style={{ objectFit: "fill" }} />
    </span>
  );
}

/**
 * A second view of a playing `Footage`: the poster (cropped the same way) under a canvas that copies the video's
 * frames as they arrive. No second decoder. `crop` defaults to a centred cover crop of the canvas's own shape.
 */
export function FrameCopy({
  video,
  live,
  poster,
  crop,
  className,
  children,
}: {
  video: HTMLVideoElement | null;
  live: boolean;
  poster: string;
  crop: Crop;
  className?: string;
  children?: ReactNode;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  const [x, y, w, h] = crop;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !video || !live) return;
    let handle = 0;
    let frame = 0;
    let running = true;
    const draw = () => {
      if (video.readyState < 2 || !video.videoWidth) return;
      const width = Math.min(720, Math.round(canvas.clientWidth * Math.min(2, window.devicePixelRatio || 1)));
      const height = Math.round((width * canvas.clientHeight) / Math.max(1, canvas.clientWidth));
      if (width <= 0 || height <= 0) return;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      canvas.getContext("2d")?.drawImage(video, x * vw, y * vh, w * vw, h * vh, 0, 0, width, height);
      setDrawn(true);
    };
    const hasFrameCallback = "requestVideoFrameCallback" in video;
    const loop = () => {
      if (!running) return;
      draw();
      if (hasFrameCallback) handle = video.requestVideoFrameCallback(loop);
      else frame = requestAnimationFrame(loop);
    };
    loop();
    return () => {
      running = false;
      if (hasFrameCallback && handle) video.cancelVideoFrameCallback(handle);
      cancelAnimationFrame(frame);
    };
  }, [video, live, x, y, w, h]);

  return (
    <div className={className ? `xk-foot ${className}` : "xk-foot"}>
      <Still poster={poster} alt="" sizes="(max-width: 700px) 60vw, 420px" crop={crop} />
      <canvas ref={canvasRef} className="xk-foot__canvas" data-shown={drawn && live ? "" : undefined} />
      {children}
    </div>
  );
}

/**
 * A step that advances on its own every `stepMs` while `running`, and waits `holdMs` after someone picks one.
 * `auto` is true while it is advancing on its own (a progress line can show the wait).
 */
export function useAutoStep(count: number, running: boolean, stepMs: number, holdMs = 9000, initial = 0) {
  const [index, setIndex] = useState(initial);
  const [held, setHeld] = useState(false);
  const holdTimer = useRef(0);
  const auto = running && !held;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `index` restarts the wait, so each step gets its full time.
  useEffect(() => {
    if (!auto) return;
    const timer = window.setTimeout(() => setIndex((current) => (current + 1) % count), stepMs);
    return () => window.clearTimeout(timer);
  }, [auto, index, count, stepMs]);

  useEffect(() => () => window.clearTimeout(holdTimer.current), []);

  const pick = useCallback(
    (next: number) => {
      setIndex(next);
      setHeld(true);
      window.clearTimeout(holdTimer.current);
      holdTimer.current = window.setTimeout(() => setHeld(false), holdMs);
    },
    [holdMs],
  );

  return { index, pick, auto };
}

/** Arrow keys, Home and End across a row of tabs or choices; returns the index to move to, or null. */
export function rovingKey(key: string, index: number, count: number, vertical = false): number | null {
  const next = vertical ? "ArrowDown" : "ArrowRight";
  const prev = vertical ? "ArrowUp" : "ArrowLeft";
  if (key === next || (!vertical && key === "ArrowDown") || (vertical && key === "ArrowRight")) return (index + 1) % count;
  if (key === prev || (!vertical && key === "ArrowUp") || (vertical && key === "ArrowLeft")) return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}
