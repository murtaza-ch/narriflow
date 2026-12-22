import { z } from "zod";

/** Ordered from least to most access. Each role includes the ones before it. */
export const STAFF_ROLES = ["viewer", "support", "admin", "owner"] as const;

export const staffRoleSchema = z.enum(STAFF_ROLES);

export type StaffRole = z.infer<typeof staffRoleSchema>;

const VIEWER_PERMISSIONS = ["platform.read"] as const;

const SUPPORT_PERMISSIONS = [
  "notes.write",
  "support_session.start",
  "sessions.revoke",
  "usage.refund",
  "jobs.retry",
  "billing.reconcile",
] as const;

const ADMIN_PERMISSIONS = [
  "credits.grant",
  "limits.override",
  "plan.comp",
  "workspace.suspend",
  "user.suspend",
  "subscription.manage",
  "payment.refund",
  "coupons.manage",
  "announcements.manage",
  "flags.manage",
] as const;

const OWNER_PERMISSIONS = ["staff.manage"] as const;

export const STAFF_PERMISSIONS = [
  ...VIEWER_PERMISSIONS,
  ...SUPPORT_PERMISSIONS,
  ...ADMIN_PERMISSIONS,
  ...OWNER_PERMISSIONS,
] as const;

export const staffPermissionSchema = z.enum(STAFF_PERMISSIONS);

export type StaffPermission = z.infer<typeof staffPermissionSchema>;

const viewer: readonly StaffPermission[] = VIEWER_PERMISSIONS;
const support: readonly StaffPermission[] = [...viewer, ...SUPPORT_PERMISSIONS];
const admin: readonly StaffPermission[] = [...support, ...ADMIN_PERMISSIONS];
const owner: readonly StaffPermission[] = [...admin, ...OWNER_PERMISSIONS];

export const STAFF_ROLE_PERMISSIONS: Readonly<
  Record<StaffRole, ReadonlySet<StaffPermission>>
> = {
  viewer: new Set(viewer),
  support: new Set(support),
  admin: new Set(admin),
  owner: new Set(owner),
};

/** A missing or unknown role can do nothing. */
export function staffCan(
  role: StaffRole | null | undefined,
  permission: StaffPermission,
): boolean {
  if (!role || !Object.hasOwn(STAFF_ROLE_PERMISSIONS, role)) return false;
  return STAFF_ROLE_PERMISSIONS[role].has(permission);
}

export const STAFF_ROLE_LABELS: Readonly<Record<StaffRole, string>> = {
  viewer: "Viewer",
  support: "Support",
  admin: "Admin",
  owner: "Owner",
};

export const STAFF_ROLE_DESCRIPTIONS: Readonly<Record<StaffRole, string>> = {
  viewer: "Can read every page.",
  support: "Can help customers: notes, support sessions, retries and project credit refunds.",
  admin: "Can change accounts, billing, coupons, announcements and flags.",
  owner: "Can do everything, including managing staff.",
};
