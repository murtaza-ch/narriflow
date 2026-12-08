import type { AnimationType, TransitionType } from "@narriflow/validators";

/**
 * Picture effects: one definition per Transition and Animation, shared by the Studio preview
 * (`evaluatePictureEffect`) and the FFmpeg stage (`printTrack`), so both renderers read the same numbers.
 *
 * An effect is a set of keyframe tracks over window progress `p` (0..1), one per property of a fixed pass order
 * (`PICTURE_EFFECT_PASSES`). A track maps one-to-one onto an OpusClip template property; the constants were read
 * from OpusClip's templates and its editor engine (`.scratch/opus-transitions/sol-effect-parity-audit.md`,
 * `p0-spike-report.md` §5, decisions D17, D21 and D22; ADR 0032).
 *
 * A Transition runs on a window centred on the cut: `p = cutAt` (0.5) is the cut. For `p < cutAt` the outgoing
 * picture is on screen, for `p >= cutAt` the incoming one. A side-local key `q` sits at `p = q / 2` (outgoing) or
 * `p = 0.5 + q / 2` (incoming). An Animation runs over its block, `p = 0..1`.
 */

// ---------------------------------------------------------------------------
// Tracks
// ---------------------------------------------------------------------------

/** How a key runs to the next one: a straight line, a held value, or a CSS-style cubic Bezier. */
export type PictureEffectEase = "linear" | "hold" | readonly [x1: number, y1: number, x2: number, y2: number];

export interface PictureEffectKey {
  /** Window progress 0..1. Two keys at the same `at` are a jump: `p < at` reads the left one, `p >= at` the right. */
  readonly at: number;
  readonly value: number;
  /** From this key to the next. Linear when absent. */
  readonly ease?: PictureEffectEase;
}

/** Keys in non-decreasing `at`. Before the first key the track holds its first value, after the last its last. */
export type PictureEffectTrack = readonly PictureEffectKey[];

type Cubic = readonly [a: number, b: number, c: number];

/** `B(t) = a t + b t² + c t³` for a Bezier from 0 to 1 with control points p1 and p2. */
const cubicOf = (p1: number, p2: number): Cubic => [3 * p1, 3 * p2 - 6 * p1, 1 - 3 * p2 + 3 * p1];
const cubicAt = ([a, b, c]: Cubic, t: number): number => t * (a + t * (b + t * c));
const cubicSlope = ([a, b, c]: Cubic, t: number): number => a + t * (2 * b + 3 * c * t);

/**
 * The y of a cubic Bezier ease `B(x1, y1, x2, y2)` at x = `u`: Newton on x(t) = u, then bisection when Newton stalls,
 * to full double precision (the FFmpeg printer solves the same equation with `root()`).
 */
export function evaluateCubicBezier(ease: readonly [number, number, number, number], u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const x = cubicOf(ease[0], ease[2]);
  const y = cubicOf(ease[1], ease[3]);
  let t = u;
  for (let iteration = 0; iteration < 8; iteration++) {
    const error = cubicAt(x, t) - u;
    if (Math.abs(error) < 1e-14) return cubicAt(y, t);
    const slope = cubicSlope(x, t);
    if (Math.abs(slope) < 1e-6) break;
    t -= error / slope;
    if (t < 0 || t > 1) break;
  }
  let low = 0;
  let high = 1;
  for (let iteration = 0; iteration < 100; iteration++) {
    const middle = (low + high) / 2;
    if (middle === low || middle === high) break;
    if (cubicAt(x, middle) < u) low = middle;
    else high = middle;
  }
  return cubicAt(y, (low + high) / 2);
}

function eased(ease: PictureEffectEase | undefined, u: number): number {
  if (ease === undefined || ease === "linear") return u;
  if (ease === "hold") return 0;
  return evaluateCubicBezier(ease, u);
}

/** The track's value at progress `p`. */
export function evaluateTrack(track: PictureEffectTrack, p: number): number {
  if (track.length === 0) throw new Error("empty picture effect track");
  // The last key at or before p: at a jump (two keys at one `at`) that is the right-hand key.
  let index = -1;
  while (index + 1 < track.length && track[index + 1]!.at <= p) index++;
  if (index < 0) return track[0]!.value;
  if (index === track.length - 1) return track[index]!.value;
  const from = track[index]!;
  const to = track[index + 1]!;
  const u = (p - from.at) / (to.at - from.at);
  return from.value + (to.value - from.value) * eased(from.ease, u);
}

