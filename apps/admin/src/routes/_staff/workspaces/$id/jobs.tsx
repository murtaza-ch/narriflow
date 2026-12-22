import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceJobs } from "../../../../features/jobs/workspace-jobs";
import { jobRefund } from "../../-job-refund";

export const Route = createFileRoute("/_staff/workspaces/$id/jobs")({
  component: JobsTab,
});

function JobsTab() {
  return <WorkspaceJobs workspaceId={Route.useParams().id} refund={jobRefund} />;
}
