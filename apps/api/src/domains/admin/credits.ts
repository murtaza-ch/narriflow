import { createRouteApp } from "../../http/admission";
import type { AdmissionTable } from "../platform/admission-table";

export const creditsAdmission = {} as const satisfies AdmissionTable;

/** Services the credits routes call. `credits-runtime.ts` supplies the production instances. */
export type CreditsRouteDeps = Record<never, never>;

export function createCreditsRoutes(_deps: CreditsRouteDeps) {
  return createRouteApp(creditsAdmission);
}

export type CreditsRoutes = ReturnType<typeof createCreditsRoutes>;
