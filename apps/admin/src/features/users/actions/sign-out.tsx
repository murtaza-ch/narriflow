import { revokeAdminUserSessions } from "@narriflow/api-client/admin/users";
import type { AdminUserDetail } from "@narriflow/validators/admin/users";
import { ActionDialog } from "../../../components/action-dialog";
import type { Opening } from "../../../components/billing/dialog-props";
import { useWrite } from "../../../lib/use-write";
import { recipientOf } from "./recipient";

export function SignOutDialog({ user, ...opening }: Opening & { user: AdminUserDetail }) {
  const write = useWrite();
  return (
    <ActionDialog
      {...opening}
      permission="sessions.revoke"
      recipient={recipientOf(user)}
      title="Sign out everywhere"
      confirmLabel="Sign out everywhere"
      successMessage="Signed out everywhere"
      consequences={["Every live session of this account ends.", "They can sign in again unless the account is suspended."]}
      onSubmit={({ reason, idempotencyKey }) => revokeAdminUserSessions(write(idempotencyKey), user.id, { reason })}
    />
  );
}
