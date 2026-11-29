import { ellipsePath, type Frames, type PathCmd, type Piece, polygonPath } from "@narriflow/caption-scene";
import { reversedPath } from "./marks";

/**
 * Pointer demonstrations: an original vector arrow cursor that glides onto a fixed target, taps it
 * once with a ripple ring, and glides away. It is drawn into the graphic (it never controls the
 * Studio) and only when the hold has room for the whole demonstration.
 */

/** The arrow cursor `size` px tall with its tip at (0, 0), pointing up and to the left. */
export function cursorPath(size: number): PathCmd[] {
  const k = size / 24;
  const points: readonly (readonly [number, number])[] = [[0, 0], [0, 19], [4.6, 14.8], [7.8, 22], [11, 20.6], [7.9, 13.6], [14, 13.6]];
  return polygonPath(points.map(([x, y]) => [x * k, y * k] as const));
}

/** Time the demonstration needs before its tap, and after it, ms. */
export const POINTER_LEAD_MS = 420;
export const POINTER_TAIL_MS = 700;

export interface PointerTapOptions {
  readonly id: string;
  /** z of the ripple; the cursor draws at `z + 1`. */
  readonly z: number;
  /** The point the tip taps, canvas px. */
  readonly target: { readonly x: number; readonly y: number };
  /** Where the tip comes from and goes back to, relative to the target, px. */
  readonly approach: { readonly dx: number; readonly dy: number };
  readonly tapMs: number;
  /** Cursor height, px. */
  readonly size: number;
  readonly fill: string;
  readonly outline: string;
  readonly rippleColour: string;
  /** Outer radius of the ripple at its widest, px. */
  readonly rippleRadius: number;
}

/**
 * The cursor and its ripple. The cursor arrives `POINTER_LEAD_MS` before the tap and is gone
 * `POINTER_TAIL_MS` after it; the ripple is fully faded before the cursor starts to fade, so the
 * two are never translucent together.
 */
export function pointerTap(options: PointerTapOptions): Piece[] {
  const { target, approach, tapMs, size } = options;
  const arriveMs = tapMs - 60;
  const enterMs = tapMs - POINTER_LEAD_MS;
  const rippleEnd = tapMs + 380;
  const leaveMs = rippleEnd + 20;
  const goneMs = tapMs + POINTER_TAIL_MS;
  const glide = (from: number, to: number): Frames => [[enterMs, from], [arriveMs, to, "outQuint"], [leaveMs, to], [goneMs, from + (to - from) * 0.45, "in"]];
  const press: Frames = [[tapMs - 20, 1], [tapMs + 60, 0.84, "out"], [tapMs + 220, 1, "outBack"]];
  const ringWidth = options.rippleRadius * 0.16;
  return [
    {
      id: `${options.id}:ripple`,
      kind: "shape",
      z: options.z,
      fromMs: tapMs,
      toMs: rippleEnd,
      track: {
        x: [[tapMs, target.x]],
        y: [[tapMs, target.y]],
        sx: [[tapMs, 0.35], [rippleEnd, 1, "outQuint"]],
        sy: [[tapMs, 0.35], [rippleEnd, 1, "outQuint"]],
        o: [[tapMs, 0.7], [rippleEnd, 0, "in"]],
      },
      path: [...ellipsePath(0, 0, options.rippleRadius), ...reversedPath(ellipsePath(0, 0, options.rippleRadius - ringWidth))],
      fill: { colour: options.rippleColour },
    },
    {
      id: `${options.id}:cursor`,
      kind: "shape",
      z: options.z + 1,
      fromMs: enterMs,
      toMs: goneMs,
      track: {
        x: glide(target.x + approach.dx, target.x),
        y: glide(target.y + approach.dy, target.y),
        sx: press,
        sy: press,
        o: [[enterMs, 0], [enterMs + 140, 1], [leaveMs, 1], [goneMs, 0]],
      },
      path: cursorPath(size),
      fill: { colour: options.fill },
      stroke: { widthPx: size * 0.07, colour: options.outline },
    },
  ];
}
