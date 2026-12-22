import { Box, Link as ChakraLink, Stack } from "@chakra-ui/react";
import { adminUserActivityOptions, adminUserWorkspacesOptions } from "@narriflow/api-client/admin/users";
import { Bone } from "@narriflow/ui/components/page-loading";
import { adminUserActivityQuery, type AdminUserWorkspace, adminUserWorkspacesQuery } from "@narriflow/validators/admin/users";
import { ADMIN_WORKSPACE_ROLES } from "@narriflow/validators/admin/workspaces";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { RecordColumns } from "../../components/detail-layout";
import { ErrorState } from "../../components/error-state";
import type { FilterDefinition } from "../../components/filters/types";
import { Panel } from "../../components/panel";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { Identity } from "../../components/table/identity";
import { ResourceList } from "../../components/table/resource-list";
import { Timeline } from "../../components/timeline";
import { ToneBadge } from "../../components/tone-badge";
import { tierName, workspaceHealth } from "../../components/workspace-status";
import { useAdminApi } from "../../lib/use-admin-api";
import { usePagedList } from "../../lib/use-paged-list";
import { type ActionWords, userActivityEntry } from "./activity-entry";
import { ApiKeys } from "./api-keys";
import { IdentityPanel } from "./identity";
import { SessionsPanel } from "./sessions";
import { useUser } from "./use-user";

const RECENT = adminUserActivityQuery.parse({ limit: 3 });

export function UserOverview({ id, tags, actionWords }: { id: string; tags: ReactNode; actionWords: ActionWords }) {
  const { data: user } = useUser(id);
  // The layout shows the loading and error states of this same query.
  if (!user) return null;

  return (
    <RecordColumns
      rail={
        <>
          <IdentityPanel user={user} />
          {tags}
          <SessionsPanel id={id} />
        </>
      }
    >
      {/* Each list's page belongs to this person. */}
      <Stack key={id} gap="4">
        <Workspaces id={id} />
        <RecentActivity id={id} actionWords={actionWords} />
        <ApiKeys id={id} />
      </Stack>
    </RecordColumns>
  );
}

const column = createResourceColumns<AdminUserWorkspace>();
const WORKSPACE_COLUMNS = column.columns([
  column.accessor("name", {
    header: "Workspace",
    meta: { lines: 2 },
    cell: ({ row: { original } }) => <Identity title={original.name} detail={original.isPersonal ? "Personal" : "Team"} />,
  }),
  column.accessor("tier", {
    header: "Plan",
    meta: { width: "96px", mobile: "detail" },
    cell: (cell) => tierName(cell.getValue()),
  }),
  column.accessor("status", {
    header: "Health",
    meta: { width: "136px", mobile: "status" },
    cell: (cell) => {
      const health = workspaceHealth(cell.row.original);
      return <ToneBadge tone={health.tone}>{health.label}</ToneBadge>;
    },
  }),
  column.accessor("role", {
    header: "Role",
    meta: { width: "88px", mobile: "detail" },
    cell: (cell) => (
      <Box as="span" textTransform="capitalize">
        {cell.getValue()}
      </Box>
    ),
  }),
  column.accessor("joinedAt", {
    header: "Joined",
    meta: { sortField: "joinedAt", sortFirst: "asc", width: "120px" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
]);

const WORKSPACE_FILTERS: FilterDefinition[] = [
  {
    key: "role",
    label: "Role",
    type: "multi",
    options: ADMIN_WORKSPACE_ROLES.map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) })),
  },
];

function Workspaces({ id }: { id: string }) {
  const list = usePagedList(adminUserWorkspacesQuery, { limit: 10 });
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminUserWorkspacesOptions(transport, scope, id, list.query));
  return (
    <ResourceList
      id="user-workspaces"
      label="Workspaces"
      titled
      columns={WORKSPACE_COLUMNS}
      list={list}
      result={result}
      searchPlaceholder="Workspace name"
      filters={WORKSPACE_FILTERS}
      getRowId={(row) => row.id}
      rowLink={(row) => ({ to: "/workspaces/$id", params: { id: row.id } })}
      empty={{ title: "Not a member of any Workspace" }}
    />
  );
}

function RecentActivity({ id, actionWords }: { id: string; actionWords: ActionWords }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminUserActivityOptions(transport, scope, id, RECENT));

  return (
    <Panel
      title="Recent activity"
      actions={
        <ChakraLink asChild fontSize="13px" fontWeight="500" color="accent.fg">
          <Link to="/users/$id/activity" params={{ id }}>
            All activity
          </Link>
        </ChakraLink>
      }
    >
      {result.data ? (
        <Box>
          <Timeline
            entries={result.data.items.map((entry) => userActivityEntry(entry, actionWords))}
            empty="No recorded activity."
          />
        </Box>
      ) : result.error ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : (
        <Bone h="32" w="full" />
      )}
    </Panel>
  );
}
