/** The figures behind the Outcomes chart. */
import type { AdminJobHistory } from "@narriflow/validators/admin/jobs";
import type { TrendPoint, TrendSeries } from "../../components/charts/trend-chart";
import { dateTicks } from "../../components/charts/math";
import { formatDay, formatNumber } from "../../lib/format";

/** Failures sit on the baseline, so days compare. */
export const OUTCOME_SERIES: readonly TrendSeries[] = [
  { id: "failed", label: "Failed", tone: "danger" },
  { id: "completed", label: "Completed", tone: "primary" },
  { id: "other", label: "Not finished", tone: "tertiary" },
];

export interface OutcomeTotals {
  failed: number;
  total: number;
}

export function totals(history: AdminJobHistory): OutcomeTotals {
  return history.buckets.reduce(
    (sum, bucket) => ({
      failed: sum.failed + bucket.failed,
      total: sum.total + bucket.failed + bucket.completed + bucket.other,
    }),
    { failed: 0, total: 0 },
  );
}

/** "12 of 340 failed" and its share. */
export function headline({ failed, total }: OutcomeTotals): { count: string; share: string | null } {
  if (failed === 0) return { count: `None of ${formatNumber(total)} failed`, share: null };
  const percent = (failed / total) * 100;
  const shown = percent < 10 ? percent.toFixed(1).replace(/\.0$/, "") : percent.toFixed(0);
  return { count: `${formatNumber(failed)} of ${formatNumber(total)} failed`, share: `${shown}%` };
}

/** A phone has room for about five dates: every other one, keeping today. */
const thinned = (keys: readonly string[]) =>
  keys.length > 5 ? keys.filter((_, index) => (keys.length - 1 - index) % 2 === 0) : keys;

const hour = (at: string) => `${at.slice(11, 13)}:00`;
const day = (at: string) => formatDay(new Date(at));

export function outcomeChart(history: AdminJobHistory) {
  const hourly = history.range === "24h";
  const last = history.buckets.length - 1;
  // A day's key is its date, which is what the shared date ticks read.
  const keyOf = (at: string) => (hourly ? at : at.slice(0, 10));
  const points: TrendPoint[] = history.buckets.map((bucket, index) => ({
    key: keyOf(bucket.at),
    title: hourly ? `${day(bucket.at)}, ${hour(bucket.at)} UTC` : day(bucket.at),
    partial: index === last,
    values: { failed: bucket.failed, completed: bucket.completed, other: bucket.other },
  }));

  const days = points.map(({ key }) => ({ key, from: key, to: key }));
  const everyNth = (step: number) =>
    history.buckets.filter((bucket) => Number(bucket.at.slice(11, 13)) % step === 0).map((bucket) => bucket.at);
  const ticks = hourly
    ? { wide: everyNth(3), narrow: everyNth(6) }
    : { wide: dateTicks(days, false), narrow: thinned(dateTicks(days, true)) };

  return { points, ticks, tickText: hourly ? hour : day };
}
