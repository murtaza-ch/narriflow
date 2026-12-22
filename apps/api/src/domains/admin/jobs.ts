import { createRouteApp } from "../../http/admission";
import type { AdmissionTable } from "../platform/admission-table";

export const jobsAdmission = {} as const satisfies AdmissionTable;

/** Services the jobs routes call. `jobs-runtime.ts` supplies the production instances. */
export type JobsRouteDeps = Record<never, never>;

export function createJobsRoutes(_deps: JobsRouteDeps) {
  return createRouteApp(jobsAdmission);
}

export type JobsRoutes = ReturnType<typeof createJobsRoutes>;
