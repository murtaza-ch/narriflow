"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type Box, type SceneCue, sceneBoundsOver, sceneCuesFromLayers } from "@narriflow/caption-scene";
import type { CompositionCaptionVisualLayer } from "@narriflow/composition-plan";
import {
  type CaptionBlockCueInput,
  CaptionBlockWords,
  type CaptionTimeSource,
  facesLoaded,
  loadCaptionBlockLayout,
  loadFaces,
  useCaptionBlockPaint,
  wordFace,
} from "../../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/caption-block-painter";
import { captionActiveWordIndex, captionCueWordsAt, captionLayerAt } from "../../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/caption-cue-at";
import { CaptionSceneLayers, useCaptionScene } from "../../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/caption-scene-painter";
import { CaptionCue } from "../../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/caption-style-engine";
import type { PlannedCaption } from "./plan";

/**
 * The product's three caption painters over a planned phrase, each drawing into a box of the canvas's size at
 * `scale` with canvas (0, 0) at its top-left: the Scene Style painter, the Caption Block painter and the classic
 * caption engine, fed the plan's layers the way the Studio overlays feed them.
 */
export interface PainterProps {
  planned: PlannedCaption;
  /** Display px per canvas px. */
  scale: number;
  timeSource: CaptionTimeSource;
  /** Paused or reduced motion: classic and Dynamic words settle without entrances. */
  still: boolean;
  /** The box (canvas px) the phrase draws over all of its cues: what "line" fit centres and scales. */
  onBox: (box: Box) => void;
  /** The first drawing for the current plan is ready (faces loaded, scene or layout built). */
  onDrawn: () => void;
}

export function CaptionPainter(props: PainterProps) {
  if (props.planned.kind === "scene") return <ScenePainter {...props} />;
  if (props.planned.kind === "block") return <BlockPainter {...props} />;
  return <ClassicPainter {...props} />;
}

const subscribeNothing = () => () => undefined;

/** The plan layer index on screen at the clock's time, re-read only when it changes. */
function useActiveIndex(layers: readonly CompositionCaptionVisualLayer[], timeSource: CaptionTimeSource): number {
  return useSyncExternalStore(
    timeSource.subscribe,
    () => {
      const layer = captionLayerAt(layers, timeSource.getSnapshot());
      return layer ? layers.indexOf(layer) : -1;
    },
    () => -1,
  );
}

/** When each cue shows every word: its last word's last spoken instant (as the preset cards fit their scenes). */
const fitTimes = (cues: readonly SceneCue[]): number[] =>
  cues.flatMap((cue) => {
    const last = cue.words.at(-1);
    return last ? [Math.max(last.startMs, last.endMs - 1)] : [];
  });

function ScenePainter({ planned, scale, timeSource, onBox, onDrawn }: PainterProps) {
  const input = useMemo(() => {
    const first = planned.layers[0]!;
    return { preset: first.preset, cues: sceneCuesFromLayers(planned.layers), canvas: planned.canvas, anchor: first.anchor, language: first.language };
  }, [planned]);
  const built = useCaptionScene(input);
  const report = useRef({ onBox, onDrawn });
  report.current = { onBox, onDrawn };
  useEffect(() => {
    if (!built) return;
    const box = sceneBoundsOver(built.scene.pieces, fitTimes(built.input?.cues ?? input.cues), built.measure);
    if (box) report.current.onBox(box);
    report.current.onDrawn();
  }, [built, input]);
  if (!built) return null;
  return <CaptionSceneLayers built={built} canvas={built.input?.canvas ?? planned.canvas} scale={scale} timeSource={timeSource} />;
}

