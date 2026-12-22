import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceBilling } from "../../../../features/subscriptions/workspace-billing";

export const Route = createFileRoute("/_staff/workspaces/$id/billing")({
  component: BillingTab,
});

function BillingTab() {
  const { id } = Route.useParams();
  return <WorkspaceBilling id={id} />;
}
