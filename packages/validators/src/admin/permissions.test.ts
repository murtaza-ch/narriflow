import { describe, expect, test } from "bun:test";
import {
  STAFF_PERMISSIONS,
  STAFF_ROLES,
  staffCan,
  type StaffPermission,
  type StaffRole,
} from "./permissions";

/** The table in the dashboard decision, written as the lowest role that may. */
const LOWEST_ROLE: Record<StaffPermission, StaffRole> = {
  "platform.read": "viewer",
  "notes.write": "support",
  "support_session.start": "support",
  "sessions.revoke": "support",
  "usage.refund": "support",
  "jobs.retry": "support",
  "billing.reconcile": "support",
  "credits.grant": "admin",
  "limits.override": "admin",
  "plan.comp": "admin",
  "workspace.suspend": "admin",
  "user.suspend": "admin",
  "subscription.manage": "admin",
  "payment.refund": "admin",
  "coupons.manage": "admin",
  "announcements.manage": "admin",
  "flags.manage": "admin",
  "staff.manage": "owner",
};

describe("staff permissions", () => {
  test("every permission is allowed from its lowest role up, and no lower", () => {
    for (const permission of STAFF_PERMISSIONS) {
      const lowest = STAFF_ROLES.indexOf(LOWEST_ROLE[permission]);
      for (const [rank, role] of STAFF_ROLES.entries()) {
        expect([role, permission, staffCan(role, permission)]).toEqual([
          role,
          permission,
          rank >= lowest,
        ]);
      }
    }
  });

  test("a missing or unknown role can do nothing", () => {
    expect(staffCan(null, "platform.read")).toBe(false);
    expect(staffCan(undefined, "platform.read")).toBe(false);
    expect(staffCan("toString" as StaffRole, "platform.read")).toBe(false);
  });
});