/**
 * A decimal for an FFmpeg expression: 12 significant digits (a relative error of at most 5e-13, far inside the 1e-9
 * the printer is held to, and short enough to keep 168 windows inside the command budget), never exponent notation,
 * negatives in parentheses.
 */
export function ffmpegNumber(value: number): string {
  if (!Number.isFinite(value)) throw new Error(`not a finite number: ${value}`);
  const rounded = Number(value.toPrecision(12));
  let text = String(rounded === 0 ? 0 : rounded);
  if (/e/i.test(text)) text = rounded.toFixed(20).replace(/\.?0+$/, "");
  return rounded < 0 ? `(${text})` : text;
}

/**
 * Prints a track as an FFmpeg expression of `pVar`, an expression for progress that stays within 0..1. Progress is
 * bound once into variable 1 (`0*st(1,<p>)+…ld(1)…`). A continuous all-linear track prints as a ramp sum,
 * `v0 + Σ slopeChange × max(0, p − at)`; any other track as an `if(lt(…))` chain of segments, so a jump reads the
 * right-hand key at `p = at` exactly as `evaluateTrack` does. A Bezier segment solves x(t) = u with `root()` (which owns
 * variable 0) into variable 2. The text has no `;`, so it is safe inside `sendcmd`; commas still need the caller's
 * escaping.
 */
export function printTrack(track: PictureEffectTrack, pVar: string): string {
  if (track.length === 0) throw new Error("empty picture effect track");
  const n = ffmpegNumber;
  if (trackIsConstant(track)) return n(track[0]!.value);
  const P = "ld(1)";
  const ramp = rampOf(track);
  if (ramp) {
    const terms = ramp.terms.map(({ at, change }) => `+${n(change)}*${at === 0 ? P : `max(0,${P}-${n(at)})`}`);
    return `(0*st(1,${pVar})+${n(ramp.start)}${terms.join("")})`;
  }
  const segment = (from: PictureEffectKey, to: PictureEffectKey): string => {
    const delta = to.value - from.value;
    const ease = from.ease ?? "linear";
    if (ease === "hold" || delta === 0) return n(from.value);
    const u = from.at === 0 && to.at === 1 ? P : `((${P}-${n(from.at)})/${n(to.at - from.at)})`;
    if (ease === "linear") return `${n(from.value)}+${n(delta)}*${u}`;
    const [a, b, c] = cubicOf(ease[0], ease[2]);
    const [d, e, f] = cubicOf(ease[1], ease[3]);
    return (
      `0*st(2,root(ld(0)*(${n(a)}+ld(0)*(${n(b)}+ld(0)*${n(c)}))-${u},1))` +
      `+${n(from.value)}+${n(delta)}*(ld(2)*(${n(d)}+ld(2)*(${n(e)}+ld(2)*${n(f)})))`
    );
  };
  const last = track[track.length - 1]!;
  let expression = n(last.value);
  for (let index = track.length - 2; index >= 0; index--) {
    const from = track[index]!;
    const to = track[index + 1]!;
    // A jump has no segment: `p < at` already took the branch before it.
    if (to.at <= from.at) continue;
    expression = `if(lt(${P},${n(to.at)}),${segment(from, to)},${expression})`;
  }
  if (track[0]!.at > 0) expression = `if(lt(${P},${n(track[0]!.at)}),${n(track[0]!.value)},${expression})`;
  return `(0*st(1,${pVar})+${expression})`;
}

/**
 * A continuous, all-linear track as `start + Σ change × max(0, p − at)` over p in 0..1, or null when a key holds,
 * eases or jumps.
 */
function rampOf(track: PictureEffectTrack): { start: number; terms: { at: number; change: number }[] } | null {
  const keys: PictureEffectKey[] = [];
  for (const k of track) {
    const previous = keys[keys.length - 1];
    if (previous && k.at <= previous.at) {
      if (k.value !== previous.value) return null;
      continue;
    }
    if (previous && previous.ease !== undefined && previous.ease !== "linear") return null;
    keys.push(k);
  }
  const terms: { at: number; change: number }[] = [];
  let slope = 0;
  for (let index = 0; index < keys.length; index++) {
    const from = keys[index]!;
    const to = keys[index + 1];
    // Past the last key the track holds; p never passes 1.
    const next = to ? (to.value - from.value) / (to.at - from.at) : 0;
    if (next !== slope && !(to === undefined && from.at >= 1)) terms.push({ at: from.at, change: next - slope });
    slope = next;
  }
  return { start: keys[0]!.value, terms };
}

