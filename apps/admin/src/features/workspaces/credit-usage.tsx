import { Box, Flex, Text } from "@chakra-ui/react";
import { adminWorkspaceCreditDaysOptions } from "@narriflow/api-client/admin/credits";
import { Bone } from "@narriflow/ui/components/page-loading";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ChartEmpty } from "../../components/charts/legend";
import { bucketDays, dateTicks, sumOf, tickLabel } from "../../components/charts/math";
import { SplitMeter } from "../../components/charts/split-meter";
import { TableToggle, TableView } from "../../components/charts/table-view";
import { TrendChart } from "../../components/charts/trend-chart";
import { ErrorState } from "../../components/error-state";
import { formatDay, formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";

const HEIGHT = { base: "128px", md: "144px" };

/** This month's limit as used, held by running work, and left. */
export function CreditMeter({ used, held, limit }: { used: number; held: number; limit: number }) {
  const left = Math.max(0, limit - used - held);
  return (
    <SplitMeter
      label="Credits this month"
      total={limit}
      segments={[
        { label: "Used", value: used, display: formatNumber(used), tone: "primary" },
        { label: "Held", value: held, display: formatNumber(held), tone: "tertiary" },
        { label: "Left", value: left, display: formatNumber(left), tone: "track" },
      ]}
    />
  );
}

/** Credits used on each of the last 30 days. */
export function DailyUsage({ workspaceId }: { workspaceId: string }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminWorkspaceCreditDaysOptions(transport, scope, workspaceId, 30));
  const [asTable, setAsTable] = useState(false);
  const buckets = result.data ? bucketDays(result.data.days) : [];
  const total = result.data ? sumOf(result.data.days, (day) => day.used) : 0;

  return (
    <Box>
      <Flex align="center" justify="space-between" gap="3" mb="2" minH="7">
        <Text fontSize="12px" lineHeight="16px" color="fg.muted">
          Used per day, last 30 days
          {result.data && total > 0 ? ` · ${formatNumber(total)} in total` : ""}
        </Text>
        {total > 0 ? <TableToggle pressed={asTable} onChange={setAsTable} /> : null}
      </Flex>
      {result.error && !result.data ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : !result.data ? (
        <Bone h={HEIGHT} w="full" />
      ) : total === 0 ? (
        <ChartEmpty>No credits used in the last 30 days.</ChartEmpty>
      ) : asTable ? (
        <TableView
          label="Credits used per day"
          height={HEIGHT}
          columns={["Day", "Used"]}
          // Newest first: today is what is looked up.
          rows={[...buckets].reverse().map((bucket) => [
            `${formatDay(new Date(bucket.key))}${bucket.partial ? " (so far)" : ""}`,
            formatNumber(sumOf(bucket.days, (day) => day.used)),
          ])}
        />
      ) : (
        <TrendChart
          label="Credits used per day"
          kind="bars"
          integer
          series={[{ id: "used", label: "Used" }]}
          points={buckets.map((bucket) => ({
            key: bucket.key,
            title: formatDay(new Date(bucket.key)),
            partial: bucket.partial,
            values: { used: sumOf(bucket.days, (day) => day.used) },
          }))}
          format={formatNumber}
          ticks={{ wide: dateTicks(buckets, false), narrow: dateTicks(buckets, true) }}
          tickText={(key) => tickLabel({ from: key, to: key }, false)}
          height={HEIGHT}
        />
      )}
    </Box>
  );
}
