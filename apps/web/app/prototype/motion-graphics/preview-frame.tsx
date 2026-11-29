"use client";

import { useEffect, useMemo, useState } from "react";
import { evaluatePiece, memoMeasure, type Box, type Measure, type Piece } from "@narriflow/caption-scene";
import { buildMotionGraphic } from "@narriflow/motion-graphics";
import { findMotionGraphicTemplate, motionGraphicTemplateDurationSec } from "@narriflow/validators";
import { MOTION_GRAPHIC_PREVIEW_BACKDROPS, MOTION_GRAPHIC_PREVIEW_FRAME, motionGraphicPreviewBackground, motionGraphicPreviewCrop, motionGraphicPreviewTimes } from "../../(app)/_shared/motion-graphic-preview-frame";
import type { CaptionTimeSource } from "../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/caption-block-painter";
import { CaptionSceneLayers, canvasMeasure, type MeasuredScene } from "../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/caption-scene-painter";

/** What the recorder reads and drives. */
interface GraphicControl {
  readonly clipSec: number;
  readonly posterSec: number;
  readonly settled: boolean;
  run?: string;
  set(seconds: number): void;
}

declare global {
  interface Window {
    __graphic?: GraphicControl;
  }
}

function manualClock() {
  let now = 0;
  const listeners = new Set<() => void>();
  const source: CaptionTimeSource = {
    getSnapshot: () => now,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    source,
    set(seconds: number) {
      now = seconds;
      for (const listener of listeners) listener();
    },
  };
}

const round = (_key: string, value: unknown) => (typeof value === "number" ? Math.round(value * 100) / 100 : value);

/** What is drawn at `ms`, as a string: every visible piece's pose (empty when nothing is). */
function frameSignature(pieces: readonly Piece[], ms: number): string {
  const drawn: string[] = [];
  for (const piece of pieces) {
    if (ms < piece.fromMs || ms >= piece.toMs) continue;
    const pose = evaluatePiece(piece, ms);
    if (pose.visible && pose.o > 0.002) drawn.push(JSON.stringify([piece.id, pose], round));
  }
  return drawn.join("|");
}

interface Built {
  readonly scene: MeasuredScene;
  readonly box: Box;
  readonly durationMs: number;
}

/**
 * One template, built as the panel adds it (template defaults, its default duration, from the clip's first frame) by its
 * family program, measured once its faces have loaded, and painted by the Studio's scene painter over the category's
 * backdrop, cropped around its rest box. Time comes only from `window.__graphic.set(seconds)`.
 */
export function GraphicPreviewFrame({ templateId }: { templateId: string }) {
  const template = findMotionGraphicTemplate(templateId)!;
  const clock = useMemo(manualClock, []);
  const [built, setBuilt] = useState<Built | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const durationMs = motionGraphicTemplateDurationSec(template) * 1000;
    // As the panel adds it (`newMotionGraphic`): placed and scaled by the template, every field, font and colour its default.
    const { defaults } = template;
    const graphic = { id: "preview", templateId: template.id, centerX: defaults.centerX, centerY: defaults.centerY, scale: defaults.scale ?? 1, fields: {}, images: {}, fonts: {}, colours: {} };
    const { canvas } = MOTION_GRAPHIC_PREVIEW_FRAME;
    const build = (measure: Measure) => buildMotionGraphic(graphic, { canvas, measure, fromMs: 0, toMs: durationMs, zBase: 0, language: null });
    // Measure once with what has loaded to learn the faces, load them, then build for real.
    const wanted = new Map<string, () => Promise<unknown>>();
    build(canvasMeasure(null, wanted));
    void Promise.all([...wanted.values()].map((load) => load()))
      .then(() => {
        if (!live) return;
        const measure = memoMeasure(canvasMeasure(null, null));
        const result = build(measure);
        if (!result) throw new Error(`${templateId}: the family program built nothing`);
        setBuilt({ scene: { scene: { pieces: result.pieces }, measure, language: null }, box: result.box, durationMs });
      })
      .catch((cause: unknown) => setError(String(cause)));
    return () => {
      live = false;
    };
  }, [template, templateId]);

  const times = useMemo(() => {
    if (!built) return null;
    const { fps } = MOTION_GRAPHIC_PREVIEW_FRAME;
    const count = Math.floor((built.durationMs * fps) / 1000);
    const frames = Array.from({ length: count }, (_, frame) => frameSignature(built.scene.scene.pieces, (frame * 1000) / fps));
    return motionGraphicPreviewTimes(frames, fps);
  }, [built]);

  useEffect(() => {
    if (!times) return;
    window.__graphic = { clipSec: times.clipMs / 1000, posterSec: times.posterMs / 1000, settled: times.settleMs !== null, set: clock.set };
    return () => {
      delete window.__graphic;
    };
  }, [times, clock]);

  if (error) return <pre data-preview-error>{error}</pre>;
  const frame = MOTION_GRAPHIC_PREVIEW_FRAME;
  const crop = built ? motionGraphicPreviewCrop(built.box) : null;
  const scale = crop ? frame.width / crop.width : 1;
  return (
    <div style={{ padding: 0, margin: 0, background: "#000" }}>
      <div
        data-preview-frame
        style={{ position: "relative", overflow: "hidden", width: frame.width, height: frame.height, background: motionGraphicPreviewBackground(MOTION_GRAPHIC_PREVIEW_BACKDROPS[template.category]) }}
      >
        {built && crop ? (
          <div style={{ position: "absolute", left: -crop.x * scale, top: -crop.y * scale }}>
            <CaptionSceneLayers built={built.scene} canvas={frame.canvas} scale={scale} timeSource={clock.source} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
