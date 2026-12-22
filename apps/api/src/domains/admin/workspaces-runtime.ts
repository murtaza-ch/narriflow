import { adminWorkspaces } from "@narriflow/services/admin/workspaces";
import type { ApiConfig } from "../../config";
import type { WorkspacesRouteDeps } from "./workspaces";

export function createWorkspacesRouteDeps(_config: ApiConfig): WorkspacesRouteDeps {
  return { workspaces: adminWorkspaces };
}
