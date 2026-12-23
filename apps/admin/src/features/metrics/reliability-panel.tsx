import { Box, Flex, Heading, Text } from "@chakra-ui/react";
import { adminMetricsOverviewOptions } from "@narriflow/api-client/admin/metrics";
import { Button } from "@narriflow/ui/components/button";
import { Bone } from "@narriflow/ui/components/page-loading";
import { ADMIN_METRIC_WINDOWS, type AdminMetricsOverview, type AdminMetricWindow } from "@narriflow/validators/admin/metrics";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ChartEmpty } from "../../components/charts/legend";
import { type RankedItem, RankedBars } from "../../components/charts/ranked-bars";
import { ErrorState } from "../../components/error-state";
import { type Metric, MetricStrip, Partial } from "../../components/metric-strip";
import { Panel } from "../../components/panel";
import { describeChange, describePointChange, formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { failureName } from "../../lib/failure-names";
import { WindowPicker, windowName } from "./controls";
import { costChange, formatPercent, formatUsd } from "./format";
import { failureLink } from "./links";
import { isPartial, PARTIAL_WHY } from "./retention";

const SHOWN = 5;

function figures(data: AdminMetricsOverview | undefined): Metric[] {
  const rate = (id: "generationSuccessRate" | "renderSuccessRate", label: string, section: string): Metric => {
    const current = data?.current[id] ?? null;
    const previous = data?.previous[id] ?? null;
    const partial = data ? isPartial(data, section) : false;
    return {
      id,
      label,
      value: formatPercent(current),
      change: !partial && current !== null && previous !== null ? describePointChange(current, previous) : undefined,
      context: data && current === null ? "Nothing finished" : undefined,
      partial: partial ? PARTIAL_WHY : undefined,
    };
  };
  const activePartial = data ? isPartial(data, "activeWorkspaces") : false;
  const costPartial = data ? isPartial(data, "cost") : false;

  return [
    rate("generationSuccessRate", "Generation success", "generations"),
    rate("renderSuccessRate", "Render success", "renders"),
    {
      id: "activeWorkspaces",
      label: "Active workspaces",
      value: data ? formatNumber(data.current.activeWorkspaces) : null,
      change: data && !activePartial ? describeChange(data.current.activeWorkspaces, data.previous.activeWorkspaces) : undefined,
      partial: activePartial ? PARTIAL_WHY : undefined,
    },
    {
      id: "cost",
      label: "Provider cost",
      value: data ? formatUsd(data.current.cost.totalUsd) : null,
      change: data && !costPartial ? costChange(data.current.cost.totalUsd, data.previous.cost.totalUsd) : undefined,
      partial: costPartial ? PARTIAL_WHY : undefined,
    },
  ];
}

/** How the machinery did over a recent period, and what failed most. */
export function ReliabilityPanel({
  window,
  onChange,
}: {
  window: AdminMetricWindow;
  onChange: (window: AdminMetricWindow) => void;
}) {
  const { transport, scope } = useAdminApi();
  const overview = useQuery(adminMetricsOverviewOptions(transport, scope, window));
  // While the next period loads, the last one's figures would sit under the wrong label.
  const data = overview.isPlaceholderData ? undefined : overview.data;

  return (
    <Panel
      title="Reliability"
      description={`Compared with the ${windowName(window).replace(/^1 /, "")} before`}
      actions={<WindowPicker windows={ADMIN_METRIC_WINDOWS} value={window} onChange={onChange} />}
      flush
    >
      {overview.error && !data ? (
        <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
      ) : (
        <>
          <MetricStrip label="Reliability figures" framed={false} loading={!data} metrics={figures(data)} />
          <Failures data={data} window={window} />
        </>
      )}
    </Panel>
  );
}

function Failures({ data, window }: { data: AdminMetricsOverview | undefined; window: AdminMetricWindow }) {
  const [all, setAll] = useState(false);
  const failures = data?.failures ?? [];
  const items: RankedItem[] = (all ? failures : failures.slice(0, SHOWN)).map((failure) => {
    const { stage, cause } = failureName(failure.kind, failure.code);
    const link = failureLink(failure.kind, failure.code, window);
    return {
      id: `${failure.kind}:${failure.code}`,
      label: `${stage} · ${cause}`,
      title: `${failure.kind} · ${failure.code}`,
      value: failure.count,
      display: formatNumber(failure.count),
      // The target lists check their own filters, so the search is passed as it is.
      link: link
        ? (row) =>
            link.to === "/workspaces" ? (
              <Link to="/workspaces" search={link.search as never}>
                {row}
              </Link>
            ) : (
              <Link to="/jobs/$kind" params={link.params} search={link.search as never}>
                {row}
              </Link>
            )
        : undefined,
    };
  });

  return (
    <Box p="4">
      <Flex align="center" justify="space-between" gap="3" mb="2">
        <Heading as="h3" fontSize="13px" lineHeight="20px" fontWeight="600">
          Top failures
        </Heading>
        {data && isPartial(data, "failures") ? <Partial why={PARTIAL_WHY} /> : null}
      </Flex>
      {!data ? (
        <Bone h="40" w="full" />
      ) : failures.length === 0 ? (
        <ChartEmpty>No failures in this period</ChartEmpty>
      ) : (
        <>
          <RankedBars label="Top failures" tone="danger" items={items} max={failures[0]?.count} />
          {failures.length > SHOWN ? (
            <Text mt="2">
              <Button size="xs" variant="ghost" aria-expanded={all} onClick={() => setAll(!all)} mx="-2.5">
                {all ? "Show fewer" : `Show all ${failures.length}`}
              </Button>
            </Text>
          ) : null}
        </>
      )}
    </Box>
  );
}
