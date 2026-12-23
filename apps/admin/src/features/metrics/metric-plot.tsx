/** One growth figure over time: the chart, its table, or one line saying nothing happened. */
import type { AdminMetricsDay } from "@narriflow/validators/admin/metrics";
import { dateTicks, labelsByMonth, tickLabel } from "../../components/charts/math";
import { ChartEmpty } from "../../components/charts/legend";
import { TableView } from "../../components/charts/table-view";
import { TrendChart } from "../../components/charts/trend-chart";
import { chartPoints, GROWTH, type GrowthMetric, isAllZero, plotBuckets } from "./growth";

export function MetricPlot({
  metric,
  days,
  asTable,
  height,
}: {
  metric: GrowthMetric;
  /** The range's days, oldest first, the last one today. */
  days: readonly AdminMetricsDay[];
  asTable: boolean;
  height: { base: string; md: string };
}) {
  const definition = GROWTH[metric];
  const { buckets, unit } = plotBuckets(metric, days);
  const points = chartPoints(buckets, definition);
  if (isAllZero(points) && points.every((point) => point.more?.every((item) => item.value === "0") ?? true)) {
    return <ChartEmpty>{definition.empty}</ChartEmpty>;
  }

  const format = definition.column?.(points.flatMap((point) => Object.values(point.values))) ?? definition.format;

  if (asTable) {
    const extra = points[0]?.more?.map((item) => item.label) ?? [];
    return (
      <TableView
        label={definition.label}
        height={height}
        columns={[unit === "week" ? "Week" : "Day", ...definition.series.map((item) => item.label), ...extra]}
        // Newest first: today is what is looked up.
        rows={[...points].reverse().map((point) => [
          point.partial ? `${point.title} (so far)` : point.title,
          ...definition.series.map((item) => format(point.values[item.id] ?? 0)),
          ...(point.more?.map((item) => item.value) ?? []),
        ])}
      />
    );
  }

  const byKey = new Map(buckets.map((bucket) => [bucket.key, bucket]));
  return (
    <TrendChart
      label={definition.label}
      kind={definition.kind}
      series={definition.series}
      points={points}
      integer={definition.integer}
      format={format}
      formatAxis={definition.formatAxis}
      height={height}
      maxBarSize={definition.maxBarSize}
      ticks={{ wide: dateTicks(buckets, false), narrow: dateTicks(buckets, true) }}
      tickText={(key) => {
        const bucket = byKey.get(key);
        return bucket ? tickLabel(bucket, labelsByMonth(buckets)) : "";
      }}
    />
  );
}
