import { createRouteApp } from "../../http/admission";
import type { AdmissionTable } from "../platform/admission-table";

export const suspensionsAdmission = {} as const satisfies AdmissionTable;

/** Services the suspensions routes call. `suspensions-runtime.ts` supplies the production instances. */
export type SuspensionsRouteDeps = Record<never, never>;

export function createSuspensionsRoutes(_deps: SuspensionsRouteDeps) {
  return createRouteApp(suspensionsAdmission);
}

export type SuspensionsRoutes = ReturnType<typeof createSuspensionsRoutes>;
