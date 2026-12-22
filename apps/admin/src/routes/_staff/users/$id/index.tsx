import { EmptyState } from "@narriflow/ui/components/empty-state";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_staff/users/$id/")({
  component: () => <EmptyState title="Not built yet" description="The account, its Workspaces and API keys will show here." />,
});
