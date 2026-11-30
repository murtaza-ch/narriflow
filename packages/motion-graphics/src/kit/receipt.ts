import type { PathCmd } from "@narriflow/caption-scene";

/**
 * Receipt edges: a paper slip with rounded top corners and a torn, zig-zag bottom edge, as ONE closed
 * outline (so a fading receipt is one piece and the stacking rule's cover test sees its true boundary).
 */

const K = 0.5523;

/**
 * A receipt `width` × `height` centred on (0, 0): rounded top corners of `radius`, straight sides, and
 * a bottom edge of whole teeth about `tooth` px wide whose tips touch `y = height / 2` and whose
 * notches sit `depth` px above it.
 */
export function receiptPath(width: number, height: number, radius: number, tooth: number, depth: number): PathCmd[] {
  const w = width / 2;
  const h = height / 2;
  const r = Math.max(0, Math.min(radius, w, h - depth));
  const count = Math.max(2, Math.round(width / Math.max(1, tooth)));
  const step = width / count;
  const path: PathCmd[] = [
    ["M", -w + r, -h],
    ["L", w - r, -h],
    ["C", w - r + r * K, -h, w, -h + r - r * K, w, -h + r],
    ["L", w, h - depth],
  ];
  for (let index = 1; index <= count; index++) {
    path.push(["L", w - (index - 0.5) * step, h], ["L", w - index * step, h - depth]);
  }
  path.push(["L", -w, -h + r], ["C", -w, -h + r - r * K, -w + r - r * K, -h, -w + r, -h], ["Z"]);
  return path;
}

/**
 * The angled corner of a card's top-right: a right triangle with legs `size` px along the top and the
 * right edge of a `width` × `height` card centred on (0, 0), its outer corner following the card's
 * `radius` so it never pokes past the card's outline.
 */
export function cornerFlagPath(width: number, height: number, radius: number, size: number): PathCmd[] {
  const w = width / 2;
  const h = height / 2;
  const r = Math.max(0, Math.min(radius, size * 0.6, w, h));
  return [
    ["M", w - size, -h],
    ["L", w - r, -h],
    ["C", w - r + r * K, -h, w, -h + r - r * K, w, -h + r],
    ["L", w, -h + size],
    ["Z"],
  ];
}
