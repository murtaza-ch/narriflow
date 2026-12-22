import type { adminAudit } from "@narriflow/services/admin/audit";
import { adminAuditListQuery } from "@narriflow/validators/admin/audit";
import { createRouteApp } from "../../http/admission";
import { validate } from "../../http/route";
import type { AdmissionTable } from "../platform/admission-table";
import { uuidParams } from "../platform/params";
import { found } from "./found";

const read = { kind: "staff", permission: "platform.read" } as const;

export const auditAdmission = {
  "GET /admin/audit": read,
  "GET /admin/audit/facets": read,
  "GET /admin/audit/:id": read,
} as const satisfies AdmissionTable;

/** Services the audit routes call. `audit-runtime.ts` supplies the production instances. */
export interface AuditRouteDeps {
  audit: typeof adminAudit;
}

export function createAuditRoutes({ audit }: AuditRouteDeps) {
  return createRouteApp(auditAdmission)
    .get("/admin/audit", validate("query", adminAuditListQuery), async (c) =>
      c.json(await audit.list(c.req.valid("query"))),
    )
    .get("/admin/audit/facets", async (c) => c.json(await audit.facets()))
    .get("/admin/audit/:id", uuidParams("id"), async (c) =>
      c.json(found(await audit.read(c.req.valid("param").id))),
    );
}

export type AuditRoutes = ReturnType<typeof createAuditRoutes>;
