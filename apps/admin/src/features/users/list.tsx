import { Avatar, Badge, Flex, Stack, Text } from "@chakra-ui/react";
import { adminTagLabelsOptions } from "@narriflow/api-client/admin/notes";
import { adminUserListOptions } from "@narriflow/api-client/admin/users";
import { STAFF_ROLE_LABELS } from "@narriflow/validators/admin/permissions";
import { ADMIN_USER_STATUSES, type AdminUserRow, adminUsersListQuery } from "@narriflow/validators/admin/users";
import { useQuery } from "@tanstack/react-query";
import { CopyableId } from "../../components/copyable-id";
import { FilterBar } from "../../components/filters/filter-bar";
import type { FilterDefinition } from "../../components/filters/types";
import { Page } from "../../components/page";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { ResourceTable } from "../../components/table/resource-table";
import { USER_STATUS, UserStatusBadge } from "../../components/user-status";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";

const column = createResourceColumns<AdminUserRow>();

const columns = column.columns([
  column.accessor("email", {
    header: "User",
    meta: { sortField: "primaryEmail", sortFirst: "asc" },
    cell: (cell) => <UserCell {...cell.row.original} />,
  }),
  column.accessor("status", { header: "Status", cell: (cell) => <UserStatusBadge status={cell.getValue()} /> }),
  column.accessor("workspaces", {
    header: "Workspaces",
    meta: { align: "end" },
    cell: (cell) => formatNumber(cell.getValue()),
  }),
  column.accessor("staffRole", {
    header: "Staff",
    cell: (cell) => {
      const role = cell.getValue();
      return role ? <Badge variant="outline">{STAFF_ROLE_LABELS[role]}</Badge> : "—";
    },
  }),
  column.accessor("tags", {
    header: "Tags",
    cell: (cell) =>
      cell.getValue().length === 0 ? (
        "—"
      ) : (
        <Flex gap="1">
          {cell.getValue().map((tag) => (
            <Badge key={tag} variant="subtle">
              {tag}
            </Badge>
          ))}
        </Flex>
      ),
  }),
  column.accessor("lastSignInAt", {
    header: "Last sign-in",
    meta: { sortField: "lastSignInAt" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  column.accessor("createdAt", {
    header: "Created",
    meta: { sortField: "createdAt" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  column.accessor("clerkId", { header: "Clerk ID", cell: (cell) => <CopyableId value={cell.getValue()} label="Clerk ID" /> }),
]);

function UserCell({ name, email, clerkId, imageUrl }: AdminUserRow) {
  return (
    <Flex align="center" gap="2" minW="0">
      <Avatar.Root size="2xs" flexShrink={0}>
        <Avatar.Fallback name={name ?? email ?? undefined} />
        {imageUrl ? <Avatar.Image src={imageUrl} alt="" /> : null}
      </Avatar.Root>
      <Stack gap="0" minW="0">
        <Text truncate>{name ?? email ?? clerkId}</Text>
        {name && email ? (
          <Text truncate color="fg.muted" fontWeight="400">
            {email}
          </Text>
        ) : null}
      </Stack>
    </Flex>
  );
}

const FILTERS: FilterDefinition[] = [
  {
    key: "status",
    label: "Status",
    type: "multi",
    options: ADMIN_USER_STATUSES.map((status) => ({ value: status, label: USER_STATUS[status].label })),
  },
  { key: "verified", label: "Email verified", type: "boolean" },
  { key: "staff", label: "Staff", type: "boolean" },
  { key: "created", label: "Created", type: "date" },
];

const VIEWS = [
  { name: "All", search: {} },
  { name: "Active", search: { status: ["active"] } },
  { name: "Suspended", search: { status: ["suspended"] } },
  { name: "Signed up in the last 7 days", search: { created: "7d" } },
  { name: "Staff", search: { staff: true } },
];

export function UserList() {
  const list = useListQuery(adminUsersListQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminUserListOptions(transport, scope, list.query));
  const labels = useQuery(adminTagLabelsOptions(transport, scope, "user"));

  // A tag in the URL stays selectable even when nothing carries it any more.
  const tags = [...new Set([...(labels.data?.items ?? []), ...(list.search.tag ?? [])])].sort();
  const filters: FilterDefinition[] =
    tags.length === 0
      ? FILTERS
      : [...FILTERS, { key: "tag", label: "Tag", type: "multi", options: tags.map((tag) => ({ value: tag, label: tag })) }];

  return (
    <Page title="Users" description="Accounts and the Workspaces they belong to.">
      <FilterBar
        id="users"
        list={list}
        searchPlaceholder="Search by name, email, user ID or Clerk ID"
        filters={filters}
        views={VIEWS}
      />
      <ResourceTable
        id="users"
        label="Users"
        columns={columns}
        list={list}
        result={result}
        getRowId={(user) => user.id}
        rowLink={(user) => ({ to: "/users/$id", params: { id: user.id } })}
        empty={{ title: "No users yet", description: "They appear here after the first sign-up." }}
      />
    </Page>
  );
}
