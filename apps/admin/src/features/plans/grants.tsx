import { Text } from "@chakra-ui/react";
import { adminPlanGrantsOptions } from "@narriflow/api-client/admin/plans";
import { type AdminPlanGrantRow, adminPlanGrantsQuery } from "@narriflow/validators/admin/plans";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Layers, Undo2 } from "lucide-react";
import { useState } from "react";
import { ActionsMenu } from "../../components/actions-menu";
import { RevokeGrantAction } from "../../components/credits/grant-actions";
import { useMenuDialogs } from "../../components/menu-dialogs";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { Identity } from "../../components/table/identity";
import { ResourceList } from "../../components/table/resource-list";
import { tierName } from "../../components/workspace-status";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { ToWorkspaces } from "./to-workspaces";

const month = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

const column = createResourceColumns<AdminPlanGrantRow>();

function buildColumns(revoke: (grant: AdminPlanGrantRow) => void) {
  return column.columns([
    column.accessor("workspace", {
      header: "Workspace",
      meta: { lines: 2 },
      cell: (cell) => <Identity title={cell.getValue().name} detail={tierName(cell.row.original.tier)} />,
    }),
    column.accessor("credits", {
      header: "Credits",
      meta: { align: "end", width: "96px", mobile: "status" },
      cell: (cell) => (
        <Text as="span">
          {formatNumber(cell.getValue())}
          {/* A phone row has no column header to say what the number counts. */}
          <Text as="span" display={{ base: "inline", md: "none" }}>
            {" "}
            credits
          </Text>
        </Text>
      ),
    }),
    column.accessor("periodStart", {
      header: "Month",
      meta: { width: "104px", mobile: "detail" },
      cell: (cell) => month.format(new Date(cell.getValue())),
    }),
    column.accessor("reason", {
      header: "Reason",
      meta: { width: "clamp(200px, calc(50vw - 440px), 280px)" },
      cell: (cell) => (
        <Text as="span" title={cell.getValue()}>
          {cell.getValue()}
        </Text>
      ),
    }),
    column.accessor("grantedBy", {
      header: "Granted by",
      meta: { width: "200px", mobile: "detail", mobileLabel: "By" },
      cell: (cell) => cell.getValue() ?? "—",
    }),
    column.accessor("createdAt", {
      header: "Granted",
      meta: { sortField: "createdAt", width: "112px" },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    column.display({
      id: "actions",
      header: "Actions",
      meta: { align: "end" },
      cell: ({ row }) => <RowMenu grant={row.original} onRevoke={revoke} />,
    }),
  ]);
}

function RowMenu({ grant, onRevoke }: { grant: AdminPlanGrantRow; onRevoke(grant: AdminPlanGrantRow): void }) {
  const navigate = useNavigate();
  return (
    <ActionsMenu
      iconOnly
      label={`Actions for ${grant.workspace.name}`}
      groups={[
        {
          actions: [
            {
              key: "open",
              label: "Open workspace",
              icon: Layers,
              onSelect: () => void navigate({ to: "/workspaces/$id/credits", params: { id: grant.workspace.id } }),
            },
          ],
        },
        {
          danger: true,
          actions: [
            {
              key: "revoke",
              label: "Revoke grant",
              icon: Undo2,
              permission: "credits.grant",
              // Opened after the menu has given focus back, or the dialog closes at once.
              onSelect: () => onRevoke(grant),
            },
          ],
        },
      ]}
    />
  );
}

/** Unrevoked grants of this month, across Workspaces. */
export function PlanGrants() {
  const list = useListQuery(adminPlanGrantsQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminPlanGrantsOptions(transport, scope, list.query));
  const revoke = useMenuDialogs<AdminPlanGrantRow>((grant) => grant.id);
  const [columns] = useState(() => buildColumns(revoke.choose));
  return (
    <>
      <ResourceList
        id="plan-grants"
        label="Live credit grants"
        noun="grants"
        columns={columns}
        list={list}
        result={result}
        searchPlaceholder="Workspace name or ID"
        getRowId={(row) => row.id}
        rowLink={(row) => ({ to: "/workspaces/$id/credits", params: { id: row.workspace.id } })}
        empty={{
          title: "No active grants this month",
          description: "Grant credits from a workspace's page.",
          action: <ToWorkspaces />,
        }}
      />
      {revoke.dialogs.map(({ key, choice, opening }) => (
        <RevokeGrantAction
          key={key}
          workspaceId={choice.workspace.id}
          grantId={choice.id}
          credits={choice.credits}
          {...opening}
        />
      ))}
    </>
  );
}
