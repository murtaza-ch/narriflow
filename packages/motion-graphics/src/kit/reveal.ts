import type { Clip, Ease } from "@narriflow/caption-scene";
import type { Beat } from "./motion";

/**
 * Clip reveals that never fade: a fill grows out of one edge of its box and, on the way out,
 * retreats back into that same edge (a column drains into its baseline, a bar back to its start).
 * Opaque pieces revealed this way may overlap each other at any time, which fading pieces may not.
 * For pieces that do not move while they show (the clip is in canvas px).
 */

export type Rect = { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number };

/**
 * `box` grown from its `from` edge over `enter` (reaching `reach`, 0..1 of the box, when given) and,
 * with `exit`, retreating into that edge again. Collapsed, it shows nothing.
 */
export function growClip(box: Rect, from: "bottom" | "left", enter: Beat, exit: Beat | null, ease: Ease = "out"): Clip {
  const end = enter.startMs + enter.durMs;
  if (from === "bottom") {
    return {
      x1: [[enter.startMs, box.x1]],
      y1: [[enter.startMs, box.y2], [end, box.y1, ease], ...(exit ? ([[exit.startMs, box.y1], [exit.startMs + exit.durMs, box.y2, "in"]] as const) : [])],
      x2: [[enter.startMs, box.x2]],
      y2: [[enter.startMs, box.y2]],
    };
  }
  return {
    x1: [[enter.startMs, box.x1]],
    y1: [[enter.startMs, box.y1]],
    x2: [[enter.startMs, box.x1], [end, box.x2, ease], ...(exit ? ([[exit.startMs, box.x2], [exit.startMs + exit.durMs, box.x1, "in"]] as const) : [])],
    y2: [[enter.startMs, box.y2]],
  };
}

/** `box` shown whole until `exit`, then wiped away left to right (pairs with `wipeClip(…, "left", …, exit)`). */
export function exitClip(box: Rect, exit: Beat): Clip {
  return { x1: [[exit.startMs, box.x1], [exit.startMs + exit.durMs, box.x2, "in"]], y1: [[exit.startMs, box.y1]], x2: [[exit.startMs, box.x2]], y2: [[exit.startMs, box.y2]] };
}
