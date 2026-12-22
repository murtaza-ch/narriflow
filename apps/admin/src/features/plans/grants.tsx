import { Link as ChakraLink, Stack } from "@chakra-ui/react";
import { adminPlanGrantsOptions } from "@narriflow/api-client/admin/plans";
import { Button } from "@narriflow/ui/components/button";
import { type AdminPlanGrantRow, adminPlanGrantsQuery } from "@narriflow/validators/admin/plans";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { RevokeGrantAction } from "../../components/credits/grant-actions";
import { FilterBar } from "../../components/filters/filter-bar";
import type { FilterDefinition } from "../../components/filters/types";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { ResourceTable } from "../../components/table/resource-table";
import { tierName } from "../../components/workspace-status";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";

const NO_FILTERS: FilterDefinition[] = [];
const month = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

const column = createResourceColumns<AdminPlanGrantRow>();
const columns = column.columns([
  column.accessor("workspace", {
    header: "Workspace",
    cell: (cell) => (
      <ChakraLink asChild fontWeight="500">
        <Link to="/workspaces/$id/credits" params={{ id: cell.getValue().id }}>
          {cell.getValue().name}
        </Link>
      </ChakraLink>
    ),
  }),
  column.accessor("tier", { header: "Plan", cell: (cell) => tierName(cell.getValue()) }),
  column.accessor("periodStart", { header: "Month", cell: (cell) => month.format(new Date(cell.getValue())) }),
  column.accessor("credits", { header: "Credits", meta: { align: "end" }, cell: (cell) => formatNumber(cell.getValue()) }),
  column.accessor("reason", { header: "Reason" }),
  column.accessor("grantedBy", { header: "Granted by", cell: (cell) => cell.getValue() ?? "—" }),
  column.accessor("createdAt", {
    header: "Created",
    meta: { sortField: "createdAt" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  column.display({
    id: "revoke",
    header: "Actions",
    meta: { align: "end" },
    cell: ({ row }) => (
      <RevokeGrantAction
        workspaceId={row.original.workspace.id}
        grantId={row.original.id}
        credits={row.original.credits}
        trigger={
          <Button size="xs" variant="outline">
            Revoke
          </Button>
        }
      />
    ),
  }),
]);

/** Unrevoked grants of this month, across Workspaces. */
export function PlanGrants() {
  const list = useListQuery(adminPlanGrantsQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminPlanGrantsOptions(transport, scope, list.query));
  return (
    <Stack gap="3">
      <FilterBar id="plan-grants" list={list} searchPlaceholder="Search by workspace name or ID" filters={NO_FILTERS} />
      <ResourceTable
        id="plan-grants"
        label="Live credit grants"
        columns={columns}
        list={list}
        result={result}
        getRowId={(row) => row.id}
        empty={{ title: "No grants this month", description: "Grant credits from a workspace's page." }}
      />
    </Stack>
  );
}
