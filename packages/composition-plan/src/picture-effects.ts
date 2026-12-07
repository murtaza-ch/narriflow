import type { AnimationType, TransitionType } from "@narriflow/validators";

/**
 * Picture effects: one definition per Transition and Animation, shared by the
 * Studio preview (`evaluatePictureEffect`) and the FFmpeg adapter
 * (`printFfmpegExpression`), so there is exactly one easing implementation.
 *
 * Every effect is single-stream: a pose on the footage picture (tiles,
 * background, B-roll, inserted scene) plus covers. Scale never drops below 1.
 * Pose values are fractions of the canvas. Zoom and stretch scale about
 * `PICTURE_EFFECT_ANCHOR`; a translation is applied after scaling.
 *
 * A Transition runs on a window centred on the cut: p = 0.5 is the cut
 * (`cutAt`). For p < cutAt the outgoing picture is on screen, for p >= cutAt
 * the incoming one. An Animation runs over its block, p = 0..1.
 */

// ---------------------------------------------------------------------------
// Constants (measured in .scratch/opus-transitions/opus-effect-frames.md,
// settled in decisions.md D3). Tune here only.
// ---------------------------------------------------------------------------

export const PICTURE_EFFECT_ANCHOR = { x: 0.5, y: 0.4 } as const;

export const PICTURE_EFFECT_CONSTANTS = {
  /** Cut position inside a transition window. */
  cutAt: 0.5,
  flash: { peakAlpha: 1, blackColor: "#000000", whiteColor: "#FFFFFF" },
  light: { color: "#FFE6BF", peakAlpha: 0.85 },
  /** Share of the canvas the outgoing (then incoming) picture is off screen at the cut. */
  slide: { offFraction: 0.92 },
  pushIn: { scale: 1.65 },
  stretch: { scaleX: 2.1 },
  wink: { color: "#000000", peakClose: 1 },
  /** Gaussian sigma as a fraction of canvas width (15 px at 479 px). */
  blur: { sigmaFraction: 0.031 },
  crossFade: { color: "#000000", peakAlpha: 0.95 },
  zoom: { scale: 1.5 },
  crossZoom: { scale: 1.43, blurFraction: 0.008 },
  punchIn: { scale: 1.13, rampSec: 0.1 },
  /** The push rises linearly to `scale` at `riseEnd`, then eases back to 1. */
  slowPush: { scale: 1.12, riseEnd: 0.85 },
} as const;

// ---------------------------------------------------------------------------
// Expression trees over progress p
// ---------------------------------------------------------------------------

export type PictureEffectExpr =
  | { readonly op: "const"; readonly value: number }
  | { readonly op: "p" }
  | { readonly op: "pi" }
  | { readonly op: "add" | "sub" | "mul" | "div" | "min" | "max" | "pow"; readonly a: PictureEffectExpr; readonly b: PictureEffectExpr }
  | { readonly op: "abs" | "cos"; readonly a: PictureEffectExpr }
  | { readonly op: "ifLess"; readonly a: PictureEffectExpr; readonly b: PictureEffectExpr; readonly whenLess: PictureEffectExpr; readonly otherwise: PictureEffectExpr }
  | { readonly op: "clamp"; readonly a: PictureEffectExpr; readonly lo: PictureEffectExpr; readonly hi: PictureEffectExpr };

type E = PictureEffectExpr | number;
const e = (value: E): PictureEffectExpr => (typeof value === "number" ? { op: "const", value } : value);

const P: PictureEffectExpr = { op: "p" };
const PI: PictureEffectExpr = { op: "pi" };
const add = (a: E, b: E): PictureEffectExpr => ({ op: "add", a: e(a), b: e(b) });
const sub = (a: E, b: E): PictureEffectExpr => ({ op: "sub", a: e(a), b: e(b) });
const mul = (a: E, b: E): PictureEffectExpr => ({ op: "mul", a: e(a), b: e(b) });
const div = (a: E, b: E): PictureEffectExpr => ({ op: "div", a: e(a), b: e(b) });
const min = (a: E, b: E): PictureEffectExpr => ({ op: "min", a: e(a), b: e(b) });
const abs = (a: E): PictureEffectExpr => ({ op: "abs", a: e(a) });
const cos = (a: E): PictureEffectExpr => ({ op: "cos", a: e(a) });
const ifLess = (a: E, b: E, whenLess: E, otherwise: E): PictureEffectExpr => ({
  op: "ifLess",
  a: e(a),
  b: e(b),
  whenLess: e(whenLess),
  otherwise: e(otherwise),
});
const clamp = (a: E, lo: E, hi: E): PictureEffectExpr => ({ op: "clamp", a: e(a), lo: e(lo), hi: e(hi) });

