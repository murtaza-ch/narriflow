import { EmptyState } from "@narriflow/ui/components/empty-state";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_staff/workspaces/$id/notes")({
  component: () => <EmptyState title="Not built yet" description="Staff notes and tags will show here." />,
});
