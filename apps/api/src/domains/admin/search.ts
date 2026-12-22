import { createRouteApp } from "../../http/admission";
import type { AdmissionTable } from "../platform/admission-table";

export const searchAdmission = {} as const satisfies AdmissionTable;

/** Services the search routes call. `search-runtime.ts` supplies the production instances. */
export type SearchRouteDeps = Record<never, never>;

export function createSearchRoutes(_deps: SearchRouteDeps) {
  return createRouteApp(searchAdmission);
}

export type SearchRoutes = ReturnType<typeof createSearchRoutes>;