/** True when the track holds one value everywhere. */
export function trackIsConstant(track: PictureEffectTrack, value?: number): boolean {
  const first = track[0]!.value;
  return track.every((key) => key.value === first) && (value === undefined || first === value);
}

/** The lowest and highest value the track takes (linear and Bezier segments stay between their keys). */
export function trackRange(track: PictureEffectTrack): readonly [number, number] {
  const values = track.map((key) => key.value);
  return [Math.min(...values), Math.max(...values)];
}

// ---------------------------------------------------------------------------
// Constants (read from OpusClip; decisions D17, D21). Tune here only.
// ---------------------------------------------------------------------------

/** Every scale is about the canvas centre (OpusClip's Zoom, Push in, Stretch, Punch in and Slow push). */
export const PICTURE_EFFECT_ANCHOR = { x: 0.5, y: 0.5 } as const;

type Bezier = readonly [number, number, number, number];

export const PICTURE_EFFECT_CONSTANTS = {
  /** Cut position inside a transition window. */
  cutAt: 0.5,
  /** Radial blur: equal taps at scale `1 + radial * k / 5`, k = -5..5. */
  pushInRadialTaps: 11,
  /** OpusClip's Gaussian control `c` is `c / 2` px on a 720-wide frame: sigma / width = c / 1440. */
  gaussianControlPerWidth: 1440,
  eases: {
    flashOut: [0.32, 0, 0.67, 0] as Bezier,
    flashIn: [0.22, 1, 0.36, 1] as Bezier,
    slideOut: [0.333, 0, 0.667, 0] as Bezier,
    slideIn: [0.333, 1, 0.667, 1] as Bezier,
    stretchOut: [0.32, 0, 0.67, 0] as Bezier,
    stretchIn: [0.33, 1, 0.68, 1] as Bezier,
    winkOut: [0.42, 0, 1, 1] as Bezier,
    winkIn: [0, 0, 0.58, 1] as Bezier,
    /** The engine default, used by Cross fade and the fades. */
    standard: [0.333, 0, 0.667, 1] as Bezier,
  },
  flash: { blackColor: "#000000", whiteColor: "#FFFFFF" },
  coverColor: "#000000",
  /**
   * Gaussian sigma / width for Slide left/right (blurX) and Slide up/down (blurY), by p. Fitted to OpusClip's rendered
   * Slide previews (its published hover videos, frame by frame): .072 of the width horizontally and .124 of the width
   * vertically at the peak, which keeps the template's 110 : 190 control ratio; the shoulders keep 28/110 and 48/190.
   */
  slideBlurX: [0, 0.01833, 0.072, 0.072, 0.01833, 0] as readonly number[],
  slideBlurY: [0, 0.03143, 0.1244, 0.1244, 0.03143, 0] as readonly number[],
  slideBlurAt: [0, 0.125, 0.25, 0.75, 0.875, 1] as readonly number[],
  /** Blur's peak Gaussian control, at the cut. */
  blurControl: 40,
  pushIn: {
    outgoingAt: [0, 0.5, 0.75, 0.874, 1] as readonly number[],
    outgoingScale: [1, 1.1, 1.3, 1.6, 2] as readonly number[],
    outgoingRadial: [0, 0.02, 0.04, 0.06, 0.1] as readonly number[],
    incomingAt: [0, 0.126, 0.25, 0.5, 1] as readonly number[],
    incomingScale: [0.5, 0.7, 0.8, 0.9, 1] as readonly number[],
    incomingRadial: [0.1, 0.06, 0.04, 0.02, 0] as readonly number[],
  },
  stretch: { scaleX: 3.8, scaleY: 0.86, preBlurX: 0.075 },
  /** Wink: Gaussian control 1 -> 45 -> 1, reveal 1 -> 0.535 -> 1, mask softness 0.03. */
  wink: { controlRest: 1, controlPeak: 45, revealPeak: 0.535, softness: 0.03 },
  light: {
    outgoingAt: [0, 0.2, 0.4, 0.6, 0.8, 1] as readonly number[],
    outgoingIntensity: [0, 0.0375, 0.09, 0.225, 0.4875, 0.75] as readonly number[],
    incomingAt: [0, 0.18, 0.7, 1] as readonly number[],
    incomingIntensity: [0.75, 0.435, 0.345, 0] as readonly number[],
    warmTint: [1, 0.6, 0.12] as readonly [number, number, number],
    paleTint: [1, 0.9, 0.8] as readonly [number, number, number],
    /** Outgoing q where the tint starts toward pale, and incoming q where it is warm again. */
    tintOutgoingFrom: 0.6,
    tintIncomingBy: 0.3,
  },
  zoom: { scale: 1.5 },
  punchIn: { scale: 1.13, riseMs: 200, tailMs: 400, minTailMs: 150 },
  slowPush: {
    firstLegMs: 3000,
    firstLegRatePerSec: 0.06,
    firstLegCap: 1.18,
    secondLegRatePerSec: 0.0075,
    cap: 1.22,
    tailMs: 750,
    minTailMs: 150,
    tailKneeShare: 0.3,
  },
} as const;

