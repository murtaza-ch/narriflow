import { Box, Flex, Text } from "@chakra-ui/react";
import { Bone } from "@narriflow/ui/components/page-loading";
import type { AdminMetricsOverview } from "@narriflow/validators/admin/metrics";
import { ChartEmpty } from "../../components/charts/legend";
import { RankedBars } from "../../components/charts/ranked-bars";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { tierName } from "../../components/workspace-status";
import { counted, formatPercent, formatUsd, usdColumn } from "./format";

/** Which paid plans carry the recurring revenue today. */
export function PlanMix({
  data,
  error,
  onRetry,
  facts = false,
}: {
  data: AdminMetricsOverview | undefined;
  error: unknown;
  onRetry: () => void;
  /** Also the recurring revenue's headline ratios. `data` must be the 30 day overview. */
  facts?: boolean;
}) {
  const plans = (data?.plans ?? []).filter((plan) => plan.tier !== "free").sort((a, b) => b.mrrUsd - a.mrrUsd);
  const usd = usdColumn(plans.map((plan) => plan.mrrUsd));

  return (
    <Panel title="Plan mix" description="Estimated MRR today">
      {!data ? (
        error ? (
          <ErrorState error={error} onRetry={onRetry} />
        ) : (
          <Bone h="28" w="full" />
        )
      ) : plans.every((plan) => plan.paying === 0) ? (
        <ChartEmpty>No paying plans yet</ChartEmpty>
      ) : (
        <RankedBars
          label="MRR by plan"
          items={plans.map((plan) => ({
            id: plan.tier,
            label: tierName(plan.tier),
            value: plan.mrrUsd,
            display: usd(plan.mrrUsd),
            note: `${counted(plan.paying, "paying", "paying")}`,
          }))}
        />
      )}
      {facts && data ? <Facts data={data} /> : null}
    </Panel>
  );
}

/** A figure with nothing to work it out from is left out. */
function Facts({ data }: { data: AdminMetricsOverview }) {
  const { totalUsd, paying } = data.mrr;
  const churn = data.current.churnRate;
  const rows = [
    paying > 0 ? { label: "ARR (MRR × 12)", value: formatUsd(totalUsd * 12) } : null,
    paying > 0 ? { label: "Average per paying workspace", value: formatUsd(totalUsd / paying) } : null,
    churn === null ? null : { label: "Churn in the last 30 days", value: formatPercent(churn) },
  ].filter((row) => row !== null);
  if (rows.length === 0) return null;

  return (
    <Box as="dl" borderTopWidth="1px" borderColor="border.subtle" mt="4" pt="3" fontSize="13px" lineHeight="20px">
      {rows.map((row) => (
        <Flex key={row.label} justify="space-between" gap="3" py="1">
          <Text as="dt" color="fg.muted">
            {row.label}
          </Text>
          <Text as="dd" fontWeight="500" fontVariantNumeric="tabular-nums">
            {row.value}
          </Text>
        </Flex>
      ))}
    </Box>
  );
}
