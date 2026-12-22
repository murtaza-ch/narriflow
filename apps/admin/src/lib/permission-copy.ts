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
