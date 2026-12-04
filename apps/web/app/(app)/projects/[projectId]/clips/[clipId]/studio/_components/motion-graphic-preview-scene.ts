/**
 * One template built as its Graphics panel tile shows it (motion-graphics spec 2.9): as the panel adds it (template
 * defaults, its default duration, from the clip's first frame), measured once its faces have loaded, and timed by the
 * tile rule (`motionGraphicPreviewTimes`). The tile's hover player and the dev-only poster render page
 * (`/prototype/motion-graphics`) both build through here, so what plays on hover and the poster under it agree.
 */

import { type Box, type Measure, memoMeasure } from "@narriflow/caption-scene";
import { type GraphicTemplateSpec, motionGraphicTemplateDurationSec } from "@narriflow/validators";
import { MOTION_GRAPHIC_PREVIEW_FRAME, motionGraphicPreviewTimes } from "@/app/(app)/_shared/motion-graphic-preview-frame";
import { canvasMeasure, type MeasuredScene } from "./caption-scene-painter";
import { frameSignature } from "./motion-graphic-hold";

export interface MotionGraphicPreviewScene {
  readonly built: MeasuredScene;
  /** The graphic's rest box on the preview canvas: the tile crops around it (`motionGraphicPreviewCrop`). */
  readonly box: Box;
  /** The loop the tile plays on hover: from the first frame past the settle point (`motionGraphicPreviewTimes`). */
  readonly clipMs: number;
  /** The still the poster shows. */
  readonly posterMs: number;
  /** False when the graphic never holds still (its poster is its midpoint). */
  readonly settled: boolean;
}

/** Builds `template` for its tile, after loading the faces it draws. Rejects when its program builds nothing. */
export async function buildMotionGraphicPreviewScene(template: GraphicTemplateSpec, programs: Pick<typeof import("@narriflow/motion-graphics"), "buildMotionGraphic">): Promise<MotionGraphicPreviewScene> {
  const durationMs = motionGraphicTemplateDurationSec(template) * 1000;
  // As the panel adds it (`newMotionGraphic`): placed and scaled by the template, every field, font and colour its default.
  const { defaults } = template;
  const graphic = { id: "preview", templateId: template.id, centerX: defaults.centerX, centerY: defaults.centerY, scale: defaults.scale ?? 1, fields: {}, images: {}, fonts: {}, colours: {} };
  const { canvas, fps } = MOTION_GRAPHIC_PREVIEW_FRAME;
  const build = (measure: Measure) => programs.buildMotionGraphic(graphic, { canvas, measure, fromMs: 0, toMs: durationMs, zBase: 0, language: null });
  // Measure once with what has loaded to learn the faces, load them, then build for real.
  const wanted = new Map<string, () => Promise<unknown>>();
  build(canvasMeasure(null, wanted));
  await Promise.all([...wanted.values()].map((load) => load()));
  const measure = memoMeasure(canvasMeasure(null, null));
  const result = build(measure);
  if (!result) throw new Error(`${template.id}: the family program built nothing`);
  const count = Math.floor((durationMs * fps) / 1000);
  const frames = Array.from({ length: count }, (_, frame) => frameSignature(result.pieces, (frame * 1000) / fps));
  const times = motionGraphicPreviewTimes(frames, fps);
  return { built: { scene: { pieces: result.pieces }, measure, language: null }, box: result.box, clipMs: times.clipMs, posterMs: times.posterMs, settled: times.settleMs !== null };
}
