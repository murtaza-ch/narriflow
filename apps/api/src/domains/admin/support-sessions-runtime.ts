import { adminSupportSessions } from "@narriflow/services/admin/support-sessions";
import type { ApiConfig } from "../../config";
import type { SupportSessionsRouteDeps } from "./support-sessions";

export function createSupportSessionsRouteDeps(_config: ApiConfig): SupportSessionsRouteDeps {
  return { supportSessions: adminSupportSessions };
}
