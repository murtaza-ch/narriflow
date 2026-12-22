import type { AdminWorkspaceDetail } from "@narriflow/validators/admin/workspaces";
import { tierName } from "../../../components/workspace-status";

/** Who a change to a Workspace is about. */
export const recipientOf = (workspace: AdminWorkspaceDetail) => ({
  name: workspace.name,
  detail: workspace.owner.email ?? workspace.owner.name ?? undefined,
  plan: tierName(workspace.tier),
});
