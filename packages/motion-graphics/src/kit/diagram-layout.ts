import type { DiagramRect } from "./diagram";
import type { TextAlign, TextBlock } from "./text";

/**
 * Diagram layout helpers beside `kit/diagram.ts` (wave 9 C): placing a label where it clears the
 * other labels of a plot, and the funnel and chevron outlines.
 *
 * - `overlapArea`, `rectInside`: rect tests in canvas px.
 * - `clearestPlacement`: the first candidate box that stays inside the bounds and clears every
 *   obstacle, or the in-bounds one that overlaps them least.
 * - `chevronPoints`: one block of an interlocking chevron chain.
 * - `physicalAlign`: start/end alignment that survives the right-to-left reflection.
 */

/** The area two rects share (0 when they only touch or lie apart). */
export function overlapArea(a: DiagramRect, b: DiagramRect): number {
  const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
  const h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
  return w > 0 && h > 0 ? w * h : 0;
}

/** `inner` lies inside `outer` (edges may touch). */
export const rectInside = (inner: DiagramRect, outer: DiagramRect): boolean => inner.x1 >= outer.x1 - 1e-6 && inner.y1 >= outer.y1 - 1e-6 && inner.x2 <= outer.x2 + 1e-6 && inner.y2 <= outer.y2 + 1e-6;

/**
 * The index of the first candidate inside `bounds` that overlaps no obstacle; when every in-bounds
 * candidate overlaps something, the one with the least overlap; when none is inside, the first.
 */
export function clearestPlacement(candidates: readonly DiagramRect[], obstacles: readonly DiagramRect[], bounds?: DiagramRect): number {
  let best = -1;
  let bestOverlap = Number.POSITIVE_INFINITY;
  candidates.forEach((candidate, index) => {
    if (bounds && !rectInside(candidate, bounds)) return;
    const overlap = obstacles.reduce((sum, obstacle) => sum + overlapArea(candidate, obstacle), 0);
    if (overlap < bestOverlap - 1e-6) {
      best = index;
      bestOverlap = overlap;
    }
  });
  return best === -1 ? 0 : best;
}

/**
 * One chevron block of a chain reading left to right, from its left edge `x` and top `y`: a body
 * `width` wide and `height` tall whose right side comes to a point `depth` beyond it; with `notch`,
 * its left side is cut in by the same point, so the previous block's point fits it.
 */
export function chevronPoints(x: number, y: number, width: number, height: number, depth: number, notch: boolean): [number, number][] {
  const mid = y + height / 2;
  const points: [number, number][] = [[x, y], [x + width, y], [x + width + depth, mid], [x + width, y + height], [x, y + height]];
  if (notch) points.push([x + depth, mid]);
  return points;
}

/**
 * The `TextAlign` that sets `block` at the physical `side` of its box in a layout drawn left to right
 * and reflected whole for right-to-left text (`centreOnRestBox`): `lineAnchor` reads start and end
 * along the line's own direction, so a right-to-left line swaps them back; the reflection then carries
 * it to the mirrored side with the rest of the layout.
 */
export function physicalAlign(block: Pick<TextBlock, "direction">, side: TextAlign): TextAlign {
  if (side === "center" || block.direction !== "rtl") return side;
  return side === "start" ? "end" : "start";
}
