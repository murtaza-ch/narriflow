import { adminPlanGrantsQuery } from "@narriflow/validators/admin/plans";
import { createFileRoute } from "@tanstack/react-router";
import { PlanGrants } from "../../../features/plans/grants";
import { listSearch } from "../../../lib/search";

export const Route = createFileRoute("/_staff/plans/grants")({
  validateSearch: listSearch(adminPlanGrantsQuery),
  component: PlanGrants,
});
