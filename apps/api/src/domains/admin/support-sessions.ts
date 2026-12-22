import { createRouteApp } from "../../http/admission";
import type { AdmissionTable } from "../platform/admission-table";

export const supportSessionsAdmission = {} as const satisfies AdmissionTable;

/** Services the support-sessions routes call. `support-sessions-runtime.ts` supplies the production instances. */
export type SupportSessionsRouteDeps = Record<never, never>;

export function createSupportSessionsRoutes(_deps: SupportSessionsRouteDeps) {
  return createRouteApp(supportSessionsAdmission);
}

export type SupportSessionsRoutes = ReturnType<typeof createSupportSessionsRoutes>;
