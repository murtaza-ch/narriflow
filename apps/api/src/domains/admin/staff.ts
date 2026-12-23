import type { StaffAllowlist } from "@narriflow/auth";
import type { AdminActions } from "@narriflow/services/admin/admin-action-runtime";
import type { adminStaff } from "@narriflow/services/admin/staff";
import { adminStaffAddSchema, adminStaffListQuery, adminStaffUpdateSchema } from "@narriflow/validators/admin/staff";
import { adminActionRequest, getStaff } from "../../http/admin";
import { createRouteApp } from "../../http/admission";
import { validate } from "../../http/route";
import type { AdmissionTable } from "../platform/admission-table";
import { uuidParams } from "../platform/params";

const manage = (audit: string) => ({ kind: "staff", permission: "staff.manage", stepUp: true, audit }) as const;

export const staffAdmission = {
  "GET /admin/staff": { kind: "staff", permission: "platform.read" },
  "POST /admin/staff": manage("staff.add"),
  "PATCH /admin/staff/:userId": manage("staff.update"),
} as const satisfies AdmissionTable;

/** Services the staff routes call. `staff-runtime.ts` supplies the production instances. */
export interface StaffRouteDeps {
  staff: typeof adminStaff;
  actions: AdminActions;
  allowlist: StaffAllowlist;
}

export function createStaffRoutes({ staff, actions, allowlist }: StaffRouteDeps) {
  return createRouteApp(staffAdmission)
    .get("/admin/staff", validate("query", adminStaffListQuery), async (c) =>
      c.json(await staff.list(c.req.valid("query"), allowlist)),
    )
    .post("/admin/staff", validate("json", adminStaffAddSchema), async (c) => {
      const { reason, ...input } = c.req.valid("json");
      const actor = getStaff(c);
      const request = adminActionRequest(c, { target: { type: "staff", id: "new" }, input: { ...input, reason }, reason });
      return c.json(await actions.database(request, (tx) => staff.add(tx, input, actor.userId, allowlist)));
    })
    .patch("/admin/staff/:userId", uuidParams("userId"), validate("json", adminStaffUpdateSchema), async (c) => {
      const { userId } = c.req.valid("param");
      const { reason, ...input } = c.req.valid("json");
      const actor = getStaff(c);
      const request = adminActionRequest(c, { target: { type: "staff", id: userId }, input: { ...input, reason }, reason });
      return c.json(await actions.database(request, (tx) => staff.update(tx, userId, input, actor.userId, allowlist)));
    });
}

export type StaffRoutes = ReturnType<typeof createStaffRoutes>;
