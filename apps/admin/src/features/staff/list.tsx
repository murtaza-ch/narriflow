import { Avatar, Badge, Box, Flex, Grid, Stack, Text } from "@chakra-ui/react";
import { adminStaffListOptions } from "@narriflow/api-client/admin/staff";
import { Button } from "@narriflow/ui/components/button";
import {
  STAFF_PERMISSIONS,
  STAFF_ROLE_DESCRIPTIONS,
  STAFF_ROLE_LABELS,
  STAFF_ROLES,
  staffCan,
} from "@narriflow/validators/admin/permissions";
import {
  ADMIN_STAFF_STATUSES,
  type AdminStaffRow,
  type AdminStaffStatus,
  adminStaffListQuery,
} from "@narriflow/validators/admin/staff";
import { useQuery } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { BlockedButton } from "../../components/blocked-button";
import type { FilterDefinition } from "../../components/filters/types";
import { Page } from "../../components/page";
import { Panel } from "../../components/panel";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { ResourceList } from "../../components/table/resource-list";
import { type Tone, ToneBadge } from "../../components/tone-badge";
import { useStaffSession } from "../../lib/staff";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { AddStaff, ChangeRole, SetAccess } from "./actions";

const STATUS: Record<AdminStaffStatus, { label: string; tone: Tone }> = {
  active: { label: "Active", tone: "success" },
  disabled: { label: "Disabled", tone: "neutral" },
  suspended: { label: "User suspended", tone: "danger" },
};

const column = createResourceColumns<AdminStaffRow>();

const columns = column.columns([
  column.accessor((row) => row.name ?? row.email ?? row.userId, {
    id: "member",
    header: "Staff member",
    cell: (cell) => {
      const { name, email, imageUrl } = cell.row.original;
      return (
        <Flex align="center" gap="2" maxW="260px">
          <Avatar.Root size="2xs">
            <Avatar.Fallback name={cell.getValue()} />
            {imageUrl ? <Avatar.Image src={imageUrl} alt="" /> : null}
          </Avatar.Root>
          <Stack gap="0" minW="0">
            <Text truncate>{cell.getValue()}</Text>
            {name ? (
              <Text truncate color="fg.muted" fontWeight="400">
                {email}
              </Text>
            ) : null}
          </Stack>
        </Flex>
      );
    },
  }),
  column.accessor("role", {
    header: "Role",
    meta: { sortField: "role", mobile: "detail" },
    cell: (cell) => (
      <Flex gap="1.5" align="center">
        <Badge variant="outline">{STAFF_ROLE_LABELS[cell.getValue()]}</Badge>
        {cell.row.original.allowlisted ? (
          <Badge variant="subtle" gap="1" title="Set in the API configuration">
            <Lock size={11} aria-hidden />
            Env owner
          </Badge>
        ) : null}
      </Flex>
    ),
  }),
  column.accessor("status", {
    header: "Status",
    meta: { mobile: "status" },
    cell: (cell) => <ToneBadge tone={STATUS[cell.getValue()].tone}>{STATUS[cell.getValue()].label}</ToneBadge>,
  }),
  column.accessor("lastSignInAt", {
    header: "Last sign-in",
    meta: { sortField: "lastSignInAt", mobile: "detail", mobileLabel: "Signed in" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  column.accessor("lastActionAt", {
    header: "Last admin action",
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  column.accessor("addedAt", {
    header: "Added",
    meta: { sortField: "createdAt" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  column.accessor("userId", {
    id: "actions",
    header: "Actions",
    cell: (cell) => <RowActions member={cell.row.original} />,
  }),
]);

function RowActions({ member }: { member: AdminStaffRow }) {
  const { staff } = useStaffSession();
  const blocked = member.allowlisted
    ? "Change env owners in the API configuration."
    : member.userId === staff.userId
      ? "You cannot change your own access."
      : null;
  if (blocked) {
    return (
      <BlockedButton reason={blocked}>
        <Button size="xs" variant="ghost">
          Change role
        </Button>
      </BlockedButton>
    );
  }
  return (
    // Clicks inside a dialog bubble through here; they must not open the row.
    <Flex gap="1" onClick={(event) => event.stopPropagation()}>
      <ChangeRole member={member} />
      <SetAccess member={member} />
    </Flex>
  );
}

const FILTERS: FilterDefinition[] = [
  {
    key: "role",
    label: "Role",
    type: "multi",
    options: [...STAFF_ROLES].reverse().map((role) => ({ value: role, label: STAFF_ROLE_LABELS[role] })),
  },
  {
    key: "status",
    label: "Status",
    type: "multi",
    options: ADMIN_STAFF_STATUSES.map((status) => ({ value: status, label: STATUS[status].label })),
  },
];

const VIEWS = [
  { name: "All", search: {} },
  { name: "Active", search: { status: ["active"] } },
  { name: "Disabled", search: { status: ["disabled"] } },
];

export function StaffList() {
  const list = useListQuery(adminStaffListQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminStaffListOptions(transport, scope, list.query));

  return (
    <Page title="Staff" description="Who can use this dashboard and with what role." actions={<AddStaff />}>
      <Grid templateColumns={{ base: "minmax(0, 1fr)", xl: "minmax(0, 1fr) 340px" }} gap="5" alignItems="start">
        <Stack gap="3" minW="0">
          <ResourceList
            id="staff"
            label="Staff"
            columns={columns}
            list={list}
            result={result}
            searchPlaceholder="Name, email or ID"
            filters={FILTERS}
            views={VIEWS}
            getRowId={(member) => member.userId}
            rowLink={(member) => ({ to: "/users/$id", params: { id: member.userId } })}
            empty={{ title: "No staff yet", description: "Add someone by their account email." }}
          />
        </Stack>
        <Stack gap="4" position={{ xl: "sticky" }} top="4">
          <RoleReference />
        </Stack>
      </Grid>
    </Page>
  );
}

/** What each role grants, from the same map the API checks. */
function RoleReference() {
  return (
    <Panel title="Roles" description="Each role includes the ones below it.">
      <Stack gap="3" fontSize="13px">
        {STAFF_ROLES.map((role, index) => {
          const added = STAFF_PERMISSIONS.filter(
            (permission) => staffCan(role, permission) && !staffCan(STAFF_ROLES[index - 1], permission),
          );
          return (
            <Box key={role}>
              <Text fontWeight="600">{STAFF_ROLE_LABELS[role]}</Text>
              <Text color="fg.muted">{STAFF_ROLE_DESCRIPTIONS[role]}</Text>
              <Text fontFamily="mono" fontSize="11px" color="fg.subtle" overflowWrap="anywhere">
                {added.join(", ")}
              </Text>
            </Box>
          );
        })}
        <Text color="fg.muted" fontSize="12px">
          Owners listed in the API configuration cannot be changed here, so nobody can be locked out.
        </Text>
      </Stack>
    </Panel>
  );
}
