import type { AdminPlans } from "@narriflow/services/admin/plans";
import { adminPlanGrantsQuery, adminPlanOverridesQuery } from "@narriflow/validators/admin/plans";
import { createRouteApp } from "../../http/admission";
import { validate } from "../../http/route";
import type { AdmissionTable } from "../platform/admission-table";

const read = { kind: "staff", permission: "platform.read" } as const;

export const plansAdmission = {
  "GET /admin/plans/facts": read,
  "GET /admin/plans/grants": read,
  "GET /admin/plans/overrides": read,
} as const satisfies AdmissionTable;

/** Services the plans routes call. `plans-runtime.ts` supplies the production instances. */
export interface PlansRouteDeps {
  plans: AdminPlans;
}

export function createPlansRoutes({ plans }: PlansRouteDeps) {
  return createRouteApp(plansAdmission)
    .get("/admin/plans/facts", async (c) => c.json(await plans.facts()))
    .get("/admin/plans/grants", validate("query", adminPlanGrantsQuery), async (c) =>
      c.json(await plans.grants(c.req.valid("query"))),
    )
    .get("/admin/plans/overrides", validate("query", adminPlanOverridesQuery), async (c) =>
      c.json(await plans.overrides(c.req.valid("query"))),
    );
}

export type PlansRoutes = ReturnType<typeof createPlansRoutes>;
