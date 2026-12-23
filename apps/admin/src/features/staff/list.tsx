import { Avatar, Box, Flex, Text, VisuallyHidden } from "@chakra-ui/react";
import { adminStaffListOptions } from "@narriflow/api-client/admin/staff";
import { STAFF_ROLE_LABELS, STAFF_ROLES } from "@narriflow/validators/admin/permissions";
import {
  ADMIN_STAFF_STATUSES,
  type AdminStaffRow,
  type AdminStaffStatus,
  adminStaffListQuery,
} from "@narriflow/validators/admin/staff";
import { useQuery } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useMemo } from "react";
import { ActionsMenu } from "../../components/actions-menu";
import type { FilterDefinition } from "../../components/filters/types";
import { useMenuDialogs } from "../../components/menu-dialogs";
import { Page } from "../../components/page";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { Identity } from "../../components/table/identity";
import { ResourceList } from "../../components/table/resource-list";
import { ToneBadge } from "../../components/tone-badge";
import { useStaffSession } from "../../lib/staff";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { AddStaff, ChangeRole, SetAccess } from "./actions";
import { RoleMatrix } from "./roles";

const STATUS: Record<AdminStaffStatus, string> = {
  active: "Active",
  disabled: "Disabled",
  suspended: "User suspended",
};

/** Active goes unsaid; the two ways of being locked out do not. */
function StatusMark({ status }: { status: AdminStaffStatus }) {
  if (status === "active") return null;
  return <ToneBadge tone={status === "suspended" ? "danger" : "warning"}>{STATUS[status]}</ToneBadge>;
}

const MANAGED = "Managed in configuration";

interface Choice {
  member: AdminStaffRow;
  kind: "role" | "disable" | "enable";
}

const column = createResourceColumns<AdminStaffRow>();

const columnsFor = (choose: (choice: Choice) => void) =>
  column.columns([
    column.accessor((row) => row.name ?? row.email ?? row.userId, {
      id: "member",
      header: "Person",
      meta: { lines: 2 },
      cell: (cell) => {
        const { name, email, imageUrl, status, allowlisted } = cell.row.original;
        return (
          <Box maxW={{ md: "280px", xl: "360px" }}>
            <Identity
              media={
                <Avatar.Root size="xs" flexShrink={0}>
                  <Avatar.Fallback name={cell.getValue()} />
                  {imageUrl ? <Avatar.Image src={imageUrl} alt="" /> : null}
                </Avatar.Root>
              }
              title={cell.getValue()}
              badge={<StatusMark status={status} />}
              detail={name ? email : null}
            />
            {/* A phone row has no room for this beside the role. */}
            {allowlisted ? (
              <Text display={{ base: "block", md: "none" }} ps="42px" fontSize="12px" lineHeight="16px" color="fg.muted">
                {MANAGED}
              </Text>
            ) : null}
          </Box>
        );
      },
    }),
    column.accessor("role", {
      header: "Role",
      meta: { sortField: "role", mobile: "status", lines: 2 },
      cell: (cell) => {
        const { allowlisted } = cell.row.original;
        return (
          <Box>
            <Flex align="center" gap="1.5" justify={{ base: "flex-end", md: "flex-start" }}>
              {allowlisted ? (
                <>
                  <Lock size={12} aria-hidden />
                  <VisuallyHidden>Locked</VisuallyHidden>
                </>
              ) : null}
              {STAFF_ROLE_LABELS[cell.getValue()]}
            </Flex>
            {allowlisted ? (
              <Text display={{ base: "none", md: "block" }} fontSize="12px" lineHeight="16px" color="fg.muted">
                {MANAGED}
              </Text>
            ) : null}
          </Box>
        );
      },
    }),
    column.accessor("addedAt", {
      header: "Added",
      meta: { sortField: "createdAt", mobile: "detail", mobileLabel: "Added", lines: 2 },
      cell: (cell) => {
        const by = cell.row.original.addedBy;
        return (
          // Wide enough on a phone that the next detail starts its own line.
          <Box as="span" display={{ base: "inline-block", md: "block" }} minW={{ base: "14rem", md: "0" }} maxW={{ md: "140px", xl: "200px" }}>
            <RelativeTime value={cell.getValue()} />
            {by ? (
              <Text
                as="span"
                display={{ base: "inline", md: "block" }}
                ms={{ base: "1", md: "0" }}
                truncate
                fontSize="12px"
                lineHeight="16px"
                color="fg.muted"
              >
                by {by}
              </Text>
            ) : null}
          </Box>
        );
      },
    }),
    column.accessor("lastActionAt", {
      header: "Last staff action",
      meta: { mobile: "detail", mobileLabel: "Last action" },
      cell: (cell) => (cell.getValue() ? <RelativeTime value={cell.getValue()} /> : <Text color="fg.muted">None yet</Text>),
    }),
    column.accessor("lastSignInAt", {
      header: "Last sign-in",
      meta: { sortField: "lastSignInAt", hidden: true },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    column.accessor("status", {
      header: "Status",
      meta: { hidden: true },
      cell: (cell) => STATUS[cell.getValue()],
    }),
    column.accessor("userId", {
      id: "actions",
      header: "Actions",
      cell: (cell) => <RowActions member={cell.row.original} choose={choose} />,
    }),
  ]);

function RowActions({ member, choose }: { member: AdminStaffRow; choose(choice: Choice): void }) {
  const { staff } = useStaffSession();
  const blocked = member.allowlisted
    ? "Change env owners in the API configuration."
    : member.userId === staff.userId
      ? "You cannot change your own access."
      : undefined;
  const disabling = member.status !== "disabled";
  return (
    <ActionsMenu
      iconOnly
      label={`Actions for ${member.name ?? member.email ?? member.userId}`}
      groups={[
        {
          actions: [
            {
              key: "role",
              label: "Change role",
              permission: "staff.manage",
              blocked,
              onSelect: () => choose({ member, kind: "role" }),
            },
          ],
        },
        {
          danger: disabling,
          actions: [
            {
              key: "access",
              label: disabling ? "Disable access" : "Enable access",
              permission: "staff.manage",
              blocked,
              onSelect: () => choose({ member, kind: disabling ? "disable" : "enable" }),
            },
          ],
        },
      ]}
    />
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
    options: ADMIN_STAFF_STATUSES.map((status) => ({ value: status, label: STATUS[status] })),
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
  const { choose, dialogs } = useMenuDialogs((choice: Choice) => `${choice.kind}:${choice.member.userId}`);
  const columns = useMemo(() => columnsFor(choose), [choose]);

  return (
    <Page
      title="Staff"
      actions={
        <>
          <RoleMatrix />
          <AddStaff />
        </>
      }
    >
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
      {dialogs.map(({ key, choice, opening }) =>
        choice.kind === "role" ? (
          <ChangeRole key={key} member={choice.member} {...opening} />
        ) : (
          <SetAccess key={key} member={choice.member} disabling={choice.kind === "disable"} {...opening} />
        ),
      )}
    </Page>
  );
}
