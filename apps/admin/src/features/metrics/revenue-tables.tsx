/** The period's economics by plan, and the workspaces that earn least over their cost. */
import { Box, Flex, Link as ChakraLink, Table, Text } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import type { AdminMetricsOverview } from "@narriflow/validators/admin/metrics";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { chartVars, toneColor } from "../../components/charts/colors";
import { share } from "../../components/charts/math";
import { Partial } from "../../components/metric-strip";
import { Panel } from "../../components/panel";
import { SimpleTable } from "../../components/simple-table";
import { tierName } from "../../components/workspace-status";
import { formatNumber } from "../../lib/format";
import { formatPercent, usdColumn } from "./format";
import { isPartial, MARGIN_SECTIONS, PARTIAL_WHY } from "./retention";

const end = (label: string) => ({ label, align: "end" as const });

type Plan = AdminMetricsOverview["plans"][number];

const isEmpty = (plan: Plan) => [plan.paying, plan.mrrUsd, plan.revenueUsd, plan.costUsd, plan.marginUsd, plan.churnRate ?? 0].every((value) => value === 0);

const partialMargin = (data: AdminMetricsOverview) => (isPartial(data, ...MARGIN_SECTIONS) ? <Partial why={PARTIAL_WHY} /> : undefined);

/** A margin against zero: right of the middle earns, left of it loses. */
function MarginBar({ value, scale }: { value: number; scale: number }) {
  const width = `${share(Math.abs(value), scale) * 50}%`;
  return (
    <Box css={chartVars} aria-hidden position="relative" w="16" h="1.5" flexShrink={0} hideBelow="md">
      <Box position="absolute" insetY="-0.5" left="50%" w="1px" bg="border.emphasized" />
      {value === 0 ? null : (
        <Box
          position="absolute"
          insetY="0"
          borderRadius="full"
          minW="2px"
          w={width}
          {...(value > 0 ? { left: "50%" } : { right: "50%" })}
          bg={toneColor(value > 0 ? "primary" : "danger")}
        />
      )}
    </Box>
  );
}

/** A margin below zero is red. */
const margin = (value: number, usd: (value: number) => string) => (
  <Text as="span" color={value < 0 ? "danger.fg" : undefined} whiteSpace="nowrap">
    {usd(value)}
  </Text>
);

export function PlanTable({ data }: { data: AdminMetricsOverview }) {
  const [all, setAll] = useState(false);
  // Paying plans first, by what they bring in.
  const ordered = [...data.plans].sort((a, b) => b.mrrUsd - a.mrrUsd || b.paying - a.paying || b.costUsd - a.costUsd);
  const used = ordered.filter((plan) => !isEmpty(plan));
  const shown = all ? ordered : used;
  const hidden = ordered.length - used.length;
  const scale = Math.max(0, ...data.plans.map((plan) => Math.abs(plan.marginUsd)));
  const column = (field: "mrrUsd" | "revenueUsd" | "costUsd" | "marginUsd") => usdColumn(shown.map((plan) => plan[field]));
  const [mrr, revenue, cost, earned] = [column("mrrUsd"), column("revenueUsd"), column("costUsd"), column("marginUsd")];

  return (
    <Panel
      title="By plan"
      description="Paying and MRR are today's. The rest covers the period, by the plan each workspace had when it began."
      actions={partialMargin(data)}
      footer={
        hidden ? (
          <Button size="xs" variant="ghost" aria-expanded={all} onClick={() => setAll(!all)} mx="-2.5">
            {all ? "Show plans with figures only" : "Show all plans"}
          </Button>
        ) : undefined
      }
      flush
    >
      <SimpleTable
        label="Revenue and cost by plan"
        columns={["Plan", end("Paying"), end("Est. MRR"), end("Revenue"), end("Cost"), end("Margin"), end("Churn")]}
        empty="No plan has a figure for this period"
      >
        {shown.map((plan) => (
          <Table.Row key={plan.tier}>
            <Table.Cell fontWeight="500">{tierName(plan.tier)}</Table.Cell>
            <Table.Cell>{formatNumber(plan.paying)}</Table.Cell>
            <Table.Cell>{mrr(plan.mrrUsd)}</Table.Cell>
            <Table.Cell>{revenue(plan.revenueUsd)}</Table.Cell>
            <Table.Cell>{cost(plan.costUsd)}</Table.Cell>
            <Table.Cell>
              <Flex align="center" justify="flex-end" gap="3">
                <MarginBar value={plan.marginUsd} scale={scale} />
                <Box minW="16">{margin(plan.marginUsd, earned)}</Box>
              </Flex>
            </Table.Cell>
            <Table.Cell>{formatPercent(plan.churnRate)}</Table.Cell>
          </Table.Row>
        ))}
      </SimpleTable>
    </Panel>
  );
}

export function LowestMargins({ data }: { data: AdminMetricsOverview }) {
  const column = (field: "revenueUsd" | "costUsd" | "marginUsd") => usdColumn(data.worstWorkspaces.map((workspace) => workspace[field]));
  const [revenue, cost, earned] = [column("revenueUsd"), column("costUsd"), column("marginUsd")];

  return (
    <Panel
      title="Lowest estimated margins"
      description="Workspaces with a recorded cost in this period, lowest margin first"
      actions={partialMargin(data)}
      flush
    >
      <SimpleTable
        label="Lowest estimated margins"
        columns={["Workspace", "Plan", end("Revenue"), end("Cost"), end("Margin")]}
        empty="No workspace had a recorded cost in this period"
      >
        {data.worstWorkspaces.map((workspace) => (
          <Table.Row key={workspace.workspaceId}>
            <Table.Cell fontWeight="500" maxW={{ md: "0" }} w={{ md: "40%" }}>
              <ChakraLink asChild color="fg" display="block" truncate>
                <Link to="/workspaces/$id" params={{ id: workspace.workspaceId }}>
                  {workspace.name ?? workspace.workspaceId}
                </Link>
              </ChakraLink>
            </Table.Cell>
            <Table.Cell>{tierName(workspace.tier)}</Table.Cell>
            <Table.Cell>{revenue(workspace.revenueUsd)}</Table.Cell>
            <Table.Cell>{cost(workspace.costUsd)}</Table.Cell>
            <Table.Cell>{margin(workspace.marginUsd, earned)}</Table.Cell>
          </Table.Row>
        ))}
      </SimpleTable>
    </Panel>
  );
}
