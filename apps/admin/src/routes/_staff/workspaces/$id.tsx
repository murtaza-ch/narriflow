import { createFileRoute, Outlet } from "@tanstack/react-router";
import { WorkspaceDetail } from "../../../features/workspaces/detail";

export const Route = createFileRoute("/_staff/workspaces/$id")({
  component: WorkspaceLayout,
});

function WorkspaceLayout() {
  const { id } = Route.useParams();
  return (
    <WorkspaceDetail id={id}>
      <Outlet />
    </WorkspaceDetail>
  );
}
