import { Avatar, Stack, Text } from "@chakra-ui/react";
import { adminWorkspaceInvitesOptions, adminWorkspaceMembersOptions } from "@narriflow/api-client/admin/workspaces";
import { ADMIN_USER_STATUSES } from "@narriflow/validators/admin/users";
import {
  ADMIN_INVITE_STATUSES,
  ADMIN_WORKSPACE_ROLES,
  type AdminInviteStatus,
  type AdminWorkspaceInvite,
  type AdminWorkspaceMember,
  adminWorkspaceInvitesQuery,
  adminWorkspaceMembersQuery,
} from "@narriflow/validators/admin/workspaces";
import { useQuery } from "@tanstack/react-query";
import type { FilterDefinition } from "../../components/filters/types";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { Identity } from "../../components/table/identity";
import { ResourceList } from "../../components/table/resource-list";
import { type Tone, ToneBadge } from "../../components/tone-badge";
import { USER_STATUS, UserStatusBadge } from "../../components/user-status";
import { useAdminApi } from "../../lib/use-admin-api";
import { usePagedList } from "../../lib/use-paged-list";

const INVITE_STATUS: Record<AdminInviteStatus, { tone: Tone; label: string }> = {
  pending: { tone: "info", label: "Pending" },
  accepted: { tone: "success", label: "Accepted" },
  revoked: { tone: "neutral", label: "Revoked" },
  expired: { tone: "neutral", label: "Expired" },
};

function Role({ role }: { role: string }) {
  return (
    <Text as="span" textTransform="capitalize">
      {role}
    </Text>
  );
}

const member = createResourceColumns<AdminWorkspaceMember>();
const MEMBER_COLUMNS = member.columns([
  member.accessor("name", {
    header: "User",
    meta: { lines: 2 },
    cell: ({ row: { original } }) => (
      <Identity
        media={
          <Avatar.Root size="xs" flexShrink={0}>
            <Avatar.Fallback name={original.name ?? original.email ?? undefined} />
          </Avatar.Root>
        }
        title={original.name ?? original.email ?? original.userId}
        detail={original.name ? original.email : null}
      />
    ),
  }),
  member.accessor("role", {
    header: "Role",
    meta: { width: "96px", mobile: "detail" },
    cell: (cell) => <Role role={cell.getValue()} />,
  }),
  member.accessor("userStatus", {
    header: "Account",
    meta: { width: "120px", mobile: "status" },
    cell: (cell) => <UserStatusBadge status={cell.getValue()} />,
  }),
  member.accessor("joinedAt", {
    header: "Joined",
    meta: { sortField: "joinedAt", sortFirst: "asc", width: "128px", mobile: "detail", mobileLabel: "Joined" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  member.accessor("lastSignInAt", {
    header: "Last sign-in",
    meta: { width: "128px" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
]);

const invite = createResourceColumns<AdminWorkspaceInvite>();
const INVITE_COLUMNS = invite.columns([
  invite.accessor("email", {
    header: "Email",
    cell: (cell) => (
      <Text fontWeight="500" overflowWrap="anywhere">
        {cell.getValue()}
      </Text>
    ),
  }),
  invite.accessor("role", {
    header: "Role",
    meta: { width: "112px", mobile: "detail" },
    cell: (cell) => <Role role={cell.getValue()} />,
  }),
  invite.accessor("status", {
    header: "Status",
    meta: { width: "128px", mobile: "status" },
    cell: (cell) => <ToneBadge tone={INVITE_STATUS[cell.getValue()].tone}>{INVITE_STATUS[cell.getValue()].label}</ToneBadge>,
  }),
  invite.accessor("createdAt", {
    header: "Sent",
    meta: { sortField: "createdAt", width: "128px" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  invite.accessor("expiresAt", {
    header: "Expires",
    meta: { width: "128px", mobile: "detail", mobileLabel: "Expires" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
]);

const MEMBER_FILTERS: FilterDefinition[] = [
  {
    key: "role",
    label: "Role",
    type: "multi",
    options: ADMIN_WORKSPACE_ROLES.map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) })),
  },
  {
    key: "userStatus",
    label: "Account",
    type: "multi",
    options: ADMIN_USER_STATUSES.map((value) => ({ value, label: USER_STATUS[value].label })),
  },
];

const INVITE_FILTERS: FilterDefinition[] = [
  {
    key: "status",
    label: "Status",
    type: "multi",
    options: ADMIN_INVITE_STATUSES.map((value) => ({ value, label: INVITE_STATUS[value].label })),
  },
];

export function WorkspaceMembers({ id }: { id: string }) {
  // Each list's page belongs to this Workspace.
  return (
    <Stack key={id} gap="4">
      <Members id={id} />
      <Invites id={id} />
    </Stack>
  );
}

function Members({ id }: { id: string }) {
  const list = usePagedList(adminWorkspaceMembersQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminWorkspaceMembersOptions(transport, scope, id, list.query));
  return (
    <ResourceList
      id="workspace-members"
      label="Members"
      titled
      columns={MEMBER_COLUMNS}
      list={list}
      result={result}
      searchPlaceholder="Name or email"
      filters={MEMBER_FILTERS}
      getRowId={(row) => row.userId}
      rowLink={(row) => ({ to: "/users/$id", params: { id: row.userId } })}
      empty={{ title: "No members" }}
    />
  );
}

function Invites({ id }: { id: string }) {
  const list = usePagedList(adminWorkspaceInvitesQuery, { limit: 10 });
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminWorkspaceInvitesOptions(transport, scope, id, list.query));
  return (
    <ResourceList
      id="workspace-invites"
      label="Invites"
      titled
      columns={INVITE_COLUMNS}
      list={list}
      result={result}
      filters={INVITE_FILTERS}
      getRowId={(row) => row.id}
      empty={{ title: "No invites" }}
    />
  );
}
