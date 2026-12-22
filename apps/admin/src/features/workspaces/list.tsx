import { Flex, Text } from "@chakra-ui/react";
import { adminWorkspaceListOptions } from "@narriflow/api-client/admin/workspaces";
import { Meter } from "@narriflow/ui/components/meter";
import { PRICING_TIER_ORDER } from "@narriflow/validators";
import {
  ADMIN_BILLING_HEALTH,
  ADMIN_WORKSPACE_STATUSES,
  type AdminWorkspaceRow,
  adminWorkspacesListQuery,
} from "@narriflow/validators/admin/workspaces";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRight, Copy, ExternalLink } from "lucide-react";
import { ActionsMenu } from "../../components/actions-menu";
import { CopyableId } from "../../components/copyable-id";
import { copyText } from "../../components/copy-text";
import type { FilterDefinition } from "../../components/filters/types";
import { Page } from "../../components/page";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { Identity } from "../../components/table/identity";
import { ResourceList } from "../../components/table/resource-list";
import { ToneBadge } from "../../components/tone-badge";
import { HEALTH, HealthBadge, STATUS, StatusBadge, tierName, workspaceHealth } from "../../components/workspace-status";
import { useApp } from "../../lib/app-context";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { stripeUrl } from "../../lib/stripe";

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
    meta: { width: "160px", mobile: "detail" },
    cell: (cell) => {
      const { billingInterval, providerStatus } = cell.row.original;
      const tier = cell.getValue();
      return [tierName(tier), tier === "free" ? null : billingInterval, providerStatus === "trialing" ? "trial" : null]
        .filter(Boolean)
        .join(" · ");
    },
  }),
  column.accessor((row) => workspaceHealth(row).label, {
    id: "health",
    header: "Health",
    meta: { width: "160px", mobile: "status" },
    cell: (cell) => {
      const { tone, label } = workspaceHealth(cell.row.original);
      return <ToneBadge tone={tone}>{label}</ToneBadge>;
    },
  }),
  column.accessor((row) => row.credits.used, {
    id: "credits",
    header: "Credits this month",
    meta: { align: "end", width: "232px", mobile: "detail", mobileLabel: "Credits" },
    cell: (cell) => <CreditsCell {...cell.row.original.credits} />,
  }),
  column.accessor("members", {
    header: "Members",
    meta: { align: "end", width: "104px", hidden: true },
    cell: (cell) => formatNumber(cell.getValue()),
  }),
  column.accessor("createdAt", {
    header: "Created",
    meta: { sortField: "createdAt", width: "128px" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  // The two facts "Health" folds into one, for someone who wants them apart.
  column.accessor("status", { header: "Status", meta: { hidden: true }, cell: (cell) => <StatusBadge status={cell.getValue()} /> }),
  column.accessor("billingHealth", {
    header: "Billing health",
    meta: { hidden: true },
    cell: (cell) => <HealthBadge health={cell.getValue()} />,
  }),
  column.accessor("id", { header: "ID", meta: { hidden: true }, cell: (cell) => <CopyableId value={cell.getValue()} /> }),
  column.display({ id: "actions", header: "Actions", cell: ({ row }) => <RowMenu workspace={row.original} /> }),
]);

/** `used` includes credits held by running work, hence the title's words. */
function CreditsCell({ used, limit }: AdminWorkspaceRow["credits"]) {
  return (
    <Flex
      as="span"
      display="inline-flex"
      align="center"
      justify="flex-end"
      gap="3"
      verticalAlign="middle"
      title={`${formatNumber(used)} used or held of ${formatNumber(limit)}`}
    >
      <Meter
        w="24"
        flexShrink={0}
        display={{ base: "none", md: "block" }}
        value={limit > 0 ? (used / limit) * 100 : 0}
        palette={limit > 0 && used >= limit ? "warning" : "accent"}
        aria-label="Credits used or held"
      />
      <Text as="span" whiteSpace="nowrap" minW={{ md: "88px" }} textAlign="end">
        {formatNumber(used)} / {formatNumber(limit)}
      </Text>
    </Flex>
  );
}

function RowMenu({ workspace }: { workspace: AdminWorkspaceRow }) {
  const navigate = useNavigate();
  const { env } = useApp();
  const { customerId } = workspace;
  return (
    <ActionsMenu
      iconOnly
      label={`Actions for ${workspace.name}`}
      groups={[
        {
          actions: [
            {
              key: "open",
              label: "Open",
              icon: ArrowUpRight,
              onSelect: () => void navigate({ to: "/workspaces/$id", params: { id: workspace.id } }),
            },
            { key: "id", label: "Copy ID", icon: Copy, onSelect: () => void copyText(workspace.id, "Workspace ID") },
            {
              key: "stripe",
              label: "Open in Stripe",
              icon: ExternalLink,
              blocked: customerId ? undefined : "This workspace has no Stripe customer.",
              onSelect: () => customerId && window.open(stripeUrl(env.appEnv, "customers", customerId), "_blank", "noopener"),
            },
          ],
        },
      ]}
    />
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
    <Page title="Workspaces">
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