/**
 * OpusClip's Lighting shader (WASM `AVEditorEngine-20261203`), read in P0. Centres are GL UV (y up), so (0.9, 0.9)
 * is the top-right corner; radii are `1.414 * areaSize * (1, 0.8, 0.6)` in UV distance.
 */
export const LIGHT_FIELD_CONSTANTS = {
  areaSize: 1,
  softness: 0.05,
  // biome-ignore lint/suspicious/noApproximativeNumericConstant: the shader's literal (P0 §5), not sqrt(2).
  radii: [1.414, 1.1312, 0.8484] as readonly number[],
  centers: [
    [0.9, 0.9],
    [0.75, 0.75],
    [0.6, 0.6],
  ] as readonly (readonly [number, number])[],
  weights: [1.0, 0.7, 0.5] as readonly number[],
  blendStrength: 0.7,
  addLightStrength: 0.52,
  warmOffset: [0.1, 0.05, 0] as readonly [number, number, number],
  noiseRange: [0.3, 1.0] as readonly [number, number],
} as const;

// ---------------------------------------------------------------------------
// Light's spatial field
// ---------------------------------------------------------------------------

const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};
const fract = (x: number): number => x - Math.floor(x);
const lightHash = (x: number, y: number): number => fract(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453);

/**
 * Light's shaped spatial field at GL UV `(u, v)` (v up), before intensity: `smoothstep(0, softness + 0.1, F × mix(0.3,
 * 1, n))`. It does not depend on time, so a renderer may compute it once per window at a reduced size.
 */
export function lightFieldAt(u: number, v: number): number {
  const { radii, centers, weights, noiseRange, softness } = LIGHT_FIELD_CONSTANTS;
  let field = 0;
  for (let index = 0; index < 3; index++) {
    const [cx, cy] = centers[index]!;
    const distance = Math.hypot(u - cx, v - cy);
    field = Math.max(field, weights[index]! * (1 - smoothstep(0, radii[index]!, distance)));
  }
  const noise = 0.5 * lightHash(8 * u, 8 * v) + 0.25 * lightHash(16 * u, 16 * v) + 0.125 * lightHash(32 * u, 32 * v);
  return smoothstep(0, softness + 0.1, field * (noiseRange[0] + (noiseRange[1] - noiseRange[0]) * noise));
}

/**
 * `lightFieldAt` as an FFmpeg expression of `uVar` and `vVar` (expressions for GL UV). Uses variables 3 to 6; no `;`.
 */
export function printLightField(uVar: string, vVar: string): string {
  const { radii, centers, weights, noiseRange, softness } = LIGHT_FIELD_CONSTANTS;
  const n = ffmpegNumber;
  const U = "ld(3)";
  const V = "ld(4)";
  // smoothstep(0, edge, x) through variable 5.
  const step = (edge: number, x: string) =>
    `(0*st(5,min(1,max(0,(${x})/${n(edge)})))+ld(5)*ld(5)*(3-2*ld(5)))`;
  const discs = centers.map(([cx, cy], index) => {
    const distance = `hypot(${U}-${n(cx)},${V}-${n(cy)})`;
    return `${n(weights[index]!)}*(1-${step(radii[index]!, distance)})`;
  });
  const hash = (scale: number) => {
    const dot = `(${n(scale)}*${U}*12.9898+${n(scale)}*${V}*78.233)`;
    return `(0*st(6,sin(${dot})*43758.5453)+ld(6)-floor(ld(6)))`;
  };
  const noise = `(0.5*${hash(8)}+0.25*${hash(16)}+0.125*${hash(32)})`;
  const field = `max(max(0,${discs[0]}),max(${discs[1]},${discs[2]}))`;
  const shaped = `${field}*(${n(noiseRange[0])}+${n(noiseRange[1] - noiseRange[0])}*${noise})`;
  return `(0*st(3,${uVar})+0*st(4,${vVar})+${step(softness + 0.1, shaped)})`;
}

