import { EmptyState } from "@narriflow/ui/components/empty-state";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_staff/users/$id/activity")({
  component: () => <EmptyState title="Not built yet" description="Staff actions and support sessions will show here." />,
});
