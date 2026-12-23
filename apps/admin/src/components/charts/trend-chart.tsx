import { Chart, useChart } from "@chakra-ui/charts";
import { Box, Flex, Text, useBreakpointValue } from "@chakra-ui/react";
import { useId, useRef } from "react";
import { Area, Bar, BarChart, type BarShapeProps, CartesianGrid, ComposedChart, Line, Rectangle, ReferenceLine, Tooltip, XAxis, YAxis } from "recharts";
import { chartVars, type ChartTone, toneColor } from "./colors";
import { Swatch } from "./legend";
import { valueTicks } from "./math";

export interface TrendSeries {
  id: string;
  label: string;
  tone?: ChartTone;
  /** Drawn under the zero line. Its values are still given as positive counts. */
  below?: boolean;
}

export interface TrendPoint {
  /** Unique along the axis, such as the first day of the bucket. */
  key: string;
  /** The date, as the readout heads it. */
  title: string;
  /** Still being counted: hatched or dashed, and "so far" in the readout. */
  partial?: boolean;
  /** Covers less time than the other points: a hatched bar. */
  short?: boolean;
  values: Readonly<Record<string, number>>;
  /** Figures the readout lists that are not drawn. */
  more?: readonly { label: string; value: string }[];
}

export interface TrendChartProps {
  points: readonly TrendPoint[];
  series: readonly TrendSeries[];
  /** `area` and `line` for levels; `bars` and `stacked` for flows. */
  kind: "area" | "line" | "bars" | "stacked";
  format: (value: number) => string;
  /** Axis labels, when they are shorter than the readout's. */
  formatAxis?: (value: number) => string;
  /** Counts: no fractional lines. */
  integer?: boolean;
  /** The keys to label, on wide and on narrow screens. */
  ticks: { wide: readonly string[]; narrow: readonly string[] };
  tickText: (key: string) => string;
  height?: { base: string; md: string };
  /** The widest a bar gets. */
  maxBarSize?: number;
  label: string;
  /** A click on a point, or Enter on the one the arrow keys reached. */
  onSelect?: (key: string) => void;
}

/** Each drawn row: the point's index, and each series three ways (all, over, so far). */
type Row = Record<string, string | number | null> & { key: string; index: number };

const solid = (id: string) => `${id}__solid`;
const soFar = (id: string) => `${id}__sofar`;

function toRows(points: readonly TrendPoint[], series: readonly TrendSeries[]): Row[] {
  return points.map((point, index) => {
    const row: Row = { key: point.key, index };
    for (const { id, below } of series) {
      const value = (point.values[id] ?? 0) * (below ? -1 : 1);
      row[id] = value;
      row[solid(id)] = point.partial ? null : value;
      // Starts at the last finished point, so the dashes join the line.
      row[soFar(id)] = point.partial || points[index + 1]?.partial ? value : null;
    }
    return row;
  });
}

/** What the axis has to hold: the stacks above and below zero, or every value. */
function extremes(points: readonly TrendPoint[], series: readonly TrendSeries[], stacked: boolean): number[] {
  return points.flatMap((point) => {
    const values = series.map(({ id, below }) => (point.values[id] ?? 0) * (below ? -1 : 1));
    if (!stacked) return values;
    return [
      values.filter((value) => value > 0).reduce((a, b) => a + b, 0),
      values.filter((value) => value < 0).reduce((a, b) => a + b, 0),
    ];
  });
}