// ---------------------------------------------------------------------------
// Sample and pass order
// ---------------------------------------------------------------------------

export type PictureEffectType = TransitionType | AnimationType;
export type PictureEffectCoverLayer = "above-footage" | "frame-top";

/** Both renderers run these passes in this order on the footage picture. */
export const PICTURE_EFFECT_PASSES = ["preBlur", "geometry", "blur", "reveal", "light", "covers"] as const;

export interface PictureEffectCoverSample {
  readonly color: string;
  readonly alpha: number;
  readonly layer: PictureEffectCoverLayer;
}

/**
 * The picture at one progress. Blur sigmas are Gaussian standard deviations as a share of the canvas: `blur` is
 * isotropic (sigma / width on both axes, the same pixels horizontally and vertically, whatever the aspect),
 * `preBlurX` and `blurX` are horizontal-only, `blurY` is vertical-only. All of them are sigma / width, as OpusClip's
 * controls are, so a blur keeps its pixels whatever the aspect.
 */
export interface PictureEffectSample {
  /** Horizontal Gaussian before geometry (Stretch). */
  readonly preBlurX: number;
  /** Scale about `PICTURE_EFFECT_ANCHOR`. */
  readonly scaleX: number;
  readonly scaleY: number;
  /** What a scale below 1 or an offset reveals: the mirrored picture, or black. */
  readonly outside: "mirror" | "black";
  /** Displacement in canvas widths / heights (positive is right / down), after scaling, with mirrored tiling. */
  readonly offsetX: number;
  readonly offsetY: number;
  /** Radial blur half-spread folded into the geometry: taps at scale `1 + radial * k / 5`, k = -5..5, averaged. */
  readonly radial: number;
  /** After geometry. */
  readonly blur: number;
  readonly blurX: number;
  readonly blurY: number;
  /** 1 open; Wink's two feathered masks (`pictureEffectRevealAlpha`). */
  readonly reveal: number;
  readonly light: { readonly intensity: number; readonly tint: readonly [number, number, number] } | null;
  readonly covers: readonly PictureEffectCoverSample[];
}

/**
 * Wink's visible share of row `v` (0 top, 1 bottom) at `reveal`: two smoothstep masks closing from the bottom and the
 * top, `e = -softness + (1 + 2 softness) × reveal`. Reveal 1 is fully open.
 */
export function pictureEffectRevealAlpha(reveal: number, v: number): number {
  const { softness } = PICTURE_EFFECT_CONSTANTS.wink;
  const edge = -softness + (1 + 2 * softness) * reveal;
  return (1 - smoothstep(edge - softness, edge + softness, v)) * (1 - smoothstep(edge - softness, edge + softness, 1 - v));
}

// ---------------------------------------------------------------------------
// Definitions
// ---------------------------------------------------------------------------

export interface PictureEffectCoverTracks {
  readonly color: string;
  readonly alpha: PictureEffectTrack;
  readonly layer: PictureEffectCoverLayer;
}

/** An effect's tracks; an absent track is at rest (scale 1, offset 0, no blur, radial 0, reveal 1, no light). */
export interface PictureEffectTracks {
  readonly outside: "mirror" | "black";
  readonly preBlurX?: PictureEffectTrack;
  readonly scaleX?: PictureEffectTrack;
  readonly scaleY?: PictureEffectTrack;
  readonly offsetX?: PictureEffectTrack;
  readonly offsetY?: PictureEffectTrack;
  readonly radial?: PictureEffectTrack;
  readonly blur?: PictureEffectTrack;
  readonly blurX?: PictureEffectTrack;
  readonly blurY?: PictureEffectTrack;
  readonly reveal?: PictureEffectTrack;
  readonly light?: {
    readonly intensity: PictureEffectTrack;
    readonly tint: readonly [PictureEffectTrack, PictureEffectTrack, PictureEffectTrack];
  };
  readonly covers: readonly PictureEffectCoverTracks[];
}

