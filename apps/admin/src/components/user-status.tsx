import type { AdminUserStatus } from "@narriflow/validators/admin/users";
import { type Tone, ToneBadge } from "./tone-badge";

export const USER_STATUS: Record<AdminUserStatus, { tone: Tone; label: string }> = {
  active: { tone: "success", label: "Active" },
  suspended: { tone: "danger", label: "Suspended" },
  deleted: { tone: "neutral", label: "Deleted" },
};

export function UserStatusBadge({ status }: { status: AdminUserStatus }) {
  const { tone, label } = USER_STATUS[status];
  return <ToneBadge tone={tone}>{label}</ToneBadge>;
}
