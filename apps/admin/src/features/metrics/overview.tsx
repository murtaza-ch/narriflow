import { Grid, Stack } from "@chakra-ui/react";
import { adminMetricsOverviewOptions } from "@narriflow/api-client/admin/metrics";
import type { AdminMetricWindow, AdminSeriesRange } from "@narriflow/validators/admin/metrics";
import { useQuery } from "@tanstack/react-query";
import { Page } from "../../components/page";
import { useAdminApi } from "../../lib/use-admin-api";
import { Updated } from "./controls";
import type { GrowthMetric } from "./growth";
import { GrowthPanel } from "./growth-panel";
import { NewestUsers } from "./newest-users";
import { PlanMix } from "./plan-mix";
import { ReliabilityPanel } from "./reliability-panel";
import { NeedsAttention } from "./triage";

export interface OverviewPageProps {
  window: AdminMetricWindow;
  range: AdminSeriesRange;
  metric: GrowthMetric;
  onChange: (patch: { window?: AdminMetricWindow; range?: AdminSeriesRange; metric?: GrowthMetric }) => void;
}

export function OverviewPage({ window, range, metric, onChange }: OverviewPageProps) {
  const { transport, scope } = useAdminApi();
  const overview = useQuery(adminMetricsOverviewOptions(transport, scope, window));

  return (
    <Page title="Overview" actions={<Updated at={overview.data?.generatedAt} />}>
      <NeedsAttention />
      <GrowthPanel range={range} metric={metric} onChange={onChange} />
      <Grid templateColumns={{ base: "minmax(0, 1fr)", xl: "minmax(0, 7fr) minmax(0, 5fr)" }} gap="4" alignItems="start">
        <ReliabilityPanel window={window} onChange={(next) => onChange({ window: next })} />
        <Stack gap="4">
          {/* Both panels read one answer; its failure is said once, beside the period that can be changed. */}
          {overview.error && !overview.data ? null : (
            <PlanMix
              data={overview.isPlaceholderData ? undefined : overview.data}
              error={overview.error}
              onRetry={() => void overview.refetch()}
            />
          )}
          <NewestUsers />
        </Stack>
      </Grid>
    </Page>
  );
}
