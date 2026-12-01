import { type Ease, type Frames, kf, type ShapePiece, type Track } from "@narriflow/caption-scene";
import { type Phases, phases } from "./phases";

/**
 * Decorative hold motion: the one exception to the still reading hold (Doodles, `.scratch/motion-graphics/doodles/DECISIONS.md`).
 * A template opts in with `holdMotion: "decorative"` on its catalogue row; only text-free, non-instructional decorations may
 * (never word stickers, pointers or annotation marks). Its family times it from `decorativePhases` and adds one gentle motion
 * with `withHoldMotion`:
 *
 * - rock: rotation about the pieces' one shared pivot (a die-cut sticker's, `kit/sticker.ts`), ±4° at most;
 * - bob: vertical drift of ±1.5% of the rest box's height;
 * - twinkle: a scale dip to 0.92 and back (never above rest, so the rest box holds), on at most six opaque accents.
 *
 * The hold H = `outroStart − introEnd` carries n = min(3, floor(H / 1600 ms)) complete cycles from `introEnd`, each from the
 * rest pose back to it, then the rest pose until the outro. A hold under 1600 ms stays still; a cycle is never compressed to
 * fit. The keys are ordinary absolute keyframes, so the Studio and the ASS writer evaluate them like any other track.
 * The conformance suite checks every declared template against these limits.
 */

/** One rock, bob or twinkle cycle, ms. */
export const HOLD_MOTION_PERIOD_MS = 1600;
/** Most cycles a hold carries, however long it is. */
export const HOLD_MOTION_MAX_CYCLES = 3;
/** Most pieces that may move during one graphic's hold. */
export const HOLD_MOTION_MAX_PIECES = 12;
/** Largest amplitudes. A family may ask for less (`degrees`, `low`), never more. */
export const HOLD_MOTION_LIMITS = {
  /** Rock: degrees either side of rest. */
  rockDegrees: 4,
  /** Bob: share of the rest box's height either side of rest. */
  bobShare: 0.015,
  /** Twinkle: lowest scale of the dip (rest is 1). */
  twinkleLow: 0.92,
  /** Twinkle: latest start of an accent's dip inside its cycle, for a staggered group. */
  twinkleMaxDelayMs: 200,
  /** Twinkle: most accents. */
  twinklePieces: 6,
} as const;

/** The intro and outro of every Doodle (DECISIONS.md: about 400 ms in, 250 ms out). */
export const DECORATIVE_TIMING = { introMs: 400, outroMs: 250 } as const;

/** The phases of a Doodle on `[fromMs, toMs)`. A template that declares decorative hold motion must time from these. */
export const decorativePhases = (fromMs: number, toMs: number): Phases => phases(fromMs, toMs, DECORATIVE_TIMING);

export interface HoldCycles {
  /** The first cycle starts here (`introEnd`). */
  readonly startMs: number;
  /** Complete cycles: 0 when the hold is shorter than one period. */
  readonly count: number;
  /** The last cycle ends here; the pieces rest from here to the outro. */
  readonly endMs: number;
}

/** The cycles a hold carries: n = min(3, floor(H / 1600)) from `introEnd`. */
export function holdCycles(ph: Phases): HoldCycles {
  const hold = Math.max(0, ph.outroStart - ph.introEnd);
  const count = Math.min(HOLD_MOTION_MAX_CYCLES, Math.floor(hold / HOLD_MOTION_PERIOD_MS));
  return { startMs: ph.introEnd, count, endMs: ph.introEnd + count * HOLD_MOTION_PERIOD_MS };
}

export type HoldMotion =
  /** Rotate about the pieces' shared pivot, `degrees` (default and most 4) either side. */
  | { readonly kind: "rock"; readonly degrees?: number }
  /** Drift up and down by 1.5% of `restHeight` (px, the rest box's height) either side. */
  | { readonly kind: "bob"; readonly restHeight: number }
  /** Dip each piece's scale to `low` (default and least 0.92) and back, starting `delayMs` (0..200) into each cycle. */
  | { readonly kind: "twinkle"; readonly low?: number; readonly delayMs?: number };

type Key = [number, number, Ease?];

/** Neutral → +A → neutral → −A → neutral per cycle: flat at the first and last key, smooth through every crossing. */
function swingKeys(cycles: HoldCycles, rest: number, amplitude: number): Key[] {
  const quarter = HOLD_MOTION_PERIOD_MS / 4;
  const keys: Key[] = [[cycles.startMs, rest]];
  const last = cycles.count * 4 - 1;
  for (let index = 0; index <= last; index++) {
    const towardExtreme = index % 2 === 0;
    const value = towardExtreme ? rest + (index % 4 === 0 ? amplitude : -amplitude) : rest;
    const ease: Ease = index === 0 || index === last ? "inOut" : towardExtreme ? "out" : "in";
    keys.push([cycles.startMs + (index + 1) * quarter, value, ease]);
  }
  return keys;
}

