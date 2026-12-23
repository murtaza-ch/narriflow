import type { AdminSuspensions } from "@narriflow/services/admin/suspensions";
import { adminSuspensionCommand, adminUserSuspendCommand } from "@narriflow/validators/admin/suspensions";
import { adminActionRequest } from "../../http/admin";
import { createRouteApp } from "../../http/admission";
import { validate } from "../../http/route";
import type { AdmissionTable } from "../platform/admission-table";
import { uuidParams } from "../platform/params";

const staff = <const Permission extends "workspace.suspend" | "user.suspend", const Action extends string>(
  permission: Permission,
  audit: Action,
) => ({ kind: "staff", permission, stepUp: true, audit }) as const;

export const suspensionsAdmission = {
  "POST /admin/workspaces/:id/suspend": staff("workspace.suspend", "workspace.suspend"),
  "POST /admin/workspaces/:id/unsuspend": staff("workspace.suspend", "workspace.unsuspend"),
  "POST /admin/users/:id/suspend": staff("user.suspend", "user.suspend"),
  "POST /admin/users/:id/unsuspend": staff("user.suspend", "user.unsuspend"),
} as const satisfies AdmissionTable;

/** Services the suspensions routes call. `suspensions-runtime.ts` supplies the production instances. */
export interface SuspensionsRouteDeps {
  suspensions: AdminSuspensions;
}

const workspaceTarget = (id: string) => ({ type: "workspace" as const, id, workspaceId: id });
const userTarget = (id: string) => ({ type: "user" as const, id });

export function createSuspensionsRoutes({ suspensions }: SuspensionsRouteDeps) {
  return createRouteApp(suspensionsAdmission)
    .post("/admin/workspaces/:id/suspend", uuidParams("id"), validate("json", adminSuspensionCommand), async (c) => {
      const { id } = c.req.valid("param");
      const command = c.req.valid("json");
      const request = adminActionRequest(c, { target: workspaceTarget(id), input: command, reason: command.reason });
      return c.json(await suspensions.suspendWorkspace(id, command, request));
    })
    .post("/admin/workspaces/:id/unsuspend", uuidParams("id"), validate("json", adminSuspensionCommand), async (c) => {
      const { id } = c.req.valid("param");
      const command = c.req.valid("json");
      const request = adminActionRequest(c, { target: workspaceTarget(id), input: command, reason: command.reason });
      return c.json(await suspensions.unsuspendWorkspace(id, command, request));
    })
    .post("/admin/users/:id/suspend", uuidParams("id"), validate("json", adminUserSuspendCommand), async (c) => {
      const { id } = c.req.valid("param");
      const command = c.req.valid("json");
      const request = adminActionRequest(c, { target: userTarget(id), input: command, reason: command.reason });
      return c.json(await suspensions.suspendUser(id, command, request));
    })
    .post("/admin/users/:id/unsuspend", uuidParams("id"), validate("json", adminSuspensionCommand), async (c) => {
      const { id } = c.req.valid("param");
      const command = c.req.valid("json");
      const request = adminActionRequest(c, { target: userTarget(id), input: command, reason: command.reason });
      return c.json(await suspensions.unsuspendUser(id, command, request));
    });
}

export type SuspensionsRoutes = ReturnType<typeof createSuspensionsRoutes>;
