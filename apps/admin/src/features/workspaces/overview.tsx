import { Link as ChakraLink, Stack, Text } from "@chakra-ui/react";
import type { AdminWorkspaceDetail } from "@narriflow/validators/admin/workspaces";
import { Link } from "@tanstack/react-router";
import { CopyableId } from "../../components/copyable-id";
import { RecordColumns } from "../../components/detail-layout";
import { type Metric, MetricStrip } from "../../components/metric-strip";
import { Panel } from "../../components/panel";
import { Property, PropertyList } from "../../components/property-list";
import { RelativeTime } from "../../components/relative-time";
import { useApp } from "../../lib/app-context";
import { formatMoney, formatNumber } from "../../lib/format";
import { CreditMeter, DailyUsage } from "./credit-usage";
import { RecentFailures } from "./failures";
import { ProviderCost } from "./provider-cost";
import { stripeUrl } from "../../lib/stripe";
import { useWorkspace } from "./use-workspace";

export function WorkspaceOverview({ id }: { id: string }) {
  const { data: workspace } = useWorkspace(id);
  // The layout shows the loading and error states of this same query.
  if (!workspace) return null;
  // The record's `used` includes what running work holds.
  const { used, reserved, limit, renewsAt } = workspace.credits;

  return (
    <Stack gap="4">
      <MetricStrip label="Workspace figures" metrics={figures(workspace)} />
      <RecordColumns
        rail={
          <>
            <Details workspace={workspace} />
            <Integrations integrations={workspace.integrations} />
            <Stripe billing={workspace.billing} />
          </>
        }
      >
        <Stack gap="4">
          <Panel
            title="Credits this month"
            description={
              <>
                {formatNumber(limit)} in all · renews <RelativeTime value={renewsAt} />
              </>
            }
            actions={
              <ChakraLink asChild fontSize="13px" fontWeight="500" color="accent.fg">
                <Link to="/workspaces/$id/credits" params={{ id }}>
                  Grants and limits
                </Link>
              </ChakraLink>
            }
          >
            <Stack gap="4">
              <CreditMeter used={used - reserved} held={reserved} limit={limit} />
              <DailyUsage workspaceId={id} />
            </Stack>
          </Panel>
          <ProviderCost id={id} />
          <RecentFailures id={id} />
        </Stack>
      </RecordColumns>
    </Stack>
  );
}

function figures({ estimatedMonthlyUsd, credits, counts }: AdminWorkspaceDetail): Metric[] {
  return [
    {
      id: "value",
      label: "Est. monthly value",
      value: formatMoney(Math.round(estimatedMonthlyUsd * 100)),
      context: estimatedMonthlyUsd > 0 ? "List price" : "Not paying",
    },
    {
      id: "left",
      label: "Credits left",
      value: formatNumber(Math.max(0, credits.limit - credits.used)),
      context: `of ${formatNumber(credits.limit)}`,
    },
    { id: "projects", label: "Projects", value: formatNumber(counts.projects) },
    { id: "clips", label: "Clips", value: formatNumber(counts.clips) },
    { id: "members", label: "Members", value: formatNumber(counts.members) },
  ];
}

function Details({ workspace }: { workspace: AdminWorkspaceDetail }) {
  const { owner } = workspace;
  return (
    <Panel title="Details">
      <PropertyList>
        <Property label="Owner">
          <ChakraLink asChild color="accent.fg">
            <Link to="/users/$id" params={{ id: owner.id }}>
              {owner.name ?? owner.email ?? owner.id}
            </Link>
          </ChakraLink>
          {owner.name && owner.email ? (
            <Text fontSize="12px" lineHeight="16px" color="fg.muted">
              {owner.email}
            </Text>
          ) : null}
        </Property>
        <Property label="Type">{workspace.isPersonal ? "Personal" : "Team"}</Property>
        <Property label="Timezone">{workspace.timezone}</Property>
        <Property label="Created">
          <RelativeTime value={workspace.createdAt} />
        </Property>
      </PropertyList>
    </Panel>
  );
}

/** Only what is in use; the rest is named in one line. */
function Integrations({ integrations }: { integrations: AdminWorkspaceDetail["integrations"] }) {
  const { apiKeys, webhooks, autopilotRules, socialAccounts } = integrations;
  const state = (parts: readonly (readonly [number, string])[]) =>
    parts
      .filter(([count]) => count > 0)
      .map(([count, word]) => `${formatNumber(count)} ${word}`)
      .join(", ");
  const rows = [
    { label: "API keys", none: "API keys", text: state([[apiKeys, "active"]]) },
    { label: "Webhooks", none: "webhooks", text: state([[webhooks.active, "active"], [webhooks.disabled, "disabled"]]) },
    {
      label: "Autopilot rules",
      none: "Autopilot rules",
      text: state([[autopilotRules.active, "active"], [autopilotRules.paused, "paused"]]),
    },
    {
      label: "Social accounts",
      none: "social accounts",
      text: state([[socialAccounts.active, "active"], [socialAccounts.expired, "expired"]]),
    },
  ];
  const used = rows.filter((row) => row.text);
  const unused = rows.filter((row) => !row.text).map((row) => row.none);

  return (
    <Panel title="Integrations">
      <Stack gap="2">
        {used.length > 0 ? (
          <PropertyList>
            {used.map((row) => (
              <Property key={row.label} label={row.label}>
                {row.text}
              </Property>
            ))}
          </PropertyList>
        ) : null}
        {unused.length > 0 ? (
          <Text fontSize="13px" lineHeight="20px" color="fg.muted">
            No {new Intl.ListFormat("en-US", { type: "disjunction" }).format(unused)}.
          </Text>
        ) : null}
      </Stack>
    </Panel>
  );
}

function Stripe({ billing }: { billing: AdminWorkspaceDetail["billing"] }) {
  const { env } = useApp();
  const records = [
    { label: "Customer", id: billing?.customerId, kind: "customers" as const },
    { label: "Subscription", id: billing?.subscriptionId, kind: "subscriptions" as const },
  ];
  const known = records.filter((record) => record.id);

  return (
    <Panel title="Stripe">
      {known.length === 0 ? (
        <Text fontSize="13px" lineHeight="20px" color="fg.muted">
          No Stripe customer.
        </Text>
      ) : (
        <PropertyList>
          {known.map(({ label, id, kind }) => (
            <Property key={label} label={label}>
              <CopyableId value={id!} label={`${label.toLowerCase()} ID`} />
              <ChakraLink
                href={stripeUrl(env.appEnv, kind, id!)}
                target="_blank"
                rel="noreferrer"
                display="block"
                w="fit-content"
                fontSize="12px"
                color="accent.fg"
              >
                Open in Stripe
              </ChakraLink>
            </Property>
          ))}
        </PropertyList>
      )}
    </Panel>
  );
}
