/** What Narriflow recorded: plan changes, checkouts and the events Stripe sent. Each is read a page at a time. */
import { Stack, Text } from "@chakra-ui/react";
import {
  adminBillingAttemptsOptions,
  adminBillingTransitionsOptions,
  adminBillingWebhooksOptions,
} from "@narriflow/api-client/admin/subscriptions";
import {
  ADMIN_BILLING_ATTEMPT_KINDS,
  ADMIN_WEBHOOK_STATUSES,
  adminBillingAttemptsQuery,
  adminBillingTransitionsQuery,
  adminBillingWebhooksQuery,
  type AdminBillingAttempt,
  type AdminBillingTransition,
  type AdminBillingWebhook,
} from "@narriflow/validators/admin/subscriptions";
import { useQuery } from "@tanstack/react-query";
import { providerStatusLabel } from "../../components/billing/status";
import { words } from "../../components/billing/words";
import { CopyableId } from "../../components/copyable-id";
import type { FilterDefinition } from "../../components/filters/types";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { ResourceList } from "../../components/table/resource-list";
import { ToneBadge } from "../../components/tone-badge";
import { billingReason, STATUS, tierName } from "../../components/workspace-status";
import { formatInstant } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { usePagedList } from "../../lib/use-paged-list";

const access = (status: string) => STATUS[status as keyof typeof STATUS]?.label ?? words(status);

/** "Active", or "Active → Restricted" when it moved. */
const moved = (before: string, after: string) => (before === after ? after : `${before} → ${after}`);

/** A second line that only the phone row needs, where its column is left out. */
const OnPhone = ({ children }: { children: string }) => (
  <Text hideFrom="md" fontSize="12px" lineHeight="16px" color="fg.muted">
    {children}
  </Text>
);

const transitionColumn = createResourceColumns<AdminBillingTransition>();
const TRANSITION_COLUMNS = transitionColumn.columns([
  transitionColumn.accessor("effectiveAt", {
    header: "Date",
    meta: { sortField: "effectiveAt" },
    cell: ({ getValue }) => <RelativeTime value={getValue()} absolute />,
  }),
  transitionColumn.accessor((row) => moved(tierName(row.previousTier), tierName(row.nextTier)), {
    id: "plan",
    header: "Plan",
    meta: { mobile: "detail" },
  }),
  transitionColumn.accessor((row) => moved(access(row.previousStatus), access(row.nextStatus)), {
    id: "access",
    header: "Access",
    meta: { mobile: "status" },
    cell: ({ getValue, row }) => (
      <>
        {getValue()}
        {row.original.providerStatus ? <OnPhone>{`Stripe: ${providerStatusLabel(row.original.providerStatus)}`}</OnPhone> : null}
      </>
    ),
  }),
  transitionColumn.accessor("providerStatus", {
    header: "Stripe status",
    cell: ({ getValue }) => {
      const status = getValue();
      return status ? providerStatusLabel(status) : "—";
    },
  }),
  transitionColumn.accessor("reason", {
    header: "Reason",
    meta: { mobile: "detail" },
    cell: ({ row }) => (
      <Stack gap="0" align="flex-start">
        <Text title={row.original.reason}>{billingReason(row.original.reason)}</Text>
        {row.original.subscriptionId ? <CopyableId value={row.original.subscriptionId} label="subscription ID" /> : null}
      </Stack>
    ),
  }),
]);

export function Transitions({ workspaceId }: { workspaceId: string }) {
  const { transport, scope } = useAdminApi();
  const list = usePagedList(adminBillingTransitionsQuery);
  const result = useQuery(adminBillingTransitionsOptions(transport, scope, workspaceId, list.query));
  return (
    <ResourceList
      id="billing-changes"
      label="Billing changes"
      columns={TRANSITION_COLUMNS}
      list={list}
      result={result}
      getRowId={(row) => row.id}
      empty={{ title: "No changes yet." }}
    />
  );
}

const KIND_LABELS = { checkout: "Checkout", plan_change: "Plan change" };
const ATTEMPT_FILTERS: readonly FilterDefinition[] = [
  { key: "kind", label: "Type", type: "multi", options: ADMIN_BILLING_ATTEMPT_KINDS.map((value) => ({ value, label: KIND_LABELS[value] })) },
];

