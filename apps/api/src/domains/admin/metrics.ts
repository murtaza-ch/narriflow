import { createRouteApp } from "../../http/admission";
import type { AdmissionTable } from "../platform/admission-table";

export const metricsAdmission = {} as const satisfies AdmissionTable;

/** Services the metrics routes call. `metrics-runtime.ts` supplies the production instances. */
export type MetricsRouteDeps = Record<never, never>;

export function createMetricsRoutes(_deps: MetricsRouteDeps) {
  return createRouteApp(metricsAdmission);
}

export type MetricsRoutes = ReturnType<typeof createMetricsRoutes>;
