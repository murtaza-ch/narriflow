import { createRouteApp } from "../../http/admission";
import type { AdmissionTable } from "../platform/admission-table";

export const staffAdmission = {} as const satisfies AdmissionTable;

/** Services the staff routes call. `staff-runtime.ts` supplies the production instances. */
export type StaffRouteDeps = Record<never, never>;

export function createStaffRoutes(_deps: StaffRouteDeps) {
  return createRouteApp(staffAdmission);
}

export type StaffRoutes = ReturnType<typeof createStaffRoutes>;
