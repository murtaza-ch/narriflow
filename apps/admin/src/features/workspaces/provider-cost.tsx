import { Flex, Text } from "@chakra-ui/react";
import { adminWorkspaceCostOptions } from "@narriflow/api-client/admin/metrics";
import { Bone } from "@narriflow/ui/components/page-loading";
import { useQuery } from "@tanstack/react-query";
import { ChartEmpty } from "../../components/charts/legend";
import { SplitMeter } from "../../components/charts/split-meter";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { formatMoney } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";

const cents = (usd: number) => Math.round(usd * 100);
const money = (usd: number) => formatMoney(cents(usd));

/** What this Workspace cost to run lately, against what it pays. */
export function ProviderCost({ id }: { id: string }) {
  const { transport, scope } = useAdminApi();
  const { data, error, refetch } = useQuery(adminWorkspaceCostOptions(transport, scope, id));

  return (
    <Panel
      title="Revenue against cost, last 30 days"
      description="Estimates. Cost is compute and transcription only, not AI model use or shared invoices. Revenue is today's list price."
    >
      {data ? (
        <CostSplit {...data} />
      ) : error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : (
        <Bone h="20" w="full" />
      )}
    </Panel>
  );
}

function CostSplit({
  revenueUsd,
  computeUsd,
  transcriptionUsd,
  costUsd,
  marginUsd,
}: {
  revenueUsd: number;
  computeUsd: number;
  transcriptionUsd: number;
  costUsd: number;
  marginUsd: number;
}) {
  if (cents(revenueUsd) === 0 && cents(costUsd) === 0) return <ChartEmpty>No revenue and no metered cost.</ChartEmpty>;
  const losing = cents(marginUsd) < 0;
  return (
    <>
      <Flex columnGap="6" rowGap="2" wrap="wrap" mb="3" align="baseline">
        <Figure label="Est. margin" value={money(marginUsd)} large danger={losing} />
        <Figure label="Est. revenue" value={money(revenueUsd)} />
        <Figure label="Est. cost" value={money(costUsd)} />
      </Flex>
      <SplitMeter
        label="Cost and margin"
        // The whole is the revenue, or the cost when it is the larger.
        total={Math.max(revenueUsd, costUsd)}
        segments={[
          { label: "Compute", value: computeUsd, display: money(computeUsd), tone: "primary" },
          { label: "Transcription", value: transcriptionUsd, display: money(transcriptionUsd), tone: "secondary" },
          ...(losing ? [] : [{ label: "Margin", value: marginUsd, display: money(marginUsd), tone: "track" as const }]),
        ]}
      />
    </>
  );
}

function Figure({ label, value, large, danger }: { label: string; value: string; large?: boolean; danger?: boolean }) {
  return (
    <Flex direction="column">
      <Text fontSize="12px" lineHeight="16px" color="fg.muted">
        {label}
      </Text>
      <Text
        fontSize={large ? "26px" : "14px"}
        lineHeight="32px"
        fontWeight="600"
        letterSpacing={large ? "-0.02em" : undefined}
        fontVariantNumeric="tabular-nums"
        color={danger ? "danger.fg" : undefined}
      >
        {value}
      </Text>
    </Flex>
  );
}
