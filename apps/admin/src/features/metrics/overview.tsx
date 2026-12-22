import { SimpleGrid } from "@chakra-ui/react";
import { adminMetricsOverviewOptions, adminMetricsSeriesOptions } from "@narriflow/api-client/admin/metrics";
import {
  ADMIN_METRIC_WINDOWS,
  type AdminMetricsOverview,
  type AdminMetricWindow,
  type AdminSeriesRange,
} from "@narriflow/validators/admin/metrics";
import { useQuery } from "@tanstack/react-query";
import { ErrorState } from "../../components/error-state";
import { Page } from "../../components/page";
import { StatCard } from "../../components/stat-card";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { HistoryHeader, RefreshButton, WindowPicker } from "./controls";
import { DailyChart } from "./daily-chart";
import { counted, formatPercent, formatUsd } from "./format";
import { MarginCard } from "./margin-card";
import { isPartial } from "./retention";
import { RetentionNotice } from "./retention-notice";
import { NeedsAttention, TopFailures } from "./triage";

export interface OverviewPageProps {
  window: AdminMetricWindow;
  range: AdminSeriesRange;
  onChange: (patch: { window?: AdminMetricWindow; range?: AdminSeriesRange }) => void;
}

export function OverviewPage({ window, range, onChange }: OverviewPageProps) {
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

  return (
    <Page
      title="Overview"
      description="How the product is doing and what needs attention. Money is estimated from list prices."
      actions={
        <>
          <RefreshButton updatedAt={data?.generatedAt} />
          <WindowPicker windows={ADMIN_METRIC_WINDOWS} value={window} onChange={(next) => onChange({ window: next })} />
        </>
      }
    >
      {overview.error && !data ? (
        <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
      ) : (
        <>
          <RetentionNotice data={data} />
          <Tiles data={data} />
        </>
      )}

      <HistoryHeader range={range} onChange={(next) => onChange({ range: next })} />
      <SimpleGrid columns={{ base: 1, xl: 3 }} gap="3">
        <DailyChart
          title="Signups and workspaces"
          series={[
            { field: "signups", label: "Signups" },
            { field: "workspaces", label: "Workspaces created" },
          ]}
          kind="line"
          {...history}
        />
        <DailyChart
          title="Estimated MRR"
          description="Past months are estimated at today's list prices, rebuilt from billing changes."
          series={[{ field: "mrrUsd", label: "Estimated MRR" }]}
          kind="line"
          unit="usd"
          {...history}
        />
        <DailyChart title="Credits used" series={[{ field: "creditsUsed", label: "Credits" }]} kind="stack" {...history} />
      </SimpleGrid>

      <SimpleGrid columns={{ base: 1, xl: 2 }} gap="3" alignItems="start">
        <NeedsAttention />
        {/* The failure above says why; a skeleton here would never fill. */}
        {overview.error && !data ? null : <TopFailures data={data} window={window} />}
      </SimpleGrid>
    </Page>
  );
}

function Tiles({ data }: { data: AdminMetricsOverview | undefined }) {
  const loading = !data;
  return (
    <SimpleGrid columns={{ base: 1, sm: 2, lg: 3 }} gap="3">
      <StatCard
        label="Estimated MRR"
        loading={loading}
        value={data ? formatUsd(data.mrr.totalUsd) : null}
        change={data ? { current: data.mrr.totalUsd, previous: data.mrr.atStartUsd } : undefined}
        hint="since the period began"
      />
      <StatCard
        label="Paying workspaces"
        loading={loading}
        value={data ? formatNumber(data.mrr.paying) : null}
        change={data ? { current: data.mrr.paying, previous: data.mrr.payingAtStart } : undefined}
        hint="since the period began"
      />
      <StatCard
        label="Signups"
        loading={loading}
        value={data ? formatNumber(data.current.signups) : null}
        change={data ? { current: data.current.signups, previous: data.previous.signups } : undefined}
        note={
          data
            ? `${counted(data.current.activeWorkspaces, "active workspace")}${isPartial(data, "activeWorkspaces") ? ". Partial data" : ""}`
            : undefined
        }
      />
      <RateCard label="Generation success" data={data} rate="generationSuccessRate" section="generations" />
      <RateCard label="Render success" data={data} rate="renderSuccessRate" section="renders" />
      <MarginCard data={data} />
    </SimpleGrid>
  );
}

function RateCard({
  label,
  data,
  rate,
  section,
}: {
  label: string;
  data: AdminMetricsOverview | undefined;
  rate: "generationSuccessRate" | "renderSuccessRate";
  section: string;
}) {
  const current = data?.current[rate] ?? null;
  const previous = data?.previous[rate] ?? null;
  const partial = data ? isPartial(data, section) : false;
  return (
    <StatCard
      label={label}
      loading={!data}
      value={formatPercent(current)}
      change={!partial && current !== null && previous !== null ? { current, previous, unit: "points" } : undefined}
      note={partial ? "Partial data, so no comparison" : data && current === null ? "Nothing finished in this period" : undefined}
    />
  );
}
