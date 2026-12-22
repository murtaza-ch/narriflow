import { Flex, Link as ChakraLink, Stack, Text } from "@chakra-ui/react";
import { Meter } from "@narriflow/ui/components/meter";
import { Bone } from "@narriflow/ui/components/page-loading";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { CopyableId } from "../../components/copyable-id";
import { DetailLayout } from "../../components/detail-layout";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { Property, PropertyList } from "../../components/property-list";
import { RelativeTime } from "../../components/relative-time";
import { useApp } from "../../lib/app-context";
import { formatNumber } from "../../lib/format";
import { CreditsActions } from "./actions/credits";
import { SubscriptionActions } from "./actions/subscription";
import { SupportSessionActions } from "./actions/support-session";
import { SuspensionActions } from "./actions/suspension";
import { StatusBadge, tierName } from "../../components/workspace-status";
import { useWorkspace } from "./use-workspace";

const TABS = [
  ["Overview", "/workspaces/$id"],
  ["Billing", "/workspaces/$id/billing"],
  ["Credits", "/workspaces/$id/credits"],
  ["Members", "/workspaces/$id/members"],
  ["Projects and jobs", "/workspaces/$id/jobs"],
  ["Activity", "/workspaces/$id/activity"],
  ["Notes", "/workspaces/$id/notes"],
] as const;

/** Header, side column and tabs of one Workspace. `children` is the tab. */
export function WorkspaceDetail({ id, children }: { id: string; children: ReactNode }) {
  const { env } = useApp();
  const result = useWorkspace(id);
  const workspace = result.data;

  if (!workspace) {
    return result.error ? (
      <ErrorState error={result.error} onRetry={() => void result.refetch()} />
    ) : (
      <Stack gap="3" aria-busy>
        <Bone h="8" w="64" />
        <Bone h="40" w="full" />
      </Stack>
    );
  }

  const stripe = `https://dashboard.stripe.com${env.appEnv === "production" ? "" : "/test"}`;
  const { billing, credits, owner } = workspace;

  return (
    <DetailLayout
      title={workspace.name}
      badges={<StatusBadge status={workspace.status} />}
      meta={
        <>
          <CopyableId value={workspace.id} label="Workspace ID" />
          <Text>{tierName(workspace.tier)}</Text>
          <Text>{owner.email ?? "No owner email"}</Text>
        </>
      }
      actions={
        <>
          <CreditsActions workspace={workspace} />
          <SupportSessionActions workspace={workspace} />
        </>
      }
      tabs={TABS.map(([label, to]) => ({ label, link: { to, params: { id } } }))}
      aside={
        <>
          <Panel title="Details">
            <PropertyList>
              <Property label="Owner">
                <ChakraLink asChild>
                  <Link to="/users/$id" params={{ id: owner.id }}>
                    {owner.name ?? owner.email ?? owner.id}
                  </Link>
                </ChakraLink>
              </Property>
              <Property label="Type">{workspace.isPersonal ? "Personal" : "Team"}</Property>
              <Property label="Plan">
                {[tierName(workspace.tier), billing?.interval].filter(Boolean).join(" · ")}
              </Property>
              <Property label="Timezone">{workspace.timezone}</Property>
              <Property label="Customer">
                {billing?.customerId ? (
                  <StripeId href={`${stripe}/customers/${billing.customerId}`} value={billing.customerId} />
                ) : null}
              </Property>
              <Property label="Subscription">
                {billing?.subscriptionId ? (
                  <StripeId href={`${stripe}/subscriptions/${billing.subscriptionId}`} value={billing.subscriptionId} />
                ) : null}
              </Property>
              <Property label="Created">
                <RelativeTime value={workspace.createdAt} />
              </Property>
            </PropertyList>
          </Panel>
          <Panel title="Credits this month">
            <Stack gap="2">
              <Meter
                value={credits.limit > 0 ? (credits.used / credits.limit) * 100 : 0}
                showValue={false}
                aria-label="Credits used this month"
              />
              <Flex justify="space-between" fontSize="13px" fontVariantNumeric="tabular-nums">
                <Text>
                  {formatNumber(credits.used)} of {formatNumber(credits.limit)}
                </Text>
                <Text color="fg.muted">
                  Renews <RelativeTime value={credits.renewsAt} />
                </Text>
              </Flex>
              {credits.reserved > 0 || credits.granted > 0 ? (
                <Text fontSize="12px" color="fg.muted">
                  {formatNumber(credits.reserved)} held by running work, {formatNumber(credits.granted)} granted
                </Text>
              ) : null}
            </Stack>
          </Panel>
          <SubscriptionActions workspace={workspace} />
          <SuspensionActions workspace={workspace} />
        </>
      }
    >
      {children}
    </DetailLayout>
  );
}

function StripeId({ href, value }: { href: string; value: string }) {
  return (
    <Stack gap="0.5" align="flex-start">
      <CopyableId value={value} />
      <ChakraLink href={href} target="_blank" rel="noreferrer" fontSize="12px">
        Open in Stripe
      </ChakraLink>
    </Stack>
  );
}
