import { createRouteApp } from "../../http/admission";
import type { AdmissionTable } from "../platform/admission-table";

export const flagsAdmission = {} as const satisfies AdmissionTable;

/** Services the flags routes call. `flags-runtime.ts` supplies the production instances. */
export type FlagsRouteDeps = Record<never, never>;

export function createFlagsRoutes(_deps: FlagsRouteDeps) {
  return createRouteApp(flagsAdmission);
}

export type FlagsRoutes = ReturnType<typeof createFlagsRoutes>;
