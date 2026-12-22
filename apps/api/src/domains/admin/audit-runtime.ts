import { adminAudit } from "@narriflow/services/admin/audit";
import type { ApiConfig } from "../../config";
import type { AuditRouteDeps } from "./audit";

export function createAuditRouteDeps(_config: ApiConfig): AuditRouteDeps {
  return { audit: adminAudit };
}
