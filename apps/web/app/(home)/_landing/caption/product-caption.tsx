"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Box } from "@narriflow/caption-scene";
import {
  type CaptionTimeSource,
  staticTimeSource,
} from "../../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/caption-block-painter";
import { useReducedMotion } from "../demo/hooks";
import { usePageMotion } from "../demo/page-motion";
import { createLoopClock, createManualClock, deferred } from "./clock";
import { CaptionPainter } from "./painters";
import { type Canvas, planProductCaption, plannedStillSec } from "./plan";
import type { CaptionWord, ProductCaptionProps } from "./types";

export type { CaptionClock, CaptionWord, ProductCaptionProps } from "./types";

/** "line" fit lays the phrase out in a 9:16 export frame, then scales what it draws to the slot. */
const LINE_CANVAS: Canvas = { width: 1080, height: 1920 };
const DEFAULT_TAIL_MS = 1500;

const even = (value: number) => Math.max(2, 2 * Math.round(value / 2));

/**
 * Narriflow's own caption painters over any footage: the phrase goes through the composition plan (the export's cue
 * model) and is drawn by the Studio's Scene Style, Caption Block or classic painter for `presetId`. See `types.ts` for
 * the props. Paused (page control) or reduced motion shows the preset's settled still. Decorative: the caller provides
 * the text for assistive technology.
 */
export function ProductCaption({
  presetId,
  words,
  loopMs,
  time,
  playing = true,
  anchorYPct,
  fit = "frame",
  boost = 1,
  stillMs,
  className,
  onReady,
}: ProductCaptionProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    const resize = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setSize((prior) => (prior.width === rect.width && prior.height === rect.height ? prior : { width: rect.width, height: rect.height }));
    });
    const visibility = new IntersectionObserver((entries) => setInView(entries[0]?.isIntersecting ?? true), { rootMargin: "200px" });
    resize.observe(element);
    visibility.observe(element);
    return () => {
      resize.disconnect();
      visibility.disconnect();
    };
  }, []);

  const reduced = useReducedMotion();
  const { paused } = usePageMotion();
  const still = reduced || paused;

  // The phrase by content, so a caller passing a fresh array each render does not replan.
  const wordsKey = words.map((word) => `${word.text}\u0001${word.startMs}\u0001${word.endMs}`).join("\u0002");
  const wordsRef = useRef<CaptionWord[]>(words);
  wordsRef.current = words;
  const phraseEndMs = words.reduce((end, word) => Math.max(end, word.endMs), 0);

  // Own clock: one per mount, never restarted by a preset switch.
  const [own] = useState(() => createLoopClock(loopMs ?? phraseEndMs + DEFAULT_TAIL_MS));
  useEffect(() => own.setLoop(loopMs ?? phraseEndMs + DEFAULT_TAIL_MS), [own, loopMs, phraseEndMs]);
  useEffect(() => {
    own.setRunning(time === undefined && playing && !still && inView);
  }, [own, time, playing, still, inView]);
  useEffect(() => () => own.setRunning(false), [own]);

  const [manual] = useState(createManualClock);
  useLayoutEffect(() => {
    if (typeof time === "number") manual.set(time / 1000);
  }, [manual, time]);
  // A caller's clock may tick from its own effects (a demo seeking as it mounts): those ticks reach the painter after the commit.
  const external = useMemo<CaptionTimeSource | null>(
    () =>
      time !== undefined && typeof time === "object"
        ? {
            getSnapshot: () => time.get() / 1000,
            subscribe: (listener) => {
              let live = true;
              const stop = time.subscribe(deferred(() => live && listener()));
              return () => {
                live = false;
                stop();
              };
            },
          }
        : null,
    [time],
  );

  const canvas = useMemo<Canvas | null>(() => {
    if (fit === "line") return LINE_CANVAS;
    if (size.width <= 0 || size.height <= 0) return null;
    const width = 1080 / Math.max(0.25, boost);
    return { width: even(width), height: even((width * size.height) / size.width) };
  }, [fit, size.width, size.height, boost]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the words are read by content (`wordsKey`).
  const planned = useMemo(
    () => (canvas ? planProductCaption(presetId, wordsRef.current, canvas, anchorYPct) : null),
    [presetId, wordsKey, canvas, anchorYPct],
  );
  const stillSec = stillMs !== undefined ? stillMs / 1000 : planned ? plannedStillSec(planned) : 0;
  const stillSource = useMemo(() => staticTimeSource(stillSec), [stillSec]);
  const timeSource: CaptionTimeSource = still ? stillSource : (external ?? (typeof time === "number" ? manual : own));

  // The drawn box (canvas px): "line" fit scales it to the slot. A preset switch keeps the last box until the new one lands.
  const [box, setBox] = useState<Box | null>(null);
  const onBox = useCallback((next: Box) => {
    setBox((prior) =>
      prior && Math.abs(prior.x1 - next.x1) < 0.5 && Math.abs(prior.y1 - next.y1) < 0.5 && Math.abs(prior.x2 - next.x2) < 0.5 && Math.abs(prior.y2 - next.y2) < 0.5
        ? prior
        : next,
    );
  }, []);
  const [drawn, setDrawn] = useState(false);
  const onDrawn = useCallback(() => setDrawn(true), []);
  const ready = drawn && (fit === "frame" || box !== null);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const announced = useRef(false);
  useEffect(() => {
    if (!ready || announced.current) return;
    announced.current = true;
    onReadyRef.current?.();
  }, [ready]);

  let scale = 0;
  let transform: string | undefined;
  if (planned && size.width > 0 && size.height > 0) {
    if (fit === "frame") scale = size.width / planned.canvas.width;
    else if (box && box.x2 > box.x1 && box.y2 > box.y1) {
      scale = Math.min(size.height / (box.y2 - box.y1), size.width / (box.x2 - box.x1));
      const cx = ((box.x1 + box.x2) / 2) * scale;
      const cy = ((box.y1 + box.y2) / 2) * scale;
      transform = `translate(${size.width / 2 - cx}px, ${size.height / 2 - cy}px)`;
    } else scale = size.height / 400;
  }

  return (
    <div
      ref={rootRef}
      className={className}
      aria-hidden="true"
      data-product-caption={presetId}
      data-ready={ready ? "" : undefined}
      style={{
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
        // "line": the painter's layer is a whole 9:16 canvas around the slot; clip it so it never widens the page, with a
        // margin so a word's entrance can overshoot the slot.
        overflow: fit === "frame" ? "hidden" : "clip",
        overflowClipMargin: fit === "frame" ? undefined : `${Math.round(size.height * 0.6)}px`,
      }}
    >
      {planned && scale > 0 ? (
        <div style={{ position: "absolute", left: 0, top: 0, transform, visibility: ready ? "visible" : "hidden" }}>
          <CaptionPainter planned={planned} scale={scale} timeSource={timeSource} still={still} onBox={onBox} onDrawn={onDrawn} />
        </div>
      ) : null}
    </div>
  );
}
