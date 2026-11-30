"use client";

// Studio painter playback profile (motion graphics ticket 11). Plays the real scene painter on a requestAnimationFrame
// clock over a looping video for `seconds`, records every frame interval, and leaves the result on `window.__perf` for
// `apps/media/scripts/painter-perf.ts` (headless Chrome over CDP) to collect.
import { useEffect, useMemo, useRef, useState } from "react";
import { type SceneCue, captionSceneDemo } from "@narriflow/caption-scene";
import { CAPTION_PRESETS, type CaptionSceneName, findMotionGraphicTemplate, motionGraphicTemplates } from "@narriflow/validators";
import type { CaptionTimeSource } from "../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/caption-block-painter";
import { CaptionSceneFrame, CaptionSceneLayers } from "../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/caption-scene-painter";
import { useMotionGraphicScene } from "../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/motion-graphic-scene";

const CANVAS = { width: 1080, height: 1920 };

declare global {
  interface Window {
    __perf?: { started: boolean; done: boolean; deltas: number[]; memory: { before: number | null; after: number | null }; elements: number };
  }
}

/** A clock driven by animation frames from the moment the scene is ready, looping over `loopSec`. */
function useFrameClock(loopSec: number, running: boolean): CaptionTimeSource {
  const listeners = useRef(new Set<() => void>());
  const start = useRef(0);
  const now = useRef(0);
  useEffect(() => {
    if (!running) return;
    start.current = performance.now();
    let frame = 0;
    const tick = (time: number) => {
      now.current = ((time - start.current) / 1000) % loopSec;
      for (const listener of listeners.current) listener();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [running, loopSec]);
  return useMemo(() => ({ getSnapshot: () => now.current, subscribe: (listener: () => void) => { listeners.current.add(listener); return () => listeners.current.delete(listener); } }), []);
}

/** Records rAF intervals for `seconds` once `ready`, then publishes them. */
function useRecorder(ready: boolean, seconds: number) {
  useEffect(() => {
    if (!ready) return;
    const memory = () => (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null;
    window.__perf = { started: true, done: false, deltas: [], memory: { before: memory(), after: null }, elements: document.querySelectorAll("*").length };
    let last = 0;
    let frame = 0;
    const startedAt = performance.now();
    const tick = (time: number) => {
      if (last) window.__perf!.deltas.push(time - last);
      last = time;
      if (time - startedAt < seconds * 1000) frame = requestAnimationFrame(tick);
      else {
        window.__perf!.memory.after = memory();
        window.__perf!.elements = document.querySelectorAll("*").length;
        window.__perf!.done = true;
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [ready, seconds]);
}

function Stage({ scale, children }: { scale: number; children: React.ReactNode }) {
  return (
    <div style={{ position: "relative", width: CANVAS.width * scale, height: CANVAS.height * scale, overflow: "hidden", background: "#222" }}>
      <video src="/caption-cards/bento.mp4" autoPlay muted loop playsInline style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />
      {children}
    </div>
  );
}

/** A Scene Style's demo script repeated to fill `seconds`. */
export function CaptionPerf({ scene, seconds, scale }: { scene: CaptionSceneName; seconds: number; scale: number }) {
  const named = CAPTION_PRESETS.find((candidate) => candidate.id === scene)!;
  const cues = useMemo(() => {
    const demo = captionSceneDemo(scene);
    const repeats = Math.ceil((seconds * 1000) / demo.duration);
    return Array.from({ length: repeats }, (_, k) => k * demo.duration).flatMap((shift, k) =>
      demo.cues.map((cue): SceneCue => ({ ...cue, index: cue.index + k * demo.cues.length, startMs: cue.startMs + shift, endMs: cue.endMs + shift, words: cue.words.map((word) => ({ ...word, startMs: word.startMs + shift, endMs: word.endMs + shift })) })),
    );
  }, [scene, seconds]);
  const input = useMemo(() => ({ preset: named.preset, cues, canvas: CANVAS, language: cues[0]?.language ?? null }), [named, cues]);
  const [built, setBuilt] = useState(false);
  const clock = useFrameClock(seconds, built);
  useRecorder(built, seconds);
  return (
    <Stage scale={scale}>
      <CaptionSceneFrame input={input} scale={scale} timeSource={clock} onBuilt={() => setBuilt(true)} />
    </Stage>
  );
}

/** Twenty Motion Graphics with soft shadows popping in: one after another (`sequential`) or all overlapping (`overlap`). */
export function GraphicsPerf({ layout, seconds, scale }: { layout: "sequential" | "overlap"; seconds: number; scale: number }) {
  const entries = useMemo(
    () =>
      Array.from({ length: 20 }, (_, index) => {
        const template = motionGraphicTemplates[index % motionGraphicTemplates.length]!;
        const fromMs = layout === "sequential" ? index * 1500 : index * 500;
        const toMs = layout === "sequential" ? fromMs + 4000 : seconds * 1000 - 200;
        const column = index % 4;
        const row = Math.floor(index / 4);
        return {
          key: `g${index}`,
          graphic: {
            id: `g${index}`, templateId: template.id, startSec: fromMs / 1000, endSec: toMs / 1000,
            centerX: layout === "sequential" ? findMotionGraphicTemplate(template.id)!.defaults.centerX : 14 + column * 24,
            centerY: layout === "sequential" ? findMotionGraphicTemplate(template.id)!.defaults.centerY : 12 + row * 19,
            scale: layout === "sequential" ? 1 : 0.4, hideCaptions: false, fields: {}, images: {}, fonts: {}, colours: {},
          },
          window: { fromMs, toMs },
        };
      }),
    [layout, seconds],
  );
  const windows = useMemo(() => [], []);
  const { built } = useMotionGraphicScene(entries, CANVAS, windows);
  const clock = useFrameClock(seconds, built !== null);
  useRecorder(built !== null, seconds);
  return <Stage scale={scale}>{built ? <CaptionSceneLayers built={built.built} canvas={CANVAS} scale={scale} timeSource={clock} /> : null}</Stage>;
}
