import { createFileRoute } from "@tanstack/react-router";
import { PlanCatalog } from "../../../features/plans/catalog";

export const Route = createFileRoute("/_staff/plans/")({
  component: PlanCatalog,
});
