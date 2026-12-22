import { Flex, Text } from "@chakra-ui/react";
import { Bone } from "@narriflow/ui/components/page-loading";
import { ADMIN_SERIES_RANGE_DAYS, type AdminSeriesRange } from "@narriflow/validators/admin/metrics";
import { useState } from "react";
import { ChartEmpty, Swatch } from "../../components/charts/legend";
import { splitRange } from "../../components/charts/math";
import { TableToggle } from "../../components/charts/table-view";
import { Panel } from "../../components/panel";
import { formatNumber } from "../../lib/format";
import { GROWTH, movement, RANGE_NOUN } from "./growth";
import { MetricPlot } from "./metric-plot";
import type { SeriesState } from "./revenue";

const HEIGHT = { base: "120px", md: "120px" };

/** Who came and who left over the MRR chart's range. */
export function MovementPanel({ range, series }: { range: AdminSeriesRange; series: SeriesState }) {
  const [asTable, setAsTable] = useState(false);
  // The failure and its retry are in the MRR panel, which reads the same series.
  if (series.error) return null;
  const days = series.days ? splitRange(series.days, ADMIN_SERIES_RANGE_DAYS[range]).current : null;
  const counts = days ? movement(days) : null;
  const quiet = counts !== null && Object.values(counts).every((count) => count === 0);

  return (
    <Panel
      title="Subscriber movement"
      description={`Past ${RANGE_NOUN[range]}`}
      actions={quiet ? undefined : <TableToggle pressed={asTable} onChange={setAsTable} />}
    >
      {quiet ? (
        <ChartEmpty>{GROWTH.subscribers.empty}</ChartEmpty>
      ) : (
        <>
          {/* The counts are the legend: each drawn series keeps its swatch. */}
          <Flex as="dl" columnGap="6" rowGap="2" wrap="wrap" mb="3">
            <Count label="New" value={counts?.new} tone="primary" />
            <Count label="Lost" value={counts?.lost} tone="secondary" />
            <Count label="Upgraded" value={counts?.upgraded} />
            <Count label="Downgraded" value={counts?.downgraded} />
          </Flex>
          {days ? <MetricPlot metric="subscribers" days={days} asTable={asTable} height={HEIGHT} /> : <Bone h={HEIGHT} w="full" />}
        </>
      )}
    </Panel>
  );
}

function Count({ label, value, tone }: { label: string; value: number | undefined; tone?: "primary" | "secondary" }) {
  return (
    <Flex align="center" gap="1.5" fontSize="12px">
      {tone ? <Swatch tone={tone} /> : null}
      <Text as="dt" color="fg.muted">
        {label}
      </Text>
      <Text as="dd" fontSize="13px" fontWeight="600" fontVariantNumeric="tabular-nums">
        {value === undefined ? "–" : formatNumber(value)}
      </Text>
    </Flex>
  );
}