/** Distance from either end of the window: 0 at p=0 and p=1, 1 at the centre. */
const tri: PictureEffectExpr = sub(1, abs(sub(mul(2, P), 1)));
/** Cosine ease of x in 0..1: 0.5 - 0.5 cos(pi x). */
const smooth = (x: E): PictureEffectExpr => sub(0.5, mul(0.5, cos(mul(PI, x))));
/** Accelerates into the cut and settles after it: 0 at the ends, 1 at the cut. */
const lift: PictureEffectExpr = sub(1, cos(mul(div(PI, 2), tri)));

// ---------------------------------------------------------------------------
// Definitions
// ---------------------------------------------------------------------------

export type PictureEffectType = TransitionType | AnimationType;
export type PictureEffectCoverLayer = "above-footage" | "frame-top";

export type PictureEffectCover =
  | { readonly kind: "color"; readonly color: string; readonly alpha: PictureEffectExpr; readonly layer: PictureEffectCoverLayer }
  /** Bars close from top and bottom; closeFraction 1 means they meet. */
  | { readonly kind: "bars"; readonly color: string; readonly closeFraction: PictureEffectExpr; readonly layer: PictureEffectCoverLayer };

export interface PictureEffectPose {
  readonly scaleX: PictureEffectExpr;
  readonly scaleY: PictureEffectExpr;
  readonly translateX: PictureEffectExpr;
  readonly translateY: PictureEffectExpr;
  /** Gaussian sigma as a fraction of canvas width. */
  readonly blurFraction: PictureEffectExpr;
}

export interface PictureEffectEdgeFill {
  readonly mode: "mirror";
  readonly axis: "x" | "y";
}

export interface PictureEffectTrees {
  readonly pose: PictureEffectPose;
  readonly covers: readonly PictureEffectCover[];
  readonly edgeFill?: PictureEffectEdgeFill;
}

export interface PictureEffectDefinition {
  readonly type: PictureEffectType;
  readonly kind: "transition" | "animation";
  /** Transitions only: the cut inside the window. */
  readonly cutAt?: number;
  readonly anchor: typeof PICTURE_EFFECT_ANCHOR;
  /** Trees for a window of `durationSec` (only Punch in depends on it). */
  readonly trees: (durationSec: number) => PictureEffectTrees;
}

const REST_POSE: PictureEffectPose = {
  scaleX: e(1),
  scaleY: e(1),
  translateX: e(0),
  translateY: e(0),
  blurFraction: e(0),
};
const withPose = (pose: Partial<PictureEffectPose>): PictureEffectPose => ({ ...REST_POSE, ...pose });

const {
  flash, light, slide, pushIn, stretch, wink, blur, crossFade, zoom, crossZoom, punchIn, slowPush,
} = PICTURE_EFFECT_CONSTANTS;

const transition = (
  type: TransitionType,
  trees: PictureEffectTrees,
): PictureEffectDefinition => ({
  type,
  kind: "transition",
  cutAt: PICTURE_EFFECT_CONSTANTS.cutAt,
  anchor: PICTURE_EFFECT_ANCHOR,
  trees: () => trees,
});

const animation = (
  type: AnimationType,
  trees: PictureEffectTrees | ((durationSec: number) => PictureEffectTrees),
): PictureEffectDefinition => ({
  type,
  kind: "animation",
  anchor: PICTURE_EFFECT_ANCHOR,
  trees: typeof trees === "function" ? trees : () => trees,
});

const flashCover = (color: string, peakAlpha: number): PictureEffectCover => ({
  kind: "color",
  color,
  alpha: mul(peakAlpha, tri),
  layer: "above-footage",
});

/** Outgoing picture leaves toward `sign`, the incoming one enters from the opposite side. */
const slideTrees = (axis: "x" | "y", sign: 1 | -1): PictureEffectTrees => {
  const travel = mul(sign * slide.offFraction, lift);
  const outgoingIncoming = ifLess(P, PICTURE_EFFECT_CONSTANTS.cutAt, travel, mul(-1, travel));
  return {
    pose: withPose(axis === "x" ? { translateX: outgoingIncoming } : { translateY: outgoingIncoming }),
    covers: [],
    edgeFill: { mode: "mirror", axis },
  };
};

const zoomPose = (scale: PictureEffectExpr): PictureEffectPose => withPose({ scaleX: scale, scaleY: scale });

