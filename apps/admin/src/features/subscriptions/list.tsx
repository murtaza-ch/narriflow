import { Box, Stack, Text } from "@chakra-ui/react";
import { adminSubscriptionListOptions } from "@narriflow/api-client/admin/subscriptions";
import {
  ADMIN_PROVIDER_STATUSES,
  type AdminSubscriptionRow,
  adminSubscriptionsListQuery,
} from "@narriflow/validators/admin/subscriptions";
import { ADMIN_BILLING_HEALTH } from "@narriflow/validators/admin/workspaces";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { CreditCard, ExternalLink, Layers, RefreshCw, TicketPercent, Undo2, XCircle } from "lucide-react";
import { useState } from "react";
import { ActionsMenu, type MenuActionGroup } from "../../components/actions-menu";
import { type Opening, recipientOf } from "../../components/billing/dialog-props";
import { type BillingTarget, subscriptionActions } from "../../components/billing/form";
import { ChangePlan } from "../../components/billing/plan-actions";
import { providerStatusLabel } from "../../components/billing/status";
import { stripeUrl } from "../../lib/stripe";
import {
  ApplyCoupon,
  CancelAtPeriodEnd,
  ReconcileBilling,
  ResumeSubscription,
} from "../../components/billing/subscription-actions";
import type { FilterDefinition } from "../../components/filters/types";
import { useMenuDialogs } from "../../components/menu-dialogs";
import { Page } from "../../components/page";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { Identity } from "../../components/table/identity";
import { ResourceList } from "../../components/table/resource-list";
import { ToneBadge } from "../../components/tone-badge";
import { HEALTH, HealthBadge, tierName } from "../../components/workspace-status";
import { useApp } from "../../lib/app-context";
import { formatMoney, formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { periodEndOf, renewalNeedsCheck, subscriptionState } from "./facts";
import { SubscriptionSummary, VIEWS } from "./summary";

type RowAction = "change" | "coupon" | "reconcile" | "cancel" | "resume";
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
      meta: { width: "160px", mobile: "detail", lines: 2 },
      cell: (cell) => <Plan row={cell.row.original} />,
    }),
    column.accessor("providerStatus", {
      id: "status",
      header: "Status",
      meta: { width: "144px", mobile: "status" },
      cell: (cell) => <Status row={cell.row.original} />,
    }),
    column.accessor("currentPeriodEndAt", {
      header: "Renews or ends",
      meta: { sortField: "currentPeriodEndAt", sortFirst: "asc", width: "144px", mobile: "detail", mobileLabel: "Period end" },
      cell: (cell) => <PeriodEnd row={cell.row.original} />,
    }),
    column.accessor("estimatedMrrUsd", {
      header: "Est. MRR",
      meta: { align: "end", width: "96px" },
      cell: (cell) => (
        <Text as="span" color={cell.getValue() ? undefined : "fg.muted"}>
          {formatMoney(Math.round(cell.getValue() * 100))}
        </Text>
      ),
    }),
    column.accessor("createdAt", {
      header: "Created",
      meta: { sortField: "createdAt", width: "120px" },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    column.accessor("health", {
      header: "Billing health",
      meta: { width: "200px", hidden: true },
      cell: (cell) => <HealthBadge health={cell.getValue()} />,
    }),
    column.accessor("lastVerifiedAt", {
      header: "Last synced",
      meta: { sortField: "lastVerifiedAt", width: "128px", hidden: true },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    column.accessor("subscriptionId", {
      header: "Stripe subscription",
      meta: { width: "240px", hidden: true },
      cell: (cell) => (
        <Text as="span" fontFamily="mono" fontSize="12px" color="fg.muted" title={cell.getValue() ?? undefined}>
          {cell.getValue() ?? "—"}
        </Text>
      ),
    }),
    column.display({
      id: "actions",
      header: "Actions",
      meta: { align: "end" },
      cell: (cell) => <RowMenu row={cell.row.original} onChoose={choose} />,
    }),
  ]);
}

/** Tier and interval; seats only when there are some to speak of. */
function Plan({ row }: { row: AdminSubscriptionRow }) {
  const { tier, interval, desiredSeats, complimentary } = row;
  const billed = row.synchronizedSeats ?? 0;
  const mismatch = tier === "business" && !complimentary && billed !== desiredSeats;
  return (
    <Stack as="span" gap="0" align="flex-start">
      <Text as="span">
        {[tierName(tier), tier === "free" ? null : interval === "annual" ? "Annual" : interval === "monthly" ? "Monthly" : null]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      {mismatch ? (
        <ToneBadge tone="warning">
          {formatNumber(billed)} of {formatNumber(desiredSeats)} seats billed
        </ToneBadge>
      ) : tier === "business" && billed > 0 ? (
        <Text as="span" fontSize="12px" lineHeight="16px" color="fg.muted">
          {formatNumber(billed)} extra {billed === 1 ? "seat" : "seats"}
        </Text>
      ) : null}
    </Stack>
  );
}

function Status({ row }: { row: AdminSubscriptionRow }) {
  const state = subscriptionState(row);
  const facts = [
    row.providerStatus ? `Stripe: ${providerStatusLabel(row.providerStatus)}` : null,
    `Billing: ${HEALTH[row.health as keyof typeof HEALTH]?.label ?? row.health}`,
    row.attentionReason,
  ].filter(Boolean);
  return (
    <Box as="span" display="inline-block" verticalAlign="middle" title={facts.join("\n")}>
      {state ? <ToneBadge tone={state.tone}>{state.label}</ToneBadge> : "—"}
    </Box>
  );
}

function PeriodEnd({ row }: { row: AdminSubscriptionRow }) {
  const endsAt = periodEndOf(row);
  return (
    // One line on a phone, where the value follows its label.
    <Stack
      as="span"
      display="inline-flex"
      direction={{ base: "row", md: "column" }}
      gap={{ base: "2", md: "0" }}
      align={{ base: "center", md: "flex-start" }}
    >
      <RelativeTime value={endsAt} absolute />
      {renewalNeedsCheck({ ...row, endsAt }) ? (
        <ToneBadge tone="warning">Check renewal</ToneBadge>
      ) : null}
    </Stack>
  );
}

const targetOf = (row: AdminSubscriptionRow): BillingTarget => ({
  workspaceId: row.workspaceId,
  workspaceName: row.workspaceName,
  subscriptionId: row.subscriptionId,
  providerStatus: row.providerStatus,
  cancelAtPeriodEnd: row.cancelAtPeriodEnd,
  complimentary: row.complimentary,
  endsAt: periodEndOf(row),
  ownerEmail: row.ownerEmail,
  plan: tierName(row.tier),
});

function RowMenu({ row, onChoose }: { row: AdminSubscriptionRow; onChoose: Choose }) {
  const navigate = useNavigate();
  const { env } = useApp();
  const actions = new Set(subscriptionActions(targetOf(row)));
  // Opened after the menu has given focus back, or the dialog closes at once.
  const choose = (action: RowAction) => () => setTimeout(() => onChoose({ row, action }), 0);
  const manage = "subscription.manage" as const;

  const groups: MenuActionGroup[] = [
    {
      actions: [
        {
          key: "open",
          label: "Open workspace",
          icon: Layers,
          onSelect: () => void navigate({ to: "/workspaces/$id/billing", params: { id: row.workspaceId } }),
        },
        {
          key: "stripe",
          label: "Open in Stripe",
          icon: ExternalLink,
          href: row.subscriptionId ? stripeUrl(env.appEnv, "subscriptions", row.subscriptionId) : undefined,
          blocked: row.subscriptionId ? undefined : "No subscription in Stripe",
        },
      ],
    },
    {
      actions: [
        ...(actions.has("change_plan")
          ? [{ key: "change", label: "Change plan", icon: CreditCard, permission: manage, onSelect: choose("change") }]
          : []),
        ...(actions.has("apply_coupon")
          ? [{ key: "coupon", label: "Apply coupon", icon: TicketPercent, permission: manage, onSelect: choose("coupon") }]
          : []),
        {
          key: "reconcile",
          label: "Reconcile billing",
          icon: RefreshCw,
          permission: "billing.reconcile" as const,
          onSelect: choose("reconcile"),
        },
      ],
    },
    {
      actions: actions.has("resume")
        ? [{ key: "resume", label: "Undo cancellation", icon: Undo2, permission: manage, onSelect: choose("resume") }]
        : [],
    },
    {
      danger: true,
      actions: actions.has("cancel_at_period_end")
        ? [{ key: "cancel", label: "Cancel at period end", icon: XCircle, permission: manage, onSelect: choose("cancel") }]
        : [],
    },
  ];
  return <ActionsMenu iconOnly label={`Actions for ${row.workspaceName}`} groups={groups} />;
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

const PRESETS = Object.values(VIEWS);

export function SubscriptionList() {
  const list = useListQuery(adminSubscriptionsListQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminSubscriptionListOptions(transport, scope, list.query));
  const menu = useMenuDialogs<Choice>(({ row, action }) => `${row.workspaceId}:${action}`);
  const [columns] = useState(() => buildColumns(menu.choose));

  return (
    <Page title="Subscriptions" note="Totals count every workspace. MRR is an estimate at list price.">
      <SubscriptionSummary />
      <ResourceList
        id="subscriptions"
        label="Subscriptions"
        columns={columns}
        list={list}
        result={result}
        searchPlaceholder="Workspace, owner or ID"
        searchHint="Search by workspace, owner email, ID, cus_ or sub_"
        filters={FILTERS}
        views={PRESETS}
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
  const target = targetOf(row);
  if (action === "reconcile") return <ReconcileBilling workspaceId={row.workspaceId} recipient={recipientOf(target)} {...opening} />;
  if (action === "change") return <ChangePlan target={target} {...opening} />;
  if (action === "cancel") return <CancelAtPeriodEnd target={target} {...opening} />;
  if (action === "resume") return <ResumeSubscription target={target} {...opening} />;
  return <ApplyCoupon target={target} {...opening} />;
}
