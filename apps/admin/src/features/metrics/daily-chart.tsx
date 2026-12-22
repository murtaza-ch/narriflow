import { Chart, useChart } from "@chakra-ui/charts";
import type { AdminMetricsDay } from "@narriflow/validators/admin/metrics";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, Tooltip, XAxis, YAxis } from "recharts";
import { ChartCard } from "../../components/chart-card";
import { formatNumber } from "../../lib/format";
import { compactNumber, compactUsd, formatDay, formatUsd } from "./format";

export type DayField = Exclude<keyof AdminMetricsDay, "date">;

/** Fixed order, validated for colour vision in both colour modes. */
const SERIES_COLORS = ["blue.600", "orange.600", "teal.600", "purple.600"] as const;

export interface DailyChartProps {
  title: string;
  description?: string;
  days: readonly AdminMetricsDay[] | undefined;
  /** At most four. */
  series: readonly { field: DayField; label: string }[];
  /** `stack` for parts of one total; `line` for levels and unrelated series. */
  kind: "line" | "stack";
  unit?: "usd";
  loading: boolean;
  error?: unknown;
  onRetry: () => void;
}

/** One value per UTC day. */
export function DailyChart({ title, description, days = [], series, kind, unit, loading, error, onRetry }: DailyChartProps) {
  const format = unit === "usd" ? formatUsd : formatNumber;
  const empty = days.every((day) => series.every(({ field }) => day[field] === 0));

  return (
    <ChartCard
      title={title}
      description={description}
      loading={loading}
      error={error}
      onRetry={onRetry}
      table={{
        columns: ["Day", ...series.map((item) => item.label)],
        rows: empty ? [] : days.map((day) => [formatDay(day.date), ...series.map(({ field }) => format(day[field]))]),
      }}
    >
      <Plot days={days} series={series} kind={kind} unit={unit} />
    </ChartCard>
  );
}

function Plot({ days, series, kind, unit }: Pick<DailyChartProps, "series" | "kind" | "unit"> & { days: readonly AdminMetricsDay[] }) {
  const chart = useChart<AdminMetricsDay>({
    data: [...days],
    series: series.map(({ field, label }, index) => ({ name: field, label, color: SERIES_COLORS[index] })),
  });
  const format = unit === "usd" ? formatUsd : formatNumber;
  const Frame = kind === "line" ? LineChart : BarChart;

  return (
    <Chart.Root h="56" aspectRatio="auto" chart={chart}>
      <Frame responsive data={chart.data} barCategoryGap="20%">
        <CartesianGrid stroke={chart.color("border.subtle")} vertical={false} />
        <XAxis
          dataKey={chart.key("date")}
          tickFormatter={formatDay}
          minTickGap={24}
          axisLine={false}
          tickLine={false}
          stroke={chart.color("fg.muted")}
        />
        <YAxis
          width={44}
          allowDecimals={unit === "usd"}
          tickFormatter={unit === "usd" ? compactUsd : compactNumber}
          axisLine={false}
          tickLine={false}
          stroke={chart.color("fg.muted")}
        />
        <Tooltip
          cursor={kind === "stack" ? { fill: chart.color("bg.soft") } : { stroke: chart.color("border.emphasized") }}
          isAnimationActive={false}
          // Chakra calls this before anything is pointed at, with the word "value" for a label.
          labelFormatter={(label, payload) => (payload.length > 0 ? formatDay(String(label)) : "")}
          content={<Chart.Tooltip formatter={(value) => format(Number(value))} />}
        />
        {series.length > 1 ? <Legend content={<Chart.Legend />} /> : null}
        {chart.series.map((item, index) =>
          kind === "line" ? (
            <Line
              key={item.name}
              dataKey={chart.key(item.name)}
              stroke={chart.color(item.color)}
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4 }}
              isAnimationActive={false}
            />
          ) : (
            <Bar
              key={item.name}
              dataKey={chart.key(item.name)}
              stackId="day"
              fill={chart.color(item.color)}
              // A surface gap between segments, where the bars are wide enough to keep one.
              stroke={series.length > 1 && days.length <= 31 ? chart.color("bg.panel") : undefined}
              radius={index === chart.series.length - 1 ? [4, 4, 0, 0] : 0}
              maxBarSize={24}
              isAnimationActive={false}
            />
          ),
        )}
      </Frame>
    </Chart.Root>
  );
}
