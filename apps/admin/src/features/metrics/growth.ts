/**
 * The five growth figures, all from the daily series: what each totals, how it
 * compares with the range before, and what its chart draws.
 */
import type { AdminMetricsDay, AdminSeriesRange } from "@narriflow/validators/admin/metrics";
import { ADMIN_SERIES_RANGE_DAYS } from "@narriflow/validators/admin/metrics";
import { type Bucket, bucketDays, closingOf, isFlat, isWeekly, rangeLabel, runningTotal, splitRange, sumOf } from "../../components/charts/math";
import type { TrendPoint, TrendSeries } from "../../components/charts/trend-chart";
import { type Change, describeChange, formatNumber } from "../../lib/format";
import { compactNumber, compactUsd, formatUsd, usdColumn } from "./format";

export const GROWTH_METRICS = ["mrr", "users", "workspaces", "credits", "subscribers"] as const;
export type GrowthMetric = (typeof GROWTH_METRICS)[number];

/** The next longer range, so one request holds the range and the one before it. A year has none. */
export const SERIES_FOR_RANGE: Readonly<Record<AdminSeriesRange, AdminSeriesRange>> = { "30d": "90d", "90d": "365d", "365d": "365d" };

export const RANGE_NOUN: Readonly<Record<AdminSeriesRange, string>> = { "30d": "30 days", "90d": "90 days", "365d": "year" };

interface Definition {
  label: string;
  kind: "area" | "bars" | "stacked";
  integer: boolean;
  format: (value: number) => string;
  /** For money: a formatter that suits every amount shown together. */
  column?: (values: readonly number[]) => (value: number) => string;
  formatAxis: (value: number) => string;
  series: readonly TrendSeries[];
  /** The figure for a run of days. */
  total: (days: readonly AdminMetricsDay[]) => number;
  /** What one point of the chart draws. */
  point: (days: readonly AdminMetricsDay[]) => Record<string, number>;
  more?: (days: readonly AdminMetricsDay[]) => { label: string; value: string }[];
  change?: (current: number, previous: number) => Change;
  spark: (buckets: readonly Bucket<AdminMetricsDay>[]) => number[];
  /** Over the chart, such as "New users per day". */
  caption: (unit: "day" | "week") => string;
  /** When nothing at all happened. */
  empty: string;
  /** Ranges longer than this are drawn by week; the chart kit's default otherwise. */
  weeklyOver?: (days: readonly AdminMetricsDay[]) => number;
  /** The widest a bar gets, when the chart kit's default reads as a block. */
  maxBarSize?: number;
}

const signed = (value: number) => `${value > 0 ? "+" : ""}${formatNumber(value)}`;

/** A net figure can be zero or negative, so it compares by difference, not percent. */
export function describeDifference(current: number, previous: number): Change {
  const difference = current - previous;
  if (difference === 0) return { direction: "flat", label: "No change" };
  return { direction: difference > 0 ? "up" : "down", label: signed(difference) };
}

function flow(
  label: string,
  field: "signups" | "workspaces" | "creditsUsed",
  noun: string,
): Definition {
  const total = (days: readonly AdminMetricsDay[]) => sumOf(days, (day) => day[field]);
  return {
    label,
    kind: "bars",
    integer: true,
    format: formatNumber,
    formatAxis: compactNumber,
    series: [{ id: "value", label }],
    total,
    point: (days) => ({ value: total(days) }),
    spark: (buckets) => buckets.map((bucket) => total(bucket.days)),
    caption: (unit) => `${label} per ${unit}, UTC`,
    empty: `No ${noun} in this range`,
  };
}

const net = (days: readonly AdminMetricsDay[]) => sumOf(days, (day) => day.newSubscribers - day.lostSubscribers);

export const movement = (days: readonly AdminMetricsDay[]) => ({
  new: sumOf(days, (day) => day.newSubscribers),
  lost: sumOf(days, (day) => day.lostSubscribers),
  upgraded: sumOf(days, (day) => day.upgraded),
  downgraded: sumOf(days, (day) => day.downgraded),
});

/** New above the line, lost below it; upgrades and downgrades are said, not drawn. */
export const MOVEMENT_SERIES: readonly TrendSeries[] = [
  { id: "new", label: "New", tone: "primary" },
  { id: "lost", label: "Lost", tone: "secondary", below: true },
];

