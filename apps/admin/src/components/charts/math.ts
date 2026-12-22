/** The arithmetic behind the charts: buckets, ticks, dates and share. */
import { formatDay } from "../../lib/format";

const DAY_MS = 86_400_000;
/** Longer ranges than this are drawn one point per week. */
const WEEKLY_OVER_DAYS = 92;

export interface Bucket<Day> {
  /** The first day of the bucket, `YYYY-MM-DD`. */
  key: string;
  from: string;
  to: string;
  /** Holds today, so it is not over. */
  partial: boolean;
  /** The days left over at the start: fewer than the other buckets hold. */
  short: boolean;
  /** Oldest first, never empty. */
  days: readonly Day[];
}

/**
 * One point per day, or per 7 days for ranges longer than `weeklyOver`. Weeks
 * are counted back from today; the days left over make a short first bucket, so
 * no total loses a day and no bar holds more than a week. The last day is today.
 */
export function bucketDays<Day extends { date: string }>(days: readonly Day[], weeklyOver = WEEKLY_OVER_DAYS): Bucket<Day>[] {
  const size = days.length > weeklyOver ? 7 : 1;
  const count = Math.ceil(days.length / size);
  return Array.from({ length: count }, (_, index) => {
    const end = days.length - (count - 1 - index) * size;
    const slice = days.slice(Math.max(0, end - size), end);
    const first = slice[0] as Day;
    const last = slice[slice.length - 1] as Day;
    return { key: first.date, from: first.date, to: last.date, partial: index === count - 1, short: slice.length < size, days: slice };
  });
}

/** A flow over some days, such as signups. */
export const sumOf = <Day>(days: readonly Day[], value: (day: Day) => number): number =>
  days.reduce((total, day) => total + value(day), 0);

/** A balance over some days, such as MRR: what it was at the end. */
export function closingOf<Day>(days: readonly Day[], value: (day: Day) => number): number {
  const last = days[days.length - 1];
  return last ? value(last) : 0;
}

export function runningTotal(values: readonly number[]): number[] {
  let total = 0;
  return values.map((value) => (total += value));
}

/** The last `length` days, and the `length` before them when the series reaches that far. */
export function splitRange<Day>(days: readonly Day[], length: number): { current: Day[]; previous: Day[] | null } {
  return {
    current: days.slice(-length),
    previous: days.length >= length * 2 ? days.slice(-length * 2, -length) : null,
  };
}

/** `part` of `total` between 0 and 1. Nothing has no share of nothing. */
export function share(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(1, Math.max(0, part / total));
}

/** A line that never moves and is not zero. A chart says so instead of looking broken. */
export function isFlat(values: readonly number[]): boolean {
  return values.length > 1 && values[0] !== 0 && values.every((value) => value === values[0]);
}

function niceStep(raw: number, integer: boolean): number {
  const power = 10 ** Math.floor(Math.log10(raw));
  const steps = integer && power < 10 ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10];
  const step = (steps.find((candidate) => candidate * power >= raw) ?? 10) * power;
  return integer ? Math.max(1, step) : step;
}

/**
 * The values of the horizontal lines: round steps, always through zero, at most
 * five of them above it. Counts never get fractional ones.
 */
export function valueTicks(values: readonly number[], integer: boolean): number[] {
  const top = Math.max(0, ...values);
  const bottom = Math.min(0, ...values);
  if (top === 0 && bottom === 0) return [0, 1];
  const step = niceStep((top - bottom) / 4, integer);
  const first = Math.floor(bottom / step + 1e-9);
  const last = Math.ceil(top / step - 1e-9);
  // `+ 0` turns -0 into 0.
  return Array.from({ length: last - first + 1 }, (_, index) => Number(((first + index) * step).toPrecision(12)) + 0);
}

const at = (date: string) => new Date(`${date}T00:00:00.000Z`);

/** Weeks spanning more days than this are too many to date one by one. */
const MONTH_LABELS_OVER_DAYS = 45;

const spanOf = (buckets: readonly Pick<Bucket<unknown>, "from" | "to">[]) => {
  const first = buckets[0];
  const last = buckets[buckets.length - 1];
  return first && last ? Math.round((at(last.to).getTime() - at(first.from).getTime()) / DAY_MS) + 1 : 0;
};

export const isWeekly = (buckets: readonly Pick<Bucket<unknown>, "from" | "to">[]): boolean =>
  buckets.some((bucket) => bucket.from !== bucket.to);

/** Many weeks are labelled by month; a few, or days, by date. */
export const labelsByMonth = (buckets: readonly Pick<Bucket<unknown>, "from" | "to">[]): boolean =>
  isWeekly(buckets) && spanOf(buckets) > MONTH_LABELS_OVER_DAYS;

/**
 * The buckets to label, on round dates so two charts of one range agree:
 * Mondays for a month, the 1st and 15th for a quarter, month starts for many
 * weeks, every week for a few. A narrow screen gets about half as many days.
 */
export function dateTicks(buckets: readonly Pick<Bucket<unknown>, "key" | "from" | "to">[], narrow: boolean): string[] {
  if (buckets.length === 0) return [];
  const span = spanOf(buckets);

  if (isWeekly(buckets)) {
    if (!labelsByMonth(buckets)) return buckets.map((bucket) => bucket.key);
    // Every month up to a quarter; every second one, or fourth, over a year.
    const apart = span <= WEEKLY_OVER_DAYS ? 1 : narrow ? 4 : 2;
    return buckets
      .filter((bucket) => {
        const starts = bucket.from.slice(0, 7) !== bucket.to.slice(0, 7) || at(bucket.from).getUTCDate() === 1;
        return starts && at(bucket.to).getUTCMonth() % apart === 0;
      })
      .map((bucket) => bucket.key);
  }
  if (span <= 10) return buckets.map((bucket) => bucket.key);
  if (span <= 31) {
    const mondays = buckets.filter((bucket) => at(bucket.key).getUTCDay() === 1).map((bucket) => bucket.key);
    return narrow ? mondays.filter((_, index) => index % 2 === 0) : mondays;
  }
  return buckets
    .filter((bucket) => {
      const day = at(bucket.key).getUTCDate();
      return day === 1 || (!narrow && day === 15);
    })
    .map((bucket) => bucket.key);
}

/** How a tick reads: its month, or its first day. */
export function tickLabel(bucket: Pick<Bucket<unknown>, "from" | "to">, byMonth: boolean): string {
  return byMonth ? MONTH.format(at(bucket.to)) : formatDay(at(bucket.from));
}

const MONTH = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" });

/** A day, or the first and last of several, from `YYYY-MM-DD`. */
export function rangeLabel({ from, to }: { from: string; to: string }, now: Date = new Date()): string {
  return from === to ? formatDay(at(from), now) : `${formatDay(at(from), now)} – ${formatDay(at(to), now)}`;
}
