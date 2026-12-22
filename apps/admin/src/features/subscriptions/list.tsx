import { Flex, Grid, IconButton } from "@chakra-ui/react";
import {
  adminSubscriptionListOptions,
  adminSubscriptionSummaryOptions,
} from "@narriflow/api-client/admin/subscriptions";
import { ActionMenu, type ActionMenuItem } from "@narriflow/ui/components/menu";
import {
  ADMIN_PROVIDER_STATUSES,
  type AdminSubscriptionRow,
  adminSubscriptionsListQuery,
} from "@narriflow/validators/admin/subscriptions";
import { ADMIN_BILLING_HEALTH } from "@narriflow/validators/admin/workspaces";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Ellipsis } from "lucide-react";
import { useState } from "react";
import type { Opening } from "../../components/billing/dialog-props";
import { type BillingTarget, subscriptionActions } from "../../components/billing/form";
import { ProviderStatusBadge, providerStatusLabel } from "../../components/billing/status";
import {
  ApplyCoupon,
  CancelAtPeriodEnd,
  ReconcileBilling,
  ResumeSubscription,
} from "../../components/billing/subscription-actions";
import { ErrorState } from "../../components/error-state";
import type { FilterDefinition } from "../../components/filters/types";
import { useMenuDialogs } from "../../components/menu-dialogs";
import { Page } from "../../components/page";
import { RelativeTime } from "../../components/relative-time";
import { StatCard } from "../../components/stat-card";
import { createResourceColumns } from "../../components/table/columns";
import { Identity } from "../../components/table/identity";
import { ResourceList } from "../../components/table/resource-list";
import { ToneBadge } from "../../components/tone-badge";
import { HEALTH, HealthBadge, tierName } from "../../components/workspace-status";
import { formatMoney, formatNumber } from "../../lib/format";
import { useCan } from "../../lib/staff";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";

type RowAction = "reconcile" | "cancel" | "resume" | "coupon";
type Choice = { row: AdminSubscriptionRow; action: RowAction };
type Choose = (choice: Choice) => void;

const column = createResourceColumns<AdminSubscriptionRow>();