const attemptColumn = createResourceColumns<AdminBillingAttempt>();
const ATTEMPT_COLUMNS = attemptColumn.columns([
  attemptColumn.accessor("createdAt", {
    header: "Date",
    meta: { sortField: "createdAt" },
    cell: ({ getValue }) => <RelativeTime value={getValue()} absolute />,
  }),
  attemptColumn.accessor((row) => KIND_LABELS[row.kind], { id: "kind", header: "Type", meta: { mobile: "detail" } }),
  attemptColumn.accessor((row) => `${tierName(row.tier)} · ${words(row.interval)}`, {
    id: "plan",
    header: "Plan",
    meta: { mobile: "detail" },
    cell: ({ getValue, row }) => {
      const payment = row.original.paymentStatus;
      return (
        <>
          {getValue()}
          {payment ? <OnPhone>{`Payment: ${words(payment)}`}</OnPhone> : null}
        </>
      );
    },
  }),
  attemptColumn.accessor("status", {
    header: "Status",
    meta: { mobile: "status" },
    cell: ({ getValue }) => {
      const status = getValue();
      return status ? words(status) : "—";
    },
  }),
  attemptColumn.accessor("paymentStatus", {
    header: "Payment",
    cell: ({ getValue }) => {
      const payment = getValue();
      return payment ? words(payment) : "—";
    },
  }),
]);

export function Attempts({ workspaceId }: { workspaceId: string }) {
  const { transport, scope } = useAdminApi();
  const list = usePagedList(adminBillingAttemptsQuery);
  const result = useQuery(adminBillingAttemptsOptions(transport, scope, workspaceId, list.query));
  return (
    <ResourceList
      id="billing-attempts"
      label="Checkouts and plan changes"
      columns={ATTEMPT_COLUMNS}
      filters={ATTEMPT_FILTERS}
      list={list}
      result={result}
      getRowId={(row) => row.id}
      empty={{ title: "No attempts." }}
    />
  );
}

const WEBHOOK_FILTERS: readonly FilterDefinition[] = [
  { key: "status", label: "Status", type: "multi", options: ADMIN_WEBHOOK_STATUSES.map((value) => ({ value, label: words(value) })) },
];

const webhookColumn = createResourceColumns<AdminBillingWebhook>();
const WEBHOOK_COLUMNS = webhookColumn.columns([
  webhookColumn.accessor("createdAt", {
    header: "Received",
    meta: { sortField: "createdAt" },
    cell: ({ getValue }) => <RelativeTime value={getValue()} absolute withTime />,
  }),
  webhookColumn.accessor("eventType", {
    header: "Event",
    meta: { mobile: "detail", lines: 2 },
    cell: ({ getValue }) => (
      <Stack gap="0">
        <Text>{words(getValue())}</Text>
        <Text fontFamily="mono" fontSize="12px" lineHeight="18px" color="fg.muted">
          {getValue()}
        </Text>
      </Stack>
    ),
  }),
  webhookColumn.accessor("status", {
    header: "Status",
    meta: { mobile: "status" },
    cell: ({ getValue, row }) => (
      <span title={`Since ${formatInstant(new Date(row.original.processedAt))}`}>
        <ToneBadge>{words(getValue())}</ToneBadge>
      </span>
    ),
  }),
  webhookColumn.accessor("eventId", {
    header: "ID",
    meta: { mobile: "detail" },
    cell: ({ getValue }) => <CopyableId value={getValue()} label="event ID" />,
  }),
]);

export function Webhooks({ workspaceId }: { workspaceId: string }) {
  const { transport, scope } = useAdminApi();
  const list = usePagedList(adminBillingWebhooksQuery);
  const result = useQuery(adminBillingWebhooksOptions(transport, scope, workspaceId, list.query));
  return (
    <ResourceList
      id="billing-events"
      label="Stripe events"
      noun="Stripe events"
      columns={WEBHOOK_COLUMNS}
      filters={WEBHOOK_FILTERS}
      list={list}
      result={result}
      getRowId={(row) => row.eventId}
      empty={{ title: "No events received." }}
    />
  );
}
