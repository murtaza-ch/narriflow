import { type Ease, ease } from "@narriflow/caption-scene";
import type { ParsedGraphicNumber } from "@narriflow/validators";

/**
 * Numeric formatting and count-ups. Formatting is locale-independent (a `.` decimal point, `,`
 * thousands), so the Studio and the worker print the same strings. A count-up is a short run of whole
 * text states (at most 24), each its own text piece, so the export writes a bounded number of events.
 */

/** Most text states one count-up draws. */
export const COUNT_UP_MAX_STATES = 24;
/** Shortest a state lasts, ms: about one frame at 24 fps, so no state is skipped by the export grid. */
const MIN_STATE_MS = 42;

/** `value` with `decimals` places and, when `grouping`, commas every three integer digits. */
export function formatGraphicNumber(value: number, decimals: number, grouping: boolean): string {
  const places = Math.max(0, Math.min(6, Math.floor(decimals)));
  const fixed = Math.abs(value).toFixed(places);
  const [whole, fraction] = fixed.split(".") as [string, string | undefined];
  const grouped = grouping ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : whole;
  const negative = value < 0 && Number(fixed) !== 0;
  return `${negative ? "-" : ""}${grouped}${fraction !== undefined ? `.${fraction}` : ""}`;
}

/** The whole text of a parsed number at `value`: its own prefix and suffix, the number formatted as typed. */
export const numberText = (parsed: ParsedGraphicNumber, value: number): string =>
  `${parsed.prefix}${formatGraphicNumber(value, parsed.decimals, parsed.grouping)}${parsed.suffix}`;

export interface TextState {
  readonly text: string;
  readonly fromMs: number;
  readonly toMs: number;
}

export interface CountUpOptions {
  /** When the count starts and how long it runs, ms. */
  readonly startMs: number;
  readonly durMs: number;
  /** When the last state ends (the graphic's end, usually), ms. */
  readonly endMs: number;
  /** Value the count starts from (default 0). */
  readonly from?: number;
  readonly ease?: Ease;
  readonly maxStates?: number;
  /** Wraps each state's text (a family's own prefix and suffix fields). */
  readonly wrap?: (text: string) => string;
}

/**
 * The text states of a count-up to `parsed` (or the plain `text` when it holds no number): at most
 * 24 consecutive windows from `startMs` to `endMs`, eased, the last one the final text. Equal
 * neighbours merge, so "3" counts 0, 1, 2, 3 rather than repeating.
 */
export function countUp(text: string, parsed: ParsedGraphicNumber | null, options: CountUpOptions): TextState[] {
  const wrap = options.wrap ?? ((value: string) => value);
  const finalText = wrap(text);
  if (!parsed || options.durMs <= 0) return [{ text: finalText, fromMs: options.startMs, toMs: options.endMs }];
  const limit = Math.max(1, Math.min(options.maxStates ?? COUNT_UP_MAX_STATES, COUNT_UP_MAX_STATES));
  const count = Math.max(1, Math.min(limit, Math.floor(options.durMs / MIN_STATE_MS)));
  const from = options.from ?? 0;
  const states: TextState[] = [];
  for (let index = 0; index < count; index++) {
    const last = index === count - 1;
    const p = count === 1 ? 1 : index / (count - 1);
    const stateText = last ? finalText : wrap(numberText(parsed, from + (parsed.value - from) * ease(options.ease ?? "out", p)));
    const fromMs = options.startMs + (options.durMs * index) / count;
    const previous = states[states.length - 1];
    if (previous && previous.text === stateText) continue;
    if (previous) states[states.length - 1] = { ...previous, toMs: fromMs };
    states.push({ text: stateText, fromMs, toMs: options.endMs });
  }
  return states;
}

/** Most digit positions a rolling ticket animates, states per position, and pieces in all. */
export const ROLLING_MAX_POSITIONS = 6;
export const ROLLING_STATES_PER_POSITION = 12;
export const ROLLING_MAX_PIECES = 72;

/** One piece run of a rolling ticket: a rolling digit, or a run of graphemes that hold still. */
export interface RollingRun {
  /** Index of the run's first grapheme in the final text (families measure the text before it to place the run). */
  readonly index: number;
  readonly final: string;
  /** True for a rolling digit. */
  readonly rolling: boolean;
  /** The run's text states in order, the last being `final`. A still run has one. */
  readonly states: readonly TextState[];
}

/**
 * A rolling digit ticket: the last `ROLLING_MAX_POSITIONS` digits of `text` each cycle through digit
 * states and settle on their final digit, staggered so the rightmost settles last. Every other
 * grapheme holds still, merged into runs (one piece per run). The total piece count, still runs plus
 * every rolling state, never exceeds `ROLLING_MAX_PIECES` whatever the input: still runs are counted
 * first and the rolling positions share what is left (at most 12 states each).
 */
export function rollingDigits(text: string, options: { readonly startMs: number; readonly durMs: number; readonly endMs: number; readonly staggerShare?: number }): RollingRun[] {
  const parts = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map((segment) => segment.segment);
  const digitIndexes = parts.flatMap((part, index) => (/^\d$/.test(part) ? [index] : []));
  const rolling = new Set(digitIndexes.slice(-ROLLING_MAX_POSITIONS));
  const runs: { index: number; final: string; rolling: boolean }[] = [];
  parts.forEach((part, index) => {
    const last = runs[runs.length - 1];
    if (rolling.has(index)) runs.push({ index, final: part, rolling: true });
    else if (last && !last.rolling) last.final += part;
    else runs.push({ index, final: part, rolling: false });
  });
  const stillRuns = runs.filter((run) => !run.rolling).length;
  const positions = runs.length - stillRuns;
  const perPosition = positions === 0 ? 0 : Math.min(ROLLING_STATES_PER_POSITION, Math.floor((ROLLING_MAX_PIECES - stillRuns) / positions));
  const stagger = options.staggerShare ?? 0.35;
  let position = -1;
  return runs.map((run): RollingRun => {
    if (!run.rolling) return { ...run, states: [{ text: run.final, fromMs: options.startMs, toMs: options.endMs }] };
    position++;
    // The leftmost rolling digit settles first; each later one runs a little longer.
    const share = positions === 1 ? 1 : 1 - stagger + (stagger * position) / (positions - 1);
    const runMs = options.durMs * share;
    const steps = Math.max(1, Math.min(perPosition, Math.floor(runMs / MIN_STATE_MS)));
    const digit = Number(run.final);
    const states: TextState[] = [];
    for (let step = 0; step < steps; step++) {
      // Count up to the final digit, wrapping through 9 → 0, so the last state is the final digit.
      const value = (digit - (steps - 1 - step) + 10 * ROLLING_STATES_PER_POSITION) % 10;
      const fromMs = options.startMs + (runMs * step) / steps;
      states.push({ text: String(value), fromMs, toMs: step === steps - 1 ? options.endMs : options.startMs + (runMs * (step + 1)) / steps });
    }
    return { ...run, states };
  });
}