const DEFINITIONS: readonly PictureEffectDefinition[] = [
  transition("flash-black", { pose: REST_POSE, covers: [flashCover(flash.blackColor, flash.peakAlpha)] }),
  transition("flash-white", { pose: REST_POSE, covers: [flashCover(flash.whiteColor, flash.peakAlpha)] }),
  transition("slide-left", slideTrees("x", -1)),
  transition("slide-right", slideTrees("x", 1)),
  transition("slide-up", slideTrees("y", -1)),
  transition("slide-down", slideTrees("y", 1)),
  transition("push-in", { pose: zoomPose(add(1, mul(pushIn.scale - 1, lift))), covers: [] }),
  transition("stretch", { pose: withPose({ scaleX: add(1, mul(stretch.scaleX - 1, lift)) }), covers: [] }),
  transition("wink", {
    pose: REST_POSE,
    covers: [{ kind: "bars", color: wink.color, closeFraction: mul(wink.peakClose, tri), layer: "above-footage" }],
  }),
  transition("blur", { pose: withPose({ blurFraction: mul(blur.sigmaFraction, tri) }), covers: [] }),
  transition("light", { pose: REST_POSE, covers: [flashCover(light.color, light.peakAlpha)] }),

  animation("cross-fade", {
    pose: REST_POSE,
    covers: [{ kind: "color", color: crossFade.color, alpha: mul(crossFade.peakAlpha, smooth(tri)), layer: "frame-top" }],
  }),
  animation("cross-zoom", {
    pose: withPose({
      scaleX: add(1, mul(crossZoom.scale - 1, tri)),
      scaleY: add(1, mul(crossZoom.scale - 1, tri)),
      blurFraction: mul(crossZoom.blurFraction, tri),
    }),
    covers: [],
  }),
  animation("zoom-in", { pose: zoomPose(add(1, mul(zoom.scale - 1, smooth(P)))), covers: [] }),
  animation("zoom-out", { pose: zoomPose(sub(zoom.scale, mul(zoom.scale - 1, smooth(P)))), covers: [] }),
  animation("fade-in", {
    pose: REST_POSE,
    covers: [{ kind: "color", color: crossFade.color, alpha: sub(1, P), layer: "frame-top" }],
  }),
  animation("fade-out", {
    pose: REST_POSE,
    covers: [{ kind: "color", color: crossFade.color, alpha: P, layer: "frame-top" }],
  }),
  animation("punch-in", (durationSec) => {
    // Snap in, hold, snap out: the ramps last `rampSec` each (at most half the block).
    const ramp = Math.min(punchIn.rampSec / durationSec, 0.5);
    const held = smooth(clamp(div(min(P, sub(1, P)), ramp), 0, 1));
    return { pose: zoomPose(add(1, mul(punchIn.scale - 1, held))), covers: [] };
  }),
  animation("slow-push", {
    pose: zoomPose(
      add(
        1,
        mul(
          mul(slowPush.scale - 1, min(div(P, slowPush.riseEnd), 1)),
          smooth(min(div(sub(1, P), 1 - slowPush.riseEnd), 1)),
        ),
      ),
    ),
    covers: [],
  }),
];

const DEFINITION_BY_TYPE = new Map<PictureEffectType, PictureEffectDefinition>(
  DEFINITIONS.map((definition) => [definition.type, definition]),
);

/** Catalog lookup. Throws on a type outside the catalog. */
export function pictureEffectDefinition(type: PictureEffectType): PictureEffectDefinition {
  const definition = DEFINITION_BY_TYPE.get(type);
  if (!definition) throw new Error(`Unknown picture effect: ${type}`);
  return definition;
}

// ---------------------------------------------------------------------------
// Evaluator (preview) and printer (FFmpeg)
// ---------------------------------------------------------------------------

