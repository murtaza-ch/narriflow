import { EmptyState } from "@narriflow/ui/components/empty-state";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_staff/workspaces/$id/jobs")({
  component: () => <EmptyState title="Not built yet" description="This Workspace's recent jobs will show here." />,
});
