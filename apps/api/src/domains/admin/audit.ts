import { createRouteApp } from "../../http/admission";
import type { AdmissionTable } from "../platform/admission-table";

export const auditAdmission = {} as const satisfies AdmissionTable;

/** Services the audit routes call. `audit-runtime.ts` supplies the production instances. */
export type AuditRouteDeps = Record<never, never>;

export function createAuditRoutes(_deps: AuditRouteDeps) {
  return createRouteApp(auditAdmission);
}

export type AuditRoutes = ReturnType<typeof createAuditRoutes>;
