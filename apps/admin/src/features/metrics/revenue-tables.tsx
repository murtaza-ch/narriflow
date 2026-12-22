/** Where the money and the cost of one period went. */
import { Link as ChakraLink, Table } from "@chakra-ui/react";
import type { AdminMetricsOverview } from "@narriflow/validators/admin/metrics";
import { Link } from "@tanstack/react-router";
import { Panel } from "../../components/panel";
import { Property, PropertyList } from "../../components/property-list";
import { SimpleTable } from "../../components/simple-table";
import { tierName } from "../../components/workspace-status";
import { formatNumber } from "../../lib/format";
import { formatPercent, formatUsd } from "./format";

const numeric = { fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" } as const;

export function PlanTable({ data }: { data: AdminMetricsOverview }) {
  return (
    <Panel
      title="By plan"
      description="Paying and MRR are today's. The rest covers the period, by the plan each workspace had when it began."
    >
      <SimpleTable
        label="Revenue and cost by plan"
        columns={["Plan", "Paying", "Est. MRR", "Revenue", "Cost", "Margin", "Churn"]}
        empty="No plan had a workspace in this period."
      >
        {data.plans.map((plan) => (
          <Table.Row key={plan.tier}>
            <Table.Cell>{tierName(plan.tier)}</Table.Cell>
            <Table.Cell {...numeric}>{formatNumber(plan.paying)}</Table.Cell>
            <Table.Cell {...numeric}>{formatUsd(plan.mrrUsd)}</Table.Cell>
            <Table.Cell {...numeric}>{formatUsd(plan.revenueUsd)}</Table.Cell>
            <Table.Cell {...numeric}>{formatUsd(plan.costUsd)}</Table.Cell>
            <Table.Cell {...numeric}>{formatUsd(plan.marginUsd)}</Table.Cell>
            <Table.Cell {...numeric}>{formatPercent(plan.churnRate)}</Table.Cell>
          </Table.Row>
        ))}
      </SimpleTable>
    </Panel>
  );
}

export function LowestMargins({ data }: { data: AdminMetricsOverview }) {
  return (
    <Panel title="Lowest margin workspaces" description="Where the estimated cost most outweighs the revenue.">
      <SimpleTable
        label="Lowest margin workspaces"
        columns={["Workspace", "Plan", "Revenue", "Cost", "Margin"]}
        empty="No workspace had a recorded cost in this period."
      >
        {data.worstWorkspaces.map((workspace) => (
          <Table.Row key={workspace.workspaceId}>
            <Table.Cell maxW="56" truncate>
              <ChakraLink asChild fontWeight="500">
                <Link to="/workspaces/$id" params={{ id: workspace.workspaceId }}>
                  {workspace.name ?? workspace.workspaceId}
                </Link>
              </ChakraLink>
            </Table.Cell>
            <Table.Cell>{tierName(workspace.tier)}</Table.Cell>
            <Table.Cell {...numeric}>{formatUsd(workspace.revenueUsd)}</Table.Cell>
            <Table.Cell {...numeric}>{formatUsd(workspace.costUsd)}</Table.Cell>
            <Table.Cell {...numeric}>{formatUsd(workspace.marginUsd)}</Table.Cell>
          </Table.Row>
        ))}
      </SimpleTable>
    </Panel>
  );
}

export function CostBreakdown({ data }: { data: AdminMetricsOverview }) {
  const { cost } = data.current;
  return (
    <Panel
      title="Provider cost"
      description={
        data.costScaledToInvoices
          ? "Metered use, scaled to the provider invoices entered for this period."
          : "Metered use at rate-card prices. No provider invoice is entered for this period."
      }
    >
      <PropertyList>
        <Property label="Compute (Modal)">{formatUsd(cost.modalUsd)}</Property>
        <Property label="Transcription">{formatUsd(cost.transcriptionUsd)}</Property>
        <Property label="Shared invoices">{formatUsd(cost.sharedUsd)}</Property>
        <Property label="Total">{formatUsd(cost.totalUsd)}</Property>
        <Property label="Not tied to a workspace">{formatUsd(cost.unattributedUsd)}</Property>
        <Property label="Clips rendered">{formatNumber(cost.clipsRendered)}</Property>
      </PropertyList>
    </Panel>
  );
}
