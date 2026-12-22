import { Box, Flex, Grid, Link as ChakraLink, Stack, Text } from "@chakra-ui/react";
import { adminLiveSubscriptionOptions, adminWorkspaceBillingOptions } from "@narriflow/api-client/admin/subscriptions";
import { Button } from "@narriflow/ui/components/button";
import { Bone } from "@narriflow/ui/components/page-loading";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import type { AdminLiveSubscription, AdminWorkspaceBilling } from "@narriflow/validators/admin/subscriptions";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { describeDiscount } from "../../components/billing/discount";
import { stripeUrl } from "../../lib/stripe";
import { CopyableId } from "../../components/copyable-id";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { Property, PropertyList } from "../../components/property-list";
import { ToneBadge } from "../../components/tone-badge";
import { billingReason, HealthBadge, tierName } from "../../components/workspace-status";
import { useApp } from "../../lib/app-context";
import { formatDay, formatInstant, formatNumber, formatUtc } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { periodEndOf, renewalNeedsCheck, renewalText, subscriptionState } from "./facts";
import { Attempts, Transitions, Webhooks } from "./history";
import { Payments } from "./payments";

/** The Workspace's Billing tab: where the subscription stands, then what was paid and what changed. */
export function WorkspaceBilling({ id }: { id: string }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminWorkspaceBillingOptions(transport, scope, id));

  if (!result.data) {
    return result.error ? (
      <Panel label="Billing">
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      </Panel>
    ) : (
      <Stack gap="4" aria-busy>
        <Bone h="48" w="full" />
        <Bone h="40" w="full" />
      </Stack>
    );
  }
  const billing = result.data;
  if (!billing.account) {
    return (
      <Panel title="Subscription">
        <Text fontSize="13px" color="fg.muted">
          This workspace has no billing account.
        </Text>
      </Panel>
    );
  }

  return (
    <Stack gap="4">
      <Summary workspaceId={id} tier={billing.tier} account={billing.account} />
      <Histories workspaceId={id} plan={tierName(billing.tier)} paid={Boolean(billing.account.customerId)} />
    </Stack>
  );
}

/** A name whose first word a phone drops, so the four fit one line. */
const short = (first: string, rest: string, phone: string) => (
  <>
    <Box as="span" hideBelow="sm">
      {first} {rest}
    </Box>
    <Box as="span" hideFrom="sm">
      {phone}
    </Box>
  </>
);

const HISTORIES = [
  { value: "payments", label: "Payments", note: "Read from Stripe." },
  { value: "changes", label: short("Billing", "changes", "Changes"), note: "Plan and access changes." },
  { value: "attempts", label: "Checkouts", note: "Checkouts and plan changes." },
  { value: "events", label: short("Stripe", "events", "Events"), note: "Events received from Stripe." },
];

/** One history at a time, read when it is chosen. `paid` is whether Stripe knows this Workspace. */
function Histories({ workspaceId, plan, paid }: { workspaceId: string; plan: string; paid: boolean }) {
  const offered = paid ? HISTORIES : HISTORIES.filter((history) => history.value !== "payments");
  const [chosen, setChosen] = useState<string | null>(null);
  const shown = offered.find((history) => history.value === chosen) ?? offered[0]!;

  return (
    <Stack gap="3" minW="0">
      <Flex wrap="wrap" align="center" justify="space-between" columnGap="3" rowGap="1">
        <Box maxW="full" overflowX="auto">
          <SegmentedControl
            aria-label="Billing history"
            value={shown.value}
            items={offered.map(({ value, label }) => ({ value, label }))}
            css={{ "& [data-part=item]": { whiteSpace: "nowrap" } }}
            onValueChange={setChosen}
          />
        </Box>
        <Text fontSize="12px" color="fg.muted">
          {shown.note}
        </Text>
      </Flex>
      {/* Kept while another is shown: a refund whose outcome is unknown stays with it. */}
      {paid ? (
        <Box hidden={shown.value !== "payments"}>
          <Payments workspaceId={workspaceId} plan={plan} />
        </Box>
      ) : null}
      {shown.value === "changes" ? <Transitions workspaceId={workspaceId} /> : null}
      {shown.value === "attempts" ? <Attempts workspaceId={workspaceId} /> : null}
      {shown.value === "events" ? <Webhooks workspaceId={workspaceId} /> : null}
    </Stack>
  );
}

type Account = NonNullable<AdminWorkspaceBilling["account"]>;

const day = (value: string) => formatDay(new Date(value));

/** A date as written, with the instant behind it. */
const When = ({ value, children }: { value: string; children: string }) => (
  <time dateTime={value} title={formatInstant(new Date(value))}>
    {children}
  </time>
);

