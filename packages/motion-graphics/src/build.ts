import { type Measure, memoMeasure, type Piece } from "@narriflow/caption-scene";
import { resolveMotionGraphic, type StudioMotionGraphic } from "@narriflow/validators";
import type { GraphicBuildResult, ImageSlotSource } from "./contract";
import { imageSlotOf, markImageSlot } from "./kit/avatar";
import { motionGraphicProgram } from "./registry";

/**
 * `z` values one graphic may use. Graphic `i` of a target draws in `[i × BAND, (i + 1) × BAND)`, so a
 * later graphic covers an earlier one entirely, in document order.
 */
export const MOTION_GRAPHIC_Z_BAND = 32;

export interface MotionGraphicBuildContext {
  readonly canvas: { readonly width: number; readonly height: number };
  readonly measure: Measure;
  /** The graphic's window, clip ms: from inclusive, to exclusive. */
  readonly fromMs: number;
  readonly toMs: number;
  /** First z of the graphic's band: its index in the target × `MOTION_GRAPHIC_Z_BAND`. */
  readonly zBase: number;
  /** Image sources by slot, in place of the stored references (a renderer's loaded images). */
  readonly images?: Readonly<Record<string, ImageSlotSource | null>>;
  readonly language?: string | null;
}

export type MotionGraphicBuildInput = Pick<StudioMotionGraphic, "id" | "templateId" | "centerX" | "centerY" | "scale" | "fields" | "images" | "fonts" | "colours">;

/**
 * The pieces and rest box of one placed graphic: its template resolved (`resolveMotionGraphic`), one
 * design unit `u = min(width, height) / 1080 × scale`, its centre in canvas px, then its family's
 * program. Ids are prefixed `mg:<graphicId>:` and z lifted into the graphic's band. Null when the
 * template is not in the catalogue (or has no program) or the window is empty.
 */
export function buildMotionGraphic(graphic: MotionGraphicBuildInput, ctx: MotionGraphicBuildContext): GraphicBuildResult | null {
  const resolved = resolveMotionGraphic(graphic);
  const program = resolved && motionGraphicProgram(resolved.family.id);
  if (!resolved || !program || !(ctx.toMs > ctx.fromMs)) return null;
  const { width, height } = ctx.canvas;
  const images: Record<string, ImageSlotSource | null> = { ...resolved.images };
  for (const key of Object.keys(images)) if (ctx.images && Object.hasOwn(ctx.images, key)) images[key] = ctx.images[key] ?? null;
  const result = program.build({
    canvas: ctx.canvas,
    centerPx: { x: (graphic.centerX / 100) * width, y: (graphic.centerY / 100) * height },
    u: (Math.min(width, height) / 1080) * graphic.scale,
    fromMs: ctx.fromMs,
    toMs: ctx.toMs,
    variant: resolved.template.variant,
    fields: resolved.fields,
    fonts: resolved.fonts,
    colours: resolved.colours,
    images,
    measure: memoMeasure(ctx.measure),
    language: ctx.language ?? null,
  });
  const prefix = `mg:${graphic.id}:`;
  const pieces: Piece[] = result.pieces.map((piece) => {
    const lifted = { ...piece, id: `${prefix}${piece.id}`, z: ctx.zBase + piece.z };
    const slot = imageSlotOf(piece);
    return slot === null ? lifted : markImageSlot([lifted], slot)[0]!;
  });
  return { pieces, box: result.box };
}
