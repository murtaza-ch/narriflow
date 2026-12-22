import { Box, Flex, Text } from "@chakra-ui/react";
import { adminJobHistoryOptions } from "@narriflow/api-client/admin/jobs";
import { Button } from "@narriflow/ui/components/button";
import { Bone } from "@narriflow/ui/components/page-loading";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { ADMIN_JOB_HISTORY_RANGES, type AdminJobHistoryRange, type AdminJobKind } from "@narriflow/validators/admin/jobs";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Legend } from "../../components/charts/legend";
import { TableToggle, TableView } from "../../components/charts/table-view";
import { TrendChart } from "../../components/charts/trend-chart";
import { Panel } from "../../components/panel";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { headline, OUTCOME_SERIES, outcomeChart, totals } from "./history";
import { KINDS } from "./kinds";

const RANGE_LABEL: Record<AdminJobHistoryRange, { short: string; long: string }> = {
  "24h": { short: "24 hours", long: "in the last 24 hours" },
  "7d": { short: "7 days", long: "in the last 7 days" },
  "30d": { short: "30 days", long: "in the last 30 days" },
};

/** The plot and the dates under it. */
const HEIGHT = { base: "152px", md: "152px" };

const LEGEND = OUTCOME_SERIES.map((series) => ({ label: series.label, tone: series.tone ?? ("primary" as const) }));

/** How one kind's jobs ended, per hour or day. Choosing one filters the list to it. */
export function OutcomesPanel({ kind, onSelectDay }: { kind: AdminJobKind; onSelectDay(day: string): void }) {
  const { transport, scope } = useAdminApi();
  const [range, setRange] = useState<AdminJobHistoryRange>("7d");
  const [asTable, setAsTable] = useState(false);
  const result = useQuery(adminJobHistoryOptions(transport, scope, kind, range));
  // While another range loads, the last one's bars would sit under the wrong name.
  const data = result.isPlaceholderData ? undefined : result.data;

  const sum = data ? totals(data) : null;
  const sentence = sum ? headline(sum) : null;
  const chart = data ? outcomeChart(data) : null;
  const empty = sum?.total === 0;
  const noun = KINDS[kind].noun;
  const failed = result.error !== null && !result.data;
  // Nothing to key or to table.
  const bare = empty || failed;

  return (
    <Panel
      title="Outcomes"
      description={
        empty ? (
          `No ${noun}s changed ${RANGE_LABEL[range].long}`
        ) : sentence ? (
          <Box as="span" display="block" fontSize="13px" lineHeight="20px" color="fg" fontVariantNumeric="tabular-nums">
            <Box as="span" fontWeight="600">
              {sentence.count}
            </Box>
            {sentence.share ? `, ${sentence.share}` : ""}
            <Box as="span" color="fg.muted">
              {` ${RANGE_LABEL[range].long}`}
            </Box>
          </Box>
        ) : undefined
      }
      actions={
        <Flex align="center" columnGap="4" rowGap="2" wrap="wrap">
          {bare ? null : (
            <Box display={{ base: "none", lg: "block" }}>
              <Legend items={LEGEND} />
            </Box>
          )}
          <Flex align="center" gap="2">
            <SegmentedControl
              aria-label="Range"
              value={range}
              items={ADMIN_JOB_HISTORY_RANGES.map((value) => ({ value, label: RANGE_LABEL[value].short }))}
              css={{ "& [data-part=item]": { whiteSpace: "nowrap" } }}
              onValueChange={(value) => setRange(value as AdminJobHistoryRange)}
            />
            {bare ? null : <TableToggle pressed={asTable} onChange={setAsTable} />}
          </Flex>
        </Flex>
      }
    >
      {failed ? (
        <Flex align="center" gap="3" wrap="wrap" role="alert">
          <Text fontSize="13px" color="fg.muted">
            The outcomes could not be loaded.
          </Text>
          <Button size="xs" variant="outline" onClick={() => void result.refetch()}>
            Retry
          </Button>
        </Flex>
      ) : empty ? null : (
        <>
          <Box display={{ base: "block", lg: "none" }} mb="2">
            <Legend items={LEGEND} />
          </Box>
          {!chart ? (
            <Bone h={HEIGHT} w="full" />
          ) : asTable ? (
            <TableView
              label="Outcomes"
              height={HEIGHT}
              columns={[range === "24h" ? "Hour" : "Day", ...OUTCOME_SERIES.map((series) => series.label)]}
              rows={chart.points.map((point) => [
                point.title,
                ...OUTCOME_SERIES.map((series) => formatNumber(point.values[series.id] ?? 0)),
              ])}
            />
          ) : (
            <TrendChart
              label={`${KINDS[kind].label} by outcome. Choose a bar to filter the list to its day.`}
              kind="stacked"
              integer
              points={chart.points}
              series={OUTCOME_SERIES}
              ticks={chart.ticks}
              tickText={chart.tickText}
              format={formatNumber}
              height={HEIGHT}
              maxBarSize={40}
              onSelect={(at) => onSelectDay(at.slice(0, 10))}
            />
          )}
        </>
      )}
    </Panel>
  );
}