export function TrendChart({
  points,
  series,
  kind,
  format,
  formatAxis = format,
  integer = false,
  ticks,
  tickText,
  height = { base: "180px", md: "280px" },
  maxBarSize = 24,
  label,
  onSelect,
}: TrendChartProps) {
  // The point under the crosshair, for the keyboard.
  const active = useRef(-1);
  const select = (index: number) => {
    const point = points[index];
    if (point) onSelect?.(point.key);
  };
  const gradient = useId().replaceAll(":", "");
  const narrow = useBreakpointValue({ base: true, md: false }) ?? false;
  const chart = useChart<Row>({ data: toRows(points, series), series: [] });
  const bars = kind === "bars" || kind === "stacked";
  const yTicks = valueTicks(extremes(points, series, kind === "stacked"), integer);
  const panel = chart.color("bg.panel");
  // Only a bar chart draws its hover as a band; the composed one draws the crosshair.
  const Frame = bars ? BarChart : ComposedChart;

  return (
    <Chart.Root
      chart={chart}
      h={height}
      aspectRatio="auto"
      role="group"
      aria-label={label}
      onKeyDown={onSelect ? (event) => event.key === "Enter" && select(active.current) : undefined}
      css={{
        ...chartVars,
        ...(onSelect ? { "& .recharts-wrapper": { cursor: "pointer" } } : {}),
        "& .recharts-surface:focus-visible": { outline: "2px solid {colors.accent.solid}", outlineOffset: "2px" },
      }}
    >
      <Frame responsive data={chart.data} stackOffset="sign" barCategoryGap="24%" margin={{ top: 8, right: 4, bottom: 0, left: 0 }} style={{ width: "100%", height: "100%" }} onClick={onSelect ? (state) => select(Number(state.activeTooltipIndex ?? -1)) : undefined}>
        <defs>
          {series.map((item) => (
            <linearGradient key={item.id} id={`${gradient}-${item.id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={toneColor(item.tone ?? "primary")} stopOpacity={0.14} />
              <stop offset="100%" stopColor={toneColor(item.tone ?? "primary")} stopOpacity={0} />
            </linearGradient>
          ))}
          {bars
            ? series.map((item) => (
                <pattern key={item.id} id={`${gradient}-${item.id}-hatch`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <rect width="6" height="6" fill={panel} />
                  <rect width="6" height="6" fill={toneColor(item.tone ?? "primary")} fillOpacity={0.35} />
                  <rect width="3" height="6" fill={toneColor(item.tone ?? "primary")} />
                </pattern>
              ))
            : null}
        </defs>
        <CartesianGrid stroke={chart.color("border.subtle")} vertical={false} />
        <XAxis
          dataKey="key"
          ticks={[...(narrow ? ticks.narrow : ticks.wide)]}
          interval={0}
          tickFormatter={tickText}
          axisLine={false}
          tickLine={false}
          tickMargin={8}
          stroke={chart.color("fg.muted")}
        />
        <YAxis
          width="auto"
          ticks={yTicks}
          // A short plot would drop lines, zero among them.
          interval={0}
          domain={[yTicks[0] as number, yTicks[yTicks.length - 1] as number]}
          tickFormatter={(value: number) => (value < 0 ? `-${formatAxis(-value)}` : formatAxis(value))}
          axisLine={false}
          tickLine={false}
          tickMargin={8}
          stroke={chart.color("fg.muted")}
        />
        {(yTicks[0] as number) < 0 ? <ReferenceLine y={0} stroke={chart.color("border.emphasized")} /> : null}
        <Tooltip
          isAnimationActive={false}
          cursor={bars ? { fill: chart.color("bg.soft"), stroke: "none" } : { stroke: chart.color("border.emphasized"), strokeWidth: 1 }}
          offset={12}
          content={({ active: shown, payload }) => {
            const index = shown ? ((payload[0]?.payload as Row | undefined)?.index ?? -1) : -1;
            active.current = index;
            const point = points[index];
            return point ? <Readout point={point} series={series} format={format} /> : null;
          }}
        />
        {series.map((item, position) => {
          const color = toneColor(item.tone ?? "primary");
          if (bars) {
            const top = kind === "bars" || item.below || position === series.filter((other) => !other.below).length - 1;
            return (
              <Bar
                key={item.id}
                dataKey={item.id}
                stackId={kind === "stacked" ? "stack" : undefined}
                fill={color}
                maxBarSize={maxBarSize}
                radius={top ? [3, 3, 0, 0] : 0}
                // A gap of surface between the parts of a stack, where the bars are wide enough to keep one.
                stroke={kind === "stacked" && points.length <= 31 ? panel : undefined}
                isAnimationActive={false}
                // A tap arrives before the chart knows which point is active, so the bar names its own.
                onClick={
                  onSelect
                    ? (data, _, event) => {
                        event.stopPropagation();
                        select((data.payload as Row).index);
                      }
                    : undefined
                }
                shape={(props: BarShapeProps) => {
                  const point = points[(props.payload as Row).index];
                  return <Rectangle {...props} fill={point?.partial || point?.short ? `url(#${gradient}-${item.id}-hatch)` : color} />;
                }}
              />
            );
          }
          const curve = { type: "step" as const, stroke: color, strokeWidth: 2, dot: false, activeDot: false, isAnimationActive: false };
          return [
            <Area
              key={item.id}
              dataKey={item.id}
              type="step"
              stroke="none"
              fill={kind === "area" ? `url(#${gradient}-${item.id})` : "none"}
              activeDot={{ r: 4, fill: color, stroke: panel, strokeWidth: 2 }}
              isAnimationActive={false}
            />,
            <Line key={solid(item.id)} dataKey={solid(item.id)} {...curve} />,
            <Line key={soFar(item.id)} dataKey={soFar(item.id)} strokeDasharray="3 3" {...curve} />,
          ];
        })}
      </Frame>
    </Chart.Root>
  );
}

/** The card beside the crosshair: the date, then every series. */
function Readout({ point, series, format }: { point: TrendPoint; series: readonly TrendSeries[]; format: (value: number) => string }) {
  return (
    <Box bg="bg.raised" borderWidth="1px" borderColor="border.card" borderRadius="8px" px="3" py="2" minW="176px" fontSize="12px" lineHeight="20px">
      <Flex justify="space-between" gap="4" color="fg.muted" mb="0.5">
        <Text>{point.title}</Text>
        {point.partial ? <Text>so far</Text> : null}
      </Flex>
      {series.map((item) => (
        <ReadoutRow key={item.id} label={item.label} value={format(point.values[item.id] ?? 0)} tone={item.tone ?? "primary"} />
      ))}
      {point.more?.map((item) => <ReadoutRow key={item.label} label={item.label} value={item.value} />)}
    </Box>
  );
}

function ReadoutRow({ label, value, tone }: { label: string; value: string; tone?: ChartTone }) {
  return (
    <Flex align="center" gap="2">
      {tone ? <Swatch tone={tone} /> : <Box boxSize="8px" />}
      <Text color="fg.muted" flex="1">
        {label}
      </Text>
      <Text fontWeight="600" fontVariantNumeric="tabular-nums">
        {value}
      </Text>
    </Flex>
  );
}
