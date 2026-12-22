import { EmptyState } from "@narriflow/ui/components/empty-state";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_staff/workspaces/$id/credits")({
  component: () => <EmptyState title="Not built yet" description="Credit usage, grants and limit overrides will show here." />,
});
