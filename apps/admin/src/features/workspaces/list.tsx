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
import type { FilterDefinition } from "../../components/filters/types";
import { Page } from "../../components/page";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { Identity } from "../../components/table/identity";
import { ResourceList } from "../../components/table/resource-list";
import { formatNumber } from "../../lib/format";
import { useListQuery } from "../../lib/use-list-query";
import { HEALTH, HealthBadge, STATUS, StatusBadge, tierName } from "../../components/workspace-status";
import { useAdminApi } from "../../lib/use-admin-api";

const column = createResourceColumns<AdminWorkspaceRow>();

const columns = column.columns([
  column.accessor("name", {
    header: "Workspace",
    meta: { sortField: "name", sortFirst: "asc", lines: 2 },
    cell: (cell) => {
      const { isPersonal, owner } = cell.row.original;
      return (
        <Identity
          title={cell.getValue()}
          detail={[owner.email, isPersonal ? "Personal" : null].filter(Boolean).join(" · ")}
        />
      );
    },
  }),
  column.accessor("tier", {
    header: "Plan",
    meta: { width: "168px", mobile: "detail" },
    cell: (cell) => {
      const { billingInterval, providerStatus } = cell.row.original;
      return [tierName(cell.getValue()), billingInterval, providerStatus === "trialing" ? "trial" : null]
        .filter(Boolean)
        .join(" · ");
    },
  }),
  column.accessor("status", {
    header: "Status",
    meta: { width: "128px", mobile: "status" },
    cell: (cell) => <StatusBadge status={cell.getValue()} />,
  }),
  column.accessor("billingHealth", {
    header: "Billing health",
    meta: { width: "184px" },
    cell: (cell) => <HealthBadge health={cell.getValue()} />,
  }),
  column.accessor((row) => row.credits.used, {
    id: "credits",
    header: "Credits this month",
    meta: { align: "end", width: "152px", mobile: "detail", mobileLabel: "Credits" },
    cell: (cell) => <CreditsCell {...cell.row.original.credits} />,
  }),
  column.accessor("members", {
    header: "Members",
    meta: { align: "end", width: "96px" },
    cell: (cell) => formatNumber(cell.getValue()),
  }),
  column.accessor("createdAt", {
    header: "Created",
    meta: { sortField: "createdAt", width: "120px" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  column.accessor("id", { header: "ID", meta: { hidden: true }, cell: (cell) => <CopyableId value={cell.getValue()} /> }),
]);

function CreditsCell({ used, limit }: AdminWorkspaceRow["credits"]) {
  return (
    <Stack as="span" display="inline-flex" gap="1" align="flex-end" verticalAlign="middle">
      <Text as="span" whiteSpace="nowrap">
        {formatNumber(used)} / {formatNumber(limit)}
      </Text>
      <Meter value={limit > 0 ? (used / limit) * 100 : 0} w="24" aria-label="Credits used" display={{ base: "none", md: "block" }} />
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
      <ResourceList
        id="workspaces"
        label="Workspaces"
        columns={columns}
        list={list}
        result={result}
        searchPlaceholder="Name, owner or ID"
        searchHint="Search by name, owner email, ID, cus_ or sub_"
        filters={FILTERS}
        views={VIEWS}
        getRowId={(workspace) => workspace.id}
        rowLink={(workspace) => ({ to: "/workspaces/$id", params: { id: workspace.id } })}
        empty={{ title: "No Workspaces yet", description: "They appear here after the first sign-up." }}
      />
    </Page>
  );
}
