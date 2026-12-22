import { Flex, Text } from "@chakra-ui/react";
import { adminPlanOverridesOptions } from "@narriflow/api-client/admin/plans";
import { OVERRIDABLE_LIMIT_KEYS, OVERRIDABLE_LIMIT_LABELS } from "@narriflow/validators/admin/credits";
import { type AdminPlanOverrideRow, adminPlanOverridesQuery } from "@narriflow/validators/admin/plans";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Layers, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { ActionsMenu } from "../../components/actions-menu";
import { formatLimit } from "../../components/credits/limit-units";
import { RemoveLimitOverrideAction, SetLimitOverrideAction } from "../../components/credits/override-actions";
import type { FilterDefinition } from "../../components/filters/types";
import { useMenuDialogs } from "../../components/menu-dialogs";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { Identity } from "../../components/table/identity";
import { ResourceList } from "../../components/table/resource-list";
import { ToneBadge } from "../../components/tone-badge";
import { tierName } from "../../components/workspace-status";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { ToWorkspaces } from "./to-workspaces";

const FILTERS: FilterDefinition[] = [
  {
    key: "limitKey",
    label: "Limit",
    type: "multi",
    options: OVERRIDABLE_LIMIT_KEYS.map((value) => ({ value, label: OVERRIDABLE_LIMIT_LABELS[value] })),
  },
  { key: "active", label: "Status", type: "boolean", yes: "Active", no: "Expired" },
];

type Choice = { row: AdminPlanOverrideRow; action: "edit" | "remove" };
type Choose = (choice: Choice) => void;

const column = createResourceColumns<AdminPlanOverrideRow>();

function buildColumns(choose: Choose) {
  return column.columns([
    column.accessor("workspace", {
      header: "Workspace",
      meta: { lines: 2, width: "clamp(190px, calc(39vw - 310px), 280px)" },
      cell: (cell) => <Identity title={cell.getValue().name} detail={tierName(cell.row.original.tier)} />,
    }),
    column.accessor("limitKey", {
      header: "Limit",
      meta: { width: "clamp(170px, calc(39vw - 330px), 232px)", mobile: "detail", lines: 2 },
      cell: (cell) => (
        <Identity
          title={
            <Text as="span" fontWeight="400">
              {OVERRIDABLE_LIMIT_LABELS[cell.getValue()]}
            </Text>
          }
          detail={<span title={cell.row.original.reason}>{cell.row.original.reason}</span>}
        />
      ),
    }),
    column.accessor("planDefault", {
      header: "Plan default",
      meta: { align: "end", width: "108px" },
      cell: ({ row }) => formatLimit(row.original.limitKey, row.original.planDefault),
    }),
    column.accessor("value", {
      header: "Override",
      meta: { align: "end", width: "104px", mobile: "status" },
      cell: ({ row }) => formatLimit(row.original.limitKey, row.original.value),
    }),
    column.accessor("live", {
      header: "Status",
      meta: { width: "128px", mobile: "detail" },
      cell: ({ row }) => (
        <Flex as="span" display="inline-flex">
          {!row.original.live ? (
            <ToneBadge>Expired</ToneBadge>
          ) : row.original.planDefault === 0 ? (
            <span title="This plan does not have the feature the limit belongs to.">
              <ToneBadge tone="warning">No effect</ToneBadge>
            </span>
          ) : (
            <ToneBadge>Active</ToneBadge>
          )}
        </Flex>
      ),
    }),
    column.accessor("expiresAt", {
      header: "Expires",
      meta: { width: "112px" },
      cell: (cell) => (cell.getValue() ? <RelativeTime value={cell.getValue()} /> : "Never"),
    }),
    column.accessor("updatedAt", {
      header: "Updated",
      meta: { sortField: "updatedAt", width: "96px" },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    column.display({
      id: "actions",
      header: "Actions",
      meta: { align: "end" },
      cell: ({ row }) => <RowMenu row={row.original} onChoose={choose} />,
    }),
  ]);
}

function RowMenu({ row, onChoose }: { row: AdminPlanOverrideRow; onChoose: Choose }) {
  const navigate = useNavigate();
  const choose = (action: Choice["action"]) => () => onChoose({ row, action });
  return (
    <ActionsMenu
      iconOnly
      label={`Actions for ${row.workspace.name}, ${OVERRIDABLE_LIMIT_LABELS[row.limitKey].toLowerCase()}`}
      groups={[
        {
          actions: [
            {
              key: "open",
              label: "Open workspace",
              icon: Layers,
              onSelect: () => void navigate({ to: "/workspaces/$id/credits", params: { id: row.workspace.id } }),
            },
            {
              key: "edit",
              label: "Edit override",
              icon: Pencil,
              permission: "limits.override",
              blocked: row.planDefault === 0 ? "This plan does not have the limit." : undefined,
              onSelect: choose("edit"),
            },
          ],
        },
        {
          danger: true,
          actions: [{ key: "remove", label: "Remove override", icon: Trash2, permission: "limits.override", onSelect: choose("remove") }],
        },
      ]}
    />
  );
}

/** Every limit override, across Workspaces. */
export function PlanOverrides() {
  const list = useListQuery(adminPlanOverridesQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminPlanOverridesOptions(transport, scope, list.query));
  const menu = useMenuDialogs<Choice>(({ row, action }) => `${action}:${row.id}`);
  const [columns] = useState(() => buildColumns(menu.choose));
  return (
    <>
      <ResourceList
        id="plan-overrides"
        label="Limit overrides"
        columns={columns}
        list={list}
        result={result}
        searchPlaceholder="Workspace name or ID"
        filters={FILTERS}
        getRowId={(row) => row.id}
        rowLink={(row) => ({ to: "/workspaces/$id/credits", params: { id: row.workspace.id } })}
        empty={{ title: "No limit overrides", description: "Add one from a workspace's page.", action: <ToWorkspaces /> }}
      />
      {menu.dialogs.map(({ key, choice: { row, action }, opening }) =>
        action === "edit" ? (
          <SetLimitOverrideAction
            key={key}
            workspaceId={row.workspace.id}
            tier={row.tier}
            limitKey={row.limitKey}
            current={row}
            {...opening}
          />
        ) : (
          <RemoveLimitOverrideAction
            key={key}
            workspaceId={row.workspace.id}
            limitKey={row.limitKey}
            value={row.live ? row.value : row.planDefault}
            planDefault={row.planDefault}
            updatedAt={row.updatedAt}
            {...opening}
          />
        ),
      )}
    </>
  );
}
