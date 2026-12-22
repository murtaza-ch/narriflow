import { Stack, Table, Text } from "@chakra-ui/react";
import {
  adminLiveSubscriptionOptions,
  adminPaymentsOptions,
  adminWorkspaceBillingOptions,
} from "@narriflow/api-client/admin/subscriptions";
import { Button } from "@narriflow/ui/components/button";
import { Bone } from "@narriflow/ui/components/page-loading";
import type { AdminLiveSubscription, AdminWorkspaceBilling } from "@narriflow/validators/admin/subscriptions";
import { useQuery } from "@tanstack/react-query";
import { describeDiscount } from "../../components/billing/discount";
import { RefundPayment } from "../../components/billing/refund-action";
import { ProviderStatusBadge, providerStatusLabel } from "../../components/billing/status";
import { CopyableId } from "../../components/copyable-id";
import { ErrorState } from "../../components/error-state";
import { Money } from "../../components/money";
import { Panel } from "../../components/panel";
import { Property, PropertyList } from "../../components/property-list";
import { RelativeTime } from "../../components/relative-time";
import { SimpleTable } from "../../components/simple-table";
import { ToneBadge } from "../../components/tone-badge";
import { HealthBadge, tierName } from "../../components/workspace-status";
import { formatMoney, formatUtc } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";

/** The Workspace's Billing tab: recorded facts first, then what Stripe says now. */
export function WorkspaceBilling({ id }: { id: string }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminWorkspaceBillingOptions(transport, scope, id));

  if (!result.data) {
    return result.error ? (
      <ErrorState error={result.error} onRetry={() => void result.refetch()} />
    ) : (
      <Bone h="40" w="full" />
    );
  }
  const billing = result.data;

  return (
    <Stack gap="4">
      <Summary workspaceId={id} billing={billing} />
      {billing.account?.customerId ? <Payments workspaceId={id} /> : null}
      <Transitions rows={billing.transitions} />
      <Attempts rows={billing.attempts} />
      <Webhooks rows={billing.webhooks} />
    </Stack>
  );
}

const date = (value: string | null) => (value ? formatUtc(new Date(value)) : null);

