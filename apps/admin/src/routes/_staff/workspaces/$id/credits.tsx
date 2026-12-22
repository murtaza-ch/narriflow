import { adminCreditUsageQuery } from "@narriflow/validators/admin/credits";
import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceCredits } from "../../../../features/workspaces/credits";
import { listSearch } from "../../../../lib/search";

export const Route = createFileRoute("/_staff/workspaces/$id/credits")({
  validateSearch: listSearch(adminCreditUsageQuery),
  component: CreditsTab,
});

function CreditsTab() {
  return <WorkspaceCredits id={Route.useParams().id} />;
}
