import { Flex, Link as ChakraLink, Stack, Text } from "@chakra-ui/react";
import { adminPlanOverridesOptions } from "@narriflow/api-client/admin/plans";
import { Button } from "@narriflow/ui/components/button";
import { OVERRIDABLE_LIMIT_KEYS, OVERRIDABLE_LIMIT_LABELS } from "@narriflow/validators/admin/credits";
import { type AdminPlanOverrideRow, adminPlanOverridesQuery } from "@narriflow/validators/admin/plans";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { formatLimit } from "../../components/credits/limit-units";
import { RemoveLimitOverrideAction, SetLimitOverrideAction } from "../../components/credits/override-actions";
import type { FilterDefinition } from "../../components/filters/types";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { ResourceList } from "../../components/table/resource-list";
import { ToneBadge } from "../../components/tone-badge";
import { tierName } from "../../components/workspace-status";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";

const FILTERS: FilterDefinition[] = [
  {
    key: "limitKey",
    label: "Limit",
    type: "multi",
    options: OVERRIDABLE_LIMIT_KEYS.map((value) => ({ value, label: OVERRIDABLE_LIMIT_LABELS[value] })),
  },
  { key: "active", label: "Status", type: "boolean", yes: "Active", no: "Expired" },
];

const column = createResourceColumns<AdminPlanOverrideRow>();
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
  column.accessor("limitKey", { header: "Limit", meta: { mobile: "detail" }, cell: (cell) => OVERRIDABLE_LIMIT_LABELS[cell.getValue()] }),
  column.accessor("planDefault", {
    header: "Plan default",
    cell: ({ row }) => formatLimit(row.original.limitKey, row.original.planDefault),
  }),
  column.accessor("value", {
    header: "Override",
    meta: { mobile: "status" },
    cell: ({ row }) => (
      <Flex gap="2" align="center" title={row.original.reason}>
        <Text as="span">{formatLimit(row.original.limitKey, row.original.value)}</Text>
        {!row.original.live ? <ToneBadge>Expired</ToneBadge> : null}
        {row.original.live && row.original.planDefault === 0 ? <ToneBadge tone="warning">Ignored on this plan</ToneBadge> : null}
      </Flex>
    ),
  }),
  column.accessor("expiresAt", {
    header: "Expires",
    meta: { mobile: "detail", mobileLabel: "Expires" },
    cell: (cell) => {
      const value = cell.getValue();
      return value ? <RelativeTime value={value} /> : "Never";
    },
  }),
  column.accessor("updatedAt", {
    header: "Updated",
    meta: { sortField: "updatedAt" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  column.display({
    id: "actions",
    header: "Actions",
    meta: { align: "end" },
    cell: ({ row }) => {
      const { workspace, tier, limitKey, value, planDefault, expiresAt, live } = row.original;
      return (
        <Flex gap="2" justify="flex-end">
          {planDefault === 0 ? null : (
            <SetLimitOverrideAction
              workspaceId={workspace.id}
              tier={tier}
              limitKey={limitKey}
              current={{ value, expiresAt }}
              trigger={
                <Button size="xs" variant="outline">
                  Edit
                </Button>
              }
            />
          )}
          <RemoveLimitOverrideAction
            workspaceId={workspace.id}
            limitKey={limitKey}
            value={live ? value : planDefault}
            planDefault={planDefault}
            trigger={
              <Button size="xs" variant="ghost">
                Remove
              </Button>
            }
          />
        </Flex>
      );
    },
  }),
]);

/** Every limit override, across Workspaces. */
export function PlanOverrides() {
  const list = useListQuery(adminPlanOverridesQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminPlanOverridesOptions(transport, scope, list.query));
  return (
    <Stack gap="3">
      <ResourceList
        id="plan-overrides"
        label="Limit overrides"
        columns={columns}
        list={list}
        result={result}
        searchPlaceholder="Workspace name or ID"
        filters={FILTERS}
        getRowId={(row) => row.id}
        empty={{ title: "No limit overrides", description: "Add one from a workspace's page." }}
      />
    </Stack>
  );
}
