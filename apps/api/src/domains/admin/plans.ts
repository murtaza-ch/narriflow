import { createRouteApp } from "../../http/admission";
import type { AdmissionTable } from "../platform/admission-table";

export const plansAdmission = {} as const satisfies AdmissionTable;

/** Services the plans routes call. `plans-runtime.ts` supplies the production instances. */
export type PlansRouteDeps = Record<never, never>;

export function createPlansRoutes(_deps: PlansRouteDeps) {
  return createRouteApp(plansAdmission);
}

export type PlansRoutes = ReturnType<typeof createPlansRoutes>;
