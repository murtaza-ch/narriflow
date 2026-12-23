import { ADMIN_JOB_KINDS, type AdminJobKind } from "@narriflow/validators/admin/jobs";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { JobsPage } from "../../../features/jobs/jobs-page";
import { jobRefund } from "../-job-refund";

const kindOf = (value: string): AdminJobKind | undefined => ADMIN_JOB_KINDS.find((kind) => kind === value);

// No `validateSearch`: each kind has its own list schema, which `useListQuery` applies.
export const Route = createFileRoute("/_staff/jobs/$kind")({
  beforeLoad: ({ params }) => {
    if (!kindOf(params.kind)) throw notFound();
  },
  component: JobsRoute,
});

function JobsRoute() {
  const kind = kindOf(Route.useParams().kind);
  return kind ? <JobsPage kind={kind} refund={jobRefund} /> : null;
}