function BlockPainter({ planned, scale, timeSource, still, onBox, onDrawn }: PainterProps) {
  const report = useRef({ onBox, onDrawn });
  report.current = { onBox, onDrawn };
  // Every cue laid out up front (this also loads the faces): the union is the phrase's box, and the first cue paints at once.
  useEffect(() => {
    let live = true;
    void Promise.all(planned.layers.map((layer) => (layer.block ? loadCaptionBlockLayout(layer as CaptionBlockCueInput, planned.canvas) : null))).then((layouts) => {
      if (!live) return;
      let box: Box | null = null;
      for (const layout of layouts) {
        if (!layout) continue;
        const { x, y, width, height } = layout.bounds;
        box = box
          ? { x1: Math.min(box.x1, x), y1: Math.min(box.y1, y), x2: Math.max(box.x2, x + width), y2: Math.max(box.y2, y + height) }
          : { x1: x, y1: y, x2: x + width, y2: y + height };
      }
      if (box) report.current.onBox(box);
      report.current.onDrawn();
    });
    return () => {
      live = false;
    };
  }, [planned]);
  const index = useActiveIndex(planned.layers, timeSource);
  const layer = index >= 0 ? planned.layers[index]! : null;
  const paint = useCaptionBlockPaint(layer?.block ? (layer as CaptionBlockCueInput) : null, planned.canvas);
  if (!paint) return null;
  const bounds = paint.layout.bounds;
  return (
    <div style={{ position: "absolute", left: bounds.x * scale, top: bounds.y * scale, width: bounds.width * scale, height: bounds.height * scale }}>
      <CaptionBlockWords paint={paint} scale={scale} origin={{ x: bounds.x, y: bounds.y }} timeSource={timeSource} reducedMotion={still} />
    </div>
  );
}

function ClassicPainter({ planned, scale, timeSource, still, onBox, onDrawn }: PainterProps) {
  const { preset, layers, canvas } = planned;
  const language = layers[0]!.language;
  // The classic engine draws in the preset's face through its CSS variable; it waits for that face so the line never
  // swaps from a fallback, and so "line" fit measures the real face.
  const text = useMemo(() => layers.flatMap((layer) => layer.words.map((word) => word.text)).join(" "), [layers]);
  const fontKey = `${preset.fontName}\0${text}`;
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const client = useSyncExternalStore(subscribeNothing, () => true, () => false);
  useEffect(() => {
    const face = wordFace("text", preset.fontName, null, language);
    if (!face || facesLoaded(text, face, language)) {
      setLoadedKey(fontKey);
      return;
    }
    let live = true;
    void loadFaces(text, face, language)
      .catch(() => undefined)
      .then(() => {
        if (live) setLoadedKey(fontKey);
      });
    return () => {
      live = false;
    };
  }, [fontKey, preset.fontName, text, language]);
  const ready = client && loadedKey === fontKey;
  const report = useRef({ onBox, onDrawn });
  report.current = { onBox, onDrawn };
  useEffect(() => {
    if (ready) report.current.onDrawn();
  }, [ready]);

  // Which cue and which word are active: a re-render only when either changes, as the classic engine is driven.
  const state = useSyncExternalStore(
    timeSource.subscribe,
    () => {
      const t = timeSource.getSnapshot();
      const layer = captionLayerAt(layers, t);
      return layer ? `${layers.indexOf(layer)}:${captionActiveWordIndex(layer, t)}` : "";
    },
    () => "",
  );
  // The widest and tallest line seen for this plan, centred on the anchor (canvas px).
  const box = useRef<{ planned: PlannedCaption; width: number; height: number } | null>(null);
  if (!ready || state === "") return null;
  const layer = layers[Number(state.split(":")[0])]!;
  const cx = (layer.anchor.xPct / 100) * canvas.width;
  const cy = (layer.anchor.yPct / 100) * canvas.height;
  const onLineSize = (width: number, height: number) => {
    const prior = box.current?.planned === planned ? box.current : { planned, width: 0, height: 0 };
    const next = { planned, width: Math.max(prior.width, width / scale), height: Math.max(prior.height, height / scale) };
    if (box.current?.planned === planned && Math.abs(next.width - prior.width) < 0.5 && Math.abs(next.height - prior.height) < 0.5) return;
    box.current = next;
    report.current.onBox({ x1: cx - next.width / 2, y1: cy - next.height / 2, x2: cx + next.width / 2, y2: cy + next.height / 2 });
  };
  return (
    <div style={{ position: "absolute", left: 0, top: 0, width: canvas.width * scale, height: canvas.height * scale }}>
      <div
        style={{
          position: "absolute",
          left: `${layer.anchor.xPct}%`,
          top: `${layer.anchor.yPct}%`,
          transform: "translate(-50%, -50%)",
          width: "max-content",
          display: "flex",
          justifyContent: "center",
        }}
      >
        <CaptionCue
          preset={layer.preset}
          words={captionCueWordsAt(layer, timeSource.getSnapshot())}
          scale={scale}
          frameWidth={canvas.width * scale}
          cueKey={layer.id}
          lookIndex={layer.lookIndex}
          reducedMotion={still}
          preformatted
          language={layer.language}
          onLineSize={onLineSize}
        />
      </div>
    </div>
  );
}
