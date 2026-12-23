import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceOverview } from "../../../../features/workspaces/overview";

export const Route = createFileRoute("/_staff/workspaces/$id/")({
  component: OverviewTab,
});

function OverviewTab() {
  return <WorkspaceOverview id={Route.useParams().id} />;
}
