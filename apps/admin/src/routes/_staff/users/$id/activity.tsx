import { adminUserActivityQuery } from "@narriflow/validators/admin/users";
import { createFileRoute } from "@tanstack/react-router";
import { auditActionWords } from "../../../../lib/action-words";
import { UserActivity } from "../../../../features/users/activity";
import { listSearch } from "../../../../lib/search";

export const Route = createFileRoute("/_staff/users/$id/activity")({
  validateSearch: listSearch(adminUserActivityQuery),
  component: ActivityTab,
});

function ActivityTab() {
  return <UserActivity id={Route.useParams().id} actionWords={auditActionWords} />;
}
