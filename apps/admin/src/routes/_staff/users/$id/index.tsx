import { createFileRoute } from "@tanstack/react-router";
import { auditActionWords } from "../../../../lib/action-words";
import { TagsPanel } from "../../../../features/notes/tags-panel";
import { UserOverview } from "../../../../features/users/overview";

export const Route = createFileRoute("/_staff/users/$id/")({
  component: OverviewTab,
});

function OverviewTab() {
  const { id } = Route.useParams();
  return (
    <UserOverview id={id} actionWords={auditActionWords} tags={<TagsPanel subject={{ targetType: "user", targetId: id }} />} />
  );
}
