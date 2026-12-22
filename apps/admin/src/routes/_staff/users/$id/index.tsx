import { createFileRoute } from "@tanstack/react-router";
import { TagsPanel } from "../../../../features/notes/tags-panel";
import { UserOverview } from "../../../../features/users/overview";

export const Route = createFileRoute("/_staff/users/$id/")({
  component: OverviewTab,
});

function OverviewTab() {
  const { id } = Route.useParams();
  return (
    <UserOverview id={id} tags={<TagsPanel subject={{ targetType: "user", targetId: id }} />} />
  );
}
