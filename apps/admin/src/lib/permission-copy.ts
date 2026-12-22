import {
  STAFF_ROLE_LABELS,
  STAFF_ROLES,
  staffCan,
  type StaffPermission,
} from "@narriflow/validators/admin/permissions";

/** Why a control is off: the lowest role that has the permission. */
export function permissionRequirement(permission: StaffPermission): string {
  const lowest = STAFF_ROLES.find((role) => staffCan(role, permission));
  return lowest
    ? `Needs the ${STAFF_ROLE_LABELS[lowest]} role.`
    : "Your role cannot do this.";
}

/** Each permission in plain words, for the role matrix. A new permission fails to compile until it has one. */
export const PERMISSION_LABELS: Record<StaffPermission, string> = {
  "platform.read": "See every page",
  "notes.write": "Write notes and tags",
  "support_session.start": "Start support sessions",
  "sessions.revoke": "Sign users out",
  "usage.refund": "Refund project credits",
  "jobs.retry": "Retry and recheck jobs",
  "billing.reconcile": "Sync billing with Stripe",
  "credits.grant": "Grant and revoke credits",
  "limits.override": "Override workspace limits",
  "plan.comp": "Give free plans",
  "workspace.suspend": "Suspend workspaces",
  "user.suspend": "Suspend users",
  "subscription.manage": "Change subscriptions",
  "payment.refund": "Refund payments",
  "coupons.manage": "Manage coupons",
  "announcements.manage": "Publish announcements",
  "flags.manage": "Change feature flags",
  "staff.manage": "Add staff and change their access",
};