function Summary({ workspaceId, tier, account }: { workspaceId: string; tier: AdminWorkspaceBilling["tier"]; account: Account }) {
  const { env } = useApp();
  const endsAt = periodEndOf(account);
  const state = subscriptionState(account);
  const renewal = renewalText({ ...account, endsAt }, endsAt ? day(endsAt) : null);
  const billed = account.synchronizedSeats ?? 0;

  return (
    <Panel title="Subscription" description="As last read from Stripe.">
      <Grid templateColumns={{ base: "minmax(0, 1fr)", lg: "repeat(2, minmax(0, 1fr))" }} columnGap="8" rowGap="2" alignItems="start">
        <PropertyList>
          <Property label="Plan">
            {tierName(tier)}
            {account.interval ? ` · ${account.interval === "annual" ? "Annual" : "Monthly"}` : ""}
          </Property>
          <Property label="Status">{state ? <ToneBadge tone={state.tone}>{state.label}</ToneBadge> : "No subscription"}</Property>
          <Property label="Renewal">
            {renewal && endsAt ? <When value={endsAt}>{renewal}</When> : renewal}
            {account.ownerDeleted && account.cancelAtPeriodEnd ? " (owner deleted their account)" : ""}
            {renewalNeedsCheck({ ...account, endsAt }) ? (
              <Box as="span" display="inline-block" ms="2" verticalAlign="middle">
                <ToneBadge tone="warning">Check renewal</ToneBadge>
              </Box>
            ) : null}
          </Property>
          {account.graceDeadlineAt ? (
            <Property label="Grace ends">
              <When value={account.graceDeadlineAt}>{day(account.graceDeadlineAt)}</When>
            </Property>
          ) : null}
          {account.desiredSeats > 0 || billed > 0 ? (
            <Property label="Extra seats">
              {account.desiredSeats === billed || account.complimentary ? (
                formatNumber(billed)
              ) : (
                <ToneBadge tone="warning">
                  {formatNumber(billed)} of {formatNumber(account.desiredSeats)} billed
                </ToneBadge>
              )}
            </Property>
          ) : null}
          {account.customerId ? <LiveDiscounts workspaceId={workspaceId} /> : null}
        </PropertyList>
        <PropertyList>
          <Property label="Billing health">
            <HealthBadge health={account.health} />
          </Property>
          {account.attentionReason ? (
            <Property label="Why">
              <span title={account.attentionReason}>{billingReason(account.attentionReason)}</span>
            </Property>
          ) : null}
          <Property label="Last checked">
            {account.lastVerifiedAt ? formatUtc(new Date(account.lastVerifiedAt)) : "Never"}
          </Property>
          <Property label="Customer">
            {account.customerId ? <StripeRecord id={account.customerId} label="customer ID" href={stripeUrl(env.appEnv, "customers", account.customerId)} /> : "None"}
          </Property>
          <Property label="Subscription">
            {account.subscriptionId ? (
              <StripeRecord id={account.subscriptionId} label="subscription ID" href={stripeUrl(env.appEnv, "subscriptions", account.subscriptionId)} />
            ) : (
              "None"
            )}
          </Property>
        </PropertyList>
      </Grid>
    </Panel>
  );
}

function StripeRecord({ id, label, href }: { id: string; label: string; href: string }) {
  return (
    <Stack as="span" display="flex" direction="row" wrap="wrap" align="center" columnGap="3" rowGap="0">
      <CopyableId value={id} label={label} />
      <ChakraLink href={href} target="_blank" rel="noreferrer" fontSize="12px" whiteSpace="nowrap">
        Open in Stripe
      </ChakraLink>
    </Stack>
  );
}

function LiveDiscounts({ workspaceId }: { workspaceId: string }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminLiveSubscriptionOptions(transport, scope, workspaceId));
  const subscription: AdminLiveSubscription["subscription"] | undefined = result.data?.subscription;
  return (
    <>
      <Property label="Discounts">
        {result.isPending ? (
          <Bone h="4" w="24" />
        ) : result.error && !result.data ? (
          <>
            Stripe could not be read.{" "}
            <Button size="xs" variant="plain" onClick={() => void result.refetch()}>
              Retry
            </Button>
          </>
        ) : subscription?.discounts.length ? (
          <Stack gap="1">
            {subscription.discounts.map((discount) => (
              <Text key={discount.couponId}>
                {discount.name ?? discount.couponId}: {describeDiscount(discount)}
                {discount.endsAt ? `, until ${day(discount.endsAt)}` : ""}
              </Text>
            ))}
          </Stack>
        ) : (
          "None"
        )}
      </Property>
      {subscription?.scheduledChange ? <Property label="Scheduled">A plan change is scheduled</Property> : null}
    </>
  );
}
