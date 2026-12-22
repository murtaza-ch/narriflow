import { Button } from "@narriflow/ui/components/button";
import type { AdminWorkspaceDetail } from "@narriflow/validators/admin/workspaces";
import { GrantCreditsAction } from "../../../components/credits/grant-actions";
import { SetLimitOverrideAction } from "../../../components/credits/override-actions";

/** The credits actions of one Workspace, in its header. */
export function CreditsActions({ workspace }: { workspace: AdminWorkspaceDetail }) {
  if (workspace.status === "closed") return null;
  return (
    <>
      <GrantCreditsAction
        workspaceId={workspace.id}
        limit={workspace.credits.limit}
        trigger={<Button size="sm">Grant credits</Button>}
      />
      <SetLimitOverrideAction
        workspaceId={workspace.id}
        tier={workspace.tier}
        trigger={
          <Button size="sm" variant="outline">
            Add limit override
          </Button>
        }
      />
    </>
  );
}
