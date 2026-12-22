import { Box, Flex, Text } from "@chakra-ui/react";
import { Bone } from "@narriflow/ui/components/page-loading";
import type { AdminSeriesRange } from "@narriflow/validators/admin/metrics";
import { useState } from "react";
import { TableToggle } from "../../components/charts/table-view";
import { ErrorState } from "../../components/error-state";
import { Delta } from "../../components/metric-strip";
import { Panel } from "../../components/panel";
import { RangePicker } from "./controls";
import { counted } from "./format";
import { chartPoints, flatCaption, GROWTH, growthFigures, plotBuckets, RANGE_NOUN } from "./growth";
import { MetricPlot } from "./metric-plot";
import type { SeriesState } from "./revenue";

const HEIGHT = { base: "180px", md: "260px" };

/** The recurring revenue today, how it moved, and who pays it. */
export function MrrPanel({
  range,
  series,
  paying,
  onRange,
}: {
  range: AdminSeriesRange;
  series: SeriesState;
  paying: number | undefined;
  onRange: (range: AdminSeriesRange) => void;
}) {
  const [asTable, setAsTable] = useState(false);
  const data = series.days ? growthFigures(series.days, range) : null;
  const mrr = data?.metrics.find((metric) => metric.id === "mrr");
  const flat = data ? flatCaption(chartPoints(plotBuckets("mrr", data.days).buckets, GROWTH.mrr), GROWTH.mrr.format) : null;

  return (
    <Panel
      title="Estimated MRR"
      actions={
        <Flex align="center" gap="2">
          <RangePicker value={range} onChange={onRange} />
          <TableToggle pressed={asTable} onChange={setAsTable} />
        </Flex>
      }
    >
      {series.error ? (
        <ErrorState error={series.error} onRetry={series.retry} />
      ) : (
        <>
          <Flex align="baseline" columnGap="3" rowGap="1" wrap="wrap" mb="4">
            {mrr ? (
              <Text fontSize="26px" lineHeight="32px" fontWeight="600" letterSpacing="-0.02em" fontVariantNumeric="tabular-nums">
                {GROWTH.mrr.format(mrr.total)}
              </Text>
            ) : (
              <Bone h="8" w="28" />
            )}
            <Flex align="center" columnGap="2" wrap="wrap" fontSize="12px" color="fg.muted">
              {mrr?.change ? (
                <>
                  <Delta change={mrr.change} />
                  <Text as="span">on the {RANGE_NOUN[range]} before</Text>
                </>
              ) : null}
              {paying === undefined ? null : (
                <Text as="span" _before={mrr?.change ? { content: '"·"', marginInlineEnd: "8px" } : undefined}>
                  {counted(paying, "paying workspace")}
                </Text>
              )}
              {flat ? (
                <Text as="span" _before={{ content: '"·"', marginInlineEnd: "8px" }}>
                  {flat}
                </Text>
              ) : null}
            </Flex>
          </Flex>
          <Box>
            {data ? <MetricPlot metric="mrr" days={data.days} asTable={asTable} height={HEIGHT} /> : <Bone h={HEIGHT} w="full" />}
          </Box>
        </>
      )}
    </Panel>
  );
}
