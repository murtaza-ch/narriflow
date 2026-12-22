import { createFileRoute, notFound } from "@tanstack/react-router";
import { NotBuilt } from "../../../components/not-built";

const KINDS = ["imports", "runs", "renders", "exports", "posts"];

export const Route = createFileRoute("/_staff/jobs/$kind")({
  beforeLoad: ({ params }) => {
    if (!KINDS.includes(params.kind)) throw notFound();
  },
  component: () => <NotBuilt path="/jobs" />,
});
