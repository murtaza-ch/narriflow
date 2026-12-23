import { Box, Flex, Text } from "@chakra-ui/react";
import { adminMetricsSeriesOptions } from "@narriflow/api-client/admin/metrics";
import { Bone } from "@narriflow/ui/components/page-loading";
import { ADMIN_SERIES_RANGE_DAYS, type AdminSeriesRange } from "@narriflow/validators/admin/metrics";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Legend } from "../../components/charts/legend";
import { TableToggle } from "../../components/charts/table-view";
import { ErrorState } from "../../components/error-state";
import { type Metric, MetricStrip } from "../../components/metric-strip";
import { Panel } from "../../components/panel";
import { useAdminApi } from "../../lib/use-admin-api";
import { RangePicker } from "./controls";
import { chartPoints, flatCaption, GROWTH, GROWTH_METRICS, type GrowthMetric, growthFigures, plotBuckets, SERIES_FOR_RANGE } from "./growth";
import { MetricPlot } from "./metric-plot";

const HEIGHT = { base: "180px", md: "280px" };
const PLOT = "growth-plot";

/** The figures of the business over one range; the selected one is drawn below. */
export function GrowthPanel({
  range,
  metric,
  onChange,
}: {
  range: AdminSeriesRange;
  metric: GrowthMetric;
  onChange: (patch: { range?: AdminSeriesRange; metric?: GrowthMetric }) => void;
}) {
  const { transport, scope } = useAdminApi();
  const series = useQuery(adminMetricsSeriesOptions(transport, scope, SERIES_FOR_RANGE[range]));
  const [asTable, setAsTable] = useState(false);
  // While a longer series loads, the shorter one would sit under the wrong range.
  const data = series.data && !series.isPlaceholderData ? growthFigures(series.data.days, range) : null;
  const definition = GROWTH[metric];

  const metrics: Metric[] = GROWTH_METRICS.map((id) => {
    const figure = data?.metrics.find((item) => item.id === id);
    return {
      id,
      label: GROWTH[id].label,
      value: figure ? GROWTH[id].format(figure.total) : null,
      change: figure?.change,
      spark: figure?.spark ?? [],
      level: GROWTH[id].kind === "area",
    };
  });

  const plot = data ? plotBuckets(metric, data.days) : null;
  const caption = plot ? [definition.caption(plot.unit), flatCaption(chartPoints(plot.buckets, definition), definition.format)] : [];

  return (
    <Panel
      title="Growth"
      description={range === "365d" ? "The past year, by week in UTC" : `Changes compare with the ${ADMIN_SERIES_RANGE_DAYS[range]} days before`}
      actions={
        <Flex align="center" gap="2">
          <RangePicker value={range} onChange={(next) => onChange({ range: next })} />
          <TableToggle pressed={asTable} onChange={setAsTable} />
        </Flex>
      }
      flush
    >
      {series.error && !series.data ? (
        <ErrorState error={series.error} onRetry={() => void series.refetch()} />
      ) : (
        <>
          <MetricStrip
            label="Growth figures"
            framed={false}
            loading={!data}
            metrics={metrics}
            selected={metric}
            onSelect={(id) => onChange({ metric: id as GrowthMetric })}
            controls={PLOT}
          />
          <Box id={PLOT} role="tabpanel" aria-label={definition.label} p="4">
            <Flex justify="space-between" align="center" gap="3" wrap="wrap" mb="3" minH="4">
              <Text fontSize="12px" lineHeight="16px" color="fg.muted">
                {caption.filter(Boolean).join(" · ")}
              </Text>
              {definition.series.length > 1 ? (
                <Legend items={definition.series.map((item) => ({ label: item.label, tone: item.tone ?? "primary" }))} />
              ) : null}
            </Flex>
            {data ? (
              <MetricPlot metric={metric} days={data.days} asTable={asTable} height={HEIGHT} />
            ) : (
              <Bone h={HEIGHT} w="full" />
            )}
          </Box>
        </>
      )}
    </Panel>
  );
}