export interface PictureEffectDefinition {
  readonly type: PictureEffectType;
  readonly kind: "transition" | "animation";
  /** Transitions only: the cut inside the window. */
  readonly cutAt?: number;
  readonly anchor: typeof PICTURE_EFFECT_ANCHOR;
  /** Tracks for a window or block of `durationSec` (only Punch in and Slow push depend on it). */
  readonly tracks: (durationSec: number) => PictureEffectTracks;
}

const C = PICTURE_EFFECT_CONSTANTS;
const { cutAt, eases } = C;

const key = (at: number, value: number, ease?: PictureEffectEase): PictureEffectKey =>
  ease === undefined ? { at, value } : { at, value, ease };

/** Keys from paired `at` and value lists, linear. */
const keysOf = (at: readonly number[], values: readonly number[]): PictureEffectKey[] =>
  at.map((position, index) => key(position, values[index]!));

/** A transition track from side-local keys: outgoing `q` at `p = q * cutAt`, incoming at `p = cutAt + q * (1 - cutAt)`. */
const sides = (outgoing: readonly PictureEffectKey[], incoming: readonly PictureEffectKey[]): PictureEffectTrack => [
  ...outgoing.map((k) => ({ ...k, at: k.at * cutAt })),
  ...incoming.map((k) => ({ ...k, at: cutAt + k.at * (1 - cutAt) })),
];

/** The same keys with every value mapped. */
const mapTrack = (track: PictureEffectTrack, map: (value: number) => number): PictureEffectTrack =>
  track.map((k) => ({ ...k, value: map(k.value) }));

const REST: PictureEffectTracks = { outside: "black", covers: [] };

const transition = (type: TransitionType, tracks: PictureEffectTracks): PictureEffectDefinition => ({
  type,
  kind: "transition",
  cutAt,
  anchor: PICTURE_EFFECT_ANCHOR,
  tracks: () => tracks,
});

const animation = (
  type: AnimationType,
  tracks: PictureEffectTracks | ((durationSec: number) => PictureEffectTracks),
): PictureEffectDefinition => ({
  type,
  kind: "animation",
  anchor: PICTURE_EFFECT_ANCHOR,
  tracks: typeof tracks === "function" ? tracks : () => tracks,
});

const flash = (color: string): PictureEffectTracks => ({
  ...REST,
  covers: [
    {
      color,
      layer: "above-footage",
      alpha: sides([key(0, 0, eases.flashOut), key(1, 1)], [key(0, 1, eases.flashIn), key(1, 0)]),
    },
  ],
});

/** Slide's travel `d` in canvas sizes: 0 -> 1 on the outgoing side, 1 -> 0 on the incoming one. */
const SLIDE_TRAVEL: PictureEffectTrack = [
  key(0, 0, eases.slideOut),
  key(0.25, 0.25),
  key(0.5, 1),
  key(0.5, 1),
  key(0.75, 0.25, eases.slideIn),
  key(1, 0),
];

/**
 * `toward` is where the outgoing picture leaves: -1 left or up, +1 right or down. OpusClip's Slide up leaves downward
 * and its Slide down upward (its tile offset is in texture v, which points up), so those two pass the opposite sign. The incoming picture arrives
 * from the other side, so the offset jumps from `toward` to `-toward` at the cut, both on the mirrored tile.
 */
const slide = (axis: "x" | "y", toward: 1 | -1): PictureEffectTracks => {
  const offset = SLIDE_TRAVEL.map((k, index) => ({ ...k, value: (index < 3 ? toward : -toward) * k.value }));
  return axis === "x"
    ? { ...REST, outside: "mirror", offsetX: offset, blurX: keysOf(C.slideBlurAt, C.slideBlurX) }
    : { ...REST, outside: "mirror", offsetY: offset, blurY: keysOf(C.slideBlurAt, C.slideBlurY) };
};

const pushInScale = sides(
  keysOf(C.pushIn.outgoingAt, C.pushIn.outgoingScale),
  keysOf(C.pushIn.incomingAt, C.pushIn.incomingScale),
);

/** Stretch's envelope `e`: 0 -> 1 into the cut, 1 -> 0 after it. */
const STRETCH_ENVELOPE = sides([key(0, 0, eases.stretchOut), key(1, 1)], [key(0, 1, eases.stretchIn), key(1, 0)]);

const winkCurve = (rest: number, peak: number): PictureEffectTrack =>
  sides([key(0, rest, eases.winkOut), key(1, peak)], [key(0, peak, eases.winkIn), key(1, rest)]);

