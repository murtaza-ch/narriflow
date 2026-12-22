import type { AdminMetricsOverview } from "@narriflow/validators/admin/metrics";
import { StatCard } from "../../components/stat-card";
import { formatUsd } from "./format";
import { isPartial, MARGIN_SECTIONS } from "./retention";

/** Revenue for the period less the provider cost recorded for it. */
export function MarginCard({ data }: { data: AdminMetricsOverview | undefined }) {
  const partial = data ? isPartial(data, ...MARGIN_SECTIONS) : false;
  return (
    <StatCard
      label="Estimated margin"
      loading={!data}
      value={data ? formatUsd(data.current.cost.marginUsd) : null}
      change={data && !partial ? { current: data.current.cost.marginUsd, previous: data.previous.cost.marginUsd } : undefined}
      note={
        data
          ? `${formatUsd(data.current.cost.revenueUsd)} revenue, ${formatUsd(data.current.cost.totalUsd)} cost${partial ? ". Partial data" : ""}`
          : undefined
      }
    />
  );
}