export function evaluatePictureEffectExpr(expr: PictureEffectExpr, p: number): number {
  switch (expr.op) {
    case "const":
      return expr.value;
    case "p":
      return p;
    case "pi":
      return Math.PI;
    case "add":
      return evaluatePictureEffectExpr(expr.a, p) + evaluatePictureEffectExpr(expr.b, p);
    case "sub":
      return evaluatePictureEffectExpr(expr.a, p) - evaluatePictureEffectExpr(expr.b, p);
    case "mul":
      return evaluatePictureEffectExpr(expr.a, p) * evaluatePictureEffectExpr(expr.b, p);
    case "div":
      return evaluatePictureEffectExpr(expr.a, p) / evaluatePictureEffectExpr(expr.b, p);
    case "min":
      return Math.min(evaluatePictureEffectExpr(expr.a, p), evaluatePictureEffectExpr(expr.b, p));
    case "max":
      return Math.max(evaluatePictureEffectExpr(expr.a, p), evaluatePictureEffectExpr(expr.b, p));
    case "pow":
      return evaluatePictureEffectExpr(expr.a, p) ** evaluatePictureEffectExpr(expr.b, p);
    case "abs":
      return Math.abs(evaluatePictureEffectExpr(expr.a, p));
    case "cos":
      return Math.cos(evaluatePictureEffectExpr(expr.a, p));
    case "ifLess":
      return evaluatePictureEffectExpr(expr.a, p) < evaluatePictureEffectExpr(expr.b, p)
        ? evaluatePictureEffectExpr(expr.whenLess, p)
        : evaluatePictureEffectExpr(expr.otherwise, p);
    case "clamp":
      return Math.max(evaluatePictureEffectExpr(expr.lo, p), Math.min(evaluatePictureEffectExpr(expr.hi, p), evaluatePictureEffectExpr(expr.a, p)));
  }
}

function formatNumber(value: number): string {
  const text = String(Number(value.toPrecision(15)));
  const plain = /e/i.test(text) ? value.toFixed(15) : text;
  return value < 0 ? `(${plain})` : plain;
}

/**
 * Prints `expr` as an FFmpeg expression (if/lt/min/max/abs/pow/cos/PI).
 * `pVar` is an FFmpeg expression for progress, e.g. `(t-12.25)/0.5`; it is
 * parenthesised wherever it appears. Commas still need filtergraph escaping.
 */
export function printFfmpegExpression(expr: PictureEffectExpr, pVar: string): string {
  const print = (node: PictureEffectExpr): string => {
    switch (node.op) {
      case "const":
        return formatNumber(node.value);
      case "p":
        return `(${pVar})`;
      case "pi":
        return "PI";
      case "add":
        return `(${print(node.a)}+${print(node.b)})`;
      case "sub":
        return `(${print(node.a)}-${print(node.b)})`;
      case "mul":
        return `(${print(node.a)}*${print(node.b)})`;
      case "div":
        return `(${print(node.a)}/${print(node.b)})`;
      case "min":
      case "max":
      case "pow":
        return `${node.op}(${print(node.a)},${print(node.b)})`;
      case "abs":
      case "cos":
        return `${node.op}(${print(node.a)})`;
      case "ifLess":
        return `if(lt(${print(node.a)},${print(node.b)}),${print(node.whenLess)},${print(node.otherwise)})`;
      case "clamp":
        return `max(${print(node.lo)},min(${print(node.hi)},${print(node.a)}))`;
    }
  };
  return print(expr);
}

export type EvaluatedPictureEffectCover =
  | { readonly kind: "color"; readonly color: string; readonly alpha: number; readonly layer: PictureEffectCoverLayer }
  | { readonly kind: "bars"; readonly color: string; readonly closeFraction: number; readonly layer: PictureEffectCoverLayer };

export interface EvaluatedPictureEffect {
  readonly scaleX: number;
  readonly scaleY: number;
  readonly translateX: number;
  readonly translateY: number;
  readonly blurFraction: number;
  readonly covers: readonly EvaluatedPictureEffectCover[];
  readonly edgeFill?: PictureEffectEdgeFill;
}

/**
 * Evaluates an effect at progress `p` (clamped to 0..1). `durationSec` is the
 * window or block length; only Punch in reads it.
 */
export function evaluatePictureEffect(
  type: PictureEffectType,
  p: number,
  durationSec = 1,
): EvaluatedPictureEffect {
  const at = Math.min(1, Math.max(0, p));
  const { pose, covers, edgeFill } = pictureEffectDefinition(type).trees(durationSec);
  return {
    scaleX: evaluatePictureEffectExpr(pose.scaleX, at),
    scaleY: evaluatePictureEffectExpr(pose.scaleY, at),
    translateX: evaluatePictureEffectExpr(pose.translateX, at),
    translateY: evaluatePictureEffectExpr(pose.translateY, at),
    blurFraction: evaluatePictureEffectExpr(pose.blurFraction, at),
    covers: covers.map((cover) =>
      cover.kind === "color"
        ? { kind: "color", color: cover.color, alpha: evaluatePictureEffectExpr(cover.alpha, at), layer: cover.layer }
        : { kind: "bars", color: cover.color, closeFraction: evaluatePictureEffectExpr(cover.closeFraction, at), layer: cover.layer },
    ),
    ...(edgeFill ? { edgeFill } : {}),
  };
}
