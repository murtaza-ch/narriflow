import { createFileRoute } from "@tanstack/react-router";
import { NotBuilt } from "../../../components/not-built";

export const Route = createFileRoute("/_staff/revenue/")({
  component: () => <NotBuilt path="/revenue" />,
});
