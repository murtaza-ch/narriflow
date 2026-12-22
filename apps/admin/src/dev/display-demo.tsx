import { Flex, Grid, SimpleGrid, Stack, Text } from "@chakra-ui/react";
import { Chart, useChart } from "@chakra-ui/charts";
import { ApiError } from "@narriflow/api-client";
import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis } from "recharts";
import { ChartCard } from "../components/chart-card";
import { CopyableId } from "../components/copyable-id";
import { DetailLayout } from "../components/detail-layout";
import { ErrorState } from "../components/error-state";
import { Money } from "../components/money";
import { Panel } from "../components/panel";
import { Property, PropertyList } from "../components/property-list";
import { RelativeTime } from "../components/relative-time";
import { StatCard } from "../components/stat-card";
import { Timeline } from "../components/timeline";
import { ToneBadge } from "../components/tone-badge";
import { formatNumber } from "../lib/format";
import { CREDIT_DAYS } from "./fixtures";

const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);

function CreditsChart() {
  const chart = useChart({ data: CREDIT_DAYS, series: [{ name: "credits", color: "accent.solid", label: "Credits used" }] });
  return (
    <Chart.Root h="56" aspectRatio="auto" chart={chart}>
      <BarChart responsive data={chart.data} barCategoryGap="30%">
        <CartesianGrid stroke={chart.color("border.subtle")} vertical={false} />
        <XAxis dataKey={chart.key("day")} axisLine={false} tickLine={false} stroke={chart.color("fg.muted")} />
        <YAxis width={36} axisLine={false} tickLine={false} stroke={chart.color("fg.muted")} />
        <Tooltip cursor={{ fill: chart.color("bg.soft") }} isAnimationActive={false} content={<Chart.Tooltip />} />
        {chart.series.map((item) => (
          <Bar
            key={item.name}
            dataKey={chart.key(item.name)}
            fill={chart.color(item.color)}
            radius={[4, 4, 0, 0]}
            maxBarSize={24}
            isAnimationActive={false}
          />
        ))}
      </BarChart>
    </Chart.Root>
  );
}

export function StatsDemo() {
  return (
    <Stack gap="3">
      <SimpleGrid columns={{ base: 1, sm: 2, xl: 4 }} gap="3">
        <StatCard label="New workspaces" value={formatNumber(128)} change={{ current: 128, previous: 104 }} />
        <StatCard label="Failed renders" value={formatNumber(37)} change={{ current: 37, previous: 21, good: "down" }} />
        <StatCard label="Revenue" value={<Money amountMinor={4182500} />} change={{ current: 4182500, previous: 4182500 }} />
        <StatCard label="Active now" value="" loading />
      </SimpleGrid>
      <Grid templateColumns={{ base: "minmax(0, 1fr)", xl: "repeat(3, minmax(0, 1fr))" }} gap="3">
        <ChartCard
          title="Credits used per day"
          description="Last 14 days"
          table={{ columns: ["Day", "Credits"], rows: CREDIT_DAYS.map((row) => [row.day, formatNumber(row.credits)]) }}
        >
          <CreditsChart />
        </ChartCard>
        <ChartCard title="Loading chart" table={{ columns: [], rows: [] }} loading>
          {null}
        </ChartCard>
        <ChartCard title="Empty chart" table={{ columns: ["Day"], rows: [] }}>
          {null}
        </ChartCard>
      </Grid>
    </Stack>
  );
}

export function DetailDemo() {
  return (
    <DetailLayout
      title="Harbour Studio 1"
      badges={
        <Flex gap="1.5">
          <ToneBadge tone="info">Pro</ToneBadge>
          <ToneBadge tone="success">Active</ToneBadge>
          <ToneBadge tone="warning">Past due</ToneBadge>
          <ToneBadge tone="danger">Suspended</ToneBadge>
          <ToneBadge>Draft</ToneBadge>
        </Flex>
      }
      meta={
        <>
          <CopyableId value="ws_fixture_0001" />
          <Text>
            Created <RelativeTime value={ago(24 * 40)} />
          </Text>
        </>
      }
      tabs={[
        { label: "Overview", link: { to: "/_dev/components" } },
        { label: "Members", link: { to: "/users" } },
      ]}
      aside={
        <Panel title="Properties">
          <PropertyList>
            <Property label="Owner">owner1@example.test</Property>
            <Property label="Spend">
              <Money amountMinor={2900} />
            </Property>
            <Property label="Credits">{formatNumber(1200)}</Property>
            <Property label="Coupon">{null}</Property>
          </PropertyList>
        </Panel>
      }
    >
      <Stack gap="3">
        <Panel title="Activity">
          <Timeline
            entries={[
              { id: "1", title: "Workspace suspended", at: ago(2), tone: "danger", children: "Chargeback on the last invoice." },
              { id: "2", title: "Payment failed", at: ago(30), tone: "warning" },
              { id: "3", title: "Credits granted", at: ago(200), tone: "success", children: "500 credits, goodwill." },
              { id: "4", title: "Workspace created", at: ago(24 * 40) },
            ]}
          />
        </Panel>
        <Panel title="Empty timeline">
          <Timeline entries={[]} />
        </Panel>
        <Panel title="Failed read">
          <ErrorState
            error={new ApiError({ code: "internal_error", status: 500, message: "The record could not be read.", requestId: "req_fixture_2c41" })}
            onRetry={() => {}}
          />
        </Panel>
      </Stack>
    </DetailLayout>
  );
}
