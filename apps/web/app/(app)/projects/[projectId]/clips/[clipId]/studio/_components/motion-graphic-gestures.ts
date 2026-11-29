import type { Box } from "@narriflow/caption-scene";
import type { StudioMotionGraphic } from "@narriflow/validators";
import { MOTION_GRAPHIC_SCALE } from "./motion-graphic-commands";
import type { SnapGuide } from "./snap-guides";
import { dragTextLayer } from "./text-layer-gestures";

/**
 * What the canvas gestures on a Motion Graphic do to it (motion-graphics spec 2.9). The graphic's
 * place is its centre in percent of the canvas; its size is one uniform `scale`, about that centre
 * (programs draw in units of `u` around the centre, so the centre stays put while it grows).
 * A gesture starts from the graphic as it was when the pointer went down.
 */

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * A drag by `dxPct, dyPct` of the canvas: the centre snaps to the same guides as a Text Layer
 * (`snap-guides.ts`) and stays on the canvas, so at least half the graphic stays reachable.
 */
export function dragMotionGraphic(start: Pick<StudioMotionGraphic, "centerX" | "centerY">, dxPct: number, dyPct: number): { centerX: number; centerY: number; guides: SnapGuide[] } {
  const next = dragTextLayer({ positionX: start.centerX, positionY: start.centerY }, dxPct, dyPct);
  return { centerX: next.positionX, centerY: next.positionY, guides: next.guides };
}

/**
 * A corner grip: the scale follows the pointer's distance from the centre (`factor` = now / at the
 * press), held in the schema's range and rounded to hundredths.
 */
export function cornerScaleMotionGraphic(startScale: number, factor: number): number {
  const held = Number.isFinite(factor) && factor > 0 ? factor : 1;
  return clamp(Math.round(startScale * held * 100) / 100, MOTION_GRAPHIC_SCALE.min, MOTION_GRAPHIC_SCALE.max);
}

/** A graphic on the canvas: its window (clip ms, from inclusive, to exclusive). */
export interface MotionGraphicWindowed {
  readonly graphic: Pick<StudioMotionGraphic, "id">;
  readonly window: { readonly fromMs: number; readonly toMs: number };
}

/**
 * The graphics that take the pointer at `ms`, in paint order (where boxes overlap, the later one is
 * drawn on top and takes the press): inside their window, outside every inserted scene (nothing is
 * drawn there), and built (a graphic with no box, such as an unknown template, is not on the canvas).
 */
export function interactiveMotionGraphics<T extends MotionGraphicWindowed>(
  entries: readonly T[],
  boxes: ReadonlyMap<string, Box>,
  ms: number,
  insertedWindows: readonly { readonly fromMs: number; readonly toMs: number }[],
): { entry: T; box: Box }[] {
  if (insertedWindows.some((window) => ms >= window.fromMs && ms < window.toMs)) return [];
  return entries.flatMap((entry) => {
    const box = boxes.get(entry.graphic.id);
    return box && ms >= entry.window.fromMs && ms < entry.window.toMs ? [{ entry, box }] : [];
  });
}
