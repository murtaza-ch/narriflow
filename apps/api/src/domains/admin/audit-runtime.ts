import { adminAudit } from "@narriflow/services/admin/audit";
import type { ApiConfig } from "../../config";
import { type AuditRouteDeps, declaredAuditActions } from "./audit";
// `index` imports this module too: read the table only inside a request.
import { adminAdmission } from "./index";

export function createAuditRouteDeps(config: ApiConfig): AuditRouteDeps {
  return {
    audit: {
      ...adminAudit,
      facets: () => adminAudit.facets(declaredAuditActions(adminAdmission), config.staffAllowlist),
    },
  };
}
