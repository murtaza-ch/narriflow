import { adminPlanOverridesQuery } from "@narriflow/validators/admin/plans";
import { createFileRoute } from "@tanstack/react-router";
import { PlanOverrides } from "../../../features/plans/overrides";
import { listSearch } from "../../../lib/search";

export const Route = createFileRoute("/_staff/plans/overrides")({
  validateSearch: listSearch(adminPlanOverridesQuery),
  component: PlanOverrides,
});