const LIGHT_INTENSITY = sides(
  keysOf(C.light.outgoingAt, C.light.outgoingIntensity),
  keysOf(C.light.incomingAt, C.light.incomingIntensity),
);
const lightTint = (channel: 0 | 1 | 2): PictureEffectTrack => {
  const warm = C.light.warmTint[channel];
  const pale = C.light.paleTint[channel];
  return sides(
    [key(0, warm), key(C.light.tintOutgoingFrom, warm), key(1, pale)],
    [key(0, pale), key(C.light.tintIncomingBy, warm), key(1, warm)],
  );
};

const zoom = (scale: PictureEffectTrack): PictureEffectTracks => ({ ...REST, scaleX: scale, scaleY: scale });

const frameCover = (alpha: PictureEffectTrack): PictureEffectTracks => ({
  ...REST,
  covers: [{ color: C.coverColor, layer: "frame-top", alpha }],
});

/** Drops a key that repeats the previous key's position and value. */
const dedupe = (keys: readonly PictureEffectKey[]): PictureEffectKey[] =>
  keys.filter((k, index) => index === 0 || k.at !== keys[index - 1]!.at || k.value !== keys[index - 1]!.value);

/** Punch in: a 200 ms rise to 1.13, a hold, and a tail of up to 400 ms back to 1 when at least 150 ms fit. */
export function punchInTrack(durationSec: number): PictureEffectTrack {
  const { scale, riseMs, tailMs, minTailMs } = C.punchIn;
  const D = durationSec * 1000;
  const rise = Math.min(riseMs, D);
  const rawTail = Math.min(tailMs, D - rise);
  const tail = rawTail >= minTailMs ? rawTail : 0;
  return dedupe([
    key(0, 1),
    key(rise / D, scale),
    key((D - tail) / D, scale),
    ...(tail > 0 ? [key(1, 1)] : [key(1, scale)]),
  ]);
}

/** Slow push: OpusClip's key generator, executed from its editor bundle in P0 (`p0-spike-report.md` §5). */
export function slowPushTrack(durationSec: number): PictureEffectTrack {
  const { firstLegMs, firstLegRatePerSec, firstLegCap, secondLegRatePerSec, cap, tailMs, minTailMs, tailKneeShare } = C.slowPush;
  const D = durationSec * 1000;
  const fixed = (value: number) => Number(value.toFixed(4));
  const rawTail = Math.min(tailMs, D - firstLegMs);
  const T = rawTail >= minTailMs ? rawTail : 0;
  const R = D - T;
  const keys: PictureEffectKey[] = [key(0, 1)];
  let peak: number;
  if (R <= firstLegMs) {
    peak = Math.min(1 + (firstLegRatePerSec * R) / 1000, firstLegCap);
  } else {
    keys.push(key(firstLegMs / D, firstLegCap));
    peak = Math.min(firstLegCap + (secondLegRatePerSec * (R - firstLegMs)) / 1000, cap);
  }
  keys.push(key(R / D, fixed(peak)));
  if (T > 0) {
    keys.push(key((R + Math.round(tailKneeShare * T)) / D, fixed(peak - (1 - tailKneeShare) * (peak - 1))));
    keys.push(key(1, 1));
  }
  return keys;
}

const winkBlur = winkCurve(C.wink.controlRest / C.gaussianControlPerWidth, C.wink.controlPeak / C.gaussianControlPerWidth);

