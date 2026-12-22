import { SimpleGrid, Stack, Text } from "@chakra-ui/react";
import type { AdminWorkspaceDetail } from "@narriflow/validators/admin/workspaces";
import { Money } from "../../components/money";
import { Panel } from "../../components/panel";
import { Property, PropertyList } from "../../components/property-list";
import { StatCard } from "../../components/stat-card";
import { ToneBadge } from "../../components/tone-badge";
import { formatNumber, formatUtc } from "../../lib/format";
import { ProviderCost } from "./provider-cost";
import { useWorkspace } from "./use-workspace";

export function WorkspaceOverview({ id }: { id: string }) {
  const { data: workspace } = useWorkspace(id);
  // The layout shows the loading and error states of this same query.
  if (!workspace) return null;
  const { counts, credits, integrations } = workspace;

  return (
    <Stack gap="4">
      <SimpleGrid columns={{ base: 1, sm: 2, lg: 4 }} gap="3">
        <StatCard
          label="Est. monthly value"
          value={<Money amountMinor={Math.round(workspace.estimatedMonthlyUsd * 100)} />}
        />
        <StatCard label="Credits used" value={`${formatNumber(credits.used)} / ${formatNumber(credits.limit)}`} />
        <StatCard label="Projects" value={formatNumber(counts.projects)} />
        <StatCard label="Clips" value={formatNumber(counts.clips)} />
      </SimpleGrid>
      <Attention workspace={workspace} />
      <ProviderCost id={id} />
      <Panel title="Integrations">
        <PropertyList>
          <Property label="API keys">{formatNumber(integrations.apiKeys)} active</Property>
          <Property label="Webhooks">
            {integrations.webhooks.active} active, {integrations.webhooks.disabled} disabled
          </Property>
          <Property label="Autopilot rules">
            {integrations.autopilotRules.active} active, {integrations.autopilotRules.paused} paused
          </Property>
          <Property label="Social accounts">
            {integrations.socialAccounts.active} active, {integrations.socialAccounts.expired} expired
          </Property>
          <Property label="Members">{formatNumber(counts.members)}</Property>
        </PropertyList>
      </Panel>
    </Stack>
  );
}

function Attention({ workspace }: { workspace: AdminWorkspaceDetail }) {
  const { attention, billing, suspendedAt, suspensionReason } = workspace;
  const items = [
    suspendedAt && {
      tone: "danger" as const,
      label: "Suspended",
      text: `Since ${formatUtc(new Date(suspendedAt))}. ${suspensionReason ?? ""}`,
    },
    billing?.attentionReason && { tone: "warning" as const, label: "Billing", text: billing.attentionReason },
    attention.openSourceRefunds > 0 && {
      tone: "warning" as const,
      label: "Refunds",
      text: `${formatNumber(attention.openSourceRefunds)} source refunds are open.`,
    },
    attention.failedImports > 0 && {
      tone: "warning" as const,
      label: "Imports",
      text: `${formatNumber(attention.failedImports)} imports failed.`,
    },
    attention.failedRuns > 0 && {
      tone: "warning" as const,
      label: "Jobs",
      text: `${formatNumber(attention.failedRuns)} workflow runs failed in the last 30 days.`,
    },
  ].filter((item) => !!item);

  return (
    <Panel title="Needs attention">
      {items.length === 0 ? (
        <Text fontSize="13px" color="fg.muted">
          Nothing needs attention.
        </Text>
      ) : (
        <Stack as="ul" gap="2" listStyleType="none" fontSize="13px">
          {items.map((item) => (
            <Stack as="li" key={item.label} direction="row" gap="2" align="baseline">
              <ToneBadge tone={item.tone}>{item.label}</ToneBadge>
              <Text>{item.text}</Text>
            </Stack>
          ))}
        </Stack>
      )}
    </Panel>
  );
}
