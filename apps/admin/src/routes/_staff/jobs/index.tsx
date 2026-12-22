import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_staff/jobs/")({
  beforeLoad: () => {
    throw redirect({ to: "/jobs/$kind", params: { kind: "imports" }, replace: true });
  },
});
