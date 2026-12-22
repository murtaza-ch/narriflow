import { EmptyState } from "@narriflow/ui/components/empty-state";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_staff/workspaces/$id/billing")({
  component: () => <EmptyState title="Not built yet" description="Subscription, invoices and payments will show here." />,
});
