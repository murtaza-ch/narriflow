import { createRouteApp } from "../../http/admission";
import type { AdmissionTable } from "../platform/admission-table";

export const couponsAdmission = {} as const satisfies AdmissionTable;

/** Services the coupons routes call. `coupons-runtime.ts` supplies the production instances. */
export type CouponsRouteDeps = Record<never, never>;

export function createCouponsRoutes(_deps: CouponsRouteDeps) {
  return createRouteApp(couponsAdmission);
}

export type CouponsRoutes = ReturnType<typeof createCouponsRoutes>;