const DEFINITIONS: readonly PictureEffectDefinition[] = [
  transition("flash-black", flash(C.flash.blackColor)),
  transition("flash-white", flash(C.flash.whiteColor)),
  transition("slide-left", slide("x", -1)),
  transition("slide-right", slide("x", 1)),
  transition("slide-up", slide("y", 1)),
  transition("slide-down", slide("y", -1)),
  transition("push-in", {
    ...REST,
    outside: "mirror",
    scaleX: pushInScale,
    scaleY: pushInScale,
    radial: sides(
      keysOf(C.pushIn.outgoingAt, C.pushIn.outgoingRadial),
      keysOf(C.pushIn.incomingAt, C.pushIn.incomingRadial),
    ),
  }),
  transition("stretch", {
    ...REST,
    outside: "black",
    preBlurX: mapTrack(STRETCH_ENVELOPE, (e) => C.stretch.preBlurX * e),
    scaleX: mapTrack(STRETCH_ENVELOPE, (e) => 1 + (C.stretch.scaleX - 1) * e),
    scaleY: mapTrack(STRETCH_ENVELOPE, (e) => 1 - (1 - C.stretch.scaleY) * e),
  }),
  transition("wink", { ...REST, blur: winkBlur, reveal: winkCurve(1, C.wink.revealPeak) }),
  transition("blur", {
    ...REST,
    blur: [key(0, 0), key(cutAt, C.blurControl / C.gaussianControlPerWidth), key(1, 0)],
  }),
  transition("light", { ...REST, light: { intensity: LIGHT_INTENSITY, tint: [lightTint(0), lightTint(1), lightTint(2)] } }),

  animation(
    "cross-fade",
    frameCover([key(0, 0, eases.standard), key(0.5, 1), key(0.5, 1, eases.standard), key(1, 0)]),
  ),
  animation("cross-zoom", zoom([key(0, 1), key(0.5, C.zoom.scale), key(1, 1)])),
  animation("zoom-in", zoom([key(0, 1), key(1, C.zoom.scale)])),
  animation("zoom-out", zoom([key(0, C.zoom.scale), key(1, 1)])),
  animation("fade-in", frameCover([key(0, 1, eases.standard), key(1, 0)])),
  animation("fade-out", frameCover([key(0, 0, eases.standard), key(1, 1)])),
  animation("punch-in", (durationSec) => zoom(punchInTrack(durationSec))),
  animation("slow-push", (durationSec) => zoom(slowPushTrack(durationSec))),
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

/** A cover Animation (Cross fade, Fade in, Fade out): no picture track, only frame-top covers. */
export function isFrameCoverEffect(type: PictureEffectType): boolean {
  const tracks = pictureEffectDefinition(type).tracks(1);
  return (
    !pictureEffectMovesPicture(tracks) &&
    tracks.covers.length > 0 &&
    tracks.covers.every((cover) => cover.layer === "frame-top")
  );
}

/** True when any track works on the footage picture (anything but covers). */
export function pictureEffectMovesPicture(tracks: PictureEffectTracks): boolean {
  return PICTURE_TRACK_NAMES.some((name) => tracks[name] !== undefined) || tracks.light !== undefined;
}

const PICTURE_TRACK_NAMES = [
  "preBlurX",
  "scaleX",
  "scaleY",
  "offsetX",
  "offsetY",
  "radial",
  "blur",
  "blurX",
  "blurY",
  "reveal",
] as const;

// ---------------------------------------------------------------------------
// Evaluation (preview)
// ---------------------------------------------------------------------------

/**
 * The sample of an effect at progress `p` (clamped to 0..1). `durationSec` is the window or block length; Punch in
 * and Slow push read it.
 */
export function evaluatePictureEffect(type: PictureEffectType, p: number, durationSec = 1): PictureEffectSample {
  return samplePictureEffectTracks(pictureEffectDefinition(type).tracks(durationSec), p);
}

/** The sample of an effect's tracks at progress `p` (clamped to 0..1): `evaluatePictureEffect` on tracks built once. */
export function samplePictureEffectTracks(tracks: PictureEffectTracks, p: number): PictureEffectSample {
  const at = Math.min(1, Math.max(0, p));
  const value = (track: PictureEffectTrack | undefined, rest: number) => (track ? evaluateTrack(track, at) : rest);
  return {
    preBlurX: value(tracks.preBlurX, 0),
    scaleX: value(tracks.scaleX, 1),
    scaleY: value(tracks.scaleY, 1),
    outside: tracks.outside,
    offsetX: value(tracks.offsetX, 0),
    offsetY: value(tracks.offsetY, 0),
    radial: value(tracks.radial, 0),
    blur: value(tracks.blur, 0),
    blurX: value(tracks.blurX, 0),
    blurY: value(tracks.blurY, 0),
    reveal: value(tracks.reveal, 1),
    light: tracks.light
      ? {
          intensity: evaluateTrack(tracks.light.intensity, at),
          tint: [
            evaluateTrack(tracks.light.tint[0], at),
            evaluateTrack(tracks.light.tint[1], at),
            evaluateTrack(tracks.light.tint[2], at),
          ],
        }
      : null,
    covers: tracks.covers.map((cover) => ({
      color: cover.color,
      alpha: evaluateTrack(cover.alpha, at),
      layer: cover.layer,
    })),
  };
}
