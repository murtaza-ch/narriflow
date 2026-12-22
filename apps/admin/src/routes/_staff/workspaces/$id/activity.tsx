import { adminWorkspaceActivityQuery } from "@narriflow/validators/admin/workspaces";
import { createFileRoute } from "@tanstack/react-router";
import { auditActionWords } from "../../../../lib/action-words";
import { WorkspaceActivity } from "../../../../features/workspaces/activity";
import { listSearch } from "../../../../lib/search";

export const Route = createFileRoute("/_staff/workspaces/$id/activity")({
  validateSearch: listSearch(adminWorkspaceActivityQuery),
  component: ActivityTab,
});

function ActivityTab() {
  return <WorkspaceActivity id={Route.useParams().id} actionWords={auditActionWords} />;
}
