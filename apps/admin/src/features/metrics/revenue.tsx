import { SimpleGrid } from "@chakra-ui/react";
import { adminMetricsOverviewOptions, adminMetricsSeriesOptions } from "@narriflow/api-client/admin/metrics";
import { Bone } from "@narriflow/ui/components/page-loading";
import { ADMIN_REVENUE_WINDOWS, type AdminMetricWindow, type AdminSeriesRange } from "@narriflow/validators/admin/metrics";
import { useQuery } from "@tanstack/react-query";
import { ErrorState } from "../../components/error-state";
import { Page } from "../../components/page";
import { StatCard } from "../../components/stat-card";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { HistoryHeader, RefreshButton, WindowPicker } from "./controls";
import { DailyChart } from "./daily-chart";
import { formatPercent, formatUsd } from "./format";
import { MarginCard } from "./margin-card";
import { isPartial } from "./retention";
import { RetentionNotice } from "./retention-notice";
import { CostBreakdown, LowestMargins, PlanTable } from "./revenue-tables";

type RevenueWindow = Extract<AdminMetricWindow, (typeof ADMIN_REVENUE_WINDOWS)[number]>;

export interface RevenuePageProps {
  window: RevenueWindow;
  range: AdminSeriesRange;
  onChange: (patch: { window?: RevenueWindow; range?: AdminSeriesRange }) => void;
}

export function RevenuePage({ window, range, onChange }: RevenuePageProps) {
  const { transport, scope } = useAdminApi();
  const overview = useQuery(adminMetricsOverviewOptions(transport, scope, window));
  const series = useQuery(adminMetricsSeriesOptions(transport, scope, range));
  // While the next period loads, the last one's figures would sit under the wrong label.
  const data = overview.isPlaceholderData ? undefined : overview.data;
  const history = {
    days: series.data?.days,
    loading: !series.data || series.isPlaceholderData,
    error: series.data ? undefined : series.error,
    onRetry: () => void series.refetch(),
  };
  const changes = data?.current.subscriptions;
  const cost = data?.current.cost;
  const churn = data?.current.churnRate ?? null;

  return (
    <Page
      title="Revenue"
      description="Revenue is estimated from list prices, before coupons, refunds and tax. AI model cost is not tracked per workspace, so cost and margin leave it out."
      actions={
        <>
          <RefreshButton updatedAt={data?.generatedAt} />
          <WindowPicker windows={ADMIN_REVENUE_WINDOWS} value={window} onChange={(next) => onChange({ window: next })} />
        </>
      }
    >
      {overview.error && !data ? (
        <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
      ) : (
        <>
          <RetentionNotice data={data} />
          <SimpleGrid columns={{ base: 1, sm: 2, lg: 4 }} gap="3">
            <StatCard
              label="Estimated MRR"
              loading={!data}
              value={data ? formatUsd(data.mrr.totalUsd) : null}
              change={data ? { current: data.mrr.totalUsd, previous: data.mrr.atStartUsd } : undefined}
              hint="since the period began"
            />
            <StatCard
              label="Net new subscribers"
              loading={!data}
              value={changes ? formatNumber(changes.new - changes.cancelled) : null}
              note={
                changes
                  ? `${formatNumber(changes.new)} new, ${formatNumber(changes.cancelled)} lost, ${formatNumber(changes.upgraded)} upgraded, ${formatNumber(changes.downgraded)} downgraded${churn === null ? "" : `. ${formatPercent(churn)} churn`}`
                  : undefined
              }
            />
            <StatCard
              label="Estimated provider cost"
              loading={!data}
              value={cost ? formatUsd(cost.totalUsd) : null}
              change={
                data && !isPartial(data, "cost")
                  ? { current: data.current.cost.totalUsd, previous: data.previous.cost.totalUsd, good: "down" }
                  : undefined
              }
              note={
                cost && cost.perClipUsd !== null
                  ? `${formatUsd(cost.perClipUsd)} per rendered clip`
                  : data && isPartial(data, "cost")
                    ? "Partial data, so no comparison"
                    : undefined
              }
            />
            <MarginCard data={data} />
          </SimpleGrid>
        </>
      )}

      <HistoryHeader range={range} onChange={(next) => onChange({ range: next })} />
      <SimpleGrid columns={{ base: 1, xl: 3 }} gap="3">
        <DailyChart
          title="Estimated MRR"
          description="Past months are estimated at today's list prices, rebuilt from billing changes."
          series={[{ field: "mrrUsd", label: "Estimated MRR" }]}
          kind="line"
          unit="usd"
          {...history}
        />
        <DailyChart
          title="Subscriber changes"
          series={[
            { field: "newSubscribers", label: "New" },
            { field: "upgraded", label: "Upgraded" },
            { field: "downgraded", label: "Downgraded" },
            { field: "lostSubscribers", label: "Lost" },
          ]}
          kind="stack"
          {...history}
        />
        <DailyChart
          title="Estimated provider cost"
          description="Older days read low: compute records are kept 30 days, and Free projects go after 72 hours."
          series={[
            { field: "computeUsd", label: "Compute" },
            { field: "transcriptionUsd", label: "Transcription" },
          ]}
          kind="stack"
          unit="usd"
          {...history}
        />
      </SimpleGrid>

      {data ? (
        <>
          <PlanTable data={data} />
          <SimpleGrid columns={{ base: 1, xl: 2 }} gap="3" alignItems="start">
            <LowestMargins data={data} />
            <CostBreakdown data={data} />
          </SimpleGrid>
        </>
      ) : overview.error ? null : (
        <Bone h="40" w="full" />
      )}
    </Page>
  );
}
