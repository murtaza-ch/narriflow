import { adminWorkspacesListQuery } from "@narriflow/validators/admin/workspaces";
import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceList } from "../../../features/workspaces/list";
import { listSearch } from "../../../lib/search";

export const Route = createFileRoute("/_staff/workspaces/")({
  validateSearch: listSearch(adminWorkspacesListQuery),
  component: WorkspaceList,
});
