import { Stack, Text } from "@chakra-ui/react";
import { suspendAdminUser, unsuspendAdminUser } from "@narriflow/api-client/admin/suspensions";
import { adminUserSessionsOptions } from "@narriflow/api-client/admin/users";
import { Button } from "@narriflow/ui/components/button";
import { Checkbox } from "@narriflow/ui/components/checkbox";
import { toaster } from "@narriflow/ui/components/toaster";
import type { AdminUserDetail } from "@narriflow/validators/admin/users";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ActionDialog, type ActionDialogProps } from "../../../components/action-dialog";
import { Panel } from "../../../components/panel";
import { useAdminApi } from "../../../lib/use-admin-api";
import { useWrite } from "../../../lib/use-write";
import { useUser } from "../use-user";

const SUSPEND_CONSEQUENCES = [
  "They are signed out everywhere and cannot sign in.",
  "API keys they created and assistants connected as them are refused.",
  "Work already accepted in shared Workspaces continues, including their scheduled posts. Autopilot rules they created pause when next due, and automatic finishing of their projects stops.",
  "Stripe keeps billing. No subscription is cancelled, paused or refunded.",
  "Media links already handed out work until they expire.",
];

const UNSUSPEND_CONSEQUENCES = [
  "They can sign in again.",
  "Workspaces suspended with them stay suspended. Unsuspend each one from its own page.",
];

/** Suspend or unsuspend one user. */
export function SuspensionActions({ userId }: { userId: string }) {
  const user = useUser(userId).data;
  if (!user || user.deletedAt) return null;
  return (
    <Panel title="Danger zone">
      <Stack gap="3" align="flex-start" fontSize="13px">
        {user.suspendedAt ? <Suspended user={user} /> : <Active user={user} />}
      </Stack>
    </Panel>
  );
}

function Active({ user }: { user: AdminUserDetail }) {
  if (user.staffRole) {
    return <Text color="fg.muted">This person is staff. Remove their staff role before suspending them.</Text>;
  }
  return (
    <SuspendDialog
      user={user}
      title="Suspend user"
      trigger={
        <Button size="sm" variant="outline" colorPalette="danger">
          Suspend user
        </Button>
      }
    />
  );
}

function Suspended({ user }: { user: AdminUserDetail }) {
  const { transport, scope } = useAdminApi();
  const write = useWrite();
  const sessions = useQuery(adminUserSessionsOptions(transport, scope, user.id));
  // Narriflow already refuses them. This is only whether Clerk ended their sessions too.
  const banUnconfirmed = sessions.data ? !(sessions.data.available && sessions.data.banned) : false;

  return (
    <>
      {banUnconfirmed ? (
        <>
          <Text color="fg.muted">Narriflow refuses this person, but Clerk does not show them as banned.</Text>
          <SuspendDialog
            user={user}
            title="Retry the sign-in ban"
            trigger={
              <Button size="sm" variant="outline" colorPalette="danger">
                Retry the sign-in ban
              </Button>
            }
          />
        </>
      ) : null}
      <ActionDialog
        permission="user.suspend"
        trigger={
          <Button size="sm" variant="outline">
            Unsuspend user
          </Button>
        }
        title="Unsuspend user"
        consequences={UNSUSPEND_CONSEQUENCES}
        confirmLabel="Unsuspend user"
        successMessage="User unsuspended"
        confirmText={user.email ?? user.id}
        onSubmit={({ reason, idempotencyKey }) => unsuspendAdminUser(write(idempotencyKey), user.id, { reason })}
      />
    </>
  );
}

function SuspendDialog({
  user,
  title,
  trigger,
}: {
  user: AdminUserDetail;
  title: string;
  trigger: ActionDialogProps["trigger"];
}) {
  const write = useWrite();
  const [includeOwned, setIncludeOwned] = useState(true);
  const owned = user.workspaces.filter(
    (workspace) => workspace.role === "owner" && (workspace.status === "active" || workspace.status === "restricted"),
  );

  return (
    <ActionDialog
      permission="user.suspend"
      trigger={trigger}
      title={title}
      consequences={SUSPEND_CONSEQUENCES}
      confirmLabel={title}
      successMessage="User suspended"
      destructive
      confirmText={user.email ?? user.id}
      onOpen={() => setIncludeOwned(true)}
      onSubmit={async ({ reason, idempotencyKey }) => {
        const result = await suspendAdminUser(write(idempotencyKey), user.id, {
          reason,
          includeOwnedWorkspaces: includeOwned && owned.length > 0,
        });
        if (!result.signInBlocked) {
          toaster.create({
            type: "warning",
            title: "Clerk did not confirm the ban",
            description: "Narriflow refuses them already. Retry the sign-in ban to end their sessions.",
          });
        }
      }}
    >
      {owned.length > 0 ? (
        <Stack gap="1.5">
          <Checkbox checked={includeOwned} onCheckedChange={setIncludeOwned}>
            Also suspend the Workspaces they own
          </Checkbox>
          <Stack as="ul" gap="0.5" ps="6" color="fg.muted" fontSize="13px">
            {owned.map((workspace) => (
              <li key={workspace.id}>{workspace.name}</li>
            ))}
          </Stack>
          {includeOwned ? (
            <Text color="fg.muted" fontSize="12px">
              Nothing new starts there, running jobs end, unused credits are returned, and posts due while suspended
              are not published. Their members lose access too.
            </Text>
          ) : null}
        </Stack>
      ) : null}
    </ActionDialog>
  );
}
