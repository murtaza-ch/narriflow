import { createFileRoute } from "@tanstack/react-router";
import { UserOverview } from "../../../../features/users/overview";

export const Route = createFileRoute("/_staff/users/$id/")({
  component: OverviewTab,
});

function OverviewTab() {
  return <UserOverview id={Route.useParams().id} />;
}
