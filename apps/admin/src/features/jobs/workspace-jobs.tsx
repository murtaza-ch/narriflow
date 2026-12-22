import { Box, Stack } from "@chakra-ui/react";
import { adminWorkspaceProjectsOptions } from "@narriflow/api-client/admin/jobs";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import {
  ADMIN_JOB_KINDS,
  type AdminJobKind,
  adminWorkspaceProjectsQuery,
} from "@narriflow/validators/admin/jobs";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { ResourceTable } from "../../components/table/resource-table";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import type { RefundSlot } from "./job-actions";
import { JobTable } from "./job-table";
import { KINDS } from "./kinds";
import { projectColumns } from "./project-columns";

const VIEWS = [
  { value: "projects", label: "Projects" },
  ...ADMIN_JOB_KINDS.map((kind) => ({ value: kind, label: KINDS[kind].label })),
];

/** The Workspace's "Projects and jobs" tab: one list at a time, each with its own URL state. */
export function WorkspaceJobs({ workspaceId, refund }: { workspaceId: string; refund?: RefundSlot }) {
  const navigate = useNavigate();
  const requested = (useLocation().search as { view?: string }).view;
  const kind = ADMIN_JOB_KINDS.find((entry) => entry === requested) as AdminJobKind | undefined;

  return (
    <Stack gap="3">
      <Box overflowX="auto">
        <SegmentedControl
          aria-label="List"
          items={VIEWS}
          value={kind ?? "projects"}
          onValueChange={(view) =>
            // A new list starts clean: the filters and page of the last one do not apply.
            void navigate({
              to: ".",
              search: (view === "projects" ? {} : { view }) as never,
              replace: true,
              resetScroll: false,
            })
          }
        />
      </Box>
      {kind ? (
        <JobTable key={kind} kind={kind} workspaceId={workspaceId} refund={refund} />
      ) : (
        <WorkspaceProjects workspaceId={workspaceId} refund={refund} />
      )}
    </Stack>
  );
}

function WorkspaceProjects({ workspaceId, refund }: { workspaceId: string; refund?: RefundSlot }) {
  const list = useListQuery(adminWorkspaceProjectsQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminWorkspaceProjectsOptions(transport, scope, workspaceId, list.query));
  const columns = useMemo(() => projectColumns(workspaceId, refund), [workspaceId, refund]);

  return (
    <ResourceTable
      id="workspace-projects"
      label="Projects"
      columns={columns}
      list={list}
      result={result}
      getRowId={(project) => project.id}
      empty={{ title: "No Projects", description: "Videos this Workspace imports show up here." }}
    />
  );
}
