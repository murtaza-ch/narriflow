import type { AdminSession } from "@narriflow/validators/admin/session";
import { getStaff } from "../../http/admin";
import { createRouteApp } from "../../http/admission";
import type { AdmissionTable } from "../platform/admission-table";

export const sessionAdmission = {
  "GET /admin/session": { kind: "staff", permission: "platform.read" },
} as const satisfies AdmissionTable;

export interface SessionRouteDeps {
  environment: AdminSession["environment"];
}

/** Who is signed in to the dashboard. The dashboard's gate: 403 here means "not staff". */
export function createSessionRoutes(deps: SessionRouteDeps) {
  return createRouteApp(sessionAdmission).get("/admin/session", (c) => {
    const { userId, email, name, imageUrl, role } = getStaff(c);
    return c.json({
      staff: { userId, email, name, imageUrl, role },
      environment: deps.environment,
    } satisfies AdminSession);
  });
}

export type SessionRoutes = ReturnType<typeof createSessionRoutes>;
