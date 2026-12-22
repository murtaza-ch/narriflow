import { Stack, Text } from "@chakra-ui/react";
import { suspendAdminUser, unsuspendAdminUser } from "@narriflow/api-client/admin/suspensions";
import { adminUserWorkspacesOptions } from "@narriflow/api-client/admin/users";
import { Checkbox } from "@narriflow/ui/components/checkbox";
import { Bone } from "@narriflow/ui/components/page-loading";
import { toaster } from "@narriflow/ui/components/toaster";
import { type AdminUserDetail, adminUserWorkspacesQuery } from "@narriflow/validators/admin/users";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ActionDialog } from "../../../components/action-dialog";
import type { Opening } from "../../../components/billing/dialog-props";
import { ErrorState } from "../../../components/error-state";
import { useAdminApi } from "../../../lib/use-admin-api";
import { useWrite } from "../../../lib/use-write";
import { recipientOf } from "./recipient";

const SUSPEND_CONSEQUENCES = [
  "They are signed out everywhere and cannot sign in.",
  "API keys they created and assistants connected as them are refused.",
  "Work already accepted in shared Workspaces continues, including their scheduled posts. Autopilot rules they created pause when next due, and automatic finishing of their projects stops.",
  "Stripe keeps billing. No subscription is cancelled, paused or refunded.",
  "Media links already handed out work until they expire.",
];

const RETRY_CONSEQUENCES = ["They are signed out everywhere and cannot sign in.", "Their Workspaces stay as they are."];

const UNSUSPEND_CONSEQUENCES = [
  "They can sign in again.",
  "Workspaces suspended with them stay suspended. Unsuspend each one from its own page.",
];

export function UnsuspendDialog({ user, ...opening }: Opening & { user: AdminUserDetail }) {
  const write = useWrite();
  return (
    <ActionDialog
      {...opening}
      permission="user.suspend"
      recipient={recipientOf(user)}
      title="Unsuspend user"
      consequences={UNSUSPEND_CONSEQUENCES}
      confirmLabel="Unsuspend user"
      successMessage="User unsuspended"
      confirmText={user.email ?? user.id}
      onSubmit={({ reason, idempotencyKey }) => unsuspendAdminUser(write(idempotencyKey), user.id, { reason })}
    />
  );
}

/** The Workspaces a suspension can take with the account: owned, and active or restricted. */
const OWNED = adminUserWorkspacesQuery.parse({ role: "owner", status: "active,restricted" });

/** `retry` sends the sign-in ban again after Clerk did not confirm it, and leaves their Workspaces as they are. */
export function SuspendDialog({ user, retry = false, ...opening }: Opening & { user: AdminUserDetail; retry?: boolean }) {
  const title = retry ? "Retry the sign-in ban" : "Suspend user";
  const write = useWrite();
  const [includeOwned, setIncludeOwned] = useState(true);
  const { transport, scope } = useAdminApi();
  const result = useQuery({ ...adminUserWorkspacesOptions(transport, scope, user.id, OWNED), enabled: !retry });
  const owned = result.data?.items ?? [];

  return (
    <ActionDialog
      {...opening}
      permission="user.suspend"
      recipient={recipientOf(user)}
      title={title}
      consequences={retry ? RETRY_CONSEQUENCES : SUSPEND_CONSEQUENCES}
      confirmLabel={title}
      successMessage={retry ? "Sign-in ban sent" : "User suspended"}
      destructive
      confirmText={user.email ?? user.id}
      // Not before it is known whether there is anything to take with the account.
      ready={retry || result.data !== undefined}
      onOpen={() => setIncludeOwned(true)}
      onSubmit={async ({ reason, idempotencyKey }) => {
        const result = await suspendAdminUser(write(idempotencyKey), user.id, {
          reason,
          includeOwnedWorkspaces: !retry && includeOwned && owned.length > 0,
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
      {retry ? null : result.data === undefined ? (
        result.error ? (
          <ErrorState error={result.error} onRetry={() => void result.refetch()} />
        ) : (
          <Bone h="10" w="full" />
        )
      ) : owned.length > 0 ? (
        <Stack gap="1.5">
          <Checkbox checked={includeOwned} onCheckedChange={setIncludeOwned}>
            Also suspend the Workspaces they own
          </Checkbox>
          <Stack as="ul" gap="0.5" ps="6" color="fg.muted" fontSize="13px">
            {owned.map((workspace) => (
              <li key={workspace.id}>{workspace.name}</li>
            ))}
            {result.data.nextCursor ? <li>and more</li> : null}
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
