import { Avatar, Badge, Flex } from "@chakra-ui/react";
import { adminTagLabelsOptions } from "@narriflow/api-client/admin/notes";
import { adminUserListOptions } from "@narriflow/api-client/admin/users";
import { STAFF_ROLE_LABELS } from "@narriflow/validators/admin/permissions";
import { ADMIN_USER_STATUSES, type AdminUserRow, adminUsersListQuery } from "@narriflow/validators/admin/users";
import { useQuery } from "@tanstack/react-query";
import { CopyableId } from "../../components/copyable-id";
import type { FilterDefinition } from "../../components/filters/types";
import { Page } from "../../components/page";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { Identity } from "../../components/table/identity";
import { ResourceList } from "../../components/table/resource-list";
import { USER_STATUS, UserStatusBadge } from "../../components/user-status";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";

const column = createResourceColumns<AdminUserRow>();

const columns = column.columns([
  column.accessor("email", {
    header: "User",
    meta: { label: "Email", sortField: "primaryEmail", sortFirst: "asc", lines: 2 },
    cell: (cell) => <UserCell {...cell.row.original} />,
  }),
  column.accessor("status", {
    header: "Status",
    meta: { width: "128px", mobile: "status" },
    cell: (cell) => <UserStatusBadge status={cell.getValue()} />,
  }),
  column.accessor("workspaces", {
    header: "Workspaces",
    meta: { align: "end", width: "112px", mobile: "detail", mobileLabel: "Workspaces" },
    cell: (cell) => formatNumber(cell.getValue()),
  }),
  column.accessor("staffRole", {
    header: "Staff",
    // The role already shows beside the name.
    meta: { hidden: true },
    cell: (cell) => {
      const role = cell.getValue();
      return role ? <Badge variant="outline">{STAFF_ROLE_LABELS[role]}</Badge> : "—";
    },
  }),
  column.accessor("tags", {
    header: "Tags",
    meta: { hidden: true },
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
    meta: { sortField: "lastSignInAt", width: "144px", mobile: "detail", mobileLabel: "Signed in" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  column.accessor("createdAt", {
    header: "Created",
    meta: { sortField: "createdAt", width: "144px" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  column.accessor("clerkId", { header: "Clerk ID", meta: { hidden: true }, cell: (cell) => <CopyableId value={cell.getValue()} label="Clerk ID" /> }),
]);

function UserCell({ name, email, clerkId, imageUrl, staffRole }: AdminUserRow) {
  return (
    <Identity
      media={
        <Avatar.Root size="xs" flexShrink={0}>
          <Avatar.Fallback name={name ?? email ?? undefined} />
          {imageUrl ? <Avatar.Image src={imageUrl} alt="" /> : null}
        </Avatar.Root>
      }
      title={name ?? email ?? clerkId}
      badge={staffRole ? <Badge variant="outline">{STAFF_ROLE_LABELS[staffRole]}</Badge> : null}
      detail={name ? email : null}
    />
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
  { name: "New (7 days)", search: { created: "7d" } },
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
      <ResourceList
        id="users"
        label="Users"
        columns={columns}
        list={list}
        result={result}
        searchPlaceholder="Name, email or ID"
        searchHint="Search by name, email, user ID or Clerk ID"
        filters={filters}
        views={VIEWS}
        getRowId={(user) => user.id}
        rowLink={(user) => ({ to: "/users/$id", params: { id: user.id } })}
        empty={{ title: "No users yet", description: "They appear here after the first sign-up." }}
      />
    </Page>
  );
}
