import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_staff/jobs/")({
  beforeLoad: () => {
    // A link such as `/jobs?q=code` keeps its search.
    throw redirect({ to: "/jobs/$kind", params: { kind: "imports" }, search: true, replace: true });
  },
});
