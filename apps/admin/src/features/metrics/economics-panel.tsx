import { Box, Flex, Grid, Heading, Text } from "@chakra-ui/react";
import { Bone } from "@narriflow/ui/components/page-loading";
import { ADMIN_REVENUE_WINDOWS, type AdminMetricsDay, type AdminMetricsOverview } from "@narriflow/validators/admin/metrics";
import { useState } from "react";
import { ChartEmpty, Legend } from "../../components/charts/legend";
import { bucketDays, dateTicks, rangeLabel, share, tickLabel } from "../../components/charts/math";
import { RankedBars } from "../../components/charts/ranked-bars";
import { SplitMeter } from "../../components/charts/split-meter";
import { TableToggle, TableView } from "../../components/charts/table-view";
import { TrendChart, type TrendSeries } from "../../components/charts/trend-chart";
import { ErrorState } from "../../components/error-state";
import { type Metric, MetricStrip, Partial } from "../../components/metric-strip";
import { Panel } from "../../components/panel";
import { describeChange, formatNumber } from "../../lib/format";
import { WindowPicker, windowName } from "./controls";
import { compactUsd, costChange, formatPercent, formatUsd, usdColumn } from "./format";
import { isPartial, MARGIN_SECTIONS, PARTIAL_WHY } from "./retention";
import type { RevenueWindow, SeriesState } from "./revenue";

const HEIGHT = { base: "160px", md: "200px" };
const COST_SERIES: readonly TrendSeries[] = [
  { id: "compute", label: "Compute", tone: "primary" },
  { id: "transcription", label: "Transcription", tone: "secondary" },
];

function figures(data: AdminMetricsOverview | undefined): Metric[] {
  const costPartial = data ? isPartial(data, "cost") : false;
  const marginPartial = data ? isPartial(data, ...MARGIN_SECTIONS) : false;
  const current = data?.current.cost;
  const previous = data?.previous.cost;
  return [
    {
      id: "revenue",
      label: "Revenue",
      value: current ? formatUsd(current.revenueUsd) : null,
      change: current && previous ? describeChange(current.revenueUsd, previous.revenueUsd) : undefined,
    },
    {
      id: "cost",
      label: "Provider cost",
      value: current ? formatUsd(current.totalUsd) : null,
      change: current && previous && !costPartial ? costChange(current.totalUsd, previous.totalUsd) : undefined,
      partial: costPartial ? PARTIAL_WHY : undefined,
    },
    {
      id: "margin",
      label: "Margin",
      value: current ? formatUsd(current.marginUsd) : null,
      change: current && previous && !marginPartial ? describeChange(current.marginUsd, previous.marginUsd) : undefined,
      partial: marginPartial ? PARTIAL_WHY : undefined,
    },
  ];
}

/** What one recent period earned and cost, and where the cost went. */
export function EconomicsPanel({
  window,
  data,
  error,
  onRetry,
  series,
  onWindow,
}: {
  window: RevenueWindow;
  data: AdminMetricsOverview | undefined;
  error: unknown;
  onRetry: () => void;
  series: SeriesState;
  onWindow: (window: RevenueWindow) => void;
}) {
  const cost = data?.current.cost;

  return (
    <Panel
      title="Period economics"
      description={`The last ${windowName(window).replace(/^1 /, "")}, against the ${windowName(window).replace(/^1 /, "")} before`}
      actions={<WindowPicker windows={ADMIN_REVENUE_WINDOWS} value={window} onChange={onWindow} />}
      flush
    >
      {error && !data ? (
        <ErrorState error={error} onRetry={onRetry} />
      ) : (
        <>
          <MetricStrip label="Period figures" framed={false} loading={!data} metrics={figures(data)} />
          {cost && cost.revenueUsd > 0 && cost.marginUsd >= 0 ? (
            <Box px="4" pt="4">
              <SplitMeter
                label="Revenue"
                total={cost.revenueUsd}
                segments={[
                  { label: "Provider cost", value: cost.totalUsd, display: formatPercent(share(cost.totalUsd, cost.revenueUsd)), tone: "secondary" },
                  { label: "Margin", value: cost.marginUsd, display: formatPercent(share(cost.marginUsd, cost.revenueUsd)), tone: "primary" },
                ]}
              />
            </Box>
          ) : null}
          <Grid templateColumns={{ base: "minmax(0, 1fr)", lg: "minmax(0, 7fr) minmax(0, 5fr)" }} gap={{ base: "6", lg: "8" }} p="4">
            <DailyCost series={series} length={window === "30d" ? 30 : 7} />
            <Breakdown data={data} />
          </Grid>
        </>
      )}
    </Panel>
  );
}

const SUBHEAD = { as: "h3", fontSize: "13px", lineHeight: "20px", fontWeight: "600" } as const;

