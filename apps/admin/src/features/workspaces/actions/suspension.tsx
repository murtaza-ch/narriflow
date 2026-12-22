import { suspendAdminWorkspace, unsuspendAdminWorkspace } from "@narriflow/api-client/admin/suspensions";
import type { AdminWorkspaceDetail } from "@narriflow/validators/admin/workspaces";
import { ActionDialog } from "../../../components/action-dialog";
import type { Opening } from "../../../components/billing/dialog-props";
import { useWrite } from "../../../lib/use-write";
import { recipientOf } from "./recipient";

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

export function SuspensionDialog({
  workspace,
  suspended,
  ...opening
}: Opening & { workspace: AdminWorkspaceDetail; suspended: boolean }) {
  const write = useWrite();
  return suspended ? (
    <ActionDialog
      {...opening}
      permission="workspace.suspend"
      recipient={recipientOf(workspace)}
      title="Unsuspend workspace"
      consequences={UNSUSPEND_CONSEQUENCES}
      confirmLabel="Unsuspend workspace"
      successMessage="Workspace unsuspended"
      confirmText={workspace.name}
      onSubmit={({ reason, idempotencyKey }) => unsuspendAdminWorkspace(write(idempotencyKey), workspace.id, { reason })}
    />
  ) : (
    <ActionDialog
      {...opening}
      permission="workspace.suspend"
      recipient={recipientOf(workspace)}
      title="Suspend workspace"
      description={`Stop all use of ${workspace.name} until staff unsuspend it.`}
      consequences={SUSPEND_CONSEQUENCES}
      confirmLabel="Suspend workspace"
      successMessage="Workspace suspended"
      destructive
      confirmText={workspace.name}
      onSubmit={({ reason, idempotencyKey }) => suspendAdminWorkspace(write(idempotencyKey), workspace.id, { reason })}
    />
  );
}
