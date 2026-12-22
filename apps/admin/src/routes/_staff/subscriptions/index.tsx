import { createFileRoute } from "@tanstack/react-router";
import { NotBuilt } from "../../../components/not-built";

export const Route = createFileRoute("/_staff/subscriptions/")({
  component: () => <NotBuilt path="/subscriptions" />,
});
