/**
 * A graphic's three phases: intro, a still reading hold, outro. Every family times its motion from
 * these, so a short graphic compresses its intro and outro instead of losing its hold.
 */

export interface Phases {
  readonly fromMs: number;
  readonly toMs: number;
  /** The intro runs `[fromMs, introEnd)`. */
  readonly introMs: number;
  readonly introEnd: number;
  /** The outro runs `[outroStart, toMs)`. */
  readonly outroMs: number;
  readonly outroStart: number;
}

/** At least this share of a graphic is the still hold, however short the graphic. */
const MIN_HOLD_SHARE = 0.4;

/**
 * The phases of a graphic on `[fromMs, toMs)`. When the intro and outro would leave less than 40% of
 * the graphic as hold, both shrink by the same factor (a 1 s graphic with a 600 ms intro and a 300 ms
 * outro gets 400 ms and 200 ms).
 */
export function phases(fromMs: number, toMs: number, timing: { readonly introMs: number; readonly outroMs: number }): Phases {
  const total = Math.max(0, toMs - fromMs);
  const wanted = timing.introMs + timing.outroMs;
  const room = total * (1 - MIN_HOLD_SHARE);
  const factor = wanted > room && wanted > 0 ? room / wanted : 1;
  const introMs = timing.introMs * factor;
  const outroMs = timing.outroMs * factor;
  return { fromMs, toMs, introMs, introEnd: fromMs + introMs, outroMs, outroStart: toMs - outroMs };
}

/** The time `fraction` (0..1) of the way through the intro. */
export const introAt = (ph: Phases, fraction: number): number => ph.fromMs + ph.introMs * fraction;

/** The time `fraction` (0..1) of the way through the outro. */
export const outroAt = (ph: Phases, fraction: number): number => ph.outroStart + ph.outroMs * fraction;

/**
 * A window inside the intro as fractions of it: `[introAt(start), introAt(end))`. Families write their
 * choreography in fractions, so compression keeps the relative order of every reveal.
 */
export const introSpan = (ph: Phases, start: number, end: number): { readonly startMs: number; readonly durMs: number } => ({
  startMs: introAt(ph, start),
  durMs: ph.introMs * (end - start),
});

export const outroSpan = (ph: Phases, start: number, end: number): { readonly startMs: number; readonly durMs: number } => ({
  startMs: outroAt(ph, start),
  durMs: ph.outroMs * (end - start),
});

/** The `index`th of a staggered run: `step` fraction apart, never past `last`. */
export const stagger = (first: number, step: number, index: number, last: number): number => Math.min(last, first + step * index);
