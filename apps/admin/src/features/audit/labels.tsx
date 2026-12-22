import type { AdminAuditListRow, AdminTargetType } from "@narriflow/validators/admin/audit";
import { UUID_PATTERN } from "@narriflow/validators/identifiers";
import type { LinkProps } from "@tanstack/react-router";
import { StatusText, ToneBadge } from "../../components/tone-badge";
import { OUTCOMES, type Outcome, outcomeOf } from "../../lib/audit-outcome";
import { recordLink } from "../../lib/open-record";

/** "14:05:09": the log is read to the second. */
export const clockTime = (date: Date) => date.toISOString().slice(11, 19);

export function outcome(event: Pick<AdminAuditListRow, "status" | "startedAt">): Outcome {
  return outcomeOf(event, Date.now());
}

/** Done is quiet; anything else stands out. */
export function OutcomeMark({ event }: { event: Pick<AdminAuditListRow, "status" | "startedAt"> }) {
  const kind = outcome(event);
  if (kind === "succeeded") return <StatusText>Done</StatusText>;
  return <ToneBadge tone={OUTCOMES[kind].tone}>{OUTCOMES[kind].label}</ToneBadge>;
}

export const TARGET_LABELS: Record<AdminTargetType, string> = {
  workspace: "Workspace",
  user: "User",
  subscription: "Subscription",
  payment: "Payment",
  coupon: "Coupon",
  job: "Job",
  announcement: "Announcement",
  feature_flag: "Flag",
  staff: "Staff member",
  support_session: "Support session",
};


export const shortId = (id: string) => (UUID_PATTERN.test(id) ? id.slice(0, 8) : id);

type Targeted = Pick<AdminAuditListRow, "targetType" | "targetId" | "targetName" | "workspaceId" | "workspaceName">;

/** The record's name: its own, or the workspace's that a subscription, payment or job belongs to. */
export function targetName({ targetType, targetId, targetName, workspaceId, workspaceName }: Targeted): string | null {
  if (targetType === "feature_flag") return targetId;
  if (targetName || targetType === "user" || targetType === "staff" || targetType === "announcement" || targetType === "coupon") {
    return targetName;
  }
  return workspaceName ?? (workspaceId ? shortId(workspaceId) : null);
}

/** Where the target is shown; payments, jobs and the like are shown on their workspace. */
export function targetPage({ targetType, targetId, workspaceId }: Targeted): LinkProps | null {
  // A creation that failed has no ID yet.
  if (targetId === "new") return null;
  if (targetType === "announcement") return recordLink("/announcements", targetId);
  if (targetType === "feature_flag") return recordLink("/flags", targetId);
  if (targetType === "coupon") return { to: "/coupons" };
  if (UUID_PATTERN.test(targetId) && (targetType === "user" || targetType === "staff")) {
    return { to: "/users/$id", params: { id: targetId } };
  }
  if (UUID_PATTERN.test(targetId) && targetType === "workspace") return { to: "/workspaces/$id", params: { id: targetId } };
  return workspaceId ? { to: "/workspaces/$id", params: { id: workspaceId } } : null;
}

/** The second line under a target's name, or the whole cell when it has no name. */
export function targetKind(event: Targeted): string {
  if (event.targetId === "new") return `${TARGET_LABELS[event.targetType]}, not created`;
  return TARGET_LABELS[event.targetType];
}
