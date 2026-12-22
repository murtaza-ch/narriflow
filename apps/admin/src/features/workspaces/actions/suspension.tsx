import { Stack, Text } from "@chakra-ui/react";
import { suspendAdminWorkspace, unsuspendAdminWorkspace } from "@narriflow/api-client/admin/suspensions";
import { Button } from "@narriflow/ui/components/button";
import type { AdminWorkspaceDetail } from "@narriflow/validators/admin/workspaces";
import { ActionDialog } from "../../../components/action-dialog";
import { Panel } from "../../../components/panel";
import { RelativeTime } from "../../../components/relative-time";
import { useWrite } from "../../../lib/use-write";

const SUSPEND_CONSEQUENCES = [
  "Nothing new can start. Running jobs end, and credits held for unfinished work are returned.",
  "A post that comes due while suspended is not published and shows as failed. Later posts go out after you unsuspend.",
  "Autopilot rules that come due pause until a member resumes them. Zoom recordings are skipped.",
  "Nobody can open, download or publish. API keys, MCP, invites, review links, share links and billing stop working.",
  "Stripe keeps billing. The subscription is not cancelled, paused or refunded.",
  "Members can still sign in and use their other Workspaces.",
  "Projects still expire on their plan's schedule. Media links already handed out work until they expire.",
];

const UNSUSPEND_CONSEQUENCES = [
  "The status comes from the current plan and members, so it can come back restricted.",
  "Work that ended while suspended does not restart. Posts not yet due go out as scheduled.",
];

/** Suspend or unsuspend one Workspace. */
export function SuspensionActions({ workspace }: { workspace: AdminWorkspaceDetail }) {
  const write = useWrite();
  if (workspace.status === "closed") return null;
  const suspended = workspace.suspendedAt !== null;
  const pending = workspace.status === "pending_payment";

  return (
    <Panel title="Danger zone">
      <Stack gap="3" align="flex-start" fontSize="13px">
        {suspended ? (
          <Text color="fg.muted">
            Suspended <RelativeTime value={workspace.suspendedAt} />
            {workspace.suspensionReason ? `: ${workspace.suspensionReason}` : null}
          </Text>
        ) : null}
        {pending ? <Text color="fg.muted">A Workspace waiting for payment cannot do anything yet.</Text> : null}
        {suspended ? (
          <ActionDialog
            key="unsuspend"
            permission="workspace.suspend"
            trigger={
              <Button size="sm" variant="outline">
                Unsuspend workspace
              </Button>
            }
            title="Unsuspend workspace"
            consequences={UNSUSPEND_CONSEQUENCES}
            confirmLabel="Unsuspend workspace"
            successMessage="Workspace unsuspended"
            confirmText={workspace.name}
            onSubmit={({ reason, idempotencyKey }) =>
              unsuspendAdminWorkspace(write(idempotencyKey), workspace.id, { reason })
            }
          />
        ) : (
          <ActionDialog
            key="suspend"
            permission="workspace.suspend"
            trigger={
              <Button size="sm" variant="outline" colorPalette="danger" disabled={pending}>
                Suspend workspace
              </Button>
            }
            title="Suspend workspace"
            description={`Stop all use of ${workspace.name} until staff unsuspend it.`}
            consequences={SUSPEND_CONSEQUENCES}
            confirmLabel="Suspend workspace"
            successMessage="Workspace suspended"
            destructive
            confirmText={workspace.name}
            onSubmit={({ reason, idempotencyKey }) =>
              suspendAdminWorkspace(write(idempotencyKey), workspace.id, { reason })
            }
          />
        )}
      </Stack>
    </Panel>
  );
}
