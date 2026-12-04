"use client";

import { useEffect, useMemo, useState } from "react";
import * as programs from "@narriflow/motion-graphics";
import { findMotionGraphicTemplate } from "@narriflow/validators";
import { MOTION_GRAPHIC_PREVIEW_BACKDROP, MOTION_GRAPHIC_PREVIEW_FRAME, motionGraphicPreviewCrop } from "../../(app)/_shared/motion-graphic-preview-frame";
import type { CaptionTimeSource } from "../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/caption-block-painter";
import { CaptionSceneLayers } from "../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/caption-scene-painter";
import { buildMotionGraphicPreviewScene, type MotionGraphicPreviewScene } from "../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/motion-graphic-preview-scene";

/** What the recorder reads and drives. */
interface GraphicControl {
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

/**
 * One template, built as its tile builds it (`buildMotionGraphicPreviewScene`) and painted by the Studio's scene painter
 * over the tile backdrop, cropped around its rest box. Time comes only from `window.__graphic.set(seconds)`.
 */
export function GraphicPreviewFrame({ templateId }: { templateId: string }) {
  const template = findMotionGraphicTemplate(templateId)!;
  const clock = useMemo(manualClock, []);
  const [built, setBuilt] = useState<MotionGraphicPreviewScene | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    buildMotionGraphicPreviewScene(template, programs)
      .then((result) => live && setBuilt(result))
      .catch((cause: unknown) => live && setError(String(cause)));
    return () => {
      live = false;
    };
  }, [template]);

  useEffect(() => {
    if (!built) return;
    window.__graphic = { posterSec: built.posterMs / 1000, settled: built.settled, set: clock.set };
    return () => {
      delete window.__graphic;
    };
  }, [built, clock]);

  if (error) return <pre data-preview-error>{error}</pre>;
  const frame = MOTION_GRAPHIC_PREVIEW_FRAME;
  const crop = built ? motionGraphicPreviewCrop(built.box) : null;
  const scale = crop ? frame.width / crop.width : 1;
  return (
    <div style={{ padding: 0, margin: 0, background: "#000" }}>
      <div data-preview-frame style={{ position: "relative", overflow: "hidden", width: frame.width, height: frame.height, background: MOTION_GRAPHIC_PREVIEW_BACKDROP }}>
        {built && crop ? (
          <div style={{ position: "absolute", left: -crop.x * scale, top: -crop.y * scale }}>
            <CaptionSceneLayers built={built.built} canvas={frame.canvas} scale={scale} timeSource={clock.source} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
