import { adminActions } from "@narriflow/services/admin/admin-action-runtime";
import { adminFlags } from "@narriflow/services/admin/flags";
import type { ApiConfig } from "../../config";
import type { FlagsRouteDeps } from "./flags";

export function createFlagsRouteDeps(_config: ApiConfig): FlagsRouteDeps {
  return { flags: adminFlags, actions: adminActions };
}