function DailyCost({ series, length }: { series: SeriesState; length: number }) {
  const [asTable, setAsTable] = useState(false);
  const days: readonly AdminMetricsDay[] | null = series.days ? series.days.slice(-length) : null;
  const buckets = days ? bucketDays(days) : [];
  const points = buckets.map((bucket) => ({
    key: bucket.key,
    title: rangeLabel(bucket),
    partial: bucket.partial,
    values: { compute: bucket.days[0]?.computeUsd ?? 0, transcription: bucket.days[0]?.transcriptionUsd ?? 0 },
  }));
  const none = points.every((point) => point.values.compute === 0 && point.values.transcription === 0);
  const byKey = new Map(buckets.map((bucket) => [bucket.key, bucket]));
  const usd = usdColumn(points.flatMap((point) => [point.values.compute, point.values.transcription]));

  return (
    <Box minW="0">
      <Flex justify="space-between" align="center" gap="2" mb="1">
        <Heading {...SUBHEAD}>Cost by UTC day, last {length} days</Heading>
        {days && !none ? <TableToggle pressed={asTable} onChange={setAsTable} /> : null}
      </Flex>
      {series.error ? (
        <ErrorState error={series.error} onRetry={series.retry} />
      ) : !days ? (
        <Bone h={HEIGHT} w="full" />
      ) : none ? (
        <ChartEmpty>No metered cost on these days</ChartEmpty>
      ) : (
        <>
          <Box mb="2">
            <Legend items={COST_SERIES.map((item) => ({ label: item.label, tone: item.tone ?? "primary" }))} />
          </Box>
          {asTable ? (
            <TableView
              label="Cost by day"
              height={HEIGHT}
              columns={["Day", "Compute", "Transcription"]}
              rows={[...points]
                .reverse()
                .map((point) => [
                  point.partial ? `${point.title} (so far)` : point.title,
                  usd(point.values.compute),
                  usd(point.values.transcription),
                ])}
            />
          ) : (
            <TrendChart
              label="Cost by day"
              kind="stacked"
              series={COST_SERIES}
              points={points}
              format={usd}
              formatAxis={compactUsd}
              height={HEIGHT}
              ticks={{ wide: dateTicks(buckets, false), narrow: dateTicks(buckets, true) }}
              tickText={(key) => {
                const bucket = byKey.get(key);
                return bucket ? tickLabel(bucket, false) : "";
              }}
            />
          )}
        </>
      )}
    </Box>
  );
}

function Breakdown({ data }: { data: AdminMetricsOverview | undefined }) {
  const cost = data?.current.cost;
  const parts = cost
    ? [
        { id: "modal", label: "Compute (Modal)", value: cost.modalUsd },
        { id: "transcription", label: "Transcription", value: cost.transcriptionUsd },
        { id: "shared", label: "Shared invoices", value: cost.sharedUsd },
      ].sort((a, b) => b.value - a.value)
    : [];

  // The parts and their total are one column of money.
  const usd = usdColumn(cost ? [...parts.map((part) => part.value), cost.totalUsd] : []);

  return (
    <Box minW="0">
      <Flex justify="space-between" align="center" gap="2" mb="2" minH="8">
        <Heading {...SUBHEAD}>Cost breakdown</Heading>
        {data && isPartial(data, "cost") ? <Partial why={PARTIAL_WHY} /> : null}
      </Flex>
      {!cost ? (
        <Bone h="28" w="full" />
      ) : cost.totalUsd === 0 ? (
        <ChartEmpty>No provider cost in this period</ChartEmpty>
      ) : (
        <>
          <RankedBars label="Provider cost by part" items={parts.map((part) => ({ ...part, display: usd(part.value) }))} />
          <Flex justify="space-between" gap="3" fontSize="13px" lineHeight="20px" fontWeight="600" borderTopWidth="1px" borderColor="border.subtle" mt="2" pt="2">
            <Text>Total</Text>
            <Text fontVariantNumeric="tabular-nums">{usd(cost.totalUsd)}</Text>
          </Flex>
          <Box fontSize="12px" lineHeight="18px" color="fg.muted" mt="3">
            <Text>Of the total, {formatUsd(cost.unattributedUsd)} is not tied to a workspace.</Text>
            <Text>
              {formatNumber(cost.clipsRendered)} clips rendered
              {cost.perClipUsd === null ? "." : `, ${formatUsd(cost.perClipUsd)} each.`}
            </Text>
            <Text>
              {data.costScaledToInvoices ? "Scaled to the provider invoices for this period." : "At rate-card prices: no invoice is entered for this period."}{" "}
              Figures are rounded.
            </Text>
          </Box>
        </>
      )}
    </Box>
  );
}
