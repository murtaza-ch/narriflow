import { adminWorkspaceListOptions } from "@narriflow/api-client/admin/workspaces";
import { Stack, Text } from "@chakra-ui/react";
import { Meter } from "@narriflow/ui/components/meter";
import { PRICING_TIER_ORDER } from "@narriflow/validators";
import {
  ADMIN_BILLING_HEALTH,
  ADMIN_WORKSPACE_STATUSES,
  type AdminWorkspaceRow,
  adminWorkspacesListQuery,
} from "@narriflow/validators/admin/workspaces";
import { useQuery } from "@tanstack/react-query";
import { CopyableId } from "../../components/copyable-id";
import { FilterBar } from "../../components/filters/filter-bar";
import type { FilterDefinition } from "../../components/filters/types";
import { Page } from "../../components/page";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { ResourceTable } from "../../components/table/resource-table";
import { formatNumber } from "../../lib/format";
import { useListQuery } from "../../lib/use-list-query";
import { HEALTH, HealthBadge, STATUS, StatusBadge, tierName } from "../../components/workspace-status";
import { useAdminApi } from "../../lib/use-admin-api";

const column = createResourceColumns<AdminWorkspaceRow>();

const columns = column.columns([
  column.accessor("name", {
    header: "Workspace",
    meta: { sortField: "name", sortFirst: "asc" },
    cell: (cell) => (cell.row.original.isPersonal ? `${cell.getValue()} (personal)` : cell.getValue()),
  }),
  column.accessor((row) => row.owner.email, {
    id: "owner",
    header: "Owner",
    cell: (cell) => cell.getValue() ?? "—",
  }),
  column.accessor("tier", {
    header: "Plan",
    cell: (cell) => {
      const { billingInterval, providerStatus } = cell.row.original;
      return [tierName(cell.getValue()), billingInterval, providerStatus === "trialing" ? "trial" : null]
        .filter(Boolean)
        .join(" · ");
    },
  }),
  column.accessor("status", { header: "Status", cell: (cell) => <StatusBadge status={cell.getValue()} /> }),
  column.accessor("billingHealth", {
    header: "Billing health",
    cell: (cell) => <HealthBadge health={cell.getValue()} />,
  }),
  column.accessor((row) => row.credits.used, {
    id: "credits",
    header: "Credits this month",
    meta: { align: "end" },
    cell: (cell) => <CreditsCell {...cell.row.original.credits} />,
  }),
  column.accessor("members", { header: "Members", meta: { align: "end" }, cell: (cell) => formatNumber(cell.getValue()) }),
  column.accessor("createdAt", {
    header: "Created",
    meta: { sortField: "createdAt" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  column.accessor("id", { header: "ID", cell: (cell) => <CopyableId value={cell.getValue()} /> }),
]);

function CreditsCell({ used, limit }: AdminWorkspaceRow["credits"]) {
  return (
    <Stack gap="1" align="flex-end">
      <Text whiteSpace="nowrap">
        {formatNumber(used)} / {formatNumber(limit)}
      </Text>
      <Meter value={limit > 0 ? (used / limit) * 100 : 0} w="16" aria-label="Credits used" />
    </Stack>
  );
}

const FILTERS: FilterDefinition[] = [
  {
    key: "tier",
    label: "Plan",
    type: "multi",
    options: PRICING_TIER_ORDER.map((tier) => ({ value: tier, label: tierName(tier) })),
  },
  {
    key: "status",
    label: "Status",
    type: "multi",
    options: ADMIN_WORKSPACE_STATUSES.map((status) => ({ value: status, label: STATUS[status].label })),
  },
  {
    key: "billingHealth",
    label: "Billing health",
    type: "multi",
    options: ADMIN_BILLING_HEALTH.map((health) => ({ value: health, label: HEALTH[health].label })),
  },
  { key: "hasOverrides", label: "Grants or overrides", type: "boolean" },
  { key: "created", label: "Created", type: "date" },
];

const VIEWS = [
  { name: "All", search: {} },
  { name: "Paid", search: { tier: ["creator", "pro", "business"], status: ["active"] } },
  { name: "Billing issues", search: { billingHealth: ["payment_action_required", "attention_required"] } },
  { name: "Restricted or suspended", search: { status: ["restricted", "suspended"] } },
  { name: "With grants or overrides", search: { hasOverrides: true } },
  { name: "New (7 days)", search: { created: "7d" } },
];

export function WorkspaceList() {
  const list = useListQuery(adminWorkspacesListQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminWorkspaceListOptions(transport, scope, list.query));

  return (
    <Page title="Workspaces" description="Accounts, their plans, credits and members.">
      <FilterBar
        id="workspaces"
        list={list}
        searchPlaceholder="Search by name, owner email, ID, cus_ or sub_"
        filters={FILTERS}
        views={VIEWS}
      />
      <ResourceTable
        id="workspaces"
        label="Workspaces"
        columns={columns}
        list={list}
        result={result}
        getRowId={(workspace) => workspace.id}
        rowLink={(workspace) => ({ to: "/workspaces/$id", params: { id: workspace.id } })}
        empty={{ title: "No Workspaces yet", description: "They appear here after the first sign-up." }}
      />
    </Page>
  );
}
