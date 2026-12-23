import { Text } from "@chakra-ui/react";
import { adminCreditGrantsOptions } from "@narriflow/api-client/admin/credits";
import { type AdminCreditGrant, adminCreditGrantsQuery } from "@narriflow/validators/admin/credits";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRight, Copy, Undo2 } from "lucide-react";
import { useMemo } from "react";
import { ActionsMenu } from "../../components/actions-menu";
import { AuditLink } from "../../components/audit-link";
import { copyText } from "../../components/copy-text";
import { RevokeGrantAction } from "../../components/credits/grant-actions";
import type { FilterDefinition } from "../../components/filters/types";
import { useMenuDialogs } from "../../components/menu-dialogs";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { ResourceList } from "../../components/table/resource-list";
import { ToneBadge } from "../../components/tone-badge";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { usePagedList } from "../../lib/use-paged-list";
import { formatMonth } from "./credit-month";

const FILTERS: FilterDefinition[] = [{ key: "revoked", label: "Status", type: "boolean", yes: "Revoked", no: "Active" }];

export function CreditGrants({ workspaceId }: { workspaceId: string }) {
  const list = usePagedList(adminCreditGrantsQuery, { limit: 10 });
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminCreditGrantsOptions(transport, scope, workspaceId, list.query));
  const navigate = useNavigate();
  const { choose, dialogs } = useMenuDialogs<AdminCreditGrant>((grant) => grant.id);
  const columns = useMemo(
    () => grantColumns(choose, (auditEventId) => void navigate({ to: "/audit", search: { open: auditEventId } as never })),
    [choose, navigate],
  );
  return (
    <>
      <ResourceList
        id="credit-grants"
        label="Credit grants"
        titled
        noun="grants"
        columns={columns}
        list={list}
        result={result}
        filters={FILTERS}
        getRowId={(grant) => grant.id}
        empty={{ title: "No credits have been granted" }}
      />
      {dialogs.map(({ key, choice, opening }) => (
        <RevokeGrantAction key={key} {...opening} workspaceId={workspaceId} grantId={choice.id} credits={choice.credits} />
      ))}
    </>
  );
}

function grantColumns(revoke: (grant: AdminCreditGrant) => void, openAudit: (auditEventId: string) => void) {
  const column = createResourceColumns<AdminCreditGrant>();
  return column.columns([
    column.accessor("periodStart", {
      header: "Month",
      meta: { width: "104px" },
      cell: (cell) => (
        <Text as="span" fontWeight="500">
          {formatMonth(cell.getValue())}
        </Text>
      ),
    }),
    column.accessor("credits", {
      header: "Credits",
      meta: { align: "end", width: "80px", mobile: "detail", mobileLabel: "Credits" },
      cell: (cell) => formatNumber(cell.getValue()),
    }),
    column.accessor("reason", {
      header: "Reason",
      meta: { mobile: "detail" },
      cell: (cell) => (
        <Text whiteSpace="normal" overflowWrap="anywhere">
          {cell.getValue()}
        </Text>
      ),
    }),
    column.accessor("revokedAt", {
      id: "status",
      header: "Status",
      meta: { width: "104px", mobile: "status" },
      cell: (cell) => <ToneBadge>{cell.getValue() ? "Revoked" : "Active"}</ToneBadge>,
    }),
    column.accessor("createdAt", {
      header: "Created",
      meta: { sortField: "createdAt", width: "104px" },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    column.accessor("auditEventId", {
      header: "Audit",
      meta: { width: "96px" },
      cell: (cell) => <AuditLink id={cell.getValue()} />,
    }),
    column.display({
      id: "actions",
      header: "Actions",
      cell: ({ row: { original: grant } }) => (
        <ActionsMenu
          iconOnly
          label={`Actions for the grant of ${formatNumber(grant.credits)} in ${formatMonth(grant.periodStart)}`}
          groups={[
            {
              actions: [
                { key: "audit", label: "Open audit event", icon: ArrowUpRight, onSelect: () => openAudit(grant.auditEventId) },
                { key: "copy", label: "Copy audit ID", icon: Copy, onSelect: () => void copyText(grant.auditEventId, "Audit ID") },
              ],
            },
            {
              danger: true,
              actions: grant.revokedAt
                ? []
                : [{ key: "revoke", label: "Revoke grant", icon: Undo2, permission: "credits.grant", onSelect: () => revoke(grant) }],
            },
          ]}
        />
      ),
    }),
  ]);
}
