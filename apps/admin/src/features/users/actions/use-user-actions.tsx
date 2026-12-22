import { adminUserSessionsOptions } from "@narriflow/api-client/admin/users";
import type { AdminUserDetail } from "@narriflow/validators/admin/users";
import { useQuery } from "@tanstack/react-query";
import { Ban, LogOut, RotateCcw, UserCheck } from "lucide-react";
import type { MenuActionGroup } from "../../../components/actions-menu";
import type { AttentionItem } from "../../../components/attention-list";
import { useMenuDialogs } from "../../../components/menu-dialogs";
import { formatDay } from "../../../lib/format";
import { useAdminApi } from "../../../lib/use-admin-api";
import { SignOutDialog } from "./sign-out";
import { SuspendDialog, UnsuspendDialog } from "./suspension";

type Choice = "sign_out" | "suspend" | "retry" | "unsuspend";

/** Everything that can be done to one account, and what about it needs a person. */
export function useUserActions(user: AdminUserDetail) {
  const { transport, scope } = useAdminApi();
  const sessions = useQuery(adminUserSessionsOptions(transport, scope, user.id));
  const { choose, dialogs } = useMenuDialogs<Choice>((choice) => choice);

  const suspended = user.suspendedAt !== null;
  const noSessions = sessions.data?.available === true && sessions.data.sessions.length === 0;
  // Narriflow already refuses them. This is only whether Clerk ended their sessions too.
  const banUnconfirmed =
    suspended && !user.deletedAt && sessions.data ? !(sessions.data.available && sessions.data.banned) : false;

  const groups: MenuActionGroup[] = [
    {
      label: "Security",
      actions: [
        {
          key: "sign_out",
          label: "Sign out everywhere",
          icon: LogOut,
          permission: "sessions.revoke",
          blocked: noSessions ? "They have no live sessions." : undefined,
          onSelect: () => choose("sign_out"),
        },
      ],
    },
  ];
  if (!user.deletedAt) {
    if (suspended) {
      groups.push({
        label: "Access",
        actions: [
          { key: "unsuspend", label: "Unsuspend user", icon: UserCheck, permission: "user.suspend", onSelect: () => choose("unsuspend") },
        ],
      });
      if (banUnconfirmed) {
        groups.push({
          label: "Suspension",
          danger: true,
          actions: [
            { key: "retry", label: "Retry the sign-in ban", icon: RotateCcw, permission: "user.suspend", onSelect: () => choose("retry") },
          ],
        });
      }
    } else {
      groups.push({
        label: "Danger",
        danger: true,
        actions: [
          {
            key: "suspend",
            label: "Suspend user",
            icon: Ban,
            permission: "user.suspend",
            blocked: user.staffRole ? "This person is staff. Remove their staff role before suspending them." : undefined,
            onSelect: () => choose("suspend"),
          },
        ],
      });
    }
  }

  const attention: AttentionItem[] = [];
  if (user.suspendedAt) {
    attention.push({
      id: "suspended",
      severity: "critical",
      summary: `Suspended ${formatDay(new Date(user.suspendedAt))}${user.suspensionReason ? `: ${user.suspensionReason}` : ""}`,
      since: user.suspendedAt,
    });
  }
  if (banUnconfirmed) {
    attention.push({
      id: "ban",
      severity: "warning",
      summary: "Narriflow refuses this person, but Clerk does not show them as banned. Retry the sign-in ban under Actions.",
    });
  }
  if (user.deletedAt) {
    attention.push({ id: "deleted", severity: "warning", summary: `Deleted ${formatDay(new Date(user.deletedAt))}` });
  }

  return {
    groups,
    attention,
    dialogs: dialogs.map(({ key, choice, opening }) =>
      choice === "sign_out" ? (
        <SignOutDialog key={key} user={user} {...opening} />
      ) : choice === "unsuspend" ? (
        <UnsuspendDialog key={key} user={user} {...opening} />
      ) : (
        <SuspendDialog
          key={key}
          user={user}
          title={choice === "retry" ? "Retry the sign-in ban" : "Suspend user"}
          {...opening}
        />
      ),
    ),
  };
}
