import { Text } from "@chakra-ui/react";
import { adminUserApiKeysOptions } from "@narriflow/api-client/admin/users";
import { type AdminUserApiKey, adminUserApiKeysQuery } from "@narriflow/validators/admin/users";
import { useQuery } from "@tanstack/react-query";
import type { FilterDefinition } from "../../components/filters/types";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { Identity } from "../../components/table/identity";
import { ResourceList } from "../../components/table/resource-list";
import { ToneBadge } from "../../components/tone-badge";
import { useAdminApi } from "../../lib/use-admin-api";
import { usePagedList } from "../../lib/use-paged-list";

const column = createResourceColumns<AdminUserApiKey>();
const COLUMNS = column.columns([
  column.accessor("name", {
    header: "Name",
    meta: { lines: 2 },
    cell: ({ row: { original } }) => (
      <Identity
        title={original.name}
        detail={
          <Text as="span" fontFamily="mono" fontSize="12px">
            {original.prefix}••••
          </Text>
        }
      />
    ),
  }),
  column.accessor("scopes", {
    header: "Scopes",
    meta: { width: "220px" },
    cell: (cell) => {
      const scopes = cell.getValue().join(", ") || "No scopes";
      return (
        <Text whiteSpace="normal" color="fg.muted" fontSize="12px" lineHeight="16px">
          {scopes}
        </Text>
      );
    },
  }),
  column.accessor("lastUsedAt", {
    header: "Last used",
    meta: { width: "112px", mobile: "detail", mobileLabel: "Used" },
    cell: (cell) => (cell.getValue() ? <RelativeTime value={cell.getValue()} /> : "Never"),
  }),
  column.accessor("createdAt", {
    header: "Created",
    meta: { sortField: "createdAt", width: "112px", mobile: "detail", mobileLabel: "Created" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  column.accessor("revokedAt", {
    id: "status",
    header: "Status",
    meta: { width: "104px", mobile: "status" },
    cell: (cell) => <ToneBadge>{cell.getValue() ? "Revoked" : "Active"}</ToneBadge>,
  }),
]);

const FILTERS: FilterDefinition[] = [{ key: "active", label: "Status", type: "boolean", yes: "Active", no: "Revoked" }];

export function ApiKeys({ id }: { id: string }) {
  const list = usePagedList(adminUserApiKeysQuery, { limit: 10 });
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminUserApiKeysOptions(transport, scope, id, list.query));
  return (
    <ResourceList
      id="user-api-keys"
      label="API keys"
      titled
      noun="API keys"
      columns={COLUMNS}
      list={list}
      result={result}
      filters={FILTERS}
      getRowId={(row) => row.id}
      empty={{ title: "No API keys" }}
    />
  );
}