/** Each cycle: rest, a dip to `rest × low` and back over 1400 ms starting `delayMs` in, rest until the next cycle. */
function twinkleKeys(cycles: HoldCycles, rest: number, low: number, delayMs: number): Key[] {
  const dipMs = HOLD_MOTION_PERIOD_MS - HOLD_MOTION_LIMITS.twinkleMaxDelayMs;
  const keys: Key[] = [[cycles.startMs, rest]];
  for (let cycle = 0; cycle < cycles.count; cycle++) {
    const start = cycles.startMs + cycle * HOLD_MOTION_PERIOD_MS + delayMs;
    // Pin rest at each cycle's start (the first cycle's is the opening key unless delayed), so a dip never begins before its cycle.
    if (cycle > 0 || delayMs > 0) keys.push([start, rest]);
    keys.push([start + dipMs / 2, rest * low, "inOut"], [start + dipMs, rest, "inOut"]);
  }
  return keys;
}

/** `frames` with the hold keys of `keys(rest)` spliced into its still hold; `fallback` is the rest of an absent channel. */
function splice(frames: Frames | undefined, fallback: number, ph: Phases, keys: (rest: number) => Key[], what: string): Frames {
  if (!frames) return keys(fallback);
  const rest = kf(ph.introEnd, frames);
  if (frames.some((frame) => frame[0] > ph.introEnd && frame[0] < ph.outroStart) || Math.abs(kf(ph.outroStart, frames) - rest) > 1e-9) {
    throw new Error(`${what} already moves during the hold`);
  }
  const before = frames.filter((frame) => frame[0] <= ph.introEnd);
  const after = frames.filter((frame) => frame[0] >= ph.outroStart);
  const added = keys(rest);
  // The intro's settling key already sits at introEnd at rest: keep it rather than repeat it.
  return [...before, ...(before.at(-1)?.[0] === ph.introEnd ? added.slice(1) : added), ...after];
}

function inRange(value: number, low: number, high: number, what: string): number {
  if (!(value >= low && value <= high)) throw new RangeError(`${what} ${value} is outside ${low}..${high}`);
  return value;
}

/**
 * `pieces` with `motion` added to their reading hold (see the module comment). Only shape pieces move: a text piece never
 * does. Rock needs every piece on one pivot (their hold positions equal), so they turn as one drawing; twinkle needs opaque
 * accents, which may then scale over their neighbours without stacking translucency. Each piece's channels must be still
 * during the hold (intro keys end by `introEnd`, outro keys start at `outroStart`). A hold too short for one cycle returns
 * the pieces unchanged.
 */
export function withHoldMotion<T extends ShapePiece>(pieces: readonly T[], motion: HoldMotion, ph: Phases): T[] {
  const cycles = holdCycles(ph);
  if (cycles.count === 0 || pieces.length === 0) return [...pieces];
  const limit = motion.kind === "twinkle" ? HOLD_MOTION_LIMITS.twinklePieces : HOLD_MOTION_MAX_PIECES;
  if (pieces.length > limit) throw new RangeError(`${motion.kind} moves at most ${limit} pieces, not ${pieces.length}`);
  switch (motion.kind) {
    case "rock": {
      const degrees = inRange(motion.degrees ?? HOLD_MOTION_LIMITS.rockDegrees, 0, HOLD_MOTION_LIMITS.rockDegrees, "rock degrees");
      const pivot = (piece: T) => [piece.track.x ? kf(ph.introEnd, piece.track.x) : 0, piece.track.y ? kf(ph.introEnd, piece.track.y) : 0];
      const [px, py] = pivot(pieces[0]!);
      const apart = pieces.find((piece) => {
        const [x, y] = pivot(piece);
        return Math.abs(x! - px!) > 1e-6 || Math.abs(y! - py!) > 1e-6;
      });
      if (apart) throw new Error(`rock turns pieces about one shared pivot; ${apart.id} has its own (kit/sticker.ts shares one)`);
      return pieces.map((piece) => withTrack(piece, { rz: splice(piece.track.rz, 0, ph, (rest) => swingKeys(cycles, rest, degrees), `${piece.id} rz`) }));
    }
    case "bob": {
      const amplitude = inRange(motion.restHeight, 0, Number.POSITIVE_INFINITY, "bob rest height") * HOLD_MOTION_LIMITS.bobShare;
      // Up first: a floating thing rises.
      return pieces.map((piece) => withTrack(piece, { y: splice(piece.track.y, 0, ph, (rest) => swingKeys(cycles, rest, -amplitude), `${piece.id} y`) }));
    }
    case "twinkle": {
      const low = inRange(motion.low ?? HOLD_MOTION_LIMITS.twinkleLow, HOLD_MOTION_LIMITS.twinkleLow, 1, "twinkle low");
      const delayMs = inRange(motion.delayMs ?? 0, 0, HOLD_MOTION_LIMITS.twinkleMaxDelayMs, "twinkle delay");
      return pieces.map((piece) => {
        const opaque =
          (piece.track.o ? kf(ph.introEnd, piece.track.o) : 1) === 1 && (piece.fill?.alpha ?? 1) === 1 && (piece.stroke?.alpha ?? 1) === 1 && !piece.shadows?.length;
        if (!opaque) throw new Error(`twinkle scales opaque accents only; ${piece.id} is translucent or shadowed`);
        const keys = (rest: number) => twinkleKeys(cycles, rest, low, delayMs);
        return withTrack(piece, { sx: splice(piece.track.sx, 1, ph, keys, `${piece.id} sx`), sy: splice(piece.track.sy, 1, ph, keys, `${piece.id} sy`) });
      });
    }
  }
}

const withTrack = <T extends ShapePiece>(piece: T, channels: Partial<Track>): T => ({ ...piece, track: { ...piece.track, ...channels } });