function Summary({ workspaceId, billing }: { workspaceId: string; billing: AdminWorkspaceBilling }) {
  const { account, tier } = billing;
  if (!account) {
    return (
      <Panel title="Subscription">
        <Text fontSize="13px" color="fg.muted">
          This workspace has no billing account.
        </Text>
      </Panel>
    );
  }
  return (
    <Panel title="Subscription" description="As last read from Stripe.">
      <PropertyList>
        <Property label="Plan">
          {tierName(tier)}
          {account.interval ? ` · ${account.interval}` : ""}
        </Property>
        <Property label="Provider status">
          <ProviderStatusBadge status={account.providerStatus} complimentary={account.complimentary} />
        </Property>
        <Property label="Billing health">
          <HealthBadge health={account.health} />
        </Property>
        {account.attentionReason ? <Property label="Attention">{account.attentionReason}</Property> : null}
        <Property label="Period ends">{date(account.currentPeriodEndAt)}</Property>
        {account.trialEndAt ? <Property label="Trial ends">{date(account.trialEndAt)}</Property> : null}
        <Property label="Renewal">
          {account.providerStatus === null
            ? null
            : account.complimentary
              ? "Does not renew"
              : account.cancelAtPeriodEnd
                ? `Cancels at period end${account.ownerDeleted ? " (owner deleted their account)" : ""}`
                : "Renews"}
        </Property>
        {account.graceDeadlineAt ? <Property label="Grace ends">{date(account.graceDeadlineAt)}</Property> : null}
        <Property label="Extra seats">
          {account.desiredSeats} wanted, {account.synchronizedSeats ?? "none"} billed
        </Property>
        <Property label="Last verified">
          {account.lastVerifiedAt ? <RelativeTime value={account.lastVerifiedAt} /> : "Never"}
        </Property>
        {account.customerId ? <LiveDiscounts workspaceId={workspaceId} /> : null}
      </PropertyList>
    </Panel>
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
                {discount.endsAt ? `, until ${date(discount.endsAt)}` : ""}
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

function Payments({ workspaceId }: { workspaceId: string }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminPaymentsOptions(transport, scope, workspaceId));
  return (
    <Panel title="Payments" description="Read from Stripe.">
      {!result.data ? (
        result.error ? (
          <ErrorState error={result.error} onRetry={() => void result.refetch()} />
        ) : (
          <Bone h="24" w="full" />
        )
      ) : (
        <Stack gap="2">
          <SimpleTable
            label="Payments"
            columns={["Date", "Amount", "Refunded", "Status", "Payment", ""]}
            empty="No payments."
          >
            {result.data.items.map((payment) => (
              <Table.Row key={payment.id}>
                <Table.Cell whiteSpace="nowrap">
                  <RelativeTime value={payment.createdAt} />
                </Table.Cell>
                <Table.Cell textAlign="end">
                  <Money amountMinor={payment.amountCents} currency={payment.currency} exact />
                </Table.Cell>
                <Table.Cell textAlign="end">
                  {payment.refundedCents ? formatMoney(payment.refundedCents, payment.currency, { exact: true }) : "—"}
                  {payment.refunds.some((refund) => refund.status && refund.status !== "succeeded") ? (
                    <Text color="fg.muted">
                      {payment.refunds
                        .filter((refund) => refund.status && refund.status !== "succeeded")
                        .map((refund) => `${formatMoney(refund.amountCents, payment.currency, { exact: true })} ${refund.status}`)
                        .join(", ")}
                    </Text>
                  ) : null}
                </Table.Cell>
                <Table.Cell>
                  <ToneBadge
                    tone={payment.disputed || payment.status === "failed" ? "danger" : payment.status === "succeeded" ? "success" : "warning"}
                  >
                    {payment.disputed ? "Disputed" : providerStatusLabel(payment.status)}
                  </ToneBadge>
                </Table.Cell>
                <Table.Cell>
                  <CopyableId value={payment.id} label="payment ID" />
                </Table.Cell>
                <Table.Cell textAlign="end">
                  {payment.refundableCents > 0 ? (
                    <RefundPayment
                      workspaceId={workspaceId}
                      payment={payment}
                      trigger={
                        <Button size="xs" variant="outline">
                          Refund
                        </Button>
                      }
                    />
                  ) : null}
                </Table.Cell>
              </Table.Row>
            ))}
          </SimpleTable>
          {result.data.hasMore ? (
            <Text fontSize="12px" color="fg.muted">
              Only the latest 50 payments are shown. Open the customer in Stripe for older ones.
            </Text>
          ) : null}
        </Stack>
      )}
    </Panel>
  );
}

function Transitions({ rows }: { rows: AdminWorkspaceBilling["transitions"] }) {
  return (
    <Panel title="Billing changes">
      <SimpleTable label="Billing changes" columns={["Effective", "Plan", "Access", "Provider status", "Reason"]} empty="No changes yet.">
        {rows.map((row) => (
          <Table.Row key={row.id}>
            <Table.Cell whiteSpace="nowrap">
              <RelativeTime value={row.effectiveAt} />
            </Table.Cell>
            <Table.Cell whiteSpace="nowrap">
              {tierName(row.previousTier)} → {tierName(row.nextTier)}
            </Table.Cell>
            <Table.Cell whiteSpace="nowrap">
              {row.previousStatus === row.nextStatus ? row.nextStatus : `${row.previousStatus} → ${row.nextStatus}`}
            </Table.Cell>
            <Table.Cell>{row.providerStatus ? providerStatusLabel(row.providerStatus) : "—"}</Table.Cell>
            <Table.Cell>
              {row.reason}
              {row.subscriptionId ? (
                <Text>
                  <CopyableId value={row.subscriptionId} label="subscription ID" />
                </Text>
              ) : null}
            </Table.Cell>
          </Table.Row>
        ))}
      </SimpleTable>
    </Panel>
  );
}

function Attempts({ rows }: { rows: AdminWorkspaceBilling["attempts"] }) {
  return (
    <Panel title="Checkouts and plan changes">
      <SimpleTable label="Checkouts and plan changes" columns={["Kind", "Target", "Status", "Payment", "Created"]} empty="No attempts.">
        {rows.map((row) => (
          <Table.Row key={row.id}>
            <Table.Cell whiteSpace="nowrap">{row.kind === "checkout" ? "Checkout" : "Plan change"}</Table.Cell>
            <Table.Cell whiteSpace="nowrap">
              {tierName(row.tier)} {row.interval}
            </Table.Cell>
            <Table.Cell>{row.status ?? "—"}</Table.Cell>
            <Table.Cell>{row.paymentStatus ?? "—"}</Table.Cell>
            <Table.Cell whiteSpace="nowrap">
              <RelativeTime value={row.createdAt} />
            </Table.Cell>
          </Table.Row>
        ))}
      </SimpleTable>
    </Panel>
  );
}

function Webhooks({ rows }: { rows: AdminWorkspaceBilling["webhooks"] }) {
  return (
    <Panel title="Recent Stripe events">
      <SimpleTable label="Recent Stripe events" columns={["Type", "Status", "Processed", "Event"]} empty="No events received.">
        {rows.map((row) => (
          <Table.Row key={row.eventId}>
            <Table.Cell>{row.eventType}</Table.Cell>
            <Table.Cell>{row.status}</Table.Cell>
            <Table.Cell whiteSpace="nowrap">
              <RelativeTime value={row.processedAt} />
            </Table.Cell>
            <Table.Cell>
              <CopyableId value={row.eventId} label="event ID" />
            </Table.Cell>
          </Table.Row>
        ))}
      </SimpleTable>
    </Panel>
  );
}