function buildColumns(choose: Choose) {
  return column.columns([
    column.accessor("workspaceName", {
      header: "Workspace",
      meta: { lines: 2 },
      cell: (cell) => <Identity title={cell.getValue()} detail={cell.row.original.ownerEmail} />,
    }),
    column.accessor("tier", {
      header: "Plan",
      meta: { width: "144px", mobile: "detail" },
      cell: (cell) => [tierName(cell.getValue()), cell.row.original.interval].filter(Boolean).join(" · "),
    }),
    column.accessor("providerStatus", {
      header: "Status",
      meta: { width: "136px", mobile: "status" },
      cell: (cell) => <ProviderStatusBadge status={cell.getValue()} complimentary={cell.row.original.complimentary} />,
    }),
    column.accessor("health", {
      header: "Health",
      meta: { width: "200px" },
      cell: (cell) => (
        <span title={cell.row.original.attentionReason ?? undefined}>
          <HealthBadge health={cell.getValue()} />
        </span>
      ),
    }),
    column.accessor("estimatedMrrUsd", {
      header: "Est. MRR",
      meta: { align: "end", width: "96px", mobile: "detail", mobileLabel: "MRR" },
      cell: (cell) =>
        cell.row.original.providerStatus === "trialing" ? "$0 (trial)" : formatMoney(Math.round(cell.getValue() * 100)),
    }),
    column.accessor("synchronizedSeats", {
      header: "Extra seats",
      meta: { align: "end", width: "96px", hidden: true },
      cell: (cell) => {
        const { tier, desiredSeats } = cell.row.original;
        const billed = cell.getValue() ?? 0;
        if (tier !== "business") return "—";
        return billed === desiredSeats || cell.row.original.complimentary ? (
          formatNumber(billed)
        ) : (
          <ToneBadge tone="warning">
            {formatNumber(billed)} of {formatNumber(desiredSeats)}
          </ToneBadge>
        );
      },
    }),
    column.accessor("currentPeriodEndAt", {
      header: "Renews or ends",
      meta: { sortField: "currentPeriodEndAt", sortFirst: "asc", width: "176px" },
      cell: (cell) => {
        const value = cell.getValue();
        return (
          <Flex as="span" gap="2" align="center">
            {value ? <RelativeTime value={value} /> : "—"}
            {cell.row.original.cancelAtPeriodEnd ? <ToneBadge tone="warning">Cancels</ToneBadge> : null}
          </Flex>
        );
      },
    }),
    column.accessor("lastVerifiedAt", {
      header: "Last synced",
      meta: { sortField: "lastVerifiedAt", width: "128px" },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    column.display({
      id: "actions",
      header: "Actions",
      meta: { align: "end" },
      cell: (cell) => <RowMenu row={cell.row.original} onChoose={choose} />,
    }),
  ]);
}

const targetOf = (row: AdminSubscriptionRow): BillingTarget => ({
  workspaceId: row.workspaceId,
  workspaceName: row.workspaceName,
  subscriptionId: row.subscriptionId,
  providerStatus: row.providerStatus,
  cancelAtPeriodEnd: row.cancelAtPeriodEnd,
  complimentary: row.complimentary,
  endsAt: row.providerStatus === "trialing" ? (row.trialEndAt ?? row.currentPeriodEndAt) : row.currentPeriodEndAt,
});

function RowMenu({ row, onChoose }: { row: AdminSubscriptionRow; onChoose: Choose }) {
  const navigate = useNavigate();
  const canReconcile = useCan("billing.reconcile");
  const canManage = useCan("subscription.manage");
  const actions = new Set(subscriptionActions(targetOf(row)));
  // Opened after the menu has given focus back, or the dialog closes at once.
  const choose = (action: RowAction) => () => setTimeout(() => onChoose({ row, action }), 0);
  const items: ActionMenuItem[] = [
    {
      value: "open",
      label: "Open billing",
      onSelect: () => void navigate({ to: "/workspaces/$id/billing", params: { id: row.workspaceId } }),
    },
    { value: "reconcile", label: "Reconcile", disabled: !canReconcile, onSelect: choose("reconcile") },
  ];
  if (actions.has("cancel_at_period_end")) {
    items.push({ value: "cancel", label: "Cancel at period end", disabled: !canManage, onSelect: choose("cancel") });
  }
  if (actions.has("resume")) {
    items.push({ value: "resume", label: "Undo cancellation", disabled: !canManage, onSelect: choose("resume") });
  }
  if (actions.has("apply_coupon")) {
    items.push({ value: "coupon", label: "Apply coupon", disabled: !canManage, onSelect: choose("coupon") });
  }
  return (
    <ActionMenu
      ariaLabel={`Actions for ${row.workspaceName}`}
      items={items}
      trigger={
        <IconButton size="xs" variant="ghost" aria-label={`Actions for ${row.workspaceName}`}>
          <Ellipsis size={14} />
        </IconButton>
      }
    />
  );
}

const FILTERS: FilterDefinition[] = [
  {
    key: "tier",
    label: "Plan",
    type: "multi",
    options: (["creator", "pro", "business"] as const).map((tier) => ({ value: tier, label: tierName(tier) })),
  },
  {
    key: "providerStatus",
    label: "Status",
    type: "multi",
    options: ADMIN_PROVIDER_STATUSES.map((status) => ({ value: status, label: providerStatusLabel(status) })),
  },
  {
    key: "health",
    label: "Health",
    type: "multi",
    options: ADMIN_BILLING_HEALTH.map((health) => ({ value: health, label: HEALTH[health].label })),
  },
  {
    key: "interval",
    label: "Billing",
    type: "multi",
    options: [
      { value: "monthly", label: "Monthly" },
      { value: "annual", label: "Annual" },
    ],
  },
  { key: "renewing", label: "Renews or ends", type: "date" },
  { key: "cancelAtPeriodEnd", label: "Cancelling", type: "boolean" },
  { key: "endsSoon", label: "Ends within 7 days", type: "boolean" },
  { key: "needsAttention", label: "Needs attention", type: "boolean" },
];

const VIEWS = [
  { name: "All", search: {} },
  { name: "Active", search: { providerStatus: ["active"] } },
  { name: "Past due or attention", search: { needsAttention: true } },
  { name: "Free plans and trials", search: { providerStatus: ["trialing"] } },
  { name: "Cancelling", search: { cancelAtPeriodEnd: true, providerStatus: ["active", "past_due"] } },
  { name: "Ending in 7 days", search: { endsSoon: true } },
];

function Summary() {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminSubscriptionSummaryOptions(transport, scope));
  if (result.error && !result.data) return <ErrorState error={result.error} onRetry={() => void result.refetch()} />;
  const cards = [
    ["Active paid", result.data?.active],
    ["Trials and free plans", result.data?.trialing],
    ["Past due or attention", result.data?.needsAttention],
    ["Cancelling at period end", result.data?.cancelling],
  ] as const;
  return (
    <Grid templateColumns={{ base: "repeat(2, minmax(0, 1fr))", lg: "repeat(4, minmax(0, 1fr))" }} gap="3">
      {cards.map(([label, value]) => (
        <StatCard key={label} label={label} value={formatNumber(value ?? 0)} loading={result.isPending} />
      ))}
    </Grid>
  );
}

export function SubscriptionList() {
  const list = useListQuery(adminSubscriptionsListQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminSubscriptionListOptions(transport, scope, list.query));
  const menu = useMenuDialogs<Choice>(({ row, action }) => `${row.workspaceId}:${action}`);
  const [columns] = useState(() => buildColumns(menu.choose));

  return (
    <Page title="Subscriptions" description="Paid plans, trials and free plans. Revenue figures are estimates at list price.">
      <Summary />
      <ResourceList
        id="subscriptions"
        label="Subscriptions"
        columns={columns}
        list={list}
        result={result}
        searchPlaceholder="Workspace, owner or ID"
        searchHint="Search by workspace, owner email, ID, cus_ or sub_"
        filters={FILTERS}
        views={VIEWS}
        getRowId={(row) => row.workspaceId}
        rowLink={(row) => ({ to: "/workspaces/$id/billing", params: { id: row.workspaceId } })}
        empty={{ title: "No subscriptions yet", description: "They appear after the first paid plan." }}
      />
      {menu.dialogs.map(({ key, choice, opening }) => (
        <ChosenAction key={key} {...choice} opening={opening} />
      ))}
    </Page>
  );
}

function ChosenAction({ row, action, opening }: Choice & { opening: Opening }) {
  if (action === "reconcile") return <ReconcileBilling workspaceId={row.workspaceId} {...opening} />;
  const target = targetOf(row);
  if (action === "cancel") return <CancelAtPeriodEnd target={target} {...opening} />;
  if (action === "resume") return <ResumeSubscription target={target} {...opening} />;
  return <ApplyCoupon target={target} {...opening} />;
}
