import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceMembers } from "../../../../features/workspaces/members";

export const Route = createFileRoute("/_staff/workspaces/$id/members")({
  component: MembersTab,
});

function MembersTab() {
  return <WorkspaceMembers id={Route.useParams().id} />;
}