export function movementPoint(days: readonly AdminMetricsDay[]) {
  const { new: added, lost, upgraded, downgraded } = movement(days);
  return {
    values: { new: added, lost },
    more: [
      { label: "Upgraded", value: formatNumber(upgraded) },
      { label: "Downgraded", value: formatNumber(downgraded) },
    ],
  };
}

export const GROWTH: Readonly<Record<GrowthMetric, Definition>> = {
  mrr: {
    label: "MRR",
    kind: "area",
    integer: false,
    format: formatUsd,
    column: usdColumn,
    formatAxis: compactUsd,
    series: [{ id: "value", label: "Estimated MRR" }],
    total: (days) => closingOf(days, (day) => day.mrrUsd),
    point: (days) => ({ value: closingOf(days, (day) => day.mrrUsd) }),
    spark: (buckets) => buckets.map((bucket) => closingOf(bucket.days, (day) => day.mrrUsd)),
    caption: (unit) => `Estimated MRR at the end of each ${unit}`,
    empty: "No recurring revenue in this range",
  },
  users: flow("New users", "signups", "new users"),
  workspaces: flow("New workspaces", "workspaces", "new workspaces"),
  credits: flow("Credits used", "creditsUsed", "credits used"),
  subscribers: {
    label: "Net subscribers",
    kind: "stacked",
    integer: true,
    format: formatNumber,
    formatAxis: compactNumber,
    series: MOVEMENT_SERIES,
    total: net,
    point: (days) => movementPoint(days).values,
    more: (days) => movementPoint(days).more,
    change: describeDifference,
    spark: (buckets) => runningTotal(buckets.map((bucket) => net(bucket.days))),
    caption: (unit) => `Subscribers gained and lost per ${unit}`,
    empty: "No subscriber changes in this range",
    // A day with a change or two is a block or a gap: weeks show the movement
    // then, and past a month whatever the days hold.
    weeklyOver: (days) => (days.every((day) => day.newSubscribers < 3 && day.lostSubscribers < 3) ? 0 : 31),
    maxBarSize: 12,
  },
};

/** The figures of every metric for the range, from a series that reaches it. */
export function growthFigures(days: readonly AdminMetricsDay[], range: AdminSeriesRange) {
  const { current, previous } = splitRange(days, ADMIN_SERIES_RANGE_DAYS[range]);
  // A short first week would start every line with a rise.
  const buckets = bucketDays(current).filter((bucket) => !bucket.short);
  return {
    days: current,
    metrics: GROWTH_METRICS.map((id) => {
      const definition = GROWTH[id];
      const total = definition.total(current);
      return {
        id,
        label: definition.label,
        total,
        change: previous ? (definition.change ?? describeChange)(total, definition.total(previous)) : undefined,
        spark: definition.spark(buckets),
      };
    }),
  };
}

/** The points one metric's chart draws over the range's days. */
export function plotBuckets(metric: GrowthMetric, days: readonly AdminMetricsDay[]) {
  const buckets = bucketDays(days, GROWTH[metric].weeklyOver?.(days));
  return { buckets, unit: isWeekly(buckets) ? ("week" as const) : ("day" as const) };
}

export function chartPoints(buckets: readonly Bucket<AdminMetricsDay>[], definition: Pick<Definition, "point" | "more">, now?: Date): TrendPoint[] {
  return buckets.map((bucket) => ({
    key: bucket.key,
    title: rangeLabel(bucket, now),
    partial: bucket.partial,
    short: bucket.short,
    values: definition.point(bucket.days),
    more: definition.more?.(bucket.days),
  }));
}

/** Nothing drawn anywhere: the chart would be an empty box. */
export const isAllZero = (points: readonly TrendPoint[]): boolean =>
  points.every((point) => Object.values(point.values).every((value) => value === 0));

/** "$127 throughout" under a line that never moves. */
export function flatCaption(points: readonly TrendPoint[], format: (value: number) => string): string | null {
  const values = points.map((point) => point.values.value ?? 0);
  return isFlat(values) ? `${format(values[0] as number)} throughout` : null;
}
