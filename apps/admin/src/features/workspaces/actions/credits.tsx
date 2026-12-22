import { Button } from "@narriflow/ui/components/button";
import type { AdminWorkspaceDetail } from "@narriflow/validators/admin/workspaces";
import { GrantCreditsAction } from "../../../components/credits/grant-actions";
import { recipientOf } from "./recipient";

/** The one primary action of a Workspace's header. */
export function GrantCredits({ workspace }: { workspace: AdminWorkspaceDetail }) {
  if (workspace.status === "closed") return null;
  const { limit, used } = workspace.credits;
  return (
    <GrantCreditsAction
      workspaceId={workspace.id}
      limit={limit}
      left={Math.max(0, limit - used)}
      recipient={recipientOf(workspace)}
      trigger={<Button size="sm">Grant credits</Button>}
    />
  );
}
