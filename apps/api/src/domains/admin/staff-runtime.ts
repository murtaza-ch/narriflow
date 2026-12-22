import { adminActions } from "@narriflow/services/admin/admin-action-runtime";
import { adminStaff } from "@narriflow/services/admin/staff";
import type { ApiConfig } from "../../config";
import type { StaffRouteDeps } from "./staff";

export function createStaffRouteDeps(config: ApiConfig): StaffRouteDeps {
  return { staff: adminStaff, actions: adminActions, allowlist: config.staffAllowlist };
}
