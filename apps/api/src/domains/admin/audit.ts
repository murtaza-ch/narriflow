import type { adminAudit } from "@narriflow/services/admin/audit";
import { type AdminAuditFacets, adminAuditListQuery } from "@narriflow/validators/admin/audit";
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

/** Every action a route in `table` writes to the audit log. */
export function declaredAuditActions(table: AdmissionTable): string[] {
  const actions = Object.values(table).flatMap((entry) =>
    "kind" in entry && entry.kind === "staff" && entry.audit ? [entry.audit] : [],
  );
  return [...new Set(actions)].sort();
}

/** Services the audit routes call. `audit-runtime.ts` supplies the production instances. */
export interface AuditRouteDeps {
  audit: Pick<typeof adminAudit, "list" | "read"> & { facets(): Promise<AdminAuditFacets> };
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
