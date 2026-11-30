import type { Piece, PiecePose } from "./scene";

/**
 * How a scene's pieces are painted, as the worker's ASS writer burns them with libass
 * (`apps/media/src/caption-scene-ass.ts`, `sceneEvents`). The export is the product output; the Studio painter
 * reads this plan so its preview is the same picture (motion graphics ticket 11), and
 * `apps/media/src/paint-plan-parity.test.ts` holds the plan to the events the writer emits.
 *
 * - Layers. A piece paints each shadow, then a shape's fill (when it has one) and stroke (when it has one), or a
 *   text piece's one main layer (glyph fill and its outline together), or an image's one picture.
 * - Order. Every layer of every piece is one ASS event on layer `z × 10 + sub` (shadow `min(index, 4)`, fill or
 *   text 5, stroke 6), and libass paints by that number, then in read order (piece order, then layer order). So
 *   at equal z every shadow lies under every fill, and every shape stroke over every fill. An image (sub 7) is
 *   composited by FFmpeg over every vector layer of its graphic; at equal z it lies over every stroke here too, and
 *   the Motion Graphics conformance suite (`imageOverdrawAt`) keeps any later vector layer off it.
 * - Alpha. A shape's shadow is its shadow alpha times the fill's alpha (the stroke's, for a shape with no fill).
 *   A text shadow's glyphs are `shadow.alpha × fillAlpha` and its outline `shadow.alpha`. The piece's opacity
 *   multiplies all of them.
 * - Blur. A layer's sigma is `hypot(track blur, shadow blur)` canvas px, applied after the pose (libass blurs the
 *   rendered bitmap), so scale, shear and perspective never stretch it.
 * - Drawn. A frame draws nothing when the piece's opacity is at most 0.002, a scale is under 1e-4, or a
 *   rectangular clip that is not inverse is empty or reversed (`x2 <= x1` or `y2 <= y1`).
 * - Outline. libass leaves the glyph's own area out of a text outline, so a translucent fill shows what is behind
 *   it, never its own outline.
 */

export type PaintLayerKind = "shadow" | "fill" | "stroke";

export interface PaintLayer {
  readonly kind: PaintLayerKind;
  readonly shadowIndex?: number;
  /** The ASS sub-layer: shadow `min(index, 4)`, fill (or a text's main layer) 5, stroke 6; an image 7. */
  readonly sub: number;
}

/** The layers of a piece, in their order within it. */
export function paintLayers(piece: Piece): PaintLayer[] {
  if (piece.kind === "image") return [{ kind: "fill", sub: 7 }];
  const layers: PaintLayer[] = (piece.shadows ?? []).map((_, index) => ({ kind: "shadow", shadowIndex: index, sub: Math.min(index, 4) }));
  if (piece.kind === "shape") {
    if (piece.fill) layers.push({ kind: "fill", sub: 5 });
    if (piece.stroke) layers.push({ kind: "stroke", sub: 6 });
  } else layers.push({ kind: "fill", sub: 5 });
  return layers;
}

/** A layer's place in the paint order: compare lexicographically, low first. */
export const paintOrderKey = (piece: Piece, pieceIndex: number, layerIndex: number, layer: PaintLayer): readonly [number, number, number] => [piece.z * 10 + layer.sub, pieceIndex, layerIndex];

export function comparePaintOrder(a: readonly number[], b: readonly number[]): number {
  for (let at = 0; at < a.length; at++) if (a[at] !== b[at]) return a[at]! - b[at]!;
  return 0;
}

/** Every layer of `indexes` (positions in `pieces`), in paint order. */
export function paintOrder(pieces: readonly Piece[], indexes: readonly number[]): { pieceIndex: number; layerIndex: number; layer: PaintLayer }[] {
  return indexes
    .flatMap((pieceIndex) => paintLayers(pieces[pieceIndex]!).map((layer, layerIndex) => ({ pieceIndex, layerIndex, layer, key: paintOrderKey(pieces[pieceIndex]!, pieceIndex, layerIndex, layer) })))
    .sort((a, b) => comparePaintOrder(a.key, b.key))
    .map(({ pieceIndex, layerIndex, layer }) => ({ pieceIndex, layerIndex, layer }));
}

/**
 * A layer's alphas at piece opacity 1: its glyph or shape `fill` and its `outline` (a text's stroke; a shape
 * layer drawn as a stroke reports it here too). Null where the layer draws no such part.
 */
export function paintLayerAlphas(piece: Piece, layer: PaintLayer): { fill: number | null; outline: number | null } {
  if (piece.kind === "image") return { fill: 1, outline: null };
  const shadow = layer.kind === "shadow" ? piece.shadows![layer.shadowIndex!]! : null;
  if (piece.kind === "text") {
    const fillAlpha = piece.fillAlpha ?? 1;
    const fill = fillAlpha > 0 ? (shadow ? shadow.alpha * fillAlpha : fillAlpha) : null;
    const outline = piece.stroke ? (shadow ? shadow.alpha : (piece.stroke.alpha ?? 1)) : null;
    return { fill, outline };
  }
  const strokeAlpha = piece.stroke?.alpha ?? 1;
  const fillAlpha = piece.fill?.alpha ?? 1;
  if (layer.kind === "stroke") return { fill: null, outline: strokeAlpha };
  if (layer.kind === "fill") return { fill: fillAlpha, outline: null };
  // A shadow follows the fill, or the stroke of a shape that has no fill.
  return piece.fill ? { fill: shadow!.alpha * fillAlpha, outline: null } : { fill: null, outline: shadow!.alpha * strokeAlpha };
}

/** A shape layer is drawn as a stroke: the stroke itself, or the shadow of a shape with no fill. */
export const paintLayerStrokes = (piece: Piece, layer: PaintLayer): boolean =>
  piece.kind === "shape" && (layer.kind === "stroke" || (layer.kind === "shadow" && !piece.fill && piece.stroke !== undefined));

/** A layer's Gaussian sigma, canvas px, in screen space. */
export const paintLayerBlur = (piece: Piece, layer: PaintLayer, pose: Pick<PiecePose, "blur">): number =>
  Math.hypot(pose.blur, layer.kind === "shadow" ? piece.shadows![layer.shadowIndex!]!.blur : 0);

/** Whether a frame at this pose draws anything. */
export function paintDrawn(pose: PiecePose): boolean {
  if (!pose.visible || pose.o <= 0.002) return false;
  if (Math.abs(pose.sx) < 1e-4 || Math.abs(pose.sy) < 1e-4) return false;
  if (pose.clip && !pose.clip.inverse && (pose.clip.x2 <= pose.clip.x1 || pose.clip.y2 <= pose.clip.y1)) return false;
  return true;
}
