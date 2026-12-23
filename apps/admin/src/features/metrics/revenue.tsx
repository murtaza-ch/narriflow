import { Grid } from "@chakra-ui/react";
import { adminMetricsOverviewOptions, adminMetricsSeriesOptions } from "@narriflow/api-client/admin/metrics";
import { Bone } from "@narriflow/ui/components/page-loading";
import type { ADMIN_REVENUE_WINDOWS, AdminMetricsDay, AdminMetricWindow, AdminSeriesRange } from "@narriflow/validators/admin/metrics";
import { useQuery } from "@tanstack/react-query";
import { Page } from "../../components/page";
import { useAdminApi } from "../../lib/use-admin-api";
import { Updated } from "./controls";
import { EconomicsPanel } from "./economics-panel";
import { SERIES_FOR_RANGE } from "./growth";
import { Methodology } from "./methodology";
import { MovementPanel } from "./movement-panel";
import { MrrPanel } from "./mrr-panel";
import { PlanMix } from "./plan-mix";
import { LowestMargins, PlanTable } from "./revenue-tables";

export type RevenueWindow = Extract<AdminMetricWindow, (typeof ADMIN_REVENUE_WINDOWS)[number]>;

/** The daily series as the page's panels share it. No days while it loads. */
export interface SeriesState {
  days: readonly AdminMetricsDay[] | undefined;
  error: unknown;
  retry: () => void;
}

export interface RevenuePageProps {
  window: RevenueWindow;
  range: AdminSeriesRange;
  onChange: (patch: { window?: RevenueWindow; range?: AdminSeriesRange }) => void;
}

export function RevenuePage({ window, range, onChange }: RevenuePageProps) {
  const { transport, scope } = useAdminApi();
  const overview = useQuery(adminMetricsOverviewOptions(transport, scope, window));
  // What the top of the page says about today and the last 30 days stays put
  // when the period below changes. The same request while that period is 30d.
  const month = useQuery(adminMetricsOverviewOptions(transport, scope, "30d"));
  const query = useQuery(adminMetricsSeriesOptions(transport, scope, SERIES_FOR_RANGE[range]));
  // While the next period loads, the last one's figures would sit under the wrong label.
  const data = overview.isPlaceholderData ? undefined : overview.data;
  const series: SeriesState = {
    days: query.isPlaceholderData ? undefined : query.data?.days,
    error: query.data ? undefined : query.error,
    retry: () => void query.refetch(),
  };
  const retry = () => void overview.refetch();
  const failed = Boolean(overview.error && !data);

  return (
    <Page
      title="Revenue"
      note="Estimated from list prices"
      actions={
        <>
          <Methodology />
          <Updated at={overview.data?.generatedAt} />
        </>
      }
    >
      <Grid templateColumns={{ base: "minmax(0, 1fr)", xl: "minmax(0, 2fr) minmax(0, 1fr)" }} gap="4" alignItems="stretch">
        <MrrPanel range={range} series={series} paying={month.data?.mrr.paying} onRange={(next) => onChange({ range: next })} />
        <PlanMix data={month.data} error={month.error} onRetry={() => void month.refetch()} facts />
      </Grid>
      <MovementPanel range={range} series={series} />
      <EconomicsPanel
        window={window}
        data={data}
        error={overview.error}
        onRetry={retry}
        series={series}
        onWindow={(next) => onChange({ window: next })}
      />
      {data ? (
        <>
          <PlanTable data={data} />
          <LowestMargins data={data} />
        </>
      ) : failed ? null : (
        <Bone h="56" w="full" borderRadius="12px" />
      )}
    </Page>
  );
}
